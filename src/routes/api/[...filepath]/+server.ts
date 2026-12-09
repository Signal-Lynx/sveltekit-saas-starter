import { hasAccess, betaScope } from "#lib/server/gate-access.ts"
// src/routes/api/[...filepath]/+server.ts (Updated for dynamic file handling)

import { redirect } from "@sveltejs/kit"
import type { RequestHandler } from "./$types"
import { getSignedUrl } from "@aws-sdk/s3-request-presigner"
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3"
import * as env from "$app/env/private"
import { getUserSubscriptionState } from "#lib/server/subscription.ts"
import { supabaseAdmin } from "#lib/server/supabaseAdmin.ts"
import { getBetaProductById } from "#lib/data/beta_products.ts"
import {
  downloadPolicy,
  decideDownload,
  attachmentDisposition,
} from "#lib/server/customer-access.ts"

const s3 = new S3Client({
  region: env.PRIVATE_R2_REGION!,
  endpoint: env.PRIVATE_R2_ENDPOINT!,
  credentials: {
    accessKeyId: env.PRIVATE_R2_ACCESS_KEY_ID!,
    secretAccessKey: env.PRIVATE_R2_SECRET_ACCESS_KEY!,
  },
})

function reply(status: number, body: string) {
  return new Response(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  })
}

export const GET: RequestHandler = async (event) => {
  const { params, locals } = event

  if (!locals.user) {
    throw redirect(303, "/login")
  }

  // The 'key' represents the full path to the object in the R2 bucket.
  const key = params.filepath.startsWith("download/")
    ? params.filepath.substring("download/".length)
    : params.filepath

  const policy = downloadPolicy(key)
  if (!policy) return reply(404, "File not found.")

  try {
    let betaTester = false
    let betaUnlocked = false
    if (policy.kind === "beta") {
      const product = getBetaProductById(policy.betaId)
      if (!product) return reply(404, "File not found.")
      const { data, error } = await supabaseAdmin
        .from("profiles")
        .select("is_beta_tester")
        .eq("id", locals.user.id)
        .maybeSingle()
      if (error)
        return reply(503, "Beta access temporarily unavailable. Please retry.")
      betaTester = data?.is_beta_tester === true
      if (!betaTester) return reply(403, "Beta access denied.")
      betaUnlocked =
        hasAccess(
          event.cookies.get(product.cookieName),
          betaScope(product, locals.user.id),
        )
    }
    const state = policy.productId
      ? await getUserSubscriptionState(locals.user, {
          clientIp: locals.clientIp,
          requestId: locals.requestId,
        })
      : undefined
    const status = decideDownload(policy, {
      betaTester,
      betaUnlocked,
      ownedProductIds: state?.ownedProductIds,
      lmError: state?.lmError,
    })
    if (status === 503)
      return reply(503, "License server temporarily unavailable. Please retry.")
    if (status !== 200) return reply(403, "Access denied for this product.")
    const command = new GetObjectCommand({
      Bucket: env.PRIVATE_R2_BUCKET_NAME!,
      Key: key,
      ResponseContentDisposition: attachmentDisposition(key),
    })
    const signedUrl = await getSignedUrl(s3, command, { expiresIn: 300 })
    return new Response(null, {
      status: 303,
      headers: {
        Location: signedUrl,
        "Cache-Control": "private, no-store",
        "Referrer-Policy": "no-referrer",
      },
    })
  } catch {
    locals.log.warn("download.temporarily_unavailable", {})
    return reply(503, "Download temporarily unavailable. Please retry.")
  }
}
