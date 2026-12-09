import test from "node:test"
import assert from "node:assert/strict"
import {
  createRateLimiter,
  requestRateRule,
  rateLimitResponse,
} from "../src/lib/server/request-rate-limit.ts"

const rule = (pathname, method = "POST", extra = {}) =>
  requestRateRule({ pathname, method, ip: "192.0.2.4", ...extra })

test("existing auth threshold retained", () =>
  assert.equal(rule("/login/sign_in").limit, 10))
test("site gate cannot exhaust sign-in quota", () =>
  assert.notEqual(rule("/access").key, rule("/login/sign_in").key))
test("error reports cannot consume contact quota", () =>
  assert.notEqual(rule("/api/report-error").key, rule("/contact_us").key))
test("public thresholds retained", () => {
  assert.equal(rule("/api/report-error").limit, 5)
  assert.equal(rule("/contact_us").limit, 5)
})
test("authenticated user has a reasonable mutation allowance", () =>
  assert.equal(rule("/account/api", "POST", { userId: "abc" }).limit, 20))
test("anonymous account threshold retained", () =>
  assert.equal(rule("/account/api").limit, 5))
test("user and IP buckets cannot collide", () =>
  assert.notEqual(
    rule("/account/api", "POST", { userId: "ip:192.0.2.4" }).key,
    rule("/account/api").key,
  ))
test("authenticated quotas are independent of shared IP", () =>
  assert.notEqual(
    rule("/account/api", "POST", { userId: "a" }).key,
    rule("/account/api", "POST", { userId: "b" }).key,
  ))
test("unknown IP does not create global anonymous quota", () => {
  for (const ip of [null, "", "0.0.0.0", "::"])
    assert.equal(rule("/access", "POST", { ip }), null)
})
test("known user still gets own quota with missing IP", () =>
  assert.equal(
    rule("/account/api", "POST", { ip: null, userId: "a" }).key,
    "acct:/account/api:user:a",
  ))
test("account path must match segment", () =>
  assert.equal(rule("/accounting"), null))
test("logout never blocked by quota", () =>
  assert.equal(rule("/account/sign_out", "POST", { userId: "a" }), null))
test("unrelated unknown route has no account quota", () =>
  assert.equal(rule("/api/unknown"), null))
test("account navigation and checkout have no blanket local quota", () => {
  for (const path of [
    "/account",
    "/account/downloads",
    "/account/subscribe/price_example",
    "/account/purchase-success",
  ])
    assert.equal(rule(path, "GET"), null)
})
test("account writes have independent route quotas", () =>
  assert.notEqual(rule("/account/downloads").key, rule("/account/api").key))
test("sliding window expires at boundary and gives accurate retry", () => {
  let now = 1000
  const limiter = createRateLimiter({ clock: () => now })
  assert.equal(limiter.check("a", 1).allowed, true)
  now += 1001
  assert.deepEqual(limiter.check("a", 1), { allowed: false, retryAfter: 59 })
  now = 61000
  assert.equal(limiter.check("a", 1).allowed, true)
})
test("denial does not extend original window", () => {
  let now = 0
  const limiter = createRateLimiter({ clock: () => now })
  limiter.check("a", 1)
  now = 59999
  assert.equal(limiter.check("a", 1).allowed, false)
  now++
  assert.equal(limiter.check("a", 1).allowed, true)
})
test("bounded map preserves existing active quotas at capacity", () => {
  const limiter = createRateLimiter({ maxKeys: 2, clock: () => 0 })
  for (const key of ["a", "b", "c", "d"])
    assert.equal(limiter.check(key, 1).allowed, true)
  assert.equal(limiter.size, 2)
  assert.equal(limiter.check("a", 1).allowed, false)
})
test("inactive buckets removed during sweep", () => {
  let now = 0
  const limiter = createRateLimiter({ clock: () => now })
  for (const key of ["a", "b", "c"]) limiter.check(key, 1)
  now = 60000
  limiter.check("d", 1)
  assert.equal(limiter.size, 1)
})
test("capacity recovers at the next bounded sweep", () => {
  let now = 0
  const limiter = createRateLimiter({ maxKeys: 2, clock: () => now })
  limiter.check("a", 1)
  now = 59999
  limiter.check("b", 1)
  now = 60000
  assert.equal(limiter.check("c", 1).allowed, true)
  assert.equal(limiter.size, 2)
  now = 64999
  assert.equal(limiter.check("c", 1).allowed, true)
  assert.equal(limiter.check("c", 1).allowed, false)
  assert.equal(limiter.size, 2)
})
test("clock rollback does not strand quota", () => {
  let now = 200000
  const limiter = createRateLimiter({ clock: () => now })
  limiter.check("a", 1)
  now = 1000
  assert.equal(limiter.check("a", 1).allowed, true)
})
test("API response has retry metadata and JSON", async () => {
  const response = rateLimitResponse(rule("/api/report-error"), 19)
  assert.equal(response.status, 429)
  assert.equal(response.headers.get("retry-after"), "19")
  assert.match(response.headers.get("cache-control"), /no-store/)
  assert.equal((await response.json()).success, false)
})
test("enhanced action uses a serialized failure envelope", async () => {
  const request = new Request("https://fixture.invalid/access", {
    headers: { "x-sveltekit-action": "true" },
  })
  const response = rateLimitResponse(
    rule("/access"),
    60,
    request,
    JSON.stringify,
  )
  const result = await response.json()
  assert.equal(response.status, 429)
  assert.equal(result.type, "failure")
  assert.equal(result.status, 429)
  assert.equal(typeof result.data, "string")
  assert.equal(JSON.parse(result.data).error, rule("/access").message)
})
test("non-enhanced action gets a readable 429 with retry metadata", async () => {
  const response = rateLimitResponse(rule("/access"), 60)
  assert.equal(response.status, 429)
  assert.equal(response.headers.get("retry-after"), "60")
  assert.equal(await response.text(), rule("/access").message)
})
