import { test } from "node:test"
import assert from "node:assert/strict"
import { inspectLockSources } from "./check-lock-sources.mjs"

const parent = "node_modules/parent"
const child = `${parent}/node_modules/@scope/child`
function fixture() {
  return {
    lockfileVersion: 3,
    packages: {
      "": {},
      [parent]: {
        resolved: "https://registry.npmjs.org/parent/-/parent-1.0.0.tgz",
        integrity: "sha512-example",
        bundleDependencies: ["@scope/child"],
      },
      [child]: { inBundle: true, version: "1.0.0" },
    },
  }
}
const check = (lock) => inspectLockSources(lock).unexpected

test("declared bundled child covered by registry parent is accepted", () => {
  assert.deepEqual(inspectLockSources(fixture()), {
    unexpected: [],
    bundled: [{ path: child, parent }],
  })
})
test("ordinary registry package accepted", () => {
  const lock = fixture()
  delete lock.packages[child]
  assert.deepEqual(check(lock), [])
})
test("independent package without integrity rejected", () => {
  const lock = fixture()
  delete lock.packages[child].inBundle
  assert.deepEqual(check(lock), [child])
})
test("unlisted bundled child rejected", () => {
  const lock = fixture()
  lock.packages[parent].bundleDependencies = []
  assert.deepEqual(check(lock), [child])
})
test("missing bundle parent rejected", () => {
  const lock = fixture()
  delete lock.packages[parent]
  assert.deepEqual(check(lock), [child])
})
test("missing parent integrity rejects parent and child", () => {
  const lock = fixture()
  delete lock.packages[parent].integrity
  assert.deepEqual(check(lock), [parent, child])
})
test("non-registry parent rejects parent and child", () => {
  const lock = fixture()
  lock.packages[parent].resolved = "https://example.invalid/parent.tgz"
  assert.deepEqual(check(lock), [parent, child])
})
test("bundled marker cannot exempt an external source", () => {
  const lock = fixture()
  lock.packages[child].resolved = "file:../child"
  assert.deepEqual(check(lock), [child])
})
test("bundled marker cannot exempt a link or root dependency", () => {
  const lock = fixture()
  lock.packages[child].link = true
  lock.packages["node_modules/fake"] = { inBundle: true, version: "1.0.0" }
  assert.deepEqual(check(lock), [child, "node_modules/fake"])
})
test("invalid lock schema rejected", () => {
  assert.equal(check({}).length, 1)
})
