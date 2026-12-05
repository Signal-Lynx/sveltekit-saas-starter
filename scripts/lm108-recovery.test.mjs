import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import {
  sandboxRecoveryEnabled,
  parseRecoveryReceipt,
  recoveryMessages,
  licenseDiagnosticLines,
} from "../src/lib/lm108-recovery.ts"
import { parseEntitlementArray } from "../src/lib/server/entitlement-policy.ts"
import { checkLmDeployment } from "./check-lm-deployment.mjs"
const target = "https://lm108-sandbox.example.invalid"
const key = "sk_test_synthetic"
const pending = {
  status: "pending",
  claimed_count: 1,
  resources_queued: 2,
  resources_unconfirmed: 0,
  scope_incomplete: false,
  ownership_conflict: false,
}
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8")
const messages = (v) => recoveryMessages(parseRecoveryReceipt(v)).join(" ")
test("optional recovery off by default, including LM107 and live Stripe", () => {
  assert.equal(sandboxRecoveryEnabled(undefined, target, key), false)
  assert.equal(sandboxRecoveryEnabled("", target, key), false)
  assert.equal(
    sandboxRecoveryEnabled(target, target, "sk_live_synthetic"),
    false,
  )
  assert.equal(sandboxRecoveryEnabled(target, undefined, key), false)
  assert.equal(sandboxRecoveryEnabled(target, target, undefined), false)
})
test("only explicitly selected matching secure sandbox enabled", () => {
  assert.equal(sandboxRecoveryEnabled(target + "/", target, key), true)
  for (const u of [
    target + "/different",
    target + "?x=1",
    target + "#hash",
    "http://lm108-sandbox.example.invalid",
    "https://user:pass@lm108-sandbox.example.invalid",
    "invalid",
  ])
    assert.equal(sandboxRecoveryEnabled(u, target, key), false)
})
test("Confirmed local count independent of pending provider resources", () => {
  assert.match(messages(pending), /1 existing license\(s\) linked/)
  assert.match(messages(pending), /2 purchase resource\(s\) queued/)
  assert.match(messages(pending), /pending, not completed/)
})
test("local count remains truthful under partial, no-match and ownership outcomes", () => {
  for (const status of [
    "temporarily_unavailable",
    "ownership_conflict",
    "no_matching_purchase",
  ]) {
    const r = {
      ...pending,
      status,
      resources_queued: 0,
      ownership_conflict: status === "ownership_conflict",
      scope_incomplete: status === "temporarily_unavailable",
    }
    assert.equal(parseRecoveryReceipt(r).status, status)
    assert.match(messages(r), /1 existing license\(s\) linked/)
    assert.doesNotMatch(
      messages(r),
      /not paid|no purchase exists|recovery completed/i,
    )
  }
})
test("unconfirmed admission and scope incomplete are independently displayed", () => {
  const r = {
    ...pending,
    resources_unconfirmed: 3,
    scope_incomplete: true,
    ownership_conflict: true,
  }
  const msg = messages(r)
  assert.match(msg, /3 purchase resource\(s\) could not be confirmed as queued/)
  assert.match(msg, /Some purchase information could not be checked/)
  assert.match(msg, /association needs review/)
  assert.match(msg, /2 purchase resource\(s\) queued/)
})
test("bad or missing optional result never fabricates completion or a count", () => {
  for (const v of [
    null,
    [],
    "ok",
    {},
    { ...pending, status: "completed", claimed_count: null },
    { ...pending, resources_queued: 0, claimed_count: -1 },
    { ...pending, resources_queued: "2", claimed_count: "1" },
  ]) {
    const r = parseRecoveryReceipt(v)
    assert.equal(r.status, "temporarily_unavailable")
    assert.equal(r.claimed_count, null)
    assert.doesNotMatch(messages(v), /queued for review|linked to your account/)
  }
})
test("no match means additional scoped resources only, not payment denial", () => {
  const r = {
    ...pending,
    status: "no_matching_purchase",
    claimed_count: 0,
    resources_queued: 0,
  }
  assert.equal(parseRecoveryReceipt(r).status, "no_matching_purchase")
  assert.match(
    messages(r),
    /No additional purchase resources.*searched account scope/,
  )
  assert.equal(
    parseRecoveryReceipt({ ...r, scope_incomplete: true }).status,
    "temporarily_unavailable",
  )
  assert.equal(
    parseRecoveryReceipt({ ...r, resources_unconfirmed: 1 }).status,
    "temporarily_unavailable",
  )
})
test("legacy LM107 license has no new diagnostic UI", () => {
  assert.deepEqual(
    licenseDiagnosticLines({
      product_identifier: "engine",
      status: "active",
      quantity: 3,
    }),
    [],
  )
})
test("License diagnostics distinguish zero, unknown, and historical observation", () => {
  const lines = licenseDiagnosticLines({
    product_identifier: "engine",
    tier_identifier: "tier",
    active_activation_count: 0,
    seat_allowance: 3,
    available_seats: null,
    numeric_tier_level: 2,
    association_status: "claimed",
    reconciliation_status: "subscription_observed",
    last_successful_reconciliation_at: null,
    updated_at: "2026-12-04T00:00:00Z",
  })
  assert.ok(lines.includes("Active activations: 0"))
  assert.ok(lines.includes("Available seats: Unavailable"))
  assert.ok(lines.includes("Seat allowance: 3"))
  assert.ok(lines.includes("Tier level: 2"))
  assert.ok(lines.includes("Account association: Linked"))
  assert.ok(lines.some((l) => l.includes("not a completion receipt")))
  assert.ok(lines.every((l) => !l.includes("2026-12-04")))
})
test("diagnostic corruption cannot change original entitlement status", () => {
  const raw = [
    {
      license_key: "synthetic",
      status: "blocked",
      product_identifier: "engine",
      active_activation_count: "not a number",
      available_seats: -1,
      license_category: "promotional",
    },
  ]
  const [r] = parseEntitlementArray(JSON.stringify(raw))
  assert.equal(r.status, "blocked")
  assert.ok(
    licenseDiagnosticLines(r).includes("Active activations: Unavailable"),
  )
  assert.ok(licenseDiagnosticLines(r).includes("Available seats: Unavailable"))
})
test("deployment preflight rejects recovery targeting LM107 or a different sandbox", () => {
  const live = "https://live-lm.example.invalid"
  const db = "https://sandbox-db.example.invalid"
  const liveDb = "https://live-db.example.invalid"
  const env = {
    PRIVATE_LICENSE_MANAGER_URL: target,
    PRIVATE_SUPABASE_URL: db,
    PRIVATE_LICENSE_MANAGER_API_KEY: "synthetic",
    PRIVATE_SUPABASE_SERVICE_ROLE: "synthetic",
    PRIVATE_STRIPE_API_KEY: key,
    PRIVATE_LM108_RECONCILE_SANDBOX_URL: target,
  }
  assert.deepEqual(
    checkLmDeployment(env, "lm108-sandbox", target, db, live, liveDb),
    [],
  )
  assert.match(
    checkLmDeployment(env, "lm107-test", target, db, live, liveDb).join(),
    /Optional LM108 recovery/,
  )
  assert.match(
    checkLmDeployment(
      { ...env, PRIVATE_LM108_RECONCILE_SANDBOX_URL: live },
      "lm108-sandbox",
      target,
      db,
      live,
      liveDb,
    ).join(),
    /Optional LM108 recovery/,
  )
})
test("server derives optional request only from verified session; no browser or job polling", () => {
  const s = read("src/lib/server/customer-reconcile.ts")
  assert.match(s, /user\.email !== locals\.verifiedClaimEmail/)
  assert.match(
    s,
    /JSON\.stringify\(\s*\{\s*supabase_user_id:\s*user\.id,\s*email:\s*user\.email,?\s*\}\s*,?\s*\)/,
  )
  assert.match(s, /"X-Internal-API-Key": key/)
  assert.match(s, /nativeLmRequest\(/)
  assert.match(s, /syncCustomerClaim\(locals, cookies, url, true\)/)
  assert.doesNotMatch(s, /formData|setInterval|setTimeout/)
  assert.doesNotMatch(
    read("src/routes/(admin)/account/+layout.server.ts"),
    /optionalCustomerReconciliation|\/users\/reconcile/,
  )
})
test("manual action returns actual receipt messages and retains LM107 fallback; no URL receipt", () => {
  for (const p of ["", "downloads/"]) {
    const s = read("src/routes/(admin)/account/(menu)/" + p + "+page.server.ts")
    const ui = read("src/routes/(admin)/account/(menu)/" + p + "+page.svelte")
    assert.match(s, /if \(recovery !== null\) return \{ recovery \}/)
    assert.match(s, /syncCustomerClaim\(locals, cookies, url, true\)/)
    assert.match(ui, /form\?\.recovery/)
    assert.match(ui, /\{#each form\.recovery as message\}/)
    assert.doesNotMatch(ui, /\/users\/reconcile|setInterval/)
  }
})
