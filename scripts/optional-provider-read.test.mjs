import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import {
  isLocalPlaceholder,
  readWithinBudget,
} from "../src/lib/server/optional-provider-read.ts"

test("only exact dummy provider URLs in development bypass reads", () => {
  for (const provider of ["supabase", "r2"]) {
    const url = `https://${provider}.localhost.invalid`
    assert.equal(isLocalPlaceholder(true, url, provider), true)
    assert.equal(isLocalPlaceholder(false, url, provider), false)
    assert.equal(
      isLocalPlaceholder(true, url + ".example.com", provider),
      false,
    )
    assert.equal(isLocalPlaceholder(true, undefined, provider), false)
    assert.equal(
      isLocalPlaceholder(true, "https://example.com", provider),
      false,
    )
  }
})
test("successful optional read preserves provider response", async () => {
  const value = { data: [1], error: null }
  assert.equal(await readWithinBudget(async () => value, 100), value)
})
test("deadline resolves even if provider ignores abort", async () => {
  let signal
  const result = await readWithinBudget((s) => {
    signal = s
    return new Promise(() => {})
  }, 10)
  assert.equal(result, undefined)
  assert.equal(signal.aborted, true)
})
test("provider rejection before deadline remains observable", async () => {
  await assert.rejects(
    readWithinBudget(async () => {
      throw new Error("offline")
    }, 100),
    /offline/,
  )
})
test("late rejection after deadline is consumed", async () => {
  let rejectRead
  await readWithinBudget(
    () =>
      new Promise((_, reject) => {
        rejectRead = reject
      }),
    10,
  )
  rejectRead(new Error("late"))
  await new Promise((resolve) => setImmediate(resolve))
})
test("production catalogue query is bounded and existing cache retained", () => {
  const source = readFileSync(
    new URL("../src/lib/server/product_overrides.ts", import.meta.url),
    "utf8",
  )
  assert.match(source, /QUERY_BUDGET_MS = 2_000/)
  assert.match(source, /\.abortSignal\(signal\)/)
  assert.match(source, /TTL_MS = 30_000/)
  assert.match(source, /if \(_inflight\)/)
  assert.match(
    source,
    /isLocalPlaceholder\(\s*dev,\s*env\.PRIVATE_SUPABASE_URL,\s*"supabase"\s*,?\s*\)/,
  )
})
test("dummy R2 skip precedes send and public listing runs concurrently", () => {
  const r2 = readFileSync(
    new URL("../src/lib/server/r2.ts", import.meta.url),
    "utf8",
  )
  assert.ok(
    r2.indexOf("if (isLocalPlaceholder") < r2.indexOf("s3.send(command)"),
  )
  const docs = readFileSync(
    new URL("../src/routes/(marketing)/docs/+page.server.ts", import.meta.url),
    "utf8",
  )
  assert.match(docs, /Promise\.all\(\[/)
  assert.equal((docs.match(/listFiles\(/g) ?? []).length, 2)
})
