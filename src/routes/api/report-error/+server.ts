import { json } from "@sveltejs/kit"
import { reportWebsiteError } from "#lib/server/errorApi.ts"
import { readBrowserDiagnostic } from "#lib/server/website-diagnostics.ts"
import type { RequestHandler } from "./$types"

// Anonymous diagnostics remain supported; only trusted locals identify a user.
export const POST: RequestHandler = async ({ request, locals, url }) => {
  const result = await readBrowserDiagnostic(request, url.origin)
  const headers = { "Cache-Control": "private, no-store" }
  if (result.status !== "valid") {
    const status =
      result.status === "too-large"
        ? 413
        : result.status === "unsupported"
          ? 415
          : result.status === "cross-origin"
            ? 403
            : 400
    return json({ success: false }, { status, headers })
  }
  const outcome = await reportWebsiteError(result.diagnostic, locals.user)
  if (outcome === "unavailable") {
    return json({ success: false }, { status: 503, headers })
  }
  return json(
    { success: true, ignored: outcome === "ignored" },
    { status: outcome === "ignored" ? 200 : 202, headers },
  )
}
