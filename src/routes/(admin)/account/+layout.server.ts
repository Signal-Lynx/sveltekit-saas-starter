// src/routes/(admin)/account/+layout.server.ts
import { supabaseAdmin } from "#lib/server/supabaseAdmin.ts"
import { redirect } from "@sveltejs/kit"
import type { LayoutServerLoad } from "./$types"
import { CLAIM_COOKIE, syncCustomerClaim } from "#lib/server/customer-claim.ts"

/**
 * This layout is the primary guard for all /account pages.
 * Its responsibilities are to:
 * 1. Ensure the user is authenticated.
 * 2. Fetch the user's basic profile data.
 * 3. NEW: Automatically sync licenses (claim-by-email) if needed.
 */
export const load: LayoutServerLoad = async ({ locals, url, cookies }) => {
  const { user } = locals

  // 1. Authentication Guard
  if (!user) {
    console.warn("[account guard] no user → /login", { path: url.pathname })
    throw redirect(
      303,
      `/login?next=${encodeURIComponent(url.pathname + url.search)}`,
    )
  }

  // 2. Fetch Profile
  const { data, error } = await supabaseAdmin
    .from("profiles")
    .select("*")
    .eq("id", user.id)
    .single()

  if (error) {
    console.error("[account guard] profile fetch error", {
      userId: user.id,
      errorMessage: error.message,
    })
  }

  // 3. Auto-Claim Logic (Sync licenses on session start or after purchase)
  // We use a cookie to ensure this runs only once per session/hour, not on every click.
  // The 'purchase-success' page deletes this cookie to force a refresh.
  if (locals.verifiedClaimEmail && !cookies.get(CLAIM_COOKIE)) {
    // Manual refresh already attempted this request; retry on a later navigation.
    if (
      !locals.manualRecoveryAttempted &&
      !url.searchParams.has("claim_failed")
    ) {
      await syncCustomerClaim(locals, cookies, url)
    }
  }

  return {
    session: null,
    user,
    profile: data ?? null,
  }
}
