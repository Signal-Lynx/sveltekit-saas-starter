<script lang="ts">
  import type { PageData } from "./$types"
  const {data}: {data:PageData} = $props()
  let accepted=$state(false)
  let complete=$state(false)
  function checkout(){
    if(!accepted) return
    try { const raw=JSON.parse(sessionStorage.getItem('paradox-demo-entitlements')||'[]'); const current=Array.isArray(raw)?raw.filter(x=>typeof x==='string'):[]; sessionStorage.setItem('paradox-demo-entitlements',JSON.stringify([...new Set([...current,data.product.id,...(data.product.id==='antigrav'?['hoverboard']:[])])])) } catch {}
    complete=true
  }
</script>
<svelte:head><title>Simulated checkout | Paradox Innovations</title></svelte:head>
<div class="max-w-2xl mx-auto px-5 py-12">
  <h1 class="text-4xl font-bold text-primary mb-5">Checkout preview</h1>
  <div class="card bg-base-200 shadow-xl"><div class="card-body">
    <span class="badge badge-info">Simulation — no payment</span>
    <h2 class="card-title text-2xl">{data.product.name}</h2>
    <p>{data.product.tagline}</p>
    <p class="text-3xl font-bold">{data.product.price}</p>
    {#if !complete}
      <p>Demonstrate checkout and entitlement issuance without sending card data or contacting Stripe.</p>
      <label class="flex gap-3 items-center my-3"><input type="checkbox" class="checkbox checkbox-primary" bind:checked={accepted}/> I understand this is a fictional purchase.</label>
      <button class="btn btn-primary" disabled={!accepted} onclick={checkout}>Simulate purchase</button>
    {:else}
      <div class="alert alert-success" role="status">Example purchase complete. A fictional entitlement is now available in your demo dashboard.</div>
      <a class="btn btn-primary" href="/account">View my dashboard</a>
    {/if}
  </div></div>
</div>
