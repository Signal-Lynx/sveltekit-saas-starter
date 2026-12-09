import { hasAccess, mintAccess, betaScope } from "#lib/server/gate-access.ts"
import { passphraseMatches, grantLifetime } from "#lib/server/access-grants.ts"
// src/routes/(admin)/account/(menu)/downloads/beta/+page.server.ts (FINAL CORRECTED VERSION)
import { fail, error } from "@sveltejs/kit"
import type { PageServerLoad, Actions } from "./$types"
import { betaProducts } from "#lib/data/beta_products.ts"
import type { BetaProduct as BetaProductDef } from "#lib/data/beta_products.ts"
import * as env from "$app/env/private"
import {
  betaPolicy,
  hasDownloadEntitlement,
} from "#lib/server/customer-access.ts"
import { supabaseAdmin } from "#lib/server/supabaseAdmin.ts"
import { getUserSubscriptionState } from "#lib/server/subscription.ts"
import { loadSubscriptionState } from "#lib/server/subscriptionLoader.ts"

// --- Types ---
type Status = "ineligible" | "locked" | "unlocked"
type ProductWithStatus = BetaProductDef & {
  status: Status
  hasProductionLicense: boolean
}
type ParentData = {
  profile?: { is_beta_tester?: boolean }
}

/**
 * Determines the status of a beta product for the current user.
 */
function computeStatus(
  product: BetaProductDef,
  productionEntitlements: Set<string>,
  getCookie: (name: string) => string | undefined,
  userId: string | undefined,
): { status: Status; hasProductionLicense: boolean } {
  const hasCookie = hasAccess(
    getCookie(product.cookieName),
    betaScope(product, userId),
  )
  const requiredProdId = betaPolicy(product.id)?.productId
  const hasProductionLicense =
    !!requiredProdId &&
    hasDownloadEntitlement(requiredProdId, [...productionEntitlements])

  if (!hasProductionLicense) {
    return { status: "ineligible", hasProductionLicense: false }
  }

  if (hasCookie) {
    return { status: "unlocked", hasProductionLicense: true }
  }

  return { status: "locked", hasProductionLicense: true }
}

// --- Load ---
export const load: PageServerLoad = async (event) => {
  const { parent, cookies } = event
  const { profile } = (await parent()) as ParentData

  // Gate 1: User must be a designated beta tester.
  if (!profile?.is_beta_tester) {
    throw error(
      403,
      "Access Denied: This area is for authorized beta testers only.",
    )
  }

  // Use the central subscription loader to get the user's production entitlements.
  const { subscriptionState } = await loadSubscriptionState(event)
  const productionEntitlements = new Set(subscriptionState.ownedProductIds)

  const productsWithStatus: ProductWithStatus[] = betaProducts.map(
    (product) => {
      // Gate 2: Determine status based on production license and passphrase cookie.
      const { status, hasProductionLicense } = computeStatus(
        product,
        productionEntitlements,
        (n) => cookies.get(n),
        event.locals.user?.id,
      )
      return { ...product, status, hasProductionLicense }
    },
  )

  // Pass the full state to the client so it can make decisions.
  return { productsWithStatus, subscriptionState }
}

// --- Actions ---
export const actions: Actions = {
  redeem: async ({ request, cookies, locals }) => {
    if (!locals.user) return fail(401, { error: "Sign in first." })
    const { data, error: profileError } = await supabaseAdmin
      .from("profiles")
      .select("is_beta_tester")
      .eq("id", locals.user.id)
      .maybeSingle()
    if (profileError)
      return fail(503, { error: "Beta access temporarily unavailable." })
    if (data?.is_beta_tester !== true)
      return fail(403, { error: "Beta access denied." })
    const formData = await request.formData()
    const passphrase = formData.get("passphrase")
    const productId = formData.get("productId")

    if (typeof passphrase !== "string" || typeof productId !== "string") {
      return fail(400, { error: "Missing passphrase or product ID." })
    }

    const product = betaProducts.find((p) => p.id === productId)
    if (!product) {
      return fail(404, { error: "Invalid beta product." })
    }

    const required = betaPolicy(product.id)?.productId
    const state = await getUserSubscriptionState(locals.user, {
      forceReload: true,
    })
    if (state.lmError)
      return fail(503, {
        error: "License server temporarily unavailable.",
        productId,
      })
    if (!required || !hasDownloadEntitlement(required, state.ownedProductIds))
      return fail(403, { error: "Production license required.", productId })

    const expectedPassphrase = env[product.envVariable as keyof typeof env]

    if (passphraseMatches(passphrase, expectedPassphrase)) {
      const grant = mintAccess(betaScope(product, locals.user.id))
      if (!grant)
        return fail(503, {
          error: "Beta access temporarily unavailable.",
          productId,
        })
      cookies.set(product.cookieName, grant, {
        path: "/",
        httpOnly: true,
        secure: true,
        sameSite: "strict",
        maxAge: grantLifetime.beta, // Cookie is valid for 30 days
      })
      return { success: true, productId }
    }

    return fail(401, { error: "Invalid passphrase.", productId })
  },
}
