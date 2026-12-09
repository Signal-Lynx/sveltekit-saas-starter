// Password policy for new passwords only; existing passwords remain usable.
export function passwordProblem(value: string): string | null {
  if ([...value].length < 15) return "Password must be at least 15 characters."
  // Supabase uses bcrypt; do not silently truncate multibyte passwords.
  if (Buffer.byteLength(value, "utf8") > 72)
    return "Password must be at most 72 UTF-8 bytes."
  return null
}

export function formString(data: FormData, name: string): string {
  const value = data.get(name)
  return typeof value === "string" ? value : ""
}

export function recentMethod(
  methods: readonly unknown[] | null | undefined,
  method: string,
  maxAgeSeconds: number,
  now = Date.now(),
): boolean {
  return (methods ?? []).some((entry) => {
    if (!entry || typeof entry !== "object") return false
    const value = entry as { method?: unknown; timestamp?: unknown }
    if (
      value.method !== method ||
      typeof value.timestamp !== "number" ||
      !Number.isFinite(value.timestamp)
    )
      return false
    const age = now / 1000 - value.timestamp
    return age >= 0 && age <= maxAgeSeconds
  })
}
