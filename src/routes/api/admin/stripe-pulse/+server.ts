// src/routes/api/admin/stripe-pulse/+server.ts
import { json, error } from "@sveltejs/kit"
import type { RequestHandler } from "./$types"
import { getStripePulseSummaryCached } from "#lib/server/admin/stripe_pulse.ts"

export const GET: RequestHandler = async ({ locals }) => {
  if (!locals.adminActor) throw error(403, "Forbidden")

  const data = await getStripePulseSummaryCached(60)
  return json(data, {
    headers: {
      "Cache-Control": "no-store, private",
    },
  })
}
