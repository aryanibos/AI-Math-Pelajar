"use client"

import { useState, useRef, useCallback, useEffect, useLayoutEffect, useMemo } from "react"
import { flushSync } from "react-dom"
import { useChat } from "@ai-sdk/react"
import { DefaultChatTransport } from "ai"
import { motion, AnimatePresence } from "framer-motion"
import type { EducationLevel } from "@/app/page"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { Card, CardContent } from "@/components/ui/card"
import { 
  ArrowLeft, 
  Upload, 
  Camera, 
  Send, 
  Loader2, 
  X, 
  Calculator,
  Sparkles,
  RefreshCw
} from "lucide-react"
import { CameraCapture } from "@/components/camera-capture"
import { SolutionDisplay } from "@/components/solution-display"
import { Footer } from "@/components/footer"
import { Alert, AlertDescription } from "@/components/ui/alert"
import {
  assistantTextIsSubstantive,
  buildContextPrefix,
  containsForbiddenSoalMarkers,
  IMAGE_SOLVE_PROMPT,
  KETERANGAN_PREFIX,
  stripEmbeddedLevelTags,
  stripEmbeddedScaffolding,
  stripInvisibleChars,
  textHasVisibleContent,
} from "@/lib/education-level"
import { MAX_BODY_BYTES, MAX_IMAGE_BYTES, MAX_TEXT_CHARS, ALLOWED_IMAGE_ACCEPT, isAllowedImageMime, estimateDataUrlBytes, estimateSolveRequestBodyBytes, normalizeImageMime, parseImageDataUrlDeclaredMime, parseSolveErrorResponseJson, resolveTransportRateLimitReason, resolveTransportRetryAfterSec, sniffImageMimeFromBytes, sniffImageMimeFromDataUrl, isValidImageDataUrl, dataUrlHasBase64Payload, readBoundedResponseText, stripUtf8Bom } from "@/lib/solve-limits"
import { compressCanvasToJpegDataUrl } from "@/lib/compress-image-data-url"
import {
  formatChatError,
  normalizeErrorName,
  resolveSolveTransportError,
} from "@/lib/format-chat-error"

interface MathSolverProps {
  level: NonNullable<EducationLevel>
  onBack: () => void
}

const levelColors = {
  SD: "bg-emerald-500",
  SMP: "bg-blue-500",
  "SMA/SMK": "bg-amber-500",
  S1: "bg-rose-500",
}

export function MathSolver({ level, onBack }: MathSolverProps) {
  const [inputMode, setInputMode] = useState<"text" | "upload" | "camera" | null>(null)
  const [textInput, setTextInput] = useState("")
  const [imagePreview, setImagePreview] = useState<string | null>(null)
  const [showCamera, setShowCamera] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [isProcessingImageUpload, setIsProcessingImageUpload] = useState(false)
  const [streamAborted, setStreamAborted] = useState(false)
  /** Cancel before any assistant text — ignore late stream chunks for solution view. */
  const [cancelledBeforeContent, setCancelledBeforeContent] = useState(false)
  /** Latched when user cancels after partial output — survives `streamAborted` teardown. */
  const [partialCancelNotice, setPartialCancelNotice] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const fileReaderRef = useRef<FileReader | null>(null)
  const mountedRef = useRef(true)
  const submittingRef = useRef(false)
  /** Bumped on each `sendMessage` — stale empty-completion microtasks must not set `uploadError`. */
  const submitGenerationRef = useRef(0)
  /** Set when `imagePreview` passed `isValidImageDataUrl` at capture/upload — skip full re-decode on submit. */
  const imagePreviewValidatedRef = useRef(false)
  /** Avoid duplicate `useChat.stop()` when Kembali already ran `abortStream()`. */
  const chatStopIssuedRef = useRef(false)
  /** Strip orphan assistant roles until the prior stream settles after `stop()`. */
  const discardAssistantUntilIdleRef = useRef(false)
  const chatStatusRef = useRef<
    "streaming" | "submitted" | "ready" | "error"
  >("ready")

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: "/api/solve",
        fetch: async (input, init) => {
          let response: Response
          try {
            response = await fetch(input, init)
          } catch (err) {
            if (err instanceof DOMException || err instanceof Error) {
              const errorName = normalizeErrorName(err.name)
              if (errorName === "AbortError") {
                throw new Error(
                  JSON.stringify({ error: "Request cancelled.", name: "AbortError" }),
                )
              }
              if (errorName === "TimeoutError") {
                throw new Error(
                  JSON.stringify({
                    error: "Request body read timed out.",
                    name: "TimeoutError",
                  }),
                )
              }
            }
            throw err
          }
          if (!response.ok) {
            const text = stripUtf8Bom((await readBoundedResponseText(response)) || "")
            if (response.status === 499) {
              throw new Error(JSON.stringify({ error: "Request cancelled." }))
            }
            const parsedBody = parseSolveErrorResponseJson(text)
            const rateLimitReason = resolveTransportRateLimitReason(
              response.status,
              response.headers.get("X-Rate-Limit-Reason"),
              parsedBody,
            )
            const retryAfterSec = resolveTransportRetryAfterSec(
              response.status,
              response.headers.get("Retry-After"),
              parsedBody,
            )
            const transportPayload = (parsed: {
              error?: unknown
              details?: Record<string, string[] | undefined>
            }) =>
              JSON.stringify({
                error: resolveSolveTransportError(
                  response.status,
                  parsed.error,
                  text,
                  rateLimitReason,
                ),
                details: parsed.details,
                rateLimitReason:
                  response.status === 429 ? rateLimitReason ?? undefined : undefined,
                retryAfterSec,
              })

            throw new Error(
              transportPayload(parsedBody ?? {}),
            )
          }
          return response
        },
        // API accepts exactly one user message; filter role to allow retry after errors.
        prepareSendMessagesRequest: ({ id, messages, trigger, messageId, body }) => ({
          body: {
            ...body,
            id,
            trigger,
            messageId,
            messages: messages.filter((m) => m.role === "user").slice(-1),
          },
        }),
      }),
    [],
  )

  const { messages, sendMessage, status, setMessages, error, clearError, stop } = useChat({
    transport,
  })

  const messagesRef = useRef(messages)
  useLayoutEffect(() => {
    messagesRef.current = messages
  }, [messages])

  useEffect(() => {
    chatStatusRef.current = status
  }, [status])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      fileReaderRef.current?.abort()
      fileReaderRef.current = null
      const s = chatStatusRef.current
      if (
        !chatStopIssuedRef.current &&
        (s === "streaming" || s === "submitted")
      ) {
        stop()
      }
    }
  }, [stop])

  const isLoading = status === "streaming" || status === "submitted"
  const isLoadingForUi = isLoading && !streamAborted

  const hasAssistantContent = messages.some(
    (m) =>
      m.role === "assistant" &&
      m.parts.some(
        (p) =>
          p.type === "text" &&
          typeof p.text === "string" &&
          assistantTextIsSubstantive(p.text),
      ),
  )

  const hasAssistantMessage = messages.some((m) => m.role === "assistant")

  /** Latched until next submit/reset — block solution view if late tokens race after stop(). */
  const cancelBeforeContentActive = cancelledBeforeContent

  const abortStream = useCallback(() => {
    if (status !== "streaming" && status !== "submitted") return
    setStreamAborted(true)
    const hasContentNow = messagesRef.current.some(
      (m) =>
        m.role === "assistant" &&
        m.parts.some(
          (p) =>
            p.type === "text" &&
            typeof p.text === "string" &&
            assistantTextIsSubstantive(p.text),
        ),
    )
    if (hasContentNow) {
      setCancelledBeforeContent(false)
      setPartialCancelNotice(true)
      clearError()
      // Partial-cancel copy comes from partialCancelNotice in SolutionDisplay.
    } else {
      setCancelledBeforeContent(true)
      clearError()
      setUploadError("Permintaan dibatalkan.")
    }
    discardAssistantUntilIdleRef.current = true
    chatStopIssuedRef.current = true
    stop()
  }, [status, stop, clearError])

  const clearImageAttachment = useCallback(() => {
    fileReaderRef.current?.abort()
    fileReaderRef.current = null
    imagePreviewValidatedRef.current = false
    setImagePreview(null)
    setIsProcessingImageUpload(false)
    if (fileInputRef.current) fileInputRef.current.value = ""
  }, [])

  const releaseInFlightWork = useCallback(() => {
    submittingRef.current = false
    clearImageAttachment()
    setShowCamera(false)
    // Active streams are stopped by abortStream() (always invoked before this).
    // Stream-abort flags clear when chat status becomes ready/error.
  }, [clearImageAttachment])

  const enterTextInputMode = useCallback(() => {
    clearImageAttachment()
    setTextInput("")
    setUploadError(null)
    clearError()
    setInputMode("text")
  }, [clearImageAttachment, clearError])

  const handleFileUpload = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return

    if (inputMode === null) {
      setTextInput("")
      clearImageAttachment()
    }

    setUploadError(null)
    clearError()

    const mimeFromExt = (name: string): string | null => {
      const ext = name.split(".").pop()?.toLowerCase()
      const map: Record<string, string> = {
        jpg: "image/jpeg",
        jpeg: "image/jpeg",
        png: "image/png",
        webp: "image/webp",
        gif: "image/gif",
      }
      return ext ? map[ext] ?? null : null
    }

    const fileMime = file.type
      ? normalizeImageMime(file.type)
      : mimeFromExt(file.name)

    if (!fileMime?.startsWith("image/")) {
      setUploadError("Hanya file gambar yang didukung.")
      if (fileInputRef.current) fileInputRef.current.value = ""
      return
    }

    if (!isAllowedImageMime(fileMime)) {
      setUploadError("Format gambar harus JPEG, PNG, WebP, atau GIF.")
      if (fileInputRef.current) fileInputRef.current.value = ""
      return
    }

    setIsProcessingImageUpload(true)
    imagePreviewValidatedRef.current = false
    setImagePreview(null)
    setInputMode("upload")

    // Allow larger raw files — compressCanvasToJpegDataUrl shrinks like camera capture.
    if (file.size > MAX_BODY_BYTES) {
      setUploadError(
        `Ukuran file terlalu besar (maks. ${MAX_BODY_BYTES / (1024 * 1024)}MB).`,
      )
      if (fileInputRef.current) fileInputRef.current.value = ""
      setIsProcessingImageUpload(false)
      setInputMode(null)
      return
    }

    let bytes: Uint8Array
    try {
      bytes = new Uint8Array(await file.arrayBuffer())
    } catch {
      setUploadError("Gagal membaca file gambar.")
      if (fileInputRef.current) fileInputRef.current.value = ""
      setIsProcessingImageUpload(false)
      setInputMode(null)
      return
    }

    const sniffed = sniffImageMimeFromBytes(bytes)
    if (!sniffed || !isAllowedImageMime(sniffed)) {
      setUploadError("Format gambar tidak valid.")
      if (fileInputRef.current) fileInputRef.current.value = ""
      setIsProcessingImageUpload(false)
      setInputMode(null)
      return
    }

    if (normalizeImageMime(fileMime) !== sniffed) {
      setUploadError("Format gambar tidak cocok dengan tipe file.")
      if (fileInputRef.current) fileInputRef.current.value = ""
      setIsProcessingImageUpload(false)
      setInputMode(null)
      return
    }

    fileReaderRef.current?.abort()
    const reader = new FileReader()
    fileReaderRef.current = reader
    const finishProcessing = () => setIsProcessingImageUpload(false)
    reader.onload = (event) => {
      if (!mountedRef.current || reader !== fileReaderRef.current) return
      const dataUrl = event.target?.result as string
      const img = new Image()
      img.onload = () => {
        if (!mountedRef.current || reader !== fileReaderRef.current) return
        const compressed = compressCanvasToJpegDataUrl(
          (ctx, width, height) => {
            ctx.drawImage(img, 0, 0, width, height)
          },
          img.naturalWidth,
          img.naturalHeight,
          MAX_IMAGE_BYTES,
        )
        if (!compressed) {
          setUploadError(
            `Gambar terlalu besar setelah dikompresi (maks. ${MAX_IMAGE_BYTES / (1024 * 1024)}MB). Coba foto dengan resolusi lebih rendah.`,
          )
          if (fileInputRef.current) fileInputRef.current.value = ""
          finishProcessing()
          setInputMode(null)
          return
        }
        if (!isValidImageDataUrl(compressed)) {
          setUploadError("Format gambar tidak valid.")
          if (fileInputRef.current) fileInputRef.current.value = ""
          finishProcessing()
          setInputMode(null)
          return
        }
        imagePreviewValidatedRef.current = true
        setImagePreview(compressed)
        if (fileInputRef.current) fileInputRef.current.value = ""
        finishProcessing()
      }
      img.onerror = () => {
        if (!mountedRef.current || reader !== fileReaderRef.current) return
        setUploadError("Format gambar tidak valid.")
        if (fileInputRef.current) fileInputRef.current.value = ""
        finishProcessing()
        setInputMode(null)
      }
      img.src = dataUrl
    }
    reader.onerror = () => {
      if (!mountedRef.current || reader !== fileReaderRef.current) return
      const readerErrorName = normalizeErrorName(reader.error?.name)
      if (readerErrorName === "AbortError") {
        finishProcessing()
        setInputMode(null)
        return
      }
      if (readerErrorName === "TimeoutError") {
        setUploadError(
          "Gagal membaca file gambar. Coba lagi atau pilih file yang lebih kecil.",
        )
        if (fileInputRef.current) fileInputRef.current.value = ""
        finishProcessing()
        setInputMode(null)
        return
      }
      setUploadError("Gagal membaca file gambar.")
      if (fileInputRef.current) fileInputRef.current.value = ""
      finishProcessing()
      setInputMode(null)
    }
    reader.readAsDataURL(file)
  }, [clearImageAttachment, clearError, inputMode])

  const handleCameraCapture = useCallback((imageData: string) => {
    if (inputMode === null) {
      setTextInput("")
      clearImageAttachment()
    }

    setUploadError(null)
    clearError()

    const failCapture = (message: string) => {
      setUploadError(message)
      setShowCamera(false)
    }

    if (estimateDataUrlBytes(imageData) > MAX_IMAGE_BYTES) {
      failCapture(
        `Ukuran gambar maksimal ${MAX_IMAGE_BYTES / (1024 * 1024)}MB. Coba ambil foto lebih dekat.`,
      )
      return
    }

    const sniffed = sniffImageMimeFromDataUrl(imageData)
    if (!sniffed || !isAllowedImageMime(sniffed)) {
      failCapture("Format gambar tidak valid.")
      return
    }

    if (!isValidImageDataUrl(imageData)) {
      failCapture("Format gambar tidak valid.")
      return
    }

    imagePreviewValidatedRef.current = true
    setImagePreview(imageData)
    setInputMode("camera")
    setShowCamera(false)
  }, [clearError, clearImageAttachment, inputMode])

  const handleSubmit = useCallback(async () => {
    // Claim ref first — avoids double-submit races before isLoading flips.
    if (submittingRef.current) return
    submittingRef.current = true
    if (isLoading) {
      submittingRef.current = false
      return
    }

    // Snapshot before clearError() — SDK resets status from "error" to "ready".
    const hadTransportError = Boolean(error?.message)
    // MAX_MESSAGES is 1: any prior row must be flushed before resubmit (incl. after clearError()).
    const shouldClearHistory =
      messages.length > 0 ||
      status === "error" ||
      hadTransportError ||
      streamAborted

    setUploadError(null)
    clearError()

    const trimmedText = stripInvisibleChars(textInput).trim()
    const hasVisibleTextInput = textHasVisibleContent(textInput)
    const contextText = buildContextPrefix(level)

    let assembledText = ""
    if (imagePreview) {
      if (trimmedText && containsForbiddenSoalMarkers(trimmedText)) {
        setUploadError("Keterangan tambahan mengandung format yang tidak diizinkan.")
        submittingRef.current = false
        return
      }
      const rawKeterangan = trimmedText
        ? stripEmbeddedLevelTags(stripEmbeddedScaffolding(trimmedText))
        : ""
      const keterangan = textHasVisibleContent(rawKeterangan)
        ? rawKeterangan
        : ""
      assembledText = `${contextText}${IMAGE_SOLVE_PROMPT}${keterangan ? `${KETERANGAN_PREFIX}${keterangan}` : ""}`
    } else if (hasVisibleTextInput) {
      if (containsForbiddenSoalMarkers(trimmedText)) {
        setUploadError("Teks soal mengandung format yang tidak diizinkan.")
        submittingRef.current = false
        return
      }
      const userSoal = stripEmbeddedLevelTags(stripEmbeddedScaffolding(trimmedText))
      if (!textHasVisibleContent(userSoal)) {
        setUploadError("Teks soal wajib diisi.")
        submittingRef.current = false
        return
      }
      assembledText = `${contextText}\n${userSoal}`
    } else {
      setUploadError("Teks soal wajib diisi.")
      submittingRef.current = false
      return
    }

    if (assembledText.length > MAX_TEXT_CHARS) {
      setUploadError(`Teks soal maksimal ${MAX_TEXT_CHARS.toLocaleString("id-ID")} karakter (termasuk konteks tingkat).`)
      submittingRef.current = false
      return
    }

    const estimatedBodyBytes = estimateSolveRequestBodyBytes(
      assembledText,
      imagePreview,
    )
    if (estimatedBodyBytes > MAX_BODY_BYTES) {
      setUploadError(
        imagePreview
          ? "Ukuran permintaan terlalu besar. Coba ambil foto lebih dekat atau kurangi teks keterangan."
          : "Ukuran permintaan terlalu besar.",
      )
      submittingRef.current = false
      return
    }

    const parts: Array<{ type: "text"; text: string } | { type: "file"; mediaType: string; url: string }> = []
    
    if (imagePreview) {
      const mimeType =
        parseImageDataUrlDeclaredMime(imagePreview) ?? "image/jpeg"
      if (!isAllowedImageMime(mimeType)) {
        setUploadError("Format gambar harus JPEG, PNG, WebP, atau GIF.")
        submittingRef.current = false
        return
      }

      if (imagePreviewValidatedRef.current) {
        if (
          estimateDataUrlBytes(imagePreview) > MAX_IMAGE_BYTES ||
          !dataUrlHasBase64Payload(imagePreview)
        ) {
          setUploadError("Format gambar tidak valid.")
          submittingRef.current = false
          return
        }
      } else {
        const sniffed = sniffImageMimeFromDataUrl(imagePreview)
        if (!sniffed || normalizeImageMime(mimeType) !== sniffed) {
          setUploadError("Format gambar tidak valid.")
          submittingRef.current = false
          return
        }

        if (!isValidImageDataUrl(imagePreview)) {
          setUploadError("Format gambar tidak valid.")
          submittingRef.current = false
          return
        }
      }
      
      parts.push({ type: "text", text: assembledText })
      parts.push({ type: "file", mediaType: mimeType, url: imagePreview })
    } else {
      parts.push({ type: "text", text: assembledText })
    }

    try {
      setCancelledBeforeContent(false)
      setStreamAborted(false)
      setPartialCancelNotice(false)
      // Replace prior messages on retry so failed/aborted submits don't accumulate duplicates.
      if (shouldClearHistory) {
        // Flush empty state before sendMessage so prepareSendMessagesRequest sees fresh history.
        flushSync(() => setMessages([]))
      }
      chatStopIssuedRef.current = false
      discardAssistantUntilIdleRef.current = false
      submitGenerationRef.current += 1
      await sendMessage({ parts })
    } finally {
      submittingRef.current = false
    }
  }, [isLoading, level, textInput, imagePreview, sendMessage, clearError, status, setMessages, messages, streamAborted, error])

  const handleReset = useCallback(() => {
    abortStream()
    releaseInFlightWork()
    submitGenerationRef.current += 1
    setTextInput("")
    setInputMode(null)
    setUploadError(null)
    clearError()
    setPartialCancelNotice(false)
    setCancelledBeforeContent(false)
    setStreamAborted(false)
    discardAssistantUntilIdleRef.current = false
    chatStopIssuedRef.current = false
    setMessages([])
  }, [setMessages, clearError, abortStream, releaseInFlightWork])

  // Show solution view once the assistant message exists (incl. loading spinner before first token).
  // Hide immediately on abort before content to avoid flicker back to input.
  // Transport errors before any assistant text keep the input view so the alert is visible (empty assistant shell).
  const transportErrorBlocksSolutionView =
    !!error && !hasAssistantContent && !partialCancelNotice
  const hasSolution =
    !transportErrorBlocksSolutionView &&
    ((hasAssistantContent && !cancelBeforeContentActive) ||
      (isLoadingForUi && hasAssistantMessage && !cancelBeforeContentActive) ||
      (status === "ready" &&
        hasAssistantContent &&
        !streamAborted &&
        !cancelBeforeContentActive))

  /** Keep Batalkan until chat status settles after cancel (avoids empty header slot). */
  const showHeaderBatalkan = isLoadingForUi || (isLoading && !hasSolution)

  useEffect(() => {
    if (status !== "ready" && status !== "error") return
    if (!discardAssistantUntilIdleRef.current && !streamAborted) return
    const id = window.setTimeout(() => {
      if (discardAssistantUntilIdleRef.current) {
        discardAssistantUntilIdleRef.current = false
      }
      setStreamAborted(false)
    }, 0)
    return () => clearTimeout(id)
  }, [status, streamAborted])

  useEffect(() => {
    if (isLoading || hasAssistantContent) return
    if (streamAborted && !hasAssistantMessage) {
      setMessages([])
      return
    }
    const hasEmptyAssistant = messages.some(
      (m) =>
        m.role === "assistant" &&
        !m.parts.some(
          (p) =>
            p.type === "text" &&
            typeof p.text === "string" &&
            assistantTextIsSubstantive(p.text),
        ),
    )
    if (!hasEmptyAssistant) {
      // Ready with no assistant row — only clear errors that are not live transport failures.
      if (status === "ready" && !hasAssistantMessage && !streamAborted && !error?.message) {
        clearError()
      }
      return
    }
    // Early abort: clear user + empty assistant so retry starts fresh.
    if (streamAborted) {
      setMessages([])
      return
    }
    // Empty completion/error with no assistant text — back on input; clear history so retries do not stack duplicate user rows.
    if (status === "error" || status === "ready") {
      const emptyReadyCompletion = status === "ready" && hasEmptyAssistant
      const preserveTransportError =
        hasEmptyAssistant && Boolean(error?.message)
      if (preserveTransportError) {
        setMessages((prev) => prev.filter((m) => m.role !== "assistant"))
      } else {
        setMessages([])
      }
      // Ready with no assistant output (server quota refund) — generic copy only when no transport error.
      if (status === "ready") {
        if (!preserveTransportError) {
          clearError()
          if (emptyReadyCompletion) {
            const message =
              "AI tidak mengembalikan jawaban. Silakan coba lagi dengan soal yang lebih jelas."
            const generationAtCompletion = submitGenerationRef.current
            queueMicrotask(() => {
              if (submitGenerationRef.current !== generationAtCompletion) return
              setUploadError(message)
            })
          }
        }
      }
    }
  }, [
    status,
    streamAborted,
    hasAssistantContent,
    hasAssistantMessage,
    isLoading,
    messages,
    setMessages,
    clearError,
    error,
  ])

  useEffect(() => {
    const shouldDiscard =
      discardAssistantUntilIdleRef.current || cancelBeforeContentActive
    if (!shouldDiscard || !hasAssistantMessage) return
    if (cancelBeforeContentActive) {
      setMessages([])
      return
    }
    // Keep partial assistant text after cancel-with-content; only strip empty shells.
    if (hasAssistantContent) return
    setMessages((prev) => prev.filter((m) => m.role !== "assistant"))
  }, [
    cancelBeforeContentActive,
    hasAssistantMessage,
    hasAssistantContent,
    messages,
    setMessages,
  ])

  return (
    <div className="min-h-screen bg-background">
      {/* Header */}
      <header className="sticky top-0 z-10 border-b border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60 px-4 py-4">
        <div className="mx-auto flex max-w-4xl items-center justify-between">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              abortStream()
              releaseInFlightWork()
              submitGenerationRef.current += 1
              onBack()
            }}
            className="gap-2"
          >
            <ArrowLeft className="h-4 w-4" />
            Kembali
          </Button>
          
          <div className="flex items-center gap-2">
            <div className={`h-3 w-3 rounded-full ${levelColors[level]}`} />
            <span className="font-semibold text-foreground" style={{ fontFamily: 'var(--font-display)' }}>
              {level}
            </span>
          </div>

          {showHeaderBatalkan ? (
            <Button
              variant="outline"
              size="sm"
              onClick={abortStream}
              className="gap-2 bg-transparent"
            >
              <X className="h-4 w-4" />
              Batalkan
            </Button>
          ) : hasSolution ? (
            <Button
              variant="outline"
              size="sm"
              onClick={handleReset}
              className="gap-2 bg-transparent"
            >
              <RefreshCw className="h-4 w-4" />
              Soal Baru
            </Button>
          ) : null}
        </div>
      </header>

      <div className="mx-auto max-w-4xl px-4 py-6">
        {((!hasSolution && uploadError) ||
          (!hasSolution && error && !hasAssistantContent)) && (
          <Alert variant="destructive" className="mb-4">
            <AlertDescription>
              {error && !hasAssistantContent
                ? formatChatError(error.message)
                : uploadError}
            </AlertDescription>
          </Alert>
        )}

        <AnimatePresence mode="wait">
          {!hasSolution ? (
            <motion.div
              key="input"
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -20 }}
            >
              {/* Input Mode Selection */}
              {!inputMode && (
                <div className="space-y-6">
                  <div className="text-center">
                    <h2 
                      className="mb-2 text-2xl font-bold text-foreground md:text-3xl"
                      style={{ fontFamily: 'var(--font-display)' }}
                    >
                      Masukkan Soal Matematika
                    </h2>
                    <p className="text-muted-foreground">
                      Pilih cara untuk memasukkan soal kamu
                    </p>
                  </div>

                  <div className="grid gap-4 md:grid-cols-3">
                    <Card 
                      className="cursor-pointer transition-all hover:border-primary hover:shadow-lg"
                      onClick={() => {
                        if (inputMode === null) {
                          setTextInput("")
                          clearImageAttachment()
                        }
                        setUploadError(null)
                        clearError()
                        fileInputRef.current?.click()
                      }}
                    >
                      <CardContent className="flex flex-col items-center gap-3 p-6 text-center">
                        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/10">
                          <Upload className="h-7 w-7 text-primary" />
                        </div>
                        <div>
                          <h3 className="font-semibold text-foreground" style={{ fontFamily: 'var(--font-display)' }}>
                            Upload Gambar
                          </h3>
                          <p className="mt-1 text-sm text-muted-foreground">
                            Pilih dari galeri
                          </p>
                        </div>
                      </CardContent>
                    </Card>

                    <Card 
                      className="cursor-pointer transition-all hover:border-primary hover:shadow-lg"
                      onClick={() => {
                        if (inputMode === null) {
                          setTextInput("")
                          clearImageAttachment()
                        }
                        setUploadError(null)
                        clearError()
                        setShowCamera(true)
                      }}
                    >
                      <CardContent className="flex flex-col items-center gap-3 p-6 text-center">
                        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-secondary/50">
                          <Camera className="h-7 w-7 text-secondary-foreground" />
                        </div>
                        <div>
                          <h3 className="font-semibold text-foreground" style={{ fontFamily: 'var(--font-display)' }}>
                            Ambil Foto
                          </h3>
                          <p className="mt-1 text-sm text-muted-foreground">
                            Gunakan kamera
                          </p>
                        </div>
                      </CardContent>
                    </Card>

                    <Card 
                      className="cursor-pointer transition-all hover:border-primary hover:shadow-lg"
                      onClick={() => enterTextInputMode()}
                    >
                      <CardContent className="flex flex-col items-center gap-3 p-6 text-center">
                        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-accent">
                          <Calculator className="h-7 w-7 text-accent-foreground" />
                        </div>
                        <div>
                          <h3 className="font-semibold text-foreground" style={{ fontFamily: 'var(--font-display)' }}>
                            Ketik Soal
                          </h3>
                          <p className="mt-1 text-sm text-muted-foreground">
                            Tulis langsung
                          </p>
                        </div>
                      </CardContent>
                    </Card>
                  </div>
                </div>
              )}

              {/* Text Input Mode */}
              {inputMode === "text" && (
                <motion.div
                  initial={{ opacity: 0, y: 20 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="space-y-4"
                >
                  <div className="flex items-center justify-between">
                    <h3 className="text-lg font-semibold text-foreground" style={{ fontFamily: 'var(--font-display)' }}>
                      Ketik Soal Matematika
                    </h3>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        clearImageAttachment()
                        setTextInput("")
                        setUploadError(null)
                        clearError()
                        setInputMode(null)
                      }}
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                  
                  <Textarea
                    value={textInput}
                    onChange={(e) => setTextInput(e.target.value)}
                    placeholder="Contoh: Hitunglah nilai dari 2x + 5 = 15..."
                    className="min-h-[150px] resize-none text-base"
                  />
                  
                  <Button
                    onClick={handleSubmit}
                    disabled={
                      !textHasVisibleContent(textInput) ||
                      isLoading ||
                      isProcessingImageUpload
                    }
                    className="w-full gap-2"
                    size="lg"
                  >
                    {isLoadingForUi ? (
                      <>
                        <Loader2 className="h-5 w-5 animate-spin" />
                        Sedang mengerjakan...
                      </>
                    ) : (
                      <>
                        <Sparkles className="h-5 w-5" />
                        Selesaikan Soal
                      </>
                    )}
                  </Button>
                </motion.div>
              )}

              {/* Image Preview Mode */}
              {(inputMode === "upload" || inputMode === "camera") &&
                (imagePreview || isProcessingImageUpload) && (
                <motion.div
                  initial={{ opacity: 0, y: 20 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="space-y-4"
                >
                  <div className="flex items-center justify-between">
                    <h3 className="text-lg font-semibold text-foreground" style={{ fontFamily: 'var(--font-display)' }}>
                      Preview Gambar Soal
                    </h3>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        clearImageAttachment()
                        setTextInput("")
                        setInputMode(null)
                        setUploadError(null)
                        clearError()
                      }}
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                  
                  <div className="relative overflow-hidden rounded-2xl border border-border bg-muted">
                    {isProcessingImageUpload && !imagePreview ? (
                      <div className="flex min-h-[200px] items-center justify-center gap-2 text-muted-foreground">
                        <Loader2 className="h-6 w-6 animate-spin" />
                        Memproses gambar...
                      </div>
                    ) : (
                      <img
                        src={imagePreview || "/placeholder.svg"}
                        alt="Preview soal"
                        className="mx-auto max-h-[400px] w-auto object-contain"
                      />
                    )}
                  </div>

                  <Textarea
                    value={textInput}
                    onChange={(e) => setTextInput(e.target.value)}
                    placeholder="(Opsional) Tambahkan keterangan atau pertanyaan spesifik..."
                    className="min-h-[80px] resize-none"
                  />
                  
                  <Button
                    onClick={handleSubmit}
                    disabled={
                      isLoading ||
                      isProcessingImageUpload ||
                      !imagePreview
                    }
                    className="w-full gap-2"
                    size="lg"
                  >
                    {isLoadingForUi ? (
                      <>
                        <Loader2 className="h-5 w-5 animate-spin" />
                        Sedang mengerjakan...
                      </>
                    ) : (
                      <>
                        <Sparkles className="h-5 w-5" />
                        Selesaikan Soal
                      </>
                    )}
                  </Button>
                </motion.div>
              )}

              {/* Hidden file input */}
              <input
                ref={fileInputRef}
                type="file"
                accept={ALLOWED_IMAGE_ACCEPT}
                onChange={handleFileUpload}
                className="hidden"
              />
            </motion.div>
          ) : (
            <motion.div
              key="solution"
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
            >
              <SolutionDisplay 
                messages={messages} 
                isLoading={isLoadingForUi}
                level={level}
                streamErrorMessage={
                  partialCancelNotice && hasAssistantContent
                    ? "Permintaan dibatalkan."
                    : error && hasAssistantMessage
                      ? formatChatError(error.message)
                      : null
                }
              />
            </motion.div>
          )}
        </AnimatePresence>

        {/* Camera Modal */}
        {showCamera && (
          <CameraCapture
            onCapture={handleCameraCapture}
            onClose={(dismissedError) => {
              setShowCamera(false)
              if (dismissedError) {
                setUploadError(dismissedError)
                clearError()
              }
            }}
          />
        )}
      </div>

      <Footer />
    </div>
  )
}
