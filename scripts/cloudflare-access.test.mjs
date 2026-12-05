import assert from "node:assert/strict"
import { test } from "node:test"
import { generateKeyPairSync, sign } from "node:crypto"
import {
  accessConfig,
  createAccessVerifier,
} from "../src/lib/server/cloudflare-access.ts"

const issuer = "https://example.cloudflareaccess.com"
const audience = "admin-audience"
const config = { issuer, audience }
const epoch = 1_800_000_000_000
const makeKey = (kid) => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  })
  return {
    privateKey,
    jwk: {
      ...publicKey.export({ format: "jwk" }),
      kid,
      alg: "RS256",
      use: "sig",
    },
  }
}
const a = makeKey("a"),
  b = makeKey("b")
const encode = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url")
function token(key = a, claims = {}, header = {}) {
  const data = `${encode({ alg: "RS256", kid: key.jwk.kid, ...header })}.${encode({ iss: issuer, aud: [audience], exp: epoch / 1000 + 3600, email: "admin@example.test", ...claims })}`
  return `${data}.${sign("RSA-SHA256", Buffer.from(data), key.privateKey).toString("base64url")}`
}
function fixture() {
  let clock = epoch,
    calls = 0,
    keys = [a.jwk],
    down = false
  const verify = createAccessVerifier(
    config,
    async (url, opts) => {
      calls++
      assert.equal(url, `${issuer}/cdn-cgi/access/certs`)
      assert.equal(opts.redirect, "error")
      if (down) throw new Error("network outage")
      return Response.json({ keys })
    },
    () => clock,
  )
  return {
    verify,
    calls: () => calls,
    advance: (ms) => {
      clock += ms
    },
    rotate: (...next) => {
      keys = next.map((k) => k.jwk)
    },
    down: (value) => {
      down = value
    },
  }
}
test("configuration accepts only explicit canonical issuer and audience", () => {
  assert.deepEqual(accessConfig(issuer + "/", audience), config)
  for (const bad of [
    undefined,
    "http://example.cloudflareaccess.com",
    "https://example.cloudflareaccess.com.evil.test",
    issuer + "/other",
    "https://example.com",
  ])
    assert.equal(accessConfig(bad, audience), null)
  assert.equal(accessConfig(issuer, ""), null)
})
test("signed token verified and cached; signed email is returned", async () => {
  const f = fixture()
  assert.deepEqual(await f.verify(token()), {
    status: "valid",
    email: "admin@example.test",
  })
  assert.equal((await f.verify(token())).status, "valid")
  assert.equal(f.calls(), 1)
})
for (const [name, claims, header] of [
  ["wrong issuer", { iss: "https://evil.test" }, {}],
  ["wrong audience", { aud: ["other"] }, {}],
  ["expired", { exp: epoch / 1000 }, {}],
  ["missing expiry", { exp: undefined }, {}],
  ["future not-before", { nbf: epoch / 1000 + 60 }, {}],
  ["future issuance", { iat: epoch / 1000 + 600 }, {}],
  ["algorithm mismatch", {}, { alg: "HS256" }],
  ["unsupported critical header", {}, { crit: ["custom"] }],
  ["missing key id", {}, { kid: undefined }],
])
  test(name + " rejected without network", async () => {
    const f = fixture()
    assert.equal((await f.verify(token(a, claims, header))).status, "invalid")
    assert.equal(f.calls(), 0)
  })
test("missing and malformed assertions rejected", async () => {
  const f = fixture()
  for (const value of [null, "", "a.b.c", "a.b.c.d", "x".repeat(32769)])
    assert.equal((await f.verify(value)).status, "invalid")
  assert.equal(f.calls(), 0)
})
test("forged signature and tampered claims rejected", async () => {
  const f = fixture()
  assert.equal((await f.verify(token(b, {}, { kid: "a" }))).status, "invalid")
  const parts = token().split(".")
  parts[1] = encode({
    iss: issuer,
    aud: audience,
    exp: epoch / 1000 + 600,
    email: "forged@example.test",
  })
  assert.equal((await f.verify(parts.join("."))).status, "invalid")
})
test("rotation refreshes unknown kid; retains overlap keys", async () => {
  const f = fixture()
  await f.verify(token())
  f.advance(6000)
  f.rotate(a, b)
  assert.equal((await f.verify(token(b))).status, "valid")
  assert.equal((await f.verify(token(a))).status, "valid")
  assert.equal(f.calls(), 2)
})
test("concurrent cold verification coalesces key lookup", async () => {
  const f = fixture()
  const results = await Promise.all(
    Array.from({ length: 10 }, () => f.verify(token())),
  )
  assert.ok(results.every((x) => x.status === "valid"))
  assert.equal(f.calls(), 1)
})
test("unknown keys do not trigger repeated network requests", async () => {
  const f = fixture()
  await f.verify(token())
  f.advance(6000)
  for (let i = 0; i < 5; i++)
    assert.equal((await f.verify(token(b))).status, "invalid")
  assert.equal(f.calls(), 2)
})
test("cached verified keys survive short outage; expired cache fails closed and recovers", async () => {
  const f = fixture()
  await f.verify(token())
  f.down(true)
  assert.equal((await f.verify(token())).status, "valid")
  f.advance(301000)
  assert.equal((await f.verify(token())).status, "unavailable")
  f.down(false)
  f.advance(6000)
  assert.equal((await f.verify(token())).status, "valid")
})
test("retired key rejected after cache refresh", async () => {
  const f = fixture()
  await f.verify(token())
  f.advance(301000)
  f.rotate(b)
  assert.equal((await f.verify(token())).status, "invalid")
  assert.equal((await f.verify(token(b))).status, "valid")
})
