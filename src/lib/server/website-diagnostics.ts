// Bound untrusted browser telemetry before parsing or forwarding it.
export const MAX_DIAGNOSTIC_BYTES = 64 * 1024
const MAX_SUMMARY = 2048
const MAX_DETAILS = 16384

export type Diagnostic = { message: string; stack: string }
export type DiagnosticInput =
  | { status: "valid"; diagnostic: Diagnostic }
  | { status: "invalid" | "too-large" | "unsupported" | "cross-origin" }
export type DiagnosticDelivery = "delivered" | "ignored" | "unavailable"

export function sanitizeDiagnosticText(
  value: string,
  limit: number,
  secrets: readonly string[] = [],
): string {
  // Bound work even for internal exceptions; redact before final truncation.
  let text = value.slice(0, MAX_DIAGNOSTIC_BYTES)
  for (const secret of [...new Set(secrets)].sort(
    (a, b) => b.length - a.length,
  )) {
    if (secret.length >= 8) text = text.split(secret).join("[redacted]")
  }
  return (
    text
      // URLs in stack traces may contain auth codes or signed download parameters.
      .replace(/(https?:\/\/[^\s?#<>"']+)[?#][^\s<>"']*/gi, "$1?[redacted]")
      .replace(
        /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi,
        "[redacted authorization]",
      )
      .replace(
        /\b(?:sk_(?:live|test)_|rk_(?:live|test)_|whsec_|sb_secret_)[A-Za-z0-9_-]+/g,
        "[redacted secret]",
      )
      .replace(
        /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
        "[redacted token]",
      )
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
      .slice(0, limit)
  )
}

export function normalizeDiagnostic(
  input: unknown,
  secrets: readonly string[] = [],
): Diagnostic {
  // Do not serialize arbitrary thrown objects: SDK errors can include headers,
  // request bodies, credentials and customer records.
  const candidate =
    input instanceof Error || (typeof input === "object" && input !== null)
      ? (input as { message?: unknown; stack?: unknown })
      : null
  const message = typeof input === "string" ? input : candidate?.message
  return {
    message: sanitizeDiagnosticText(
      typeof message === "string" && message.trim() ? message : "Unknown Error",
      MAX_SUMMARY,
      secrets,
    ),
    stack: sanitizeDiagnosticText(
      typeof candidate?.stack === "string"
        ? candidate.stack
        : "No stack trace available.",
      MAX_DETAILS,
      secrets,
    ),
  }
}

export async function readBrowserDiagnostic(
  request: Request,
  expectedOrigin: string,
): Promise<DiagnosticInput> {
  const origin = request.headers.get("origin")
  const site = request.headers.get("sec-fetch-site")
  // Same-origin browser beacon/fetch supported; do not require browser-only
  // headers from older clients. This is not authentication of non-browser clients.
  if (
    (origin !== null && origin !== expectedOrigin) ||
    site === "cross-site" ||
    site === "same-site"
  ) {
    return { status: "cross-origin" }
  }
  const media = request.headers
    .get("content-type")
    ?.split(";")[0]
    .trim()
    .toLowerCase()
  if (media && media !== "application/json" && media !== "text/plain")
    return { status: "unsupported" }
  const length = request.headers.get("content-length")
  if (
    length !== null &&
    /^\d+$/.test(length) &&
    Number(length) > MAX_DIAGNOSTIC_BYTES
  )
    return { status: "too-large" }
  if (!request.body) return { status: "invalid" }
  const reader = request.body.getReader()
  const decoder = new TextDecoder("utf-8", { fatal: true })
  let size = 0
  let text = ""
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_DIAGNOSTIC_BYTES) {
        void reader.cancel().catch(() => {})
        return { status: "too-large" }
      }
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
    const data: unknown = JSON.parse(text)
    if (!data || typeof data !== "object" || Array.isArray(data))
      return { status: "invalid" }
    const { message, stack } = data as Record<string, unknown>
    if (
      typeof message !== "string" ||
      !message.trim() ||
      (stack != null && typeof stack !== "string")
    )
      return { status: "invalid" }
    return {
      status: "valid",
      diagnostic: {
        message,
        stack: typeof stack === "string" ? stack : "No stack trace available.",
      },
    }
  } catch {
    void reader.cancel().catch(() => {})
    return { status: "invalid" }
  } finally {
    reader.releaseLock()
  }
}

export function diagnosticIsNoise(diagnostic: Diagnostic): boolean {
  return /chrome-extension:\/\/|metamask|inpage\.js/i.test(
    `${diagnostic.message}\n${diagnostic.stack}`,
  )
}

// Preserve LM107's primary/legacy endpoint contract. Only a confirmed 404
// selects the legacy path; other failures do not claim successful delivery.
export async function deliverDiagnostic(
  send: (legacy: boolean) => Promise<{ ok: boolean; status: number }>,
): Promise<DiagnosticDelivery> {
  try {
    let response = await send(false)
    if (response.status === 404) response = await send(true)
    return response.ok ? "delivered" : "unavailable"
  } catch {
    return "unavailable"
  }
}
