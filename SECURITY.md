# Security Policy

This template is intended to be deployed to production. Security is not optional.

## Supported versions

We generally support the latest main branch. If you are using an older commit, update first.

## Reporting a vulnerability

Please report any vulnerabilities via this repository's Security tab:
https://github.com/Signal-Lynx/sveltekit-saas-starter/security

That channel lets us privately track, fix, and publish the fix before public disclosure.

Please do not publicly disclose potential vulnerabilities until we have had a reasonable opportunity to investigate and address them.

If you cannot use GitHub’s Security tab for some reason, you may email:
contact@signallynx.com

Suggested subject:
Security report: sveltekit-saas-starter

Include:

1. A clear description of the issue
2. Steps to reproduce
3. Impact (what an attacker could do)
4. Any proof-of-concept details you have
5. Whether you think it is actively exploitable

## What we will do

- Acknowledge your report
- Validate the issue
- Patch and ship a fix as quickly as practical
- Credit you if you want (optional)

## Security architecture and deployment

This starter includes the December 2026 security and dependency update. The following controls apply to the supplied implementation; configure and test them for your own deployment.

### Administrative access (production)

Production administration uses two independent checks: a valid Cloudflare Access JWT for your admin application and the authenticated Supabase user's `is_admin` role. Admin write requests also require the correct request origin. The public website does not require an admin Access token.

1. Set `PUBLIC_WEBSITE_BASE_URL` to your own canonical HTTPS website URL, for example `https://www.example.com`.
2. Add the main and admin domains to your hosting project. Route `admin.example.com` through Cloudflare's proxy and protect it with a self-hosted Cloudflare Access application and a policy restricted to your administrators.
3. In Cloudflare Zero Trust, find your team domain in Settings and the Application Audience (AUD) tag in your admin application's settings.
4. Configure the following in your hosting platform's production environment (Vercel: Settings → Environment Variables, type **Config**):

   ```dotenv
   PRIVATE_CF_ACCESS_TEAM_DOMAIN=https://your-team.cloudflareaccess.com
   PRIVATE_CF_ACCESS_ADMIN_AUD=your-admin-application-aud-tag
   ```

   Replace both placeholders. Include `https://` in the team domain; do not use the bare hostname, an admin website URL, or a certificate-bypass application's AUD. These two values are identifiers, not API keys or private signing keys. The `PRIVATE_` prefix keeps them server-side. No signing private key needs to be supplied to the website.

5. Redeploy after saving the variables. Verify the actual protected admin hostname with an authorized account, and confirm that an ordinary account cannot access the admin panel.

The server validates the signature against Cloudflare's published signing keys, issuer, audience and token lifetime. It caches verification keys and refreshes them for rotation. Missing or invalid configuration and unavailable verification can prevent production admin access; they do not require customers to use Cloudflare Access on ordinary account pages. Local development skips the Cloudflare assertion check but retains Supabase admin authorization. Do not use development mode to serve production traffic.

The outbound `PRIVATE_CF_ACCESS_CLIENT_ID` and `PRIVATE_CF_ACCESS_CLIENT_SECRET` are separate service-token credentials used to reach a protected licensing API. They are not substitutes for the admin issuer and audience.

### Authentication, entitlements and downloads

- Server-side authorization uses the authenticated Supabase identity and checks administrative privileges independently of the browser.
- Account and admin responses are marked private/no-store. Existing security headers and production HTTPS protections are retained.
- License claims use verified account identity. Entitlements and exact product identifiers govern access; malformed optional metadata cannot create ownership or suppress unrelated valid licenses.
- Private R2 downloads require authorized product ownership, with separate beta tester and passphrase checks where applicable. Unsafe and unknown download paths are rejected. Keep paid assets in a private bucket; public documentation belongs in the public assets bucket.
- Machine-reset status is based on backend evidence, not an invented client-side cooldown. The backend remains authoritative.
- Normal account navigation, refresh and sign-out remain available without recurring entitlement polling or a shared global license quota.

When replacing the sample catalog, keep product definitions, Stripe price mappings, licensing aliases, R2 paths and download policy aligned. See [README.md](README.md) and [CUSTOMIZATION.md](CUSTOMIZATION.md).

### Payments and licensing

- Stripe checkout checks licensing service readiness before creating a checkout session. A temporary failure pauses new purchases rather than accepting payment when license delivery cannot be confirmed; existing billing management remains independent.
- Checkout return handling verifies the Stripe session, its customer mapping, payment state and relevant identifiers before displaying a successful purchase. Pending payment is not treated as failure or fulfillment.
- Customer creation uses recoverable mapping writes and idempotency rather than requiring a new database intent table.
- Stripe fulfillment webhooks belong to the licensing backend (for example, Key Commander). The old website audit-only route `/api/stripe/app-events` was removed; confirm your webhook destination before upgrading an existing installation. The website no longer needs `PRIVATE_STRIPE_WEBHOOK_SECRET`.
- The existing licensing API is the default. `PRIVATE_LM108_RECONCILE_SANDBOX_URL` is optional, reserved for an explicitly selected matching HTTPS LM108 sandbox with Stripe test credentials. Leave it blank in normal production. It does not replace ordinary license claims.

A standalone installation without Key Commander must supply its own equivalent fulfillment and entitlement integration; it is not a credential-free production billing backend.

### Abuse protection, diagnostics and database

- Turnstile, optional launch/access gates and route-specific, per-instance rate limits protect abuse-prone actions. Application rate limiting is not a distributed WAF; configure appropriate host-level controls as well.
- Browser error reports have origin, content-type, size and shape validation, with credential and sensitive URL redaction before forwarding. Avoid logging raw secrets or tokens in custom code.
- Keep Supabase RLS and grants aligned with the supplied schema. Server-only service role credentials bypass RLS and must never reach client code. The security update requires no additional migration for existing installations; new installations still need the initial schema.
- Cloudflare/Vercel basic bot features can interfere with legitimate server-to-server calls. Use targeted WAF rules, rate limits and Turnstile first. See [WAF_RULES_README.md](WAF_RULES_README.md). Test custom rules against legitimate routes and certificate renewal.

## Secrets and configuration

Copy `.env.example` to your local environment file and replace placeholders with your own values. Keep all real `.env` files out of Git. Use your host's secret storage for credentials, including:

- Supabase service role keys
- Stripe secret keys and licensing-backend webhook signing secrets
- Key Commander API keys and Cloudflare outbound service-token credentials
- R2 and AWS SES credentials
- Turnstile secret keys and access/beta passphrases

The Cloudflare admin issuer and AUD are non-secret server-side configuration. `PUBLIC_` variables are browser-visible; never place credentials in them. The Supabase anon key is not a service role key; use the template's documented `PRIVATE_SUPABASE_ANON_KEY` variable and keep database permissions appropriately scoped.

Use separate test and production provider environments. Never copy production credentials into a public template, regression fixture or issue report.

## Dependency and release verification

Use Node.js 24.x and the committed lockfile. The update includes dependency fixes, pinned GitHub Action revisions, restricted workflow permissions, registry lock-source checks and serverless build validation. Do not bypass the lockfile or replace the qualified dependency graph with blanket overrides.

Before releasing, run:

```sh
npm ci
npm run lint
npm run check
npm run test:run
node --test "scripts/*.test.mjs"
npm run check:runtime
npm run build
npm audit
```

Review GitHub Actions and Dependabot alerts after the push. A clean audit is a point-in-time result, not a guarantee of future security. Verify actual hosted startup, login, existing licenses, authorized downloads, billing portal, test-mode checkout and fulfillment, and authorized admin access. A successful build alone does not prove those runtime integrations. Keep a known-good deployment available for rollback.

### Security update: sessions and access gates

Set `PRIVATE_ACCESS_GRANT_KEY` to a stable random 32-byte (64 hexadecimal character) secret in each environment. Generate one with:

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Keep the value server-side and outside Git; use separate keys for development, preview and production. The website automatically signs its access grants and session activity receipts. No extra credential or token registration is needed. Leave the gate passphrases blank to disable the corresponding optional gates; the signing key is still needed for login.

Existing sessions and previously issued gate cookies are retired on upgrade; sign in again and request a new recovery email if an old link no longer works. Customer sessions expire after six hours of inactivity, and admin sessions after four. New passwords require at least 15 characters (maximum 72 UTF-8 bytes), with no character-class rules; existing passwords are not changed. Forgotten-password recovery uses an emailed link, not the old password. Use your Supabase project's matching password settings and qualify recovery before release.

Checkout and billing-portal session creation now require explicit POST confirmation. Use your own Stripe Price IDs in the catalog and the sample bundle mapping in the checkout route. Keep internal bonus entries marked `bundleOnly: true` and hidden. Webhooks and fulfillment still belong to your licensing backend. The existing Key Commander API key remains the default error-reporting credential.

For production signup and contact forms, configure both Cloudflare Turnstile keys; the verifier requires the appropriate action and hostname. Local development without configured CAPTCHA keys is supported. Keep normal customer, checkout, download and administrator workflows working; do not introduce additional global challenges or lockouts.
