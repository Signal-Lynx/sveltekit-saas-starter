import test from "node:test"
import assert from "node:assert/strict"
import { parseEntitlementArray } from "../src/lib/server/entitlement-policy.ts"
import {
  ACTIVEISH_STATUSES,
  ENTITLEMENT_STATUSES,
  rankOfStatus,
  isLMEntitlement,
} from "../src/lib/types.ts"
import { badgeClassForStatus } from "../src/lib/ui/badge.ts"
const row = {
  license_key: "synthetic-key",
  status: "developer",
  product_identifier: "engine",
  renews_at: null,
  trial_ends_at: null,
}
const parse = (r) => parseEntitlementArray(JSON.stringify([r]))[0]
test("LM107 legacy developer unchanged", () =>
  assert.deepEqual(parse(row), row))
test("LM108 proposed additive category preserves promotion identity", () =>
  assert.equal(
    parse({ ...row, license_category: "promotional" }).status,
    "promotional",
  ))
test("explicit promotional response supported", () =>
  assert.equal(parse({ ...row, status: "promotional" }).status, "promotional"))
test("developer category unchanged", () =>
  assert.equal(
    parse({ ...row, license_category: "developer" }).status,
    "developer",
  ))
test("missing/null/unknown category does not mislabel developer", () => {
  for (const c of [null, "future", false])
    assert.equal(parse({ ...row, license_category: c }).status, "developer")
})
for (const status of ["blocked", "inactive", "active", "trial", "future"])
  test(`category cannot change ${status} authority`, () =>
    assert.equal(
      parse({ ...row, status, license_category: "promotional" }).status,
      status,
    ))
test("promotional and developer rank and access parity", () => {
  assert.ok(ACTIVEISH_STATUSES.includes("promotional"))
  assert.equal(rankOfStatus("promotional"), rankOfStatus("developer"))
  assert.equal(
    badgeClassForStatus("promotional"),
    badgeClassForStatus("developer"),
  )
})
test("inactive and blocked remain unauthorized", () => {
  assert.ok(!ACTIVEISH_STATUSES.includes("blocked"))
  assert.ok(!ACTIVEISH_STATUSES.includes("inactive"))
})
test("explicit promotional accepted by shared type guard", () => {
  assert.ok(ENTITLEMENT_STATUSES.includes("promotional"))
  assert.ok(isLMEntitlement({ ...row, status: "promotional" }))
})
