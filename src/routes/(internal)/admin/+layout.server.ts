// src/routes/(internal)/admin/+layout.server.ts
import type { LayoutServerLoad } from "./$types"
import { error } from "@sveltejs/kit"

/**
 * Narrow types for clarity and future extensibility without changing I/O.
 */
type AdminNavItem = Readonly<{ href: string; label: string }>
type AdminLayoutData = {
  admin: {
    actorId: string
    email: string
  }
  nav: readonly AdminNavItem[]
}

/**
 * Keep the nav model identical in content/shape, but make it immutable to prevent
 * accidental mutations downstream.
 */
const NAV: readonly AdminNavItem[] = [
  { href: "/admin", label: "Dashboard" },
  { href: "/admin/customers", label: "Customers" },
  { href: "/admin/logs", label: "Audit Log" },
] as const

/**
 * Server load for the admin layout. The request hook has already checked
 * authentication and the current server-side administrator role.
 */
export const load = (async ({ locals, depends }) => {
  depends?.("app:admin:profile")
  const actor = locals.adminActor
  if (!actor) throw error(403, "Forbidden")

  const data = {
    admin: { actorId: actor.id, email: actor.email },
    nav: NAV,
  } satisfies AdminLayoutData

  return data
}) satisfies LayoutServerLoad
