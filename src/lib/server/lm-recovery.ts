type LmResponse = { ok: boolean; status: number; text(): Promise<string> }

/** The authenticated LM107 entitlement endpoint returns an array, including [] for a new user. */
export async function checkoutAvailable(
  primary: () => Promise<LmResponse>,
  retry: () => Promise<LmResponse>,
): Promise<boolean> {
  const attempt = async (send: () => Promise<LmResponse>) => {
    try {
      const response = await send()
      if (response.ok) {
        // Check the endpoint, not the customer's eligibility or individual license rows.
        return Array.isArray(JSON.parse(await response.text()))
          ? "ready"
          : "retry"
      }
      return response.status === 408 ||
        response.status === 429 ||
        response.status >= 500
        ? "retry"
        : "unavailable"
    } catch {
      return "retry"
    }
  }
  const result = await attempt(primary)
  return (
    result === "ready" ||
    (result === "retry" && (await attempt(retry)) === "ready")
  )
}

/** A manual verified-email claim retains the original last-resort network fallback. */
export async function claimWithNetworkFallback<T>(
  primary: () => Promise<T>,
  fallback: () => Promise<T>,
  manual: boolean,
): Promise<T> {
  try {
    return await primary()
  } catch (err) {
    if (!manual) throw err
    return fallback()
  }
}

/** Read the body inside the timeout; never forward private headers through redirects. */
export async function nativeLmRequest(
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
  timeoutMs: number,
): Promise<LmResponse> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, {
      ...init,
      signal: controller.signal,
      redirect: "error",
      cache: "no-store",
    })
    const body = await response.text()
    return {
      ok: response.ok,
      status: response.status,
      async text() {
        return body
      },
    }
  } finally {
    clearTimeout(timer)
  }
}

/** Coalesce overlapping reads for the same identity, never reject another customer for traffic. */
export function createReadCoalescer<T>() {
  const pending = new Map<string, Promise<T>>()
  return (key: string, read: () => Promise<T>): Promise<T> => {
    const existing = pending.get(key)
    if (existing) return existing
    const operation = Promise.resolve()
      .then(read)
      .finally(() => pending.delete(key))
    pending.set(key, operation)
    return operation
  }
}
