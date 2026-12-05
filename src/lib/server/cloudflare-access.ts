// Cloudflare Access origin verification. Independent of outgoing LM service tokens.
// No network activity outside protected admin requests; keys only from configured issuer.
type Claims = Record<string, unknown>
type AccessResult =
  | { status: "valid"; email: string | null }
  | { status: "invalid" | "unavailable" }

type KeySet = { keys: Map<string, CryptoKey>; expires: number }

function record(value: unknown): Claims {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("invalid object")
  return value as Claims
}

function bytes(segment: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) throw new Error("invalid encoding")
  const decoded = atob(segment.replace(/-/g, "+").replace(/_/g, "/"))
  return Uint8Array.from(decoded, (c) => c.charCodeAt(0))
}

function parse(segment: string): Claims {
  return record(
    JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes(segment)),
    ),
  )
}

export function accessConfig(
  team: string | undefined,
  audience: string | undefined,
) {
  const domain = team?.trim().replace(/\/$/, "") ?? ""
  const aud = audience?.trim() ?? ""
  // Require the canonical Cloudflare team domain, not a token-supplied URL.
  if (
    !/^https:\/\/[a-z0-9][a-z0-9-]*\.cloudflareaccess\.com$/.test(domain) ||
    !aud
  )
    return null
  return { issuer: domain, audience: aud }
}

export function createAccessVerifier(
  config: { issuer: string; audience: string },
  fetcher: typeof fetch = fetch,
  now: () => number = Date.now,
) {
  let cache: KeySet | undefined
  let pending: Promise<KeySet> | undefined
  let nextRefresh = 0
  const ttl = 5 * 60_000
  const cooldown = 5_000

  async function refresh(): Promise<KeySet> {
    if (pending) return pending
    if (now() < nextRefresh) throw new Error("refresh cooling down")
    nextRefresh = now() + cooldown
    pending = (async () => {
      const response = await fetcher(`${config.issuer}/cdn-cgi/access/certs`, {
        redirect: "error",
        signal: AbortSignal.timeout(5000),
        headers: { accept: "application/json" },
      })
      if (!response.ok) throw new Error("key service unavailable")
      const body = record(await response.json())
      if (!Array.isArray(body.keys) || body.keys.length > 32)
        throw new Error("invalid key set")
      const keys = new Map<string, CryptoKey>()
      for (const value of body.keys) {
        const jwk = record(value)
        if (
          jwk.kty !== "RSA" ||
          jwk.alg !== "RS256" ||
          (jwk.use !== undefined && jwk.use !== "sig") ||
          typeof jwk.kid !== "string" ||
          !jwk.kid
        )
          continue
        if (keys.has(jwk.kid)) throw new Error("duplicate key id")
        const key = await crypto.subtle.importKey(
          "jwk",
          jwk as JsonWebKey,
          { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
          false,
          ["verify"],
        )
        keys.set(jwk.kid, key)
      }
      if (!keys.size) throw new Error("no signing keys")
      cache = { keys, expires: now() + ttl }
      return cache
    })()
    try {
      return await pending
    } finally {
      pending = undefined
    }
  }

  return async (token: string | null): Promise<AccessResult> => {
    if (!token || token.length > 32768) return { status: "invalid" }
    let header: Claims,
      claims: Claims,
      signature: Uint8Array<ArrayBuffer>,
      input: Uint8Array<ArrayBuffer>
    try {
      const parts = token.split(".")
      if (parts.length !== 3) return { status: "invalid" }
      header = parse(parts[0])
      claims = parse(parts[1])
      signature = bytes(parts[2])
      input = new TextEncoder().encode(`${parts[0]}.${parts[1]}`)
    } catch {
      return { status: "invalid" }
    }
    const seconds = Math.floor(now() / 1000)
    if (
      header.alg !== "RS256" ||
      typeof header.kid !== "string" ||
      !header.kid ||
      header.crit !== undefined ||
      header.b64 !== undefined ||
      claims.iss !== config.issuer ||
      !(
        claims.aud === config.audience ||
        (Array.isArray(claims.aud) && claims.aud.includes(config.audience))
      ) ||
      typeof claims.exp !== "number" ||
      !Number.isFinite(claims.exp) ||
      claims.exp <= seconds ||
      (claims.nbf !== undefined &&
        (typeof claims.nbf !== "number" ||
          !Number.isFinite(claims.nbf) ||
          claims.nbf > seconds)) ||
      (claims.iat !== undefined &&
        (typeof claims.iat !== "number" ||
          !Number.isFinite(claims.iat) ||
          claims.iat > seconds + 30))
    )
      return { status: "invalid" }
    let key: CryptoKey | undefined
    try {
      if (!cache || cache.expires <= now()) await refresh()
      key = cache?.keys.get(header.kid)
      // Rotation: refresh on unknown kid, coalesced and bounded against abusive requests.
      if (!key && (pending || now() >= nextRefresh))
        key = (await refresh()).keys.get(header.kid)
      if (!key) return { status: "invalid" }
    } catch {
      return { status: "unavailable" }
    }
    try {
      if (
        !(await crypto.subtle.verify(
          "RSASSA-PKCS1-v1_5",
          key,
          signature,
          input,
        ))
      )
        return { status: "invalid" }
      if (claims.exp <= Math.floor(now() / 1000)) return { status: "invalid" }
      return {
        status: "valid",
        email: typeof claims.email === "string" ? claims.email : null,
      }
    } catch {
      return { status: "invalid" }
    }
  }
}
