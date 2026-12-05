import test from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import {
  nextResetTimestamp,
  nextResetFromResponse,
} from "../src/lib/reset-telemetry.ts"
const root = new URL("../", import.meta.url)
const exists = (path) => existsSync(new URL(path, root))
const read = (path) => readFileSync(new URL(path, root), "utf8")
test("website webhook receiver and C2 schema upgrade retired, original schema retained", () => {
  for (const path of [
    "src/routes/api/stripe/app-events/+server.ts",
    "src/lib/server/stripe-webhook-recovery.ts",
    "supabase/migrations/20261204000000_stripe_webhook_recovery.sql",
  ])
    assert.equal(exists(path), false, path)
  assert.ok(exists("supabase/migrations/20240801000000_initial_schema.sql"))
  assert.doesNotMatch(read("src/hooks.server.ts"), /isStripeWebhookDelivery/)
})
test("website no longer requires a Stripe signing secret", () => {
  for (const path of [
    "src/env.ts",
    "src/lib/server/env.ts",
    ".env.example",
    "scripts/check-lm-deployment.mjs",
    ".github/workflows/build-check.yml",
    ".github/workflows/run-tests.yml",
  ])
    assert.doesNotMatch(read(path), /PRIVATE_STRIPE_WEBHOOK_SECRET/, path)
})
test("admin stubs removed, real entitlement retrieval and bulk reset retained", () => {
  const helper = read("src/lib/server/admin/customers.ts")
  const actions = read(
    "src/routes/(internal)/admin/customers/[id]/+page.server.ts",
  )
  assert.doesNotMatch(
    helper,
    /function (listLicensesForUser|issueLicense|revokeLicense|resyncLicenses|resetMachineId)\(/,
  )
  assert.doesNotMatch(actions, /license_(issue|revoke|resync):/)
  assert.match(helper, /getUserSubscriptionState\(/)
  assert.match(
    helper,
    /\/api\/v1\/internal\/licenses\/reset-activations-by-user-id/,
  )
  assert.match(actions, /await resetAllMachineIdsForUser\(userId\)/)
})
const stamp = "2026-12-30T00:00:00Z"
const alias = "2026-12-31T00:00:00Z"
const now = Date.parse("2026-12-04T00:00:00Z")
test("canonical reset timestamp wins over alias and TTL", () =>
  assert.equal(
    nextResetFromResponse(
      {
        next_allowed_reset_at: stamp,
        next_reset_at: alias,
        reset_cooldown_seconds: 0,
      },
      now,
    ),
    stamp,
  ))
test("alias accepted when canonical field absent or unavailable", () => {
  for (const v of [undefined, null, "bad"])
    assert.equal(
      nextResetTimestamp({ next_allowed_reset_at: v, next_reset_at: alias }),
      alias,
    )
})
test("null or missing telemetry never invents eligibility", () => {
  for (const v of [null, {}, { reset_cooldown_seconds: null }])
    assert.equal(nextResetFromResponse(v, now), null)
})
test("zero and remaining seconds are interpreted only on fresh response", () => {
  assert.equal(
    nextResetFromResponse({ reset_cooldown_seconds: 0 }, now),
    new Date(now).toISOString(),
  )
  assert.equal(
    nextResetFromResponse({ reset_cooldown_seconds: 60 }, now),
    new Date(now + 60000).toISOString(),
  )
  assert.equal(nextResetTimestamp({ reset_cooldown_seconds: 60 }), null)
})
test("legacy retry seconds preserved; invalid relative telemetry ignored", () => {
  assert.equal(
    nextResetFromResponse({ retry_after_seconds: 60 }, now),
    new Date(now + 60000).toISOString(),
  )
  for (const x of [-1, NaN, Infinity, 1e99, "5"])
    assert.equal(
      nextResetFromResponse({ reset_cooldown_seconds: x }, now),
      null,
    )
})
test("display cooldown never independently disables reset submission", () => {
  const page = read(
    "src/routes/(admin)/account/(menu)/reset-machine-id/+page.svelte",
  )
  assert.match(page, /disabled=\{busy\[e\.license_key\]\}/)
  assert.doesNotMatch(page, /disabled=\{busy\[e\.license_key\] \|\|/)
})
