<script>
  let { node } = $props();
  function status(current) {
    if (current.status === 'ready' && current.inputs.value === 'A') throw new Error('A failed');
    return current.status;
  }
</script>

<output data-failure-status={status(node)}>{node.status === 'ready' ? node.inputs.value : node.status}</output>
