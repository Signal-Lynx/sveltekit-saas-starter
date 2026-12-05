/** Shared classification and authorization for the whole administrative surface. */
export type AdminSurface = "ui" | "api" | null
export type AdminActor = { id: string; email: string }
export type AdminDecision =
  | { status: "allowed"; actor: AdminActor }
  | { status: "unauthenticated" | "forbidden" | "unavailable" }

type ProfileResult = {
  data: { id?: unknown; is_admin?: unknown } | null
  error: unknown
}

function within(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}/`)
}

export function adminSurface(
  pathname: string,
  routeId: string | null = null,
): AdminSurface {
  // Route IDs also protect framework data requests and encoded paths.
  if (within(pathname, "/api/admin") || within(routeId ?? "", "/api/admin")) {
    return "api"
  }
  if (
    within(pathname, "/admin") ||
    within(routeId ?? "", "/(internal)/admin")
  ) {
    return "ui"
  }
  return null
}

export function isReadMethod(method: string): boolean {
  return method === "GET" || method === "HEAD" || method === "OPTIONS"
}

export function hasAdminOrigin(
  method: string,
  origin: string | null,
  expectedOrigin: string,
): boolean {
  return isReadMethod(method) || origin === expectedOrigin
}

export async function authorizeAdmin(
  user: { id: string; email?: string } | null,
  lookup: (id: string) => PromiseLike<ProfileResult>,
): Promise<AdminDecision> {
  if (!user?.id || !user.email) return { status: "unauthenticated" }
  try {
    const result = await lookup(user.id)
    if (result.error) return { status: "unavailable" }
    if (result.data?.id !== user.id || result.data.is_admin !== true) {
      return { status: "forbidden" }
    }
    return { status: "allowed", actor: { id: user.id, email: user.email } }
  } catch {
    return { status: "unavailable" }
  }
}
