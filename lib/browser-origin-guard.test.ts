import { describe, it, beforeEach, afterEach } from "node:test"
import assert from "node:assert/strict"
import {
  rejectCrossOriginBrowserPost,
  rejectPostWithNonJsonContentType,
  rejectProductionPostWithoutOrigin,
} from "./browser-origin-guard.ts"

function jsonResponder(body: unknown, init?: ResponseInit): Response {
  return Response.json(body, init)
}

function post(
  url: string,
  headers: Record<string, string>,
): Request {
  return new Request(url, { method: "POST", headers })
}

describe("rejectPostWithNonJsonContentType", () => {
  it("allows application/json and charset variant", () => {
    for (const ct of [
      "application/json",
      "application/json; charset=utf-8",
      "application/json;charset=utf-8",
      'application/json; charset="utf-8"',
      "application/json; Charset=UTF-8",
    ]) {
      const req = post("https://app.example/api/solve", {
        "Content-Type": ct,
      })
      assert.equal(rejectPostWithNonJsonContentType(req, jsonResponder), null)
    }
  })

  it("allows missing Content-Type", () => {
    const req = post("https://app.example/api/solve", {})
    assert.equal(rejectPostWithNonJsonContentType(req, jsonResponder), null)
  })

  it("allows blank Content-Type (same as missing)", () => {
    for (const ct of ["", "   ", "\t"]) {
      const req = post("https://app.example/api/solve", {
        "Content-Type": ct,
      })
      assert.equal(rejectPostWithNonJsonContentType(req, jsonResponder), null)
    }
  })

  it("allows invisible-only Content-Type (same as missing)", () => {
    const req = {
      headers: {
        get(name: string) {
          if (name === "content-type") return "\u200B\uFEFF"
          return null
        },
      },
    } as unknown as Request
    assert.equal(rejectPostWithNonJsonContentType(req, jsonResponder), null)
  })

  it("rejects non-JSON Content-Type before rate-limit", () => {
    const req = post("https://app.example/api/solve", {
      "Content-Type": "text/plain",
    })
    const res = rejectPostWithNonJsonContentType(req, jsonResponder)
    assert.ok(res)
    assert.equal(res.status, 415)
  })

  it("rejects application/json with non-UTF-8 charset before rate-limit", () => {
    const req = post("https://app.example/api/solve", {
      "Content-Type": "application/json; charset=utf-16",
    })
    const res = rejectPostWithNonJsonContentType(req, jsonResponder)
    assert.ok(res)
    assert.equal(res.status, 415)
  })

  it("allows UTF-8 charset when zero-width chars pad only the charset value", () => {
    const req = {
      headers: {
        get(name: string) {
          if (name === "content-type") {
            return "application/json; charset=utf-8\u200b"
          }
          return null
        },
      },
    } as unknown as Request
    assert.equal(rejectPostWithNonJsonContentType(req, jsonResponder), null)
  })

  it("rejects non-UTF-8 charset when zero-width chars pad the charset param name", () => {
    const req = {
      headers: {
        get(name: string) {
          if (name === "content-type") {
            return "application/json; c\u200bharset=utf-16"
          }
          return null
        },
      },
    } as unknown as Request
    const res = rejectPostWithNonJsonContentType(req, jsonResponder)
    assert.ok(res)
    assert.equal(res.status, 415)
  })
})

describe("rejectCrossOriginBrowserPost", () => {
  const env = process.env

  beforeEach(() => {
    process.env = { ...env }
    delete process.env.VERCEL
    delete process.env.TRUST_PROXY_HEADERS
    delete process.env.ALLOW_SOLVE_WITHOUT_ORIGIN
  })

  afterEach(() => {
    process.env = env
  })

  it("allows same-origin POST when Origin matches Host", () => {
    const req = post("https://app.example/api/solve", {
      Origin: "https://app.example",
      Host: "app.example",
    })
    assert.equal(rejectCrossOriginBrowserPost(req, jsonResponder), null)
  })

  it("allows POST without Origin in non-production", () => {
    process.env.NODE_ENV = "development"
    const req = post("https://app.example/api/solve", {
      Host: "app.example",
    })
    assert.equal(rejectCrossOriginBrowserPost(req, jsonResponder), null)
  })

  it("does not reject missing Origin before rate-limit (see rejectProductionPostWithoutOrigin)", () => {
    process.env.NODE_ENV = "production"
    const req = post("https://app.example/api/solve", {
      Host: "app.example",
    })
    assert.equal(rejectCrossOriginBrowserPost(req, jsonResponder), null)
  })

  it("rejects cross-origin browser POST", () => {
    const req = post("https://app.example/api/solve", {
      Origin: "https://evil.example",
      Host: "app.example",
    })
    const res = rejectCrossOriginBrowserPost(req, jsonResponder)
    assert.ok(res)
    assert.equal(res.status, 403)
  })

  it("rejects when Origin is present but Host is missing", () => {
    const req = post("https://app.example/api/solve", {
      Origin: "https://app.example",
    })
    const res = rejectCrossOriginBrowserPost(req, jsonResponder)
    assert.ok(res)
    assert.equal(res.status, 403)
  })

  it("rejects whitespace-only Origin before rate-limit (no missing-Origin path)", () => {
    const req = post("https://app.example/api/solve", {
      Origin: "   ",
      Host: "app.example",
    })
    const res = rejectCrossOriginBrowserPost(req, jsonResponder)
    assert.ok(res)
    assert.equal(res.status, 403)
  })

  it("rejects opaque sentinel Origin values before rate-limit", () => {
    process.env.NODE_ENV = "production"
    for (const origin of ["null", "not-a-url", "https://"]) {
      const req = post("https://app.example/api/solve", {
        Origin: origin,
        Host: "app.example",
      })
      const res = rejectCrossOriginBrowserPost(req, jsonResponder)
      assert.ok(res, `expected rejection for Origin: ${origin}`)
      assert.equal(res.status, 403)
    }
  })

  it("rejects invisible-only Origin (e.g. U+200B) before rate-limit", () => {
    // Node's Request rejects non-ByteString header values — simulate undici edge cases.
    const req = {
      headers: {
        get(name: string) {
          if (name === "origin") return "\u200B\uFEFF"
          if (name === "host") return "app.example"
          return null
        },
      },
    } as unknown as Request
    const res = rejectCrossOriginBrowserPost(req, jsonResponder)
    assert.ok(res)
    assert.equal(res.status, 403)
  })

  it("normalizes default HTTPS port on Host", () => {
    const req = post("https://app.example/api/solve", {
      Origin: "https://app.example",
      Host: "app.example:443",
    })
    assert.equal(rejectCrossOriginBrowserPost(req, jsonResponder), null)
  })

  it("ignores spoofable x-forwarded-proto when proxy headers are not trusted", () => {
    const req = post("https://app.example/api/solve", {
      Origin: "http://app.example",
      Host: "app.example",
      "x-forwarded-proto": "http",
    })
    const res = rejectCrossOriginBrowserPost(req, jsonResponder)
    assert.ok(res)
    assert.equal(res.status, 403)
  })

  it("ignores spoofable x-forwarded-host when not on Vercel", () => {
    const req = post("https://app.example/api/solve", {
      Origin: "https://app.example",
      Host: "app.example",
      "x-forwarded-host": "evil.example",
    })
    assert.equal(rejectCrossOriginBrowserPost(req, jsonResponder), null)
  })

  it("falls back to Host when x-forwarded-host is empty on Vercel", () => {
    process.env.VERCEL = "1"
    const req = post("https://app.example/api/solve", {
      Origin: "https://app.example",
      Host: "app.example",
      "x-forwarded-host": " , ",
    })
    assert.equal(rejectCrossOriginBrowserPost(req, jsonResponder), null)
  })

  it("falls back to Host when x-forwarded-host is invisible-only on Vercel", () => {
    process.env.VERCEL = "1"
    const req = {
      headers: {
        get(name: string) {
          const lower = name.toLowerCase()
          if (lower === "origin") return "https://app.example"
          if (lower === "host") return "app.example"
          if (lower === "x-forwarded-host") return "\u200B"
          return null
        },
      },
    } as unknown as Request
    assert.equal(rejectCrossOriginBrowserPost(req, jsonResponder), null)
  })

  it("matches Origin when x-forwarded-host pads host with zero-width on Vercel", () => {
    process.env.VERCEL = "1"
    const req = {
      url: "https://app.example/api/solve",
      headers: {
        get(name: string) {
          const lower = name.toLowerCase()
          if (lower === "origin") return "https://app.example"
          if (lower === "host") return "wrong.internal"
          if (lower === "x-forwarded-host") return "app.example\u200b"
          return null
        },
      },
    } as unknown as Request
    assert.equal(rejectCrossOriginBrowserPost(req, jsonResponder), null)
  })

  it("uses x-forwarded-host on Vercel when present", () => {
    process.env.VERCEL = "1"
    const req = post("https://app.example/api/solve", {
      Origin: "https://app.example",
      Host: "wrong.internal",
      "x-forwarded-host": "app.example",
    })
    assert.equal(rejectCrossOriginBrowserPost(req, jsonResponder), null)
  })

  it("rejects http Origin on https request URL", () => {
    const req = post("https://app.example/api/solve", {
      Origin: "http://app.example",
      Host: "app.example",
    })
    const res = rejectCrossOriginBrowserPost(req, jsonResponder)
    assert.ok(res)
    assert.equal(res.status, 403)
  })

  it("honors x-forwarded-proto https when zero-width chars pad the value (TLS termination)", () => {
    process.env.TRUST_PROXY_HEADERS = "1"
    const req = {
      url: "http://app.example/api/solve",
      headers: {
        get(name: string) {
          const lower = name.toLowerCase()
          if (lower === "origin") return "https://app.example"
          if (lower === "host") return "app.example"
          if (lower === "x-forwarded-proto") return "https\u200b"
          return null
        },
      },
    } as unknown as Request
    assert.equal(rejectCrossOriginBrowserPost(req, jsonResponder), null)
  })

  it("honors x-forwarded-proto https when request URL is http (TLS termination)", () => {
    process.env.TRUST_PROXY_HEADERS = "1"
    const req = post("http://app.example/api/solve", {
      Origin: "https://app.example",
      Host: "app.example",
      "x-forwarded-proto": "https",
    })
    assert.equal(rejectCrossOriginBrowserPost(req, jsonResponder), null)
  })

  it("rejects http Origin when x-forwarded-proto is https", () => {
    process.env.TRUST_PROXY_HEADERS = "1"
    const req = post("http://127.0.0.1/api/solve", {
      Origin: "http://app.example",
      Host: "app.example",
      "x-forwarded-proto": "https",
    })
    const res = rejectCrossOriginBrowserPost(req, jsonResponder)
    assert.ok(res)
    assert.equal(res.status, 403)
  })

  it("normalizes trailing dot on Host vs Origin host", () => {
    const req = post("https://app.example/api/solve", {
      Origin: "https://app.example",
      Host: "app.example.",
    })
    assert.equal(rejectCrossOriginBrowserPost(req, jsonResponder), null)
  })
})

describe("rejectProductionPostWithoutOrigin", () => {
  const env = process.env

  beforeEach(() => {
    process.env = { ...env }
    delete process.env.ALLOW_SOLVE_WITHOUT_ORIGIN
  })

  afterEach(() => {
    process.env = env
  })

  it("allows POST without Origin in non-production", () => {
    process.env.NODE_ENV = "development"
    const req = post("https://app.example/api/solve", {
      Host: "app.example",
    })
    assert.equal(rejectProductionPostWithoutOrigin(req, jsonResponder), null)
  })

  it("rejects POST without Origin in production", () => {
    process.env.NODE_ENV = "production"
    const req = post("https://app.example/api/solve", {
      Host: "app.example",
    })
    const res = rejectProductionPostWithoutOrigin(req, jsonResponder)
    assert.ok(res)
    assert.equal(res.status, 403)
  })

  it("allows POST without Origin in production when ALLOW_SOLVE_WITHOUT_ORIGIN=1", () => {
    process.env.NODE_ENV = "production"
    process.env.ALLOW_SOLVE_WITHOUT_ORIGIN = "1"
    const req = post("https://app.example/api/solve", {
      Host: "app.example",
    })
    assert.equal(rejectProductionPostWithoutOrigin(req, jsonResponder), null)
  })

  it("no-ops when Origin is present", () => {
    process.env.NODE_ENV = "production"
    const req = post("https://app.example/api/solve", {
      Origin: "https://app.example",
      Host: "app.example",
    })
    assert.equal(rejectProductionPostWithoutOrigin(req, jsonResponder), null)
  })

  it("does not treat opaque sentinel Origin as satisfying production Origin requirement", () => {
    process.env.NODE_ENV = "production"
    const req = post("https://app.example/api/solve", {
      Origin: "null",
      Host: "app.example",
    })
    const res = rejectProductionPostWithoutOrigin(req, jsonResponder)
    assert.ok(res)
    assert.equal(res.status, 403)
  })
})