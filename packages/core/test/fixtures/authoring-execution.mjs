import { createRegistry, createRuntime, defineResourceSet } from '@viewstem/core';
import { createHttpExecutor } from '@viewstem/core/http';

const path = value => ({ '@path': value });
const call = (name, args) => ({ '@call': name, args });
const stringCalls = {
  concat: value => call('concat', [value.slice(0, 1), value.slice(1)]),
  formatString: value => call('formatString', { value }),
};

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

async function executeConditions(suggestions, functions) {
  const registry = createRegistry({ functions });
  registry.registerResourceSet(defineResourceSet({
    id: 'test-components', version: '1',
    components: [{
      contract: { kind: 'Component', id: 'Leaf', spec: { slots: { default: {} } } },
      connectorId: 'test', implementation: {},
    }],
  }));
  const selected = [
    ...suggestions.topLevel.paths.map(path),
    ...suggestions.topLevel.host.map(name => call(name, name === 'isReady' ? ['ready'] : [])),
    ...suggestions.stringArgument.builtIn.map(name => call('isReady', [stringCalls[name]('ready')])),
    ...suggestions.stringArgument.host.map(name => call('isReady', [call(name, ['ready'])])),
  ];
  const ports = { ready: { kind: 'Value', schema: { type: 'boolean' }, required: true } };
  const inputs = { ready: true };
  const query = { sources: {}, transform: { input: [] } };
  const runtime = createRuntime({ registry });
  try {
    for (const condition of selected) {
      const assertion = { kind: 'Assert', condition };
      try {
        await runtime.invokeAction({ inputs, action: { ports, steps: [
          { kind: 'If', condition, then: [], else: [{ kind: 'Assert', condition: false }] },
          assertion,
        ] } });
      } catch (error) {
        throw new Error(`Action failed for ${JSON.stringify(condition)}: ${error.code ?? error.message}`, { cause: error });
      }
      const view = await runtime.createView({
        ports, queries: { auto: { query, autoRefreshWhen: condition }, gate: { query, executeWhen: condition } },
        render: { id: 'root', componentRef: 'Leaf', when: condition, slots: { default: [
          { id: 'child', componentRef: 'Leaf', when: condition },
        ] } },
      }, { inputs });
      try {
        const report = await view.whenSettled(view.initial);
        const [root] = view.getSnapshot().roots;
        if (report.queryErrors.length || view.getQuery('auto').getSnapshot().status !== 'success'
          || view.getQuery('gate').getSnapshot().status !== 'success'
          || root?.status !== 'ready' || root.slots.default[0]?.status !== 'ready') {
          throw new Error(`Condition did not run at every site: ${JSON.stringify(condition)}`);
        }
      } finally {
        await view.dispose();
      }
    }
  } finally {
    await runtime.dispose();
  }
  return selected.length;
}

async function executeCollections(suggestions, functions) {
  const registry = createRegistry({ functions });
  const ports = Object.fromEntries(Object.entries({
    rows: { type: 'array', items: { type: 'object' } }, labels: { type: 'array', items: { type: 'string' } },
    row: { type: 'object' }, bindings: { type: 'object' }, label: { type: 'string' },
  }).map(([name, schema]) => [name, { kind: 'Value', required: true, schema }]));
  const inputs = { rows: [{ id: 1 }], labels: ['label'], row: { id: 1 }, bindings: { text: 'label' }, label: 'label' };
  const textPort = { kind: 'Value', required: true, schema: { type: 'string' } };
  registry.registerResourceSet(defineResourceSet({ id: 'collection-components', version: '1', components: [
    ['Panel', { slots: { default: {} } }],
    ['Item', { ports: { value: { kind: 'Value', required: true, schema: true } } }],
    ['Text', { ports: { text: textPort } }],
  ].map(([id, spec]) => ({ contract: { kind: 'Component', id, spec }, connectorId: 'test', implementation: {} })) }));
  const runtime = createRuntime({ registry });
  const panel = { id: 'panel', componentRef: 'Panel' };
  const query = (input, step) => ({ ports, sources: {}, transform: { input, ...(step && { steps: [step] }) } });
  const join = right => query([{ id: 1 }], { kind: 'Join', right, on: [{ left: 'id', right: 'id' }] });
  const concat = entry => query([], { kind: 'Concat', with: [entry] });
  const repeat = (items, key = 'one') => ({ ...panel, slots: { default: [
    { id: 'entry', componentRef: 'Item', repeat: { items, as: 'item', key }, inputs: { value: path('/repeat/item') } },
  ] } });
  const nested = value => ({
    ports, sources: { child: {
      inputs: value, query: { ports: { text: textPort }, sources: {}, transform: { input: path('/ports/text') } },
    } }, transform: { input: path('/sources/child') },
  });
  async function inspect(spec, read) {
    const view = await runtime.createView({ ports, ...spec }, { inputs });
    try { return read(view, await view.whenSettled(view.initial)); }
    finally { await view.dispose(); }
  }
  const queryResult = spec => inspect({ render: panel, queries: { probe: {
    query: spec, inputs: Object.fromEntries(Object.keys(ports).map(name => [name, path('/ports/' + name)])),
  } } }, (view, report) => report.queryErrors.length
    ? { error: report.queryErrors[0].error.code } : { data: view.getQuery('probe').getSnapshot().data });
  const renderRoot = render => inspect({ render }, view => view.getSnapshot().roots[0]);
  const textNode = value => ({ id: 'text', componentRef: 'Text', inputs: value });
  const item = async render => {
    const root = await renderRoot(render);
    return root.slots.default.map(child => child.inputs.value);
  };
  const returned = { formatLabel: 'label', makeRows: inputs.rows, makeLabels: inputs.labels, makeInputs: inputs.bindings };
  function examples({ paths, builtIn, host }) {
    return [
      ...paths.map(pointer => [path(pointer), inputs[pointer.split('/').at(-1)]]),
      ...builtIn.map(name => [stringCalls[name]('label'), 'label']),
      ...host.map(name => [call(name, ['formatLabel', 'makeInputs'].includes(name) ? ['label'] : []), returned[name]]),
    ];
  }
  const checks = [
    ['joinRight', suggestions.joinRight, (expr, output) => [join(expr), output]],
    ['joinRow', suggestions.joinRow, (expr, output) => [join([expr]), [output]]],
    ['joinValue', suggestions.joinValue, (expr, output) => [join([{ id: 1, text: expr }]), [{ id: 1, text: output }]]],
    ['concatArray', suggestions.concatArray, (expr, output) => [concat(expr), output]],
    ['concatValue', suggestions.concatValue, (expr, output) => [concat([expr]), [output]]],
    ['queryInputs.whole', suggestions.queryInputs.whole, (expr, output) => [nested(expr), output.text]],
    ['queryInputs.value', suggestions.queryInputs.value, (expr, output) => [nested({ text: expr }), output]],
  ];
  const equal = (actual, expected, site) => {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new Error(`Unexpected ${site} result ${JSON.stringify(actual)} (expected ${JSON.stringify(expected)})`);
    }
  };
  let queryCases = 0, viewCases = 0;
  try {
    for (const [site, candidates, place] of checks) {
      for (const [expr, expected] of examples(candidates)) {
        const [spec, data] = place(expr, expected);
        equal(await queryResult(spec), { data }, site);
        queryCases++;
      }
    }
    const renderChecks = [
      ['repeatItems', suggestions.repeatItems, (expr, data) => [repeat(expr), data]],
      ['repeatValue', suggestions.repeatValue, (expr, data) => [repeat([expr]), [data]]],
      ['repeatKey', suggestions.repeatKey, expr => [repeat(inputs.rows, expr), inputs.rows]],
    ];
    for (const [site, candidates, place] of renderChecks) {
      for (const [expr, expected] of examples(candidates)) {
        const [render, data] = place(expr, expected);
        equal(await item(render), data, site);
        viewCases++;
      }
    }
    for (const [expr, expected] of examples(suggestions.renderInputs.whole)) {
      equal((await renderRoot(textNode(expr))).inputs.text, expected.text, 'renderInputs.whole');
      viewCases++;
    }
    for (const [expr, expected] of examples(suggestions.renderInputs.value)) {
      equal((await renderRoot(textNode({ text: expr }))).inputs.text, expected, 'renderInputs.value');
      viewCases++;
    }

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
  } finally {
    await runtime.dispose();
  }
  return { query: queryCases, view: viewCases };
}

export async function verifySuggestionExecution(example, functions) {
  const http = await executeHttpSuggestions(example.paths);
  const conditions = await executeConditions(example.conditions, functions);
  const collections = await executeCollections(example.collections, functions);
  return { http, conditions, collections };
}
