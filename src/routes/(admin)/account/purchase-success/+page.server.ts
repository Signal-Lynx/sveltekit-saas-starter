import type { PageServerLoad } from "./$types"
import { dev } from "$app/env"
import * as env from "$app/env/private"
import { redirect } from "@sveltejs/kit"
import Stripe from "stripe"
import { STRIPE_API_VERSION } from "#lib/server/stripe-version.ts"
import { supabaseAdmin } from "#lib/server/supabaseAdmin.ts"
import { CLAIM_COOKIE } from "#lib/server/customer-claim.ts"
import { checkCheckoutReturn } from "#lib/server/checkout-return.ts"

export const load: PageServerLoad = async ({
  locals,
  url,
  cookies,
  setHeaders,
}) => {
  setHeaders({
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
  })
  if (!locals.user) {
    throw redirect(
      303,
      `/login?next=${encodeURIComponent(url.pathname + url.search)}`,
    )
  }
  const userId = locals.user.id
  const sessionId = url.searchParams.get("session_id")
  const state = await checkCheckoutReturn({
    userId,
    sessionId,
    preview: dev && url.searchParams.get("preview") === "1",
    getCustomer: async () => {
      const { data, error } = await supabaseAdmin
        .from("stripe_customers")
        .select("stripe_customer_id")
        .eq("user_id", userId)
        .maybeSingle()
      if (error) throw error
      return data?.stripe_customer_id ?? null
    },
    retrieve: async (id) => {
      if (!env.PRIVATE_STRIPE_API_KEY) throw new Error("Stripe unavailable")
      const stripe = new Stripe(env.PRIVATE_STRIPE_API_KEY, {
        apiVersion: STRIPE_API_VERSION,
        timeout: 5000,
        maxNetworkRetries: 1,
      })
      return stripe.checkout.sessions.retrieve(id)
    },
  })
  // A claim refresh never grants entitlements itself. Preserve legacy redirects
  // and allow normal recovery on provider outage; no special refresh for a
  // rejected foreign/malformed session or a development-only preview.
  if (
    state === "confirmed" ||
    state === "pending" ||
    state === "unavailable" ||
    (!sessionId && state !== "preview")
  ) {
    cookies.delete(CLAIM_COOKIE, { path: "/" })
  }
  return { checkoutState: state }
}
