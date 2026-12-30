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
  const registry = createRegistry({ functions: [
    ...functions,
    { name: 'formatLabel', inputs: [{ type: 'string' }], output: { type: 'string' }, run: value => value },
  ] });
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

export async function verifySuggestionExecution(example, functions) {
  const http = await executeHttpSuggestions(example.paths);
  const conditions = await executeConditions(example.conditions, functions);
  return { http, conditions };
}
