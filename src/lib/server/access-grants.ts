import { createHmac, createHash, timingSafeEqual } from "node:crypto"

// Dedicated random 256-bit key. Passphrases alone must never be signing keys.
export const grantLifetime = { site: 604800, purchase: 1800, beta: 2592000 }
type GrantKind = keyof typeof grantLifetime
export type GrantScope = {
  kind: GrantKind
  name: string
  passphrase: string | undefined
  userId?: string | null
}

function signingKey(key: string | undefined, scope: GrantScope) {
  if (!key || !/^[a-f0-9]{64}$/i.test(key) || !scope.passphrase) return null
  if (scope.kind !== "site" && !scope.userId) return null
  return createHmac("sha256", Buffer.from(key, "hex"))
    .update(
      JSON.stringify([
        "sl-access-v1",
        scope.kind,
        scope.name,
        scope.userId ?? "",
        scope.passphrase,
      ]),
    )
    .digest()
}

export function passphraseMatches(value: string, expected: string | undefined) {
  if (!value || !expected) return false
  return timingSafeEqual(
    createHash("sha256").update(value).digest(),
    createHash("sha256").update(expected).digest(),
  )
}

export function issueGrant(
  key: string | undefined,
  scope: GrantScope,
  now = Date.now(),
): string | null {
  const secret = signingKey(key, scope)
  if (!secret) return null
  const expiry = Math.floor(now / 1000) + grantLifetime[scope.kind]
  const payload = `v1.${expiry}`
  return `${payload}.${createHmac("sha256", secret).update(payload).digest("hex")}`
}

export function validGrant(
  token: string | undefined,
  key: string | undefined,
  scope: GrantScope,
  now = Date.now(),
): boolean {
  if (!token || !/^v1\.\d{1,12}\.[a-f0-9]{64}$/.test(token)) return false
  const secret = signingKey(key, scope)
  if (!secret) return false
  const [, expiry, signature] = token.split(".")
  const current = Math.floor(now / 1000)
  const exp = Number(expiry)
  if (exp <= current || exp > current + grantLifetime[scope.kind]) return false
  const expected = createHmac("sha256", secret).update(`v1.${expiry}`).digest()
  return timingSafeEqual(expected, Buffer.from(signature, "hex"))
}
