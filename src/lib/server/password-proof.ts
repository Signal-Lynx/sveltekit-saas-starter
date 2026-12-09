import { createClient } from "@supabase/supabase-js"
import * as env from "$app/env/private"

// Do not replace the actual user's session (or downgrade its MFA assurance)
// when checking a password for a sensitive account change.
export async function verifyCurrentPassword(
  user: { id: string; email?: string },
  password: string,
): Promise<boolean> {
  if (
    !password ||
    !user.email ||
    !env.PRIVATE_SUPABASE_URL ||
    !env.PRIVATE_SUPABASE_ANON_KEY
  )
    return false
  try {
    const client = createClient(
      env.PRIVATE_SUPABASE_URL,
      env.PRIVATE_SUPABASE_ANON_KEY,
      {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false,
        },
        global: {
          fetch: (input, init) =>
            fetch(input, { ...init, signal: AbortSignal.timeout(15000) }),
        },
      },
    )
    const { data, error } = await client.auth.signInWithPassword({
      email: user.email,
      password,
    })
    const verified = !error && data.user?.id === user.id && !!data.session
    if (data.session) {
      // Revoke only this isolated proof session; never sign out the customer.
      try {
        await client.auth.signOut({ scope: "local" })
      } catch {
        /* best effort */
      }
    }
    return verified
  } catch {
    return false
  }
}
