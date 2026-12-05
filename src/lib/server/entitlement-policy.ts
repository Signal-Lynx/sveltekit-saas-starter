/** Shared exact catalog identifier resolution. */
export type CatalogProduct = {
  id: string
  stripe_product_id?: string | null
  stripe_price_id?: string | null
}

const normalize = (value: unknown) =>
  typeof value === "string" ? value.trim().toLowerCase() : ""

export function createProductResolver<T extends CatalogProduct>(
  products: readonly T[],
) {
  const byProduct = new Map<string, T>()
  const byPrice = new Map<string, T>()
  const byId = new Map<string, T>()
  const add = (map: Map<string, T>, key: unknown, product: T) => {
    const normalized = normalize(key)
    if (normalized && !map.has(normalized)) map.set(normalized, product)
  }
  for (const product of products) {
    add(byProduct, product.stripe_product_id, product)
    add(byPrice, product.stripe_price_id, product)
    add(byId, product.id, product)
  }
  const resolve = (identifier: unknown): T | undefined => {
    const key = normalize(identifier)
    return byProduct.get(key) ?? byPrice.get(key) ?? byId.get(key)
  }
  // Exact sample product names only; customize alongside products.ts.
  const legacyAliases = new Map<string, string>([
    ["hoverboard", "hoverboard"],
    ["hover conversion schematics", "hoverboard"],
    ["the anti-gravity society", "antigrav"],
    ["anti-gravity society", "antigrav"],
    ["timeline c", "timeline_c"],
    ["timeline c access pass", "timeline_c"],
  ])
  const legacy = (name: unknown) => legacyAliases.get(normalize(name))
  return (
    productIdentifier: unknown,
    tierIdentifier?: unknown,
    productDisplayName?: unknown,
    tierDisplayName?: unknown,
  ) => {
    const exact = resolve(productIdentifier) ?? resolve(tierIdentifier)
    if (exact) return exact
    const product = legacy(productDisplayName)
    const tier = legacy(tierDisplayName)
    if (product && tier && product !== tier) return undefined
    // Only authenticated LM entitlement display aliases, never arbitrary input or a broad substring.
    // A named but unrecognized product must not become Relay because of a tier label.
    if (
      !product &&
      normalize(productDisplayName) &&
      normalize(productDisplayName) !== normalize(productIdentifier)
    )
      return undefined
    const id = product ?? tier
    return id ? byId.get(id) : undefined
  }
}

/** Validate only fields needed for the existing LM107 decisions; tolerate additive fields. */
export function parseEntitlementArray(body: string): unknown[] {
  const value: unknown = JSON.parse(body)
  if (!Array.isArray(value)) throw new Error("Invalid LM entitlement response")
  const usable: unknown[] = []
  for (const row of value) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue
    const record = row as Record<string, unknown>
    if (
      typeof record.status !== "string" ||
      !record.status.trim() ||
      typeof record.license_key !== "string" ||
      !record.license_key.trim()
    )
      continue
    // Never infer ownership from a malformed product or tier identifier.
    if (
      ["product_identifier", "tier_identifier"].some(
        (field) => record[field] != null && typeof record[field] !== "string",
      )
    )
      continue
    // Optional presentation fields cannot invalidate an otherwise valid grant.
    for (const field of [
      "product_display_name",
      "tier_display_name",
      "renews_at",
      "trial_ends_at",
    ]) {
      if (record[field] != null && typeof record[field] !== "string")
        record[field] = null
    }
    // Category cannot elevate blocked, inactive or unknown authority.
    if (
      record.status === "developer" &&
      record.license_category === "promotional"
    ) {
      record.status = "promotional"
    }
    usable.push(record)
  }
  // Distinguish an entirely malformed response from a confirmed empty account.
  if (value.length && !usable.length)
    throw new Error("Invalid LM entitlement response")
  if (usable.length !== value.length)
    console.warn("[subscription] Unusable entitlement rows omitted", {
      omitted: value.length - usable.length,
    })
  return usable
}
