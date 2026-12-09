import { getDomainConfig } from "#lib/server/domain-config.ts"
import { hasAccess, siteScope } from "#lib/server/gate-access.ts"
// FILE: src/hooks.server.ts (COMPLETE REPLACEMENT)
import * as env from "$app/env/private"
import { building, dev } from "$app/env"
import { createServerClient } from "@supabase/ssr"
import type { Handle, HandleServerError } from "@sveltejs/kit/hooks"
import type { SerializeOptions } from "cookie"
import { stringify } from "devalue"
import {
  activityValid,
  countsAsActivity,
  isAuthSessionCookie,
  issueActivity,
  websiteCookieNames,
  websiteIdentity,
} from "#lib/server/website-session.ts"
import { sequence } from "@sveltejs/kit/hooks"
import { withContext } from "#lib/server/logger.ts"
import type { Database } from "#lib/types/database.ts"
import {
  reportWebsiteError,
  safeWebsiteDiagnostic,
} from "#lib/server/errorApi.ts"
import { redirect, error } from "@sveltejs/kit"
import {
  adminSurface,
  authorizeAdmin,
  hasAdminOrigin,
  isReadMethod,
} from "#lib/server/admin-authorization.ts"
import {
  accessConfig,
  createAccessVerifier,
} from "#lib/server/cloudflare-access.ts"
import { supabaseAdmin } from "#lib/server/supabaseAdmin.ts"
import {
  createRateLimiter,
  requestRateRule,
  rateLimitResponse,
} from "#lib/server/request-rate-limit.ts"

// Derive the customer/admin split from the configured template domain.
const { MAIN_HOST, ADMIN_HOST, ROOT_DOMAIN_COOKIE } = getDomainConfig()
const ROOT_DOMAIN = ROOT_DOMAIN_COOKIE.slice(1)

// ERROR TEST FUNCTION
const forceErrorForTest: Handle = async ({ event, resolve }) => {
  // If we visit /test-error, this will throw a 500 error immediately.
  if (dev && event.url.pathname === "/test-error") {
    throw error(500, { message: "FORCED_TEST_ERROR_FROM_HOOKS" })
  }
  // For all other pages, it does nothing.
  return resolve(event)
}

// -------------------------------
// 0) Small utilities
// -------------------------------
function safeOrigin(maybeUrl: string | undefined | null): string {
  if (!maybeUrl) return ""
  try {
    const u = new URL(maybeUrl)
    if (u.protocol === "http:" || u.protocol === "https:") return u.origin
    return ""
  } catch {
    return ""
  }
}

// -------------------------------
// Module-scope guards for CSP logging (added)
// -------------------------------
let __cspLoggedOnce = false
let __lastCsp = ""

// Junk Filter to stop bots early ---
function isJunkRequest(pathname: string): boolean {
  const lower = pathname.toLowerCase()

  // 1. SAFETY ALLOW LIST: Never block these, no matter what
  if (
    pathname === "/" ||
    pathname === "/access" ||
    pathname === "/favicon.ico" ||
    pathname === "/favicon.png" ||
    pathname === "/favicon-48.png" ||
    pathname === "/favicon-192.png" ||
    pathname === "/robots.txt" ||
    pathname === "/sitemap.xml" ||
    pathname === "/flutter_service_worker.js" || // Keep this to quiet 404s
    lower.startsWith("/_app") || // SvelteKit assets
    lower.startsWith("/api/") || // Your APIs (Stripe, Downloads)
    lower.startsWith("/test") // Test routes
  ) {
    return false
  }

  // 2. BLOCK LIST: File extensions you definitely don't serve
  if (
    /\.(php|sql|bak|rar|zip|asp|aspx|jsp|cgi|env|git|ini|config|log)$/i.test(
      lower,
    )
  ) {
    return true
  }

  // 3. BLOCK LIST: Specific patterns found in your logs
  const junkPatterns = [
    // WordPress & CMS probes
    "/wp-",
    "/wp/",
    "/wordpress",
    "xmlrpc",
    "cgi-bin",
    "phpmyadmin",
    "/phpinfo",

    // Specific exploits seen in your logs
    "alfa_data", // Bot probe
    "fckeditor", // Text editor exploit
    "phpunit", // PHP unit testing exploit
    "mod_simplefileupload", // Joomla exploit

    // Generic reconnaissance
    "/old/",
    "/backup/",
    "/install/",
    "/temp/",
    ".well-knownold", // Bot typo seen in logs
    "manifest.json",

    // Potentially dangerous admin probes
    // (Note: We rely on start/end slashes to avoid blocking valid words)
    "/admin/uploads",
    "/admin/images",
    "/sites/default/files",
    "/components/",
    "/modules/",
    "/vendor/",
  ]

  return junkPatterns.some((pattern) => lower.includes(pattern))
}

const junkFilter: Handle = async ({ event, resolve }) => {
  if (isJunkRequest(event.url.pathname)) {
    // Return 404 immediately. No logs, no DB, no redirect.
    return new Response("Not Found", { status: 404 })
  }
  return resolve(event)
}

// -------------------------------
// Admin Domain Guard
// -------------------------------
const adminDomainGuard: Handle = async ({ event, resolve }) => {
  // Skip only in dev/build (prod rules should apply everywhere else)
  if (dev || building) {
    return resolve(event)
  }

  const path = event.url.pathname
  const host = event.url.hostname

  // CRITICAL: Never redirect .well-known paths.
  // This ensures Vercel's SSL bot stays on the correct host to verify certificates.
  if (path.startsWith("/.well-known/")) {
    return resolve(event)
  }

  // Treat BOTH the admin UI AND admin API routes as "admin traffic"
  const isAdminTraffic = !!adminSurface(path, event.route.id)

  // NEW: Block admin surfaces on Vercel deployment hostnames.
  // This prevents bypassing Cloudflare Access by hitting *.vercel.app directly.
  if (
    isAdminTraffic &&
    (host.endsWith(".vercel.app") || host.endsWith(".now.sh"))
  ) {
    return new Response("Not Found", { status: 404 })
  }

  // 1. Force admin traffic onto the protected admin subdomain
  if (isAdminTraffic && host !== ADMIN_HOST) {
    const url = new URL(event.url)
    url.hostname = ADMIN_HOST
    url.protocol = "https:"
    throw redirect(308, url.toString(), {
      external: [`https://${ADMIN_HOST}`],
    })
  }

  // New sessions are host-only. Customer signup/recovery must start on the
  // customer host so the PKCE verifier and reset page share an origin. Never
  // forward a POST body across origins; a stale form can restart there.
  if (
    host === ADMIN_HOST &&
    (path === "/login/sign_up" || path === "/login/forgot_password")
  ) {
    throw redirect(303, `https://${MAIN_HOST}${path}`, {
      external: [`https://${MAIN_HOST}`],
    })
  }

  // Login/auth plumbing is permitted on the admin host.
  const isAuthFlowPath =
    path.startsWith("/login") ||
    path.startsWith("/auth/") ||
    path === "/access" ||
    path === "/account/sign_out"

  // 2. Force non-admin traffic OFF the admin subdomain
  if (!isAdminTraffic && !isAuthFlowPath && host === ADMIN_HOST) {
    const url = new URL(event.url)
    url.hostname = MAIN_HOST
    url.protocol = "https:"
    throw redirect(308, url.toString(), {
      external: [`https://${MAIN_HOST}`],
    })
  }

  return resolve(event)
}

// -------------------------------
// 1) Per-request correlation + structured logging
// -------------------------------
const requestContext: Handle = async ({ event, resolve }) => {
  const requestId = crypto.randomUUID()
  const started = Date.now()
  const ctx = {
    requestId,
    path: event.url.pathname,
    method: event.request.method,
  }

  event.locals.requestId = requestId
  event.locals.log = withContext(ctx)

  const res = await resolve(event)
  res.headers.set("X-Request-ID", requestId)

  // Quiet default logging; only log slow or non-2xx, plus light sampling
  const ms = Date.now() - started
  const isGood = res.status < 400 // 2xx and 3xx are “good”
  const parsedSlow = Number(env.PRIVATE_SLOW_REQ_MS)
  const slowThreshold =
    Number.isFinite(parsedSlow) && parsedSlow > 0 ? parsedSlow : 500
  const parsedSample = Number(env.PRIVATE_REQ_SAMPLE_N)
  const sampleN =
    Number.isFinite(parsedSample) && parsedSample > 0 ? parsedSample : 20
  const sampled = Math.floor(Math.random() * sampleN) === 0

  if (!isGood || ms > slowThreshold || sampled) {
    event.locals.log.info("request.complete", { status: res.status, ms })
  }

  return res
}

// -------------------------------
// 2) Security Headers / CSP
// -------------------------------
const securityHeaders: Handle = async ({ event, resolve }) => {
  const response = await resolve(event)

  const path = event.url.pathname
  const authFlow =
    path === "/access" ||
    path === "/login" ||
    path.startsWith("/login/") ||
    path.startsWith("/auth/")
  if (
    event.locals.user ||
    event.locals.authCookiesChanged ||
    response.headers.has("set-cookie") ||
    authFlow ||
    env.PRIVATE_SITE_ACCESS_PASSWORD ||
    path.startsWith("/account") ||
    adminSurface(path, event.route.id)
  ) {
    response.headers.set("Cache-Control", "no-store, private")
  }

  const isDev = dev

  const supabaseOrigin = safeOrigin(env.PRIVATE_SUPABASE_URL!)
  const lmOrigin = safeOrigin(env.PRIVATE_LICENSE_MANAGER_URL!)

  const host = event.url.hostname

  // Allow unsafe-eval on the public site (GTM often needs it),
  // but keep admin strict.
  const allowUnsafeEval = isDev || host !== ADMIN_HOST

  const scriptSrc = [
    "'self'",
    "https://www.googletagmanager.com",
    "https://js.stripe.com",
    "https://challenges.cloudflare.com",
    // Allow the SvelteKit inline boot script + our Turnstile onMount logic to run.
    // This is required for hydration in production.
    "'unsafe-inline'",
    // Allow Wasm compilation without enabling general eval; helps quiet Turnstile warnings.
    "'wasm-unsafe-eval'",
    ...(allowUnsafeEval ? ["'unsafe-eval'"] : []),
  ]

  const styleSrc = ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"]

  const connectSrc = [
    "'self'",
    "https://www.google-analytics.com",
    "https://region1.google-analytics.com",
    "https://api.stripe.com",
    "https://challenges.cloudflare.com",
    supabaseOrigin,
    lmOrigin,
    ...(isDev
      ? [
          "ws://localhost:5173",
          "ws://127.0.0.1:5173",
          "http://localhost:5173",
          "http://127.0.0.1:5173",
        ]
      : []),
  ].filter(Boolean) as string[]

  const imgSrc = ["'self'", "data:", ...(isDev ? ["blob:"] : [])]

  const cspDirectives = [
    "default-src 'self'",
    `script-src ${scriptSrc.join(" ")}`,
    `style-src ${styleSrc.join(" ")}`,
    "font-src 'self' https://fonts.gstatic.com",
    `img-src ${imgSrc.join(" ")}`,
    `connect-src ${connectSrc.join(" ")}`,
    "frame-src 'self' https://js.stripe.com https://challenges.cloudflare.com",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    // Document CSP survives client-side navigation. Allow only the exact
    // Stripe origins used by explicit POST checkout/portal actions.
    "form-action 'self' https://checkout.stripe.com https://billing.stripe.com",
    ...(isDev ? [] : ["upgrade-insecure-requests"]),
  ]

  const csp = cspDirectives.join("; ")

  // Log CSP once per boot or when it changes; optional verbose via env
  if (isDev && event.url.pathname !== "/flutter_service_worker.js") {
    const debugCsp = env.PRIVATE_DEBUG_CSP === "1"
    if (debugCsp || !__cspLoggedOnce || __lastCsp !== csp) {
      console.log("[CSP]", debugCsp ? "(debug)" : "(once)", csp)
      __cspLoggedOnce = true
      __lastCsp = csp
    }
  }

  response.headers.set("Content-Security-Policy", csp)
  // Observe removal of general eval first; do not break existing hydration or integrations.
  if (!isDev && allowUnsafeEval) {
    response.headers.set(
      "Content-Security-Policy-Report-Only",
      csp.replace(" 'unsafe-eval'", ""),
    )
  }

  if (!isDev && event.url.protocol === "https:") {
    response.headers.set(
      "Strict-Transport-Security",
      "max-age=63072000; includeSubDomains; preload",
    )
  }

  // Do not send sensitive URL paths or queries, but preserve Origin on
  // same-origin HTML form POSTs (no-referrer can make Origin null).
  response.headers.set(
    "Referrer-Policy",
    authFlow ||
      path.startsWith("/account/subscribe/") ||
      path.startsWith("/account/billing") ||
      path === "/account/purchase-success"
      ? "strict-origin"
      : "strict-origin-when-cross-origin",
  )
  response.headers.set("X-Content-Type-Options", "nosniff")
  response.headers.set("X-Frame-Options", "DENY")
  response.headers.set("Cross-Origin-Resource-Policy", "same-site")
  response.headers.set("X-Permitted-Cross-Domain-Policies", "none")
  response.headers.set(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=()",
  )

  return response
}

// -------------------------------
// 3) Supabase (authoritative user via getUser, no eager session)
// -------------------------------
const supabase: Handle = async ({ event, resolve }) => {
  const host = event.url.hostname
  const secure = event.url.protocol === "https:"
  const names = websiteCookieNames(secure)
  const options = {
    path: "/",
    secure,
    httpOnly: true,
    sameSite: "lax" as const,
  }
  const key = env.PRIVATE_ACCESS_GRANT_KEY
  const admin =
    host === ADMIN_HOST ||
    (dev && !!adminSurface(event.url.pathname, event.route.id))

  // The versioned storage name prevents legacy parent-domain cookies from
  // being interpreted as the new host-only session. Remove only this project's
  // legacy cookies; an outstanding old PKCE link may need to be requested again.
  const legacy = `sb-${new URL(env.PRIVATE_SUPABASE_URL!).hostname.split(".")[0]}-auth-token`
  for (const { name } of event.cookies.getAll()) {
    if (
      isAuthSessionCookie(name, legacy) ||
      isAuthSessionCookie(name, `${legacy}-code-verifier`)
    ) {
      event.locals.authCookiesChanged = true
      event.cookies.delete(name, options)
      if (host === ROOT_DOMAIN || host.endsWith(`.${ROOT_DOMAIN}`)) {
        event.cookies.delete(name, { ...options, domain: ROOT_DOMAIN_COOKIE })
      }
    }
  }

  const makeClient = () =>
    createServerClient<Database>(
      env.PRIVATE_SUPABASE_URL!,
      env.PRIVATE_SUPABASE_ANON_KEY!,
      {
        cookieOptions: { name: names.auth, ...options },
        cookies: {
          getAll: () =>
            event.cookies
              .getAll()
              .filter(
                ({ name, value }) =>
                  !!value &&
                  (isAuthSessionCookie(name, names.auth) ||
                    isAuthSessionCookie(name, `${names.auth}-code-verifier`)),
              ),
          setAll: (
            cookiesToSet: Array<{
              name: string
              value: string
              options: SerializeOptions
            }>,
          ) => {
            if (cookiesToSet.length) event.locals.authCookiesChanged = true
            for (const { name, value, options: incoming } of cookiesToSet) {
              // Do not accept a domain supplied by a caller/library. Host-only,
              // HttpOnly, HTTPS-only in production, Lax for email/Stripe returns.
              const { domain: _domain, ...rest } = incoming
              void _domain
              event.cookies.set(name, value, { ...rest, ...options })
            }
          },
        },
        global: {
          fetch: (
            input: Parameters<typeof fetch>[0],
            init?: Parameters<typeof fetch>[1],
          ) => {
            const controller = new AbortController()
            const timeout = setTimeout(() => controller.abort(), 4000)
            return fetch(input, { ...init, signal: controller.signal }).finally(
              () => clearTimeout(timeout),
            )
          },
        },
      },
    )
  event.locals.supabase = makeClient()
  event.locals.user = null
  event.locals.session = null

  const clearWebsiteSession = () => {
    event.locals.authCookiesChanged = true
    for (const { name } of event.cookies.getAll()) {
      if (isAuthSessionCookie(name, names.auth))
        event.cookies.delete(name, options)
    }
    event.cookies.delete(names.activity, options)
    event.cookies.delete("lm_claim_check", { path: "/" })
    event.locals.user = null
    event.locals.verifiedClaimEmail = undefined
    // A failed upstream logout must not leave the old client usable downstream.
    // Keep the PKCE verifier so a valid recovery callback can still complete.
    event.locals.supabase = makeClient()
  }
  event.locals.endWebsiteSession = async () => {
    try {
      await event.locals.supabase.auth.signOut({ scope: "local" })
    } catch {
      /* local cleanup still takes effect */
    } finally {
      clearWebsiteSession()
    }
  }
  event.locals.startWebsiteSession = (session) => {
    const identity = websiteIdentity(session.access_token, session.user.id)
    const receipt = identity && issueActivity(key, identity, host)
    if (!receipt) return false
    event.locals.authCookiesChanged = true
    event.cookies.set(names.activity, receipt, {
      ...options,
      maxAge: 24 * 3600,
    })
    return true
  }

  // Anonymous traffic does not need an upstream auth lookup. Existing sessions
  // are never bootstrapped from an absent/expired activity receipt. A fresh
  // successful password login or provider callback is the only issuance path.
  const hasSessionCookie = event.cookies
    .getAll()
    .some(({ name, value }) => !!value && isAuthSessionCookie(name, names.auth))
  // A PKCE exchange must be allowed to complete even when a previous session
  // has expired. This callback has no authenticated application authority
  // until the provider successfully exchanges its code.
  const exchangingCode =
    event.url.pathname === "/auth/callback" &&
    event.url.searchParams.has("code")
  if (hasSessionCookie && !exchangingCode) {
    try {
      const { data, error: supaErr } =
        await event.locals.supabase.auth.getUser()
      if (
        supaErr &&
        (supaErr as { code?: string }).code === "refresh_token_not_found"
      ) {
        clearWebsiteSession()
      } else if (!supaErr && data?.user?.email) {
        const rawUser = data.user
        // getUser is authoritative; the token below is only used to bind the
        // signed inactivity receipt to its session_id, never to trust a user.
        const { data: sessionData, error: sessionError } =
          await event.locals.supabase.auth.getSession()
        if (!sessionError) {
          const session = sessionData.session
          const identity =
            session && websiteIdentity(session.access_token, rawUser.id)
          const receipt = event.cookies.get(names.activity)
          if (
            !identity ||
            !activityValid(receipt, key, identity, host, admin)
          ) {
            // Keep an outstanding recovery verifier even if the provider
            // removes it as a side effect of local logout.
            const verifier = event.cookies
              .getAll()
              .filter(
                ({ name, value }) =>
                  !!value &&
                  isAuthSessionCookie(name, `${names.auth}-code-verifier`),
              )
            await event.locals.endWebsiteSession()
            for (const { name, value } of verifier) {
              event.cookies.set(name, value, { ...options, maxAge: 900 })
            }
          } else {
            event.locals.user = { id: rawUser.id, email: rawUser.email! }
            if (rawUser.email_confirmed_at)
              event.locals.verifiedClaimEmail = rawUser.email
            const prefetch =
              event.request.headers.get("purpose") === "prefetch" ||
              event.request.headers.get("sec-purpose")?.includes("prefetch") ===
                true ||
              event.request.headers.get("x-sveltekit-preload") === "true"
            if (
              countsAsActivity(
                event.url.pathname,
                event.route.id,
                event.request.method,
                prefetch,
              )
            ) {
              const renewed = issueActivity(key, identity, host)
              if (renewed) {
                event.locals.authCookiesChanged = true
                event.cookies.set(names.activity, renewed, {
                  ...options,
                  maxAge: 24 * 3600,
                })
              }
            }
          }
        }
      }
    } catch {
      // Transient provider failure does not destroy a valid existing session.
      console.warn("[auth:getUser] provider unavailable")
    }
  }

  event.locals.safeGetSession = async () => {
    const verified = event.locals.user
    if (!verified) return { session: null, user: null, amr: null }
    try {
      const { data, error: authError } =
        await event.locals.supabase.auth.getUser()
      const u =
        !authError && data?.user?.email && data.user.id === verified.id
          ? { id: data.user.id, email: data.user.email }
          : null
      if (!u) return { session: null, user: null, amr: null }
      const { data: aal } =
        await event.locals.supabase.auth.mfa.getAuthenticatorAssuranceLevel()
      return {
        session: null,
        user: u,
        amr: aal?.currentAuthenticationMethods ?? null,
      }
    } catch {
      return { session: null, user: null, amr: null }
    }
  }

  return resolve(event, {
    filterSerializedResponseHeaders(name) {
      return name === "content-range" || name === "x-supabase-api-version"
    },
  })
}

// -------------------------------
// 4) CSRF Protection (scoped to /account)
// -------------------------------
const csrfGuard: Handle = async ({ event, resolve }) => {
  const path = event.url.pathname
  const route = event.route.id ?? ""
  const protectedForm =
    path === "/account" ||
    path.startsWith("/account/") ||
    route.startsWith("/(admin)/account") ||
    path === "/access" ||
    path.startsWith("/login/") ||
    path === "/contact_us"
  if (!isReadMethod(event.request.method) && protectedForm) {
    const origin = event.request.headers.get("origin")
    if (!origin || origin !== event.url.origin) {
      return new Response("Cross-site request forgery detected.", {
        status: 403,
        headers: { "Cache-Control": "private, no-store" },
      })
    }
  }
  return resolve(event)
}

// -------------------------------
// 5) Rate Limiter (in-memory, dev-friendly)
// -------------------------------
const captureClientIp: Handle = async ({ event, resolve }) => {
  try {
    event.locals.clientIp = event.getClientAddress()
  } catch {
    event.locals.clientIp = "0.0.0.0"
  }
  return resolve(event)
}

// -------------------------------
// 5b) Cloudflare Access origin verification (admin surfaces only)
// -------------------------------
const cfConfig = accessConfig(
  env.PRIVATE_CF_ACCESS_TEAM_DOMAIN,
  env.PRIVATE_CF_ACCESS_ADMIN_AUD,
)
const verifyAccess = cfConfig ? createAccessVerifier(cfConfig) : null
const cloudflareAccessMeta: Handle = async ({ event, resolve }) => {
  if (
    dev ||
    building ||
    event.url.hostname !== ADMIN_HOST ||
    !adminSurface(event.url.pathname, event.route.id)
  )
    return resolve(event)

  const reject = (status: number, message: string) =>
    new Response(message, {
      status,
      headers: { "Cache-Control": "private, no-store" },
    })
  if (!verifyAccess)
    return reject(503, "Admin access configuration unavailable")
  const result = await verifyAccess(
    event.request.headers.get("cf-access-jwt-assertion"),
  )
  if (result.status === "unavailable")
    return reject(503, "Admin access verification temporarily unavailable")
  if (result.status !== "valid") return reject(403, "Forbidden")
  event.locals.cfAccess = { email: result.email, hasJwt: true }
  return resolve(event)
}

// A layout is not an authorization boundary: actions, endpoint handlers and
// child loads can execute without waiting for it. Check before any route runs.
const adminAuthorization: Handle = async ({ event, resolve }) => {
  const surface = adminSurface(event.url.pathname, event.route.id)
  if (!surface) return resolve(event)

  const response = (status: number, message: string) =>
    new Response(message, {
      status,
      headers: { "Cache-Control": "no-store, private" },
    })

  if (
    !hasAdminOrigin(
      event.request.method,
      event.request.headers.get("origin"),
      event.url.origin,
    )
  ) {
    return response(403, "Forbidden")
  }

  const decision = await authorizeAdmin(event.locals.user, (id) =>
    supabaseAdmin
      .from("profiles")
      .select("id, is_admin")
      .eq("id", id)
      .maybeSingle(),
  )
  if (decision.status === "allowed") {
    event.locals.adminActor = decision.actor
    return resolve(event)
  }
  if (decision.status === "unavailable") {
    event.locals.log.warn("admin.authorization.unavailable")
    return response(503, "Administrative service temporarily unavailable")
  }
  if (decision.status === "unauthenticated") {
    if (surface === "ui" && isReadMethod(event.request.method)) {
      const next = encodeURIComponent(event.url.pathname + event.url.search)
      throw redirect(303, `/login?next=${next}`)
    }
    return response(401, "Unauthorized")
  }
  return response(surface === "ui" ? 404 : 403, "Forbidden")
}

const limiter = createRateLimiter()

function scopedRateLimit(account: boolean): Handle {
  return async ({ event, resolve }) => {
    if (building) return resolve(event)
    const rule = requestRateRule({
      pathname: event.url.pathname,
      method: event.request.method,
      ip: event.locals.clientIp,
      userId: account ? event.locals.user?.id : undefined,
    })
    if (rule && rule.key.startsWith("acct:") === account) {
      const decision = limiter.check(rule.key, rule.limit)
      if (!decision.allowed)
        return rateLimitResponse(
          rule,
          decision.retryAfter,
          event.request,
          stringify,
        )
    }
    return resolve(event)
  }
}
const publicRateLimit = scopedRateLimit(false)
const rateLimit = scopedRateLimit(true)

// -------------------------------
// 6) Site Gate
// -------------------------------
const siteGate: Handle = async ({ event, resolve }) => {
  if (building) return resolve(event)
  if (!env.PRIVATE_SITE_ACCESS_PASSWORD) return resolve(event)

  const { pathname, search } = event.url
  const hasCookie = hasAccess(
    event.cookies.get("site_access_granted"),
    siteScope(),
  )

  // Optional verbose site-gate logging; off by default
  if (
    dev &&
    env.PRIVATE_DEBUG_SITE === "1" &&
    pathname !== "/flutter_service_worker.js"
  ) {
    console.debug("[siteGate]", { pathname, hasCookie })
  }

  // Allow access page, authenticated users, and static assets
  if (
    pathname === "/access" ||
    hasCookie ||
    pathname === "/favicon.ico" ||
    pathname === "/favicon.png" ||
    pathname === "/favicon-48.png" ||
    pathname === "/favicon-192.png" ||
    pathname === "/robots.txt"
  ) {
    return resolve(event)
  }

  const nextTarget = pathname + (search || "")
  const redirectTo = `/access?gate=site&next=${encodeURIComponent(nextTarget)}`

  // Avoid caching gate decisions or logging potentially sensitive query data.
  event.setHeaders({ "Cache-Control": "private, no-store" })
  throw redirect(303, redirectTo)
}

// -------------------------------
// 7) Global error handler (nice UX + room for Sentry later)
// -------------------------------
export const handleError: HandleServerError = async ({ error, event }) => {
  const svelteKitError = error as { status?: number; message?: string }
  const status = svelteKitError?.status ?? 500

  // Ignore ALL 404 errors (Page Not Found).
  // These are usually bots, stale tabs, or bad URLs — not application bugs.
  // This implicitly covers flutter_service_worker.js and any other missing file.
  if (status === 404) {
    return {
      message: "Not Found",
      errorId: null,
    }
  }

  // All OTHER errors still get reported + logged
  void reportWebsiteError(error, event.locals.user).catch(() => {})

  const errorId = crypto.randomUUID()
  console.error("[handleError]", {
    path: event.url.pathname,
    userId: event.locals.user?.id,
    errorId,
    diagnostic: safeWebsiteDiagnostic(error),
  })

  const errorMessage = "An unexpected error occurred. Please try again."

  return {
    message: `${errorMessage} (Error ID: ${errorId})`,
    errorId,
  }
}

// -------------------------------
// 8) Export the pipeline (order preserved)
// -------------------------------
export const handle: Handle = sequence(
  forceErrorForTest,
  junkFilter,
  adminDomainGuard,
  requestContext,
  captureClientIp,
  cloudflareAccessMeta, // verified Access assertion for protected admin surfaces
  siteGate,
  securityHeaders,
  csrfGuard,
  publicRateLimit, // reject public abuse before the provider lookup
  supabase,
  adminAuthorization,
  rateLimit,
)
