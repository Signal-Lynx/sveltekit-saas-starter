<svelte:head>
  <title>Manage Billing</title>
</svelte:head>

<div class="card bg-base-200 shadow-xl max-w-lg mx-auto my-8">
  <div class="card-body">
    <h1 class="card-title">Manage your billing</h1>
    <p>Open the secure Stripe portal to manage subscriptions and invoices.</p>
    <form method="POST" class="card-actions">
      <button type="submit" class="btn btn-primary">Open billing portal</button>
      <a href="/account/billing" class="btn btn-ghost">Cancel</a>
    </form>
  </div>
</div>
