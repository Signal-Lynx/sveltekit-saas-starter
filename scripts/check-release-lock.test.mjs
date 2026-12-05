import { test } from "node:test"
import assert from "node:assert/strict"
import { inspectReleaseLock } from "./check-release-lock.mjs"

const manifest = {
  dependencies: { foo: "^1.0.0" },
  engines: { node: ">=24 <25" },
}
function lock(extra = {}, root = manifest) {
  return { lockfileVersion: 3, packages: { "": root, ...extra } }
}
function check(extra, root) {
  return inspectReleaseLock(manifest, lock(extra, root))
}

test("matching root and removed transitive families pass snapshot", () => {
  assert.deepEqual(check({}).issues, [])
})
test("changed direct dependency range is detected", () => {
  assert.equal(
    check({}, { ...manifest, dependencies: { foo: "^1.1.0" } }).issues.length,
    1,
  )
})
test("extra locked direct dependency is detected", () => {
  assert.equal(
    check(
      {},
      { ...manifest, dependencies: { ...manifest.dependencies, bar: "1.0.0" } },
    ).issues.length,
    1,
  )
})
test("engine mismatch is detected", () => {
  assert.equal(
    check({}, { ...manifest, engines: { node: "22" } }).issues.length,
    1,
  )
})
test("all nested instances are checked, not only hoisted versions", () => {
  const r = check({
    "node_modules/tar": { version: "8.1.2" },
    "node_modules/parent/node_modules/tar": { version: "7.5.22", dev: true },
  })
  assert.equal(r.issues.length, 1)
  assert.equal(r.inventory.length, 2)
  assert.equal(r.inventory[1].devOnly, true)
})
test("numeric comparison accepts later patch and major versions", () => {
  assert.equal(
    check({
      "node_modules/minimatch": { version: "11.0.10" },
      "node_modules/glob": { version: "15.0.0" },
    }).issues.length,
    0,
  )
})
test("all four old versions are detected", () => {
  assert.equal(
    check(
      Object.fromEntries(
        Object.entries({
          tar: "7.5.22",
          minimatch: "11.0.3",
          glob: "14.0.2",
          nanoid: "3.3.19",
        }).map(([name, version]) => [`node_modules/${name}`, { version }]),
      ),
    ).issues.length,
    4,
  )
})
test("prerelease and missing versions cannot pass", () => {
  assert.equal(
    check({
      "node_modules/tar": { version: "8.1.2-beta.1" },
      "node_modules/glob": {},
    }).issues.length,
    2,
  )
})
test("unrelated packages and prototype-like names are not security floor matches", () => {
  assert.deepEqual(
    check({
      "node_modules/@scope/tar": { version: "1.0.0" },
      "node_modules/toString": { version: "1.0.0" },
    }).inventory,
    [],
  )
})
test("unsupported lock schema does not report success", () => {
  assert.equal(
    inspectReleaseLock(manifest, { lockfileVersion: 2 }).issues.length,
    1,
  )
})

test("cross-spawn Windows advisory floor applies to all instances", () => {
  const result = check({
    "node_modules/cross-spawn": { version: "7.1.1", dev: true },
    "node_modules/eslint/node_modules/cross-spawn": {
      version: "7.0.6",
      dev: true,
    },
  })
  assert.equal(result.issues.length, 1)
  assert.match(result.issues[0], /7.1.1/)
  assert.deepEqual(
    check({ "node_modules/cross-spawn": { version: "7.1.1" } }).issues,
    [],
  )
})
