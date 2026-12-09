import { getDomainConfig } from "#lib/server/domain-config.ts"
import { redirect, type RequestHandler } from "@sveltejs/kit"

// Website logout is local to this browser session, even if the provider is
// temporarily unavailable. Other customer devices are not signed out.
export const POST: RequestHandler = async ({ locals, url }) => {
  await locals.endWebsiteSession()
  throw redirect(
    303,
    url.hostname === getDomainConfig().ADMIN_HOST
      ? "/login/sign_in?next=/admin"
      : "/",
  )
}
