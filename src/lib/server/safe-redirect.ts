// Accept only local paths. URLSearchParams has already decoded the outer query.
// Validate the original and decoded path, then the browser-normalized result.
export function safeNext(
  raw: string | null | undefined,
  fallback = "/account",
): string {
  if (!raw || raw.length > 4096) return fallback
  const path = raw.split(/[?#]/, 1)[0]
  const unsafe = (s: string) =>
    // eslint-disable-next-line no-control-regex
    !s.startsWith("/") || s.startsWith("//") || /[\\\x00-\x20\x7f]/.test(s)
  // eslint-disable-next-line no-control-regex
  if (unsafe(path) || /[\x00-\x1f\x7f]/.test(raw)) return fallback
  try {
    const decoded = decodeURIComponent(path)
    if (unsafe(decoded)) return fallback
    const origin = "https://local.invalid"
    const target = new URL(raw, origin)
    if (target.origin !== origin || unsafe(target.pathname)) return fallback
    const decodedNormalized = decodeURIComponent(target.pathname)
    if (unsafe(decodedNormalized)) return fallback
    return target.pathname + target.search + target.hash
  } catch {
    return fallback
  }
}
