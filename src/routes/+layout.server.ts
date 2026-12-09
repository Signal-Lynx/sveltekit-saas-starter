import { hasAccess, siteScope } from "#lib/server/gate-access.ts"
// src/routes/+layout.server.ts
import * as env from "$app/env/private"
import type { LayoutServerLoad } from "./$types"

// Ensure no pages are prerendered; hooks always run.
export const prerender = false
// Be explicit that this layout is server-rendered.
export const ssr = true

type AuthData =
  { signedIn: false } | { signedIn: true; userId: string; email: string | null }

function isNonEmptyEnv(value: string | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0
}

export const load: LayoutServerLoad = async ({ cookies, locals, depends }) => {
  // Invalidate when gate-related state changes
  depends("app:gate")

  const siteGateActive = isNonEmptyEnv(env.PRIVATE_SITE_ACCESS_PASSWORD)
  const siteAccessGranted = hasAccess(
    cookies.get("site_access_granted"),
    siteScope(),
  )

  const user = locals.user ?? null

  const auth: AuthData = user
    ? { signedIn: true, userId: user.id, email: user.email ?? null }
    : { signedIn: false }

  return {
    siteGateActive,
    siteAccessGranted,
    auth,
    session: locals.session ?? null,
  } satisfies {
    siteGateActive: boolean
    siteAccessGranted: boolean
    auth: AuthData
    // session is intentionally opaque; keep passthrough shape
    session: unknown
  }
}
