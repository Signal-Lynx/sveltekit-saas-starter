import { getDomainConfig } from "#lib/server/domain-config.ts"
import { safeNext } from "#lib/server/safe-redirect.ts"
// src/routes/(marketing)/login/sign_in/+page.server.ts
import { fail, redirect } from "@sveltejs/kit"
import { dev } from "$app/env"
import * as env from "$app/env/private"
import type { Actions } from "./$types"

// --- START: Validation Schema (kept minimal to avoid behavior changes) ---

type ValidationRule = {
  required?: boolean
  type?: "email" // reserved for future use; not enforced here to preserve behavior
}

type Schema = Record<string, ValidationRule>

type ValidationResult = {
  data: Record<string, string>
  errors: Record<string, string>
  isValid: boolean
}

/**
 * Validates form data against a minimal schema.
 * NOTE: Intentionally does NOT trim the password (and keeps prior behavior of not trimming fields).
 *       We only check "required" to avoid changing functional behavior.
 */
function validateForm(formData: FormData, schema: Schema): ValidationResult {
  const errors: Record<string, string> = {}
  const data: Record<string, string> = {}

  for (const field in schema) {
    // Preserve previous semantics: do not trim values (password in particular).
    const value = formData.get(field)?.toString() ?? ""
    data[field] = value
    const rules = schema[field]

    if (rules.required && !value) {
      // Keep original message semantics for required fields
      errors[field] = "This field is required."
      continue
    }
  }

  return { errors, data, isValid: Object.keys(errors).length === 0 }
}

const signInSchema: Schema = {
  email: { required: true },
  password: { required: true },
}

// --- END: Validation Schema ---

/** Lightly structured dev logging, opt-in via PRIVATE_DEBUG_AUTH=1 */
const DBG_SIGNIN = dev && env.PRIVATE_DEBUG_AUTH === "1"

function dlog(
  level: "info" | "warn" | "error",
  message: string,
  meta?: unknown,
) {
  if (!DBG_SIGNIN) return
  const log = console[level] ?? console.info
  if (meta === undefined) {
    log(`[signIn] ${message}`)
  } else {
    log(`[signIn] ${message}`, meta)
  }
}

type ActionData = {
  email?: string
  error?: string
}

export const actions: Actions = {
  signIn: async ({
    request,
    locals: { supabase, startWebsiteSession, endWebsiteSession },
    url,
    cookies,
  }) => {
    // 1. Force-clear the claim check cookie to ensure fresh sync on login
    cookies.delete("lm_claim_check", { path: "/" })

    // Parse and validate incoming form data
    const formData = await request.formData()
    const { data, errors, isValid } = validateForm(formData, signInSchema)

    if (!isValid) {
      // Return the first error while preserving the prior response shape
      const firstError = Object.values(errors)[0] ?? "Invalid input."
      return fail<ActionData>(400, { email: data.email, error: firstError })
    }

    dlog("info", "start", { path: url.pathname })

    // Sign in using Supabase password auth
    const { data: signedIn, error } = await supabase.auth.signInWithPassword({
      email: data.email,
      password: data.password,
    })

    if (error) {
      dlog("warn", "supabase error", {
        code: error.name,
      })
      // Preserve prior status and payload shape on auth failure
      return fail<ActionData>(401, { email: data.email, error: error.message })
    }

    if (!signedIn.session || !startWebsiteSession(signedIn.session)) {
      await endWebsiteSession()
      return fail<ActionData>(503, {
        email: data.email,
        error: "Sign-in is temporarily unavailable. Please try again.",
      })
    }

    // A successful provider sign-in already returned the session. Avoid a
    // second network lookup solely for a debug message.
    if (dev) {
      const cookieNames = cookies.getAll().map((c) => c.name)
      const supabaseCookieNames = cookieNames.filter((n) =>
        /sb-|supabase|auth/i.test(n),
      )
      dlog("info", "success", {
        userId: signedIn.user?.id ?? null,
        supabaseCookieNames,
      })
    }

    const redirectTo = safeNext(
      url.searchParams.get("next"),
      url.hostname === getDomainConfig().ADMIN_HOST ? "/admin" : "/account",
    )

    throw redirect(303, redirectTo)
  },
}
