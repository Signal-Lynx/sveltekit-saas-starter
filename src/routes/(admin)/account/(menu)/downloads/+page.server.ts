// src/routes/(admin)/account/(menu)/downloads/+page.server.ts
import { redirect } from "@sveltejs/kit"
import type { PageServerLoad, Actions } from "./$types"
import { mapIdentifierToProduct } from "#lib/server/product_matcher.ts"
import { ACTIVEISH_STATUSES, type LMEntitlement } from "#lib/types.ts"
import * as env from "$app/env/private"
import { loadSubscriptionState } from "#lib/server/subscriptionLoader.ts"
import { DOWNLOAD_PREFIXES, SECURE_DOWNLOADS_BASE } from "../../../../../config"
import { listFiles, type R2File } from "#lib/server/r2.ts"
import { README_PREFIXES, PUBLIC_ASSETS_BASE } from "../../../../../config"
import { syncCustomerClaim } from "#lib/server/customer-claim.ts"
import { optionalCustomerReconciliation } from "#lib/server/customer-reconcile.ts"

// -------------------------------
// Helpers & Constants
// -------------------------------

type Bucket = "hoverboard" | "timeline_c"
const ACTIVEISH = new Set<string>(ACTIVEISH_STATUSES)

const isActiveish = (status?: string | null): boolean => {
  if (!status) return false
  return ACTIVEISH.has(status)
}

// Map internal product IDs to buckets
const BUCKET_BY_PRODUCT_ID: Record<string, Bucket | undefined> = {
  hoverboard: "hoverboard",
  antigrav: "hoverboard", // Subscription includes the download
  timeline_c: "timeline_c",
}

// Pick the most recently modified file's URL from an R2 listing
function latestUrl(files: R2File[] | undefined): string | null {
  if (!files || files.length === 0) return null
  const sorted = [...files].sort(
    (a, b) =>
      (b.lastModified?.getTime?.() ?? 0) - (a.lastModified?.getTime?.() ?? 0),
  )
  return sorted[0]?.url ?? null
}

// -------------------------------
type Entitlements = { [K in Bucket]: boolean }

export const load: PageServerLoad = async (event) => {
  const { subscriptionState } = await loadSubscriptionState(event)

  const entitlements: Entitlements = {
    hoverboard: false,
    timeline_c: false,
  }

  const hoverLicenses: LMEntitlement[] = []
  const timelineLicenses: LMEntitlement[] = []

  const items: LMEntitlement[] = (subscriptionState?.entitlements ??
    []) as unknown as LMEntitlement[]

  for (const e of items) {
    if (!isActiveish(e.status)) continue
    const key = e.license_key?.trim()
    if (!key) continue

    const matchedProduct = mapIdentifierToProduct(
      e.product_identifier,
      e.tier_identifier,
      e.product_display_name,
      e.tier_display_name,
    )
    const bucket = matchedProduct
      ? BUCKET_BY_PRODUCT_ID[matchedProduct.id]
      : undefined

    if (!bucket) {
      console.warn("downloads: unmatched entitlement", {
        product_identifier: e.product_identifier,
        tier_identifier: e.tier_identifier,
        product_display_name: e.product_display_name,
        tier_display_name: e.tier_display_name,
        status: e.status,
      })
      continue
    }

    if (bucket === "hoverboard") {
      entitlements.hoverboard = true
      hoverLicenses.push(e)
    } else if (bucket === "timeline_c") {
      entitlements.timeline_c = true
      timelineLicenses.push(e)
    }
  }

  const sortLicenses = (arr: LMEntitlement[]) =>
    arr.sort((a, b) => (a.license_key ?? "").localeCompare(b.license_key ?? ""))

  // Fetch file lists from R2 for entitled products + public READMEs
  const [
    hoverDownloads,
    timelineDownloads,

    // public READMEs
    hoverReadmes,
    timelineReadmes,
  ] = await Promise.all([
    // secure downloads (entitled)
    entitlements.hoverboard
      ? listFiles(DOWNLOAD_PREFIXES.hoverboard, SECURE_DOWNLOADS_BASE)
      : [],
    entitlements.timeline_c
      ? listFiles(DOWNLOAD_PREFIXES.timeline_c, SECURE_DOWNLOADS_BASE)
      : [],

    // public READMEs (explicit bucket = public assets)
    env.PRIVATE_R2_PUBLIC_BUCKET_NAME
      ? listFiles(
          README_PREFIXES.hoverboard,
          PUBLIC_ASSETS_BASE,
          env.PRIVATE_R2_PUBLIC_BUCKET_NAME,
        )
      : [],
    env.PRIVATE_R2_PUBLIC_BUCKET_NAME
      ? listFiles(
          README_PREFIXES.timeline_c,
          PUBLIC_ASSETS_BASE,
          env.PRIVATE_R2_PUBLIC_BUCKET_NAME,
        )
      : [],
  ])

  const filesByProduct = {
    hoverboard: hoverDownloads,
    timeline_c: timelineDownloads,
  }

  // pick latest README per product by lastModified
  const readmeUrls = {
    hoverboard: latestUrl(hoverReadmes),
    timeline_c: latestUrl(timelineReadmes),
  }

  return {
    entitlements,
    licensesByProduct: {
      hoverboard: sortLicenses(hoverLicenses),
      timeline_c: sortLicenses(timelineLicenses),
    },
    subscriptionState,
    filesByProduct,
    readmeUrls,
  }
}

// -------------------------------
// Actions (unchanged logic, just here for completeness)
// -------------------------------
export const actions: Actions = {
  refresh: async ({ cookies, locals, url }) => {
    if (!locals.user) throw redirect(303, "/login?next=/account/downloads")
    const recovery = await optionalCustomerReconciliation(locals, cookies, url)
    if (recovery !== null) return { recovery }
    const result = await syncCustomerClaim(locals, cookies, url, true)
    const status = result === "ok" ? "refreshed=true" : "claim_failed=" + result
    throw redirect(303, `/account/downloads?${status}`)
  },
}
