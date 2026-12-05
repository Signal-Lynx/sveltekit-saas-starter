import { createHash } from "node:crypto"

/** Stripe keys are account-wide; isolate caller input by operation and owner. */
export function portalIdempotencyKey(
  userId: string,
  customerId: string,
  provided?: string | null,
  now = Date.now(),
): string {
  const input = provided?.trim()
  const request = input
    ? ["client", input]
    : ["bucket", Math.floor(now / 15_000)]
  return (
    "bp:" +
    createHash("sha256")
      .update(JSON.stringify([userId, customerId, request]))
      .digest("hex")
  )
}
