import {
  stripInvisibleChars,
  textHasVisibleContent,
} from "./education-level"

/**
 * Parse a browser `Origin` header into an http(s) URL, or null when absent/invalid.
 * Strips invisible chars and rejects non-http(s) schemes (e.g. opaque `null` sentinel).
 */
export function parseBrowserOriginHeader(originHeader: string | null): URL | null {
  if (originHeader === null) return null
  if (!textHasVisibleContent(originHeader)) return null
  const origin = stripInvisibleChars(originHeader).trim()
  if (!origin) return null
  let originUrl: URL
  try {
    originUrl = new URL(origin)
  } catch {
    return null
  }
  if (originUrl.protocol !== "https:" && originUrl.protocol !== "http:") {
    return null
  }
  if (!originUrl.host) return null
  return originUrl
}

/** Request scheme for Origin matching (HTTPS deployments must not accept `http:` Origins). */
function getRequestScheme(req: Request): "http" | "https" | null {
  const trustProxy =
    process.env.VERCEL === "1" || process.env.TRUST_PROXY_HEADERS === "1"
  if (trustProxy) {
    const forwardedRaw = req.headers.get("x-forwarded-proto")?.split(",")[0]
    const forwarded = forwardedRaw
      ? stripInvisibleChars(forwardedRaw).trim().toLowerCase()
      : undefined
    if (forwarded === "https" || forwarded === "http") return forwarded
  }
  try {
    const protocol = new URL(req.url).protocol
    if (protocol === "https:") return "https"
    if (protocol === "http:") return "http"
  } catch {
    // ignore
  }
  return null
}

/** Host / XFH after stripping bypass invisibles; empty → undefined (fallback to next source). */
function visibleHostHeader(raw: string | undefined | null): string | undefined {
  if (raw == null) return undefined
  const cleaned = stripInvisibleChars(raw).trim()
  return cleaned || undefined
}

/** Strip default ports so `Host: app.example:443` matches `Origin: https://app.example`. */
function canonicalRequestHost(hostHeader: string, isHttps: boolean): string {
  const trimmed = stripInvisibleChars(hostHeader).trim()
  if (!trimmed) return ""
  try {
    return new URL(`${isHttps ? "https" : "http"}://${trimmed}`).host
  } catch {
    return trimmed.toLowerCase()
  }
}

/** `application/json` only; optional charset must be UTF-8 (bodies are decoded as UTF-8). */
function contentTypeAllowsJsonBody(raw: string): boolean {
  const segments = raw.split(";").map((s) => s.trim()).filter(Boolean)
  if (segments.length === 0) return false
  const mediaType = stripInvisibleChars(segments[0]!).trim().toLowerCase()
  if (mediaType !== "application/json") return false
  for (const param of segments.slice(1)) {
    const cleaned = stripInvisibleChars(param)
    const eq = cleaned.indexOf("=")
    if (eq === -1) continue
    const name = cleaned.slice(0, eq).trim().toLowerCase()
    if (name !== "charset") continue
    let charset = stripInvisibleChars(cleaned.slice(eq + 1)).trim()
    if (
      (charset.startsWith('"') && charset.endsWith('"')) ||
      (charset.startsWith("'") && charset.endsWith("'"))
    ) {
      charset = stripInvisibleChars(charset.slice(1, -1)).trim()
    }
    const normalized = charset.toLowerCase().replace(/[_-]/g, "")
    if (normalized !== "utf8") return false
  }
  return true
}

/**
 * Reject POSTs whose Content-Type is present but not JSON.
 * The solve route runs this after rate-limiting so abusive non-JSON spam counts toward the hourly cap.
 * Missing Content-Type is allowed so legacy clients are not broken.
 */
export function rejectPostWithNonJsonContentType(
  req: Request,
  respond: (body: unknown, init?: ResponseInit) => Response,
): Response | null {
  const raw = req.headers.get("content-type")
  // Treat absent, blank, or invisible-only Content-Type like a missing header (legacy clients).
  if (raw === null || raw.trim() === "") return null
  if (!textHasVisibleContent(raw)) return null
  if (!contentTypeAllowsJsonBody(raw)) {
    return respond({ error: "Invalid request" }, { status: 415 })
  }
  return null
}

/**
 * Reject browser cross-origin POSTs before rate-limiting (no quota charge).
 * When `Origin` is absent, returns null — use `rejectProductionPostWithoutOrigin`
 * after rate-limiting so missing-Origin spam cannot bypass the hourly cap.
 */
export function rejectCrossOriginBrowserPost(
  req: Request,
  respond: (body: unknown, init?: ResponseInit) => Response,
): Response | null {
  const originHeader = req.headers.get("origin")
  // Present but no visible URL (whitespace / zero-width only) — reject before rate-limit.
  if (originHeader !== null && !textHasVisibleContent(originHeader)) {
    return respond({ error: "Invalid request" }, { status: 403 })
  }
  const originUrl = parseBrowserOriginHeader(originHeader)
  if (originHeader !== null && originUrl === null) {
    return respond({ error: "Invalid request" }, { status: 403 })
  }
  if (!originUrl) {
    return null
  }

  const requestScheme = getRequestScheme(req)
  if (
    requestScheme &&
    originUrl.protocol !== `${requestScheme}:`
  ) {
    return respond({ error: "Invalid request" }, { status: 403 })
  }

  const originHost = originUrl.host

  // Only Vercel sets x-forwarded-host at the edge; on self-host it is client-spoofable
  // even when TRUST_PROXY_HEADERS enables trusted XFF/X-Real-IP for rate limits.
  const forwardedHostRaw =
    process.env.VERCEL === "1"
      ? req.headers.get("x-forwarded-host")?.split(",")[0]
      : undefined
  const hostHeader =
    visibleHostHeader(forwardedHostRaw) ??
    visibleHostHeader(req.headers.get("host"))
  // Browsers send Host on same-origin POSTs; Origin without Host cannot be verified.
  if (!hostHeader) {
    return respond({ error: "Invalid request" }, { status: 403 })
  }

  const isHttps = originUrl.protocol === "https:"
  const requestHost = canonicalRequestHost(hostHeader, isHttps)
  const stripTrailingDot = (host: string) => {
    const lower = host.toLowerCase()
    return lower.endsWith(".") && lower.length > 1 ? lower.slice(0, -1) : lower
  }
  const normalizedOriginHost = stripTrailingDot(
    canonicalRequestHost(originHost, isHttps),
  )
  if (normalizedOriginHost !== stripTrailingDot(requestHost)) {
    return respond({ error: "Invalid request" }, { status: 403 })
  }
  return null
}

/**
 * Reject POSTs without `Origin` in production (after rate-limit charge).
 * Set `ALLOW_SOLVE_WITHOUT_ORIGIN=1` for non-browser integrations / health checks.
 */
export function rejectProductionPostWithoutOrigin(
  req: Request,
  respond: (body: unknown, init?: ResponseInit) => Response,
): Response | null {
  if (parseBrowserOriginHeader(req.headers.get("origin"))) {
    return null
  }
  if (
    process.env.NODE_ENV === "production" &&
    process.env.ALLOW_SOLVE_WITHOUT_ORIGIN !== "1"
  ) {
    return respond({ error: "Invalid request" }, { status: 403 })
  }
  return null
}