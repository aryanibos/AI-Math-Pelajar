import { normalizeErrorName } from "@/lib/format-chat-error"
import {
  BODY_READ_TIMEOUT_MS,
  parseContentLengthHeader,
} from "@/lib/solve-limits"

/**
 * Read a request body up to maxBytes without buffering excess data.
 * Rejects oversized bodies even when Content-Length is missing or wrong.
 */
export type BodyReadFailureReason =
  | "malformed_content_length"
  | "content_length_mismatch"
  | "incomplete_body"
  | "too_large"
  | "timeout"

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) return
  throw signal.reason instanceof Error
    ? signal.reason
    : new DOMException("Aborted", "AbortError")
}

export async function readRequestBodyWithLimit(
  req: Request,
  maxBytes: number,
  timeoutMs = BODY_READ_TIMEOUT_MS,
): Promise<
  { ok: true; text: string } | { ok: false; reason: BodyReadFailureReason }
> {
  const declaredParsed = parseContentLengthHeader(
    req.headers.get("content-length"),
  )
  let declaredLength: number | null = null
  if (declaredParsed.kind === "malformed") {
    return { ok: false, reason: "malformed_content_length" }
  }
  if (declaredParsed.kind === "valid") {
    if (declaredParsed.length > maxBytes) {
      return { ok: false, reason: "too_large" }
    }
    declaredLength = declaredParsed.length
  }

  const body = req.body
  if (!body) {
    if (declaredLength != null && declaredLength > 0) {
      return { ok: false, reason: "malformed_content_length" }
    }
    return { ok: true, text: "" }
  }

  const reader = body.getReader()
  const signal = req.signal
  let buffer = new Uint8Array(Math.min(64 * 1024, maxBytes))
  let total = 0
  const deadline = Date.now() + timeoutMs

  function appendChunk(chunk: Uint8Array) {
    const nextTotal = total + chunk.byteLength
    if (nextTotal > buffer.byteLength) {
      const nextSize = Math.min(maxBytes, Math.max(buffer.byteLength * 2, nextTotal))
      const next = new Uint8Array(nextSize)
      next.set(buffer.subarray(0, total))
      buffer = next
    }
    buffer.set(chunk, total)
    total = nextTotal
  }

  async function readChunk(remainingMs: number) {
    let timeoutId: ReturnType<typeof setTimeout> | undefined
    let abortHandler: (() => void) | undefined

    const cleanup = () => {
      if (timeoutId !== undefined) clearTimeout(timeoutId)
      if (abortHandler && signal) {
        signal.removeEventListener("abort", abortHandler)
      }
    }

    try {
      return await Promise.race([
        reader.read().then((result) => {
          cleanup()
          return result
        }),
        new Promise<ReadableStreamReadResult<Uint8Array>>((_, reject) => {
          timeoutId = setTimeout(() => {
            cleanup()
            reader.cancel().catch(() => {})
            reject(new DOMException("Body read timeout", "TimeoutError"))
          }, remainingMs)

          if (!signal) return

          abortHandler = () => {
            cleanup()
            reader.cancel().catch(() => {})
            const err =
              signal.reason instanceof Error
                ? signal.reason
                : new DOMException("Aborted", "AbortError")
            reject(err)
          }
          if (signal.aborted) {
            abortHandler()
            return
          }
          signal.addEventListener("abort", abortHandler, { once: true })
        }),
      ])
    } catch (err) {
      cleanup()
      throw err
    }
  }

  try {
    while (true) {
      const remainingMs = deadline - Date.now()
      if (remainingMs <= 0) {
        await reader.cancel().catch(() => {})
        throwIfAborted(signal)
        return { ok: false, reason: "timeout" }
      }
      const { done, value } = await readChunk(remainingMs)
      if (done) break
      if (!value || value.byteLength === 0) continue
      if (
        declaredLength != null &&
        total + value.byteLength > declaredLength
      ) {
        await reader.cancel()
        return { ok: false, reason: "content_length_mismatch" }
      }
      if (total + value.byteLength > maxBytes) {
        await reader.cancel()
        return { ok: false, reason: "too_large" }
      }
      appendChunk(value)
    }
  } catch (err) {
    await reader.cancel().catch(() => {})
    if (err instanceof Error && normalizeErrorName(err.name) === "TimeoutError") {
      throwIfAborted(signal)
      return { ok: false, reason: "timeout" }
    }
    throw err
  } finally {
    reader.releaseLock()
  }

  if (declaredLength != null) {
    if (total < declaredLength) {
      // Client closed early or network dropped — transient, not a spoofed header.
      return { ok: false, reason: "incomplete_body" }
    }
    if (total > declaredLength) {
      return { ok: false, reason: "content_length_mismatch" }
    }
  }

  return { ok: true, text: new TextDecoder().decode(buffer.subarray(0, total)) }
}
