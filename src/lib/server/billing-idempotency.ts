import { createHash } from "node:crypto"

/** Stripe keys are account-wide; isolate caller input by operation and owner. */
export function portalIdempotencyKey(
  userId: string,
  customerId: string,
  provided?: string | null,
  now = Date.now(),
  returnUrl?: string,
): string {
  const input = provided?.trim()
  const request = input
    ? ["client", input]
    : ["bucket", Math.floor(now / 15_000)]
  return (
    "bp:" +
    createHash("sha256")
      .update(
        JSON.stringify(
          returnUrl
            ? [userId, customerId, request, returnUrl]
            : [userId, customerId, request],
        ),
      )
      .digest("hex")
  )
}

// Scope retries to the complete commercial request, including price, customer,
// return origin and operation. Never reuse a key across different parameters.
export function checkoutIdempotencyKey(
  userId: string,
  params: unknown,
  now = Date.now(),
): string {
  return (
    "co:" +
    createHash("sha256")
      .update(JSON.stringify([userId, params, Math.floor(now / 15000)]))
      .digest("hex")
  )
}
