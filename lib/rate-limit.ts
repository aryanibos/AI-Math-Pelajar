import { isIP } from "node:net"
import { stripInvisibleChars } from "./education-level"
import {
  RATE_LIMIT_REQUESTS,
  RATE_LIMIT_UNVERIFIED_REQUESTS,
} from "./solve-limits"

type Bucket = { count: number; resetAt: number }

/** Shared bucket when production cannot verify client IP (self-hosted without proxy headers). */
export const UNVERIFIED_RATE_LIMIT_KEY = "solve:unverified"

const buckets = new Map<string, Bucket>()
const refundBuckets = new Map<string, Bucket>()
const MAX_BUCKETS = 500
/** Cap body-read abort refunds per key per window to block charge/refund cycling. */
const MAX_REFUNDS_PER_WINDOW = 3

/** Simple in-memory fixed-window rate limiter (per server instance). */
function pruneExpiredBuckets(now: number) {
  for (const [key, bucket] of buckets) {
    if (now >= bucket.resetAt) {
      buckets.delete(key)
      refundBuckets.delete(key)
    }
  }
}

function pruneExpiredRefundBuckets(now: number) {
  for (const [key, bucket] of refundBuckets) {
    if (now >= bucket.resetAt) refundBuckets.delete(key)
  }
}

/** Free one slot for a new bucket; returns false when at cap (new keys get 429). */
function ensureBucketCapacity(now: number): boolean {
  pruneExpiredBuckets(now)
  return buckets.size < MAX_BUCKETS
}

function oldestActiveResetAt(now: number): number {
  let oldest = Number.POSITIVE_INFINITY
  for (const bucket of buckets.values()) {
    if (now < bucket.resetAt && bucket.resetAt < oldest) {
      oldest = bucket.resetAt
    }
  }
  return oldest === Number.POSITIVE_INFINITY ? now + 60_000 : oldest
}

export type RateLimitResult =
  | { ok: true }
  | {
      ok: false
      retryAfterSec: number
      /** Hourly cap exhausted for this client key. */
      reason: "rate_limited"
    }
  | {
      ok: false
      retryAfterSec: number
      /** No free bucket slots (distinct keys at MAX_BUCKETS); client is not over quota. */
      reason: "bucket_capacity"
    }

export function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number,
): RateLimitResult {
  const now = Date.now()
  pruneExpiredBuckets(now)
  pruneExpiredRefundBuckets(now)
  const bucket = buckets.get(key)

  if (!bucket || now >= bucket.resetAt) {
    if (!ensureBucketCapacity(now)) {
      // Do not evict count:0 buckets that still anchor an active window — that would
      // grant a fresh hourly quota. Rely on pruneExpiredBuckets to free slots instead.
      return {
        ok: false,
        reason: "bucket_capacity",
        retryAfterSec: Math.ceil((oldestActiveResetAt(now) - now) / 1000),
      }
    }
    buckets.set(key, { count: 1, resetAt: now + windowMs })
    return { ok: true }
  }

  if (bucket.count >= limit) {
    return {
      ok: false,
      reason: "rate_limited",
      retryAfterSec: Math.ceil((bucket.resetAt - now) / 1000),
    }
  }

  bucket.count += 1
  return { ok: true }
}

/** Canonical dotted-decimal IPv4 (strip leading-zero octets) for stable bucket keys. */
function canonicalizeIpv4Dotted(ip: string): string | null {
  const parts = ip.split(".")
  if (parts.length !== 4) return null
  const octets: number[] = []
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null
    const n = Number(part)
    if (!Number.isInteger(n) || n < 0 || n > 255) return null
    octets.push(n)
  }
  return octets.join(".")
}

/** Zone IDs (fe80::1%en0) are link-local scope — drop for stable global keys. */
function stripIpv6ZoneId(ip: string): string {
  const idx = ip.indexOf("%")
  return idx >= 0 ? ip.slice(0, idx) : ip
}

function ipv4FromMappedHextets(h6: number, h7: number): string | null {
  const octets = [(h6 >> 8) & 0xff, h6 & 0xff, (h7 >> 8) & 0xff, h7 & 0xff]
  if (!octets.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) return null
  return octets.join(".")
}

function parseIpv6Hextets(ip: string): number[] | null {
  const bare = stripIpv6ZoneId(ip).toLowerCase()
  const dbl = bare.indexOf("::")
  const head = dbl >= 0 ? bare.slice(0, dbl) : bare
  const tail = dbl >= 0 ? bare.slice(dbl + 2) : ""

  const splitSide = (side: string): string[] => {
    if (!side) return []
    const parts = side.split(":")
    const last = parts[parts.length - 1]
    if (last?.includes(".")) {
      const v4 = canonicalizeIpv4Dotted(last)
      if (!v4) return []
      const oct = v4.split(".").map((s) => Number(s))
      parts.pop()
      parts.push(
        ((oct[0]! << 8) | oct[1]!).toString(16),
        ((oct[2]! << 8) | oct[3]!).toString(16),
      )
    }
    return parts.filter((p) => p.length > 0)
  }

  const left = splitSide(head)
  const right = splitSide(tail)
  if (dbl < 0 && left.length !== 8) return null
  const missing = 8 - left.length - right.length
  if (missing < 0) return null

  const parts = [...left, ...Array(missing).fill("0"), ...right]
  if (parts.length !== 8) return null

  const nums: number[] = []
  for (const h of parts) {
    if (!/^[0-9a-f]{1,4}$/i.test(h)) return null
    nums.push(parseInt(h, 16))
  }
  return nums
}

/** RFC 5952 shortest form (lowercase) for stable IPv6 bucket keys. */
function compressIpv6Hextets(hextets: number[]): string {
  const h = hextets.map((n) => n.toString(16))
  let bestStart = -1
  let bestLen = 0
  for (let i = 0; i < 8; ) {
    if (h[i] !== "0") {
      i++
      continue
    }
    let j = i
    while (j < 8 && h[j] === "0") j++
    const len = j - i
    if (len > bestLen) {
      bestLen = len
      bestStart = i
    }
    i = j
  }

  if (bestLen < 2) return h.join(":")

  const before = h.slice(0, bestStart).join(":")
  const after = h.slice(bestStart + bestLen).join(":")
  if (bestStart === 0 && bestStart + bestLen === 8) return "::"
  if (bestStart === 0) return `::${after}`
  if (bestStart + bestLen === 8) return `${before}::`
  return `${before}::${after}`
}

function canonicalizeIpv6(ip: string): string | null {
  const bare = stripIpv6ZoneId(ip).toLowerCase()
  if (isIP(bare) !== 6) return null
  const hextets = parseIpv6Hextets(bare)
  if (!hextets) return bare

  const zeros = hextets.slice(0, 5).every((n) => n === 0)
  if (zeros && hextets[5] === 0xffff) {
    const v4 = ipv4FromMappedHextets(hextets[6]!, hextets[7]!)
    if (v4) return canonicalizeIpv4Dotted(v4) ?? v4
  }

  return compressIpv6Hextets(hextets)
}

/** Normalize client IP strings for stable rate-limit bucket keys. */
function normalizeClientIp(raw: string): string {
  let ip = stripInvisibleChars(raw).trim()
  if (!ip) return ip

  // Bracketed IPv6: [2001:db8::1] → 2001:db8::1
  if (ip.startsWith("[") && ip.endsWith("]")) {
    ip = stripInvisibleChars(ip.slice(1, -1)).trim()
  }

  // IPv4-mapped IPv6: ::ffff:192.0.2.1 → 192.0.2.1
  const mapped = ip.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i)
  if (mapped) {
    return canonicalizeIpv4Dotted(mapped[1]!) ?? mapped[1]!
  }

  if (ip.includes(":")) {
    const v6 = canonicalizeIpv6(ip)
    return v6 ?? ip.toLowerCase()
  }

  return canonicalizeIpv4Dotted(ip) ?? ip
}

/** Normalize then require a Node-verified IPv4/IPv6; drop garbage proxy hops. */
function verifiableClientIp(raw: string): string | null {
  const ip = normalizeClientIp(raw)
  if (!ip || isIP(ip) === 0) return null
  return ip
}

function firstIpFromForwardedHeader(raw: string | null | undefined): string | null {
  if (raw == null) return null
  const trimmed = stripInvisibleChars(raw).trim()
  if (!trimmed) return null
  const first = trimmed.split(",")[0]?.trim()
  if (!first) return null
  return verifiableClientIp(first)
}

/** Undo one quota charge on body-read abort (499), body-read timeout (408), transient body-read failures (400), pre-stream abort (499), pre-stream 503, mid-stream client abort, or mid-stream AI errors — not on validation 4xx. Capped at MAX_REFUNDS_PER_WINDOW per key per window. */
export function refundRateLimit(key: string, windowMs: number): void {
  const now = Date.now()
  pruneExpiredRefundBuckets(now)

  const bucket = buckets.get(key)
  if (!bucket || bucket.count <= 0) return

  // Anchor refund cap to the active rate-limit window (not a fresh now + windowMs).
  const windowResetAt = now < bucket.resetAt ? bucket.resetAt : now + windowMs

  const refundBucket = refundBuckets.get(key)
  if (
    !refundBucket ||
    now >= refundBucket.resetAt ||
    refundBucket.resetAt !== windowResetAt
  ) {
    refundBuckets.set(key, { count: 1, resetAt: windowResetAt })
  } else if (refundBucket.count >= MAX_REFUNDS_PER_WINDOW) {
    return
  } else {
    refundBucket.count += 1
  }

  bucket.count -= 1
  // Keep bucket at count: 0 until resetAt — deleting would reset the window anchor
  // and let charge/refund cycles bypass MAX_REFUNDS_PER_WINDOW and the hourly cap.
}

export function getClientIp(req: Request): string | null {
  const trustProxy =
    process.env.VERCEL === "1" || process.env.TRUST_PROXY_HEADERS === "1"

  if (!trustProxy) return null

  // Vercel-only header — do not fall back to x-forwarded-for (client-spoofable).
  if (process.env.VERCEL === "1") {
    return firstIpFromForwardedHeader(req.headers.get("x-vercel-forwarded-for"))
  }

  // TRUST_PROXY_HEADERS: prefer XFF first hop (proxy-appended), then x-real-ip.
  if (process.env.TRUST_PROXY_HEADERS === "1") {
    const forwarded = firstIpFromForwardedHeader(
      req.headers.get("x-forwarded-for"),
    )
    if (forwarded) return forwarded
    const realIpRaw = req.headers.get("x-real-ip")
    if (realIpRaw === null) return null
    const realIp = stripInvisibleChars(realIpRaw).trim()
    if (!realIp) return null
    return verifiableClientIp(realIp)
  }

  return null
}

/** Rate-limit bucket key; falls back to shared unverified bucket in production. */
export function getRateLimitKey(req: Request): string {
  const ip = getClientIp(req)
  if (ip) return `solve:${ip}`
  if (process.env.NODE_ENV !== "production") return "solve:dev"
  return UNVERIFIED_RATE_LIMIT_KEY
}

export function getRateLimitForKey(key: string): number {
  if (key === UNVERIFIED_RATE_LIMIT_KEY) return RATE_LIMIT_UNVERIFIED_REQUESTS
  return RATE_LIMIT_REQUESTS
}
