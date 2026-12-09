import { dev } from "$app/env"
import * as env from "$app/env/private"
import { verifyChallenge } from "#lib/server/turnstile-policy.ts"

export function verifyTurnstile(
  request: Request,
  action: "signup" | "contact",
) {
  return verifyChallenge(request, {
    secret: env.PRIVATE_TURNSTILE_SECRET_KEY,
    development: dev,
    action,
  })
}
