// src/routes/(admin)/account/(menu)/reset-machine-id/+page.server.ts
import { fail, redirect } from "@sveltejs/kit"
import * as env from "$app/env/private"
import type { Actions, PageServerLoad } from "./$types"
import { sendAdminEmail } from "#lib/mailer.ts"
import { syncCustomerClaim } from "#lib/server/customer-claim.ts"
import { lmFetch } from "#lib/server/subscription.ts"
import { allProducts } from "#lib/data/products.ts"
import type { LMEntitlement } from "#lib/types.ts"
import { loadSubscriptionState } from "#lib/server/subscriptionLoader.ts"
import { nextResetFromResponse } from "#lib/reset-telemetry.ts"
import { appendCfAccessHeaders } from "#lib/server/license-api.ts"

// --- Surface entitlements + resolved product names for display ---
import { mapIdentifierToProduct as resolveProduct } from "#lib/server/product_matcher.ts"

export type LicenseRow = LMEntitlement & {
  product_name: string
}

export const load: PageServerLoad = async (event) => {
  const { subscriptionState } = await loadSubscriptionState(event)
  const entitlements = (subscriptionState?.entitlements ??
    []) as LMEntitlement[]

  // Build rows with resolved product names
  const licenses: LicenseRow[] = entitlements.map((e) => {
    const prod = resolveProduct(
      e.product_identifier,
      e.tier_identifier,
      e.product_display_name,
      e.tier_display_name,
    )
    const product_name =
      prod?.name ||
      e.product_identifier ||
      e.tier_identifier ||
      "Unknown product"
    return { ...e, product_name }
  })

  // --- Canonical ordering ---
  const productOrder = new Map<string, number>()
  allProducts.forEach((p, idx) => {
    if (!productOrder.has(p.id)) productOrder.set(p.id, idx)
  })

  const sorted = licenses
    .map((row) => {
      const prod = resolveProduct(
        row.product_identifier,
        row.tier_identifier,
        row.product_display_name,
        row.tier_display_name,
      )
      const idx =
        prod?.id && productOrder.has(prod.id)
          ? (productOrder.get(prod.id) as number)
          : Number.POSITIVE_INFINITY
      return { __idx: idx, row }
    })
    .sort((a, b) => {
      const byProductOrder = a.__idx - b.__idx
      if (byProductOrder !== 0) return byProductOrder
      const ak = a.row.license_key ?? ""
      const bk = b.row.license_key ?? ""
      return ak.localeCompare(bk)
    })
    .map((x) => x.row)

  return {
    entitlements: entitlements as any[],
    licenses: sorted,
    lmError: subscriptionState?.lmError ?? null,
  }
}

/* ---------------------------------------------
   Lightweight, in-memory rate limiter
   - reset: 1 request / 60s per user; 3 / 60s per IP
   - ticket: 2 requests / 60s per user; 6 / 60s per IP
----------------------------------------------*/
const _resetBuckets = new Map<string, number[]>()

function _isAllowed(key: string, limit: number, windowMs: number) {
  const now = Date.now()
  const pruned = (_resetBuckets.get(key) ?? []).filter(
    (ts) => now - ts < windowMs,
  )
  if (pruned.length >= limit) {
    _resetBuckets.set(key, pruned)
    return false
  }
  pruned.push(now)
  _resetBuckets.set(key, pruned)
  return true
}

// Small helpers
function _deriveClientIp(
  request: Request,
  locals: unknown,
  getClientAddress?: () => string,
) {
  const headerIp =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip")?.trim() ||
    undefined

  return (
    (locals as any).clientIp ??
    (typeof getClientAddress === "function" ? getClientAddress() : undefined) ??
    headerIp ??
    "0.0.0.0"
  )
}

// --- Named helpers -----------------------------------------------------------
type ActionEvent = Parameters<Actions["reset"]>[0]

async function doReset({ request, locals, getClientAddress }: ActionEvent) {
  const user = (locals as any).user
  if (!user)
    return fail(401, { error: "Authentication required. Please log in." })

  const formData = await request.formData()
  const rawLicense = formData.get("licenseKey")
  const licenseKey = typeof rawLicense === "string" ? rawLicense.trim() : ""
  if (!licenseKey) return fail(400, { error: "License Key is required." })

  const email: string = user.email ?? ""
  if (!email || email !== locals.verifiedClaimEmail) {
    return fail(403, {
      error: "Please verify your account email before resetting your license.",
      licenseKey,
    })
  }

  // reset limiter: 1/min per user, 3/min per IP
  const ip = _deriveClientIp(request, locals, getClientAddress)
  if (
    !_isAllowed(`reset:user:${user.id}`, 1, 60_000) ||
    !_isAllowed(`reset:ip:${ip}`, 3, 60_000)
  ) {
    return fail(429, {
      error: "Too many reset attempts. Please wait a minute and try again.",
      licenseKey,
    })
  }

  const baseUrl = env.PRIVATE_LICENSE_MANAGER_URL
  const apiKey =
    env.PRIVATE_LM_INTERNAL_API_KEY || env.PRIVATE_LICENSE_MANAGER_API_KEY
  if (!baseUrl || !apiKey) {
    console.error(
      "[reset-machine-id] CRITICAL: Missing PRIVATE_LICENSE_MANAGER_URL or API key",
    )
    return fail(500, {
      error:
        "The self-service portal is temporarily unavailable. Please contact support.",
      licenseKey,
    })
  }

  const endpoint = `${baseUrl.replace(/\/+$/, "")}/api/v1/internal/users/public/reset-activations`

  try {
    const resetHeaders: Record<string, string> = {
      Accept: "application/json",
      "Content-Type": "application/json",
      "X-Internal-API-Key": String(apiKey),
      "X-Forwarded-For": ip,
      "X-Request-ID": (locals as any).requestId ?? "",
      "ngrok-skip-browser-warning": "true",
    }
    appendCfAccessHeaders(resetHeaders)

    const res = await lmFetch(endpoint, {
      method: "POST",
      headers: resetHeaders,
      body: JSON.stringify({ license_key: licenseKey, email }),
      retryMode: "no-replay",
      firstTimeoutMs: 2000,
      retryTimeoutMs: 3000,
    })

    let raw = ""
    try {
      raw = await res.text()
    } catch {
      raw = ""
    }

    let body: any = null
    try {
      body = raw ? JSON.parse(raw) : null
    } catch {
      body = null
    }

    const nextAllowedAt = nextResetFromResponse(body)

    if (!res.ok || !body) {
      const detail =
        body?.detail ||
        body?.message ||
        raw ||
        `License server error (HTTP ${res.status}).`
      return fail(res.ok ? 502 : res.status, {
        error: detail,
        licenseKey,
        nextAllowedAt,
      })
    }

    if (body?.status === "success") {
      return {
        success: true,
        message: body?.message,
        licenseKey,
        nextAllowedAt,
      }
    }

    return fail(400, { error: body?.message, licenseKey, nextAllowedAt })
  } catch (error) {
    console.error("Machine ID Reset Server Error:", error)
    return fail(500, {
      error: "Could not connect to the license server. Please try again later.",
      licenseKey,
    })
  }
}

async function doTicket({ request, locals, getClientAddress }: ActionEvent) {
  const user = (locals as any).user
  if (!user)
    return fail(401, { error: "Authentication required. Please log in." })

  const formData = await request.formData()
  const licenseKey = (formData.get("licenseKey") as string)?.trim()
  if (!licenseKey) return fail(400, { error: "License Key is required." })

  const ip = _deriveClientIp(request, locals, getClientAddress)

  // ticket limiter: 2/min per user, 6/min per IP
  if (
    !_isAllowed(`ticket:user:${user.id}`, 2, 60_000) ||
    !_isAllowed(`ticket:ip:${ip}`, 6, 60_000)
  ) {
    return fail(429, {
      error: "Too many ticket requests. Please try again in a minute.",
      licenseKey,
    })
  }

  const to = env.PRIVATE_MACHINE_RESET_EMAIL || env.PRIVATE_ADMIN_EMAIL
  try {
    if (!to) {
      console.warn(
        "[reset-machine-id] No admin email configured; logging ticket instead.",
      )
    } else {
      await sendAdminEmail({
        toEmail: to,
        subject: `Manual Machine Reset Request • ${user.email}`,
        body:
          `User: ${user.id} (${user.email})\n` +
          `License: ${licenseKey}\n` +
          `Reason: User requested early reset within cooldown window.\n` +
          `Route-To: ${to}\n` +
          `Request-Id: ${(locals as any).requestId ?? "n/a"}`,
      })
    }
    return { ticket: true, licenseKey }
  } catch (err) {
    console.error("[reset-machine-id] sendAdminEmail failed:", err)
    return {
      ticket: true,
      licenseKey,
      message:
        "We logged your request. If you don’t see an email, please contact support.",
    }
  }
}

export const actions: Actions = {
  // NEW: let this page trigger a claim-by-email like the Downloads page
  refresh: async ({ cookies, locals, url }) => {
    if (!locals.user)
      throw redirect(303, "/login?next=/account/reset-machine-id")
    const result = await syncCustomerClaim(locals, cookies, url, true)
    const status = result === "ok" ? "refreshed=true" : "claim_failed=" + result
    throw redirect(303, `/account/reset-machine-id?${status}`)
  },

  reset: doReset,
  requestManual: doTicket,
}
