import { allProducts } from "#lib/data/products.ts"
import { createProductResolver } from "#lib/server/entitlement-policy.ts"

// One resolver for billing, downloads and machine-reset presentation.
export const mapIdentifierToProduct = createProductResolver(allProducts)
