/** Shared policy for actual downloads and the beta catalogue; no LM protocol changes. */
const production = new Map([
  ["hoverboard", "hoverboard"],
  ["timeline_c", "timeline_c"],
])
const licensedBeta = new Map([
  ["Hoverboard_Beta", "hoverboard"],
  ["TimelineC_Beta", "timeline_c"],
])

// The sample Society subscription includes the Hoverboard download.
export function hasDownloadEntitlement(
  productId: string,
  owned: readonly string[] = [],
): boolean {
  return (
    owned.includes(productId) ||
    (productId === "hoverboard" && owned.includes("antigrav"))
  )
}

export type DownloadPolicy =
  | { kind: "production"; productId: string }
  | { kind: "beta"; betaId: string; productId?: string }

export function betaPolicy(id: string): DownloadPolicy | undefined {
  const productId = licensedBeta.get(id)
  return productId ? { kind: "beta", betaId: id, productId } : undefined
}

export function downloadPolicy(key: string): DownloadPolicy | undefined {
  const parts = key.split("/")
  if (
    parts.some(
      (p) => !p || p === "." || p === ".." || /[\\\x00-\x1f\x7f]/.test(p),
    )
  )
    return
  if (parts[0] === "beta" && parts[1] === "downloads" && parts.length >= 4) {
    return betaPolicy(parts[2])
  }
  const productId = production.get(parts[0])
  if (parts.length >= 2 && productId) return { kind: "production", productId }
}

export function decideDownload(
  policy: DownloadPolicy,
  input: {
    betaTester?: boolean
    ownedProductIds?: readonly string[]
    lmError?: string | null
    betaUnlocked?: boolean
  },
): 200 | 403 | 503 {
  if (policy.kind === "beta" && input.betaTester !== true) return 403
  if (!policy.productId) return 403
  if (input.lmError) return 503
  if (!hasDownloadEntitlement(policy.productId, input.ownedProductIds))
    return 403
  if (policy.kind === "beta" && !input.betaUnlocked) return 403
  return 200
}

export function attachmentDisposition(key: string): string {
  const name = key.split("/").pop() || "download"
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  )
  return `attachment; filename*=UTF-8''${encoded}`
}
