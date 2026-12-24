<script lang="ts">
  let section=$state('Overview')
  let filter=$state('')
  const customers=[{name:'Maya Example',email:'maya@example.invalid',plan:'Timeline C',status:'Active'},{name:'Alex Example',email:'alex@example.invalid',plan:'Anti-Gravity Society',status:'Active'},{name:'Jordan Example',email:'jordan@example.invalid',plan:'Hoverboard',status:'Paid'}]
  const events=[['09:40','Example entitlement issued','Maya Example'],['09:23','Example subscription updated','Alex Example'],['08:16','Example file delivered','Jordan Example']]
</script>
<svelte:head><title>Admin preview | Paradox Innovations</title></svelte:head>
<div class="flex flex-col lg:flex-row min-h-[70vh] max-w-[1500px] mx-auto">
 <aside class="lg:w-64 p-5 border-b lg:border-r border-base-300"><h2 class="text-xl font-bold mb-3">Admin preview</h2><p class="text-sm opacity-70 mb-4">Read-only fictional records</p><ul class="menu menu-lg">{#each ['Overview','Customers','Audit logs'] as item}<li><button class:active={section===item} onclick={()=>section=item}>{item}</button></li>{/each}<li><a href="/account">Customer dashboard</a></li><li><a href="/">Storefront</a></li></ul></aside>
 <main class="flex-1 min-w-0 p-5 md:p-10"><div class="mb-8"><span class="badge badge-info mb-3">Read-only demo</span><h1 class="text-4xl font-bold text-primary">{section}</h1><p class="mt-2">Example administration and revenue operations. No production access.</p></div>
 {#if section==='Overview'}
  <div class="grid sm:grid-cols-3 gap-4 mb-6">{#each [['Monthly revenue','$350'],['Example customers','24'],['Active subscriptions','18']] as metric}<div class="stat bg-base-200 rounded-box"><div class="stat-title">{metric[0]}</div><div class="stat-value text-secondary">{metric[1]}</div></div>{/each}</div>
  <div class="card bg-base-200"><div class="card-body"><h2 class="card-title">Example revenue trend</h2><div class="flex gap-3 items-end h-45">{#each [35,48,61,70,82,100] as height,i}<div class="flex-1 flex flex-col justify-end items-center h-full gap-2"><div class="bg-primary rounded-t w-full" style:height={height+'%'}></div><span class="text-xs">M{i+1}</span></div>{/each}</div></div></div>
 {:else if section==='Customers'}
  <label class="input w-full max-w-sm mb-5"><span>Search</span><input bind:value={filter} placeholder="Filter fictional customers"/></label><div class="overflow-x-auto"><table class="table bg-base-200"><thead><tr><th>Customer</th><th>Email</th><th>Plan</th><th>Status</th></tr></thead><tbody>{#each customers.filter(c=>Object.values(c).join(' ').toLowerCase().includes(filter.toLowerCase())) as c}<tr><td>{c.name}</td><td>{c.email}</td><td>{c.plan}</td><td><span class="badge badge-success">{c.status}</span></td></tr>{/each}</tbody></table></div>
 {:else}
  <div class="overflow-x-auto"><table class="table bg-base-200"><thead><tr><th>Time</th><th>Event</th><th>Customer</th></tr></thead><tbody>{#each events as e}<tr>{#each e as cell}<td>{cell}</td>{/each}</tr>{/each}</tbody></table></div>
 {/if}
 </main>
</div>
