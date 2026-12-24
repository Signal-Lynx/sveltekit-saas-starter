# Public isolated template demo

This branch is an independently deployable, **static demonstration** derived from the public SvelteKit starter at commit 7bdf36c4cb3f948d9ce5163ee3acf2f39e6c82c2. Do not merge this branch into the general-purpose template or the production website.

## Build and hosting

Node 24, `npm ci`, `npm run build`. Publish **only** `demo-dist/` as static files to the separate Cloudflare Pages project `signallynx-template-demo`. Do not upload server output, source, or environment files. The static adapter rejects routes that are not prerendered and the postbuild check rejects server/secret artifacts. No functions, runtime environments, bindings, databases, workers, or paid infrastructure are needed. The Pages static assets have free unlimited requests under current Cloudflare pricing.

No production environment variables should be configured. The source branch retains the existing template's illustrative marketing, catalog, article and policy content; backend routes are removed and demo-only pages use local fictional records. All mutations are simulation only, held in browser session storage under the `paradox-demo-` namespace. Admin is a public, read-only illustration; no actual administrator authority exists. Signup/sign-in are previews and never collect credentials. Checkout never collects payment details. Example downloads are public sample text, not actual gated assets. Contact acknowledges a simulated message without sending email. External branding/source links are ordinary visitor-initiated links only. The demo is noindex and uses a same-origin CSP.

Production environment, live Stripe, production Supabase, SES, R2, LM107, and existing DNS/tunnel resources are not used by this branch. The only requested custom hostname is `demo.signallynx.com`.

## Verification

Run the static build, check internal links, and exercise the marketing, sample checkout, account, admin, search, and contact journeys. Verify the Pages deployment's headers and that old API paths do not resolve to a backend. Never add actual production credentials to this deployment.
