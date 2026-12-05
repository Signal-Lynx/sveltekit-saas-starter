// Offline, operator-invoked deployment preflight. Never makes provider calls.
// A profile is an expected deployment configuration, not a wire protocol.
import { pathToFileURL } from "node:url"

const profiles = new Set(["lm107-production", "lm107-test", "lm108-sandbox"])

export function checkLmDeployment(
  env,
  profile,
  expectedLm,
  expectedDb,
  liveLm,
  liveDb,
) {
  const issues = []
  const sandbox = profile !== "lm107-production"
  if (!profiles.has(profile))
    issues.push("Unsupported profile (LM108 production is on hold)")
  function url(value, label) {
    try {
      const parsed = new URL(value)
      if (
        parsed.protocol !== "https:" ||
        parsed.username ||
        parsed.password ||
        parsed.search ||
        parsed.hash
      )
        throw new Error()
      return parsed.href.replace(/\/+$/, "")
    } catch {
      issues.push(
        `${label}: expected an HTTPS URL without credentials, query or fragment`,
      )
      return null
    }
  }
  const lm = url(env.PRIVATE_LICENSE_MANAGER_URL, "Configured LM URL")
  const db = url(env.PRIVATE_SUPABASE_URL, "Configured Supabase URL")
  const targetLm = url(expectedLm, "Expected LM URL")
  const targetDb = url(expectedDb, "Expected Supabase URL")
  if (env.PRIVATE_LM108_RECONCILE_SANDBOX_URL?.trim()) {
    const selected = url(
      env.PRIVATE_LM108_RECONCILE_SANDBOX_URL,
      "Selected LM108 recovery URL",
    )
    if (profile !== "lm108-sandbox" || selected !== lm || selected !== targetLm)
      issues.push(
        "Optional LM108 recovery must target the selected isolated LM108 sandbox",
      )
  }
  if (lm && targetLm && lm !== targetLm)
    issues.push("LM endpoint does not match the selected deployment")
  if (db && targetDb && db !== targetDb)
    issues.push("Supabase endpoint does not match the selected deployment")
  if (env.PUBLIC_SUPABASE_URL) {
    const publicDb = url(env.PUBLIC_SUPABASE_URL, "Public Supabase URL")
    if (db && publicDb && db !== publicDb)
      issues.push("Public and private Supabase endpoints differ")
  }
  if (sandbox) {
    const productionLm = url(liveLm, "Reference production LM URL")
    const productionDb = url(liveDb, "Reference production Supabase URL")
    if (
      lm &&
      productionLm &&
      new URL(lm).origin === new URL(productionLm).origin
    )
      issues.push("Test LM shares production origin")
    if (
      db &&
      productionDb &&
      new URL(db).origin === new URL(productionDb).origin
    )
      issues.push("Test Supabase shares production origin")
  }
  if (!(env.PRIVATE_LICENSE_MANAGER_API_KEY || "").trim())
    issues.push("Missing LM API key")
  if (!(env.PRIVATE_SUPABASE_SERVICE_ROLE || "").trim())
    issues.push("Missing Supabase service role")
  if (
    Boolean(env.PRIVATE_CF_ACCESS_CLIENT_ID?.trim()) !==
    Boolean(env.PRIVATE_CF_ACCESS_CLIENT_SECRET?.trim())
  )
    issues.push("Incomplete Cloudflare service-token pair")
  if (
    !(env.PRIVATE_STRIPE_API_KEY || "").startsWith(
      sandbox ? "sk_test_" : "sk_live_",
    )
  )
    issues.push("Stripe key mode does not match deployment profile")
  return issues
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const issues = checkLmDeployment(process.env, ...process.argv.slice(2))
  if (issues.length) {
    for (const issue of issues) console.error(`FAIL: ${issue}`)
    process.exitCode = 1
  } else {
    console.log(
      "PASS: selected deployment configuration is structurally consistent. No provider identity or credential validity verified.",
    )
  }
}
