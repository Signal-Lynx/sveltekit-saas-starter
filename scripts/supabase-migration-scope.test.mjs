import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
const root = new URL("../", import.meta.url)
const read = (path) => readFileSync(new URL(path, root), "utf8")
test("no new migrations remain beyond original schema", () => {
  assert.deepEqual(readdirSync(new URL("supabase/migrations/", root)).sort(), [
    "20240801000000_initial_schema.sql",
  ])
})
test("first-customer creation does not depend on any intent table", () => {
  const helpers = read("src/lib/server/subscription_helpers.ts")
  assert.doesNotMatch(
    helpers,
    /stripe_customer_creation_intents|website_creation_id|customers\.search/,
  )
  assert.match(helpers, /ignoreDuplicates: true/)
  assert.match(helpers, /metadata: \{\s*user_id: user\.id/)
})
test("website account registration is independent of Stripe customer creation", () => {
  const signup = read("src/routes/(marketing)/login/sign_up/+page.server.ts")
  assert.match(signup, /supabase\.auth\.signUp\(/)
  assert.doesNotMatch(
    signup,
    /getOrCreateCustomerId|ensureStripeCustomer|stripe_customer_creation_intents/,
  )
})
