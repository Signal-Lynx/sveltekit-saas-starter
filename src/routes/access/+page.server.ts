import {
  mintAccess,
  siteScope,
  purchaseScope,
} from "#lib/server/gate-access.ts"
import { passphraseMatches, grantLifetime } from "#lib/server/access-grants.ts"
import { safeNext } from "#lib/server/safe-redirect.ts"
// src/routes/(marketing)/access/+page.server.ts
import { fail, redirect, type Actions } from "@sveltejs/kit"
import * as env from "$app/env/private"
type GateType = "site" | "purchase"

const COOKIE = {
  site: "site_access_granted",
  purchase: "purchase_access_granted",
} as const

/** Shared cookie options with secure set based on protocol. */
function cookieBase(url: URL) {
  const isHttps = url.protocol === "https:"
  return {
    path: "/",
    httpOnly: true,
    secure: isHttps,
    sameSite: "lax" as const,
  }
}

export const actions: Actions = {
  default: async ({ request, cookies, url, locals }) => {
    // --- Cookie hygiene: clear known legacy/path-scoped variants (no-ops if absent) ---
    cookies.delete(COOKIE.site, { path: "/access" })
    cookies.delete(COOKIE.site, { path: "/account" })
    cookies.delete(COOKIE.purchase, { path: "/access" })
    cookies.delete(COOKIE.purchase, { path: "/account" })

    const formData = await request.formData()

    // Normalize inputs
    const password = (formData.get("password")?.toString() ?? "").trim()
    const rawGate = (formData.get("gateType")?.toString() ?? "").trim()
    const gateType: GateType = rawGate === "purchase" ? "purchase" : "site"

    const next = safeNext(url.searchParams.get("next"), "/")
    const baseCookie = cookieBase(url)

    // --- SITE GATE ---
    if (gateType === "site") {
      const configured = env.PRIVATE_SITE_ACCESS_PASSWORD ?? ""
      if (password && configured && passphraseMatches(password, configured)) {
        const grant = mintAccess(siteScope())
        if (!grant)
          return fail(503, { error: "Access temporarily unavailable." })
        cookies.set(COOKIE.site, grant, {
          ...baseCookie,
          maxAge: grantLifetime.site, // 7 days
        })
        if (process.env.NODE_ENV !== "production") {
          console.info("[access action] site gate PASSED; redirecting to", next)
        }
        throw redirect(303, next)
      }
      return fail(401, { error: "Access Denied. Invalid passphrase." })
    }

    // --- PURCHASE GATE ---
    if (gateType === "purchase") {
      const configured = env.PRIVATE_BETA_PURCHASE_PASSWORD ?? ""
      if (!configured) {
        return fail(403, { error: "Purchase gate is disabled." })
      }
      if (password && passphraseMatches(password, configured)) {
        if (!locals.user)
          return fail(401, {
            error: "Sign in before requesting purchase access.",
          })
        const grant = mintAccess(purchaseScope(locals.user.id))
        if (!grant)
          return fail(503, {
            error: "Purchase access temporarily unavailable.",
          })
        cookies.set(COOKIE.purchase, grant, {
          ...baseCookie,
          maxAge: grantLifetime.purchase, // 30 minutes to complete purchase
        })
        if (process.env.NODE_ENV !== "production") {
          console.info(
            "[access action] purchase gate PASSED; redirecting to",
            next,
          )
        }
        throw redirect(303, next)
      }
      return fail(401, { error: "Access Denied. Invalid passphrase." })
    }

    // Fallback (shouldn't be hit due to defaulting to 'site')
    return fail(400, { error: "Unsupported gate." })
  },
}
