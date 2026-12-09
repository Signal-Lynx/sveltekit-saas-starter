import * as publicEnv from "$app/env/public"

export const getDomainConfig = () => {
  const baseUrl = publicEnv.PUBLIC_WEBSITE_BASE_URL || "http://localhost:5173"

  let hostname = "localhost"
  try {
    hostname = new URL(baseUrl).hostname
  } catch {
    // Fallback if env var is malformed
  }

  // Strip 'www.' to get the root domain
  const rootDomain = hostname.startsWith("www.") ? hostname.slice(4) : hostname

  return {
    MAIN_HOST: hostname,
    ADMIN_HOST: `admin.${rootDomain}`,
    ROOT_DOMAIN_COOKIE: `.${rootDomain}`,
  }
}
