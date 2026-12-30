import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import Ajv2020 from 'ajv/dist/2020.js';
import { createRegistry, createRuntime, getAuthoringContracts, getAuthoringRules } from '@viewstem/core';
import support from '@viewstem/core/cel-support.json' with { type: 'json' };
import { resourceKinds, resourceSchema } from '../../../schemas/resource-schemas.mjs';
import { createHttpExecutor } from '@viewstem/core/http';

const resource = (kind, id, spec) => ({ kind, id, spec });
const path = value => ({ '@path': value });
const textSchema = { type: 'string' };
const button = resource('Component', 'Button', {});

function schemaAt(schema, pointer) {
  return pointer.slice(1).split('/').reduce((node, part) => {
    assert.ok(node && Object.hasOwn(node, part), pointer);
    return node[part];
  }, schema);
}

function frozen(value) {
  if (value && typeof value === 'object') {
    assert.ok(Object.isFrozen(value));
    Object.values(value).forEach(frozen);
  }
}

test('authoring schemas preserve all seven structural schemas and address rules by schema pointer', () => {
  const ajv = new Ajv2020({ strict: false });
  const expected = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  const schemas = Object.fromEntries(resourceKinds.map(kind => {
    const rules = getAuthoringRules(kind);
    assert.deepEqual(rules.schema, resourceSchema(kind));
    assert.equal(rules.coreVersion, expected);
    frozen(rules);
    for (const rule of rules.expressionRules) {
      schemaAt(rules.schema, rule.schemaPointer);
      if (rule.contextPointer) schemaAt(rules.schema, rule.contextPointer);
    }
    return [kind, ajv.compile(rules.schema)];
  }));

  const render = { id: 'root', componentRef: 'Button' };
  const view = spec => resource('View', 'Screen', spec);
  const registry = () => createRegistry({ componentContracts: [button] });
  const definitions = [
    view({ render }),
    resource('Component', 'Card', { render }),
    resource('Variable', 'Ready', { expression: 'true' }),
    resource('Query', 'List', { sources: {}, transform: { input: [] } }),
    resource('Datasource', 'Api', { kind: 'Http', baseUrl: 'https://example.test' }),
    resource('Action', 'Save', { steps: [] }),
    resource('Type', 'Label', { schema: textSchema }),
  ];
  for (const definition of definitions) {
    assert.ok(schemas[definition.kind](definition), definition.kind);
    registry().registerResources([definition]);
    const missingSpec = { kind: definition.kind, id: definition.id };
    assert.equal(schemas[definition.kind](missingSpec), false, definition.kind);
    assert.throws(() => registry().registerResources([missingSpec]), { code: 'INVALID_DEFINITION' });
  }
  for (const invalid of [
    view({}),
    view({ render: { ...render, component: { render } } }),
  ]) {
    assert.equal(schemas.View(invalid), false);
    assert.throws(() => registry().registerResources([invalid]), { code: 'INVALID_DEFINITION' });
  }
  assert.equal(getAuthoringRules('Type').expressionRules.length, 0);
  assert.equal(getAuthoringRules('Variable').expressionRules[0].syntax, 'cel');
});

test('authoring expression roots agree with Registry context in nested Queries and HTTP requests', () => {
  const rules = getAuthoringRules('Query');
  const transformPointer = '/$defs/Transform/properties/input';
  const transform = rules.expressionRules.find(rule => rule.schemaPointer === transformPointer);
  assert.deepEqual(transform.pathRoots, ['ports', 'sources']);
  assert.equal(transform.contextPointer, undefined);
  const transformQuery = input => ({
    ports: { label: { kind: 'Value', schema: textSchema } },
    sources: {},
    transform: { input },
  });
  const nestedQuery = input => resource('Query', 'Outer', {
    ports: { outerLabel: { kind: 'Value', schema: textSchema } },
    sources: {
      outerItems: { query: { sources: {}, transform: { input: [] } } },
      inner: {
        query: {
          ...transformQuery(input),
          sources: { innerItems: { query: { sources: {}, transform: { input: [] } } } },
        },
        inputs: { label: path('/ports/outerLabel') },
      },
    },
    transform: { input: path('/sources/inner') },
  });
  const ajv = new Ajv2020({ strict: false });
  for (const definition of [
    resource('Query', 'Top', transformQuery(path('/ports/label'))),
    nestedQuery(path('/ports/label')),
    nestedQuery(path('/sources/innerItems')),
  ]) createRegistry([definition]);
  const validate = ajv.compile(rules.schema);
  for (const outside of ['/states/label', '/ports/outerLabel', '/sources/outerItems']) {
    const wrongScope = nestedQuery(path(outside));
    assert.ok(validate(wrongScope));
    assert.throws(() => createRegistry([wrongScope]), { code: 'REFERENCE_NOT_FOUND' });
  }

  const headersPointer = '/$defs/HttpRequest/properties/headers';
  const loginRule = rules.expressionRules.find(rule => rule.schemaPointer === headersPointer
    && rule.contextPointer === '/$defs/Login/properties/request');
  const queryRule = rules.expressionRules.find(rule => rule.schemaPointer === headersPointer
    && rule.contextPointer === '/$defs/ReferencedHttpSource/properties/request');
  assert.deepEqual(loginRule.pathRoots, ['ports']);
  assert.deepEqual(queryRule.pathRoots, ['ports', 'auth']);
  assert.deepEqual(queryRule.conditionalRoots, { auth: 'datasourceAuth' });
  assert.deepEqual(queryRule.calls, { builtIn: [], host: false });

  const datasource = loginHeader => resource('Datasource', 'api', {
    kind: 'Http',
    baseUrl: 'https://example.test',
    secrets: { key: 'login-key' },
    auth: { kind: 'Login', request: { method: 'POST', path: '/login', headers: { 'X-Key': loginHeader } }, token: path('/response/body/token') },
  });
  const query = authPath => resource('Query', 'Authenticated', {
    sources: { rows: { datasourceRef: 'api', request: { method: 'GET', path: '/items', headers: { Authorization: path(authPath) } } } },
    transform: { input: path('/sources/rows') },
  });
  createRegistry([datasource(path('/secrets/key')), query('/auth/token')]);
  assert.throws(() => createRegistry([datasource(path('/auth/token')), query('/auth/token')]), { code: 'REFERENCE_NOT_FOUND' });
  const noAuth = resource('Datasource', 'api', { kind: 'Http', baseUrl: 'https://example.test' });
  assert.throws(() => createRegistry([noAuth, query('/auth/token')]), { code: 'REFERENCE_NOT_FOUND' });
});

test('HTTP authoring advertises calls supported by the default HTTP executor', async () => {
  const datasource = { kind: 'Http', baseUrl: 'https://example.test' };
  const ds = resource('Datasource', 'api', datasource);
  const request = value => ({ method: 'GET', path: value });
  const query = value => resource('Query', 'Q', {
    sources: { rows: { datasourceRef: 'api', request: request(value) } },
    transform: { input: path('/sources/rows') },
  });
  const builtIn = { '@call': 'concat', args: ['/items'] };
  const custom = { '@call': 'customPath', args: [] };
  const functions = [{ name: 'customPath', inputs: [], output: textSchema, run: () => assert.fail('Unexpected host call') }];
  for (const value of [builtIn, custom]) createRegistry({ resources: [ds, query(value)], functions });
  let transports = 0;
  const execute = createHttpExecutor({ transport: async () => { transports++; return Response.json([]); } });
  const plan = value => ({ version: 1, datasource, request: request(value), inputs: {} });
  await execute(plan(builtIn));
  await assert.rejects(execute(plan(custom)), { code: 'INVALID_EXPRESSION' });
  assert.equal(transports, 1);
  const { expressionRules } = getAuthoringRules('Query');
  const field = expressionRules.find(rule => rule.schemaPointer === '/$defs/HttpRequest/properties/path'
    && rule.contextPointer === '/$defs/ReferencedHttpSource/properties/request');
  assert.deepEqual(field.calls, { builtIn: ['concat', 'formatString'], host: false });
});

test('HTTP authoring restricts secret paths until the executor has authorized the destination', async () => {
  const { expressionRules } = getAuthoringRules('Query');
  const loginContext = '/$defs/Login/properties/request';
  const queryContext = '/$defs/ReferencedHttpSource/properties/request';
  const inlineContext = '/$defs/InlineHttpSource/properties/request';
  const datasource = { kind: 'Http', baseUrl: 'https://example.test', secrets: { key: 'fixture-key' } };
  const request = { method: 'GET', path: '/items' };
  const secret = path('/secrets/key');
  const withLogin = request => ({ ...datasource, auth: { kind: 'Login', request, token: path('/response/body/token') } });
  const find = (schemaPointer, contextPointer) =>
    expressionRules.find(rule => rule.schemaPointer === schemaPointer && rule.contextPointer === contextPointer);
  let reads = 0, sends = 0;
  const execute = createHttpExecutor({
    authorize: () => true,
    resolveSecret: () => { reads++; return 'fixture-value'; },
    transport: async url => { sends++; return Response.json(url.pathname === '/login' ? { token: 'token' } : []); },
  });
  const plan = (source, request) => ({ version: 1, datasource: source, request, inputs: {} });
  for (const field of ['method', 'path', 'baseUrl']) {
    const pointer = '/$defs/HttpRequest/properties/' + field;
    assert.deepEqual(find(pointer, loginContext).pathRoots, ['ports']);
    for (const context of [queryContext, inlineContext]) {
      const rule = find(pointer, context);
      assert.deepEqual(rule.pathRoots, ['ports', 'auth']);
      assert.deepEqual(rule.conditionalRoots, { auth: 'datasourceAuth' });
    }
    await assert.rejects(execute(plan(datasource, { ...request, [field]: secret })), { code: 'REFERENCE_NOT_FOUND' });
    const login = withLogin({ method: 'GET', path: '/login', [field]: secret });
    await assert.rejects(execute(plan(login, request)), { code: 'REFERENCE_NOT_FOUND' });
  }
  assert.deepEqual(find('/$defs/DatasourceSpec/properties/baseUrl').pathRoots, ['ports']);
  await assert.rejects(execute(plan({ ...datasource, baseUrl: secret }, request)), { code: 'REFERENCE_NOT_FOUND' });
  assert.deepEqual(find(loginContext), { schemaPointer: loginContext, syntax: 'path', pathRoots: ['ports'] });
  await assert.rejects(execute(plan(withLogin(secret), request)), { code: 'REFERENCE_NOT_FOUND' });
  assert.equal(reads, 0);
  assert.equal(sends, 0);

  for (const pointer of [
    '/$defs/HttpHeaders/anyOf/1/additionalProperties', '/$defs/HttpParams/anyOf/1/additionalProperties',
    '/$defs/HttpRequest/properties/body',
  ]) {
    assert.ok(find(pointer, loginContext).pathRoots.includes('secrets'));
    assert.ok(find(pointer, queryContext).pathRoots.includes('secrets'));
  }
  await execute(plan(datasource, { ...request, headers: { 'X-Probe': secret } }));
  await execute(plan(withLogin({ method: 'GET', path: '/login', headers: { 'X-Probe': secret } }), request));
  assert.equal(reads, 2);
  assert.equal(sends, 3);
  await execute(plan(withLogin({ method: 'GET', path: '/login' }), { ...request, path: path('/auth/token') }));
  assert.equal(reads, 2);
  assert.equal(sends, 5);

  const tokenBase = { ...withLogin({ method: 'GET', path: '/login' }), baseUrl: path('/auth/token') };
  await assert.rejects(execute(plan(tokenBase, request)), { code: 'REFERENCE_NOT_FOUND' });
  assert.equal(sends, 5);
  const loginOverride = { ...tokenBase, auth: { ...tokenBase.auth, request: {
    ...tokenBase.auth.request, baseUrl: 'https://example.test',
  } } };
  const executeWithUrlToken = createHttpExecutor({
    authorize: () => true,
    transport: async url => {
      sends++;
      return Response.json(url.pathname === '/login' ? { token: 'https://example.test' } : []);
    },
  });
  await executeWithUrlToken(plan(loginOverride, request));
  assert.equal(sends, 7);
});

test('HTTP authoring offers only paths for whole request objects and object-valued maps', async () => {
  const { expressionRules } = getAuthoringRules('Query');
  const loginPointer = '/$defs/Login/properties/request';
  const queryContext = '/$defs/ReferencedHttpSource/properties/request';
  const datasource = { kind: 'Http', baseUrl: 'https://example.test' };
  const request = { method: 'GET', path: '/items' };
  const call = { '@call': 'concat', args: ['fixture'] };
  const withLogin = request => ({ ...datasource, auth: { kind: 'Login', request, token: path('/response/body/token') } });
  const execute = createHttpExecutor({
    authorize: () => true,
    transport: async url => Response.json(url.pathname === '/login' ? { token: 'token' } : []),
  });
  const plan = (source, request, inputs = {}) => ({ version: 1, datasource: source, request, inputs });
  assert.equal(expressionRules.find(rule => rule.schemaPointer === loginPointer).syntax, 'path');
  for (const invalid of [call, { '@call': 'formatString', args: { value: '/login' } }]) {
    await assert.rejects(execute(plan(withLogin(invalid), request)), { code: 'INVALID_DEFINITION' });
  }
  await execute(plan(withLogin(path('/ports/login')), request, { login: { method: 'GET', path: '/login' } }));

  for (const [field, definition, key] of [['headers', 'HttpHeaders', 'X-Probe'], ['params', 'HttpParams', 'probe']]) {
    for (const owner of ['DatasourceSpec', 'HttpRequest']) {
      const pointer = '/$defs/' + owner + '/properties/' + field;
      const context = owner === 'DatasourceSpec' ? undefined : queryContext;
      const whole = expressionRules.find(rule => rule.schemaPointer === pointer && rule.contextPointer === context);
      const member = expressionRules.find(rule => rule.schemaPointer === '/$defs/' + definition + '/anyOf/1/additionalProperties'
        && rule.contextPointer === (context ?? pointer));
      assert.deepEqual(whole.calls, { builtIn: [], host: false });
      assert.deepEqual(whole.pathRoots, ['ports', 'auth']);
      assert.deepEqual(member.calls, { builtIn: ['concat', 'formatString'], host: false });
      assert.deepEqual(member.pathRoots, ['ports', 'secrets', 'auth']);
      const inputs = { map: { [key]: 'fixture' }, label: 'fixture' };
      const selectedPlan = value => owner === 'DatasourceSpec'
        ? plan({ ...datasource, [field]: value }, request, inputs)
        : plan(datasource, { ...request, [field]: value }, inputs);
      await assert.rejects(execute(selectedPlan(call)), { code: 'INVALID_DEFINITION' });
      await assert.rejects(execute(selectedPlan(path('/ports/label'))), { code: 'INVALID_DEFINITION' });
      await execute(selectedPlan({ [key]: call }));
      await execute(selectedPlan(path('/ports/map')));
    }
  }
});

test('Boolean condition rules distinguish the result from arguments of a host call', async () => {
  const fields = {
    Action: ['If/properties/condition', 'Assert/properties/condition'],
    View: ['QueryUse/properties/executeWhen', 'QueryUse/properties/autoRefreshWhen', 'RenderRoot/properties/when', 'ComponentNode/properties/when'],
  };
  for (const [kind, locations] of Object.entries({ ...fields, Component: fields.View })) {
    const { schema, expressionRules } = getAuthoringRules(kind);
    for (const location of locations) {
      const pointer = '/$defs/' + location;
      assert.equal(schemaAt(schema, pointer).$ref, '#/$defs/BooleanExpression');
      const condition = expressionRules.find(rule => rule.schemaPointer === pointer && !rule.contextPointer);
      const argument = expressionRules.find(rule => rule.schemaPointer === '/$defs/ValueCall/oneOf/2/properties/args/items'
        && rule.contextPointer === pointer);
      assert.deepEqual(condition.calls, { builtIn: [], host: true });
      assert.deepEqual(argument.calls, { builtIn: ['concat', 'formatString'], host: true });
      assert.deepEqual(argument.pathRoots, condition.pathRoots);
    }
  }
  const { expressionRules } = getAuthoringRules('Action');
  const message = expressionRules.find(rule => rule.schemaPointer === '/$defs/Assert/properties/message');
  assert.deepEqual(message.calls.builtIn, ['concat', 'formatString']);

  const runtime = createRuntime({ registry: createRegistry() });
  try {
    for (const condition of [
      { '@call': 'concat', args: ['ready'] }, { '@call': 'formatString', args: { value: 'ready' } },
    ]) {
      for (const step of [{ kind: 'If', condition, then: [] }, { kind: 'Assert', condition }]) {
        await assert.rejects(runtime.invokeAction({ action: { steps: [step] } }), { code: 'TYPE_MISMATCH' });
      }
    }
  } finally {
    await runtime.dispose();
  }
});

test('collection rules distinguish arrays, records, and expressions inside those values', () => {
  const withArray = '/$defs/Concat/properties/with';
  const joinRight = '/$defs/Join/properties/right';
  const joinRow = joinRight + '/anyOf/0/items';
  const repeatItems = '/$defs/Repeat/properties/items';
  const strings = ['concat', 'formatString'];
  const argument = '/$defs/ValueCall/oneOf/2/properties/args/items';
  const query = getAuthoringRules('Query').expressionRules;
  const view = getAuthoringRules('View').expressionRules;
  const find = (rules, pointer, context) =>
    rules.find(rule => rule.schemaPointer === pointer && rule.contextPointer === context);
  assert.equal(find(query, withArray), undefined, 'The outer list is literal syntax');
  for (const [rules, pointer] of [[query, withArray + '/items'], [query, joinRight], [query, joinRow], [view, repeatItems]]) {
    const whole = find(rules, pointer);
    const parameter = find(rules, argument, pointer);
    assert.deepEqual(whole.calls, { builtIn: [], host: true }, pointer);
    assert.deepEqual(parameter.calls, { builtIn: strings, host: true }, pointer);
    assert.deepEqual(parameter.pathRoots, whole.pathRoots, pointer);
  }
  for (const [rules, pointer, context] of [
    [query, withArray + '/items/anyOf/0/items'], [query, '/$defs/ValueExpression/anyOf/2/additionalProperties', joinRow],
    [view, repeatItems + '/anyOf/0/items'], [view, '/$defs/Repeat/properties/key'],
  ]) {
    assert.deepEqual(find(rules, pointer, context).calls, { builtIn: strings, host: true }, pointer);
  }
});

test('each Inputs reference has a distinct rule for the input object and the value of a port', () => {
  const expected = {
    ReferencedQuerySource: ['ports'], InlineQuerySource: ['ports'],
    ActionInvoke: ['ports', 'steps'], ActionQuery: ['ports', 'steps'], ActionVariable: ['ports', 'steps'],
    Derived: ['ports', 'states'], QueryUse: ['ports', 'states', 'queries'],
    RenderRoot: ['ports', 'states', 'queries', 'repeat', 'actions'],
    ComponentNode: ['ports', 'states', 'queries', 'repeat', 'actions'],
    ActionCall: ['ports', 'states', 'queries', 'repeat', 'actions', 'event'],
  };
  const found = new Set();
  for (const kind of resourceKinds) {
    const { schema, expressionRules } = getAuthoringRules(kind);
    for (const [definition, node] of Object.entries(schema.$defs)) {
      if (node.properties?.inputs?.$ref !== '#/$defs/Inputs') continue;
      found.add(definition);
      const context = '/$defs/' + definition + '/properties/inputs';
      const whole = expressionRules.find(rule => rule.schemaPointer === context && !rule.contextPointer);
      const value = expressionRules.find(rule => rule.schemaPointer === '/$defs/Inputs/anyOf/0/additionalProperties'
        && rule.contextPointer === context);
      assert.deepEqual(whole.calls, { builtIn: [], host: true }, context);
      assert.deepEqual(value.calls, { builtIn: ['concat', 'formatString'], host: true }, context);
      assert.deepEqual(whole.pathRoots, expected[definition], context);
      assert.deepEqual(value.pathRoots, expected[definition], context);
    }
  }
  assert.deepEqual([...found].sort(), Object.keys(expected).sort());
});

test('authoring contracts project only selected interfaces and are detached snapshots', () => {
  const schema = { enum: ['open', 'closed'], description: 'Ticket state', default: 'closed', examples: ['open'] };
  const registry = createRegistry({
    resources: [
      resource('Type', 'Status', { schema }),
      resource('Component', 'Panel', {
        ports: { state: { kind: 'Value', typeRef: 'Status', default: 'open' }, rows: { kind: 'Query' } },
        slots: { body: { required: true } },
        events: { change: { typeRef: 'Status' } },
        states: { local: { kind: 'State', schema: textSchema, initial: 'PRIVATE STATE' } },
        render: { id: 'inside', componentRef: 'Button' },
      }),
    ],
    componentContracts: [button],
    functions: [
      { name: 'lookupLabel', inputs: [schema], output: textSchema, run: () => assert.fail('Unexpected host call') },
      { name: 'internalLabel', inputs: [], output: textSchema, run: () => assert.fail('Unexpected host call') },
    ],
  });
  const empty = getAuthoringContracts(registry);
  assert.deepEqual(empty.components, []);
  assert.deepEqual(empty.celFunctions.host, []);
  const options = { components: ['Panel', 'Chart'], celFunctions: ['lookupLabel', 'missingLabel'] };
  const result = getAuthoringContracts(registry, options);
  assert.equal(result.coreVersion, getAuthoringRules('View').coreVersion);
  assert.deepEqual(result.components, [
    {
      id: 'Panel', status: 'available',
      ports: {
        state: { kind: 'Value', required: false, hasDefault: true, schema },
        rows: { kind: 'Query', required: false, hasDefault: false },
      },
      slots: { body: { required: true } },
      events: { change: { schema } },
    },
    { id: 'Chart', status: 'notRegistered' },
  ]);
  assert.deepEqual(result.celFunctions.host, [
    { name: 'lookupLabel', status: 'available', inputs: [schema], output: textSchema },
    { name: 'missingLabel', status: 'notRegistered' },
  ]);
  assert.notEqual(result.components[0].ports.state.schema, registry.get('Type', 'Status').spec.schema);
  frozen(result);
  assert.throws(() => { result.components[0].ports.state.schema.enum.push('new'); }, TypeError);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  registry.updateResource(resource('Type', 'Status', { schema: { ...schema, enum: ['open'] } }));
  registry.registerComponentContract(resource('Component', 'Chart', {}));
  const fresh = getAuthoringContracts(registry, options);
  assert.equal(fresh.components[1].status, 'available');
  assert.deepEqual(fresh.components[0].ports.state.schema.enum, ['open']);
  assert.equal(result.components[1].status, 'notRegistered');
  assert.deepEqual(result.components[0].ports.state.schema.enum, ['open', 'closed']);
  assert.deepEqual(result.celFunctions.host[0].inputs[0].enum, ['open', 'closed']);
});

test('built-in CEL contracts preserve overloads, receiver types and macros from the shipped catalog', () => {
  const { builtIn } = getAuthoringContracts(createRegistry()).celFunctions;
  const signatures = builtIn.map(({ name, receiver, inputs, output }) =>
    (receiver ? receiver + '.' : '') + name + '(' + inputs.join(', ') + '): ' + output);
  assert.deepEqual(signatures, [...support.upstream, ...support.native]);
  assert.ok(builtIn.some(entry => entry.name === 'size' && entry.receiver === 'map<dyn, dyn>'));
  assert.ok(builtIn.some(entry => entry.name === 'has' && entry.kind === 'macro'));
});

test('malformed authoring arguments produce positioned Core input errors without invoking getters', () => {
  const registry = createRegistry();
  assert.throws(() => getAuthoringRules('Widget'), { code: 'INVALID_DEFINITION', location: '/kind' });
  assert.throws(() => getAuthoringContracts({}, {}), { code: 'INVALID_DEFINITION', location: '/registry' });
  for (const [options, location] of [
    [null, ''],
    [{ components: ['Button', 42] }, '/components/1'],
    [{ celFunctions: [''] }, '/celFunctions/0'],
    [{ components: Array(1) }, '/components/0'],
    [{ 'unknown/~': [] }, '/unknown~1~0'],
    [{ get components() { assert.fail('Unexpected getter call'); } }, '/components'],
  ]) {
    assert.throws(() => getAuthoringContracts(registry, options), { code: 'INVALID_DEFINITION', location });
  }
});
