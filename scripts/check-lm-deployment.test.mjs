import { test } from "node:test"
import assert from "node:assert/strict"
import { checkLmDeployment } from "./check-lm-deployment.mjs"

const liveLm = "https://lm.example.com"
const liveDb = "https://live-db.example.com"
const testLm = "https://test-lm.example.com"
const testDb = "https://test-db.example.com"
const base = {
  PRIVATE_LICENSE_MANAGER_URL: testLm,
  PRIVATE_LICENSE_MANAGER_API_KEY: "synthetic-secret",
  PRIVATE_SUPABASE_URL: testDb,
  PUBLIC_SUPABASE_URL: testDb,
  PRIVATE_SUPABASE_SERVICE_ROLE: "synthetic-role",
  PRIVATE_STRIPE_API_KEY: "sk_test_synthetic",
}
const check = (overrides = {}, profile = "lm108-sandbox") =>
  checkLmDeployment(
    { ...base, ...overrides },
    profile,
    testLm,
    testDb,
    liveLm,
    liveDb,
  )
test("LM108 sandbox configuration accepted structurally", () =>
  assert.deepEqual(check(), []))
test("LM107 test configuration accepted structurally", () =>
  assert.deepEqual(check({}, "lm107-test"), []))
test("LM107 production configuration accepted structurally", () =>
  assert.deepEqual(
    checkLmDeployment(
      {
        ...base,
        PRIVATE_LICENSE_MANAGER_URL: liveLm,
        PRIVATE_SUPABASE_URL: liveDb,
        PUBLIC_SUPABASE_URL: liveDb,
        PRIVATE_STRIPE_API_KEY: "sk_live_synthetic",
      },
      "lm107-production",
      liveLm,
      liveDb,
    ),
    [],
  ))
test("LM108 production remains on hold", () =>
  assert.match(check({}, "lm108-production").join(), /Unsupported profile/))
test("LM origin collision rejected even when path differs", () =>
  assert.match(
    check({ PRIVATE_LICENSE_MANAGER_URL: liveLm + "/sandbox" }).join(),
    /shares production origin/,
  ))
test("Supabase production origin collision rejected", () =>
  assert.match(
    check({ PRIVATE_SUPABASE_URL: liveDb }).join(),
    /shares production origin/,
  ))
test("endpoint mismatch rejected", () =>
  assert.match(
    check({ PRIVATE_LICENSE_MANAGER_URL: "https://other.example.com" }).join(),
    /does not match/,
  ))
test("public and private Supabase mismatch rejected", () =>
  assert.match(
    check({ PUBLIC_SUPABASE_URL: liveDb }).join(),
    /endpoints differ/,
  ))
test("live Stripe key rejected in sandbox", () =>
  assert.match(
    check({ PRIVATE_STRIPE_API_KEY: "sk_live_synthetic" }).join(),
    /Stripe key mode/,
  ))
test("partial Cloudflare credential pair rejected", () =>
  assert.match(
    check({ PRIVATE_CF_ACCESS_CLIENT_ID: "id" }).join(),
    /Incomplete Cloudflare/,
  ))
test("missing LM key rejected without secret output", () =>
  assert.match(
    check({ PRIVATE_LICENSE_MANAGER_API_KEY: "" }).join(),
    /Missing LM API key/,
  ))
test("invalid secret-bearing URL rejected without echo", () => {
  const out = check({
    PRIVATE_LICENSE_MANAGER_URL: "https://user:sensitive@test-lm.example.com",
  }).join()
  assert.match(out, /without credentials/)
  assert.doesNotMatch(out, /sensitive/)
})
test("missing production reference fails test preflight", () =>
  assert.match(
    checkLmDeployment(base, "lm108-sandbox", testLm, testDb).join(),
    /Reference production/,
  ))
test("trailing slash normalization", () =>
  assert.deepEqual(check({ PRIVATE_LICENSE_MANAGER_URL: testLm + "/" }), []))
