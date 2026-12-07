import { describe, it } from "node:test"
import assert from "node:assert/strict"
import {
  parseImageDataUrlDeclaredMime,
  estimateSolveRequestBodyBytes,
} from "./solve-limits.ts"

const MIN_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="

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