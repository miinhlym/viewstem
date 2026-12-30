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

export async function verifySuggestionExecution(example) {
  return { http: await executeHttpSuggestions(example.paths) };
}
