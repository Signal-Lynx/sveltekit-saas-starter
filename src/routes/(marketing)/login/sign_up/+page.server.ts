import { formString, passwordProblem } from "#lib/server/account-security.ts"
// src/routes/(marketing)/login/sign_up/+page.server.ts
import { fail } from "@sveltejs/kit"
import type { Actions } from "./$types"
import { verifyTurnstile } from "#lib/server/turnstile.ts"

// --- Email helpers (same shape used in forgot_password) ---
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
function normalizeEmail(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase()
}

// --- Corrected Actions ---
export const actions: Actions = {
  signUp: async ({
    request,
    locals: { supabase, startWebsiteSession, endWebsiteSession },
  }) => {
    const t0 = Date.now()

    // --- CAPTCHA: verify BEFORE reading formData to avoid reusing the body
    const v = await verifyTurnstile(request, "signup")
    console.info("[signup] captcha verify:", {
      ok: v.ok,
      ms: Date.now() - t0,
      reason: v.reason,
    })
    if (!v.ok) {
      return fail(400, {
        // we haven't parsed the form yet, so just return the error
        error: v.reason ?? "CAPTCHA verification failed.",
      })
    }

    const formData = await request.formData()
    const email = normalizeEmail(formData.get("email")?.toString())
    const password = formString(formData, "password")
    const termsChecked = (formData.get("terms")?.toString() ?? "") === "on"

    // --- basic validation (unchanged behavior)
    if (!email) {
      return fail(400, { email, error: "Email is required." })
    }
    if (!EMAIL_RE.test(email)) {
      return fail(400, { email, error: "Please enter a valid email address." })
    }
    const problem = passwordProblem(password)
    if (problem) return fail(400, { email, error: problem })
    if (!termsChecked) {
      return fail(400, {
        email,
        error: "Please confirm you agree to the Terms of Service.",
      })
    }

    const { data: signedUp, error: signUpError } = await supabase.auth.signUp({
      email,
      password,
      options: {
        // Redirect through the existing Supabase callback that exchanges the code,
        // then send the user to /account
        emailRedirectTo: new URL(
          "/auth/callback?next=/account",
          request.url,
        ).toString(),
      },
    })

    if (signUpError) {
      console.error("[signup] supabase.auth.signUp error:", {
        status: (signUpError as any)?.status,
        name: signUpError.name,
      })
      if (signUpError.message?.toLowerCase().includes("already registered")) {
        // Match the normal signup response; do not disclose account existence.
        return { success: true, email }
      }
      if (signUpError.message?.toLowerCase().includes("password")) {
        return fail(400, {
          email,
          error: "Password does not meet security requirements.",
        })
      }
      return fail(400, {
        email,
        error: "We couldn't create your account. Please try again shortly.",
      })
    }

    // Production requires email confirmation. Also handle an immediate
    // session in a local provider configured without confirmation.
    if (signedUp.session && !startWebsiteSession(signedUp.session)) {
      await endWebsiteSession()
      return fail(503, {
        email,
        error:
          "Account created; sign-in is temporarily unavailable. Please try again.",
      })
    }

    console.info("[signup] success:", {
      ms: Date.now() - t0,
    })
    return { success: true, email }
  },
}
