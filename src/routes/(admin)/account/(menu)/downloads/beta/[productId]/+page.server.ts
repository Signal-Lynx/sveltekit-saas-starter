import { hasAccess, betaScope } from "#lib/server/gate-access.ts"
import { error } from "@sveltejs/kit"
import type { PageServerLoad } from "./$types"
import { getBetaProductById } from "#lib/data/beta_products.ts"
import { loadSubscriptionState } from "#lib/server/subscriptionLoader.ts"
import { betaPolicy, decideDownload } from "#lib/server/customer-access.ts"
import { listFiles } from "#lib/server/r2.ts"
import { SECURE_DOWNLOADS_BASE } from "../../../../../../../config"

export const load: PageServerLoad = async (event) => {
  const { params, parent, cookies } = event
  const { profile } = await parent()
  const { productId } = params

  if (!profile?.is_beta_tester) {
    throw error(403, "Access Denied: Beta area is for authorized testers only.")
  }

  const product = getBetaProductById(productId)
  if (!product) {
    throw error(404, "Beta product not found")
  }

  const policy = betaPolicy(productId)
  if (!policy) throw error(404, "Beta product not found")
  const state = policy.productId
    ? (await loadSubscriptionState(event)).subscriptionState
    : undefined
  const status = decideDownload(policy, {
    betaTester: profile.is_beta_tester === true,
    betaUnlocked:
      hasAccess(
        cookies.get(product.cookieName),
        betaScope(product, event.locals.user?.id),
      ),
    ownedProductIds: state?.ownedProductIds,
    lmError: state?.lmError,
  })
  if (status === 503)
    throw error(503, "License server temporarily unavailable. Please retry.")
  if (status !== 200) throw error(403, "Access denied for this beta product.")

  const prefix = `beta/downloads/${productId}/`
  const files = await listFiles(prefix, SECURE_DOWNLOADS_BASE)

  return {
    product,
    files,
  }
}
