import { mergeOwnedUrl } from '../../../src/url.mjs';
// A host adapter fixture with the real required commit-time isCurrent protocol.
// URL merging is product code; only delivery control/history recording live here.
export function memoryUrl(initial = 'https://example.test/view', { delayed = false } = {}) {
  let href = new URL(initial, 'https://example.test').href, failure;
  const listeners = new Set(), pending = [], commits = [], attempts = [];
  const adapter = {
    read: () => href,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    writeOwned(patch, options) {
      let resolve, reject;
      const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
      const job = { patch: { ...patch }, options, resolve, reject };
      attempts.push(job);
      if (delayed) pending.push(job); else commit(job);
      return promise;
    },
  };
  function commit(job) {
    if (!job.options.isCurrent()) { job.resolve({ applied: false }); return; }
    if (failure) { const error = failure; failure = undefined; job.reject(error); return; }
    const next = mergeOwnedUrl(href, job.patch);
    if (next !== href) { href = next; commits.push({ href, mode: job.options.mode, patch: job.patch }); }
    job.resolve({ applied: true });
  }
  return { adapter, listeners, pending, commits, attempts,
    read: () => href,
    failNext(error = { code: 'HTTP_ERROR' }) { failure = error; },
    release(index = 0) { const [job] = pending.splice(index, 1); if (!job) throw Error('NO_PENDING_URL_JOB'); commit(job); },
    navigate(next) { href = new URL(next, href).href; for (const listener of [...listeners]) listener(); },
  };
}
export const tick = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
export const link = values => `https://example.test/view?${new URLSearchParams(Object.entries(values).map(([key, value]) => [key, JSON.stringify(value)]))}`;

// Execute at a real second-round subscriber boundary, with a precise number of
// starts remaining. Empty transactions count without adding notification work.
export function withUrlStartBudget({ store, scope }, remaining, run) {
  const trigger = scope.registerState('url-budget', { schema: { type: 'integer' }, initial: 0 });
  let unexpected, ran = false;
  const stop = store.subscribe(trigger.address, ({ changes }) => {
    if (!changes.length) return;
    if (trigger.read() === 1) trigger.write(2);
    else {
      try {
        for (let i = remaining; i < 10000; i++) store.transaction(() => {});
        ran = true;
        run();
      } catch (caught) { unexpected = caught; }
    }
  });
  trigger.write(1);
  stop();
  if (unexpected) throw unexpected;
  if (!ran) throw Error('Did not reach the URL feedback boundary');
}
