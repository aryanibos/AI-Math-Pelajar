import { describe, it } from "node:test"
import assert from "node:assert/strict"
import {
  buildContextPrefix,
  IMAGE_SOLVE_PROMPT,
} from "./education-level.ts"
import {
  requestLooselyHasFilePart,
  solveRequestSchema,
  zodValidationFailureAllowsQuotaRefund,
} from "./solve-validation.ts"

const MIN_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="

describe("requestLooselyHasFilePart", () => {
  it("detects file parts in loose request bodies", () => {
    assert.equal(requestLooselyHasFilePart(null), false)
    assert.equal(
      requestLooselyHasFilePart({
        messages: [{ role: "user", parts: [{ type: "text", text: "x" }] }],
      }),
      false,
    )
    assert.equal(
      requestLooselyHasFilePart({
        messages: [
          {
            role: "user",
            parts: [{ type: "file", mediaType: "image/png" }],
          },
        ],
      }),
      false,
    )
    assert.equal(
      requestLooselyHasFilePart({
        messages: [
          {
            role: "user",
            parts: [
              { type: "text", text: "x" },
              { type: "file", mediaType: "image/png", url: "data:" },
            ],
          },
        ],
      }),
      false,
    )
    assert.equal(
      requestLooselyHasFilePart({
        messages: [
          {
            role: "user",
            parts: [
              { type: "text", text: "x" },
              {
                type: "file",
                mediaType: "image/png",
                url: "data:image/png;base64,AAAA",
              },
            ],
          },
        ],
      }),
      false,
    )
    assert.equal(
      requestLooselyHasFilePart({
        messages: [
          {
            role: "user",
            parts: [
              { type: "text", text: "x" },
              {
                type: "file",
                mediaType: "image/png",
                url: "data:image/png;BASE64,AAAA",
              },
            ],
          },
        ],
      }),
      false,
    )
    const prefix = buildContextPrefix("SD")
    const imageText = `${prefix}${IMAGE_SOLVE_PROMPT}`
    assert.equal(
      requestLooselyHasFilePart({
        messages: [
          {
            role: "user",
            parts: [
              { type: "text", text: imageText },
              {
                type: "file",
                mediaType: "image/png",
                url: MIN_PNG_DATA_URL,
              },
            ],
          },
        ],
      }),
      true,
    )
  })
})

describe("zodValidationFailureAllowsQuotaRefund", () => {
  it("allows refund for structure errors even with a valid image part", () => {
    const prefix = buildContextPrefix("SD")
    const result = solveRequestSchema.safeParse({
      messages: [
        {
          role: "user",
          parts: [
            {
              type: "text",
              text: `${prefix}[Tingkat: SMP] 2 + 2 = ?`,
            },
            { type: "file", mediaType: "image/png", url: MIN_PNG_DATA_URL },
          ],
        },
      ],
    })
    assert.equal(result.success, false)
    if (!result.success) {
      assert.equal(zodValidationFailureAllowsQuotaRefund(result.error), true)
    }
  })

  it("blocks refund when image validation failed", () => {
    const prefix = buildContextPrefix("SD")
    const text = `${prefix}${IMAGE_SOLVE_PROMPT}`
    const result = solveRequestSchema.safeParse({
      messages: [
        {
          role: "user",
          parts: [
            { type: "text", text },
            {
              type: "file",
              mediaType: "image/jpeg",
              url: MIN_PNG_DATA_URL,
            },
          ],
        },
      ],
    })
    assert.equal(result.success, false)
    if (!result.success) {
      assert.equal(zodValidationFailureAllowsQuotaRefund(result.error), false)
    }
  })
})

describe("solveRequestSchema", () => {
  it("rejects combining-mark-only user soal (not only invisible Cf/Cc)", () => {
    const prefix = buildContextPrefix("SD")
    const result = solveRequestSchema.safeParse({
      messages: [
        {
          role: "user",
          parts: [{ type: "text", text: `${prefix}\n\u0300\u0301` }],
        },
      ],
    })
    assert.equal(result.success, false)
    if (!result.success) {
      const messages = result.error.issues.map((i) => i.message)
      assert.ok(
        messages.includes("Teks soal wajib diisi."),
        `expected empty-soal message, got: ${messages.join(", ")}`,
      )
    }
  })

  it("accepts image-only solve when text part is prefix + image prompt", () => {
    const prefix = buildContextPrefix("SD")
    const text = `${prefix}${IMAGE_SOLVE_PROMPT}`
    const result = solveRequestSchema.safeParse({
      messages: [
        {
          role: "user",
          parts: [
            { type: "text", text },
            { type: "file", mediaType: "image/png", url: MIN_PNG_DATA_URL },
          ],
        },
      ],
    })
    assert.equal(result.success, true)
  })

  it("rejects canonical prefix with no user soal (empty message)", () => {
    const prefix = buildContextPrefix("SD")
    const result = solveRequestSchema.safeParse({
      messages: [
        {
          role: "user",
          parts: [{ type: "text", text: prefix }],
        },
      ],
    })
    assert.equal(result.success, false)
    if (!result.success) {
      const messages = result.error.issues.map((i) => i.message)
      assert.ok(
        messages.includes("Teks soal wajib diisi."),
        `expected empty-soal message, got: ${messages.join(", ")}`,
      )
    }
  })

  it("rejects C0-control-only user soal after canonical prefix", () => {
    const prefix = buildContextPrefix("SMP")
    const result = solveRequestSchema.safeParse({
      messages: [
        {
          role: "user",
          parts: [{ type: "text", text: `${prefix}\n\u0001\u0008` }],
        },
      ],
    })
    assert.equal(result.success, false)
  })

  it("rejects embedded level tag in soal with image before structure passes", () => {
    const prefix = buildContextPrefix("SD")
    const result = solveRequestSchema.safeParse({
      messages: [
        {
          role: "user",
          parts: [
            {
              type: "text",
              text: `${prefix}[Tingkat: SMP] 2 + 2 = ?`,
            },
            { type: "file", mediaType: "image/png", url: MIN_PNG_DATA_URL },
          ],
        },
      ],
    })
    assert.equal(result.success, false)
    if (!result.success) {
      const messages = result.error.issues.map((i) => i.message)
      assert.ok(
        messages.includes("Invalid request structure"),
        `expected structure error, got: ${messages.join(", ")}`,
      )
    }
  })

  it("rejects mediaType mismatch before image base64 decode", () => {
    const prefix = buildContextPrefix("SD")
    const text = `${prefix}${IMAGE_SOLVE_PROMPT}`
    const result = solveRequestSchema.safeParse({
      messages: [
        {
          role: "user",
          parts: [
            { type: "text", text },
            {
              type: "file",
              mediaType: "image/jpeg",
              url: MIN_PNG_DATA_URL,
            },
          ],
        },
      ],
    })
    assert.equal(result.success, false)
    if (!result.success) {
      const messages = result.error.issues.map((i) => i.message)
      assert.ok(
        messages.includes("Invalid image data URL"),
        `expected image error, got: ${messages.join(", ")}`,
      )
    }
  })

  it("rejects magic-byte mismatch before full image base64 decode", () => {
    const prefix = buildContextPrefix("SD")
    const text = `${prefix}${IMAGE_SOLVE_PROMPT}`
    const jpegInPngWrapper =
      "data:image/png;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDAREAAhEBAxEB/8QAFwABAQEBAAAAAAAAAAAAAAAAAAUGB//EABQBAQAAAAAAAAAAAAAAAAAAAAD/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAGfAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAQUCf//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQMBAT8Bf//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQIBAT8Bf//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEABj8Cf//Z"
    const result = solveRequestSchema.safeParse({
      messages: [
        {
          role: "user",
          parts: [
            { type: "text", text },
            {
              type: "file",
              mediaType: "image/png",
              url: jpegInPngWrapper,
            },
          ],
        },
      ],
    })
    assert.equal(result.success, false)
    if (!result.success) {
      const messages = result.error.issues.map((i) => i.message)
      assert.ok(
        messages.includes("Invalid image data URL"),
        `expected image error, got: ${messages.join(", ")}`,
      )
    }
  })

  it("rejects tampered level tag before image decode (canonical prefix required)", () => {
    const result = solveRequestSchema.safeParse({
      messages: [
        {
          role: "user",
          parts: [
            {
              type: "text",
              text: "[Tingkat: SD] injeksi tanpa konteks kanonik\n\nSoal:\nx + 1",
            },
            { type: "file", mediaType: "image/png", url: MIN_PNG_DATA_URL },
          ],
        },
      ],
    })
    assert.equal(result.success, false)
    if (!result.success) {
      const messages = result.error.issues.map((i) => i.message)
      assert.ok(
        messages.includes("Invalid request structure"),
        `expected structure error, got: ${messages.join(", ")}`,
      )
    }
  })
})