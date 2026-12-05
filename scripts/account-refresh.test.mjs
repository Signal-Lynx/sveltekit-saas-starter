import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createProductResolver } from "../src/lib/server/entitlement-policy.ts"
import {
  checkoutAvailable,
  claimWithNetworkFallback,
  createReadCoalescer,
  nativeLmRequest,
} from "../src/lib/server/lm-recovery.ts"
import { claimOutcome } from "../src/lib/server/claim-outcome.ts"
import { decideDownload } from "../src/lib/server/customer-access.ts"
const read = (path) =>
  readFileSync(new URL("../" + path, import.meta.url), "utf8")
const account = "src/routes/(admin)/account/"
const menu = account + "(menu)/"
test("account layout has no recurring polling, focus refresh or stale query bypass", () => {
  assert.doesNotMatch(
    read(menu + "+layout.svelte"),
    /setInterval|setTimeout|visibilitychange|forceClaim|lm:entitlements|searchParams\.set\("bust"/,
  )
})
test("fresh page loads retain the real entitlement dependency and force fresh read", () => {
  const s = read("src/lib/server/subscriptionLoader.ts")
  assert.match(s, /depends\("subscription:state"\)/)
  assert.match(s, /forceReload: true/)
})
test("verified session-start claim remains and failure can retry later", () => {
  const s = read(account + "+layout.server.ts")
  assert.match(s, /locals\.verifiedClaimEmail && !cookies\.get\(CLAIM_COOKIE\)/)
  assert.match(s, /await syncCustomerClaim\(locals, cookies, url\)/)
})
test("checkout return clears claim cookie and navigates with full refresh", () => {
  assert.match(
    read(account + "purchase-success/+page.server.ts"),
    /cookies\.delete\(CLAIM_COOKIE/,
  )
  assert.match(
    read(account + "purchase-success/+page.svelte"),
    /goto\(\s*"\/account",\s*\{\s*refreshAll:\s*true\s*\}\s*\)/,
  )
})
for (const path of ["", "downloads/", "reset-machine-id/"])
  test(`manual ${path || "dashboard"} refresh uses authenticated verified claim helper without LM108 calls`, () => {
    const s = read(menu + path + "+page.server.ts")
    assert.match(s, /refresh: async/)
    assert.match(s, /if\s*\(!locals\.user\)\s*throw redirect/)
    assert.match(
      s,
      /await\s+syncCustomerClaim\(\s*locals,\s*cookies,\s*url,\s*true\s*,?\s*\)/,
    )
    assert.match(s, /claim_failed=/)
    assert.doesNotMatch(s, /\/internal\/users\/reconcile/)
  })
for (const path of ["", "downloads/"])
  test(`${path || "dashboard"} exposes explicit POST recovery and qualified status`, () => {
    const s = read(menu + path + "+page.svelte")
    assert.match(s, /method="POST"\s+action="\?\/refresh"/)
    assert.match(s, /Refresh My Licenses/)
    assert.match(
      s,
      /Recent\s+purchases\s+may\s+still\s+be\s+processing\s+in\s+the\s+license\s+service/,
    )
  })
// Synthetic sample catalog, matching the public template only.
const hover = {
  id: "hoverboard",
  stripe_product_id: "prod_template_hover_A",
  stripe_price_id: "price_template_hover_A",
}
const society = {
  id: "antigrav",
  stripe_product_id: "prod_template_society_B",
  stripe_price_id: "price_template_society_B",
}
const timeline = {
  id: "timeline_c",
  stripe_product_id: "prod_template_timeline_C",
  stripe_price_id: "price_template_timeline_C",
}
const bundle = {
  id: "hoverboard",
  stripe_product_id: "prod_template_hover_bundle",
  stripe_price_id: "price_template_hover_free_bundle",
}
const resolve = createProductResolver([hover, society, timeline, bundle])
test("provider identifiers match sample catalog source", () => {
  const source = read("src/lib/data/products.ts")
  for (const product of [hover, society, timeline, bundle])
    for (const key of [product.stripe_product_id, product.stripe_price_id])
      assert.ok(source.includes(key), key)
})
test("explicit product identity takes precedence over a tier or price", () => {
  assert.equal(resolve(hover.stripe_product_id, society.stripe_price_id), hover)
  assert.equal(resolve(null, society.stripe_price_id), society)
  assert.equal(resolve(bundle.stripe_product_id), bundle)
})
test("beta-only names do not become paid entitlement aliases", () => {
  for (const name of [
    "Hoverboard Beta",
    "Timeline C Beta",
    "Hoverboard_Beta",
    "TimelineC_Beta",
  ])
    assert.equal(resolve(name), undefined)
  assert.equal(resolve(timeline.stripe_product_id), timeline)
})

test("checkout restores licensing readiness before any Stripe creation and preserves commercial gates", () => {
  const s = read(account + "subscribe/[slug]/+page.server.ts")
  assert.match(s, /lmFetch/)
  assert.match(s, /checkout_unavailable/)
  assert.match(s, /user-entitlements/)
  assert.match(s, /!lmBase\s*\|\|\s*!lmKey/)
  assert.ok(
    s.indexOf("await checkoutAvailable(") <
      s.indexOf("await getOrCreateCustomerId("),
  )
  assert.ok(
    s.indexOf("await checkoutAvailable(") <
      s.indexOf("await stripe.checkout.sessions.create("),
  )
  assert.match(s, /if \(!user\)/)
  assert.match(s, /PRIVATE_BETA_PURCHASE_PASSWORD/)
  assert.match(s, /allProducts\.find/)
  assert.match(s, /getOrCreateCustomerId/)
  assert.match(s, /stripe\.checkout\.sessions\.create/)
  assert.match(s, /supabase_user_id: user\.id/)
})
test("entitlement reads no longer share an API key quota", () => {
  const s = read("src/lib/server/subscription.ts")
  assert.doesNotMatch(s, /_lmKeyBucket|_isAllowed|License server is busy/)
  assert.match(s, /_getCachedEntitlements\(user\.id/)
  assert.match(s, /_setCachedEntitlements\(user\.id/)
})
test("billing pauses purchases but retains independent billing management", () => {
  const s = read(menu + "billing/+page.svelte")
  assert.match(s, /checkout_unavailable/)
  assert.match(s, /lmError \|\| checkoutError/)
  assert.match(s, /New purchases are temporarily paused/)
  assert.match(s, /You can still manage your existing billing/)
  assert.match(s, /\{#if !isActiveCustomer && !checkoutPaused\}/)
  assert.equal((s.match(/<PricingModule/g) ?? []).length, 1)
  assert.match(s, /href="\/account\/billing\/manage"/)
  assert.doesNotMatch(
    read(menu + "billing/manage/+page.server.ts"),
    /checkoutAvailable|user-entitlements|checkout_unavailable/,
  )
})

const lmResponse = (status, body = "[]") => ({
  ok: status >= 200 && status < 300,
  status,
  async text() {
    return body
  },
})
const unexpected = async () => {
  assert.fail("unnecessary fallback")
}
test("healthy LM107 new customer with no licenses may purchase", async () =>
  assert.equal(
    await checkoutAvailable(async () => lmResponse(200), unexpected),
    true,
  ))
test("healthy backend with malformed individual license rows does not block checkout", async () =>
  assert.equal(
    await checkoutAvailable(async () => lmResponse(200, "[null]"), unexpected),
    true,
  ))
for (const status of [408, 429, 500, 502, 503, 504])
  test(`transient LM ${status} can recover before checkout`, async () => {
    let tries = 0
    assert.equal(
      await checkoutAvailable(
        async () => lmResponse(status),
        async () => {
          tries++
          return lmResponse(200)
        },
      ),
      true,
    )
    assert.equal(tries, 1)
  })
for (const status of [401, 403, 404])
  test(`LM ${status} does not authorize checkout`, async () => {
    let tries = 0
    assert.equal(
      await checkoutAvailable(
        async () => lmResponse(status),
        async () => {
          tries++
          return lmResponse(200)
        },
      ),
      false,
    )
    assert.equal(tries, 0)
  })
test("LM transport failure followed by recovery allows checkout", async () =>
  assert.equal(
    await checkoutAvailable(
      async () => {
        throw Error("timeout")
      },
      async () => lmResponse(200),
    ),
    true,
  ))
test("persistent LM outage pauses checkout; later fresh request recovers", async () => {
  assert.equal(
    await checkoutAvailable(
      async () => lmResponse(503),
      async () => lmResponse(503),
    ),
    false,
  )
  assert.equal(
    await checkoutAvailable(async () => lmResponse(200), unexpected),
    true,
  )
})
test("a proxy HTML response cannot be mistaken for functioning licensing endpoint", async () =>
  assert.equal(
    await checkoutAvailable(
      async () => lmResponse(200, "<html>"),
      async () => lmResponse(200, "{}"),
    ),
    false,
  ))
test("manual verified claim retains network fallback and returns actual outcome", async () => {
  const user = { id: "u", email: "a@b" }
  let tries = 0
  const send = () =>
    claimWithNetworkFallback(
      async () => {
        throw Error("network")
      },
      async () => {
        tries++
        return lmResponse(200)
      },
      true,
    )
  assert.equal(await claimOutcome(user, user.email, send), "ok")
  assert.equal(await claimOutcome(user, undefined, send), "unverified")
  assert.equal(tries, 1)
})
test("manual claim does not retry a definitive denial", async () => {
  let tries = 0
  const result = await claimWithNetworkFallback(
    async () => lmResponse(403),
    async () => {
      tries++
      return lmResponse(200)
    },
    true,
  )
  assert.equal(result.status, 403)
  assert.equal(tries, 0)
})
test("automatic claim does not acquire extra fallback calls", async () => {
  let tries = 0
  await assert.rejects(
    claimWithNetworkFallback(
      async () => {
        throw Error("network")
      },
      async () => {
        tries++
        return lmResponse(200)
      },
      false,
    ),
  )
  assert.equal(tries, 0)
})
test("native LM fallback rejects redirects and bounds body read", async (t) => {
  let signal
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    assert.equal(init.redirect, "error")
    assert.equal(init.cache, "no-store")
    signal = init.signal
    return {
      ok: true,
      status: 200,
      text: () =>
        new Promise((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(Error("aborted")), {
            once: true,
          }),
        ),
    }
  })
  await assert.rejects(
    nativeLmRequest(
      "https://example.invalid",
      { method: "GET", headers: {} },
      10,
    ),
    /aborted/,
  )
  assert.ok(signal.aborted)
})
test("same-user overlapping reads coalesce, other users never share data or quota", async () => {
  const read = createReadCoalescer()
  let release
  let calls = 0
  const a = read("a", () => {
    calls++
    return new Promise((resolve) => {
      release = resolve
    })
  })
  const duplicate = read("a", () => {
    calls++
    return "wrong"
  })
  const b = read("b", async () => "b-only")
  assert.equal(await b, "b-only")
  release("a-only")
  assert.equal(await a, "a-only")
  assert.equal(await duplicate, "a-only")
  assert.equal(calls, 1)
  assert.equal(await read("a", async () => "fresh"), "fresh")
})
test("failed read releases coalescer immediately for legitimate retry", async () => {
  const read = createReadCoalescer()
  await assert.rejects(
    read("a", async () => {
      throw Error("down")
    }),
  )
  assert.equal(await read("a", async () => "recovered"), "recovered")
})
test("sample aliases resolve exactly without broad substring access", () => {
  for (const [name, product] of [
    ["Hover Conversion Schematics", hover],
    ["The Anti-Gravity Society", society],
    ["Timeline C Access Pass", timeline],
  ]) {
    assert.equal(resolve("historical-provider-id", null, name), product)
  }
  for (const name of [
    "Unknown Hoverboard",
    "Hoverboard Beta",
    "Timeline C Beta",
    "Other Society",
  ]) {
    assert.equal(resolve("unknown", null, name), undefined)
    assert.equal(resolve("unknown", null, name, "Timeline C"), undefined)
  }
  assert.equal(resolve("unknown", null, "Hoverboard", "Timeline C"), undefined)
  assert.equal(resolve(society.stripe_product_id, null, "Hoverboard"), society)
  assert.equal(
    decideDownload(
      { kind: "production", productId: "hoverboard" },
      { ownedProductIds: [society.id] },
    ),
    200,
  )
})
test("legacy entitlement resolution reaches authoritative download ownership and Arsenal presentation", () => {
  const sub = read("src/lib/server/subscription.ts")
  assert.match(sub, /ownedProductIdsSet\.add\(p\.id\)/)
  assert.equal(
    (sub.match(/e\.product_display_name,\s*e\.tier_display_name,/g) ?? [])
      .length,
    4,
  )
  assert.match(
    read(menu + "downloads/+page.server.ts"),
    /e\.product_display_name,\s*e\.tier_display_name,/,
  )
  assert.match(
    read("src/lib/server/customer-claim.ts"),
    /claimWithNetworkFallback/,
  )
})

test("login layout inherits root authentication instead of shadowing it", () => {
  const login = read("src/routes/(marketing)/login/+layout.server.ts")
  assert.doesNotMatch(login, /auth\s*:/)
  assert.match(login, /url\s*:\s*url\.origin/)
  assert.match(read("src/routes/+layout.server.ts"), /userId:\s*user\.id/)
})
