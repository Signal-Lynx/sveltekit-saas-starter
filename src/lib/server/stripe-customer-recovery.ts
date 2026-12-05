// The existing customer mapping is authoritative. Duplicate prevention is
// best effort; no separate reservation table or expired intent can block a
// legitimate first purchase. An unconfirmed mapping must never authorize billing.
export type CustomerRecoveryDeps = {
  lookup: () => Promise<string | null>
  create: () => Promise<string>
  persist: (customerId: string) => Promise<void>
}

export async function ensureStripeCustomer(deps: CustomerRecoveryDeps) {
  const existing = await deps.lookup()
  if (existing) return existing

  let customerId: string
  try {
    customerId = await deps.create()
  } catch (e) {
    // Another request may have completed while Stripe was unavailable.
    const winner = await deps.lookup().catch(() => null)
    if (winner) return winner
    // A later request can retry normally; no persistent failed intent.
    throw e
  }
  if (!customerId) throw new Error("Missing Stripe customer ID")

  try {
    await deps.persist(customerId)
  } catch {
    const winner = await deps.lookup().catch(() => null)
    if (winner) return winner
    // Retry the existing insert-only mapping, not Stripe customer creation.
    await deps.persist(customerId)
  }
  const canonical = await deps.lookup()
  if (!canonical) throw new Error("Stripe customer mapping not confirmed")
  return canonical
}
