<script lang="ts">
  let topic=$state('Product inquiry')
  let sent=$state(false)
</script>
<svelte:head><title>Contact | Paradox Innovations demo</title></svelte:head>
<div class="max-w-xl mx-auto px-4 py-16">
  <h1 class="text-4xl font-bold text-primary mb-3">Contact the lab</h1>
  <p class="mb-8">Preview the template's contact workflow. No messages are sent, and no personal information is requested.</p>
  <div class="card bg-base-200"><div class="card-body">
    <label for="topic" class="label">Subject</label>
    <select id="topic" class="select w-full" bind:value={topic}><option>Product inquiry</option><option>Technical support</option><option>Billing question</option></select>
    <div class="p-4 rounded-box bg-base-100">Sample message: I'd like to learn more about the {topic.toLowerCase()} workflow.</div>
    <button class="btn btn-primary" onclick={()=>sent=true}>Simulate sending message</button>
    {#if sent}<div class="alert alert-success" role="status">Demo message acknowledged. No email was sent.</div>{/if}
  </div></div>
</div>
