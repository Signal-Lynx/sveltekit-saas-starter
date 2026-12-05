export type CheckoutReturnState =
  | "confirmed"
  | "pending"
  | "incomplete"
  | "unverified"
  | "unavailable"
  | "preview"

export type ReturnSession = {
  id: string
  customer: string | { id: string } | null
  metadata: Record<string, string> | null
  client_reference_id: string | null
  mode: string | null
  status: string | null
  payment_status: string | null
}

// Presentation and reconciliation only. Never grant licenses from this result.
export async function checkCheckoutReturn(input: {
  userId: string
  sessionId: string | null
  preview: boolean
  getCustomer: () => Promise<string | null>
  retrieve: (sessionId: string) => Promise<ReturnSession>
}): Promise<CheckoutReturnState> {
  if (!input.userId) return "unverified"
  if (!input.sessionId) return input.preview ? "preview" : "unverified"
  if (!/^cs_(?:test_|live_)[A-Za-z0-9_]{1,240}$/.test(input.sessionId)) {
    return "unverified"
  }
  try {
    const mapped = await input.getCustomer()
    if (!mapped) return "unverified"
    const session = await input.retrieve(input.sessionId)
    const customer =
      typeof session.customer === "string"
        ? session.customer
        : session.customer?.id
    if (
      session.id !== input.sessionId ||
      customer !== mapped ||
      session.metadata?.supabase_user_id !== input.userId ||
      session.client_reference_id !== input.userId ||
      (session.mode !== "payment" && session.mode !== "subscription")
    )
      return "unverified"
    if (session.status !== "complete") return "incomplete"
    if (
      session.payment_status === "paid" ||
      session.payment_status === "no_payment_required"
    ) {
      return "confirmed"
    }
    return session.payment_status === "unpaid" ? "pending" : "unverified"
  } catch {
    return "unavailable"
  }
}
