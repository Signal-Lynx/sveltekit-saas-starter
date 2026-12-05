/** Only confirmed identities can claim by email. A failed attempt never earns a success receipt. */
export type ClaimResult = "ok" | "unverified" | "unavailable"

export async function claimOutcome(
  user: { id: string; email?: string | null } | null,
  verifiedEmail: string | undefined,
  send: (identity: {
    supabase_user_id: string
    email: string
  }) => Promise<{ ok: boolean }>,
): Promise<ClaimResult> {
  if (!user?.id || !user.email || user.email !== verifiedEmail)
    return "unverified"
  try {
    const result = await send({ supabase_user_id: user.id, email: user.email })
    return result.ok ? "ok" : "unavailable"
  } catch {
    return "unavailable"
  }
}
