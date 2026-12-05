/** Optional LM107/LM108 display telemetry, never a reset authorization decision. */
export function nextResetTimestamp(value: unknown): string | null {
  if (!value || typeof value !== "object") return null
  const row = value as Record<string, unknown>
  for (const field of ["next_allowed_reset_at", "next_reset_at"]) {
    const stamp = row[field]
    if (typeof stamp === "string" && Number.isFinite(Date.parse(stamp))) {
      return stamp
    }
  }
  return null
}

/** Relative seconds are meaningful only on a fresh reset response, not a cached entitlement. */
export function nextResetFromResponse(
  value: unknown,
  now = Date.now(),
): string | null {
  const timestamp = nextResetTimestamp(value)
  if (timestamp) return timestamp
  if (!value || typeof value !== "object") return null
  const row = value as Record<string, unknown>
  const seconds = row.reset_cooldown_seconds ?? row.retry_after_seconds
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0)
    return null
  const date = new Date(now + seconds * 1000)
  return Number.isFinite(date.getTime()) ? date.toISOString() : null
}
