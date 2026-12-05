import test from "node:test"
import assert from "node:assert/strict"
import {
  downloadPolicy,
  betaPolicy,
  decideDownload,
  attachmentDisposition,
} from "../src/lib/server/customer-access.ts"
import { claimOutcome } from "../src/lib/server/claim-outcome.ts"
const prod = downloadPolicy("hoverboard/v1/app.exe")
const beta = downloadPolicy("beta/downloads/Hoverboard_Beta/app.exe")
const timelineBeta = downloadPolicy("beta/downloads/TimelineC_Beta/app.exe")
for (const [name, fn] of [
  [
    "production own license",
    () =>
      assert.equal(
        decideDownload(prod, { ownedProductIds: ["hoverboard"] }),
        200,
      ),
  ],
  [
    "production wrong license",
    () =>
      assert.equal(
        decideDownload(prod, { ownedProductIds: ["timeline_c"] }),
        403,
      ),
  ],
  [
    "production outage is retryable",
    () => assert.equal(decideDownload(prod, { lmError: "down" }), 503),
  ],
  [
    "beta requires tester",
    () =>
      assert.equal(
        decideDownload(beta, {
          ownedProductIds: ["hoverboard"],
          betaUnlocked: true,
        }),
        403,
      ),
  ],
  [
    "beta requires production license",
    () =>
      assert.equal(
        decideDownload(beta, { betaTester: true, betaUnlocked: true }),
        403,
      ),
  ],
  [
    "beta requires passphrase grant",
    () =>
      assert.equal(
        decideDownload(beta, {
          betaTester: true,
          ownedProductIds: ["hoverboard"],
        }),
        403,
      ),
  ],
  [
    "licensed beta valid",
    () =>
      assert.equal(
        decideDownload(beta, {
          betaTester: true,
          ownedProductIds: ["hoverboard"],
          betaUnlocked: true,
        }),
        200,
      ),
  ],
  [
    "beta LM outage",
    () =>
      assert.equal(
        decideDownload(beta, { betaTester: true, lmError: "down" }),
        503,
      ),
  ],
  [
    "timeline beta requires available entitlement",
    () =>
      assert.equal(
        decideDownload(timelineBeta, { betaTester: true, lmError: "down" }),
        503,
      ),
  ],
  [
    "timeline beta rejects non tester",
    () =>
      assert.equal(
        decideDownload(timelineBeta, { ownedProductIds: ["timeline_c"] }),
        403,
      ),
  ],
  ["unknown beta denied", () => assert.equal(betaPolicy("unknown"), undefined)],
  [
    "prototype names denied",
    () => assert.equal(downloadPolicy("constructor/file"), undefined),
  ],
  [
    "traversal denied",
    () =>
      assert.equal(
        downloadPolicy("hoverboard/../timeline_c/app.exe"),
        undefined,
      ),
  ],
  [
    "empty path denied",
    () => assert.equal(downloadPolicy("hoverboard/"), undefined),
  ],
  [
    "control characters denied",
    () => assert.equal(downloadPolicy("hoverboard/a\nb"), undefined),
  ],
  [
    "backslash denied",
    () => assert.equal(downloadPolicy("hoverboard/a\\b"), undefined),
  ],
  [
    "filename safely encoded",
    () =>
      assert.equal(
        attachmentDisposition('hoverboard/a"b.exe'),
        "attachment; filename*=UTF-8''a%22b.exe",
      ),
  ],
  [
    "claim verified identity and payload",
    async () =>
      assert.equal(
        await claimOutcome({ id: "u", email: "a@b" }, "a@b", async (x) => {
          assert.deepEqual(x, { supabase_user_id: "u", email: "a@b" })
          return { ok: true }
        }),
        "ok",
      ),
  ],
  [
    "claim rejects unconfirmed email",
    async () =>
      assert.equal(
        await claimOutcome({ id: "u", email: "a@b" }, undefined, async () => {
          assert.fail("must not send")
        }),
        "unverified",
      ),
  ],
  [
    "claim rejects different verified email",
    async () =>
      assert.equal(
        await claimOutcome({ id: "u", email: "a@b" }, "c@d", async () => {
          assert.fail("must not send")
        }),
        "unverified",
      ),
  ],
  [
    "claim rejects no user",
    async () =>
      assert.equal(
        await claimOutcome(null, "a@b", async () => {
          assert.fail("must not send")
        }),
        "unverified",
      ),
  ],
  [
    "claim rejection stays retryable",
    async () =>
      assert.equal(
        await claimOutcome({ id: "u", email: "a@b" }, "a@b", async () => ({
          ok: false,
        })),
        "unavailable",
      ),
  ],
  [
    "claim transport failure stays retryable",
    async () =>
      assert.equal(
        await claimOutcome({ id: "u", email: "a@b" }, "a@b", async () => {
          throw Error("offline")
        }),
        "unavailable",
      ),
  ],
])
  test(name, fn)

test("Society includes Hoverboard but not Timeline C", () => {
  assert.equal(decideDownload(prod, { ownedProductIds: ["antigrav"] }), 200)
  assert.equal(
    decideDownload(downloadPolicy("timeline_c/app.zip"), {
      ownedProductIds: ["antigrav"],
    }),
    403,
  )
  assert.equal(
    decideDownload(beta, {
      betaTester: true,
      betaUnlocked: true,
      ownedProductIds: ["antigrav"],
    }),
    200,
  )
})
