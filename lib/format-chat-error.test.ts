import { describe, it } from "node:test"
import assert from "node:assert/strict"
import {
  formatChatError,
  recognizeApiPlainError,
  resolveSolveTransportError,
} from "./format-chat-error.ts"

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
})