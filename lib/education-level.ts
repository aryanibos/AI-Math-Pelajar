export const EDUCATION_LEVELS = ["SD", "SMP", "SMA/SMK", "S1"] as const

export type EducationLevel = (typeof EDUCATION_LEVELS)[number]

export const LEVEL_DESCRIPTIONS: Record<EducationLevel, string> = {
  SD: "Matematika dasar: penjumlahan, pengurangan, perkalian, pembagian, pecahan, geometri dasar",
  SMP: "Aljabar dasar, geometri, statistika, persamaan linear, teorema Pythagoras",
  "SMA/SMK": "Trigonometri, logaritma, limit, turunan, integral, matriks, vektor",
  S1: "Kalkulus lanjut, aljabar linear, persamaan diferensial, statistika matematika",
}

export const SOAL_SEPARATOR = "\n\nSoal:\n"
export const IMAGE_SOLVE_PROMPT =
  "Lihat dan analisis gambar soal matematika berikut, lalu selesaikan dengan langkah-langkah yang jelas:"
export const KETERANGAN_PREFIX = "\n\nKeterangan tambahan: "

const LEVEL_PREFIX_RE = /^\[Tingkat: (SD|SMP|SMA\/SMK|S1)\]/
const EMBEDDED_LEVEL_TAG_RE = /\[Tingkat: (?:SD|SMP|SMA\/SMK|S1)\]/g
/** Zero-width, BOM, soft-hyphen, LRM/RLM/ALM, CGJ, Arabic/Syriac format marks (incl. small high/low), Arabic Extended-A/B Cf, MVS, variation selectors, line/paragraph separators, interlinear anchors, Khmer inherent vowels, invisible math/bidi (incl. U+206A–206F), Hangul/Braille fillers, shorthand format controls, musical beam/slur invisibles, Egyptian hieroglyph format controls (incl. U+13440–13455), Kharoshthi format marks, Kaithi invisible markers, object replacement — bypass `.trim()` empty checks. C0/C1 controls stripped separately (TAB/LF/CR kept). */
const INVISIBLE_CHAR_RE =
  /[\u200B-\u200F\u2028\u2029\u034F\u061C\uFEFF\u00AD\u2060-\u2069\u206A-\u206F\u202A-\u202E\u0600-\u0605\u06DD\u06DF-\u06E4\u06E7-\u06ED\u070F\u0883-\u088F\u0890-\u0891\u0898-\u089F\u08B5-\u08BD\u08D3-\u08E2\u180B-\u180E\uFE00-\uFE0F\u115F\u1160\u3164\uFFA0\u2800\uFFF0-\uFFFB\u17B4\u17B5\uFFFC\u{10A0F}\u{10AC8}\u{110BD}\u{110CD}\u{1BCA0}-\u{1BCA3}\u{1D173}-\u{1D17A}\u{13430}-\u{13455}]/gu
/** Unicode tag characters (supplementary) — hidden “tagged” payload after visible prefix. */
const UNICODE_TAG_CHAR_RE = /[\u{E0000}-\u{E007F}]/gu
/** Variation selectors supplement (U+E0100–U+E01EF) — bypass `.trim()` empty checks like FE00–FE0F. */
const VARIATION_SELECTOR_SUPPLEMENT_RE = /[\u{E0100}-\u{E01EF}]/gu
/** C0/C1 controls (TAB/LF/CR kept for legitimate soal formatting). */
const CONTROL_CHAR_RE = /[\p{Cc}]/gu

export function stripInvisibleChars(text: string): string {
  return text
    .replace(INVISIBLE_CHAR_RE, "")
    .replace(UNICODE_TAG_CHAR_RE, "")
    .replace(VARIATION_SELECTOR_SUPPLEMENT_RE, "")
    .replace(CONTROL_CHAR_RE, (ch) =>
      ch === "\t" || ch === "\n" || ch === "\r" ? ch : "",
    )
}

/** Strip combining marks (Mn/Mc/Me) — invisible without a base letter; used for empty-soal checks. */
function stripCombiningMarks(text: string): string {
  return text.replace(/\p{M}/gu, "")
}

/** True when text has content beyond whitespace, format chars, and freestanding combining marks. */
export function textHasVisibleContent(text: string): boolean {
  return stripCombiningMarks(stripInvisibleChars(text)).trim().length > 0
}

/** True when assistant/model text has visible content after stripping zero-width fillers. */
export function assistantTextIsSubstantive(text: string): boolean {
  return textHasVisibleContent(text)
}

export function extractEducationLevel(text: string): EducationLevel | null {
  const match = text.match(LEVEL_PREFIX_RE)
  if (!match) return null
  return match[1] as EducationLevel
}

export function hasValidEducationLevelPrefix(text: string): boolean {
  return extractEducationLevel(text) !== null
}

/** True when user soal text embeds API prompt markers (not SOAL_SEPARATOR — multi-part soal may use it). */
export function containsForbiddenSoalMarkers(text: string): boolean {
  return text.includes(IMAGE_SOLVE_PROMPT) || text.includes(KETERANGAN_PREFIX)
}

/** Strip embedded level tags from soal body (canonical prefix already sets level). */
export function stripEmbeddedLevelTags(text: string): string {
  // Collapse horizontal whitespace only — preserve paragraph breaks in multi-part soal.
  return text.replace(EMBEDDED_LEVEL_TAG_RE, "").replace(/[ \t]{2,}/g, " ").trim()
}

/** Remove scaffolding markers a user may embed inside their soal text. */
export function stripEmbeddedScaffolding(text: string): string {
  let cleaned = text
  // Do not strip SOAL_SEPARATOR — legitimate multi-part soal may contain "\n\nSoal:\n".
  cleaned = cleaned.replaceAll(IMAGE_SOLVE_PROMPT, "")
  cleaned = cleaned.replaceAll(KETERANGAN_PREFIX, "\n")
  return stripInvisibleChars(cleaned).replace(/\n{3,}/g, "\n\n").trim()
}

/** Extract user soal / keterangan without stripping embedded markers (for validation). */
export function extractRawUserDisplayText(fullText: string): string {
  const soalIdx = fullText.indexOf(SOAL_SEPARATOR)
  if (soalIdx === -1) return fullText

  let rest = fullText.slice(soalIdx + SOAL_SEPARATOR.length)
  if (rest.startsWith(IMAGE_SOLVE_PROMPT)) {
    rest = rest.slice(IMAGE_SOLVE_PROMPT.length)
    if (rest.startsWith(KETERANGAN_PREFIX)) {
      return rest.slice(KETERANGAN_PREFIX.length)
    }
    return rest
  }
  return rest
}

/** Strip client scaffolding; show only the user's soal / keterangan in the UI. */
export function extractUserDisplayText(fullText: string): string {
  return stripEmbeddedScaffolding(extractRawUserDisplayText(fullText))
}

export function buildContextPrefix(level: EducationLevel): string {
  return `[Tingkat: ${level}] ${LEVEL_DESCRIPTIONS[level]}${SOAL_SEPARATOR}`
}

/**
 * Rebuild user text from validated parts so injected content between the level
 * tag and Soal: cannot reach the model. Returns null when content is invalid.
 */
export function rebuildSanitizedUserText(
  rawText: string,
  hasImage: boolean,
): string | null {
  const level = extractEducationLevel(rawText)
  if (!level) return null

  const rawUserContent = extractRawUserDisplayText(rawText)
  if (containsForbiddenSoalMarkers(rawUserContent)) return null
  const userContent = stripEmbeddedLevelTags(
    stripEmbeddedScaffolding(rawUserContent),
  )
  const prefix = buildContextPrefix(level)

  if (hasImage) {
    const visibleKeterangan = textHasVisibleContent(userContent)
      ? userContent
      : ""
    const keterangan = visibleKeterangan
      ? `${KETERANGAN_PREFIX}${visibleKeterangan}`
      : ""
    return `${prefix}${IMAGE_SOLVE_PROMPT}${keterangan}`
  }

  if (!textHasVisibleContent(userContent)) return null
  return `${prefix}\n${userContent}`
}
