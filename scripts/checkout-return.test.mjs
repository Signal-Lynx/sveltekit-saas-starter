import test from "node:test"
import assert from "node:assert/strict"
import { checkCheckoutReturn } from "../src/lib/server/checkout-return.ts"
const id = "cs_test_Example123"
const session = {
  id,
  customer: "cus_a",
  metadata: { supabase_user_id: "u" },
  client_reference_id: "u",
  mode: "payment",
  status: "complete",
  payment_status: "paid",
}
function verify(changes = {}, options = {}) {
  return checkCheckoutReturn({
    userId: "u",
    sessionId: id,
    preview: false,
    getCustomer: async () => "cus_a",
    retrieve: async () => ({ ...session, ...changes }),
    ...options,
  })
}
test("paid checkout confirmed", async () =>
  assert.equal(await verify(), "confirmed"))
test("free or trial checkout confirmed without payment", async () =>
  assert.equal(
    await verify({
      mode: "subscription",
      payment_status: "no_payment_required",
    }),
    "confirmed",
  ))
test("delayed payment is pending", async () =>
  assert.equal(await verify({ payment_status: "unpaid" }), "pending"))
test("open session not completed", async () =>
  assert.equal(await verify({ status: "open" }), "incomplete"))
test("expired session not completed", async () =>
  assert.equal(await verify({ status: "expired" }), "incomplete"))
test("wrong customer rejected", async () =>
  assert.equal(await verify({ customer: "cus_b" }), "unverified"))
test("expanded matching customer accepted", async () =>
  assert.equal(await verify({ customer: { id: "cus_a" } }), "confirmed"))
test("wrong metadata rejected", async () =>
  assert.equal(
    await verify({ metadata: { supabase_user_id: "v" } }),
    "unverified",
  ))
test("missing metadata rejected", async () =>
  assert.equal(await verify({ metadata: null }), "unverified"))
test("wrong reference rejected", async () =>
  assert.equal(await verify({ client_reference_id: "v" }), "unverified"))
test("wrong returned session rejected", async () =>
  assert.equal(await verify({ id: "cs_test_different" }), "unverified"))
test("setup session is not a purchase", async () =>
  assert.equal(await verify({ mode: "setup" }), "unverified"))
test("unknown payment status not success", async () =>
  assert.equal(await verify({ payment_status: "future" }), "unverified"))
test("missing mapping does not call Stripe", async () =>
  assert.equal(
    await verify(
      {},
      {
        getCustomer: async () => null,
        retrieve: async () => assert.fail("called Stripe"),
      },
    ),
    "unverified",
  ))
test("database unavailable is retryable presentation", async () =>
  assert.equal(
    await verify(
      {},
      {
        getCustomer: async () => {
          throw Error("db")
        },
      },
    ),
    "unavailable",
  ))
test("Stripe outage is not a payment failure", async () =>
  assert.equal(
    await verify(
      {},
      {
        retrieve: async () => {
          throw Error("stripe")
        },
      },
    ),
    "unavailable",
  ))
test("legacy return without session is neutral", async () =>
  assert.equal(
    await verify(
      {},
      { sessionId: null, getCustomer: async () => assert.fail("called DB") },
    ),
    "unverified",
  ))
test("development preview without session is labeled", async () =>
  assert.equal(await verify({}, { sessionId: null, preview: true }), "preview"))
test("malformed ID cannot trigger provider calls", async () =>
  assert.equal(
    await verify(
      {},
      { sessionId: "bad", getCustomer: async () => assert.fail("called DB") },
    ),
    "unverified",
  ))
test("no user cannot trigger provider calls", async () =>
  assert.equal(
    await verify(
      {},
      { userId: "", getCustomer: async () => assert.fail("called DB") },
    ),
    "unverified",
  ))
