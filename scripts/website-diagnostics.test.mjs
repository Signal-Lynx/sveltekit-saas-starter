import test from "node:test"
import assert from "node:assert/strict"
import {
  MAX_DIAGNOSTIC_BYTES,
  readBrowserDiagnostic,
  normalizeDiagnostic,
  sanitizeDiagnosticText,
  diagnosticIsNoise,
  deliverDiagnostic,
} from "../src/lib/server/website-diagnostics.ts"

const origin = "https://www.example.test"
const req = (body, headers = {}) =>
  new Request(`${origin}/api/report-error`, { method: "POST", body, headers })
const read = (body, headers) =>
  readBrowserDiagnostic(req(body, headers), origin)
const valid = JSON.stringify({
  message: "Application error",
  stack: "at page.js:1",
})

test("accept ordinary JSON report", async () =>
  assert.deepEqual(
    await read(valid, { "content-type": "application/json", origin }),
    {
      status: "valid",
      diagnostic: { message: "Application error", stack: "at page.js:1" },
    },
  ))
test("accept text/plain beacon", async () =>
  assert.equal(
    (await read(valid, { "content-type": "text/plain;charset=UTF-8", origin }))
      .status,
    "valid",
  ))
test("older clients need not send origin or fetch metadata", async () =>
  assert.equal((await read(valid)).status, "valid"))
test("reject foreign origin", async () =>
  assert.equal(
    (await read(valid, { origin: "https://other.test" })).status,
    "cross-origin",
  ))
test("reject cross-site fetch metadata", async () =>
  assert.equal(
    (await read(valid, { "sec-fetch-site": "cross-site" })).status,
    "cross-origin",
  ))
test("reject sibling-domain browser requests", async () =>
  assert.equal(
    (await read(valid, { "sec-fetch-site": "same-site" })).status,
    "cross-origin",
  ))
test("reject unsupported media", async () =>
  assert.equal(
    (await read(valid, { "content-type": "application/octet-stream" })).status,
    "unsupported",
  ))
test("reject declared oversize before reading", async () =>
  assert.equal(
    (await read(valid, { "content-length": String(MAX_DIAGNOSTIC_BYTES + 1) }))
      .status,
    "too-large",
  ))
test("reject oversize with false declared length", async () =>
  assert.equal(
    (
      await read("x".repeat(MAX_DIAGNOSTIC_BYTES + 1), {
        "content-length": "1",
      })
    ).status,
    "too-large",
  ))
test("reject oversized streamed body and cancel upstream", async () => {
  let cancelled = false
  const body = new ReadableStream({
    pull(c) {
      c.enqueue(new Uint8Array(32768))
    },
    cancel() {
      cancelled = true
    },
  })
  const request = new Request(`${origin}/api/report-error`, {
    method: "POST",
    body,
    duplex: "half",
  })
  assert.equal(
    (await readBrowserDiagnostic(request, origin)).status,
    "too-large",
  )
  assert.equal(cancelled, true)
})
test("accept exactly the size boundary", async () => {
  const raw = JSON.stringify({ message: "x" })
  assert.equal(
    (await read(raw.padEnd(MAX_DIAGNOSTIC_BYTES, " "))).status,
    "valid",
  )
})
test("reject oversize UTF-8 bytes, not just code units", async () =>
  assert.equal(
    (await read(JSON.stringify({ message: "😀".repeat(20000) }))).status,
    "too-large",
  ))
test("reject invalid UTF-8", async () =>
  assert.equal((await read(new Uint8Array([255, 254]))).status, "invalid"))
test("reject malformed JSON", async () =>
  assert.equal((await read("{")).status, "invalid"))
test("reject invalid shapes", async () => {
  for (const x of [
    null,
    [],
    "message",
    {},
    { message: 2 },
    { message: " " },
    { message: "ok", stack: {} },
  ])
    assert.equal((await read(JSON.stringify(x))).status, "invalid")
})
test("ignore untrusted identity and other extra properties", async () =>
  assert.deepEqual(
    (
      await read(
        JSON.stringify({
          message: "hi",
          user_identifier: "admin",
          product_id: "other",
        }),
      )
    ).diagnostic,
    { message: "hi", stack: "No stack trace available." },
  ))
test("retain full bounded input until configured secret redaction", async () => {
  const message = "x".repeat(2047) + "configured-secret"
  const result = await read(JSON.stringify({ message }))
  assert.equal(result.diagnostic.message, message)
  assert.equal(
    normalizeDiagnostic(result.diagnostic, [
      "configured-secret",
    ]).message.endsWith("["),
    true,
  )
})
test("bound summary and details", () => {
  const d = normalizeDiagnostic({
    message: "x".repeat(8000),
    stack: "s".repeat(30000),
  })
  assert.equal(d.message.length, 2048)
  assert.equal(d.stack.length, 16384)
})
test("redact actual configured credentials", () =>
  assert.equal(
    sanitizeDiagnosticText("key my-secret-key", 100, ["my-secret-key"]),
    "key [redacted]",
  ))
test("redact Stripe and Supabase key forms and JWTs", () => {
  const d = sanitizeDiagnosticText(
    "sk_live_abc whsec_xyz sb_secret_xyz eyJabc.def.ghi",
    1000,
  )
  for (const token of [
    "sk_live_abc",
    "whsec_xyz",
    "sb_secret_xyz",
    "eyJabc.def.ghi",
  ])
    assert.ok(!d.includes(token))
})
test("strip sensitive URL query and fragment values", () =>
  assert.equal(
    sanitizeDiagnosticText(
      "at https://example.test/file?code=secret#token at line",
      1000,
    ),
    "at https://example.test/file?[redacted] at line",
  ))
test("redact bearer and basic authorization", () =>
  assert.equal(
    sanitizeDiagnosticText("Bearer abc.def Basic dGVzdA==", 1000),
    "[redacted authorization] [redacted authorization]",
  ))
test("retain useful errors but not arbitrary SDK object fields", () => {
  const d = normalizeDiagnostic({
    message: "Request failed",
    stack: "at source.ts:10",
    headers: { Authorization: "secret" },
  })
  assert.deepEqual(d, { message: "Request failed", stack: "at source.ts:10" })
})
test("preserve extension noise filter", () => {
  assert.equal(
    diagnosticIsNoise({ message: "MetaMask error", stack: "" }),
    true,
  )
  assert.equal(
    diagnosticIsNoise({ message: "Database error", stack: "at server.ts" }),
    false,
  )
})
test("primary success does not call legacy", async () => {
  const calls = []
  assert.equal(
    await deliverDiagnostic(async (legacy) => {
      calls.push(legacy)
      return { ok: true, status: 200 }
    }),
    "delivered",
  )
  assert.deepEqual(calls, [false])
})
test("confirmed 404 triggers legacy exactly once", async () => {
  const calls = []
  assert.equal(
    await deliverDiagnostic(async (legacy) => {
      calls.push(legacy)
      return legacy ? { ok: true, status: 202 } : { ok: false, status: 404 }
    }),
    "delivered",
  )
  assert.deepEqual(calls, [false, true])
})
test("rejected primary never reports success or falls back", async () => {
  const calls = []
  assert.equal(
    await deliverDiagnostic(async (legacy) => {
      calls.push(legacy)
      return { ok: false, status: 503 }
    }),
    "unavailable",
  )
  assert.deepEqual(calls, [false])
})
test("failed legacy returns unavailable", async () =>
  assert.equal(
    await deliverDiagnostic(async () => ({ ok: false, status: 404 })),
    "unavailable",
  ))
test("network failure returns unavailable", async () =>
  assert.equal(
    await deliverDiagnostic(async () => {
      throw new Error("offline")
    }),
    "unavailable",
  ))
