import * as env from "$app/env/private"
import { lmFetch } from "#lib/server/subscription.ts"
import { appendCfAccessHeaders } from "#lib/server/license-api.ts"
import { claimOutcome } from "#lib/server/claim-outcome.ts"
import {
  claimWithNetworkFallback,
  nativeLmRequest,
} from "#lib/server/lm-recovery.ts"
import type { Cookies } from "@sveltejs/kit"

export const CLAIM_COOKIE = "lm_claim_check"

export async function syncCustomerClaim(
  locals: App.Locals,
  cookies: Cookies,
  url: URL,
  manual = false,
) {
  const result = await claimOutcome(
    locals.user,
    locals.verifiedClaimEmail,
    async (identity) => {
      const base = env.PRIVATE_LICENSE_MANAGER_URL?.replace(/\/+$/, "")
      const key =
        env.PRIVATE_LM_INTERNAL_API_KEY || env.PRIVATE_LICENSE_MANAGER_API_KEY
      if (!base || !key) return { ok: false }
      const headers = appendCfAccessHeaders({
        "Content-Type": "application/json",
        "X-Internal-API-Key": key,
        "X-Request-ID": locals.requestId,
        "X-Forwarded-For": locals.clientIp,
        "ngrok-skip-browser-warning": "true",
      })
      const endpoint = `${base}/api/v1/internal/licenses/claim-by-email`
      const init = { method: "POST", headers, body: JSON.stringify(identity) }
      return claimWithNetworkFallback(
        () =>
          lmFetch(endpoint, {
            ...init,
            firstTimeoutMs: manual ? 2500 : 1500,
            retryTimeoutMs: manual ? 8000 : 2000,
          }),
        () => nativeLmRequest(endpoint, init, 8000),
        manual,
      )
    },
  )
  if (result === "ok") {
    cookies.set(CLAIM_COOKIE, "true", {
      path: "/",
      maxAge: 3600,
      httpOnly: true,
      sameSite: "lax",
      secure: url.protocol === "https:",
    })
  } else {
    cookies.delete(CLAIM_COOKIE, { path: "/" })
    locals.log.warn("customer.claim.not_completed", { outcome: result })
  }
  return result
}
