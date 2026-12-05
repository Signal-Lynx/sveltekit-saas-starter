<script lang="ts">
  import type { LMEntitlement } from "#lib/types.ts"
  import { licenseDiagnosticLines } from "#lib/lm108-recovery.ts"

  const { license }: { license: LMEntitlement } = $props()
  const lines = $derived(licenseDiagnosticLines(license))
</script>

{#if lines.length}
  <details class="mt-2 text-sm text-base-content/80">
    <summary class="cursor-pointer">License details</summary>
    <ul class="ml-4 list-disc">
      {#each lines as line}
        <li>{line}</li>
      {/each}
    </ul>
  </details>
{/if}
