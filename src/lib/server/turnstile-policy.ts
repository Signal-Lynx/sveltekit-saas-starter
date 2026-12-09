export type ChallengeResult = { ok: boolean; reason: string }

export async function verifyChallenge(
  request: Request,
  options: { secret?: string; development: boolean; action: string },
  fetcher: typeof fetch = fetch,
): Promise<ChallengeResult> {
  const { secret, development, action } = options
  if (!secret?.trim()) {
    return development
      ? { ok: true, reason: "Not configured (development)." }
      : {
          ok: false,
          reason: "CAPTCHA temporarily unavailable. Please try again later.",
        }
  }
  let token: FormDataEntryValue | null
  try {
    const form = await request.clone().formData()
    token = form.get("cf-turnstile-response")
    if (form.getAll("cf-turnstile-response").length !== 1) token = null
  } catch {
    return { ok: false, reason: "Unable to read CAPTCHA token. Please retry." }
  }
  if (typeof token !== "string" || !token || token.length > 2048) {
    return {
      ok: false,
      reason:
        "CAPTCHA response missing or invalid. Please complete the challenge and try again.",
    }
  }
  const body = new FormData()
  body.append("secret", secret)
  body.append("response", token)
  // remoteip is optional; do not trust client-supplied forwarding headers.
  try {
    const response = await fetcher(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      {
        method: "POST",
        body,
        signal: AbortSignal.timeout(10000),
        redirect: "error",
      },
    )
    if (!response.ok) throw new Error("CAPTCHA provider unavailable")
    const data = (await response.json()) as {
      success?: unknown
      hostname?: unknown
      action?: unknown
    }
    if (
      data?.success === true &&
      (development ||
        (data.hostname === new URL(request.url).hostname &&
          data.action === action))
    ) {
      return { ok: true, reason: "Success." }
    }
    return {
      ok: false,
      reason: "CAPTCHA verification failed. Please try again.",
    }
  } catch {
    return {
      ok: false,
      reason: "There was an error communicating with the CAPTCHA service.",
    }
  }
}
