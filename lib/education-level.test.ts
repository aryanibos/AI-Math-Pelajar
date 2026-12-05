import { describe, it } from "node:test"
import assert from "node:assert/strict"
import {
  assistantTextIsSubstantive,
  buildContextPrefix,
  IMAGE_SOLVE_PROMPT,
  KETERANGAN_PREFIX,
  rebuildSanitizedUserText,
} from "./education-level.ts"

describe("assistantTextIsSubstantive", () => {
  it("rejects empty, whitespace-only, and invisible-only output", () => {
    assert.equal(assistantTextIsSubstantive(""), false)
    assert.equal(assistantTextIsSubstantive("   \n\t"), false)
    assert.equal(assistantTextIsSubstantive("\u200B\u200B"), false)
    assert.equal(assistantTextIsSubstantive("\u3164"), false)
    assert.equal(assistantTextIsSubstantive("\u2063"), false)
    assert.equal(assistantTextIsSubstantive("\u2060"), false)
    assert.equal(assistantTextIsSubstantive("\u2064"), false)
    assert.equal(assistantTextIsSubstantive("\u2061\u2062"), false)
    assert.equal(assistantTextIsSubstantive("\u2066\u2069"), false)
    assert.equal(assistantTextIsSubstantive("\u206a\u206f"), false)
    assert.equal(assistantTextIsSubstantive("\u202a\u202e"), false)
    assert.equal(assistantTextIsSubstantive("\u115f\u1160"), false)
    assert.equal(assistantTextIsSubstantive("\uffa0"), false)
    assert.equal(assistantTextIsSubstantive("\u2800\u2800"), false)
    assert.equal(assistantTextIsSubstantive("\u200e\u200f"), false)
    assert.equal(assistantTextIsSubstantive("\u061c"), false)
    assert.equal(assistantTextIsSubstantive("\u034f"), false)
    assert.equal(assistantTextIsSubstantive("\ufff9\ufff9"), false)
    assert.equal(assistantTextIsSubstantive("\u17b4\u17b5"), false)
    assert.equal(
      assistantTextIsSubstantive(
        String.fromCodePoint(0xe0020, 0xe0021),
      ),
      false,
    )
    assert.equal(assistantTextIsSubstantive(String.fromCodePoint(0xe0002)), false)
    assert.equal(assistantTextIsSubstantive("\u180b\u180d"), false)
    assert.equal(assistantTextIsSubstantive("\ufe00\ufe0f"), false)
    assert.equal(assistantTextIsSubstantive("\ufff0\ufff8"), false)
    assert.equal(
      assistantTextIsSubstantive(String.fromCodePoint(0x1bca0, 0x1bca1)),
      false,
    )
    assert.equal(
      assistantTextIsSubstantive(String.fromCodePoint(0xe0100, 0xe01ef)),
      false,
    )
    assert.equal(assistantTextIsSubstantive(String.fromCodePoint(0xe0101)), false)
    assert.equal(
      assistantTextIsSubstantive(String.fromCodePoint(0x1d173, 0x1d17a)),
      false,
    )
    assert.equal(
      assistantTextIsSubstantive(String.fromCodePoint(0x13430, 0x1343f)),
      false,
    )
    assert.equal(assistantTextIsSubstantive(String.fromCodePoint(0x110bd)), false)
    assert.equal(assistantTextIsSubstantive("\uFFFC"), false)
    assert.equal(assistantTextIsSubstantive("\u0600\u0605"), false)
    assert.equal(assistantTextIsSubstantive("\u06dd"), false)
    assert.equal(assistantTextIsSubstantive("\u070f"), false)
    assert.equal(assistantTextIsSubstantive(String.fromCodePoint(0x890, 0x891)), false)
    assert.equal(assistantTextIsSubstantive(String.fromCodePoint(0x8e2)), false)
    assert.equal(assistantTextIsSubstantive("\u2028\u2029"), false)
    assert.equal(assistantTextIsSubstantive("\u06df\u06e4"), false)
    assert.equal(assistantTextIsSubstantive("\u06e7\u06ed"), false)
    assert.equal(assistantTextIsSubstantive("\u0883\u088f"), false)
    assert.equal(assistantTextIsSubstantive("\u08d3\u08e1"), false)
    assert.equal(assistantTextIsSubstantive(String.fromCodePoint(0x10a0f)), false)
    assert.equal(
      assistantTextIsSubstantive(String.fromCodePoint(0x13440, 0x13455)),
      false,
    )
    assert.equal(assistantTextIsSubstantive(" \u200B \u3164 "), false)
    assert.equal(assistantTextIsSubstantive("\u0300\u0301\u0302"), false)
    assert.equal(
      assistantTextIsSubstantive(String.fromCodePoint(0x1a60, 0x1a61)),
      false,
    )
    assert.equal(assistantTextIsSubstantive("\u0000"), false)
    assert.equal(assistantTextIsSubstantive("\u0001\u0008"), false)
    assert.equal(assistantTextIsSubstantive("\u001f"), false)
    assert.equal(assistantTextIsSubstantive("\u007f"), false)
    assert.equal(assistantTextIsSubstantive("\u009f"), false)
  })

  it("accepts visible text even with leading invisible chars", () => {
    assert.equal(assistantTextIsSubstantive("\u200Bx = 1"), true)
    assert.equal(assistantTextIsSubstantive("Jawaban: 42"), true)
  })
})

describe("rebuildSanitizedUserText (image keterangan)", () => {
  it("drops invisible-only keterangan (combining marks, Cf, controls)", () => {
    const prefix = buildContextPrefix("SD")
    const imageStem = `${prefix}${IMAGE_SOLVE_PROMPT}`
    const invisibleOnly = [
      "\u0300\u0301",
      "\u200B\u3164",
      "\u0000\u0001",
    ]
    for (const filler of invisibleOnly) {
      const raw = `${imageStem}${KETERANGAN_PREFIX}${filler}`
      const rebuilt = rebuildSanitizedUserText(raw, true)
      assert.equal(rebuilt, imageStem, `expected no keterangan for ${JSON.stringify(filler)}`)
    }
  })

  it("keeps visible keterangan on image solves", () => {
    const prefix = buildContextPrefix("SD")
    const raw = `${prefix}${IMAGE_SOLVE_PROMPT}${KETERANGAN_PREFIX}lihat sudut kanan`
    assert.equal(rebuildSanitizedUserText(raw, true), raw)
  })
})