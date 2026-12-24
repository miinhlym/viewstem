import { createRef, useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { createRuntime, defineResourceSet } from '@viewstem/core';
import { ui } from '@viewstem/ui';
import { ViewstemView, ViewstemSlot, reactComponent } from '@viewstem/react';

const outcome = promise => promise.then(() => 'ok', error => error.code);
const check = (value, message) => { if (!value) throw Error(message); };

async function supersedeDuringPreparation() {
  const target = document.querySelector('main');
  const root = createRoot(target), ref = createRef(), ready = Promise.withResolvers();
  const runtime = createRuntime();
  runtime.registry.registerResourceSet(ui);
  const view = await runtime.createView({
    ports: { label: { kind: 'Value', schema: { type: 'string' } } },
    render: { id: 'label', componentRef: 'shadcn.Badge', inputs: { text: { '@path': '/ports/label' } } },
  }, { inputs: { label: 'A' } });
  try {
    flushSync(() => root.render(<ViewstemView view={view} ref={ref} pending="Preparing" onReady={ready.resolve} />));
    await ready.promise;
    const first = outcome(ref.current.whenSettled(view.initial));
    const rendered = outcome(ref.current.whenRendered());
    await view.whenSettled(view.initial);
    // Allow the DOM connector to drain its promise chain without yielding to React's next task.
    for (let i = 0; i < 80; i++) await Promise.resolve();
    check(target.textContent === 'APreparing', 'first display is still preparing');
    const latest = await view.setInputs({ label: 'B' });
    check(await first === 'CANCELLED' && await rendered === 'CANCELLED', 'superseded before first commit');
    check(await outcome(ref.current.whenSettled(view.initial)) === 'CANCELLED', 'no stale initial report');
    await ref.current.whenSettled(latest);
    check(target.textContent === 'B', 'latest display committed');
  } finally {
    root.unmount();
    await runtime.dispose();
  }
}

async function latestProjectionDuringPreparation() {
  const target = document.querySelector('main');
  const root = createRoot(target), ref = createRef(), ready = Promise.withResolvers();
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const runtime = createRuntime();
  const connector = {
    id: 'slow', accepts: () => true,
    mount() {
      let updated = false;
      return {
        update() { updated = true; }, setPending() {}, dispose() {},
        whenRendered() { if (updated) { started.resolve(); return release.promise; } },
      };
    },
  };
  const schema = { type: 'integer' };
  runtime.registry.registerResourceSet(defineResourceSet({ id: 'slow', version: '1', components: [{
    contract: { kind: 'Component', id: 'Slow', spec: { ports: { n: { kind: 'Value', schema } } } },
    implementation: 'Slow', connectorId: 'slow',
  }] }));
  const view = await runtime.createView({ states: { n: { kind: 'State', schema, initial: 1 } },
    render: { id: 'chart', componentRef: 'Slow', inputs: { n: { '@path': '/states/n' } } } });
  try {
    flushSync(() => root.render(<ViewstemView view={view} connectors={[connector]} ref={ref} pending="Preparing" onReady={ready.resolve} />));
    await ready.promise;
    let done = false;
    const wait = ref.current.whenRendered().then(() => { done = true; });
    await view.whenSettled(view.initial);
    for (let i = 0; i < 80; i++) await Promise.resolve();
    check(target.textContent === 'Preparing', 'state update precedes the commit');
    view.getState('n').write(2);
    await started.promise;
    for (let i = 0; i < 60 && target.textContent; i++) await new Promise(resolve => requestAnimationFrame(resolve));
    check(!target.textContent, 'pending content was removed');
    check(!done, 'latest projection must complete before resolving');
    release.resolve();
    await wait;
  } finally {
    release.resolve();
    root.unmount();
    await runtime.dispose();
  }
}

async function replaceInputsAfterHandleCall(operation, turns = 0) {
  const target = document.querySelector('main');
  const root = createRoot(target, { onCaughtError() {} });
  const ref = createRef(), runtime = createRuntime();
  const started = Promise.withResolvers();
  let hold = false, broken = true, view;
  const renders = [];
  const connector = {
    id: 'slow', accepts: () => true,
    mount: () => ({
      update() {}, setPending() {}, dispose() {},
      whenRendered(signal) {
        if (!hold) return;
        hold = false;
        started.resolve();
        return new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      },
    }),
  };
  const schema = { type: 'integer' };
  const contract = { kind: 'Component', id: 'Chart', spec: { ports: { n: { kind: 'Value', required: true, schema } } } };
  const retry = operation === 'retryFailed';
  const component = retry ? reactComponent(contract, () => {
    if (broken) throw Error('chart failed');
    renders.push(view.getSnapshot().generation);
    return <span>chart</span>;
  }) : { contract, connectorId: 'slow', implementation: 'slow' };
  runtime.registry.registerResourceSet(defineResourceSet({ id: 'replace', version: '1', components: [component] }));
  try {
    view = await runtime.createView({
      ports: { v: { kind: 'Value', schema: { type: 'string' } } },
      states: { n: { kind: 'State', schema, initial: 1 } },
      render: { id: 'chart', componentRef: 'Chart', inputs: { n: { '@path': '/states/n' } } },
    }, { inputs: { v: 'a' } });
    flushSync(() => root.render(<ViewstemView view={view} connectors={[connector]} ref={ref} />));
    const handle = ref.current;
    check(await outcome(handle.whenRendered()) === (retry ? 'INTERNAL_ERROR' : 'ok'), 'initial ' + operation);
    if (retry) broken = false;
    else {
      hold = true;
      view.getState('n').write(2);
      await started.promise;
    }
    // Replace before registration or after selection. The chart does not read v.
    const original = view.getSnapshot().generation;
    const previous = outcome(handle[operation]());
    for (let i = 0; i < turns; i++) await Promise.resolve();
    await view.setInputs({ v: 'b' });
    const oldResult = await previous;
    const current = await outcome(handle.whenRendered());
    check(oldResult === 'CANCELLED', operation + ' crossed into the next application: ' + oldResult);
    check(current === (retry ? 'INTERNAL_ERROR' : 'ok'), 'replacement display result for ' + operation);
    if (retry) {
      check(renders.every(generation => generation === original) && !target.querySelector('span'), 'old retry must not render the replacement');
      await handle.retryFailed();
      check(target.textContent === 'chart', 'new application can retry explicitly');
    }
  } finally {
    root.unmount();
    await runtime.dispose();
  }
}

async function ownedClosureAndSlots() {
  const target = document.querySelector('main'), root = createRoot(target), ref = createRef();
  const ready = Promise.withResolvers();
  let calls = 0;
  const source = { render: { id: 'label', componentRef: 'shadcn.Badge', inputs: { text: 'OK' } } };
  const render = () => flushSync(() => root.render(<ViewstemView source={source} resourceSets={[ui]} ref={ref}
    onReady={view => { calls++; ready.resolve(view.dispose()); }} />));
  try {
    render();
    await ready.promise;
    render();
    await new Promise(resolve => requestAnimationFrame(resolve));
    check(calls === 1 && !target.textContent && await outcome(ref.current.whenRendered()) === 'CANCELLED', 'disposed session stays closed');
    for (const names of [['body', 'body'], ['missing']]) {
      const errors = [];
      const set = defineResourceSet({ id: 'slots', version: '1', components: [
        reactComponent({ kind: 'Component', id: 'Box', spec: { slots: { body: {} } } },
          () => <section>{names.map((name, index) => <ViewstemSlot key={index} name={name} />)}</section>),
      ] });
      flushSync(() => root.render(<ViewstemView source={{ render: { id: 'box', componentRef: 'Box' } }}
        resourceSets={[set]} ref={ref} onError={d => errors.push(d.phase)} />));
      check(await outcome(ref.current.whenRendered()) === 'INTERNAL_ERROR' && errors.join() === 'render', 'invalid slot reported once');
    }
  } finally { root.unmount(); }
}

async function observerFailures() {
  const target = document.querySelector('main'), root = createRoot(target), ref = createRef();
  const source = { render: { id: 'label', componentRef: 'shadcn.Badge', inputs: { text: 'OK' } } };
  let calls = 0;
  const fail = () => { calls++; throw Error('observer'); };
  try {
    for (const observer of [fail, async () => fail()]) {
      flushSync(() => root.render(<ViewstemView source={source} resourceSets={[ui]} ref={ref} onReady={observer} />));
      await ref.current.whenRendered();
      check(target.textContent === 'OK', 'observer failure cannot invalidate preparation');
      flushSync(() => root.render(<ViewstemView source={source} ref={ref} onError={observer} />));
      check(await outcome(ref.current.whenRendered()) === 'REFERENCE_NOT_FOUND', 'preserve original preparation error');
    }
    check(calls === 4, 'all observers called once');
    // The consumer harness records page errors, including unhandled rejections.
    await new Promise(resolve => setTimeout(resolve, 0));
  } finally { root.unmount(); }
}

async function cleanupIsolation(replace) {
  const target = document.querySelector('main');
  const uncaught = [], diagnostics = [], runtime = createRuntime(), ref = createRef();
  const root = createRoot(target, { onCaughtError() {}, onUncaughtError: error => uncaught.push(error) });
  let hide, cleanupCalls = 0;
  const parent = reactComponent({ kind: 'Component', id: 'Parent', spec: { slots: { body: {} } } }, () => {
    const [shown, setShown] = useState(true);
    hide = () => setShown(false);
    return <section>{shown && <ViewstemSlot name="body" />}</section>;
  });
  const child = reactComponent({ kind: 'Component', id: 'Child', spec: {} }, () => {
    useLayoutEffect(() => () => { cleanupCalls++; throw Error('legend cleanup'); }, []);
    return <span>old child</span>;
  });
  const stable = reactComponent({ kind: 'Component', id: 'Stable', spec: {} }, () => <p>stable</p>);
  runtime.registry.registerResourceSet(defineResourceSet({ id: 'cleanup', version: '1', components: [parent, child, stable] }));
  const view = await runtime.createView({
    render: { id: 'parent', componentRef: 'Parent', slots: { body: [{ id: 'child', componentRef: 'Child' }] } },
  });
  const replacement = await runtime.createView({ render: { id: 'stable', componentRef: 'Stable' } });
  const show = (view, listener) => flushSync(() => root.render(<>
    <aside>app sibling</aside>
    <ViewstemView ref={ref} view={view} onError={diagnostic => diagnostics.push([listener, diagnostic.phase, diagnostic.nodeId])} />
  </>));
  try {
    show(view, 'initial');
    await ref.current.whenRendered();
    show(view, 'retiring');
    if (replace) show(replacement, 'replacement');
    else flushSync(hide);
    await ref.current.whenRendered();
    check(!!ref.current && target.querySelector('aside')?.textContent === 'app sibling', 'cleanup keeps the app sibling and display');
    check(cleanupCalls === 1 && !uncaught.length, 'cleanup runs once and remains isolated');
    check(JSON.stringify(diagnostics) === JSON.stringify([['retiring', 'dispose', 'child']]), 'cleanup reaches only the retiring listener once: ' + JSON.stringify(diagnostics));
    check(replace ? target.textContent === 'app siblingstable' : target.textContent === 'app sibling',
      'slot removal and replacement finish their display');
  } finally {
    root.unmount();
    await runtime.dispose();
  }
}

async function malformedSettings() {
  const target = document.querySelector('main'), runtime = createRuntime(), ref = createRef();
  const uncaught = [], diagnostics = [];
  const root = createRoot(target, { onUncaughtError: error => uncaught.push(error) });
  runtime.registry.registerResourceSet(ui);
  const view = await runtime.createView({ render: { id: 'badge', componentRef: 'shadcn.Badge', inputs: { text: 'OK' } } });
  try {
    for (const name of ['inputs', 'url', 'resourceSets', 'connectors']) {
      diagnostics.length = 0;
      const extra = { [name]: NaN };
      flushSync(() => root.render(<><aside>app sibling</aside><ViewstemView ref={ref} view={view}
        {...extra} onError={diagnostic => diagnostics.push([diagnostic.phase, diagnostic.error.code])} /></>));
      check(await outcome(ref.current.whenRendered()) === 'INVALID_DEFINITION', 'NaN ' + name + ' reports invalid preparation');
      check(JSON.stringify(diagnostics) === JSON.stringify([['prepare', 'INVALID_DEFINITION']]), 'one preparation diagnostic for NaN ' + name);
      check(!uncaught.length && target.textContent === 'app sibling', 'NaN settings preserve the app');
    }
  } finally {
    root.unmount();
    await runtime.dispose();
  }
}

export async function sessions() {
  // Start outside the runner button event so React does not flush at discrete event priority.
  await new Promise(resolve => requestAnimationFrame(resolve));
  await supersedeDuringPreparation();
  await latestProjectionDuringPreparation();
  await replaceInputsAfterHandleCall('whenRendered');
  for (const turns of [0, 1, 2, 3, 4, 5, 6, 7, 8]) await replaceInputsAfterHandleCall('retryFailed', turns);
  await ownedClosureAndSlots();
  await observerFailures();
  await cleanupIsolation(false);
  await cleanupIsolation(true);
  await malformedSettings();
  for (const borrowed of [true, false]) {
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const ready = [], errors = [], disposed = [];
    const connector = {
      id: 'delayed', accepts: () => true,
      mount(id) {
        return {
          update() {}, setPending() {},
          dispose() { if (id === 'A') { entered.resolve(); return release.promise.then(() => { throw Error('cleanup'); }); } },
        };
      },
    };
    const set = defineResourceSet({ id: 'session', version: '1', components: ['A', 'B', 'C'].map(id => ({
      contract: { kind: 'Component', id, spec: {} }, implementation: id, connectorId: connector.id,
    })) });
    const runtime = createRuntime();
    runtime.registry.registerResourceSet(set);
    const root = createRoot(document.querySelector('main')), ref = createRef();
    const configs = {};
    for (const id of ['A', 'B', 'C']) {
      const source = { render: { id, componentRef: id } };
      configs[id] = borrowed ? { view: await runtime.createView(source) } : { source, resourceSets: [set] };
    }
    const show = (id, extra = {}) => {
      flushSync(() => root.render(<ViewstemView ref={ref} {...configs[id]} connectors={[connector]}
        onReady={() => ready.push(id)} onError={d => errors.push(d.error.code)} {...extra} />));
      return outcome(ref.current.whenRendered());
    };
    try {
      check(await show('A') === 'ok', 'initial session');
      await show('A', { onError: d => disposed.push(d.phase) });
      const skipped = show('B');
      await entered.promise;
      const last = show('C');
      check(await skipped === 'CANCELLED', 'unstarted session must cancel immediately');
      await new Promise(resolve => requestAnimationFrame(resolve));
      check(ready.join() === 'A' && !errors.length, 'no attach while target is locked');
      release.resolve();
      check(await last === 'ok' && ready.join() === 'A,C', 'last session starts once');
      check(disposed.join() === 'dispose' && !errors.length, 'cleanup uses only the last A listener');
      if (borrowed) {
        for (const name of ['resourceSets', 'inputs', 'url']) {
          const shown = Promise.withResolvers();
          const mixed = await show('C', {
            [name]: name === 'resourceSets' ? [] : undefined,
            renderError: error => <p ref={node => { if (node) shown.resolve(node); }}>{error.code}</p>,
          });
          check(mixed === 'INVALID_DEFINITION', 'borrowed View rejects ' + name);
          const message = await shown.promise;
          check(message.isConnected && message.textContent === mixed, 'previous error committed');
          let previousErrors = 0;
          check(await show('C', { renderError: () => { previousErrors++; return null; } }) === 'ok', 'removing ' + name + ' restores the display');
          check(previousErrors === 0, 'a new setting must not inherit the old preparation error');
        }
      }
    } finally {
      release.resolve();
      root.unmount();
      if (borrowed) await configs.A.view.whenSettled(configs.A.view.initial);
      await runtime.dispose();
    }
  }
}
