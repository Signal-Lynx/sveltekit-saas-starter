<script lang="ts">
  let mode = $state('sign-in')
</script>
<svelte:head><title>Operator access | Paradox Innovations demo</title></svelte:head>
<div class="min-h-[65vh] flex items-center justify-center px-4 py-10">
  <div class="card bg-base-200 w-full max-w-md shadow-xl"><div class="card-body">
    <h1 class="card-title text-3xl text-primary">Operator access</h1>
    <p>This public demo uses a fictional operator. No credentials, email address or password are collected.</p>
    <div class="tabs tabs-box mt-4"><button class="tab" class:tab-active={mode==='sign-in'} onclick={()=>mode='sign-in'}>Sign in</button><button class="tab" class:tab-active={mode==='sign-up'} onclick={()=>mode='sign-up'}>Create account</button></div>
    <p class="mt-2">{mode==='sign-in'?'Enter the demo as an existing customer.':'Preview a new customer experience. No actual user is created.'}</p>
    <a href="/account" class="btn btn-primary btn-gradient-electric mt-4">{mode==='sign-in'?'Enter demo account':'Preview new account'}</a>
    <a href="/" class="link text-center">Back to homepage</a>
  </div></div>
</div>
