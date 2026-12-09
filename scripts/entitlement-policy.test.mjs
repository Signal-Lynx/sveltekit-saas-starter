import test from "node:test"
import assert from "node:assert/strict"
import {
  createProductResolver,
  parseEntitlementArray,
} from "../src/lib/server/entitlement-policy.ts"
import { portalIdempotencyKey } from "../src/lib/server/billing-idempotency.ts"
const relay = {
  id: "engine",
  stripe_product_id: "prod_relay",
  stripe_price_id: "price_shared",
}
const shield = {
  id: "script",
  stripe_product_id: "prod_shield_old",
  stripe_price_id: "price_shared",
}
const shieldLegacy = {
  id: "script",
  stripe_product_id: "prod_shield_legacy",
  stripe_price_id: "price_legacy",
}
const vector = { id: "sim-driver-awareness", stripe_product_id: "prod_vector" }
const resolve = createProductResolver([relay, shield, shieldLegacy, vector])
const valid = {
  license_key: "test",
  status: "active",
  product_identifier: "engine",
  tier_identifier: null,
}
for (const [name, fn] of [
  ["internal identifier", () => assert.equal(resolve("engine"), relay)],
  [
    "legacy Shield product id",
    () => assert.equal(resolve("prod_shield_legacy"), shieldLegacy),
  ],
  [
    "existing Shield buyer product id",
    () => assert.equal(resolve("prod_shield_old"), shield),
  ],
  [
    "shared checkout price retains relay first",
    () => assert.equal(resolve("price_shared"), relay),
  ],
  [
    "product identifier overrides tier",
    () => assert.equal(resolve("prod_shield_old", "engine"), shield),
  ],
  [
    "unknown primary retains existing exact tier fallback",
    () => assert.equal(resolve("unknown", "engine"), relay),
  ],
  ["Vector is not Relay", () => assert.equal(resolve("prod_vector"), vector)],
  [
    "no broad product name matching",
    () => assert.equal(resolve("Lynx Forge"), undefined),
  ],
  [
    "missing or malformed identifiers do not throw",
    () => assert.equal(resolve(7, null), undefined),
  ],
  [
    "preserve normalized legacy identifiers",
    () => assert.equal(resolve(" ENGINE "), relay),
  ],
  [
    "explicit empty array is legitimate",
    () => assert.deepEqual(parseEntitlementArray("[]"), []),
  ],
  [
    "known LM response retained",
    () =>
      assert.deepEqual(parseEntitlementArray(JSON.stringify([valid])), [valid]),
  ],
  [
    "additive fields and future statuses retained for existing status policy",
    () => {
      const row = { ...valid, status: "future", other: true }
      assert.deepEqual(parseEntitlementArray(JSON.stringify([row])), [row])
    },
  ],
  [
    "empty body cannot mean no licenses",
    () => assert.throws(() => parseEntitlementArray("")),
  ],
  [
    "object envelope not mistaken for array",
    () => assert.throws(() => parseEntitlementArray("{}")),
  ],
  [
    "null row is rejected",
    () => assert.throws(() => parseEntitlementArray("[null]")),
  ],
  [
    "invalid identifier rejected",
    () =>
      assert.throws(() =>
        parseEntitlementArray(
          JSON.stringify([{ ...valid, product_identifier: 123 }]),
        ),
      ),
  ],
  [
    "missing license identity rejected",
    () =>
      assert.throws(() =>
        parseEntitlementArray(JSON.stringify([{ status: "active" }])),
      ),
  ],
  [
    "different users cannot share client idempotency keys",
    () =>
      assert.notEqual(
        portalIdempotencyKey("a", "cus_a", "same"),
        portalIdempotencyKey("b", "cus_b", "same"),
      ),
  ],
  [
    "changed customer mapping cannot reuse old portal key",
    () =>
      assert.notEqual(
        portalIdempotencyKey("a", "cus_a", "same"),
        portalIdempotencyKey("a", "cus_b", "same"),
      ),
  ],
  [
    "same caller and customer retry dedupes",
    () =>
      assert.equal(
        portalIdempotencyKey("a", "cus_a", "same", 0),
        portalIdempotencyKey("a", "cus_a", "same", 999999),
      ),
  ],
  [
    "automatic short retry bucket preserved",
    () =>
      assert.equal(
        portalIdempotencyKey("a", "cus_a", null, 1),
        portalIdempotencyKey("a", "cus_a", null, 14999),
      ),
  ],
  [
    "next bucket permits a new operation",
    () =>
      assert.notEqual(
        portalIdempotencyKey("a", "cus_a", null, 14999),
        portalIdempotencyKey("a", "cus_a", null, 15000),
      ),
  ],
  [
    "long raw header does not become Stripe key",
    () =>
      assert.match(
        portalIdempotencyKey("a", "cus_a", "a".repeat(10000)),
        /^bp:[a-f0-9]{64}$/,
      ),
  ],
  [
    "client key cannot collide with generated bucket",
    () =>
      assert.notEqual(
        portalIdempotencyKey("a", "cus_a", "0", 0),
        portalIdempotencyKey("a", "cus_a", null, 0),
      ),
  ],
])
  test(name, fn)

test("one malformed entitlement cannot suppress a valid unrelated grant", () => {
  const bad = { ...valid, product_identifier: 123 }
  assert.deepEqual(parseEntitlementArray(JSON.stringify([bad, null, valid])), [
    valid,
  ])
})
test("invalid optional metadata cannot suppress a valid grant", () => {
  assert.deepEqual(
    parseEntitlementArray(
      JSON.stringify([{ ...valid, renews_at: 123, product_display_name: {} }]),
    ),
    [{ ...valid, renews_at: null, product_display_name: null }],
  )
})
test("malformed rows never manufacture ownership", () => {
  const blocked = { ...valid, status: "blocked" }
  assert.deepEqual(
    parseEntitlementArray(JSON.stringify([{ status: "active" }, blocked])),
    [blocked],
  )
})

test("portal idempotency isolates return origin when sessions are host-only", () => {
  const create = (origin) =>
    portalIdempotencyKey("a", "cus_a", "same", 0, `${origin}/account/billing`)
  assert.equal(
    create("https://www.fixture.invalid"),
    create("https://www.fixture.invalid"),
  )
  assert.notEqual(
    create("https://www.fixture.invalid"),
    create("https://fixture.invalid"),
  )
})
