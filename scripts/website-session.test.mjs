import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { stripTypeScriptTypes } from "node:module"
import * as session from "../src/lib/server/website-session.ts"

const key = "ab".repeat(32)
const user = {
  id: "fixture-user",
  email: "user@fixture.invalid",
  email_confirmed_at: "confirmed",
}
const id = "11111111-2222-4333-8444-555555555555"
const identity = { userId: user.id, sessionId: id }
const token = `header.${Buffer.from(JSON.stringify({ sub: user.id, session_id: id })).toString("base64url")}.signature`
const providerSession = { access_token: token, user }
const host = "www.example.test"
const now = Date.now()
const receipt = (age = 0, h = host) =>
  session.issueActivity(key, identity, h, now - age * 1000)

test("inactivity receipt is bound to session, verified user, host, key and signature", () => {
  const value = receipt()
  assert.ok(session.activityValid(value, key, identity, host, false, now))
  for (const [k, i, h] of [
    ["cd".repeat(32), identity, host],
    [key, { ...identity, userId: "other" }, host],
    [key, { ...identity, sessionId: "other" }, host],
    [key, identity, "admin.example.test"],
  ]) {
    assert.equal(session.activityValid(value, k, i, h, false, now), false)
  }
  assert.equal(
    session.activityValid(
      value.slice(0, -1) + (value.endsWith("a") ? "b" : "a"),
      key,
      identity,
      host,
      false,
      now,
    ),
    false,
  )
  assert.equal(
    session.activityValid(undefined, key, identity, host, false, now),
    false,
  )
  assert.equal(
    session.activityValid(receipt(-31), key, identity, host, false, now),
    false,
  )
})
test("customer six hours and admin four hours expire at exact boundaries", () => {
  for (const [admin, seconds] of [
    [false, 21600],
    [true, 14400],
  ]) {
    assert.ok(
      session.activityValid(
        receipt(seconds - 1),
        key,
        identity,
        host,
        admin,
        now,
      ),
    )
    assert.equal(
      session.activityValid(receipt(seconds), key, identity, host, admin, now),
      false,
    )
  }
})
test("invalid configuration cannot issue an inactivity receipt", () => {
  for (const k of [undefined, "short", "g".repeat(64)])
    assert.equal(session.issueActivity(k, identity, host), null)
})
test("token identity is only accepted for matching verified user and session id", () => {
  assert.deepEqual(session.websiteIdentity(token, user.id), identity)
  assert.equal(session.websiteIdentity(token, "different"), null)
  for (const t of [
    "",
    "a.b.c",
    `a.${Buffer.from(JSON.stringify({ sub: user.id })).toString("base64url")}.b`,
  ])
    assert.equal(session.websiteIdentity(t, user.id), null)
})
test("secure cookies use host-only prefix, HTTP localhost can operate normally", () => {
  assert.deepEqual(session.websiteCookieNames(true), {
    auth: "__Host-sl-v2-auth",
    activity: "__Host-sl-v2-activity",
  })
  assert.deepEqual(session.websiteCookieNames(false), {
    auth: "sl-v2-auth",
    activity: "sl-v2-activity",
  })
  const n = session.websiteCookieNames(true).auth
  for (const value of [n, `${n}.0`, `${n}.12`])
    assert.ok(session.isAuthSessionCookie(value, n))
  for (const value of [
    `${n}-code-verifier`,
    `${n}.foo`,
    "sb-legacy-auth-token",
  ])
    assert.equal(session.isAuthSessionCookie(value, n), false)
})
test("background telemetry, prefetch and static assets do not extend activity", () => {
  for (const [path, route, method, prefetch] of [
    ["/api/report-error", "/api/report-error", "POST", false],
    ["/search/api.json", "/search/api.json", "GET", false],
    ["/account", "/account", "GET", true],
    ["/account", "/account", "HEAD", false],
    ["/_app/x", null, "GET", false],
    ["/.well-known/x", "/x", "GET", false],
  ])
    assert.equal(session.countsAsActivity(path, route, method, prefetch), false)
  assert.ok(session.countsAsActivity("/account", "/account", "GET", false))
  assert.ok(
    session.countsAsActivity(
      "/account/subscribe/x",
      "/account/subscribe/[slug]",
      "POST",
      false,
    ),
  )
})

// Execute the exact production hook body with a provider and cookie-jar double.
const source = readFileSync(
  new URL("../src/hooks.server.ts", import.meta.url),
  "utf8",
)
const body = source
  .split("const supabase: Handle = ")[1]
  .split("// -------------------------------\n// 4) CSRF")[0]
const hookFactory = new Function(
  "createServerClient",
  "env",
  "dev",
  "ADMIN_HOST",
  "ROOT_DOMAIN",
  "ROOT_DOMAIN_COOKIE",
  "adminSurface",
  ...Object.keys(session),
  `return ${stripTypeScriptTypes(body)}`,
)
async function fixture({
  age = 0,
  marker = true,
  auth = true,
  hostname = host,
  path = "/account",
  providerError = null,
  signOutError = false,
  legacy = false,
  verifier = false,
  keyValue = key,
  prefetch = false,
  invalidIdentity = false,
} = {}) {
  const names = session.websiteCookieNames(true)
  const jar = new Map()
  if (auth) jar.set(names.auth, "fixture-session")
  if (marker) jar.set(names.activity, receipt(age, hostname))
  if (legacy) jar.set("sb-fixture-auth-token", "legacy-session")
  if (verifier) jar.set(`${names.auth}-code-verifier`, "fixture-verifier")
  const calls = [],
    writes = [],
    clients = []
  const cookies = {
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    get: (name) => jar.get(name),
    set: (name, value, options) => {
      writes.push({ name, value, options })
      jar.set(name, value)
    },
    delete: (name, options) => {
      writes.push({ name, value: null, options })
      jar.delete(name)
    },
  }
  const createServerClient = (_url, _key, options) => {
    const client = {
      options,
      auth: {
        getUser: async () => {
          calls.push("getUser")
          return providerError
            ? { data: { user: null }, error: providerError }
            : { data: { user }, error: null }
        },
        getSession: async () => ({
          data: {
            session: invalidIdentity
              ? { ...providerSession, access_token: "invalid" }
              : providerSession,
          },
          error: null,
        }),
        signOut: async (opts) => {
          calls.push(["signOut", opts])
          cookies.delete(`${names.auth}-code-verifier`, {})
          if (signOutError) throw new Error("fixture offline")
        },
        mfa: {
          getAuthenticatorAssuranceLevel: async () => ({
            data: { currentAuthenticationMethods: [{ method: "password" }] },
          }),
        },
      },
    }
    clients.push(client)
    return client
  }
  const event = {
    url: new URL(`https://${hostname}${path}`),
    route: { id: path.split("?")[0] },
    request: new Request(`https://${hostname}${path}`, {
      headers: prefetch ? { purpose: "prefetch" } : {},
    }),
    cookies,
    locals: {},
  }
  const hook = hookFactory(
    createServerClient,
    {
      PRIVATE_SUPABASE_URL: "https://fixture.supabase.co",
      PRIVATE_SUPABASE_ANON_KEY: "fixture",
      PRIVATE_ACCESS_GRANT_KEY: keyValue,
    },
    false,
    "admin.example.test",
    "example.test",
    ".example.test",
    () => null,
    ...Object.values(session),
  )
  await hook({ event, resolve: async () => new Response("fixture") })
  return { event, jar, writes, calls, clients, names }
}
test("valid session extends activity and verified email; cookies stay host-only", async () => {
  const { event, writes, names, clients } = await fixture({ age: 100 })
  assert.equal(event.locals.user.id, user.id)
  assert.equal(event.locals.verifiedClaimEmail, user.email)
  assert.equal((await event.locals.safeGetSession()).user.id, user.id)
  const activity = writes.find((w) => w.name === names.activity)
  assert.ok(activity.value)
  assert.equal(activity.options.httpOnly, true)
  assert.equal(activity.options.secure, true)
  assert.equal(activity.options.sameSite, "lax")
  assert.equal(activity.options.domain, undefined)
  clients[0].options.cookies.setAll([
    {
      name: names.auth,
      value: "refreshed",
      options: {
        domain: ".example.test",
        httpOnly: false,
        secure: false,
        sameSite: "none",
        path: "/other",
      },
    },
  ])
  const write = writes.at(-1)
  assert.equal(write.options.domain, undefined)
  assert.equal(write.options.httpOnly, true)
  assert.equal(write.options.secure, true)
  assert.equal(write.options.path, "/")
})
test("missing/expired receipts and mismatched tokens cannot bootstrap sessions", async () => {
  for (const opts of [
    { marker: false },
    { age: 21600 },
    { hostname: "admin.example.test", age: 14400 },
    { invalidIdentity: true },
  ]) {
    const { event, jar, calls, names, clients } = await fixture(opts)
    assert.equal(event.locals.user, null)
    assert.equal((await event.locals.safeGetSession()).user, null)
    assert.equal(jar.has(names.auth), false)
    assert.equal(jar.has(names.activity), false)
    assert.deepEqual(calls.at(-1), ["signOut", { scope: "local" }])
    assert.equal(clients.length, 2)
  }
})
test("expired session is locally cleared even during provider logout failure", async () => {
  const { event, jar, names, calls } = await fixture({
    age: 21600,
    signOutError: true,
    verifier: true,
  })
  assert.equal(event.locals.user, null)
  assert.equal(event.locals.authCookiesChanged, true)
  assert.equal(jar.has(names.auth), false)
  assert.equal(jar.has(names.activity), false)
  assert.equal(jar.get(`${names.auth}-code-verifier`), "fixture-verifier")
  assert.deepEqual(calls.at(-1), ["signOut", { scope: "local" }])
})
test("old cookie is retired without automatic authentication; new login starts receipt", async () => {
  const { event, writes, calls, names } = await fixture({
    auth: false,
    marker: false,
    legacy: true,
  })
  assert.equal(event.locals.user, null)
  assert.deepEqual(calls, [])
  assert.ok(
    writes.some(
      (w) =>
        w.name === "sb-fixture-auth-token" &&
        w.options.domain === ".example.test",
    ),
  )
  assert.ok(event.locals.startWebsiteSession(providerSession))
  assert.ok(
    session.activityValid(
      event.cookies.get(names.activity),
      key,
      identity,
      host,
      false,
    ),
  )
})
test("expired previous session cannot consume pending PKCE callback verifier", async () => {
  const { event, jar, names, calls } = await fixture({
    age: 21600,
    path: "/auth/callback?code=fixture",
    verifier: true,
  })
  assert.deepEqual(calls, [])
  assert.equal(event.locals.user, null)
  assert.equal(jar.get(`${names.auth}-code-verifier`), "fixture-verifier")
  assert.ok(event.locals.startWebsiteSession(providerSession))
})
test("transient auth outage preserves cookies but never grants website authority", async () => {
  const { event, jar, names, calls } = await fixture({
    providerError: { code: "network_error" },
  })
  assert.equal(event.locals.user, null)
  assert.equal((await event.locals.safeGetSession()).user, null)
  assert.ok(jar.has(names.auth))
  assert.ok(jar.has(names.activity))
  assert.deepEqual(calls, ["getUser"])
})
test("provider rejected refresh clears local state; prefetch does not renew", async () => {
  const rejected = await fixture({
    providerError: { code: "refresh_token_not_found" },
  })
  assert.equal(rejected.jar.has(rejected.names.auth), false)
  const prefetch = await fixture({ age: 100, prefetch: true })
  assert.equal(prefetch.event.locals.user.id, user.id)
  assert.deepEqual(prefetch.writes, [])
})
test("logout clears browser session locally, and missing signing key cannot grant receipt", async () => {
  const f = await fixture({ signOutError: true })
  await f.event.locals.endWebsiteSession()
  assert.equal(f.jar.has(f.names.auth), false)
  assert.equal(f.jar.has(f.names.activity), false)
  const bad = await fixture({ auth: false, marker: false, keyValue: "bad" })
  assert.equal(bad.event.locals.startWebsiteSession(providerSession), false)
})

// Exercise the actual domain guard: admin auth plumbing is still reachable,
// but recovery/signup begins on the customer host and never forwards a POST.
const guardSource = source
  .split("const adminDomainGuard: Handle = ")[1]
  .split("// -------------------------------\n// 1) Per-request")[0]
const guardFactory = new Function(
  "dev",
  "building",
  "adminSurface",
  "ADMIN_HOST",
  "MAIN_HOST",
  "redirect",
  `return ${stripTypeScriptTypes(guardSource)}`,
)
const redirect = (status, location) => {
  throw Object.assign(new Error("redirect"), { status, location })
}
const guard = guardFactory(
  false,
  false,
  (path) => (path.startsWith("/admin") ? "ui" : null),
  "admin.example.test",
  host,
  redirect,
)
const guardEvent = (hostname, path, method = "GET") => ({
  url: new URL(`https://${hostname}${path}`),
  request: new Request(`https://${hostname}${path}`, { method }),
  route: { id: null },
})
test("admin recovery and signup route to customer site without forwarding credentials", async () => {
  for (const path of ["/login/forgot_password", "/login/sign_up"])
    for (const method of ["GET", "POST"]) {
      await assert.rejects(
        guard({
          event: guardEvent("admin.example.test", path, method),
          resolve: () => {
            throw new Error("must redirect")
          },
        }),
        (e) => e.status === 303 && e.location === `https://${host}${path}`,
      )
    }
})
test("admin sign-in and local sign-out stay on admin host; direct Vercel admin denied", async () => {
  for (const [path, method] of [
    ["/login/sign_in", "POST"],
    ["/auth/callback", "GET"],
    ["/account/sign_out", "POST"],
    ["/admin", "GET"],
  ]) {
    assert.equal(
      await (
        await guard({
          event: guardEvent("admin.example.test", path, method),
          resolve: async () => new Response("ok"),
        })
      ).text(),
      "ok",
    )
  }
  assert.equal(
    (
      await guard({
        event: guardEvent("test.vercel.app", "/admin"),
        resolve: () => {
          throw new Error("must deny")
        },
      })
    ).status,
    404,
  )
})

// Derive domains from the actual public template configuration, never from the
// request Host header.
const domainSource = readFileSync(
  new URL("../src/lib/server/domain-config.ts", import.meta.url),
  "utf8",
)
const domainFactory = new Function(
  "publicEnv",
  domainSource
    .replace(/^import[^\n]*\n/, "")
    .replace("export const getDomainConfig", "const getDomainConfig") +
    "\nreturn getDomainConfig()",
)
test("template derives customer/admin hosts and legacy cookie domain from configured website URL", () => {
  for (const base of ["https://www.example.test", "https://example.test"]) {
    const result = domainFactory({ PUBLIC_WEBSITE_BASE_URL: base })
    assert.equal(result.MAIN_HOST, new URL(base).hostname)
    assert.equal(result.ADMIN_HOST, "admin.example.test")
    assert.equal(result.ROOT_DOMAIN_COOKIE, ".example.test")
  }
})
