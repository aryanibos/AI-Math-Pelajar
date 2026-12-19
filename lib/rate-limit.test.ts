import { describe, it, beforeEach, afterEach } from "node:test"
import assert from "node:assert/strict"
import {
  UNVERIFIED_RATE_LIMIT_KEY,
  checkRateLimit,
  getClientIp,
  getRateLimitForKey,
  getRateLimitKey,
  refundRateLimit,
} from "./rate-limit.ts"
import {
  RATE_LIMIT_REQUESTS,
  RATE_LIMIT_UNVERIFIED_REQUESTS,
  RATE_LIMIT_WINDOW_MS,
} from "./solve-limits.ts"

const WINDOW_MS = 60_000

function uniqueKey(label: string): string {
  return `test:${label}:${Date.now()}:${Math.random()}`
}

describe("checkRateLimit", () => {
  it("allows requests under the per-key limit", () => {
    const key = uniqueKey("under-limit")
    const limit = 3
    assert.deepEqual(checkRateLimit(key, limit, WINDOW_MS), { ok: true })
    assert.deepEqual(checkRateLimit(key, limit, WINDOW_MS), { ok: true })
    assert.deepEqual(checkRateLimit(key, limit, WINDOW_MS), { ok: true })
    const blocked = checkRateLimit(key, limit, WINDOW_MS)
    assert.equal(blocked.ok, false)
    if (!blocked.ok) {
      assert.equal(blocked.reason, "rate_limited")
      assert.ok(blocked.retryAfterSec > 0)
    }
  })
})

describe("refundRateLimit", () => {
  it("refunds a charged request within the active window", () => {
    const key = uniqueKey("refund-once")
    const limit = 2
    assert.deepEqual(checkRateLimit(key, limit, WINDOW_MS), { ok: true })
    assert.deepEqual(checkRateLimit(key, limit, WINDOW_MS), { ok: true })
    const blocked = checkRateLimit(key, limit, WINDOW_MS)
    assert.equal(blocked.ok, false)

    refundRateLimit(key, WINDOW_MS)
    assert.deepEqual(checkRateLimit(key, limit, WINDOW_MS), { ok: true })
  })

  it("caps refunds at MAX_REFUNDS_PER_WINDOW per key", () => {
    const key = uniqueKey("refund-cap")
    const limit = 2

    for (let i = 0; i < 3; i++) {
      assert.deepEqual(checkRateLimit(key, limit, WINDOW_MS), { ok: true })
      refundRateLimit(key, WINDOW_MS)
    }

    assert.deepEqual(checkRateLimit(key, limit, WINDOW_MS), { ok: true })
    refundRateLimit(key, WINDOW_MS)

    assert.deepEqual(checkRateLimit(key, limit, WINDOW_MS), { ok: true })
    const blocked = checkRateLimit(key, limit, WINDOW_MS)
    assert.equal(blocked.ok, false)
    if (!blocked.ok) assert.equal(blocked.reason, "rate_limited")

    refundRateLimit(key, WINDOW_MS)
    const stillBlocked = checkRateLimit(key, limit, WINDOW_MS)
    assert.equal(stillBlocked.ok, false)
  })
})

describe("getRateLimitKey", () => {
  const env = process.env

  beforeEach(() => {
    process.env = { ...env }
    delete process.env.VERCEL
    delete process.env.TRUST_PROXY_HEADERS
  })

  afterEach(() => {
    process.env = env
  })

  it("uses dev bucket outside production when IP is unknown", () => {
    process.env.NODE_ENV = "development"
    const req = new Request("https://example.com/api/solve", { method: "POST" })
    assert.equal(getRateLimitKey(req), "solve:dev")
  })

  it("uses shared unverified bucket in production without verifiable IP", () => {
    process.env.NODE_ENV = "production"
    const req = new Request("https://example.com/api/solve", { method: "POST" })
    assert.equal(getRateLimitKey(req), UNVERIFIED_RATE_LIMIT_KEY)
  })

  it("uses Vercel forwarded IP when VERCEL=1", () => {
    process.env.NODE_ENV = "production"
    process.env.VERCEL = "1"
    const req = new Request("https://example.com/api/solve", {
      method: "POST",
      headers: {
        "x-vercel-forwarded-for": "203.0.113.7, 198.51.100.2",
      },
    })
    assert.equal(getRateLimitKey(req), "solve:203.0.113.7")
  })
})

describe("getClientIp", () => {
  const env = process.env

  beforeEach(() => {
    process.env = { ...env }
    delete process.env.VERCEL
    delete process.env.TRUST_PROXY_HEADERS
  })

  afterEach(() => {
    process.env = env
  })

  it("normalizes IPv4-mapped IPv6 from x-vercel-forwarded-for", () => {
    process.env.VERCEL = "1"
    const req = new Request("https://example.com/api/solve", {
      method: "POST",
      headers: {
        "x-vercel-forwarded-for": "::ffff:192.0.2.1",
      },
    })
    assert.equal(getClientIp(req), "192.0.2.1")
  })

  it("canonicalizes IPv4 leading-zero octets for rate-limit keys", () => {
    process.env.VERCEL = "1"
    const req = {
      headers: {
        get(name: string) {
          if (name === "x-vercel-forwarded-for") return "192.000.002.001"
          return null
        },
      },
    } as unknown as Request
    assert.equal(getClientIp(req), "192.0.2.1")
    assert.equal(getRateLimitKey(req), "solve:192.0.2.1")
  })

  it("strips invisible chars inside bracketed IPv6", () => {
    process.env.TRUST_PROXY_HEADERS = "1"
    const req = {
      headers: {
        get(name: string) {
          if (name === "x-real-ip") return "[2001:db8::1\u200b]"
          return null
        },
      },
    } as unknown as Request
    assert.equal(getClientIp(req), "2001:db8::1")
  })

  it("canonicalizes equivalent IPv6 forms to one rate-limit key", () => {
    process.env.VERCEL = "1"
    const short = {
      headers: {
        get(name: string) {
          if (name === "x-vercel-forwarded-for") return "2001:db8::1"
          return null
        },
      },
    } as unknown as Request
    const long = {
      headers: {
        get(name: string) {
          if (name === "x-vercel-forwarded-for")
            return "2001:0db8:0000:0000:0000:0000:0000:0001"
          return null
        },
      },
    } as unknown as Request
    assert.equal(getClientIp(short), "2001:db8::1")
    assert.equal(getClientIp(long), "2001:db8::1")
    assert.equal(getRateLimitKey(short), getRateLimitKey(long))
  })

  it("strips IPv6 zone ID for stable bucket keys", () => {
    process.env.TRUST_PROXY_HEADERS = "1"
    const withZone = {
      headers: {
        get(name: string) {
          if (name === "x-real-ip") return "fe80::1%en0"
          return null
        },
      },
    } as unknown as Request
    const withoutZone = {
      headers: {
        get(name: string) {
          if (name === "x-real-ip") return "fe80::1"
          return null
        },
      },
    } as unknown as Request
    assert.equal(getClientIp(withZone), "fe80::1")
    assert.equal(getRateLimitKey(withZone), getRateLimitKey(withoutZone))
  })

  it("collapses IPv4-mapped IPv6 long form to dotted IPv4", () => {
    process.env.VERCEL = "1"
    const shortMapped = {
      headers: {
        get(name: string) {
          if (name === "x-vercel-forwarded-for") return "::ffff:192.0.2.1"
          return null
        },
      },
    } as unknown as Request
    const longMapped = {
      headers: {
        get(name: string) {
          if (name === "x-vercel-forwarded-for")
            return "0:0:0:0:0:ffff:192.0.2.1"
          return null
        },
      },
    } as unknown as Request
    assert.equal(getClientIp(shortMapped), "192.0.2.1")
    assert.equal(getClientIp(longMapped), "192.0.2.1")
    assert.equal(getRateLimitKey(shortMapped), getRateLimitKey(longMapped))
  })

  it("strips invisible chars from forwarded IP before bucket keying", () => {
    process.env.VERCEL = "1"
    const req = {
      headers: {
        get(name: string) {
          if (name === "x-vercel-forwarded-for") return "203.0.113.7\u200b"
          return null
        },
      },
    } as unknown as Request
    assert.equal(getClientIp(req), "203.0.113.7")
    assert.equal(getRateLimitKey(req), "solve:203.0.113.7")
  })

  it("returns null when forwarded IP is invisible-only (not empty string)", () => {
    process.env.VERCEL = "1"
    const req = {
      headers: {
        get(name: string) {
          if (name === "x-vercel-forwarded-for") return "\u200B\uFEFF"
          return null
        },
      },
    } as unknown as Request
    assert.equal(getClientIp(req), null)
  })

  it("returns null when x-forwarded-for header value is invisible-only", () => {
    process.env.TRUST_PROXY_HEADERS = "1"
    const req = {
      headers: {
        get(name: string) {
          if (name === "x-forwarded-for") return "\u200B\uFEFF"
          return null
        },
      },
    } as unknown as Request
    assert.equal(getClientIp(req), null)
  })

  it("returns null when x-real-ip is invisible-only", () => {
    process.env.TRUST_PROXY_HEADERS = "1"
    const req = {
      headers: {
        get(name: string) {
          if (name === "x-real-ip") return "\u200B"
          return null
        },
      },
    } as unknown as Request
    assert.equal(getClientIp(req), null)
  })

  it("returns null for invalid forwarded IPs (not unique garbage buckets)", () => {
    process.env.NODE_ENV = "production"
    process.env.VERCEL = "1"
    const req = {
      headers: {
        get(name: string) {
          if (name === "x-vercel-forwarded-for") return "not-an-ip, 203.0.113.7"
          return null
        },
      },
    } as unknown as Request
    assert.equal(getClientIp(req), null)
    assert.equal(getRateLimitKey(req), UNVERIFIED_RATE_LIMIT_KEY)
  })

  it("returns null for out-of-range IPv4 octets", () => {
    process.env.TRUST_PROXY_HEADERS = "1"
    const req = {
      headers: {
        get(name: string) {
          if (name === "x-real-ip") return "999.999.999.999"
          return null
        },
      },
    } as unknown as Request
    assert.equal(getClientIp(req), null)
  })
})

describe("getRateLimitForKey", () => {
  it("applies stricter limit for the unverified shared bucket", () => {
    assert.equal(
      getRateLimitForKey(UNVERIFIED_RATE_LIMIT_KEY),
      RATE_LIMIT_UNVERIFIED_REQUESTS,
    )
    assert.equal(getRateLimitForKey("solve:203.0.113.7"), RATE_LIMIT_REQUESTS)
  })
})