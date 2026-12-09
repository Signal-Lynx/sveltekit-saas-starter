// Best-effort per-instance guard. The edge/provider remains the authority for
// distributed abuse controls. Never let missing IPs or a full map lock out all users.
export type RateDecision =
  { allowed: true } | { allowed: false; retryAfter: number }
type Bucket = { timestamps: number[]; lastSeen: number }

export function createRateLimiter({
  maxKeys = 4096,
  windowMs = 60_000,
  clock = Date.now,
} = {}) {
  const buckets = new Map<string, Bucket>()
  let lastSweep = -Infinity
  let lastNow = -Infinity
  return {
    check(key: string, limit: number): RateDecision {
      const now = clock()
      if (now < lastNow) {
        // A wall-clock correction must not strand users in a future window.
        buckets.clear()
        lastSweep = -Infinity
      }
      lastNow = now
      if (now - lastSweep >= Math.min(windowMs, 5000)) {
        for (const [id, bucket] of buckets) {
          if (now - bucket.lastSeen >= windowMs) buckets.delete(id)
        }
        lastSweep = now
      }
      let bucket = buckets.get(key)
      if (!bucket) {
        // Preserve active buckets and avoid scanning the entire map for
        // every new identity under load. Next periodic sweep frees capacity.
        if (buckets.size >= maxKeys) return { allowed: true }
        bucket = { timestamps: [], lastSeen: now }
        buckets.set(key, bucket)
      }
      bucket.timestamps = bucket.timestamps.filter((ts) => now - ts < windowMs)
      if (bucket.timestamps.length >= limit) {
        return {
          allowed: false,
          retryAfter: Math.max(
            1,
            Math.ceil((bucket.timestamps[0] + windowMs - now) / 1000),
          ),
        }
      }
      bucket.timestamps.push(now)
      bucket.lastSeen = now
      return { allowed: true }
    },
    get size() {
      return buckets.size
    },
  }
}

type RateRule = {
  key: string
  limit: number
  response: "action" | "api" | "plain"
  message: string
}

export function requestRateRule({
  pathname,
  method,
  ip,
  userId,
}: {
  pathname: string
  method: string
  ip?: string | null
  userId?: string | null
}): RateRule | null {
  // Only the platform's getClientAddress result is passed here, not raw
  // X-Forwarded-For. Unknown addresses must not share one global quota.
  const ipKey =
    ip && ip !== "0.0.0.0" && ip !== "::" && ip.length <= 128
      ? `ip:${ip}`
      : null
  const account = pathname === "/account" || pathname.startsWith("/account/")
  const userKey = userId ? `user:${userId}` : ipKey
  if (method === "POST") {
    if ((pathname === "/access" || pathname === "/login/sign_in") && ipKey) {
      return {
        key: `auth:${pathname}:${ipKey}`,
        limit: 10,
        response: "action",
        message: "Too many attempts. Please try again in a minute.",
      }
    }
    if (
      (pathname === "/login/sign_up" ||
        pathname === "/login/forgot_password") &&
      ipKey
    ) {
      return {
        key: `auth:${pathname}:${ipKey}`,
        limit: 5,
        response: "action",
        message: "Too many attempts. Please try again in a minute.",
      }
    }
    if (pathname === "/contact_us" && ipKey) {
      return {
        key: `contact:${ipKey}`,
        limit: 5,
        response: "action",
        message: "Too many requests. Please wait a minute.",
      }
    }
    if (pathname === "/api/report-error" && ipKey) {
      return {
        key: `diagnostic:${ipKey}`,
        limit: 5,
        response: "api",
        message: "Too many reports. Please wait a minute.",
      }
    }
    // Logout is recovery, not an expensive mutation; never trap a session.
    if (account && pathname !== "/account/sign_out" && userKey) {
      return {
        key: `acct:${pathname}:${userKey}`,
        limit: userId ? 20 : 5,
        response:
          pathname === "/account/subscription/portal" ? "api" : "action",
        message: "Rate limit exceeded. Please slow down.",
      }
    }
  }
  // Account reads, navigation and checkout never share a local quota.
  return null
}

export function rateLimitResponse(
  rule: RateRule,
  retryAfter: number,
  request?: Request,
  serialize?: (data: unknown) => string,
): Response {
  const headers = {
    "Cache-Control": "private, no-store",
    "Retry-After": String(retryAfter),
  }
  if (rule.response === "api") {
    return Response.json(
      { success: false, error: rule.message },
      { status: 429, headers },
    )
  }
  if (
    rule.response === "action" &&
    request?.headers.get("x-sveltekit-action") === "true" &&
    serialize
  ) {
    // SvelteKit deserialize expects the action data to be a devalue string.
    // Non-enhanced forms receive a readable 429 instead of framework JSON.
    const data = {
      errorMessage: rule.message,
      error: rule.message,
      errors: { _: rule.message },
    }
    return Response.json(
      { type: "failure", status: 429, data: serialize(data) },
      { status: 429, headers: { ...headers, "x-sveltekit-action": "true" } },
    )
  }
  return new Response(rule.message, { status: 429, headers })
}
