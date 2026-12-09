import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { EventEmitter } from "node:events"
import { stripTypeScriptTypes } from "node:module"
import * as grants from "../src/lib/server/access-grants.ts"
import * as accounts from "../src/lib/server/account-security.ts"
import * as redirects from "../src/lib/server/safe-redirect.ts"
import { verifyChallenge } from "../src/lib/server/turnstile-policy.ts"
import { checkoutIdempotencyKey } from "../src/lib/server/billing-idempotency.ts"
import { requestRateRule } from "../src/lib/server/request-rate-limit.ts"

const key = "ab".repeat(32) // synthetic fixture, never a deployment key
const time = 1_800_000_000_000
const scope = {
  kind: "beta",
  name: "beta_a",
  passphrase: "synthetic",
  userId: "a",
}
const token = () => grants.issueGrant(key, scope, time)

test("signed grants round trip, but legacy booleans do not", () => {
  assert.ok(grants.validGrant(token(), key, scope, time))
  for (const raw of ["true", "1", "yes", "", undefined, "v2.1.abc"])
    assert.equal(grants.validGrant(raw, key, scope, time), false)
})
test("signed grants expire at the exact boundary", () => {
  const end = time + grants.grantLifetime.beta * 1000
  assert.ok(grants.validGrant(token(), key, scope, end - 1))
  assert.equal(grants.validGrant(token(), key, scope, end), false)
})
test("changing the user, grant purpose, product, password or key invalidates a grant", () => {
  for (const change of [
    { userId: "b" },
    { userId: undefined },
    { kind: "purchase" },
    { name: "beta_b" },
    { passphrase: "new" },
    { passphrase: undefined },
  ])
    assert.equal(
      grants.validGrant(token(), key, { ...scope, ...change }, time),
      false,
    )
  assert.equal(grants.validGrant(token(), "cd".repeat(32), scope, time), false)
})
test("missing/malformed signing key cannot issue or accept any grant", () => {
  for (const invalid of [undefined, "", "short", "z".repeat(64)]) {
    assert.equal(grants.issueGrant(invalid, scope, time), null)
    assert.equal(grants.validGrant(token(), invalid, scope, time), false)
  }
})
test("site is anonymous, but purchase and licensed beta require a user", () => {
  const site = {
    kind: "site",
    name: "site_access_granted",
    passphrase: "synthetic",
  }
  assert.ok(
    grants.validGrant(grants.issueGrant(key, site, time), key, site, time),
  )
  for (const kind of ["purchase", "beta"])
    assert.equal(grants.issueGrant(key, { ...site, kind }, time), null)
})
test("grant signature and expiry manipulation fail", () => {
  const raw = token()
  const last = raw.endsWith("a") ? "b" : "a"
  assert.equal(
    grants.validGrant(raw.slice(0, -1) + last, key, scope, time),
    false,
  )
  assert.equal(
    grants.validGrant(
      raw.replace(/^v1\.\d+/, "v1.999999999999"),
      key,
      scope,
      time,
    ),
    false,
  )
  assert.equal(grants.validGrant(raw, key, scope, time - 1000), false)
})
test("passphrase comparison preserves exact value and rejects missing configuration", () => {
  assert.equal(grants.passphraseMatches("a", "a"), true)
  for (const value of [undefined, "", "A", "aa"])
    assert.equal(grants.passphraseMatches("a", value), false)
})

for (const path of [
  "/account",
  "/account/downloads?tab=1#top",
  "/account/subscribe/price_example",
  "/a/../account",
  "/search?q=a%20b",
  "/login?next=%2Faccount",
])
  test(`local redirect retained: ${path}`, () => {
    const result = redirects.safeNext(path)
    assert.equal(
      new URL(result, "https://fixture.invalid").origin,
      "https://fixture.invalid",
    )
    assert.equal(
      result,
      new URL(path, "https://fixture.invalid").pathname +
        new URL(path, "https://fixture.invalid").search +
        new URL(path, "https://fixture.invalid").hash,
    )
  })
for (const path of [
  undefined,
  null,
  "",
  "https://outside.invalid",
  "//outside.invalid",
  "/\\outside.invalid",
  "/%5coutside.invalid",
  "/%2foutside.invalid",
  "/a/..//outside.invalid",
  "/%0a/outside.invalid",
  "/\t/outside.invalid",
  "/bad%zz",
  " /account",
  "/" + "x".repeat(4097),
])
  test(`unsafe redirect rejected: ${JSON.stringify(path)?.slice(0, 80)}`, () =>
    assert.equal(redirects.safeNext(path, "/fallback"), "/fallback"))

test("new password policy allows passphrases and never trims them", () => {
  assert.equal(accounts.passwordProblem("a pleasant longer passphrase"), null)
  assert.equal(accounts.passwordProblem("  spaces are part of it  "), null)
  assert.equal(accounts.passwordProblem("A".repeat(15)), null)
  assert.match(accounts.passwordProblem("tiny"), /15/)
  assert.match(accounts.passwordProblem("🦊".repeat(19)), /72/)
  assert.equal(accounts.passwordProblem("a".repeat(71) + "b"), null)
  assert.match(accounts.passwordProblem("a".repeat(72) + "b"), /72/)
  const data = new FormData()
  data.set("password", " keep exact ")
  assert.equal(accounts.formString(data, "password"), " keep exact ")
  data.set("password", new Blob(["x"]), "x.txt")
  assert.equal(accounts.formString(data, "password"), "")
})
test("reauthentication method must be recent, typed and nonfuture", () => {
  const t = time / 1000
  assert.ok(
    accounts.recentMethod(
      [{ method: "recovery", timestamp: t - 900 }],
      "recovery",
      900,
      time,
    ),
  )
  for (const entry of [
    "recovery",
    null,
    { method: "password", timestamp: t },
    { method: "recovery", timestamp: t + 1 },
    { method: "recovery", timestamp: t - 901 },
    { method: "recovery", timestamp: String(t) },
    { method: "recovery", timestamp: Infinity },
  ])
    assert.equal(accounts.recentMethod([entry], "recovery", 900, time), false)
})

function challengeRequest(tokens = ["fixture-token"]) {
  const body = new FormData()
  for (const value of tokens) body.append("cf-turnstile-response", value)
  return new Request("https://fixture.invalid/login/sign_up", {
    method: "POST",
    body,
  })
}
const config = {
  secret: "fixture-secret",
  development: false,
  action: "signup",
}
const success = { success: true, hostname: "fixture.invalid", action: "signup" }
const reply = (value) => async () => Response.json(value)
const unexpected = async () => {
  assert.fail("unexpected provider call")
}

test("missing CAPTCHA secret is permitted only in development", async () => {
  assert.equal(
    (
      await verifyChallenge(
        challengeRequest([]),
        { ...config, secret: undefined },
        unexpected,
      )
    ).ok,
    false,
  )
  assert.equal(
    (
      await verifyChallenge(
        challengeRequest([]),
        { ...config, secret: undefined, development: true },
        unexpected,
      )
    ).ok,
    true,
  )
})
test("CAPTCHA verifier accepts a matching provider result and retains original form", async () => {
  const request = challengeRequest()
  const result = await verifyChallenge(
    request,
    config,
    async (url, options) => {
      assert.equal(
        url,
        "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      )
      assert.equal(options.method, "POST")
      assert.equal(options.redirect, "error")
      assert.equal(options.body.get("response"), "fixture-token")
      assert.equal(options.body.get("secret"), "fixture-secret")
      assert.ok(options.signal instanceof AbortSignal)
      return Response.json(success)
    },
  )
  assert.equal(result.ok, true)
  assert.equal(
    (await request.formData()).get("cf-turnstile-response"),
    "fixture-token",
  )
})
for (const result of [
  { success: false },
  { ...success, success: "true" },
  { ...success, hostname: "other.invalid" },
  { ...success, action: "contact" },
  { success: true },
  null,
])
  test(`CAPTCHA rejects invalid provider response: ${JSON.stringify(result)}`, async () =>
    assert.equal(
      (await verifyChallenge(challengeRequest(), config, reply(result))).ok,
      false,
    ))
test("CAPTCHA rejects missing, duplicate, oversized and file tokens before contacting provider", async () => {
  for (const values of [
    [],
    [""],
    ["a", "b"],
    ["x".repeat(2049)],
    [new Blob(["file"])],
  ])
    assert.equal(
      (await verifyChallenge(challengeRequest(values), config, unexpected)).ok,
      false,
    )
})
test("CAPTCHA transport and invalid JSON fail closed", async () => {
  for (const fetcher of [
    async () => {
      throw new Error("offline")
    },
    async () => new Response("unavailable", { status: 503 }),
    async () => new Response("not json"),
  ])
    assert.equal(
      (await verifyChallenge(challengeRequest(), config, fetcher)).ok,
      false,
    )
})

test("checkout retries are scoped by user, parameters and short time bucket", () => {
  const params = {
    customer: "cus_a",
    price: "price_a",
    returnUrl: "https://a.invalid",
  }
  const initial = checkoutIdempotencyKey("a", params, 15000)
  assert.equal(initial, checkoutIdempotencyKey("a", params, 29999))
  assert.notEqual(initial, checkoutIdempotencyKey("a", params, 30000))
  assert.notEqual(initial, checkoutIdempotencyKey("b", params, 15000))
  for (const changed of [
    { customer: "cus_b" },
    { price: "price_b" },
    { returnUrl: "https://b.invalid" },
  ])
    assert.notEqual(
      initial,
      checkoutIdempotencyKey("a", { ...params, ...changed }, 15000),
    )
})
test("signup/reset limits remain independent of sign-in and other users", () => {
  const rule = (pathname, method = "POST") =>
    requestRateRule({ pathname, method, ip: "192.0.2.10" })
  assert.equal(rule("/login/sign_up").limit, 5)
  assert.equal(rule("/login/forgot_password").limit, 5)
  assert.equal(rule("/login/sign_in").limit, 10)
  assert.notEqual(
    rule("/login/sign_up").key,
    rule("/login/forgot_password").key,
  )
  assert.equal(rule("/login/sign_up", "GET"), null)
})

// Execute the real server-action bodies against isolated doubles; no provider or
// application credentials are used. Imports are replaced only in this test fixture.
const read = (path) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8")
async function fixture(path, modules) {
  let source = path.endsWith(".ts")
    ? stripTypeScriptTypes(read(path))
    : read(path)
  // Exercise the sample catalog with synthetic, Stripe-shaped test identifiers.
  // The actual starter placeholders must be replaced by each site owner.
  if (
    path === "src/lib/data/products.ts" ||
    path === "src/routes/(admin)/account/subscribe/[slug]/+page.server.ts"
  ) {
    source = source
      .replaceAll("price_template_society_B", "price_fixtureSociety")
      .replaceAll("price_template_hover_free_bundle", "price_fixtureBundle")
      .replaceAll("price_template_hover_A", "price_fixtureHover")
      .replaceAll("price_template_timeline_C", "price_fixtureTimeline")
  }
  source = source.replace(/^(import[^\n]*from\s+"[^"]+")\s+\/\/[^\n]*$/gm, "$1")
  source = source.replace(
    /^import\s+([\s\S]*?)\s+from\s+"([^"]+)"\s*$/gm,
    (_, bindings, name) => {
      assert.ok(Object.hasOwn(modules, name), `missing double for ${name}`)
      const expr = `modules[${JSON.stringify(name)}]`
      if (bindings.startsWith("* as "))
        return `const ${bindings.slice(5)} = ${expr}\n`
      if (bindings.startsWith("{"))
        return `const ${bindings.replace(/\bas\b/g, ":")} = ${expr}\n`
      return `const ${bindings} = ${expr}.default\n`
    },
  )
  const names = []
  source = source.replace(/^export const (\w+)/gm, (_, name) => {
    names.push(name)
    return `const ${name}`
  })
  source = source.replace(
    /^export (async )?function (\w+)/gm,
    (_, prefix, name) => {
      names.push(name)
      return `${prefix ?? ""}function ${name}`
    },
  )
  const wrapper = `export default function (modules) {\n${source}\nreturn {${names.join(",")}}\n}`
  return (
    await import(
      `data:text/javascript;base64,${Buffer.from(wrapper).toString("base64")}`
    )
  ).default(modules)
}
const kit = {
  fail: (status, data) => ({ status, data }),
  redirect: (status, location) => {
    throw Object.assign(new Error("redirect"), { status, location })
  },
  error: (status, message) => {
    throw Object.assign(new Error("error"), { status, message })
  },
}
const user = { id: "fixture-user", email: "user@fixture.invalid" }
const strong = "synthetic passphrase for tests"
const current = "synthetic-current-secret"
const makeRequest = (data) =>
  new Request("https://fixture.invalid/account/api", {
    method: "POST",
    body: new URLSearchParams(data),
  })
const noSecrets = (result) => {
  for (const value of [strong, current])
    assert.ok(!JSON.stringify(result).includes(value))
}
const accountPath = "src/routes/(admin)/account/api/+page.server.ts"
async function accountFixture({
  proof = false,
  amr = [],
  sessionUser = user,
  updateError = null,
  deleteError = null,
} = {}) {
  const calls = []
  const chain = {
    select: () => chain,
    eq: () => chain,
    single: async () => ({ data: {}, error: null }),
    update: () => chain,
    then: (resolve) => resolve({ error: null }),
    delete: () => chain,
  }
  const supabase = {
    auth: {
      updateUser: async (payload) => {
        calls.push(["update", payload])
        return { error: updateError }
      },
      signOut: async () => calls.push(["logout"]),
    },
  }
  const admin = {
    from: () => chain,
    auth: {
      admin: {
        deleteUser: async (id) => {
          calls.push(["delete", id])
          return { error: deleteError }
        },
      },
    },
  }
  const { actions } = await fixture(accountPath, {
    "@sveltejs/kit": kit,
    "#lib/server/account-security.ts": accounts,
    "#lib/server/password-proof.ts": {
      verifyCurrentPassword: async (u, p) => {
        calls.push(["proof", u.id])
        return proof && p === current
      },
    },
    "#lib/server/supabaseAdmin.ts": { supabaseAdmin: admin },
  })
  return {
    actions,
    calls,
    event: (data) => ({
      request: makeRequest(data),
      locals: {
        user,
        supabase,
        safeGetSession: async () => ({ user: sessionUser, amr }),
      },
    }),
  }
}
test("actual password action never reflects submitted credentials on validation errors", async () => {
  const { actions, event, calls } = await accountFixture()
  for (const data of [
    { newPassword1: "weak", newPassword2: "weak", currentPassword: current },
    {
      newPassword1: strong,
      newPassword2: "different",
      currentPassword: current,
    },
    { newPassword1: strong, newPassword2: strong },
    { newPassword1: strong, newPassword2: strong, currentPassword: current },
  ]) {
    const result = await actions.updatePassword(event(data))
    assert.ok(result.status >= 400)
    noSecrets(result)
  }
  assert.ok(!calls.some(([op]) => op === "update"))
})
test("actual password change requires proof and succeeds without serializing password", async () => {
  const { actions, event, calls } = await accountFixture({ proof: true })
  await assert.rejects(
    actions.updatePassword(
      event({
        newPassword1: strong,
        newPassword2: strong,
        currentPassword: current,
      }),
    ),
    (e) => e.status === 303 && e.location === "/account/settings?pw=updated",
  )
  assert.deepEqual(calls, [
    ["proof", user.id],
    ["update", { password: strong }],
  ])
})
test("actual password action handles provider failure without reflecting credentials", async () => {
  const { actions, event } = await accountFixture({
    proof: true,
    updateError: new Error("fixture"),
  })
  const result = await actions.updatePassword(
    event({
      newPassword1: strong,
      newPassword2: strong,
      currentPassword: current,
    }),
  )
  assert.equal(result.status, 500)
  noSecrets(result)
})
test("actual password recovery accepts recent recovery only", async () => {
  for (const [age, accepted] of [
    [30, true],
    [901, false],
    [-60, false],
  ]) {
    const { actions, event, calls } = await accountFixture({
      amr: [{ method: "recovery", timestamp: Date.now() / 1000 - age }],
    })
    const result = await actions
      .updatePassword(event({ newPassword1: strong, newPassword2: strong }))
      .catch((e) => e)
    assert.equal(result.status, accepted ? 303 : 400)
    assert.equal(
      calls.some(([op]) => op === "update"),
      accepted,
    )
    noSecrets(result)
  }
})
test("actual email action refuses missing, wrong and different-user proof", async () => {
  for (const options of [{}, { proof: true, sessionUser: { id: "other" } }]) {
    const { actions, event, calls } = await accountFixture(options)
    const result = await actions.updateEmail(
      event({ email: "new@fixture.invalid", currentPassword: current }),
    )
    assert.equal(result.status, 403)
    noSecrets(result)
    assert.ok(!calls.some(([op]) => op === "update"))
  }
})
test("actual email update proceeds after matching password proof", async () => {
  const { actions, event, calls } = await accountFixture({ proof: true })
  const result = await actions.updateEmail(
    event({ email: "new@fixture.invalid", currentPassword: current }),
  )
  assert.deepEqual(result, { email: "new@fixture.invalid" })
  assert.deepEqual(calls, [
    ["proof", user.id],
    ["update", { email: "new@fixture.invalid" }],
  ])
})
test("actual deletion failure cannot echo the current password", async () => {
  const { actions, event, calls } = await accountFixture({
    proof: true,
    deleteError: new Error("fixture"),
  })
  const result = await actions.deleteAccount(
    event({ currentPassword: current }),
  )
  assert.equal(result.status, 500)
  noSecrets(result)
  assert.deepEqual(calls, [
    ["proof", user.id],
    ["delete", user.id],
  ])
})

test("all six passphrase enforcement locations use signed verification", () => {
  for (const path of [
    "src/hooks.server.ts",
    "src/routes/+layout.server.ts",
    "src/routes/(admin)/account/subscribe/[slug]/+page.server.ts",
    "src/routes/(admin)/account/(menu)/downloads/beta/+page.server.ts",
    "src/routes/(admin)/account/(menu)/downloads/beta/[productId]/+page.server.ts",
    "src/routes/api/[...filepath]/+server.ts",
  ]) {
    assert.match(read(path), /hasAccess\(/)
    assert.doesNotMatch(read(path), /cookies\.get\([^\n]+\)\s*===\s*"true"/)
  }
})

const societyPrice = "price_fixtureSociety"
const checkoutPath =
  "src/routes/(admin)/account/subscribe/[slug]/+page.server.ts"
const portalPath =
  "src/routes/(admin)/account/(menu)/billing/manage/+page.server.ts"
const adminPortalPath =
  "src/routes/(internal)/admin/customers/[id]/billing-portal/+server.ts"
async function commercialFixture(
  path,
  {
    healthy = true,
    purchasePassword,
    hasGrant = false,
    catalog = [
      {
        id: "antigrav",
        stripe_price_id: societyPrice,
        stripe_mode: "subscription",
      },
    ],
    slug = societyPrice,
  } = {},
) {
  const calls = []
  class Stripe {
    constructor() {
      calls.push(["stripe"])
    }
    checkout = {
      sessions: {
        create: async (params, options) => {
          calls.push(["checkout", params, options])
          return { url: "https://checkout.stripe.com/c/pay/fixture" }
        },
      },
    }
    billingPortal = {
      sessions: {
        create: async (params, options) => {
          calls.push(["portal", params, options])
          return { url: "https://billing.stripe.com/p/session/fixture" }
        },
      },
    }
  }
  const endpoint = await fixture(path, {
    "@sveltejs/kit": kit,
    "#lib/server/billing-idempotency.ts": { checkoutIdempotencyKey },
    "#lib/server/gate-access.ts": {
      hasAccess: () => hasGrant,
      purchaseScope: (id) => ({ id }),
    },
    "#lib/data/products.ts": { allProducts: catalog },
    "$app/env/private": {
      PRIVATE_STRIPE_API_KEY: "sk_test_fixture",
      PRIVATE_LICENSE_MANAGER_URL: "https://lm.fixture.invalid",
      PRIVATE_LICENSE_MANAGER_API_KEY: "fixture",
      PRIVATE_BETA_PURCHASE_PASSWORD: purchasePassword,
    },
    stripe: { default: Stripe },
    "#lib/server/stripe-version.ts": { STRIPE_API_VERSION: "fixture" },
    "#lib/server/subscription_helpers.ts": {
      getOrCreateCustomerId: async ({ user: u }) => {
        calls.push(["customer", u.id])
        return { customerId: "cus_fixture" }
      },
    },
    "#lib/server/subscription.ts": { lmFetch: unexpected },
    "#lib/server/license-api.ts": { appendCfAccessHeaders: (h) => h },
    "#lib/server/lm-recovery.ts": {
      checkoutAvailable: async () => {
        calls.push(["health"])
        return healthy
      },
      nativeLmRequest: unexpected,
    },
    "#lib/server/errorApi.ts": {
      reportWebsiteError: unexpected,
      safeWebsiteDiagnostic: () => "fixture",
    },
  })
  return {
    ...endpoint,
    calls,
    event: {
      params: { slug },
      url: new URL(`https://fixture.invalid/account/subscribe/${slug}`),
      locals: { user },
      cookies: { get: () => "true" },
    },
  }
}
test("actual checkout loader never creates customer or Stripe session", async () => {
  const { load, event, calls } = await commercialFixture(checkoutPath)
  assert.deepEqual(await load(event), {})
  assert.deepEqual(calls, [])
})
test("actual checkout POST checks licensing first and retains bundle and trial", async () => {
  const { actions, event, calls } = await commercialFixture(checkoutPath)
  await assert.rejects(
    actions.default(event),
    (e) =>
      e.status === 303 && e.location.startsWith("https://checkout.stripe.com/"),
  )
  assert.deepEqual(
    calls.map(([op]) => op),
    ["health", "customer", "stripe", "checkout"],
  )
  const [, params, options] = calls.at(-1)
  assert.deepEqual(params.line_items, [
    { price: societyPrice, quantity: 1 },
    { price: "price_fixtureBundle", quantity: 1 },
  ])
  assert.equal(params.subscription_data.trial_period_days, 7)
  assert.equal(params.client_reference_id, user.id)
  assert.equal(params.metadata.supabase_user_id, user.id)
  assert.match(options.idempotencyKey, /^co:[a-f0-9]{64}$/)
})
test("actual checkout POST never creates Stripe resources when licensing is unavailable", async () => {
  const { actions, event, calls } = await commercialFixture(checkoutPath, {
    healthy: false,
  })
  await assert.rejects(
    actions.default(event),
    (e) => e.status === 303 && e.location.includes("checkout_unavailable"),
  )
  assert.deepEqual(calls, [["health"]])
})
test("actual checkout GET and POST reject missing signed purchase grant", async () => {
  const { load, actions, event, calls } = await commercialFixture(
    checkoutPath,
    { purchasePassword: "fixture" },
  )
  assert.throws(
    () => load(event),
    (e) => e.status === 303 && e.location.startsWith("/access?"),
  )
  await assert.rejects(
    actions.default(event),
    (e) => e.status === 303 && e.location.startsWith("/access?"),
  )
  assert.deepEqual(calls, [])
})
test("actual billing loader is read-only and POST opens the authenticated customer's portal", async () => {
  const { load, actions, event, calls } = await commercialFixture(portalPath)
  assert.deepEqual(load(event), {})
  assert.deepEqual(calls, [])
  await assert.rejects(
    actions.default(event),
    (e) =>
      e.status === 303 && e.location.startsWith("https://billing.stripe.com/"),
  )
  assert.deepEqual(
    calls.map(([op]) => op),
    ["stripe", "customer", "portal"],
  )
  assert.deepEqual(calls.at(-1)[1], {
    customer: "cus_fixture",
    return_url: "https://fixture.invalid/account/billing",
  })
})
test("actual admin billing portal is POST-only, requires actor and records audit", async () => {
  const calls = []
  const endpoint = await fixture(adminPortalPath, {
    "@sveltejs/kit": kit,
    "#lib/server/admin/customers.ts": {
      openBillingPortalForUser: async (id, url) => {
        calls.push(["portal", id, url])
        return "https://billing.stripe.com/p/session/fixture"
      },
    },
    "#lib/server/admin/audit.ts": {
      audit: async (...args) => calls.push(["audit", ...args]),
    },
  })
  assert.equal(endpoint.GET, undefined)
  const event = {
    locals: {},
    params: { id: "fixture-customer" },
    url: new URL(
      "https://admin.fixture.invalid/admin/customers/fixture-customer/billing-portal",
    ),
  }
  await assert.rejects(endpoint.POST(event), (e) => e.status === 403)
  assert.deepEqual(calls, [])
  event.locals.adminActor = { id: "fixture-admin" }
  await assert.rejects(
    endpoint.POST(event),
    (e) =>
      e.status === 303 && e.location.startsWith("https://billing.stripe.com/"),
  )
  assert.deepEqual(calls, [
    [
      "portal",
      "fixture-customer",
      "https://admin.fixture.invalid/admin/customers/fixture-customer",
    ],
    ["audit", "fixture-admin", "open_billing_portal", "fixture-customer", {}],
  ])
})
test("actual access action issues scoped signed cookies only after correct passphrase", async () => {
  const site = {
    kind: "site",
    name: "site_access_granted",
    passphrase: "fixture",
  }
  const purchase = (id) => ({
    kind: "purchase",
    name: "purchase_access_granted",
    passphrase: "fixture",
    userId: id,
  })
  const cookies = []
  const { actions } = await fixture("src/routes/access/+page.server.ts", {
    "@sveltejs/kit": kit,
    "$app/env/private": {
      PRIVATE_SITE_ACCESS_PASSWORD: "fixture",
      PRIVATE_BETA_PURCHASE_PASSWORD: "fixture",
    },
    "#lib/server/gate-access.ts": {
      mintAccess: (s) => grants.issueGrant(key, s),
      siteScope: () => site,
      purchaseScope: purchase,
    },
    "#lib/server/access-grants.ts": grants,
    "#lib/server/safe-redirect.ts": redirects,
  })
  const event = (gate, password, u) => ({
    locals: { user: u },
    url: new URL("https://fixture.invalid/access?next=%2F%2Foutside.invalid"),
    request: makeRequest({ gateType: gate, password }),
    cookies: { delete: () => {}, set: (...args) => cookies.push(args) },
  })
  assert.equal((await actions.default(event("site", "bad"))).status, 401)
  assert.equal(
    (await actions.default(event("purchase", "fixture"))).status,
    401,
  )
  assert.equal(cookies.length, 0)
  await assert.rejects(
    actions.default(event("site", "fixture")),
    (e) => e.status === 303 && e.location === "/",
  )
  assert.ok(grants.validGrant(cookies[0][1], key, site))
  assert.equal(cookies[0][2].httpOnly, true)
  assert.equal(cookies[0][2].secure, true)
  await assert.rejects(
    actions.default(event("purchase", "fixture", user)),
    (e) => e.status === 303 && e.location === "/",
  )
  assert.ok(grants.validGrant(cookies[1][1], key, purchase(user.id)))
  assert.equal(grants.validGrant(cookies[1][1], key, purchase("other")), false)
})
test("actual callback does not redirect as successful when code exchange fails", async () => {
  const { GET } = await fixture(
    "src/routes/(marketing)/auth/callback/+server.js",
    { "@sveltejs/kit": kit, "#lib/server/safe-redirect.ts": redirects },
  )
  for (const [response, location] of [
    [
      { data: { session: null }, error: new Error("fixture") },
      "/login/sign_in?auth_error=1",
    ],
    [{ data: { session: {} }, error: null }, "/account"],
  ]) {
    await assert.rejects(
      GET({
        url: new URL(
          "https://fixture.invalid/auth/callback?code=fixture&next=%2F%2Foutside.invalid",
        ),
        locals: {
          supabase: { auth: { exchangeCodeForSession: async () => response } },
          startWebsiteSession: () => true,
          endWebsiteSession: async () => {},
        },
      }),
      (e) => e.status === 303 && e.location === location,
    )
  }
})
test("actual password proof isolates auth client and requires matching user and a session", async () => {
  for (const [id, session, accepted] of [
    [user.id, {}, true],
    ["other", {}, false],
    [user.id, null, false],
  ]) {
    const calls = []
    const { verifyCurrentPassword } = await fixture(
      "src/lib/server/password-proof.ts",
      {
        "@supabase/supabase-js": {
          createClient: (_url, _key, options) => {
            assert.equal(options.auth.persistSession, false)
            assert.equal(options.auth.autoRefreshToken, false)
            return {
              auth: {
                signInWithPassword: async () => ({
                  data: { user: { id }, session },
                  error: null,
                }),
                signOut: async (options) => calls.push(options),
              },
            }
          },
        },
        "$app/env/private": {
          PRIVATE_SUPABASE_URL: "https://fixture.invalid",
          PRIVATE_SUPABASE_ANON_KEY: "fixture",
        },
      },
    )
    assert.equal(await verifyCurrentPassword(user, current), accepted)
    assert.deepEqual(calls, session ? [{ scope: "local" }] : [])
  }
})

test("sensitive form documents retain origin-bearing referrer policy and exact Stripe form destinations", () => {
  const hooks = read("src/hooks.server.ts")
  assert.match(
    hooks,
    /"Referrer-Policy",[\s\S]*?\? "strict-origin"\s*:\s*"strict-origin-when-cross-origin"/,
  )
  assert.match(
    hooks,
    /"form-action 'self' https:\/\/checkout\.stripe\.com https:\/\/billing\.stripe\.com"/,
  )
  assert.doesNotMatch(hooks, /"form-action 'self' \*/)
  assert.match(hooks, /if \(!origin \|\| origin !== event\.url\.origin\)/)
})

// C38: use real catalog entries and the real checkout action, not a synthetic
// allowlist. All provider operations remain isolated test doubles.
async function actualCatalog() {
  const { allProducts } = await fixture("src/lib/data/products.ts", {
    "$app/env": { dev: false },
  })
  return allProducts
}
test("actual sample catalog denies standalone bonus on GET and POST", async () => {
  const catalog = await actualCatalog()
  const bonus = catalog.find((p) => p.bundleOnly)
  assert.equal(bonus.hidden, true)
  for (const entries of [
    catalog,
    catalog.map((p) =>
      p === bonus ? { ...p, bundleOnly: false, hidden: false } : p,
    ),
  ]) {
    const { load, actions, event, calls } = await commercialFixture(
      checkoutPath,
      { catalog: entries, slug: bonus.stripe_price_id },
    )
    assert.throws(
      () => load(event),
      (e) => e.status === 400,
    )
    await assert.rejects(actions.default(event), (e) => e.status === 400)
    assert.deepEqual(calls, [])
  }
})
test("sample catalog retains Society bundle, both trials and Hoverboard standalone purchase", async () => {
  const catalog = await actualCatalog()
  for (const [id, trial, count, mode] of [
    ["antigrav", 7, 2, "subscription"],
    ["timeline_c", 7, 1, "subscription"],
    ["hoverboard", undefined, 1, "payment"],
  ]) {
    const product = catalog.find((p) => p.id === id && !p.hidden)
    const { actions, event, calls } = await commercialFixture(checkoutPath, {
      catalog,
      slug: product.stripe_price_id,
    })
    await assert.rejects(
      actions.default(event),
      (e) =>
        e.status === 303 &&
        e.location.startsWith("https://checkout.stripe.com/"),
    )
    const [, params] = calls.at(-1)
    assert.equal(params.mode, mode)
    assert.equal(params.line_items.length, count)
    assert.equal(params.line_items[0].price, product.stripe_price_id)
    assert.equal(params.subscription_data?.trial_period_days, trial)
    assert.equal(params.metadata.supabase_user_id, user.id)
    if (count === 2)
      assert.equal(
        params.line_items[1].price,
        catalog.find((p) => p.bundleOnly).stripe_price_id,
      )
  }
})
test("template hidden products remain unavailable to standalone checkout", async () => {
  const catalog = await actualCatalog()
  const product = catalog.find((p) => p.id === "timeline_c")
  const { load, actions, event, calls } = await commercialFixture(
    checkoutPath,
    {
      catalog: catalog.map((p) => (p === product ? { ...p, hidden: true } : p)),
      slug: product.stripe_price_id,
    },
  )
  assert.throws(
    () => load(event),
    (e) => e.status === 400,
  )
  await assert.rejects(actions.default(event), (e) => e.status === 400)
  assert.deepEqual(calls, [])
})
const resetPath =
  "src/routes/(admin)/account/(menu)/reset-machine-id/+page.server.ts"
async function resetFixture(response = { status: "success", message: "ok" }) {
  const calls = []
  const { actions } = await fixture(resetPath, {
    "@sveltejs/kit": kit,
    "$app/env/private": {
      PRIVATE_LICENSE_MANAGER_URL: "https://lm.fixture.invalid",
      PRIVATE_LICENSE_MANAGER_API_KEY: "fixture",
    },
    "#lib/mailer.ts": { sendAdminEmail: unexpected },
    "#lib/server/customer-claim.ts": { syncCustomerClaim: unexpected },
    "#lib/server/subscription.ts": {
      lmFetch: async (url, init) => {
        calls.push([url, init])
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify(response),
        }
      },
    },
    "#lib/data/products.ts": { allProducts: [] },
    "#lib/server/subscriptionLoader.ts": { loadSubscriptionState: unexpected },
    "#lib/reset-telemetry.ts": { nextResetFromResponse: () => null },
    "#lib/server/license-api.ts": { appendCfAccessHeaders: (h) => h },
    "#lib/server/product_matcher.ts": { mapIdentifierToProduct: unexpected },
  })
  return {
    actions,
    calls,
    event: (
      verifiedClaimEmail,
      identity = user,
      license = "fixture-license",
    ) => ({
      locals: { user: identity, verifiedClaimEmail, clientIp: "192.0.2.1" },
      request: makeRequest({ licenseKey: license }),
      getClientAddress: () => "192.0.2.1",
    }),
  }
}
test("C38 reset refuses missing/unverified/mismatched identity without contacting LM", async () => {
  const { actions, event, calls } = await resetFixture()
  assert.equal((await actions.reset(event(undefined, null))).status, 401)
  for (const email of [undefined, "other@fixture.invalid"])
    assert.equal((await actions.reset(event(email))).status, 403)
  const file = new FormData()
  file.set("licenseKey", new Blob(["fixture"]))
  assert.equal(
    (
      await actions.reset({
        ...event(user.email),
        request: new Request("https://fixture.invalid/", {
          method: "POST",
          body: file,
        }),
      })
    ).status,
    400,
  )
  assert.deepEqual(calls, [])
})
test("C38 verified reset preserves LM request and delegates actual outcome", async () => {
  for (const response of [
    { status: "success", message: "ok" },
    { status: "rate_limited", message: "cooldown" },
  ]) {
    const { actions, event, calls } = await resetFixture(response)
    const result = await actions.reset(event(user.email))
    assert.equal(calls.length, 1)
    const [url, init] = calls[0]
    assert.equal(
      new URL(url).pathname,
      "/api/v1/internal/users/public/reset-activations",
    )
    assert.deepEqual(JSON.parse(init.body), {
      license_key: "fixture-license",
      email: user.email,
    })
    assert.equal(init.retryMode, "no-replay")
    assert.equal(init.headers["X-Internal-API-Key"], "fixture")
    assert.equal(
      response.status === "success" ? result.success : result.status,
      response.status === "success" ? true : 400,
    )
  }
})

// Execute the exact cache-control decision from the hook against real Headers.
const cacheBlock = read("src/hooks.server.ts")
  .split("const securityHeaders: Handle")[1]
  .split("  const isDev = dev")[0]
  .split("  const path = event.url.pathname")[1]
const applyCache = new Function(
  "event",
  "response",
  "env",
  "adminSurface",
  "const path = event.url.pathname" + cacheBlock,
)
test("C38 authenticated marketing responses and refreshed/cleared cookies are private; anonymous unchanged", () => {
  for (const [path, locals, headers, gate, admin, privateResponse] of [
    ["/pricing", { user }, {}, false, false, true],
    ["/pricing", { authCookiesChanged: true }, {}, false, false, true],
    ["/pricing", {}, { "set-cookie": "fixture=1" }, false, false, true],
    ["/pricing", {}, {}, false, false, false],
    ["/pricing", {}, {}, true, false, true],
    ["/account", {}, {}, false, false, true],
    ["/admin", {}, {}, false, true, true],
    ["/login/sign_in", {}, {}, false, false, true],
  ]) {
    const response = new Response("fixture", {
      headers: { "cache-control": "public, max-age=60", ...headers },
    })
    applyCache(
      {
        url: new URL("https://fixture.invalid" + path),
        locals,
        route: { id: null },
      },
      response,
      { PRIVATE_SITE_ACCESS_PASSWORD: gate },
      () => admin,
    )
    assert.equal(
      response.headers.get("cache-control"),
      privateResponse ? "no-store, private" : "public, max-age=60",
    )
  }
  const hook = read("src/hooks.server.ts")
  assert.match(
    hook,
    /if \(cookiesToSet.length\) event.locals.authCookiesChanged = true/,
  )
  assert.match(
    hook,
    /event.locals.authCookiesChanged = true\s+for \(const \{ name \} of event.cookies.getAll\(\)\)/,
  )
})

// Execute the actual lmFetch body with a synthetic direct-IP transport and
// plain fetch fallback. Never contact a DNS resolver or production backend.
function transportFixture(
  outcomes,
  { fast = true, ips = ["192.0.2.1", "192.0.2.2"], dnsFailure = false } = {},
) {
  const calls = []
  const source = read("src/lib/server/subscription.ts")
    .split("export async function lmFetch(")[1]
    .split(
      "/* ---------------------------------------------\n   Subscription state",
    )[0]
  const body = stripTypeScriptTypes("async function lmFetch(" + source)
  const https = {
    request: (options, callback) => {
      calls.push(["direct", options.method, options.hostname])
      const outcome = outcomes.shift()
      const req = new EventEmitter()
      req.setTimeout = () => {}
      req.write = () => {}
      req.destroy = (err) => req.emit("error", err)
      req.end = () =>
        queueMicrotask(() => {
          if (outcome instanceof Error) return req.emit("error", outcome)
          const res = new EventEmitter()
          res.statusCode = outcome.status
          callback(res)
          if (outcome.aborted) return res.emit("aborted")
          res.emit("data", Buffer.from(outcome.body ?? "{}"))
          res.emit("end")
        })
      return req
    },
  }
  const fetch = async (_url, init) => {
    calls.push(["fallback", init.method])
    return new Response("{}", { status: 200 })
  }
  const fn = new Function(
    "https",
    "fetch",
    "shouldUseFastPath",
    "_getIpsFromCache",
    "resolveHostnameViaDoH",
    "_rotateIp",
    "KA_AGENT",
    "LM_DEBUG",
    "LM_FIRST_TIMEOUT_MS",
    "LM_RETRY_TIMEOUT_MS",
    "Buffer",
    body + "\nreturn lmFetch",
  )
  return {
    calls,
    send: fn(
      https,
      fetch,
      () => fast,
      () => (dnsFailure ? null : ips),
      async () => {
        throw new Error("fixture DNS unavailable")
      },
      () => ips[1],
      {},
      false,
      100,
      100,
      Buffer,
    ),
  }
}
test("C38 reset returns first HTTP outcome; never repeats mutation after ambiguous failure", async () => {
  for (const outcome of [
    { status: 429 },
    { status: 503 },
    { status: 200 },
    { status: 200, aborted: true },
    new Error("lost response"),
  ]) {
    const { calls, send } = transportFixture([outcome])
    const promise = send("https://lm.fixture.invalid/reset", {
      method: "POST",
      body: "{}",
      retryMode: "no-replay",
    })
    if (outcome instanceof Error || outcome.aborted)
      await assert.rejects(promise)
    else assert.equal((await promise).status, outcome.status)
    assert.deepEqual(calls, [["direct", "POST", "192.0.2.1"]])
  }
})
test("C38 reset retains ordinary fallback when fast path disabled or DNS fails before dispatch", async () => {
  for (const config of [{ fast: false }, { dnsFailure: true }, { ips: [] }]) {
    const { calls, send } = transportFixture([], config)
    assert.equal(
      (
        await send("https://lm.fixture.invalid/reset", {
          method: "POST",
          retryMode: "no-replay",
        })
      ).status,
      200,
    )
    assert.deepEqual(calls, [["fallback", "POST"]])
  }
})
test("C38 safe read and documented claim recovery retain existing IP retries and fallback", async () => {
  for (const method of ["GET", "POST"]) {
    const { calls, send } = transportFixture([
      new Error("first"),
      { status: 503 },
    ])
    assert.equal(
      (await send("https://lm.fixture.invalid/claim", { method })).status,
      200,
    )
    assert.deepEqual(calls, [
      ["direct", method, "192.0.2.1"],
      ["direct", method, "192.0.2.2"],
      ["fallback", method],
    ])
  }
})
test("C38 reporting key respects explicit configuration and retains fallback", async () => {
  const chain = {
    min: () => chain,
    startsWith: () => chain,
    optional: () => chain,
    email: () => chain,
    url: () => chain,
  }
  const z = {
    object: () => ({ safeParse: () => ({ success: true }) }),
    string: () => chain,
    preprocess: () => chain,
  }
  for (const key of [undefined, "", "  ", "fixture-dedicated-key"]) {
    const { env } = await fixture("src/lib/server/env.ts", {
      "$app/env": { building: false, dev: false },
      zod: { z },
      "$app/env/private": {
        PRIVATE_LICENSE_MANAGER_API_KEY: "fixture-legacy-key",
        PRIVATE_WEBSITE_ERROR_API_KEY: key,
      },
    })
    assert.equal(
      env.PRIVATE_WEBSITE_ERROR_API_KEY,
      key?.trim() || "fixture-legacy-key",
    )
    assert.equal(env.PRIVATE_LICENSE_MANAGER_API_KEY, "fixture-legacy-key")
  }
  assert.match(
    read("src/lib/server/errorApi.ts"),
    /validated\.PRIVATE_WEBSITE_ERROR_API_KEY\s*\|\|\s*validated\.PRIVATE_LICENSE_MANAGER_API_KEY/,
  )
})

test("C39 callback refuses provider session without signed website receipt", async () => {
  const { GET } = await fixture(
    "src/routes/(marketing)/auth/callback/+server.js",
    { "@sveltejs/kit": kit, "#lib/server/safe-redirect.ts": redirects },
  )
  const calls = []
  await assert.rejects(
    GET({
      url: new URL("https://fixture.invalid/auth/callback?code=fixture"),
      locals: {
        supabase: {
          auth: {
            exchangeCodeForSession: async () => ({
              data: { session: { fixture: true } },
              error: null,
            }),
          },
        },
        startWebsiteSession: (s) => {
          calls.push(s)
          return false
        },
        endWebsiteSession: async () => calls.push("logout"),
      },
    }),
    (e) => e.status === 303 && e.location === "/login/sign_in?auth_error=1",
  )
  assert.deepEqual(calls, [{ fixture: true }, "logout"])
})
test("C39 successful sign-in issues receipt, keeps old passwords usable, and defaults admin to admin page", async () => {
  const { actions } = await fixture(
    "src/routes/(marketing)/login/sign_in/+page.server.ts",
    {
      "@sveltejs/kit": kit,
      "$app/env": { dev: false },
      "$app/env/private": {},
      "#lib/server/safe-redirect.ts": redirects,
      "#lib/server/domain-config.ts": {
        getDomainConfig: () => ({ ADMIN_HOST: "admin.example.test" }),
      },
    },
  )
  for (const host of ["www.example.test", "admin.example.test"]) {
    const calls = []
    const event = {
      url: new URL(`https://${host}/login/sign_in`),
      request: makeRequest({ email: user.email, password: "old-short" }),
      cookies: { delete: () => {} },
      locals: {
        supabase: {
          auth: {
            signInWithPassword: async (input) => {
              calls.push(input)
              return { data: { session: { fixture: true }, user }, error: null }
            },
          },
        },
        startWebsiteSession: (s) => {
          calls.push(s)
          return true
        },
        endWebsiteSession: async () => calls.push("logout"),
      },
    }
    await assert.rejects(
      actions.signIn(event),
      (e) =>
        e.status === 303 &&
        e.location === (host.startsWith("admin.") ? "/admin" : "/account"),
    )
    assert.deepEqual(calls, [
      { email: user.email, password: "old-short" },
      { fixture: true },
    ])
    event.locals.startWebsiteSession = () => false
    event.request = makeRequest({ email: user.email, password: "old-short" })
    const failed = await actions.signIn(event)
    assert.equal(failed.status, 503)
    assert.equal(calls.at(-1), "logout")
  }
})
test("C39 password policy has no composition filter; email recovery is available to password users", () => {
  for (const password of [
    "123456789012345",
    "aaaaaaaaaaaaaaa",
    "               ",
    "correcthorsebatterystaple",
  ])
    assert.equal(accounts.passwordProblem(password), null)
  const ui = read(
    "src/routes/(admin)/account/(menu)/settings/change_password/+page.svelte",
  )
  assert.match(ui, /\{\/if\}\s*<div class="card/)
  assert.match(ui, /Reset via Email \(no current password needed\)/)
  const recovery = read(
    "src/routes/(admin)/account/(menu)/settings/reset_password/+page.svelte",
  )
  assert.doesNotMatch(recovery, /currentPassword/)
})
test("C39 actual customer portal returns to the current host and binds idempotency to return URL", async () => {
  const calls = []
  const { POST } = await fixture(
    "src/routes/(admin)/account/subscription/portal/+server.ts",
    {
      "@sveltejs/kit": {
        ...kit,
        json: (value, options) => Response.json(value, options),
      },
      "$app/env/private": { PRIVATE_STRIPE_API_KEY: "sk_test_fixture" },
      stripe: {
        default: class {
          billingPortal = {
            sessions: {
              create: async (params, options) => {
                calls.push([params, options])
                return {
                  id: "fixture",
                  url: "https://billing.stripe.com/p/session/fixture",
                }
              },
            },
          }
        },
      },
      "#lib/server/stripe-version.ts": { STRIPE_API_VERSION: "fixture" },
      "#lib/server/billing-idempotency.ts":
        await import("../src/lib/server/billing-idempotency.ts"),
      "#lib/server/subscription_helpers.ts": {
        getOrCreateCustomerId: async () => ({
          customerId: "cus_fixture",
          error: null,
        }),
      },
    },
  )
  for (const origin of [
    "https://www.example.test",
    "https://example.test",
    "http://localhost:5173",
  ]) {
    const result = await POST({
      locals: { user },
      request: new Request(`${origin}/account/subscription/portal`, {
        method: "POST",
        headers: { "idempotency-key": "same" },
      }),
      url: new URL(`${origin}/account/subscription/portal`),
      setHeaders: () => {},
    })
    assert.equal(result.status, 200)
    assert.equal(calls.at(-1)[0].return_url, `${origin}/account/billing`)
  }
  assert.equal(new Set(calls.map(([, o]) => o.idempotencyKey)).size, 3)
})
