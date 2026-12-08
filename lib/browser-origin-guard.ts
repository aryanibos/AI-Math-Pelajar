import {
  stripInvisibleChars,
  textHasVisibleContent,
} from "./education-level"

/** Strip default ports so `Host: app.example:443` matches `Origin: https://app.example`. */
function canonicalRequestHost(hostHeader: string, isHttps: boolean): string {
  const trimmed = hostHeader.trim()
  if (!trimmed) return ""
  try {
    return new URL(`${isHttps ? "https" : "http"}://${trimmed}`).host
  } catch {
    return trimmed.toLowerCase()
  }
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
  const origin = originHeader
    ? stripInvisibleChars(originHeader).trim()
    : ""
  if (!origin) {
    return null
  }

  let originUrl: URL
  try {
    originUrl = new URL(origin)
  } catch {
    return respond({ error: "Invalid request" }, { status: 403 })
  }
  const originHost = originUrl.host

  // Only Vercel sets x-forwarded-host at the edge; on self-host it is client-spoofable
  // even when TRUST_PROXY_HEADERS enables trusted XFF/X-Real-IP for rate limits.
  const forwardedHostRaw =
    process.env.VERCEL === "1"
      ? req.headers.get("x-forwarded-host")?.split(",")[0]?.trim()
      : undefined
  // Empty XFH segment must not block fallback to `Host` (?? only skips null/undefined).
  const forwardedHost = forwardedHostRaw ? forwardedHostRaw : undefined
  const hostHeader = forwardedHost ?? req.headers.get("host")?.trim()
  // Browsers send Host on same-origin POSTs; Origin without Host cannot be verified.
  if (!hostHeader) {
    return respond({ error: "Invalid request" }, { status: 403 })
  }

  const isHttps = originUrl.protocol === "https:"
  const requestHost = canonicalRequestHost(hostHeader, isHttps)
  const normalizedOriginHost = canonicalRequestHost(originHost, isHttps)
  if (normalizedOriginHost.toLowerCase() !== requestHost.toLowerCase()) {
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
  const originHeader = req.headers.get("origin")
  if (
    originHeader !== null &&
    textHasVisibleContent(originHeader) &&
    stripInvisibleChars(originHeader).trim()
  ) {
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