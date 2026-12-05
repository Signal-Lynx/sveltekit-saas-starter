/** Optional sandbox-only reporting. None of these fields grants access. */
export type RecoveryStatus =
  | "pending"
  | "temporarily_unavailable"
  | "ownership_conflict"
  | "no_matching_purchase"

export type RecoveryReceipt = {
  status: RecoveryStatus
  claimed_count: number | null
  resources_queued: number | null
  resources_unconfirmed: number | null
  scope_incomplete: boolean | null
  ownership_conflict: boolean | null
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null
}

function flag(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null
}

/** The optional pulse is off unless its exact HTTPS target is explicitly selected in test mode. */
export function sandboxRecoveryEnabled(
  selected: string | undefined,
  configured: string | undefined,
  stripeKey: string | undefined,
): boolean {
  if (!selected || !configured || !stripeKey?.startsWith("sk_test_"))
    return false
  try {
    const a = new URL(selected)
    const b = new URL(configured)
    return (
      [a, b].every(
        (u) =>
          u.protocol === "https:" &&
          !u.username &&
          !u.password &&
          !u.search &&
          !u.hash,
      ) && a.href.replace(/\/+$/, "") === b.href.replace(/\/+$/, "")
    )
  } catch {
    return false
  }
}

/** Preserve independently confirmed local claims, even if optional reporting is incomplete. */
export function parseRecoveryReceipt(value: unknown): RecoveryReceipt {
  const r = record(value)
  const queued = count(r.resources_queued)
  const unconfirmed = count(r.resources_unconfirmed)
  const incomplete = flag(r.scope_incomplete)
  const conflict = flag(r.ownership_conflict)
  let status: RecoveryStatus = "temporarily_unavailable"
  if (r.status === "pending" && queued !== null && queued > 0)
    status = "pending"
  else if (queued === 0 && unconfirmed === 0 && incomplete === false) {
    if (r.status === "ownership_conflict" && conflict === true)
      status = "ownership_conflict"
    else if (r.status === "no_matching_purchase" && conflict === false)
      status = "no_matching_purchase"
  }
  return {
    status,
    claimed_count: count(r.claimed_count),
    resources_queued: status === "pending" ? queued : null,
    resources_unconfirmed: unconfirmed,
    scope_incomplete: incomplete,
    ownership_conflict: conflict,
  }
}

export function recoveryMessages(r: RecoveryReceipt): string[] {
  const messages: string[] = []
  if (r.claimed_count !== null && r.claimed_count > 0)
    messages.push(
      `${r.claimed_count} existing license(s) linked to your account.`,
    )
  else if (r.claimed_count === null)
    messages.push("The number of newly linked licenses could not be confirmed.")
  if (r.status === "pending")
    messages.push(
      `${r.resources_queued} purchase resource(s) queued for review. License recovery is pending, not completed. Check your licenses again later.`,
    )
  else if (r.status === "no_matching_purchase")
    messages.push(
      "No additional purchase resources were found in the searched account scope.",
    )
  else if (r.status === "temporarily_unavailable")
    messages.push(
      "Additional purchase recovery could not be confirmed. Please try again later if a license is missing.",
    )
  if (r.ownership_conflict === true || r.status === "ownership_conflict")
    messages.push(
      "A purchase association needs review. Please contact support if a license is missing.",
    )
  if (r.scope_incomplete === true)
    messages.push("Some purchase information could not be checked.")
  if (r.resources_unconfirmed !== null && r.resources_unconfirmed > 0)
    messages.push(
      `${r.resources_unconfirmed} purchase resource(s) could not be confirmed as queued.`,
    )
  return messages
}

/** Additive diagnostic values are descriptive only. Unknown is never zero. */
export function licenseDiagnosticLines(value: unknown): string[] {
  const r = record(value)
  const fields = [
    "active_activation_count",
    "seat_allowance",
    "available_seats",
    "numeric_tier_level",
    "association_status",
    "reconciliation_status",
    "last_successful_reconciliation_at",
  ]
  if (!fields.some((f) => Object.hasOwn(r, f))) return []
  const lines: string[] = []
  for (const [key, label] of [
    ["product_identifier", "Product identifier"],
    ["tier_identifier", "Tier identifier"],
  ]) {
    if (typeof r[key] === "string" && r[key]) lines.push(`${label}: ${r[key]}`)
  }
  for (const [key, label] of [
    ["active_activation_count", "Active activations"],
    ["seat_allowance", "Seat allowance"],
    ["available_seats", "Available seats"],
    ["numeric_tier_level", "Tier level"],
  ]) {
    if (Object.hasOwn(r, key))
      lines.push(`${label}: ${count(r[key]) ?? "Unavailable"}`)
  }
  if (Object.hasOwn(r, "association_status"))
    lines.push(
      `Account association: ${r.association_status === "claimed" ? "Linked" : r.association_status === "unclaimed" ? "Not linked" : "Unavailable"}`,
    )
  if (Object.hasOwn(r, "reconciliation_status"))
    lines.push(
      `Purchase observation: ${r.reconciliation_status === "subscription_observed" ? "Historical subscription observation (not a completion receipt)" : r.reconciliation_status === "not_applicable" ? "Not applicable" : "Unavailable"}`,
    )
  // The current receipt does not expose an authoritative last-success timestamp. Never infer one.
  if (Object.hasOwn(r, "last_successful_reconciliation_at"))
    lines.push(
      "Last confirmed reconciliation: Not reported by this server version",
    )
  return lines
}
