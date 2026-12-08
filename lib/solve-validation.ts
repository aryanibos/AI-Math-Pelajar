import { z } from "zod"
import {
  buildContextPrefix,
  containsForbiddenSoalMarkers,
  extractEducationLevel,
  extractRawUserDisplayText,
  IMAGE_SOLVE_PROMPT,
  rebuildSanitizedUserText,
  stripEmbeddedLevelTags,
  stripEmbeddedScaffolding,
  stripInvisibleChars,
  SOAL_SEPARATOR,
  textHasVisibleContent,
} from "./education-level"
import {
  ALLOWED_IMAGE_MIME_REGEX,
  DATA_URL_IMAGE_RE,
  estimateDataUrlBytes,
  filePartUrlMayReachImageDecode,
  imageDataUrlPassesPreDecodeChecks,
  verifyImageDataUrlFullDecode,
  MAX_IMAGE_BYTES,
  MAX_MESSAGES,
  MAX_TEXT_CHARS,
  normalizeImageMime,
} from "./solve-limits"

export { isValidImageDataUrl } from "./solve-limits"

const dataUrlImageSchema = z
  .string()
  .regex(DATA_URL_IMAGE_RE, "Invalid image data URL")
  .refine((url) => estimateDataUrlBytes(url) <= MAX_IMAGE_BYTES, {
    message: `Image must be at most ${MAX_IMAGE_BYTES / (1024 * 1024)}MB`,
  })
  // Full decode in `refineUserTextSemantics` via verifyImageDataUrlFullDecode after rate limit.

function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n")
}

/** Visible user soal on the text part (prefix / image stem excluded; image pairing checked in superRefine). */
function userSoalPassesTextPartPipe(normalizedText: string): boolean {
  const level = extractEducationLevel(normalizedText)
  if (!level) return false
  const prefix = buildContextPrefix(level)
  if (!normalizedText.startsWith(prefix)) return false
  if (normalizedText.slice(prefix.length).startsWith(IMAGE_SOLVE_PROMPT)) {
    return true
  }
  const rawUser = extractRawUserDisplayText(normalizedText)
  const userContent = stripEmbeddedLevelTags(stripEmbeddedScaffolding(rawUser))
  return textHasVisibleContent(userContent)
}

const textPartSchema = z.object({
  type: z.literal("text"),
  text: z
    .string()
    .transform((s) =>
      normalizeLineEndings(stripInvisibleChars(s)).trimStart(),
    )
    .pipe(
      z
        .string()
        .max(MAX_TEXT_CHARS, {
          message: `Teks soal maksimal ${MAX_TEXT_CHARS.toLocaleString("id-ID")} karakter.`,
        })
        .refine((s) => userSoalPassesTextPartPipe(s), {
          message: "Teks soal wajib diisi.",
        }),
    ),
})

const filePartSchema = z
  .object({
    type: z.literal("file"),
    mediaType: z.string().regex(ALLOWED_IMAGE_MIME_REGEX),
    url: dataUrlImageSchema,
  })
  .refine(
    (part) => {
      const fromUrl = part.url.match(/^data:(image\/[^;]+)/i)?.[1]
      if (!fromUrl) return false
      return normalizeImageMime(fromUrl) === normalizeImageMime(part.mediaType)
    },
    { message: "mediaType must match the image data URL" },
  )
  .transform((part) => ({
    ...part,
    mediaType: normalizeImageMime(part.mediaType),
  }))

const messagePartSchema = z.union([textPartSchema, filePartSchema])

/** Cheap structural checks before expensive image base64 decode. */
const rawPartLoose = z.object({ type: z.string() }).passthrough()

/** Text/injection checks on loose parts — before expensive image base64 decode. */
function refineUserTextSemantics(
  parts: z.infer<typeof rawPartLoose>[],
  ctx: z.RefinementCtx,
  pathPrefix: (string | number)[] = [],
) {
  const textParts = parts.filter((p) => p.type === "text")
  const fileParts = parts.filter((p) => p.type === "file")
  if (textParts.length !== 1 || fileParts.length > 1) return
  const textPart = textParts[0]
  if (!textPart) return

  if (typeof textPart.text !== "string") {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Invalid request structure",
      path: [...pathPrefix, "parts"],
    })
    return
  }

  const normalizedText = normalizeLineEndings(
    stripInvisibleChars(textPart.text),
  ).trimStart()
  const level = extractEducationLevel(normalizedText)
  const prefix = level ? buildContextPrefix(level) : null
  if (prefix && normalizedText.startsWith(prefix)) {
    if (!userSoalPassesTextPartPipe(normalizedText)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Teks soal wajib diisi.",
        path: [...pathPrefix, "parts"],
      })
      return
    }
  } else if (!textHasVisibleContent(normalizedText)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Teks soal wajib diisi.",
      path: [...pathPrefix, "parts"],
    })
    return
  }
  if (normalizedText.length > MAX_TEXT_CHARS) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `Teks soal maksimal ${MAX_TEXT_CHARS.toLocaleString("id-ID")} karakter.`,
      path: [...pathPrefix, "parts"],
    })
    return
  }

  const hasImage = fileParts.length === 1
  if (!level || !prefix || !normalizedText.startsWith(prefix)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Invalid request structure",
      path: [...pathPrefix, "parts"],
    })
    return
  }

  const rawUserContent = extractRawUserDisplayText(normalizedText)
  if (containsForbiddenSoalMarkers(rawUserContent)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Invalid request structure",
      path: [...pathPrefix, "parts"],
    })
    return
  }

  const soalIdx = normalizedText.indexOf(SOAL_SEPARATOR)
  if (
    !hasImage &&
    soalIdx !== -1 &&
    normalizedText
      .slice(soalIdx + SOAL_SEPARATOR.length)
      .startsWith(IMAGE_SOLVE_PROMPT)
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Invalid request structure",
      path: [...pathPrefix, "parts"],
    })
    return
  }

  const sanitized = rebuildSanitizedUserText(normalizedText, hasImage)
  if (sanitized === null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Teks soal wajib diisi.",
      path: [...pathPrefix, "parts"],
    })
    return
  }
  if (normalizedText !== sanitized) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Invalid request structure",
      path: [...pathPrefix, "parts"],
    })
    return
  }

  for (const filePart of fileParts) {
    if (
      typeof filePart.url !== "string" ||
      typeof filePart.mediaType !== "string"
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Invalid request structure",
        path: [...pathPrefix, "parts"],
      })
      return
    }
    if (!ALLOWED_IMAGE_MIME_REGEX.test(filePart.mediaType)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Invalid image data URL",
        path: [...pathPrefix, "parts"],
      })
      return
    }
    if (!DATA_URL_IMAGE_RE.test(filePart.url)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Invalid image data URL",
        path: [...pathPrefix, "parts"],
      })
      return
    }
    if (estimateDataUrlBytes(filePart.url) > MAX_IMAGE_BYTES) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Image must be at most ${MAX_IMAGE_BYTES / (1024 * 1024)}MB`,
        path: [...pathPrefix, "parts"],
      })
      return
    }
    const declaredInUrl = filePart.url.match(/^data:(image\/[^;]+)/i)?.[1]
    if (
      !declaredInUrl ||
      normalizeImageMime(declaredInUrl) !== normalizeImageMime(filePart.mediaType)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Invalid image data URL",
        path: [...pathPrefix, "parts"],
      })
      return
    }
    if (!imageDataUrlPassesPreDecodeChecks(filePart.url)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Invalid image data URL",
        path: [...pathPrefix, "parts"],
      })
      return
    }
    if (!verifyImageDataUrlFullDecode(filePart.url)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Invalid image data URL",
        path: [...pathPrefix, "parts"],
      })
      return
    }
  }
}

/** AI SDK may send file-before-text; normalize to text-first for validation. */
function normalizeMessagePartOrder(parts: unknown): unknown {
  if (!Array.isArray(parts) || parts.length !== 2) return parts
  const isText = (p: unknown) =>
    typeof p === "object" && p !== null && (p as { type?: string }).type === "text"
  const isFile = (p: unknown) =>
    typeof p === "object" && p !== null && (p as { type?: string }).type === "file"
  if (isText(parts[0])) return parts
  const textPart = parts.find(isText)
  const filePart = parts.find(isFile)
  if (textPart && filePart) return [textPart, filePart]
  return parts
}

const messagePartsSchema = z
  .array(rawPartLoose)
  .min(1)
  .max(2)
  .superRefine((parts, ctx) => {
    const textParts = parts.filter((p) => p.type === "text")
    const fileParts = parts.filter((p) => p.type === "file")
    if (textParts.length !== 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Exactly one text part required",
        path: [],
      })
    }
    if (fileParts.length > 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "At most one image allowed",
        path: [],
      })
    }
    refineUserTextSemantics(parts, ctx)
  })
  .pipe(z.array(messagePartSchema))

const uiMessageSchema = z.object({
  // Reject client-supplied assistant/system messages (prompt injection).
  role: z.literal("user"),
  parts: z.preprocess(normalizeMessagePartOrder, messagePartsSchema),
})

export const solveRequestSchema = z.object({
  messages: z.array(uiMessageSchema).min(1).max(MAX_MESSAGES),
})

export type SolveRequest = z.infer<typeof solveRequestSchema>

const IMAGE_VALIDATION_FAILURE_MESSAGES = new Set([
  "Invalid image data URL",
  "mediaType must match the image data URL",
])

function isImageValidationFailureMessage(message: string): boolean {
  if (IMAGE_VALIDATION_FAILURE_MESSAGES.has(message)) return true
  return message.startsWith("Image must be at most")
}

/**
 * True when Zod 400 should refund rate-limit quota.
 * Image-decode failures are not refunded; text/structure mistakes are, even with a valid-looking file part.
 */
export function zodValidationFailureAllowsQuotaRefund(error: z.ZodError): boolean {
  const flat = zodFieldErrors(error)
  for (const key of Object.keys(flat)) {
    for (const msg of flat[key] ?? []) {
      if (isImageValidationFailureMessage(msg)) return false
    }
  }
  return true
}

/** True when raw JSON includes a file part that may run image validation/decode (quota not refunded on 400). */
export function requestLooselyHasFilePart(body: unknown): boolean {
  if (!body || typeof body !== "object" || !("messages" in body)) return false
  const messages = (body as { messages?: unknown }).messages
  if (!Array.isArray(messages)) return false
  for (const message of messages) {
    if (!message || typeof message !== "object" || !("parts" in message)) {
      continue
    }
    const parts = (message as { parts?: unknown }).parts
    if (!Array.isArray(parts)) continue
    for (const part of parts) {
      if (!part || typeof part !== "object") continue
      if ((part as { type?: string }).type !== "file") continue
      const url = (part as { url?: unknown }).url
      if (typeof url === "string" && filePartUrlMayReachImageDecode(url)) return true
    }
  }
  return false
}

/** Flatten Zod issues, including nested union branch errors, for API responses. */
export function zodFieldErrors(error: z.ZodError): Record<string, string[]> {
  const out: Record<string, string[]> = {}

  function collect(issues: z.ZodIssue[], prefix: (string | number)[] = []) {
    for (const issue of issues) {
      if (issue.code === "invalid_union" && issue.unionErrors) {
        // Report only the closest-matching branch — not every union arm.
        let best = issue.unionErrors[0]
        let bestCount = Number.POSITIVE_INFINITY
        for (const unionError of issue.unionErrors) {
          const count = unionError.issues.length
          if (count < bestCount) {
            bestCount = count
            best = unionError
          }
        }
        if (best) collect(best.issues, prefix)
        continue
      }
      const path = [...prefix, ...issue.path]
      const key = path.length > 0 ? path.join(".") : "messages"
      const messages = out[key] ?? []
      if (!messages.includes(issue.message)) {
        messages.push(issue.message)
      }
      out[key] = messages
    }
  }

  collect(error.issues)
  return out
}

/** Collapse Zod paths to a single bucket for API responses (no field-path leakage). */
export function zodUserFacingDetails(error: z.ZodError): Record<string, string[]> {
  const flat = zodFieldErrors(error)
  const messages: string[] = []
  for (const key of Object.keys(flat).sort()) {
    for (const msg of flat[key] ?? []) {
      if (!messages.includes(msg)) messages.push(msg)
    }
  }
  return { messages: messages.length ? messages : ["Invalid request"] }
}
