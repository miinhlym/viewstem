import { createRef, StrictMode, useContext, useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { createRuntime, defineResourceSet } from '@viewstem/core';
import { createRenderer as domRenderer } from '@viewstem/dom';
import { createRenderer as svelteRenderer, svelteComponent, svelteConnector } from '@viewstem/svelte';
import { ViewstemView, reactComponent, ViewstemSlot } from '@viewstem/react';
import { ui } from '@viewstem/ui';
import { Accent, contract, dashboard, charts, Dashboard, SalesChart } from './dashboard.js';
import Layout from './Layout.svelte';
import SharedChart from './SharedChart.svelte';
import { sessions } from './sessions.js';

const target = document.querySelector('main');
const check = (ok, step) => { if (!ok) throw Error(step + ' — ' + target.innerHTML.slice(-800)); };
async function until(predicate, step) {
  for (let i = 0; i < 150; i++) {
    if (predicate()) return;
    await new Promise(resolve => requestAnimationFrame(resolve));
  }
  check(false, step);
}
const button = text => [...target.querySelectorAll('button')].find(b => b.textContent === text);
const tick = () => new Promise(resolve => requestAnimationFrame(resolve));
const result = promise => promise.then(() => 'ok', error => error.code);

async function shared() {
  // Only the chart binding changes: every host receives the original dashboard.
  const sourceBefore = JSON.stringify(dashboard);
  const domChart = { contract, connectorId: 'dom', implementation: {
    mount({ parent, anchor, node, emit, provideSlot }) {
      const figure = document.createElement('figure');
      const bar = document.createElement('button');
      const caption = document.createElement('figcaption');
      const legend = document.createElement('div');
      figure.append(bar, caption, legend);
      parent.insertBefore(figure, anchor);
      const release = provideSlot('legend', legend);
      const select = () => { void emit('select', null); };
      bar.addEventListener('click', select);
      const update = next => {
        bar.textContent = String(next.inputs.total);
        caption.textContent = next.inputs.selected ? 'Selected' : 'Select the bar';
      };
      update(node);
      return { update, setPending: pending => { bar.disabled = pending; }, dispose() {
        bar.removeEventListener('click', select);
        release();
        figure.remove();
      } };
    },
  } };
  for (const [name, create, binding] of [
    ['DOM', domRenderer, domChart],
    ['Svelte', svelteRenderer, svelteComponent(contract, SharedChart)],
    ['React', null, charts.components[0]],
  ]) {
    let actions = 0;
    const runtime = createRuntime({ authorize({ operation }) { if (operation === 'invoke') actions++; return true; } });
    runtime.registry.registerResourceSet(ui).registerResourceSet(defineResourceSet({
      id: 'shared-charts', version: '1', components: [binding],
    }));
    const view = await runtime.createView(dashboard);
    const renderer = create?.({ runtime });
    const root = !create && createRoot(target);
    const ref = createRef();
    if (root) flushSync(() => root.render(<ViewstemView ref={ref} view={view} />));
    const display = renderer ? renderer.attach(view, target) : ref.current;
    await display.whenRendered();
    check(button('12') && target.querySelector('figure')?.textContent.includes('Units sold'), name + ' initial chart and legend');
    check(target.querySelector('figcaption')?.textContent === 'Select the bar', name + ' initial selection');
    button('Last 7 days').click();
    await until(() => view.getState('period').read() === 7 && view.getState('total').read() === 84 && button('84'), name + ' week filter and derived chart');
    button('Today').click();
    await until(() => view.getState('period').read() === 1 && view.getState('total').read() === 12 && button('12'), name + ' today filter and derived chart');
    button('Last 7 days').click();
    await until(() => button('84'), name + ' repeat filter');
    const beforeSelect = actions;
    button('84').click();
    await until(() => view.getState('selected').read() === 1 && target.querySelector('figcaption')?.textContent === 'Selected', name + ' selection Action');
    await display.whenRendered();
    check(actions === beforeSelect + 1, name + ' exactly one selection Action');
    check(target.querySelectorAll('figure').length === 1 && target.querySelector('figure')?.textContent.includes('Units sold'), name + ' legend after updates');
    if (renderer) { await display.detach(); await renderer.dispose(); }
    else root.unmount();
    await until(() => !target.querySelector('button, figure') && !target.textContent.trim(), name + ' detach clears display');
    check(view.getState('total').read() === 84 && view.getState('selected').read() === 1, name + ' borrowed state survives');
    view.getState('period').write(2);
    await until(() => view.getState('total').read() === 24, name + ' borrowed View remains active');
    check(!target.querySelector('button, figure'), name + ' detached display stays empty');
    await view.dispose();
    await runtime.dispose();
  }
  check(JSON.stringify(dashboard) === sourceBefore, 'shared definition is unchanged');
}

async function example() {
  const root = createRoot(target);
  root.render(<StrictMode><Dashboard /></StrictMode>);
  await until(() => button('12') && target.textContent.includes('Units sold'), 'initial portal and legend');
  button('Last 7 days').click();
  await until(() => button('84'), 'Derived input');
  button('84').click();
  await until(() => target.textContent.includes('Selected'), 'chart Action');
  button('Change theme').click();
  await until(() => button('84')?.style.background === 'indigo', 'Context');
  check(target.querySelectorAll('figure').length === 1, 'StrictMode');
  root.unmount();
  check(!target.childNodes.length, 'unmount');
}

async function mixed() {
  const sets = defineResourceSet({ id: 'mixed', version: '1', dependencies: [ui, charts], components: [
    svelteComponent({ kind: 'Component', id: 'Layout', spec: {
      ports: { compact: { kind: 'Value', schema: { type: 'boolean' }, required: true } }, slots: { default: {} },
    } }, Layout),
  ] });
  const source = { ...dashboard, render: { id: 'layout', componentRef: 'Layout', inputs: { compact: false },
    slots: { default: [dashboard.render] } } };
  let view, ready = 0;
  const ref = createRef();
  const root = createRoot(target);
  flushSync(() => root.render(<StrictMode><ViewstemView ref={ref} source={source} resourceSets={[sets]}
    connectors={[svelteConnector]} onReady={v => { view = v; ready++; }} /></StrictMode>));
  await ref.current.whenRendered();
  check(ready === 1 && target.querySelector('[data-layout] figure')?.textContent.includes('Units sold'), 'mixed commit');
  await ref.current.whenSettled(view.initial);
  button('Last 7 days').click();
  await until(() => button('84'), 'mixed update');
  const handle = ref.current;
  root.unmount();
  check(await result(handle.whenRendered()) === 'CANCELLED', 'stale handle');
  await until(() => { try { view.getState('period').read(); return false; } catch { return true; } }, 'owned View disposal');
}

async function recovery() {
  let move, oldEmit;
  function Chart({ inputs, emit }) {
    const [position, setPosition] = useState(0);
    move = setPosition;
    if (useContext(Accent) === 'broken') throw Error('theme rejected');
    oldEmit = emit;
    return <section>{inputs.total}
      {position === 0 && <article><ViewstemSlot name="legend" /></article>}
      {position === 1 && <aside><ViewstemSlot name="legend" /></aside>}
    </section>;
  }
  const set = defineResourceSet({ id: 'custom', version: '1', components: [reactComponent(contract, Chart)] });
  const diagnostics = [];
  const root = createRoot(target, { onCaughtError() {} });
  const ref = createRef();
  let view;
  const render = theme => flushSync(() => root.render(<Accent.Provider value={theme}>
    <ViewstemView ref={ref} source={dashboard} resourceSets={[set, ui]} onReady={v => view = v}
      onError={d => diagnostics.push(d.phase)} />
  </Accent.Provider>));
  render('ok');
  await ref.current.whenRendered();
  const initial = await ref.current.whenSettled(view.initial);
  for (const position of [1, 2, 0]) {
    flushSync(() => move(position));
    await ref.current.whenRendered();
    const legend = target.querySelector(position === 1 ? 'aside' : 'article');
    check(position === 2 ? !target.textContent.includes('Units sold') : legend?.textContent.includes('Units sold'), 'slot ' + position);
  }
  const previous = oldEmit;
  render('broken');
  await until(() => diagnostics.includes('render'), 'failed portal');
  check(await result(ref.current.whenRendered()) !== 'ok', 'preserved failure');
  check(await ref.current.whenSettled(view.initial) === initial, 'cached initial report');
  render('ok');
  await Promise.all([ref.current.retryFailed(), ref.current.retryFailed()]);
  check(target.textContent.includes('Units sold') && diagnostics.length === 1, 'explicit recovery');
  check(await result(previous('select', null)) === 'CANCELLED', 'stale event');
  // A different ready input can arrive before the failed portal's commit is collected.
  render('broken');
  render('ok');
  view.getState('period').write(7);
  await until(() => target.querySelector('section')?.textContent.includes('84'), 'superseded failure');
  await ref.current.whenRendered();
  await view.dispose();
  await until(() => !target.querySelector('button'), 'external close');
  root.unmount();
}

async function retryDuringStateWrite() {
  // Cover a same-turn write, retry target selection and an already scheduled retry.
  for (const turns of [0, 2, 4]) {
    await runRetryDuringStateWrite(false, turns);
    await runRetryDuringStateWrite(true, turns);
  }
}

async function runRetryDuringStateWrite(failAgain, turns) {
  let broken = true;
  const errors = [];
  const runtime = createRuntime();
  const schema = { type: 'string' };
  const item = id => reactComponent({
    kind: 'Component', id, spec: { ports: { label: { kind: 'Value', required: true, schema } } },
  }, ({ inputs }) => {
    if (id === 'Chart' && broken) throw Error('chart failed');
    return <span data-item={id}>{inputs.label}</span>;
  });
  runtime.registry.registerResourceSet(defineResourceSet({ id: 'retry', version: '1', components: [
    reactComponent({ kind: 'Component', id: 'Pair', spec: { slots: { items: {} } } },
      () => <ViewstemSlot name="items" />),
    item('Chart'), item('Sibling'),
  ] }));
  const view = await runtime.createView({
    states: { label: { kind: 'State', schema, initial: 'A' } },
    render: { id: 'pair', componentRef: 'Pair', slots: { items: ['Chart', 'Sibling'].map(id => ({
      id, componentRef: id, inputs: { label: { '@path': '/states/label' } },
    })) } },
  });
  const ref = createRef();
  const root = createRoot(target, { onCaughtError() {} });
  try {
    flushSync(() => root.render(<ViewstemView view={view} ref={ref} onError={d => errors.push(d.error.code)} />));
    check(await result(ref.current.whenRendered()) === 'INTERNAL_ERROR', 'chart fails initially');
    broken = failAgain;
    const retry = ref.current.retryFailed();
    for (let i = 0; i < turns; i++) await Promise.resolve();
    view.getState('label').write('B');
    const retried = await result(retry);
    const rendered = await result(ref.current.whenRendered());
    const items = view.getSnapshot().roots[0].slots.items;
    check(items.length === 2 && items.every(node => node.inputs.label === 'B'), 'both inputs advance to B');
    check(target.querySelector('[data-item="Sibling"]')?.textContent === 'B', 'healthy sibling shows B');
    const chart = target.querySelector('[data-item="Chart"]');
    if (failAgain) {
      check(!chart && rendered === 'INTERNAL_ERROR', 'the new projection still fails');
      check(retried === 'INTERNAL_ERROR', 'retry reports the remaining display failure');
      check(errors.join() === 'INTERNAL_ERROR,INTERNAL_ERROR', 'one diagnostic per failed projection');
    } else {
      check(retried === 'ok' && rendered === 'ok' && chart?.textContent === 'B', 'retry recovers with B');
      check(errors.join() === 'INTERNAL_ERROR', 'only the initial chart failed');
    }
  } finally {
    root.unmount();
    await runtime.dispose();
  }
}

async function registeredContract() {
  const root = createRoot(target), ref = createRef(), runtime = createRuntime();
  const schema = { type: 'integer' };
  const spec = { slots: { legend: {} }, ports: { count: { kind: 'State', schema, required: true } } };
  const set = defineResourceSet({ id: 'snapshot', version: '1', components: [
    reactComponent({ kind: 'Component', id: 'Counter', spec }, ({ inputs }) =>
      <figure>{inputs.count.read()}<ViewstemSlot name="legend" /></figure>),
    reactComponent({ kind: 'Component', id: 'Label', spec: {} }, () => <span> units</span>),
  ] });
  runtime.registry.registerResourceSet(set);
  const view = await runtime.createView({ states: { count: { kind: 'State', schema, initial: 1 } },
    render: { id: 'counter', componentRef: 'Counter', inputs: { count: { '@path': '/states/count' } },
      slots: { legend: [{ id: 'label', componentRef: 'Label' }] } } });
  try {
    for (const key of [1, 2]) {
      flushSync(() => root.render(<ViewstemView key={key} view={view} ref={ref} />));
      await ref.current.whenRendered();
      check(target.textContent === key + ' units', 'registered slot on attachment ' + key);
      if (key === 1) {
        delete spec.slots.legend;
        spec.ports.count.kind = 'Value';
      }
      view.getState('count').write(key + 1);
      await until(() => target.textContent === (key + 1) + ' units', 'registered State port refresh ' + key);
    }
  } finally { root.unmount(); await view.dispose(); }
}

async function withdrawnEvents() {
  const root = createRoot(target), ref = createRef();
  const runtime = createRuntime();
  let change, oldChild, sibling;
  const action = { events: { select: { schema: true } } };
  const schema = { type: 'integer' };
  const on = value => ({ select: {
    action: { ports: { target: { kind: 'State', schema, required: true } },
      steps: [{ kind: 'SetState', target: { '@path': '/ports/target' }, value }] },
    inputs: { target: { '@path': '/states/selected' } },
  } });
  runtime.registry.registerResourceSet(defineResourceSet({ id: 'events', version: '1', components: [
    reactComponent({ kind: 'Component', id: 'Panel', spec: { slots: { body: {}, fixed: {} } } }, () => {
      const [key, setKey] = useState(1);
      change = setKey;
      return <section>{key > 0 && <ViewstemSlot key={key} name="body" />}<ViewstemSlot name="fixed" /></section>;
    }),
    reactComponent({ kind: 'Component', id: 'Child', spec: action }, ({ emit }) => {
      oldChild = emit;
      return <span>child</span>;
    }),
    reactComponent({ kind: 'Component', id: 'Sibling', spec: action }, ({ emit }) => {
      sibling = emit;
      return <aside>fixed</aside>;
    }),
  ] }));
  const view = await runtime.createView({ states: { selected: { kind: 'State', schema, initial: 0 } },
    render: { id: 'panel', componentRef: 'Panel', slots: {
      body: [{ id: 'child', componentRef: 'Child', on: on(1) }],
      fixed: [{ id: 'fixed', componentRef: 'Sibling', on: on(2) }],
    } } });
  try {
    flushSync(() => root.render(<ViewstemView view={view} ref={ref} />));
    await ref.current.whenRendered();
    const emitSibling = sibling;
    for (const key of [2, 0]) {
      const saved = oldChild;
      flushSync(() => change(key));
      const stale = result(saved('select', null));
      check(await stale === 'CANCELLED' && view.getState('selected').read() === 0, 'withdrawn event must not start an Action');
      await ref.current.whenRendered();
      check(!!target.querySelector('span') === !!key, 'slot placement after withdrawal');
    }
    await emitSibling('select', null);
    check(view.getState('selected').read() === 2, 'unaffected sibling remains active');
  } finally { root.unmount(); await runtime.dispose(); }
}

async function lateSlot() {
  let ready = false, resume, siblingRenders = 0;
  const gate = new Promise(resolve => { resume = resolve; });
  function Delayed() {
    if (!ready) throw gate;
    return <article><ViewstemSlot name="legend" /></article>;
  }
  function Sibling() {
    siblingRenders++;
    return <span>Ready</span>;
  }
  const set = defineResourceSet({ id: 'delayed', version: '1', components: [
    reactComponent(contract, Delayed),
    reactComponent({ kind: 'Component', id: 'Sibling', spec: {} }, Sibling),
  ] });
  const source = structuredClone(dashboard);
  source.render.slots.default.push({ id: 'sibling', componentRef: 'Sibling' });
  const ref = createRef();
  const root = createRoot(target);
  flushSync(() => root.render(<ViewstemView ref={ref} source={source} resourceSets={[ui, set]} />));
  await ref.current.whenRendered();
  check(target.textContent.includes('Ready') && !target.querySelector('article'), 'Suspense fallback');
  const before = siblingRenders;
  ready = true;
  resume();
  await until(() => target.querySelector('article'), 'Suspense resolved');
  await ref.current.whenRendered();
  check(target.querySelector('article').textContent === 'Units sold', 'late slot complete');
  check(before === siblingRenders, 'late slot did not render sibling');
  root.unmount();
}

async function preparation() {
  const ref = createRef();
  const root = createRoot(target);
  let ready = 0, errors = 0, firstWait;
  const onReady = () => { ready++; };
  function App() {
    useLayoutEffect(() => { firstWait = result(ref.current.whenRendered()); }, []);
    return <ViewstemView source={dashboard} resourceSets={[ui, charts]} ref={ref} onReady={onReady} />;
  }
  flushSync(() => root.render(<App />));
  check(await firstWait === 'ok' && ready === 1, 'layout wait');
  const old = ref.current;
  const bad = { ...svelteConnector, id: 'react' };
  const render = () => flushSync(() => root.render(<ViewstemView ref={ref} source={dashboard} connectors={[bad]}
    onReady={onReady} onError={() => errors++} renderError={e => <p>{e.code}</p>} />));
  render();
  check(await result(old.whenRendered()) === 'CANCELLED', 'replaced handle');
  check(await result(ref.current.whenRendered()) === 'INVALID_DEFINITION', 'duplicate connector');
  await until(() => target.textContent === 'INVALID_DEFINITION', 'preparation error screen');
  render();
  await tick();
  check(errors === 1 && ready === 1, 'prepare once');
  root.unmount();

  const early = createRoot(target);
  flushSync(() => early.render(<ViewstemView source={dashboard} pending="Loading" ref={ref}
    resourceSets={[ui, charts]} onReady={onReady} onError={() => errors++} />));
  const pending = result(ref.current.whenRendered());
  check(target.textContent === 'Loading', 'preparation pending');
  early.unmount();
  check(await pending === 'CANCELLED', 'early unmount');
  await tick();
  check(ready === 1 && errors === 1 && !target.childNodes.length, 'no stale callbacks');
}

async function readyCommit() {
  const source = { render: { id: 'badge', componentRef: 'shadcn.Badge', inputs: { text: 'OK' } } };
  const runtime = createRuntime();
  runtime.registry.registerResourceSet(ui);
  const view = await runtime.createView(source);
  try {
    for (const props of [{ source, resourceSets: [ui] }, { view }]) {
      const root = createRoot(target), ref = createRef();
      try {
        let waits;
        flushSync(() => root.render(<ViewstemView {...props} ref={ref} pending={<button>Cancel</button>}
          onReady={v => {
            const handle = ref.current;
            waits = Promise.all([handle.whenRendered(), handle.whenSettled(v.initial)].map(async wait => {
              await wait;
              return target.textContent;
            }));
          }} />));
        await until(() => waits, 'ready callback');
        check((await waits).every(text => text === 'OK'), 'pending removed before both waits resolve');
      } finally { root.unmount(); }
    }
  } finally { await runtime.dispose(); }
}

async function retiringDashboard() {
  for (const replace of [true, false]) {
    const root = createRoot(target), ref = createRef();
    const started = Promise.withResolvers(), finish = Promise.withResolvers();
    let domEmit, chartEmit, cleanupEvent, calls = 0;
    const rejections = [];
    const onRejection = event => rejections.push(event.reason?.code);
    window.addEventListener('unhandledrejection', onRejection);
    const runtime = createRuntime({ authorize({ operation }) {
      if (operation === 'invoke') calls++;
      return true;
    } });
    const probe = { contract: { kind: 'Component', id: 'Probe', spec: {
      events: { change: { schema: true }, hold: { schema: true } },
    } }, connectorId: 'dom', implementation: { mount({ emit }) {
      domEmit = emit;
      return { update() {}, setPending() {}, dispose() {} };
    } } };
    const chart = reactComponent(contract, props => {
      chartEmit = props.emit;
      const emit = domEmit;
      useLayoutEffect(() => () => { cleanupEvent = result(emit('change', null)); }, []);
      return <SalesChart {...props} />;
    });
    runtime.registry.registerResourceSet(ui).registerResourceSet(defineResourceSet({
      id: 'retirement', version: '1', components: [probe, chart],
      actions: [{ definition: { kind: 'Action', id: 'hold', spec: { output: { schema: { type: 'integer' } } } },
        implementation: async () => { started.resolve(); await finish.promise; return 42; } }],
    }));
    const source = structuredClone(dashboard);
    const children = source.render.slots.default;
    children.unshift({ id: 'probe', componentRef: 'Probe', on: {
      change: children.find(node => node.id === 'week').on.click, hold: { actionRef: 'hold' },
    } });
    const a = await runtime.createView(source), b = await runtime.createView(source);
    const show = view => flushSync(() => root.render(<ViewstemView ref={ref} view={view} />));
    const unchanged = view => view.getState('period').read() === 1 && view.getState('selected').read() === 0;
    try {
      show(a);
      await ref.current.whenRendered();
      const oldButton = button('Last 7 days'), oldEmit = domEmit;
      const oldBar = button('12'), oldChart = chartEmit;
      const running = oldEmit('hold', null);
      await started.promise;
      if (replace) show(b);
      else root.unmount();
      oldButton.click();
      oldBar.click(); // The example intentionally uses void emit(...).
      const cancelledChart = result(oldChart('select', null));
      const immediate = result(oldEmit('change', null));
      finish.resolve();
      check(await running === 42, 'already started Action finishes on borrowed View');
      if (replace) await ref.current.whenRendered();
      await tick();
      check(await cancelledChart === 'CANCELLED', 'awaited chart emit immediately after close');
      check(await immediate === 'CANCELLED', 'DOM emit immediately after close');
      check(await cleanupEvent === 'CANCELLED', 'DOM emit during chart layout cleanup');
      oldButton.click();
      oldBar.click();
      check(await result(oldChart('select', null)) === 'CANCELLED', 'chart emit after cleanup');
      check(await result(oldEmit('change', null)) === 'CANCELLED', 'DOM emit after cleanup');
      await tick();
      check(!rejections.length, 'unhandled chart rejection: ' + rejections.join());
      check(calls === 1 && unchanged(a) && unchanged(b), 'retired dashboard cannot start Actions');
      if (replace) {
        button('Last 7 days').click();
        await until(() => button('84'), 'new dashboard period');
        button('84').click();
        await until(() => b.getState('selected').read() === 1, 'new dashboard selection');
        check(unchanged(a) && calls === 3, 'only the new dashboard handles events');
      }
    } finally {
      window.removeEventListener('unhandledrejection', onRejection);
      finish.resolve();
      if (ref.current) root.unmount();
      await runtime.dispose();
    }
  }
}

async function independentDisplays() {
  const runtime = createRuntime();
  runtime.registry.registerResourceSet(ui).registerResourceSet(charts);
  const view = await runtime.createView(dashboard);
  const root = createRoot(target);
  const first = createRef(), second = createRef();
  const show = both => flushSync(() => root.render(<>
    {both && <Accent.Provider value="red"><ViewstemView ref={first} view={view} /></Accent.Provider>}
    <Accent.Provider value="blue"><ViewstemView ref={second} view={view} /></Accent.Provider>
  </>));
  show(true);
  await Promise.all([first.current.whenRendered(), second.current.whenRendered()]);
  const colors = () => [...target.querySelectorAll('figure button')].map(b => b.style.background).join();
  check(colors() === 'red,blue', 'per display context');
  show(false);
  button('Last 7 days').click();
  await until(() => button('84') && colors() === 'blue', 'detach one display');
  root.unmount();
  await view.dispose();
  await runtime.dispose();
}

window.runChecks = async () => {
  for (const scenario of [shared, example, mixed, recovery, retryDuringStateWrite, registeredContract, withdrawnEvents, lateSlot, preparation, readyCommit, retiringDashboard, independentDisplays, sessions]) {
    try { await scenario(); await tick(); }
    catch (cause) { throw Error(scenario.name + ': ' + (cause.stack || JSON.stringify(cause))); }
  }
};
