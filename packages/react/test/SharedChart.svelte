<script lang="ts">
  import type { ComponentAdapterProps } from '@viewstem/svelte';
  import type { contract } from './dashboard.js';
  let { inputs, node, emit, provideSlot }: ComponentAdapterProps<typeof contract> = $props();
  function connect(element: HTMLElement) { return provideSlot('legend', element); }
</script>

<figure>
  <button disabled={node.status !== 'ready'} onclick={() => void emit('select', null)}>{inputs.total}</button>
  <div {@attach connect}></div>
  <figcaption>{inputs.selected ? 'Selected' : 'Select the bar'}</figcaption>
</figure>
