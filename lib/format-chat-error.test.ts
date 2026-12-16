import { describe, it } from "node:test"
import assert from "node:assert/strict"
import {
  formatChatError,
  normalizeErrorName,
  recognizeApiPlainError,
  resolveSolveTransportError,
} from "./format-chat-error.ts"

describe("normalizeErrorName", () => {
  it("strips invisible padding from DOM error names", () => {
    assert.equal(normalizeErrorName("AbortError\u200b"), "AbortError")
    assert.equal(normalizeErrorName("\u200bTimeoutError"), "TimeoutError")
  })
})

describe("recognizeApiPlainError", () => {
  it("matches known API errors after stripping zero-width padding", () => {
    assert.equal(
      recognizeApiPlainError("Empty request body\u200b"),
      "Empty request body",
    )
    assert.equal(
      recognizeApiPlainError("\u200bToo many requests. Please try again later."),
      "Too many requests. Please try again later.",
    )
  })
})

describe("resolveSolveTransportError", () => {
  it("maps JSON error fields with invisible padding", () => {
    assert.equal(
      resolveSolveTransportError(400, "Empty request body\u200b", ""),
      "Empty request body",
    )
  })

  it("maps 429 X-Rate-Limit-Reason after stripping invisible padding", () => {
    assert.equal(
      resolveSolveTransportError(429, undefined, "", "bucket_capacity\u200b"),
      "Too many active clients. Please try again later.",
    )
  })

  it("prefers rate-limit reason over stale JSON error on 429", () => {
    assert.equal(
      resolveSolveTransportError(
        429,
        "Too many requests. Please try again later.",
        "",
        "bucket_capacity",
      ),
      "Too many active clients. Please try again later.",
    )
  })
})

describe("formatChatError", () => {
  it("maps transport JSON errors with invisible padding in error field", () => {
    const payload = JSON.stringify({
      error: "Empty request body\u200b",
    })
    assert.equal(
      formatChatError(payload),
      "Permintaan kosong. Silakan kirim soal Anda.",
    )
  })

  it("parses transport JSON when zero-width chars precede the object", () => {
    const payload = JSON.stringify({ error: "Empty request body" })
    assert.equal(
      formatChatError(`\u200b${payload}`),
      "Permintaan kosong. Silakan kirim soal Anda.",
    )
  })

  it("maps zod details with invisible padding", () => {
    const payload = JSON.stringify({
      error: "Invalid request",
      details: { messages: ["Exactly one text part required\u200b"] },
    })
    assert.equal(
      formatChatError(payload),
      "Permintaan tidak valid. Periksa soal atau gambar Anda. Teks soal wajib diisi.",
    )
  })

  it("skips whitespace-only detail entries before a valid zod message", () => {
    const payload = JSON.stringify({
      error: "Invalid request",
      details: {
        messages: ["   ", "Exactly one text part required"],
      },
    })
    assert.equal(
      formatChatError(payload),
      "Permintaan tidak valid. Periksa soal atau gambar Anda. Teks soal wajib diisi.",
    )
  })

  it("prefixes zod details when error field is absent", () => {
    const payload = JSON.stringify({
      details: { messages: ["Exactly one text part required"] },
    })
    assert.equal(
      formatChatError(payload),
      "Permintaan tidak valid. Periksa soal atau gambar Anda. Teks soal wajib diisi.",
    )
  })

  it("uses rateLimitReason base for detail-only JSON when error is stripped", () => {
    const payload = JSON.stringify({
      rateLimitReason: "bucket_capacity",
      details: { messages: ["Exactly one text part required"] },
    })
    assert.equal(
      formatChatError(payload),
      "Server sibuk. Silakan coba lagi nanti. Teks soal wajib diisi.",
    )
  })

  it("maps details when messages is a string instead of an array", () => {
    const payload = JSON.stringify({
      error: "Invalid request",
      details: { messages: "Exactly one text part required" },
    })
    assert.equal(
      formatChatError(payload),
      "Permintaan tidak valid. Periksa soal atau gambar Anda. Teks soal wajib diisi.",
    )
  })

  it("uses bucket_capacity copy when rateLimitReason has invisible padding", () => {
    const payload = JSON.stringify({
      retryAfterSec: 30,
      rateLimitReason: "bucket_capacity\u200b",
    })
    assert.equal(
      formatChatError(payload),
      "Server sibuk. Silakan coba lagi nanti. Coba lagi dalam 30 detik.",
    )
  })

  it("maps rateLimitReason without error or retryAfterSec", () => {
    const payload = JSON.stringify({
      rateLimitReason: "bucket_capacity",
    })
    assert.equal(
      formatChatError(payload),
      "Server sibuk. Silakan coba lagi nanti.",
    )
  })

  it("formats retry hints when retryAfterSec is a string with invisible padding", () => {
    const payload = JSON.stringify({
      error: "Too many requests. Please try again later.",
      retryAfterSec: "30\u200b",
    })
    assert.equal(
      formatChatError(payload),
      "Terlalu banyak permintaan. Silakan coba lagi nanti. Coba lagi dalam 30 detik.",
    )
  })

  it("prefers rateLimitReason over stale JSON error on 429 transport payload", () => {
    const payload = JSON.stringify({
      error: "Too many requests. Please try again later.",
      rateLimitReason: "bucket_capacity",
      retryAfterSec: 30,
    })
    assert.equal(
      formatChatError(payload),
      "Server sibuk. Silakan coba lagi nanti. Coba lagi dalam 30 detik.",
    )
  })

  it("recognizes cancelled requests when error field has invisible padding", () => {
    const payload = JSON.stringify({
      error: "Request cancelled.\u200b",
      name: "AbortError",
    })
    assert.equal(formatChatError(payload), "Permintaan dibatalkan.")
  })

  it("recognizes plain abort messages with invisible padding", () => {
    assert.equal(
      formatChatError("The operation was aborted.\u200b"),
      "Permintaan dibatalkan.",
    )
    assert.equal(formatChatError("\u200bAborted"), "Permintaan dibatalkan.")
  })

  it("maps offline fetch errors with invisible padding", () => {
    assert.equal(
      formatChatError("TypeError: Failed to fetch\u200b"),
      "Gagal menghubungi server. Periksa koneksi internet dan coba lagi.",
    )
    assert.equal(
      formatChatError("\u200bNetwork request failed"),
      "Gagal menghubungi server. Periksa koneksi internet dan coba lagi.",
    )
  })

  it("recognizes cancelled requests when name has invisible padding", () => {
    const payload = JSON.stringify({
      name: "AbortError\u200b",
    })
    assert.equal(formatChatError(payload), "Permintaan dibatalkan.")
  })

  it("maps timeout when name has invisible padding", () => {
    const payload = JSON.stringify({
      name: "TimeoutError\u200b",
    })
    assert.equal(
      formatChatError(payload),
      "Permintaan terlalu lama. Silakan coba lagi.",
    )
  })

  it("recognizes plain timeout messages with invisible padding", () => {
    assert.equal(
      formatChatError("The operation timed out.\u200b"),
      "Permintaan terlalu lama. Silakan coba lagi.",
    )
    assert.equal(
      formatChatError("\u200bTimeoutError"),
      "Permintaan terlalu lama. Silakan coba lagi.",
    )
  })
})