import { createHmac, timingSafeEqual } from "node:crypto"

// Website-only sliding inactivity policy. This is not a provider-wide token
// revocation mechanism. The Supabase token is still verified independently.
export const inactivitySeconds = { customer: 6 * 3600, admin: 4 * 3600 }
export type WebsiteIdentity = { userId: string; sessionId: string }

export function websiteIdentity(
  accessToken: string,
  verifiedUserId: string,
): WebsiteIdentity | null {
  // Use the JWT only to bind the activity receipt to a particular session.
  // Never use these unverified claims as authentication/authorization.
  try {
    const parts = accessToken.split(".")
    if (parts.length !== 3 || parts[1].length > 16384) return null
    const claims = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8"),
    )
    if (
      claims.sub !== verifiedUserId ||
      typeof claims.session_id !== "string" ||
      !/^[a-f0-9-]{36}$/i.test(claims.session_id)
    )
      return null
    return { userId: verifiedUserId, sessionId: claims.session_id }
  } catch {
    return null
  }
}

function receiptSignature(
  key: string | undefined,
  identity: WebsiteIdentity,
  host: string,
  timestamp: number,
): Buffer | null {
  if (!key || !/^[a-f0-9]{64}$/i.test(key)) return null
  return createHmac("sha256", Buffer.from(key, "hex"))
    .update(
      JSON.stringify([
        "sl-website-inactivity-v1",
        host,
        identity.userId,
        identity.sessionId,
        timestamp,
      ]),
    )
    .digest()
}

export function issueActivity(
  key: string | undefined,
  identity: WebsiteIdentity,
  host: string,
  now = Date.now(),
): string | null {
  const timestamp = Math.floor(now / 1000)
  if (!Number.isSafeInteger(timestamp) || timestamp < 0) return null
  const signature = receiptSignature(key, identity, host, timestamp)
  return signature ? `v1.${timestamp}.${signature.toString("hex")}` : null
}

export function activityValid(
  token: string | undefined,
  key: string | undefined,
  identity: WebsiteIdentity,
  host: string,
  admin: boolean,
  now = Date.now(),
): boolean {
  if (!token || !/^v1\.\d{1,12}\.[a-f0-9]{64}$/.test(token)) return false
  const [, rawTimestamp, signature] = token.split(".")
  const timestamp = Number(rawTimestamp)
  const elapsed = Math.floor(now / 1000) - timestamp
  // Permit minor cross-instance clock skew, but never a far-future receipt.
  if (
    !Number.isFinite(elapsed) ||
    elapsed < -30 ||
    elapsed >= inactivitySeconds[admin ? "admin" : "customer"]
  )
    return false
  const expected = receiptSignature(key, identity, host, timestamp)
  return !!expected && timingSafeEqual(expected, Buffer.from(signature, "hex"))
}

export function websiteCookieNames(secure: boolean) {
  const prefix = secure ? "__Host-" : ""
  return { auth: `${prefix}sl-v2-auth`, activity: `${prefix}sl-v2-activity` }
}

export function isAuthSessionCookie(name: string, storageName: string) {
  return (
    name === storageName ||
    (name.startsWith(`${storageName}.`) &&
      /^\d+$/.test(name.slice(storageName.length + 1)))
  )
}

export function countsAsActivity(
  path: string,
  routeId: string | null,
  method: string,
  prefetch: boolean,
) {
  if (!routeId || prefetch || method === "HEAD" || method === "OPTIONS")
    return false
  if (
    path === "/api/report-error" ||
    path === "/search/api.json" ||
    path.startsWith("/.well-known/") ||
    path.startsWith("/_app/")
  )
    return false
  return true
}
