import { describe, expect, it } from "vitest"
import { parse, stringify } from "devalue"
import { rateLimitResponse, requestRateRule } from "./request-rate-limit.ts"

describe("native enhanced-form response compatibility", () => {
  it("round-trips the actual installed devalue serializer", async () => {
    const rule = requestRateRule({
      pathname: "/login/sign_in",
      method: "POST",
      ip: "192.0.2.1",
    })!
    const request = new Request("https://fixture.invalid/login/sign_in", {
      headers: { "x-sveltekit-action": "true" },
    })
    const response = rateLimitResponse(rule, 60, request, stringify)
    const result = await response.json()
    expect(result.type).toBe("failure")
    expect(result.status).toBe(429)
    expect(parse(result.data)).toEqual({
      errorMessage: rule.message,
      error: rule.message,
      errors: { _: rule.message },
    })
  })
})
