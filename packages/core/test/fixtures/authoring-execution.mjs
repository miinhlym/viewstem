import { createRegistry, createRuntime, defineResourceSet, getAuthoringContracts } from '@viewstem/core';
import { createHttpExecutor } from '@viewstem/core/http';
import { bindTestComponents } from './components.mjs';

const path = value => ({ '@path': value });
const call = (name, args) => ({ '@call': name, args });
const stringCalls = {
  concat: value => call('concat', [value.slice(0, 1), value.slice(1)]),
  formatString: value => call('formatString', { value }),
};
const text = { type: 'string' };
const boolean = { type: 'boolean' };
const integer = { type: 'integer' };
const row = { type: 'object', properties: { id: integer }, required: ['id'] };
const rows = { type: 'array', items: row };
const labels = { type: 'array', items: text };
const bindings = { type: 'object', properties: { text }, required: ['text'], additionalProperties: false };
const port = schema => ({ kind: 'Value', required: true, schema });
const component = (id, spec) => ({ kind: 'Component', id, spec });
// Each expected pointer is independent of the encoder in the example.
const escapedPorts = [
  ['a~1b', '/ports/a~01b', 'first'], ['a/b', '/ports/a~1b', 'second'], ['group/label~v', '/ports/group~1label~0v', 'third'],
];
const ordinaryPorts = { rows: port(rows), labels: port(labels), row: port(row), bindings: port(bindings), label: port(text) };
const collectionPorts = { ...ordinaryPorts, ...Object.fromEntries(escapedPorts.map(([name]) => [name, port(text)])) };
const collectionInputs = {
  rows: [{ id: 1 }], labels: ['label'], row: { id: 1 }, bindings: { text: 'label' }, label: 'label',
  ...Object.fromEntries(escapedPorts.map(([name, , value]) => [name, value])),
};
const collectionPaths = new Map([
  ...Object.keys(ordinaryPorts).map(name => ['/ports/' + name, name]),
  ...escapedPorts.map(([name, pointer]) => [pointer, name]),
]);
const emptyQuery = { sources: {}, transform: { input: [] } };
const panel = { id: 'panel', componentRef: 'Panel' };
const collectionTarget = { text: port(text), 'group/label~v': { kind: 'Value', schema: text } };
const functions = [
  { name: 'formatLabel', inputs: [text], output: text, run: value => value },
  { name: 'isReady', inputs: [text], output: boolean, run: value => value === 'ready' },
  { name: 'isEnabled', inputs: [], output: boolean, run: () => true },
  // A host can publish these CEL names, but they must not be offered as Boolean template calls.
  ...Object.keys(stringCalls).map(name => ({ name, inputs: [text], output: boolean, run: () => true })),
  { name: 'makeRows', inputs: [], output: rows, run: () => collectionInputs.rows },
  { name: 'makeLabels', inputs: [], output: labels, run: () => collectionInputs.labels },
  { name: 'makeInputs', inputs: [text], output: bindings, run: value => ({ text: value }) },
];

async function withView(runtime, spec, inputs, read) {
  const view = await runtime.createView(spec, { inputs });
  try { return read(view, await view.whenSettled(view.initial)); }
  finally { await view.dispose(); }
}

function equal(actual, expected, site) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`Unexpected ${site} result ${JSON.stringify(actual)} (expected ${JSON.stringify(expected)})`);
  }
}

async function executeHttpSuggestions(paths) {
  const inputs = { headerMap: { probe: 'headers' }, paramMap: { probe: 7 }, label: '/port-value', limit: 11 };
  const token = '/token-value';
  const secret = 'secret-value';
  const expectedPaths = {
    '/ports/headerMap': inputs.headerMap, '/ports/paramMap': inputs.paramMap,
    '/ports/label': inputs.label, '/ports/limit': inputs.limit, '/secrets/key': secret,
    '/auth': { token }, '/auth/token': token,
  };
  const auth = request => ({ kind: 'Login', request, token: path('/response/body/token') });
  const loginRequest = { method: 'POST', path: '/login' };
  const queryRequest = { method: 'GET', path: '/items' };
  let sent = [];
  const execute = createHttpExecutor({
    authorize: () => true,
    resolveSecret: name => name === 'fixture' ? secret : undefined,
    transport: async (url, { headers }) => {
      sent.push({ pathname: url.pathname, headers, params: Object.fromEntries(url.searchParams) });
      return Response.json({ token });
    },
  });
  async function send(site, fields) {
    sent = [];
    const datasource = { kind: 'Http', baseUrl: 'https://example.test', secrets: { key: 'fixture' } };
    if (site === 'login') datasource.auth = auth({ ...loginRequest, ...fields });
    if (site === 'queryWithAuth') datasource.auth = auth(loginRequest);
    const request = site === 'login' ? queryRequest : { ...queryRequest, ...fields };
    try {
      await execute({ version: 1, datasource, request, inputs });
    } catch (error) {
      throw new Error(`HTTP ${site} failed for ${JSON.stringify(fields)}: ${error.code ?? error.message}`, { cause: error });
    }
    return site === 'login' ? sent[0] : sent.at(-1);
  }
  let count = 0;
  for (const site of ['login', 'queryWithAuth', 'queryWithoutAuth']) {
    for (const field of ['headers', 'params']) {
      const { whole, values, valueCalls } = paths[site][field];
      const members = [
        ...values.map(pointer => [path(pointer), expectedPaths[pointer]]),
        ...valueCalls.map(name => [stringCalls[name]('member-value'), 'member-value']),
      ];
      const cases = [
        ...whole.map(pointer => [path(pointer), expectedPaths[pointer]]),
        ...members.map(([expression, value]) => [{ probe: expression }, { probe: value }]),
      ];
      for (const [expression, expected] of cases) {
        const request = await send(site, { [field]: expression });
        const entries = Object.entries(expected);
        if (Object.keys(request[field]).length !== entries.length
          || entries.some(([key, value]) => request[field][key] !== String(value))) {
          throw new Error(`Unexpected transport ${field} for ${site}: ${JSON.stringify(expression)}`);
        }
        count++;
      }
    }
  }
  for (const [site, addresses] of [['login', paths.loginAddress], ['queryWithAuth', paths.queryAddress]]) {
    for (const pointer of addresses) {
      const actual = await send(site, { path: path(pointer) });
      if (actual.pathname !== expectedPaths[pointer]) throw new Error(`Unexpected ${site} path for ${pointer}`);
      count++;
    }
  }
  return count;
}

async function executeConditions(runtime, suggestions) {
  const selected = [
    ...suggestions.topLevel.paths.map(path),
    ...suggestions.topLevel.host.map(name => call(name, name === 'isReady' ? ['ready'] : [])),
    ...suggestions.stringArgument.builtIn.map(name => call('isReady', [stringCalls[name]('ready')])),
    ...suggestions.stringArgument.host.map(name => call('isReady', [call(name, ['ready'])])),
  ];
  const ports = { ready: port(boolean) };
  const inputs = { ready: true };
  for (const condition of selected) {
    await runtime.invokeAction({ inputs, action: { ports, steps: [
      { kind: 'If', condition, then: [], else: [{ kind: 'Assert', condition: false }] }, { kind: 'Assert', condition },
    ] } });
    await withView(runtime, {
      ports, queries: { auto: { query: emptyQuery, autoRefreshWhen: condition }, gate: { query: emptyQuery, executeWhen: condition } },
      render: { ...panel, when: condition, slots: { default: [{ ...panel, id: 'child', when: condition }] } },
    }, inputs, (view, report) => {
      const [root] = view.getSnapshot().roots;
      if (report.queryErrors.length || view.getQuery('auto').getSnapshot().status !== 'success'
        || view.getQuery('gate').getSnapshot().status !== 'success'
        || root?.status !== 'ready' || root.slots.default[0]?.status !== 'ready') {
        throw new Error(`Condition did not run at every View and Query site: ${JSON.stringify(condition)}`);
      }
    });
  }
  return selected.length;
}

async function executeCollections(runtime, suggestions) {
  const ports = collectionPorts;
  const inputs = collectionInputs;
  const query = (input, step) => ({ ports, sources: {}, transform: { input, ...(step && { steps: [step] }) } });
  const join = right => query([{ id: 1 }], { kind: 'Join', right, on: [{ left: 'id', right: 'id' }] });
  const concat = entry => query([], { kind: 'Concat', with: [entry] });
  const repeat = (items, key = 'one') => ({ ...panel, slots: { default: [
    { id: 'entry', componentRef: 'Item', repeat: { items, as: 'item', key }, inputs: { value: path('/repeat/item') } },
  ] } });
  const nested = value => ({
    ports, sources: { child: {
      inputs: value, query: { ...emptyQuery, ports: collectionTarget, transform: { input: path('/ports/text') } },
    } }, transform: { input: path('/sources/child') },
  });
  const inspect = (spec, read) => withView(runtime, { ports, ...spec }, inputs, read);
  const queryResult = spec => inspect({ render: panel, queries: { probe: {
    query: spec, inputs: Object.fromEntries([...collectionPaths].map(([pointer, name]) => [name, path(pointer)])),
  } } }, (view, report) => report.queryErrors.length
    ? { error: report.queryErrors[0].error.code } : { data: view.getQuery('probe').getSnapshot().data });
  const renderRoot = render => inspect({ render }, view => view.getSnapshot().roots[0]);
  const textNode = value => ({ id: 'text', componentRef: 'Text', inputs: value });
  const item = async render => {
    const root = await renderRoot(render);
    return root.slots.default.map(child => child.inputs.value);
  };
  const returned = { formatLabel: 'label', makeRows: inputs.rows, makeLabels: inputs.labels, makeInputs: inputs.bindings };
  function examples({ paths, builtIn, host }, expectedNames) {
    return [
      ...paths.map((pointer, index) => {
        const name = expectedNames?.[index] ?? collectionPaths.get(pointer);
        if (name === undefined) throw new Error(`Unexpected port path ${pointer}`);
        return [path(pointer), inputs[name]];
      }),
      ...builtIn.map(name => [stringCalls[name]('label'), 'label']),
      ...host.map(name => [call(name, ['formatLabel', 'makeInputs'].includes(name) ? ['label'] : []), returned[name]]),
    ];
  }
  const queryCases = [
    ['joinRight', suggestions.joinRight, (expr, output) => [join(expr), output]],
    ['joinRow', suggestions.joinRow, (expr, output) => [join([expr]), [output]]],
    ['joinValue', suggestions.joinValue, (expr, output) => [join([{ id: 1, text: expr }]), [{ id: 1, text: output }]]],
    ['concatArray', suggestions.concatArray, (expr, output) => [concat(expr), output]],
    ['concatValue', suggestions.concatValue, (expr, output) => [concat([expr]), [output]]],
    ['queryInputs.whole', suggestions.queryInputs.whole, (expr, output) => [nested(expr), output.text]],
    ['queryInputs.value', suggestions.queryInputs.value, (expr, output) => [nested({ text: expr }), output]],
  ];
  async function verify(cases, read, expected = value => value) {
    let count = 0;
    for (const [site, candidates, place, expectedNames] of cases) {
      for (const [expr, output] of examples(candidates, expectedNames)) {
        const [spec, value] = place(expr, output);
        equal(await read(spec), expected(value), site);
        count++;
      }
    }
    return count;
  }
  const queryCount = await verify(queryCases, queryResult, data => ({ data }));
  const repeatCount = await verify([
    ['repeatItems', suggestions.repeatItems, (expr, data) => [repeat(expr), data]],
    ['repeatValue', suggestions.repeatValue, (expr, data) => [repeat([expr]), [data]]],
    ['repeatKey', suggestions.repeatKey, expr => [repeat(inputs.rows, expr), inputs.rows]],
  ], item);
  const renderCount = await verify([
    ['renderInputs.whole', suggestions.renderInputs.whole, (expr, data) => [textNode(expr), data.text]],
    // Compare the actual View values with the source port names, even if two emitted paths collide.
    ['renderInputs.value', suggestions.renderInputs.value, (expr, data) => [textNode({ text: expr }), data],
      ['label', ...escapedPorts.map(([name]) => name)]],
  ], async node => (await renderRoot(node)).inputs.text);

  for (const makeString of Object.values(stringCalls)) {
    const expr = makeString('label');
    equal(await queryResult(join(expr)), { error: 'TYPE_MISMATCH' }, 'Join with string');
    equal(await queryResult(concat(expr)), { error: 'TYPE_MISMATCH' }, 'Concat with string');
    equal(await queryResult(nested(expr)), { error: 'INVALID_DEFINITION' }, 'Query inputs as string');
    let repeatError;
    try { await renderRoot(repeat(expr)); } catch (error) { repeatError = error.code; }
    equal(repeatError, 'TYPE_MISMATCH', 'Repeat with string');
    equal((await renderRoot(textNode(expr))).error?.code, 'INVALID_DEFINITION', 'Rendered inputs as string');
  }
  equal(await queryResult(join(['label'])), { error: 'TYPE_MISMATCH' }, 'Join with non-record rows');
  return { query: queryCount, view: repeatCount + renderCount };
}

async function executeInputContracts(authoringExample) {
  const withId = { ...bindings, properties: { text, id: integer }, required: ['text', 'id'] };
  const labelRef = { kind: 'Value', required: true, typeRef: 'Label' };
  const textOnly = { text: labelRef };
  const requiredId = { ...textOnly, id: port(integer) };
  const optionalId = { ...textOnly, id: { kind: 'Value', schema: integer } };
  const sources = {
    textOnly: [bindings, { text: 'plain' }],
    withId: [withId, { text: 'with id', id: 7 }],
    maybeId: [{ ...withId, required: ['text'] }, { text: 'optional id' }],
    wrongId: [{ ...withId, properties: { text, id: text } }, { text: 'wrong id', id: '7' }],
    open: [{ ...bindings, additionalProperties: true }, { text: 'extra', extra: 1 }],
    other: [text, 'correct'],
  };
  const cases = [
    { name: 'text only', target: textOnly, outerLabel: true, whole: ['textOnly'], values: ['other'],
      rejected: [['withId', 'INVALID_DEFINITION'], ['open', 'INVALID_DEFINITION']] },
    { name: 'required id', target: requiredId, whole: ['withId'], values: ['other'],
      rejected: [['textOnly', 'INPUT_NOT_READY', 'INVALID_DEFINITION'], ['maybeId', 'INPUT_NOT_READY', 'INVALID_DEFINITION'],
        ['wrongId', 'TYPE_MISMATCH']] },
    { name: 'optional id', target: optionalId, whole: ['textOnly', 'withId', 'maybeId'], values: ['other'], rejected: [] },
    { name: 'integer text', target: { text: port(integer) }, outerLabel: true, whole: [], values: ['label'], rejected: [] },
  ];
  let queryRuns = 0, viewRuns = 0;
  const toPath = name => '/ports/' + name;
  for (const { name, target, outerLabel, whole, values, rejected } of cases) {
    const available = outerLabel ? { ...sources, label: [integer, 9] } : sources;
    const ports = Object.fromEntries(Object.entries(available).map(([key, [schema]]) => [key, port(schema)]));
    const inputs = Object.fromEntries(Object.entries(available).map(([key, [, value]]) => [key, value]));
    const child = { ...emptyQuery, ports: target, transform: { input: path('/ports/text') } };
    const query = nestedInputs => ({ ports, sources: { nested: { query: child, inputs: nestedInputs } },
      transform: { input: path('/sources/nested') },
    });
    const registry = createRegistry({ resources: [{ kind: 'Type', id: 'Label', spec: { schema: text } }] });
    bindTestComponents(registry, [component('Panel', {}), component('app.Button', { ports: target })]);
    const runtime = createRuntime({ registry });
    const runQuery = value => withView(runtime, { ports, render: panel, queries: { probe: {
      query: query(value), inputs: Object.fromEntries(Object.keys(ports).map(key => [key, path(toPath(key))])),
    } } }, inputs, (view, report) => {
      queryRuns++;
      return report.queryErrors.length
        ? { error: report.queryErrors[0].error.code } : { data: view.getQuery('probe').getSnapshot().data };
    });
    const runView = value => withView(runtime, { ports, render: { id: 'button', componentRef: 'app.Button', inputs: value } },
      inputs, view => {
        viewRuns++;
        const [root] = view.getSnapshot().roots;
        return root.error ? { error: root.error.code } : { inputs: root.inputs };
      });
    try {
      const selection = { components: ['app.Button'] };
      const { collections: { queryInputs, renderInputs } } =
        authoringExample(registry, query({ text: 0 }), ports, selection);
      const builtIn = values.includes('other') ? Object.keys(stringCalls) : [];
      const expected = { whole: { paths: whole.map(toPath), builtIn: [], host: [] },
        value: { paths: values.map(toPath), builtIn, host: [] },
      };
      equal(queryInputs, expected, name + ' Query suggestions');
      equal(renderInputs, expected, name + ' View suggestions');
      for (const key of whole) {
        const expression = path(toPath(key));
        equal(await runQuery(expression), { data: inputs[key].text }, name + ' Query ' + key);
        equal(await runView(expression), { inputs: inputs[key] }, name + ' View ' + key);
      }
      const verifyValue = async (expression, value) => {
        const binding = { text: expression, ...(target.id?.required && { id: 7 }) };
        equal(await runQuery(binding), { data: value }, name + ' Query individual value');
        equal(await runView(binding), { inputs: { ...binding, text: value } }, name + ' View individual value');
      };
      for (const key of values) await verifyValue(path(toPath(key)), inputs[key]);
      for (const fn of builtIn) await verifyValue(stringCalls[fn]('correct'), 'correct');
      if (outerLabel && !values.includes('label')) {
        const binding = { text: path('/ports/label') };
        equal(await runQuery(binding), { error: 'TYPE_MISMATCH' }, name + ' Query rejects integer label');
        equal(await runView(binding), { error: 'TYPE_MISMATCH' }, name + ' View rejects integer label');
      }
      for (const [key, queryError, viewError = queryError] of rejected) {
        const expression = path(toPath(key));
        equal(await runQuery(expression), { error: queryError }, name + ' Query rejects ' + key);
        equal(await runView(expression), { error: viewError }, name + ' View rejects ' + key);
      }
    } finally { await runtime.dispose(); }
  }
  return { query: queryRuns, view: viewRuns };
}

const inlineQuery = {
  ports: { outerLabel: port(text), 'a~1b': port(text) }, transform: { input: path('/sources/nested') },
  sources: {
    outerItems: { query: emptyQuery },
    nested: {
      query: { ports: collectionTarget, sources: { innerItems: { query: emptyQuery } },
        transform: { input: path('/sources/innerItems') } },
      inputs: { text: path('/ports/outerLabel') },
    },
  },
};

export async function runAuthoringChecks(authoringExample) {
  const calls = { cel: 0, renderer: 0, resolveResource: 0, authorize: 0, secret: 0, transport: 0 };
  const unexpected = name => () => { calls[name]++; throw new Error(`A contract lookup called ${name}`); };
  const button = (id, schema) => component(id, {
    ports: { text: port(schema) }, slots: { icon: {} }, events: { click: { schema } },
  });
  const trackedFunctions = functions.map(fn => ({ ...fn, run: (...args) => {
    calls.cel++;
    return fn.run(...args);
  } }));
  const registry = createRegistry({ functions: trackedFunctions });
  bindTestComponents(registry, [button('app.Button', text), button('app.Internal', text),
    component('Panel', { slots: { default: {} } }), component('Item', { ports: { value: port(true) } }),
    component('Text', { ports: { text: port(text) } })], set => defineResourceSet({
    ...set, components: set.components.map(binding => binding.contract.id.startsWith('app.')
      ? { ...binding, implementation: unexpected('renderer') } : binding),
  }));
  const runtime = createRuntime({ registry, resourceResolver: unexpected('resolveResource'),
    http: { authorize: unexpected('authorize'), resolveSecret: unexpected('secret'), transport: unexpected('transport') },
  });
  try {
    const selection = { components: ['app.Button', 'app.Chart'], celFunctions: functions.map(fn => fn.name) };
    const { contracts: before, ...suggestions } = authoringExample(runtime.registry, inlineQuery, collectionPorts, selection);
    const number = { type: 'number' };
    const other = createRegistry({ componentContracts: [button('app.Button', number)],
      functions: [{ ...functions[0], inputs: [number], run: unexpected('cel') }],
    });
    const otherHost = getAuthoringContracts(other, selection);
    const probe = (host, options = selection, ports = collectionPorts) => {
      const { contracts, ...result } = authoringExample(host, inlineQuery, ports, options);
      return {
        ...result,
        readyStatus: contracts.celFunctions.host.find(entry => entry.name === 'isReady')?.status ?? 'notSelected',
        buttonStatus: contracts.components.find(entry => entry.id === 'app.Button')?.status ?? 'notSelected',
      };
    };
    const partial = {
      functionExcluded: probe(registry, { ...selection, celFunctions: selection.celFunctions.filter(name => name !== 'isReady') }),
      functionUnregistered: probe(createRegistry({ componentContracts: [button('app.Button', text)],
        functions: trackedFunctions.filter(fn => fn.name !== 'isReady') })),
      componentExcluded: probe(registry, { ...selection, components: ['app.Internal'] }),
      componentUnregistered: probe(createRegistry({ functions: trackedFunctions, componentContracts: [button('app.Chart', text)] })),
      textPortAbsent: probe(createRegistry({ functions: trackedFunctions, componentContracts: [component('app.Button', {})] })),
      sourceSchemasAbsent: probe(registry, selection, {
        ...collectionPorts, handle: { kind: 'Query' }, unresolved: { kind: 'Value', typeRef: 'HostType' },
      }),
    };
    registry.registerComponentContract(button('app.Chart', text));
    const example = { ...suggestions, before, otherHost, after: getAuthoringContracts(registry, selection), calls: { ...calls },
      frozen: Object.isFrozen(before.components[0].ports.text.schema), partial,
    };
    const http = await executeHttpSuggestions(example.paths);
    const conditions = await executeConditions(runtime, example.conditions);
    const collections = await executeCollections(runtime, example.collections);
    const inputContracts = await executeInputContracts(authoringExample);
    return { example, execution: { http, conditions, collections, inputContracts } };
  } finally { await runtime.dispose(); }
}
