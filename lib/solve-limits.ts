import {
  stripInvisibleChars,
  textHasVisibleContent,
} from "./education-level"

/** Vercel/serverless hard request-body cap (4.5 MB). */
const PLATFORM_MAX_BODY_BYTES = Math.floor(4.5 * 1024 * 1024)

/**
 * Max decoded image size. Base64 expands ~4/3 and JSON adds scaffolding,
 * so 5 MB images cannot fit in a 4.5 MB serverless payload.
 */
export const MAX_IMAGE_BYTES = 3 * 1024 * 1024
export const MAX_TEXT_CHARS = 10_000
export const MAX_MESSAGES = 1
export const MAX_BODY_BYTES = PLATFORM_MAX_BODY_BYTES
export const BODY_READ_TIMEOUT_MS = 15_000
export const MAX_JSON_DEPTH = 32
export const RATE_LIMIT_REQUESTS = 15
/** Stricter cap when client IP cannot be verified (shared bucket). */
export const RATE_LIMIT_UNVERIFIED_REQUESTS = 5
export const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000
/** Cap bytes read from non-OK `/api/solve` error bodies in the client transport. */
export const MAX_ERROR_RESPONSE_TEXT_CHARS = 16_384

export const ALLOWED_IMAGE_MIME_REGEX = /^image\/(jpeg|jpg|png|webp|gif)$/i
export const ALLOWED_IMAGE_ACCEPT = "image/jpeg,image/png,image/webp,image/gif"

export function normalizeImageMime(mime: string): string {
  const base = stripInvisibleChars(mime.split(";", 1)[0]!).trim().toLowerCase()
  return base === "image/jpg" ? "image/jpeg" : base
}

export type ParsedContentLength =
  | { kind: "absent" }
  | { kind: "malformed" }
  | { kind: "valid"; length: number }

/** Parse `Content-Length` after stripping bypass invisibles (not raw `Number(header)`). */
export function parseContentLengthHeader(raw: string | null): ParsedContentLength {
  if (raw === null) return { kind: "absent" }
  const cleaned = stripInvisibleChars(raw).trim()
  if (!cleaned) return { kind: "malformed" }
  if (!/^\d+$/.test(cleaned)) return { kind: "malformed" }
  const length = Number(cleaned)
  if (!Number.isSafeInteger(length) || length < 0) return { kind: "malformed" }
  return { kind: "valid", length }
}

/** Parse positive delay-seconds from JSON `retryAfterSec` (number or digit string; strips invisibles). */
export function parseRetryAfterSecValue(value: unknown): number | undefined {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return undefined
    return Math.floor(value)
  }
  if (typeof value === "string") {
    const cleaned = stripInvisibleChars(value).trim()
    if (!/^\d+$/.test(cleaned)) return undefined
    const asNumber = Number(cleaned)
    if (!Number.isSafeInteger(asNumber) || asNumber <= 0) return undefined
    return asNumber
  }
  return undefined
}

/** Parse `Retry-After` (seconds or HTTP-date); strips bypass invisibles before `Number()`. */
export function parseRetryAfterHeader(header: string | null): number | undefined {
  if (header === null) return undefined
  const cleaned = stripInvisibleChars(header).trim()
  if (!cleaned) return undefined
  if (/^\d+$/.test(cleaned)) {
    const asNumber = Number(cleaned)
    if (Number.isSafeInteger(asNumber)) return asNumber
  }
  // Decimal/scientific values are not valid delay-seconds; Date.parse can yield retry=0.
  if (/^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(cleaned)) return undefined
  const asDate = Date.parse(cleaned)
  if (!Number.isFinite(asDate)) return undefined
  return Math.max(0, Math.ceil((asDate - Date.now()) / 1000))
}

const RATE_LIMIT_REASON_VALUES = new Set(["rate_limited", "bucket_capacity"])

/** Normalize `X-Rate-Limit-Reason` after stripping bypass invisibles. */
export function parseRateLimitReasonHeader(
  header: string | null,
): "rate_limited" | "bucket_capacity" | undefined {
  if (header === null) return undefined
  const cleaned = stripInvisibleChars(header).trim()
  if (!cleaned) return undefined
  return RATE_LIMIT_REASON_VALUES.has(cleaned)
    ? (cleaned as "rate_limited" | "bucket_capacity")
    : undefined
}

/** 429 transport hint: `Retry-After` header first, then JSON `retryAfterSec` on the error body. */
export function resolveTransportRetryAfterSec(
  status: number,
  retryAfterHeader: string | null,
  parsedBody: SolveErrorResponseBody | null,
): number | undefined {
  if (status !== 429) return undefined
  const fromHeader = parseRetryAfterHeader(retryAfterHeader)
  if (fromHeader !== undefined && fromHeader > 0) return fromHeader
  if (parsedBody == null) return undefined
  return parseRetryAfterSecValue(parsedBody.retryAfterSec)
}

/** 429 transport copy: `X-Rate-Limit-Reason` header first, then JSON `rateLimitReason` on the body. */
export function resolveTransportRateLimitReason(
  status: number,
  reasonHeader: string | null,
  parsedBody: SolveErrorResponseBody | null,
): "rate_limited" | "bucket_capacity" | undefined {
  if (status !== 429) return undefined
  const fromHeader = parseRateLimitReasonHeader(reasonHeader)
  if (fromHeader) return fromHeader
  if (parsedBody == null) return undefined
  const raw = parsedBody.rateLimitReason
  return typeof raw === "string" ? parseRateLimitReasonHeader(raw) : undefined
}

export function isAllowedImageMime(mime: string): boolean {
  return ALLOWED_IMAGE_MIME_REGEX.test(normalizeImageMime(mime))
}

/** Strip a leading UTF-8 BOM so `JSON.parse` accepts otherwise valid JSON bodies. */
export function stripUtf8Bom(raw: string): string {
  return raw.length > 0 && raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
}

export type SolveErrorResponseBody = {
  error?: unknown
  details?: Record<string, string[] | undefined>
  retryAfterSec?: number
  rateLimitReason?: string
}

/** Strip BOM/invisibles before server-side request JSON pre-parse and `JSON.parse`. */
export function normalizeSolveRequestJsonText(raw: string): string {
  return stripInvisibleChars(stripUtf8Bom(raw)).trim()
}

/** Parse `/api/solve` error JSON after stripping bypass invisibles (client transport). */
export function parseSolveErrorResponseJson(
  raw: string,
): SolveErrorResponseBody | null {
  const jsonCandidate = normalizeSolveRequestJsonText(raw)
  if (!jsonCandidate.startsWith("{")) return null
  try {
    const value: unknown = JSON.parse(jsonCandidate)
    if (!value || typeof value !== "object" || Array.isArray(value)) return null
    return value as SolveErrorResponseBody
  } catch {
    return null
  }
}

/** True when the decoded body has no visible content (whitespace / invisibles / BOM only). */
export function requestBodyTextIsEmpty(raw: string): boolean {
  return !textHasVisibleContent(stripUtf8Bom(raw))
}

/** Read at most `maxChars` from a failed fetch response and cancel any unread body. */
export async function readBoundedResponseText(
  response: Response,
  maxChars = MAX_ERROR_RESPONSE_TEXT_CHARS,
): Promise<string> {
  if (!response.body) {
    // No ReadableStream — avoid unbounded `response.text()` on huge error payloads.
    return ""
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let acc = ""
  try {
    while (acc.length <= maxChars) {
      const { done, value } = await reader.read()
      if (done) break
      acc += decoder.decode(value, { stream: true })
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  return acc.length > maxChars ? acc.slice(0, maxChars) : acc
}

export type JsonPreParseRejectReason =
  | "max_depth"
  | "unbalanced"
  | "unterminated"

/** String-aware scan before `JSON.parse` — depth DoS, garbage, or truncated body. */
export function getJsonPreParseRejectReason(
  raw: string,
  maxDepth: number,
): JsonPreParseRejectReason | null {
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]
    if (inString) {
      if (escaped) escaped = false
      else if (c === "\\") escaped = true
      else if (c === '"') inString = false
      continue
    }
    if (c === '"') {
      inString = true
      continue
    }
    if (c === "{" || c === "[") {
      depth++
      if (depth > maxDepth) return "max_depth"
    } else if (c === "}" || c === "]") {
      depth--
      if (depth < 0) return "unbalanced"
    }
  }
  if (depth !== 0 || inString) return "unterminated"
  return null
}

/** Reject deeply nested JSON before parse (DoS guard; string-aware). */
export function exceedsMaxJsonDepth(raw: string, maxDepth: number): boolean {
  return getJsonPreParseRejectReason(raw, maxDepth) !== null
}

export function estimateDataUrlBytes(dataUrl: string): number {
  const base64 = dataUrl.split(",")[1]
  if (!base64) return 0
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0
  return Math.floor((base64.length * 3) / 4) - padding
}

/** Upper-bound serialized /api/solve JSON body (text + optional image data URL). */
export function estimateSolveRequestBodyBytes(
  assembledText: string,
  imageDataUrl?: string | null,
): number {
  const parts: Array<
    | { type: "text"; text: string }
    | { type: "file"; mediaType: string; url: string }
  > = [{ type: "text", text: assembledText }]
  if (imageDataUrl) {
    const mediaType =
      parseImageDataUrlDeclaredMime(imageDataUrl) ?? "image/jpeg"
    parts.push({ type: "file", mediaType, url: imageDataUrl })
  }
  // Match prepareSendMessagesRequest / useChat payload shape (incl. trigger + messageId).
  const body = {
    id: "00000000-0000-0000-0000-000000000000",
    trigger: "submit-message",
    messageId: "00000000-0000-0000-0000-000000000001",
    messages: [
      {
        role: "user",
        id: "00000000-0000-0000-0000-000000000000",
        parts,
      },
    ],
  }
  return new TextEncoder().encode(JSON.stringify(body)).length
}

/** Sniff image MIME from raw bytes (JPEG/PNG/GIF/WebP). */
export function sniffImageMimeFromBytes(buffer: Uint8Array): string | null {
  if (buffer.length < 4) return null
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg"
  }
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return "image/png"
  }
  if (
    buffer[0] === 0x47 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x38
  ) {
    return "image/gif"
  }
  if (
    buffer.length >= 12 &&
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return "image/webp"
  }
  return null
}

/** Full base64 decode (Node Buffer on server, atob on client). Returns null on failure or oversize. */
export function decodeImageDataUrlBytes(dataUrl: string): Uint8Array | null {
  const comma = dataUrl.indexOf(",")
  if (comma === -1) return null
  const base64 = dataUrl.slice(comma + 1)
  if (!base64) return null
  try {
    if (typeof Buffer !== "undefined") {
      const buf = Buffer.from(base64, "base64")
      if (buf.length > MAX_IMAGE_BYTES) return null
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
    }
    const binary = atob(base64)
    if (binary.length > MAX_IMAGE_BYTES) return null
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return bytes
  } catch {
    return null
  }
}

/** Cheap base64 integrity probe — decodes head/mid/tail samples (not full image). */
export function hasValidBase64Sample(base64: string): boolean {
  if (!base64) return false
  const head = base64.slice(0, 64)
  const tail = base64.length > 64 ? base64.slice(-64) : ""
  const midStart = Math.max(0, Math.floor(base64.length / 2) - 32)
  const mid =
    base64.length > 128 ? base64.slice(midStart, midStart + 64) : ""
  const samples = mid ? [head, mid, tail] : tail ? [head, tail] : [head]
  for (const sample of samples) {
    const padded = sample + "=".repeat((4 - (sample.length % 4)) % 4)
    try {
      atob(padded)
    } catch {
      return false
    }
  }
  return true
}

/** Sniff image MIME from a data URL (client-safe; decodes only magic-byte prefix). */
export function sniffImageMimeFromDataUrl(dataUrl: string): string | null {
  const comma = dataUrl.indexOf(",")
  if (comma === -1) return null
  const base64 = dataUrl.slice(comma + 1)
  if (!base64) return null
  // 16 bytes of magic fit in ~24 base64 chars — avoid full-image atob on main thread.
  const prefix = base64.slice(0, 24)
  const padded = prefix + "=".repeat((4 - (prefix.length % 4)) % 4)
  try {
    const binary = atob(padded)
    const len = Math.min(binary.length, 16)
    const bytes = new Uint8Array(len)
    for (let i = 0; i < len; i++) bytes[i] = binary.charCodeAt(i)
    return sniffImageMimeFromBytes(bytes)
  } catch {
    return null
  }
}

export const DATA_URL_IMAGE_RE =
  /^data:image\/(jpeg|jpg|png|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/i

/** True when a data URL declares a base64 payload (`;base64,`, case-insensitive). */
export function dataUrlHasBase64Payload(url: string): boolean {
  return /;base64,/i.test(url)
}

/**
 * Loose refund gate: true only when validation may reach image decode
 * (strict data-URL shape, size cap, magic-byte sniff + base64 sample).
 */
export function filePartUrlMayReachImageDecode(url: string): boolean {
  if (!DATA_URL_IMAGE_RE.test(url)) return false
  if (estimateDataUrlBytes(url) > MAX_IMAGE_BYTES) return false
  return imageDataUrlPassesPreDecodeChecks(url)
}

/** Declared image MIME from a `data:image/...;base64,` URL (`;base64,` case-insensitive). */
export function parseImageDataUrlDeclaredMime(dataUrl: string): string | null {
  const match = dataUrl.match(/^data:(image\/[^;]+);base64,/i)
  if (!match?.[1]) return null
  return normalizeImageMime(match[1])
}

/** Sniff + base64 sample checks — no full payload decode (use before rate-limit-heavy decode). */
export function imageDataUrlPassesPreDecodeChecks(url: string): boolean {
  const declared = url.match(/^data:(image\/[^;]+)/i)?.[1]
  const sniffed = sniffImageMimeFromDataUrl(url)
  if (!declared || !sniffed) return false
  if (normalizeImageMime(declared) !== sniffed) return false
  const base64 = url.slice(url.indexOf(",") + 1)
  return hasValidBase64Sample(base64)
}

/** Full decode + byte-length and MIME re-sniff (caller should run cheap checks first). */
export function verifyImageDataUrlFullDecode(url: string): boolean {
  const declared = url.match(/^data:(image\/[^;]+)/i)?.[1]
  if (!declared) return false
  const bytes = decodeImageDataUrlBytes(url)
  if (!bytes) return false
  if (bytes.length !== estimateDataUrlBytes(url)) return false
  const resniff = sniffImageMimeFromBytes(bytes)
  if (!resniff || normalizeImageMime(resniff) !== normalizeImageMime(declared)) {
    return false
  }
  return true
}

/** Shared client/server image data URL validation (strict shape + sniff). */
export function isValidImageDataUrl(url: string): boolean {
  if (!DATA_URL_IMAGE_RE.test(url)) return false
  if (estimateDataUrlBytes(url) > MAX_IMAGE_BYTES) return false
  if (!imageDataUrlPassesPreDecodeChecks(url)) return false
  return verifyImageDataUrlFullDecode(url)
}
