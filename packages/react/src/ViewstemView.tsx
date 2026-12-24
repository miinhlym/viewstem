import { useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { ViewstemViewProps } from './types.js';
import { PortalList } from './PortalList.js';
import { Session, type SessionPhase } from './session.js';
import { sameSettings } from './settings.js';

export function ViewstemView(props: ViewstemViewProps): ReactNode {
  const target = useRef<HTMLDivElement>(null);
  const [configuration, setConfiguration] = useState(props);
  const changing = !sameSettings(configuration, props);
  if (changing) setConfiguration(props);
  const current = useRef<Session | null>(null);
  const mounted = useRef(true);
  const [sessions, setSessions] = useState<readonly Session[]>([]);
  const tail = useRef<Promise<void>>(Promise.resolve());
  const [state, setState] = useState<{ session: Session | null; phase: SessionPhase }>({ session: null, phase: { status: 'pending' } });
  useLayoutEffect(() => {
    let session!: Session;
    session = new Session(configuration, phase => { if (current.current === session) setState({ session, phase }); });
    session.latest = props;
    current.current = session;
    setSessions(sessions => [...sessions, session]);
    setState({ session, phase: { status: 'pending' } });
    const host = target.current;
    const start = tail.current.then(() => { if (host && session.open) return session.start(host); });
    void start.catch(() => {});
    return () => {
      if (current.current === session) current.current = null;
      // Cancel now. A session skipped before start must still wait for its predecessor.
      tail.current = Promise.allSettled([tail.current, session.close()]).then(() => {
        if (mounted.current) setSessions(sessions => sessions.filter(value => value !== session));
      });
    };
  }, [configuration]);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useImperativeHandle(props.ref, () => {
    // The preceding layout effect has installed this exact connection. Old refs
    // must never start work on the next View, even after a StrictMode remount.
    const session = current.current!;
    return {
      whenRendered: () => session.whenRendered(),
      whenSettled: application => session.whenSettled(application),
      retryFailed: () => session.retryFailed(),
    };
  }, [configuration]);
  useLayoutEffect(() => { if (current.current && current.current.settings === configuration) current.current.latest = props; });
  useLayoutEffect(() => {
    if (state.phase.status === 'ready' && state.session === current.current) state.session?.markReadyCommit();
  }, [state]);
  // A render can precede the layout effect that installs the next session.
  const pending = changing || state.session?.settings !== configuration || state.phase.status === 'pending';
  const content = pending ? props.pending : state.phase.status === 'error' ? props.renderError?.(state.phase.error) : null;
  return <><div ref={target} />{content}{sessions.map(session => <PortalList key={session.key} store={session.store} />)}</>;
}
