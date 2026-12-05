import * as env from "$app/env/private"
import type { Cookies } from "@sveltejs/kit"
import { appendCfAccessHeaders } from "#lib/server/license-api.ts"
import { nativeLmRequest } from "#lib/server/lm-recovery.ts"
import { CLAIM_COOKIE, syncCustomerClaim } from "#lib/server/customer-claim.ts"
import {
  parseRecoveryReceipt,
  recoveryMessages,
  sandboxRecoveryEnabled,
} from "#lib/lm108-recovery.ts"

/** Explicit POST action only. Production and LM107 take the unchanged claim path. */
export async function optionalCustomerReconciliation(
  locals: App.Locals,
  cookies: Cookies,
  url: URL,
): Promise<string[] | null> {
  const base = env.PRIVATE_LICENSE_MANAGER_URL?.replace(/\/+$/, "")
  if (
    !sandboxRecoveryEnabled(
      env.PRIVATE_LM108_RECONCILE_SANDBOX_URL,
      base,
      env.PRIVATE_STRIPE_API_KEY,
    )
  )
    return null
  locals.manualRecoveryAttempted = true
  const user = locals.user
  if (!user?.id || !user.email || user.email !== locals.verifiedClaimEmail)
    return ["Confirm your account email before requesting purchase recovery."]
  let receipt = parseRecoveryReceipt(null)
  const key =
    env.PRIVATE_LM_INTERNAL_API_KEY || env.PRIVATE_LICENSE_MANAGER_API_KEY
  if (base && key) {
    try {
      const response = await nativeLmRequest(
        `${base}/api/v1/internal/users/reconcile`,
        {
          method: "POST",
          headers: appendCfAccessHeaders({
            "Content-Type": "application/json",
            "X-Internal-API-Key": key,
            "X-Request-ID": locals.requestId,
            "X-Forwarded-For": locals.clientIp,
            "ngrok-skip-browser-warning": "true",
          }),
          body: JSON.stringify({
            supabase_user_id: user.id,
            email: user.email,
          }),
        },
        8000,
      )
      if (response.ok)
        receipt = parseRecoveryReceipt(JSON.parse(await response.text()))
    } catch {
      // An uncertain response may already have queued work. Do not repeat the pulse.
    }
  }
  const messages = recoveryMessages(receipt)
  if (receipt.claimed_count !== null) {
    cookies.set(CLAIM_COOKIE, "true", {
      path: "/",
      maxAge: 3600,
      httpOnly: true,
      sameSite: "lax",
      secure: url.protocol === "https:",
    })
  } else {
    // Independent existing local association recovery; never report an invented count.
    const fallback = await syncCustomerClaim(locals, cookies, url, true)
    if (fallback === "ok") messages.push("Standard license sync completed.")
  }
  return messages
}
