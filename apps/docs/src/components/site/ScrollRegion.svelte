<script lang="ts">
  import type { Snippet } from 'svelte';
  import { ScrollArea } from '../ui/scroll-area/index.js';
  import { cn } from '@/lib/utils.js';

  let { children, class: className, label, orientation = 'both', focusOnlyWhenOverflow = false, viewportRef = $bindable(null) }: {
    children?: Snippet;
    class?: string;
    label?: string;
    orientation?: 'vertical' | 'horizontal' | 'both';
    focusOnlyWhenOverflow?: boolean;
    viewportRef?: HTMLElement | null;
  } = $props();

  $effect(() => {
    const viewport = viewportRef;
    if (!viewport) return;

    const syncFocus = () => {
      const scrollable = !focusOnlyWhenOverflow
        || viewport.scrollWidth > viewport.clientWidth + 1
        || viewport.scrollHeight > viewport.clientHeight + 1;
      viewport.tabIndex = scrollable ? 0 : -1;
      if (label && scrollable) {
        viewport.setAttribute('aria-label', label);
        viewport.setAttribute('role', 'region');
      } else {
        viewport.removeAttribute('aria-label');
        viewport.removeAttribute('role');
      }
    };

    syncFocus();
    if (!focusOnlyWhenOverflow) return;

    const resizeObserver = new ResizeObserver(syncFocus);
    resizeObserver.observe(viewport);
    const content = viewport.firstElementChild;
    const mutationObserver = new MutationObserver(syncFocus);
    if (content) {
      resizeObserver.observe(content);
      mutationObserver.observe(content, { attributes: true, childList: true, characterData: true, subtree: true });
    }
    return () => {
      resizeObserver.disconnect();
      mutationObserver.disconnect();
    };
  });
</script>

<ScrollArea bind:viewportRef orientation={orientation} type="auto" class={cn('site-scroll-area', className)} data-site-scroll={orientation}>
  {@render children?.()}
</ScrollArea>
