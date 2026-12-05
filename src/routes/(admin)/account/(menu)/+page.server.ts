// src/routes/(admin)/account/(menu)/+page.server.ts
import type { PageServerLoad, Actions } from "./$types"
import { entitlementsToActiveProducts } from "#lib/server/subscription.ts"
import { loadSubscriptionState } from "#lib/server/subscriptionLoader.ts"
import { redirect } from "@sveltejs/kit"
import { syncCustomerClaim } from "#lib/server/customer-claim.ts"
import { optionalCustomerReconciliation } from "#lib/server/customer-reconcile.ts"

export const load: PageServerLoad = async (event) => {
  const { subscriptionState } = await loadSubscriptionState(event)

  const entitlements = Array.isArray(subscriptionState?.entitlements)
    ? subscriptionState.entitlements
    : []

  let activeProducts: ReturnType<typeof entitlementsToActiveProducts>
  try {
    activeProducts = entitlementsToActiveProducts(entitlements)
  } catch (err) {
    console.error("entitlementsToActiveProducts failed:", err)
    activeProducts = []
  }

  return {
    isActiveCustomer: Boolean(subscriptionState?.isActiveCustomer),
    activeProducts,
    planStatus: subscriptionState?.planStatus,
    lmError: subscriptionState?.lmError ?? null,
  }
}

// LM107 recovery: claim verified-email licenses, then read fresh entitlements.
// Optional LM108 recovery is separately enabled only in the authorized sandbox.
export const actions: Actions = {
  refresh: async ({ cookies, locals, url }) => {
    if (!locals.user) throw redirect(303, "/login?next=/account")
    const recovery = await optionalCustomerReconciliation(locals, cookies, url)
    if (recovery !== null) return { recovery }
    const result = await syncCustomerClaim(locals, cookies, url, true)
    const status = result === "ok" ? "refreshed=true" : "claim_failed=" + result
    throw redirect(303, `/account?${status}`)
  },
}
