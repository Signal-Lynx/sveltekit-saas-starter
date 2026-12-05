<script lang="ts">
  import { onMount } from "svelte"
  import { goto } from "$app/navigation"
  import { fade } from "svelte/transition"

  import type { PageData } from "./$types"
  const { data }: { data: PageData } = $props()
  const heading = $derived(
    data.checkoutState === "confirmed"
      ? "Checkout Complete!"
      : data.checkoutState === "pending"
        ? "Payment pending"
        : data.checkoutState === "preview"
          ? "Checkout preview"
          : "Returning to your account",
  )
  const message = $derived(
    data.checkoutState === "confirmed"
      ? "Stripe confirmed your checkout. Your licenses will appear when the license service finishes processing."
      : data.checkoutState === "pending"
        ? "Stripe is still processing your payment. Your account will reflect confirmed entitlements when available."
        : data.checkoutState === "preview"
          ? "Development preview only. No payment or license has been confirmed."
          : data.checkoutState === "incomplete"
            ? "Checkout has not completed. Check your billing dashboard before trying again."
            : "We could not confirm a checkout here. Check your billing dashboard for the current status before trying again.",
  )

  // Redirect timing (12s) and derived countdown seconds
  const REDIRECT_MS = 12_000
  const COUNTDOWN_START = Math.ceil(REDIRECT_MS / 1000)

  // UI state
  let secondsRemaining = $state(COUNTDOWN_START)
  let reduceMotion = $state(false)
  let noRedirect = $state(false)
  let hasRedirected = $state(false)

  // Timer handles
  let redirectTimer: number | null = null
  let countdownTimer: number | null = null
  let mql: MediaQueryList | null = null

  // Safe redirect helper
  async function goNow(): Promise<void> {
    if (hasRedirected) return
    hasRedirected = true
    if (redirectTimer !== null) clearTimeout(redirectTimer)
    if (countdownTimer !== null) clearInterval(countdownTimer)

    try {
      // refreshAll tells SvelteKit to refetch data, ensuring the
      // user's new entitlements are loaded fresh from the server.
      await goto("/account", { refreshAll: true })
    } catch {
      // If navigation fails for some reason, allow another attempt.
      hasRedirected = false
    }
  }

  onMount(() => {
    // Respect user's reduced-motion preference
    mql = window.matchMedia("(prefers-reduced-motion: reduce)")
    const applyReduced = () => (reduceMotion = !!mql?.matches)
    applyReduced()
    mql?.addEventListener?.("change", applyReduced)

    // Optional QA switch: skip auto-redirect if ?noRedirect=1 is in the URL
    noRedirect =
      new URL(window.location.href).searchParams.get("noRedirect") === "1"

    if (!noRedirect) {
      // Start the visual countdown timer
      countdownTimer = window.setInterval(() => {
        secondsRemaining = Math.max(0, secondsRemaining - 1)
      }, 1_000)

      // Set the main timer for the automatic redirect
      redirectTimer = window.setTimeout(() => {
        void goNow()
      }, REDIRECT_MS)
    }

    // Cleanup timers and event listeners when the component is unmounted
    return () => {
      if (redirectTimer !== null) clearTimeout(redirectTimer)
      if (countdownTimer !== null) clearInterval(countdownTimer)
      mql?.removeEventListener?.("change", applyReduced)
    }
  })
</script>

<svelte:head>
  <title>{heading}</title>
  <meta name="robots" content="noindex" />
</svelte:head>

<div class="hero min-h-screen bg-base-100" transition:fade>
  <div class="hero-content text-center">
    <div class="max-w-md mx-auto">
      <h1
        class="text-3xl font-bold"
        class:text-success={data.checkoutState === "confirmed"}
      >
        {heading}
      </h1>

      <p class="py-4 text-xl">
        {message}
      </p>

      <!-- Animation area -->
      <div class="my-6">
        <video
          src="/videos/arsenal-provisioning.mp4"
          width="250"
          muted
          preload="metadata"
          class="mx-auto rounded-lg"
          autoplay={!reduceMotion}
          loop={!reduceMotion}
          controls={reduceMotion}
          playsinline
        >
          Your browser does not support the video tag.
        </video>
      </div>

      <!-- Status + countdown (ARIA live region for assistive tech) -->
      <p class="text-base-content/70" aria-live="polite">
        {#if noRedirect}
          You can continue to your dashboard when ready.
        {:else if secondsRemaining > 0}
          Returning to your dashboard in {secondsRemaining}s…
        {:else}
          Redirecting to your dashboard…
        {/if}
      </p>

      <!-- Manual escape hatch -->
      <div class="mt-6 flex items-center justify-center gap-3">
        {#if noRedirect || secondsRemaining === 0}
          <!-- FIX: This button now only appears when the countdown is done or if redirects are disabled -->
          <button
            class="btn btn-sm btn-primary"
            onclick={goNow}
            disabled={hasRedirected}
            aria-label="Go to your account now"
          >
            Go now
          </button>
        {/if}

        <noscript>
          <a class="btn btn-sm btn-outline" href="/account">Go now</a>
        </noscript>
      </div>
    </div>
  </div>
</div>
