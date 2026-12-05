import * as privateEnv from "$app/env/private"
import { env as validated } from "#lib/server/env.ts"
import { lmFetch } from "#lib/server/subscription.ts"
import { appendCfAccessHeaders } from "#lib/server/license-api.ts"
import {
  deliverDiagnostic,
  diagnosticIsNoise,
  normalizeDiagnostic,
  type DiagnosticDelivery,
} from "#lib/server/website-diagnostics.ts"

// Redact configured credential values, including template-specific keys.
// Do not log or serialize the environment object itself.
const secrets = Object.entries(privateEnv)
  .filter(
    ([name, value]) =>
      /KEY|SECRET|PASSWORD|PASSPHRASE|TOKEN|SERVICE_ROLE/i.test(name) &&
      typeof value === "string",
  )
  .map(([, value]) => value as string)

export function safeWebsiteDiagnostic(error: unknown) {
  try {
    return normalizeDiagnostic(error, secrets)
  } catch {
    return { message: "Unknown Error", stack: "No stack trace available." }
  }
}

export async function reportWebsiteError(
  error: unknown,
  user: { id: string; email?: string | null } | null,
): Promise<DiagnosticDelivery> {
  const diagnostic = safeWebsiteDiagnostic(error)
  if (diagnosticIsNoise(diagnostic)) return "ignored"

  const lmBase = (validated.PRIVATE_LICENSE_MANAGER_URL || "").replace(
    /\/+$/,
    "",
  )
  const lmKey =
    validated.PRIVATE_WEBSITE_ERROR_API_KEY ||
    validated.PRIVATE_LICENSE_MANAGER_API_KEY
  if (!lmBase || !lmKey) {
    console.error("[reportWebsiteError] Reporting configuration unavailable")
    return "unavailable"
  }

  const payload = {
    product_id: "Website",
    user_identifier: user
      ? `${user.id} (${user.email || "no-email"})`
      : "anonymous",
    error_summary: diagnostic.message,
    error_details: diagnostic.stack,
  }
  const reportHeaders: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Internal-API-Key": String(lmKey),
    "ngrok-skip-browser-warning": "true",
  }
  appendCfAccessHeaders(reportHeaders)
  const outcome = await deliverDiagnostic((legacy) =>
    lmFetch(
      `${lmBase}${legacy ? "/api/v1/internal/errors/report-website-error" : "/api/v1/report-website-error"}`,
      {
        method: "POST",
        headers: reportHeaders,
        body: JSON.stringify(payload),
        firstTimeoutMs: 2000,
        retryTimeoutMs: 3000,
      },
    ),
  )
  // Never echo upstream bodies or raw exception objects into logs.
  if (outcome === "unavailable")
    console.warn("[reportWebsiteError] Delivery unavailable")
  return outcome
}
