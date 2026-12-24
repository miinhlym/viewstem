import { Component, Suspense, createContext, memo, useEffect, useLayoutEffect, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { PortalEntry, PortalInstance } from './portal-store.js';
import { PortalStore } from './portal-store.js';

export const SlotContext = createContext<PortalInstance | null>(null);
class Boundary extends Component<{ readonly entry: PortalEntry; readonly children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(cause: unknown) {
    const { entry } = this.props;
    if (entry.retiring || !entry.instance.alive) entry.instance.reportDisposal(cause);
    else entry.instance.fail(entry.version);
  }
  render() { return this.state.failed ? null : this.props.children; }
}
function Commit({ entry }: { entry: PortalEntry }) {
  useLayoutEffect(() => { entry.instance.commit(entry.version); }, [entry]);
  return null;
}
function Content({ entry }: { entry: PortalEntry }) {
  if (entry.instance.context.signal.aborted) return null;
  const Chart = entry.instance.implementation.component;
  return <><Chart inputs={entry.node.inputs} pending={entry.pending} emit={entry.instance.emit} /><Commit entry={entry} /></>;
}
const Portal = memo(function Portal({ entry }: { entry: PortalEntry }) {
  return createPortal(
    <SlotContext.Provider value={entry.instance}>
      <Boundary entry={entry}>
        {entry.retiring ? null : <Suspense fallback={<Commit entry={entry} />}><Content entry={entry} /></Suspense>}
      </Boundary>
    </SlotContext.Provider>, entry.instance.host, String(entry.instance.key),
  );
});
export function PortalList({ store }: { store: PortalStore }) {
  const entries = useSyncExternalStore(store.subscribe, store.snapshot, store.serverSnapshot);
  // Teardown errors are delivered during React's commit before the retired
  // boundaries may be removed from the next external-store snapshot.
  useEffect(() => { queueMicrotask(() => store.committed(entries)); }, [store, entries]);
  return <>{entries.map(entry => <Portal key={entry.instance.key} entry={entry} />)}</>;
}
