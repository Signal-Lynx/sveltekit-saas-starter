import { checkoutIdempotencyKey } from "#lib/server/billing-idempotency.ts"
import { hasAccess, purchaseScope } from "#lib/server/gate-access.ts"
// src/routes/(admin)/account/subscribe/[slug]/+page.server.ts
import { allProducts } from "#lib/data/products.ts"
import * as env from "$app/env/private"
import { error, redirect } from "@sveltejs/kit"
import Stripe from "stripe"
import { STRIPE_API_VERSION } from "#lib/server/stripe-version.ts"
import { getOrCreateCustomerId } from "#lib/server/subscription_helpers.ts"
import type { PageServerLoad, Actions } from "./$types"
import { lmFetch } from "#lib/server/subscription.ts"
import { appendCfAccessHeaders } from "#lib/server/license-api.ts"
import { checkoutAvailable, nativeLmRequest } from "#lib/server/lm-recovery.ts"

// Keep the same Stripe API version used elsewhere in the project
// API version is shared across the server

// Example bundle: a Society subscription includes the Hoverboard schematics.
// Replace these example Price IDs together with the catalog entries.
const SOCIETY_PRICE_ID = "price_template_society_B"
const HOVERBOARD_FREE_PRICE_ID = "price_template_hover_free_bundle"

// Simple guard for Stripe price ID format (defensive only; behavior unchanged)
const PRICE_ID_RE = /^price_[A-Za-z0-9]+$/

// Trial configuration (per product, in days).
// Both sample subscription products get a 7-day trial.
const PRODUCT_TRIAL_DAYS: Record<string, number> = {
  timeline_c: 7,
  antigrav: 7,
}

function validatedCheckout({
  params,
  url,
  locals: { user },
  cookies,
}: Pick<
  Parameters<PageServerLoad>[0],
  "params" | "url" | "locals" | "cookies"
>) {
  // Require auth, preserve original redirect behavior
  if (!user) {
    const next = encodeURIComponent(url.pathname)
    throw redirect(303, `/login?next=${next}`)
  }

  // Ensure Stripe is configured; fail fast with a clear error
  const stripeApiKey = env.PRIVATE_STRIPE_API_KEY
  if (!stripeApiKey) {
    console.error("[Subscribe] Missing env.PRIVATE_STRIPE_API_KEY")
    throw error(500, {
      message:
        "Misconfiguration (Stripe key missing). Please contact support if this persists.",
    } as any)
  }

  // Private beta purchase gating (kept identical)
  if (env.PRIVATE_BETA_PURCHASE_PASSWORD) {
    const purchaseAccessGranted = hasAccess(
      cookies.get("purchase_access_granted"),
      purchaseScope(user.id),
    )
    if (!purchaseAccessGranted) {
      const redirectTo = `/access?gate=purchase&next=${encodeURIComponent(url.pathname)}`
      throw redirect(303, redirectTo)
    }
  }

  const priceId = params.slug

  // Defensive check: do not change behavior, just fail earlier with clearer logs
  if (!priceId || !PRICE_ID_RE.test(priceId)) {
    console.warn(`[Subscribe] Invalid priceId format: ${priceId}`)
    throw error(400, { message: "Invalid plan selected." } as any)
  }

  // Preserve the template's hidden-product policy and reject bundle-only prices.
  // The bonus is only permitted as a server-added line item in Society checkout.
  const productToPurchase = allProducts.find(
    (p) =>
      p.stripe_price_id === priceId &&
      !p.hidden &&
      !p.bundleOnly &&
      priceId !== HOVERBOARD_FREE_PRICE_ID,
  )
  if (!productToPurchase) {
    console.warn(`[Subscribe] Blocked purchase of unknown price ID: ${priceId}`)
    throw error(400, { message: "Invalid plan selected." } as any)
  }

  return { user, stripeApiKey, priceId, productToPurchase }
}

// Navigation and prefetch are read-only. Only an explicit form submission
// creates Stripe sessions; all gates and LM readiness are checked again.
export const load: PageServerLoad = (event) => {
  validatedCheckout(event)
  return {}
}

export const actions: Actions = {
  default: async (event) => {
    const { user, stripeApiKey, priceId, productToPurchase } =
      validatedCheckout(event)
    const { url } = event

    // Preserve the original commercial protection: do not initiate a sale when
    // the licensing backend cannot currently be reached. No new customer needs
    // an existing entitlement; an authenticated empty array is a healthy result.
    const lmBase = env.PRIVATE_LICENSE_MANAGER_URL?.replace(/\/+$/, "")
    const lmKey = env.PRIVATE_LICENSE_MANAGER_API_KEY
    const healthUrl = `${lmBase}/api/v1/internal/user-entitlements/${user.id}`
    const healthHeaders = appendCfAccessHeaders({
      Accept: "application/json",
      "X-Internal-API-Key": lmKey ?? "",
      "ngrok-skip-browser-warning": "true",
    })
    if (
      !lmBase ||
      !lmKey ||
      !(await checkoutAvailable(
        () =>
          lmFetch(healthUrl, {
            method: "GET",
            headers: healthHeaders,
            firstTimeoutMs: 1500,
            retryTimeoutMs: 2000,
          }),
        () =>
          nativeLmRequest(
            healthUrl,
            { method: "GET", headers: healthHeaders },
            3000,
          ),
      ))
    ) {
      console.warn(
        "[Subscribe] Licensing service unavailable; checkout paused.",
      )
      throw redirect(303, "/account/billing?error=checkout_unavailable")
    }

    // Resolve/ensure Stripe customer id for the current user
    const { error: idError, customerId } = await getOrCreateCustomerId({ user })
    if (idError || !customerId) {
      console.error(
        "[Subscribe] Failed to get/create Stripe customerId",
        idError,
      )
      throw error(500, {
        message: "Unknown error (PCID). If issue persists, please contact us.",
      } as any)
    }

    // Build line items (preserves existing bundle behavior)
    const line_items = [{ price: priceId, quantity: 1 }]
    if (priceId === SOCIETY_PRICE_ID) {
      line_items.push({ price: HOVERBOARD_FREE_PRICE_ID, quantity: 1 })
    }

    // Compute mode with a safe default (unchanged default = "payment")
    const mode: "payment" | "subscription" =
      productToPurchase.stripe_mode === "subscription"
        ? "subscription"
        : "payment"

    // Lazily create Stripe client (ensures env is validated before instantiation)
    const stripe = new Stripe(stripeApiKey, { apiVersion: STRIPE_API_VERSION })

    // Base session params (success/cancel URLs unchanged)
    const sessionParams: Stripe.Checkout.SessionCreateParams = {
      line_items,
      customer: customerId,
      mode,
      success_url: `${url.origin}/account/purchase-success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${url.origin}/account/billing`,

      // --- SECURITY & COMPLIANCE ---
      // Force 3D Secure (Any = attempt 3DS if card supports it, regardless of risk score)
      payment_method_options: {
        card: {
          request_three_d_secure: "any",
        } as any, // Cast to any to bypass strict type definition missing this property
      },
      // Force user to check a box agreeing to Terms of Service
      consent_collection: {
        terms_of_service: "required",
      },

      // Enable Stripe Tax
      automatic_tax: { enabled: true },

      // Allow customers to enter Promotion Codes (e.g. for testing live mode)
      allow_promotion_codes: true,

      // Let Checkout collect the billing address and save it on the Customer.
      // This satisfies Stripe's requirement for automatic tax calculation.
      billing_address_collection: "auto",
      customer_update: {
        address: "auto",
      },

      // Store supabase user id on the session for reconciliation
      metadata: { supabase_user_id: user.id },
      client_reference_id: user.id,
    }

    // Duplicate metadata on subordinate objects per original behavior
    if (mode === "subscription") {
      // Look up trial days for this product (if any)
      const trialDays = PRODUCT_TRIAL_DAYS[productToPurchase.id] ?? undefined

      sessionParams.subscription_data = {
        metadata: { supabase_user_id: user.id },
        // Only apply a trial if configured for this product
        ...(trialDays ? { trial_period_days: trialDays } : {}),
      }
    } else {
      sessionParams.payment_intent_data = {
        metadata: { supabase_user_id: user.id },
      }
    }

    // Create the Checkout Session; only this call is inside try/catch
    let stripeSession: Stripe.Checkout.Session
    try {
      stripeSession = await stripe.checkout.sessions.create(sessionParams, {
        idempotencyKey: checkoutIdempotencyKey(user.id, sessionParams),
      })
    } catch (e) {
      // Keep original user-facing message; improve server log detail
      console.error("[Subscribe] Error creating Stripe Checkout Session", e)
      throw error(
        500,
        "Stripe Error (SSE): If issue persists please contact us.",
      )
    }

    const checkoutUrl = stripeSession.url
    if (!checkoutUrl) {
      console.error("[Subscribe] Stripe returned no checkout URL", {
        sessionId: stripeSession.id,
      })
      // Preserve original fallback redirect
      throw redirect(303, "/pricing")
    }

    // Important: do NOT wrap this in try/catch — let SvelteKit handle the 303
    throw redirect(303, checkoutUrl, {
      external: ["https://checkout.stripe.com"],
    })
  },
}
