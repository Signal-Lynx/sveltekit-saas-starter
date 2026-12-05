// src/lib/server/subscription_helpers.ts
import { supabaseAdmin } from "#lib/server/supabaseAdmin.ts"
import * as env from "$app/env/private"
import Stripe from "stripe"
import { STRIPE_API_VERSION } from "#lib/server/stripe-version.ts"
import { allProducts } from "#lib/data/products.ts"
import { ensureStripeCustomer } from "#lib/server/stripe-customer-recovery.ts"
import { randomUUID } from "node:crypto"

let stripeClient: Stripe | undefined
function getStripe(): Stripe {
  if (stripeClient) return stripeClient
  const key = env.PRIVATE_STRIPE_API_KEY
  if (!key) throw new Error("Missing PRIVATE_STRIPE_API_KEY")
  stripeClient = new Stripe(key, { apiVersion: STRIPE_API_VERSION })
  return stripeClient
}

// Minimal user shape used throughout the app (matches locals.user)
type MinimalUser = { id: string; email?: string | null }

// ── helpers ───────────────────────────────────────────────────────────────────

/** Convert unknown error-like values into a real Error instance. */
function toError(e: unknown): Error {
  if (e instanceof Error) return e
  if (typeof e === "string") return new Error(e)
  try {
    return new Error(JSON.stringify(e))
  } catch {
    return new Error("Unknown error")
  }
}

/** Pick a primary subscription by status. */
function pickPrimaryStripeSub(
  subs: Stripe.Subscription[],
): Stripe.Subscription | undefined {
  return subs.find(
    (s) =>
      s.status === "active" ||
      s.status === "trialing" ||
      s.status === "past_due",
  )
}

/** Match an app product from a subscription item via product or price. */
function matchAppProductFromItem(item: Stripe.SubscriptionItem) {
  const productId = (item.price?.product as string | undefined) ?? ""
  const priceId = item.price?.id ?? ""

  // Preserve original behavior (product) and add safe fallback (price)
  const match =
    allProducts.find((p) => p.stripe_product_id === productId) ??
    allProducts.find((p) => p.stripe_price_id === priceId)

  return match ?? null
}

/** Fetch all subscription pages for a customer (defensive). */
async function listAllSubscriptionsForCustomer(customerId: string) {
  const pageSize = 100
  let hasMore = true
  let startingAfter: string | undefined
  const out: Stripe.Subscription[] = []

  while (hasMore) {
    const page = await getStripe().subscriptions.list({
      customer: customerId,
      limit: pageSize,
      status: "all",
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    })
    out.push(...page.data)
    hasMore = page.has_more
    startingAfter = page.data.length
      ? page.data[page.data.length - 1].id
      : undefined
  }

  return out
}

// ── public API ────────────────────────────────────────────────────────────────

export const getOrCreateCustomerId = async ({
  user,
}: {
  user: MinimalUser | null
}) => {
  if (!user) {
    return { error: new Error("User not found.") }
  }

  try {
    const customerId = await ensureStripeCustomer({
      lookup: async () => {
        const { data, error } = await supabaseAdmin
          .from("stripe_customers")
          .select("stripe_customer_id")
          .eq("user_id", user.id)
          .maybeSingle()
        if (error) throw toError(error)
        return data?.stripe_customer_id ?? null
      },
      create: async () => {
        // Profile data is optional enrichment, not a checkout prerequisite.
        const profile = await (async () => {
          try {
            const { data, error } = await supabaseAdmin
              .from("profiles")
              .select("full_name, website, company_name")
              .eq("id", user.id)
              .maybeSingle()
            return error ? null : data
          } catch {
            return null
          }
        })()
        const customer = await getStripe().customers.create(
          {
            ...(user.email ? { email: user.email } : {}),
            name: profile?.full_name ?? "",
            metadata: {
              user_id: user.id,
              company_name: profile?.company_name ?? "",
              website: profile?.website ?? "",
            },
          },
          { idempotencyKey: `website-customer:${randomUUID()}` },
        )
        return customer.id
      },
      persist: async (customerId) => {
        const { error } = await supabaseAdmin
          .from("stripe_customers")
          .upsert(
            { user_id: user.id, stripe_customer_id: customerId },
            { onConflict: "user_id", ignoreDuplicates: true },
          )
        if (error) throw toError(error)
      },
    })
    return { customerId }
  } catch (e) {
    return { error: toError(e) }
  }
}

export const fetchSubscription = async ({
  customerId,
}: {
  customerId: string
}) => {
  let subs: Stripe.Subscription[]
  try {
    subs = await listAllSubscriptionsForCustomer(customerId)
  } catch (e) {
    return { error: toError(e) }
  }

  const primaryStripeSubscription = pickPrimaryStripeSub(subs)

  let appSubscription: (typeof allProducts)[number] | null = null
  if (primaryStripeSubscription) {
    for (const item of primaryStripeSubscription.items?.data ?? []) {
      appSubscription = matchAppProductFromItem(item)
      if (appSubscription) break
    }

    if (!appSubscription) {
      if (!primaryStripeSubscription.items?.data?.length) {
        return {
          error: new Error(
            "Stripe subscription has no items or product/price.",
          ),
        }
      }
      return {
        error: new Error(
          "Stripe subscription does not have matching app subscription.",
        ),
      }
    }
  }

  const primarySubscription =
    primaryStripeSubscription && appSubscription
      ? { stripeSubscription: primaryStripeSubscription, appSubscription }
      : null

  const hasEverHadSubscription = subs.length > 0

  return { primarySubscription, hasEverHadSubscription }
}
