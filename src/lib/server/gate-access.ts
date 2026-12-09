import * as env from "$app/env/private"
import type { BetaProduct } from "#lib/data/beta_products.ts"
import {
  issueGrant,
  validGrant,
  type GrantScope,
} from "#lib/server/access-grants.ts"

export function siteScope(): GrantScope {
  return {
    kind: "site",
    name: "site_access_granted",
    passphrase: env.PRIVATE_SITE_ACCESS_PASSWORD,
  }
}

export function purchaseScope(userId?: string | null): GrantScope {
  return {
    kind: "purchase",
    name: "purchase_access_granted",
    passphrase: env.PRIVATE_BETA_PURCHASE_PASSWORD,
    userId,
  }
}

export function betaScope(
  product: BetaProduct,
  userId?: string | null,
): GrantScope {
  return {
    kind: "beta",
    name: product.cookieName,
    passphrase: env[product.envVariable as keyof typeof env],
    userId,
  }
}

export function mintAccess(scope: GrantScope) {
  return issueGrant(env.PRIVATE_ACCESS_GRANT_KEY, scope)
}

export function hasAccess(token: string | undefined, scope: GrantScope) {
  return validGrant(token, env.PRIVATE_ACCESS_GRANT_KEY, scope)
}
