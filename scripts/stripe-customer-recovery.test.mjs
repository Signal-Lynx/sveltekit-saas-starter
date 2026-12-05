import test from "node:test"
import assert from "node:assert/strict"
import { ensureStripeCustomer } from "../src/lib/server/stripe-customer-recovery.ts"

function fixture(overrides = {}) {
  let mapping = null
  const calls = []
  const deps = {
    lookup: async () => {
      calls.push("lookup")
      return mapping
    },
    create: async () => {
      calls.push("create")
      return "cus_new"
    },
    persist: async (id) => {
      calls.push("persist")
      mapping ??= id
    },
    ...overrides,
  }
  return { deps, calls, setMapping: (id) => (mapping = id) }
}
test("existing mapping avoids Stripe creation", async () => {
  const f = fixture()
  f.setMapping("cus_old")
  assert.equal(await ensureStripeCustomer(f.deps), "cus_old")
  assert.deepEqual(f.calls, ["lookup"])
})
test("first customer succeeds using only existing mapping table", async () => {
  const f = fixture()
  assert.equal(await ensureStripeCustomer(f.deps), "cus_new")
  assert.deepEqual(f.calls, ["lookup", "create", "persist", "lookup"])
})
test("prior failed creation does not block any later attempt", async () => {
  let attempts = 0
  const f = fixture({
    create: async () => {
      if (++attempts === 1) throw Error("Stripe unavailable")
      return "cus_new"
    },
  })
  await assert.rejects(ensureStripeCustomer(f.deps), /Stripe unavailable/)
  assert.equal(await ensureStripeCustomer(f.deps), "cus_new")
})
test("database lookup failure cannot create an unverified customer", async () => {
  const f = fixture({
    lookup: async () => {
      throw Error("db")
    },
  })
  await assert.rejects(ensureStripeCustomer(f.deps), /db/)
  assert.deepEqual(f.calls, [])
})
test("concurrent creation permits duplicates but preserves one canonical mapping", async () => {
  let created = 0
  const f = fixture({
    create: async () => {
      const id = `cus_${++created}`
      await new Promise((r) => setImmediate(r))
      return id
    },
  })
  assert.deepEqual(
    await Promise.all([
      ensureStripeCustomer(f.deps),
      ensureStripeCustomer(f.deps),
    ]),
    ["cus_1", "cus_1"],
  )
  assert.equal(created, 2)
})
test("transient mapping write failure retries same customer not Stripe creation", async () => {
  let attempts = 0
  const f = fixture({
    persist: async (id) => {
      if (++attempts === 1) throw Error("db")
      f.setMapping(id)
    },
  })
  assert.equal(await ensureStripeCustomer(f.deps), "cus_new")
  assert.equal(attempts, 2)
  assert.equal(f.calls.filter((x) => x === "create").length, 1)
})
test("mapping write outage does not leave persistent retry barrier", async () => {
  let attempts = 0
  const f = fixture({
    persist: async (id) => {
      if (++attempts <= 2) throw Error("db")
      f.setMapping(id)
    },
  })
  await assert.rejects(ensureStripeCustomer(f.deps), /db/)
  assert.equal(await ensureStripeCustomer(f.deps), "cus_new")
})
test("concurrent successful mapping wins after create rejection", async () => {
  const f = fixture({
    create: async () => {
      f.setMapping("cus_other")
      throw Error("transport")
    },
  })
  assert.equal(await ensureStripeCustomer(f.deps), "cus_other")
})
test("concurrent successful mapping wins after persist rejection", async () => {
  const f = fixture({
    persist: async () => {
      f.setMapping("cus_other")
      throw Error("db")
    },
  })
  assert.equal(await ensureStripeCustomer(f.deps), "cus_other")
})
test("mapping conflict preserves winner rather than proposed customer", async () => {
  const f = fixture({ persist: async () => f.setMapping("cus_existing") })
  assert.equal(await ensureStripeCustomer(f.deps), "cus_existing")
})
test("unconfirmed mapping is not returned as success", async () => {
  const f = fixture({ persist: async () => {} })
  await assert.rejects(ensureStripeCustomer(f.deps), /not confirmed/)
})
test("missing Stripe ID never persisted", async () => {
  const f = fixture({ create: async () => "" })
  await assert.rejects(
    ensureStripeCustomer(f.deps),
    /Missing Stripe customer ID/,
  )
  assert.ok(!f.calls.includes("persist"))
})
