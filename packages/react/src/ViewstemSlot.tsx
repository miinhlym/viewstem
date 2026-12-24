import { useContext, useLayoutEffect, useRef } from 'react';
import { SlotContext } from './PortalList.js';

export interface ViewstemSlotProps { readonly name: string }
export function ViewstemSlot({ name }: ViewstemSlotProps) {
  const instance = useContext(SlotContext);
  if (!instance) throw new Error('ViewstemSlot must be rendered inside a Viewstem React component.');
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!host.current) return;
    return instance.register({}, name, host.current);
  }, [instance, name]);
  return <div ref={host} data-viewstem-slot={name} />;
}
