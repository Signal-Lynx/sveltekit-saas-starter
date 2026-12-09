// Exchange the provider code before following a validated local redirect.
// Never log the code, callback query, provider descriptions or session data.
// @ts-check
import { redirect } from "@sveltejs/kit"
import { safeNext } from "#lib/server/safe-redirect.ts"

/** @type {import("./$types").RequestHandler} */
export const GET = async ({
  url,
  locals: { supabase, startWebsiteSession, endWebsiteSession },
}) => {
  const code = url.searchParams.get("code")
  const next = safeNext(url.searchParams.get("next"))
  let failed = !!url.searchParams.get("error")
  if (code && !failed) {
    try {
      const { data, error } = await supabase.auth.exchangeCodeForSession(code)
      failed = !!error || !data?.session
      if (!failed && data.session && !startWebsiteSession(data.session)) {
        await endWebsiteSession()
        failed = true
      }
    } catch {
      failed = true
    }
  }
  if (failed) {
    console.warn("[auth/callback] authentication exchange failed")
    throw redirect(303, "/login/sign_in?auth_error=1")
  }
  throw redirect(303, next)
}
