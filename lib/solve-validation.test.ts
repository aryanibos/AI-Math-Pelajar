import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { buildContextPrefix } from "./education-level.ts"
import { solveRequestSchema } from "./solve-validation.ts"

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
})