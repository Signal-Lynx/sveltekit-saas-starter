<script lang="ts">
  import "../app.css"
  import type { Snippet } from "svelte"
  const { children }: { children?: Snippet } = $props()
</script>
<svelte:head><meta name="robots" content="noindex,nofollow" /></svelte:head>
<div class="bg-base-300 text-base-content text-center px-4 py-2 text-sm border-b border-primary/30"><strong class="text-secondary">Interactive template demo</strong> — fictional data, no real purchases or accounts. <a href="/account" class="link link-primary">Explore dashboard</a> · <a href="/admin" class="link link-primary">Admin preview</a></div>
{@render children?.()}
