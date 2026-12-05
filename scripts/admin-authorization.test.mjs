import assert from "node:assert/strict"
import { test } from "node:test"
import { readdirSync } from "node:fs"
import {
  adminSurface,
  authorizeAdmin,
  hasAdminOrigin,
} from "../src/lib/server/admin-authorization.ts"

const actor = { id: "owner-id", email: "owner@example.test" }
const profile = { id: actor.id, is_admin: true }
const good = async () => ({ data: profile, error: null })

for (const [path, expected] of [
  ["/admin", "ui"],
  ["/admin/customers/user/billing-portal", "ui"],
  ["/admin/customers/__data.json", "ui"],
  ["/api/admin/stripe-pulse", "api"],
  ["/api/admin", "api"],
  ["/administrator", null],
  ["/api/administrator", null],
  ["/account", null],
  ["/api/report-error", null],
]) {
  test(`surface classification: ${path}`, () => {
    assert.equal(adminSurface(path), expected)
  })
}

test("framework route identity covers encoded and data URLs", () => {
  assert.equal(adminSurface("/ad%6din", "/(internal)/admin"), "ui")
  assert.equal(adminSurface("/api/ad%6din", "/api/admin/stripe-pulse"), "api")
})

test("every existing internal admin server route is classified", () => {
  const root = new URL("../src/routes/", import.meta.url)
  const files = readdirSync(root, { recursive: true })
    .map((f) => f.replaceAll("\\", "/"))
    .filter(
      (f) =>
        (f.startsWith("(internal)/admin/") || f.startsWith("api/admin/")) &&
        f.endsWith("server.ts"),
    )
  assert.ok(files.length >= 8)
  for (const f of files) {
    const route = "/" + f.slice(0, f.lastIndexOf("/"))
    assert.ok(adminSurface("/encoded-path", route), route)
  }
})

test("unauthenticated caller never invokes privileged lookup", async () => {
  let called = false
  const result = await authorizeAdmin(null, async () => {
    called = true
    return good()
  })
  assert.equal(result.status, "unauthenticated")
  assert.equal(called, false)
})

test("admin role is read using authenticated user id", async () => {
  const result = await authorizeAdmin(actor, async (id) => {
    assert.equal(id, actor.id)
    return good()
  })
  assert.deepEqual(result, { status: "allowed", actor })
})

for (const [name, data] of [
  ["ordinary user", { id: actor.id, is_admin: false }],
  ["wrong identity", { id: "someone-else", is_admin: true }],
  ["missing profile", null],
  ["nonboolean privilege", { id: actor.id, is_admin: "true" }],
]) {
  test(`${name} cannot authorize`, async () => {
    assert.equal(
      (await authorizeAdmin(actor, async () => ({ data, error: null }))).status,
      "forbidden",
    )
  })
}

test("database failure is retryable, not a missing role or success", async () => {
  assert.equal(
    (
      await authorizeAdmin(actor, async () => ({
        data: profile,
        error: new Error("database down"),
      }))
    ).status,
    "unavailable",
  )
  assert.equal(
    (
      await authorizeAdmin(actor, async () => {
        throw new Error("network down")
      })
    ).status,
    "unavailable",
  )
  assert.equal((await authorizeAdmin(actor, good)).status, "allowed")
})

test("revoked role is checked on the next request", async () => {
  assert.equal((await authorizeAdmin(actor, good)).status, "allowed")
  assert.equal(
    (
      await authorizeAdmin(actor, async () => ({
        data: { ...profile, is_admin: false },
        error: null,
      }))
    ).status,
    "forbidden",
  )
})

test("admin writes require exact same origin; reads keep navigation working", () => {
  const origin = "https://admin.example.test"
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    assert.equal(hasAdminOrigin(method, origin, origin), true)
    assert.equal(hasAdminOrigin(method, null, origin), false)
    assert.equal(
      hasAdminOrigin(method, "https://www.example.test", origin),
      false,
    )
  }
  for (const method of ["GET", "HEAD", "OPTIONS"]) {
    assert.equal(hasAdminOrigin(method, null, origin), true)
  }
})
