<script lang="ts">
  import {onMount} from "svelte"
  import {displayProducts} from "#lib/data/products.ts"
  let section=$state('Dashboard')
  let entitlements=$state<string[]>(['hoverboard','timeline_c'])
  let message=$state('')
  let name=$state('Demo Operator')
  let profile=$state('Demo Operator')
  let subscriptions=$state<string[]>([])
  function read(){
    try {const value=JSON.parse(sessionStorage.getItem('paradox-demo-entitlements')||'[]');entitlements=[...new Set(['hoverboard','timeline_c',...(Array.isArray(value)?value.filter(v=>displayProducts.some(p=>p.id===v)):[])])]} catch {}
    try {const value=JSON.parse(sessionStorage.getItem('paradox-demo-canceled')||'[]'); subscriptions=Array.isArray(value)?value:[]} catch {}
    try {name=sessionStorage.getItem('paradox-demo-name')||'Demo Operator';profile=name} catch {}
  }
  onMount(()=>{read();if(location.hash==='#billing')section='Billing'})
  function select(value:string){section=value;message=''}
  function cancel(id:string){subscriptions=[...new Set([...subscriptions,id])];try {sessionStorage.setItem('paradox-demo-canceled',JSON.stringify(subscriptions))}catch{}; message='Example subscription marked for cancellation. No real subscription was changed.'}
  function reset(){try {for(const key of ['paradox-demo-entitlements','paradox-demo-canceled','paradox-demo-name'])sessionStorage.removeItem(key)}catch{};subscriptions=[];name='Demo Operator';profile=name;read();section='Dashboard';message='Demo reset.'}
</script>
<svelte:head><title>Operator Dashboard | Paradox Innovations</title></svelte:head>
<div class="flex flex-col lg:flex-row min-h-[70vh] max-w-[1500px] mx-auto">
 <nav class="lg:w-64 bg-base-100 p-5 border-b lg:border-r border-base-300 shrink-0" aria-label="Account navigation">
  <h2 class="text-xl font-bold text-primary mb-4">Operator account</h2>
  <ul class="menu menu-lg gap-1">
   {#each ['Dashboard','Billing','Downloads','Settings'] as item}<li><button class:active={section===item} onclick={()=>select(item)}>{item}</button></li>{/each}
   <li><a href="/products">Browse plans</a></li><li><a href="/admin">Admin preview</a></li><li><a href="/login">Sign-in preview</a></li><li><button onclick={reset}>Reset demo</button></li>
  </ul>
 </nav>
 <main class="flex-1 min-w-0 p-5 md:p-10">
  <div class="mb-8"><span class="badge badge-info mb-3">Fictional customer</span><h1 class="text-4xl font-bold text-primary">{section==='Dashboard'?'Operator Dashboard':section}</h1><p class="mt-2 text-lg">Welcome, {name}.</p></div>
  {#if message}<p class="alert alert-info mb-4" role="status">{message}</p>{/if}
  {#if section==='Dashboard'}
    <div class="grid lg:grid-cols-2 gap-6">
     <div class="card bg-base-200 shadow-xl"><div class="card-body"><h2 class="card-title text-secondary">Subscription status</h2>{#each displayProducts.filter(p=>entitlements.includes(p.id)) as p}<div class="flex justify-between gap-3"><span>{p.name}</span><span class="badge badge-success">{subscriptions.includes(p.id)?'Ending':'Active'}</span></div>{/each}<button class="btn btn-primary mt-4" onclick={()=>select('Billing')}>Manage billing & invoices</button></div></div>
     <div class="card bg-base-200 shadow-xl"><div class="card-body"><h2 class="card-title text-secondary">Your Arsenal</h2><p>Explore the template's fictional licensed downloads and guides.</p><button class="btn btn-primary" onclick={()=>select('Downloads')}>Access your downloads</button><button class="btn btn-outline" onclick={()=>{read();message='Fictional licenses refreshed locally.'}}>Refresh my licenses</button></div></div>
    </div>
  {:else if section==='Billing'}
   <div class="card bg-base-200"><div class="card-body"><h2 class="card-title text-secondary">Example purchases and subscriptions</h2><div class="overflow-x-auto"><table class="table"><thead><tr><th>Product</th><th>Price</th><th>Status</th><th>Action</th></tr></thead><tbody>{#each displayProducts.filter(p=>entitlements.includes(p.id)) as p}<tr><td>{p.name}</td><td>{p.price}</td><td>{subscriptions.includes(p.id)?'Ending':'Active'}</td><td>{#if p.stripe_mode==='subscription'}<button class="btn btn-sm btn-outline" disabled={subscriptions.includes(p.id)} onclick={()=>cancel(p.id)}>Simulate cancel</button>{:else}Paid (sample){/if}</td></tr>{/each}</tbody></table></div><a href="/products" class="btn btn-primary">Explore more plans</a><p class="text-sm opacity-70">No Stripe portal is opened. All billing data is fictional.</p></div></div>
  {:else if section==='Downloads'}
   <div class="grid md:grid-cols-2 gap-5">{#each displayProducts.filter(p=>entitlements.includes(p.id)) as p}<div class="card bg-base-200"><div class="card-body"><h2 class="card-title text-secondary">{p.name}</h2><p>Example license: DEMO-{p.id.toUpperCase()}-0001</p><a download href={p.id==='timeline_c'?'/samples/timeline.txt':'/samples/hoverboard.txt'} class="btn btn-primary">Download sample file</a></div></div>{/each}</div>
  {:else}
   <div class="card bg-base-200 max-w-lg"><div class="card-body"><h2 class="card-title text-secondary">Profile settings</h2><label for="profile" class="label">Fictional display name</label><select id="profile" class="select w-full" bind:value={profile}><option>Demo Operator</option><option>Paradox Engineer</option><option>Timeline Researcher</option></select><button class="btn btn-primary" onclick={()=>{name=profile;try{sessionStorage.setItem('paradox-demo-name',name)}catch{};message='Example profile updated locally.'}}>Save example profile</button><button class="btn btn-outline" onclick={reset}>Reset local demo data</button></div></div>
  {/if}
 </main>
</div>
