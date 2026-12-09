<svelte:head>
  <title>Continue to Checkout</title>
</svelte:head>

<div class="card bg-base-200 shadow-xl max-w-lg mx-auto my-12">
  <div class="card-body">
    <h1 class="card-title">Continue to secure checkout</h1>
    <p>Review pricing and complete your purchase securely on Stripe.</p>
    <form method="POST" class="card-actions">
      <button type="submit" class="btn btn-primary btn-gradient-electric">
        Continue to Stripe
      </button>
      <a href="/account/billing" class="btn btn-ghost">Cancel</a>
    </form>
  </div>
</div>
