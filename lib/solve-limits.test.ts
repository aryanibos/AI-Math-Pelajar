import { describe, it } from "node:test"
import assert from "node:assert/strict"
import {
  parseContentLengthHeader,
  parseRateLimitReasonHeader,
  parseRetryAfterHeader,
  parseRetryAfterSecValue,
  resolveTransportRateLimitReason,
  resolveTransportRetryAfterSec,
  parseSolveErrorResponseJson,
  normalizeSolveRequestJsonText,
  parseImageDataUrlDeclaredMime,
  estimateSolveRequestBodyBytes,
  normalizeImageMime,
  requestBodyTextIsEmpty,
} from "./solve-limits.ts"

const MIN_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="

describe("parseContentLengthHeader", () => {
  it("treats absent header as absent", () => {
    assert.deepEqual(parseContentLengthHeader(null), { kind: "absent" })
  })

  it("parses digits after stripping zero-width padding", () => {
    assert.deepEqual(parseContentLengthHeader("42\u200b"), {
      kind: "valid",
      length: 42,
    })
    assert.deepEqual(parseContentLengthHeader("\u200b42"), {
      kind: "valid",
      length: 42,
    })
  })

  it("rejects whitespace-only Content-Length (not Number() → 0)", () => {
    assert.deepEqual(parseContentLengthHeader("   "), { kind: "malformed" })
    assert.deepEqual(parseContentLengthHeader("\t"), { kind: "malformed" })
  })

  it("rejects invisible-only Content-Length", () => {
    assert.deepEqual(parseContentLengthHeader("\u200B\uFEFF"), {
      kind: "malformed",
    })
  })

  it("rejects non-numeric values", () => {
    assert.deepEqual(parseContentLengthHeader("42abc"), { kind: "malformed" })
  })
})

describe("parseRetryAfterSecValue", () => {
  it("parses positive integers from numbers or digit strings", () => {
    assert.equal(parseRetryAfterSecValue(30), 30)
    assert.equal(parseRetryAfterSecValue("45"), 45)
    assert.equal(parseRetryAfterSecValue("60\u200b"), 60)
    assert.equal(parseRetryAfterSecValue("\u200b120"), 120)
  })

  it("rejects non-positive, non-integer, and empty values", () => {
    assert.equal(parseRetryAfterSecValue(0), undefined)
    assert.equal(parseRetryAfterSecValue(-1), undefined)
    assert.equal(parseRetryAfterSecValue("30.5"), undefined)
    assert.equal(parseRetryAfterSecValue("1e2"), undefined)
    assert.equal(parseRetryAfterSecValue("   "), undefined)
    assert.equal(parseRetryAfterSecValue("\u200B\uFEFF"), undefined)
    assert.equal(parseRetryAfterSecValue(null), undefined)
  })
})

describe("parseRetryAfterHeader", () => {
  it("parses delay-seconds after stripping zero-width padding", () => {
    assert.equal(parseRetryAfterHeader("120\u200b"), 120)
    assert.equal(parseRetryAfterHeader("\u200b60"), 60)
  })

  it("returns undefined for absent, blank, or invisible-only values", () => {
    assert.equal(parseRetryAfterHeader(null), undefined)
    assert.equal(parseRetryAfterHeader("   "), undefined)
    assert.equal(parseRetryAfterHeader("\u200B\uFEFF"), undefined)
  })

  it("rejects non-integer delay-seconds (not raw Number())", () => {
    assert.equal(parseRetryAfterHeader("120.5"), undefined)
    assert.equal(parseRetryAfterHeader("1e2"), undefined)
  })
})

describe("resolveTransportRetryAfterSec", () => {
  it("prefers Retry-After header on 429", () => {
    assert.equal(
      resolveTransportRetryAfterSec(429, "60", { retryAfterSec: 120 }),
      60,
    )
  })

  it("falls back to JSON retryAfterSec when header is absent", () => {
    assert.equal(
      resolveTransportRetryAfterSec(429, null, { retryAfterSec: "45\u200b" }),
      45,
    )
  })

  it("returns undefined for non-429 responses", () => {
    assert.equal(
      resolveTransportRetryAfterSec(400, "60", { retryAfterSec: 30 }),
      undefined,
    )
  })

  it("falls back to JSON when Retry-After header is zero", () => {
    assert.equal(
      resolveTransportRetryAfterSec(429, "0", { retryAfterSec: 30 }),
      30,
    )
  })
})

describe("resolveTransportRateLimitReason", () => {
  it("prefers X-Rate-Limit-Reason header on 429", () => {
    assert.equal(
      resolveTransportRateLimitReason(
        429,
        "bucket_capacity",
        { rateLimitReason: "rate_limited" },
      ),
      "bucket_capacity",
    )
  })

  it("falls back to JSON rateLimitReason when header is absent", () => {
    assert.equal(
      resolveTransportRateLimitReason(429, null, {
        rateLimitReason: "bucket_capacity\u200b",
      }),
      "bucket_capacity",
    )
  })
})

describe("parseRateLimitReasonHeader", () => {
  it("parses known reasons after stripping zero-width padding", () => {
    assert.equal(parseRateLimitReasonHeader("rate_limited\u200b"), "rate_limited")
    assert.equal(
      parseRateLimitReasonHeader("\u200bbucket_capacity"),
      "bucket_capacity",
    )
  })

  it("returns undefined for absent, blank, invisible-only, or unknown values", () => {
    assert.equal(parseRateLimitReasonHeader(null), undefined)
    assert.equal(parseRateLimitReasonHeader("   "), undefined)
    assert.equal(parseRateLimitReasonHeader("\u200B\uFEFF"), undefined)
    assert.equal(parseRateLimitReasonHeader("unknown"), undefined)
  })
})

describe("parseSolveErrorResponseJson", () => {
  it("parses error JSON when zero-width chars precede the object", () => {
    const body = JSON.stringify({
      error: "Invalid request",
      details: { messages: ["Exactly one text part required"] },
    })
    const parsed = parseSolveErrorResponseJson(`\u200b${body}`)
    assert.equal(parsed?.error, "Invalid request")
    assert.deepEqual(parsed?.details, {
      messages: ["Exactly one text part required"],
    })
  })

  it("returns null for non-JSON bodies", () => {
    assert.equal(parseSolveErrorResponseJson("Too many requests."), null)
  })
})

describe("normalizeSolveRequestJsonText", () => {
  it("strips BOM and zero-width chars before object JSON", () => {
    const object = '{"messages":[]}'
    assert.equal(normalizeSolveRequestJsonText(`\uFEFF\u200b${object}`), object)
    assert.doesNotThrow(() => JSON.parse(normalizeSolveRequestJsonText(`\u200b${object}`)))
  })
})

describe("requestBodyTextIsEmpty", () => {
  it("treats blank and invisible-only bodies as empty", () => {
    assert.equal(requestBodyTextIsEmpty(""), true)
    assert.equal(requestBodyTextIsEmpty("   \t\n"), true)
    assert.equal(requestBodyTextIsEmpty("\u200B\uFEFF"), true)
    assert.equal(requestBodyTextIsEmpty("\uFEFF\u200B"), true)
  })

  it("returns false when visible JSON is present", () => {
    assert.equal(requestBodyTextIsEmpty('{"messages":[]}'), false)
    assert.equal(requestBodyTextIsEmpty("\uFEFF{}"), false)
  })
})

describe("normalizeImageMime", () => {
  it("strips invisible chars from declared MIME", () => {
    assert.equal(normalizeImageMime("image/jpeg\u200b"), "image/jpeg")
  })
})

describe("parseImageDataUrlDeclaredMime", () => {
  it("parses declared MIME case-insensitively for ;base64,", () => {
    assert.equal(parseImageDataUrlDeclaredMime(MIN_PNG_DATA_URL), "image/png")
    assert.equal(
      parseImageDataUrlDeclaredMime(
        MIN_PNG_DATA_URL.replace(";base64,", ";BASE64,"),
      ),
      "image/png",
    )
    assert.equal(parseImageDataUrlDeclaredMime("data:"), null)
  })
})

describe("estimateSolveRequestBodyBytes", () => {
  it("uses correct mediaType for ;BASE64, image previews", () => {
    const text = "[Tingkat: SD] ctx\n\nSoal:\nx"
    const lower = estimateSolveRequestBodyBytes(text, MIN_PNG_DATA_URL)
    const upper = estimateSolveRequestBodyBytes(
      text,
      MIN_PNG_DATA_URL.replace(";base64,", ";BASE64,"),
    )
    assert.equal(lower, upper)
  })
})