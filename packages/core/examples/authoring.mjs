import {
  createRegistry, createRuntime, defineResourceSet, getAuthoringContracts, getAuthoringRules,
} from '@viewstem/core';

// An editor supplies the schema nodes matched at the cursor and the names
// available in the current declaration, such as ports declared in an inline Query.
function ruleAt(rules, pointer, ancestors = []) {
  const atPointer = rules.expressionRules.filter(rule => rule.schemaPointer === pointer);
  return ancestors.map(context => atPointer.find(entry => entry.contextPointer === context)).find(Boolean)
    ?? atPointer.find(entry => entry.contextPointer === undefined);
}

function suggestPaths(rules, pointer, ancestors, paths, datasourceHasAuth = false) {
  const rule = ruleAt(rules, pointer, ancestors);
  if (!rule || rule.syntax === 'cel') return [];
  return paths.filter(path => {
    const root = path.split('/')[1];
    return rule.pathRoots.includes(root)
      && (rule.syntax !== 'template' || root !== 'auth' || rule.conditionalRoots?.auth !== 'datasourceAuth' || datasourceHasAuth);
  });
}

function queryPaths(query) {
  return ['ports', 'sources'].flatMap(root => Object.keys(query[root] ?? {}).map(name =>
    '/' + root + '/' + name.replaceAll('~', '~0').replaceAll('/', '~1')));
}

function httpSuggestions(rules) {
  // The sample host knows each path's type from its ports and HTTP scope.
  const paths = [
    ['/ports/headerMap', 'headerMap'], ['/ports/paramMap', 'paramMap'], ['/ports/label', 'string'],
    ['/ports/limit', 'integer'], ['/secrets/key', 'string'], ['/auth', 'headerMap'], ['/auth/token', 'string'],
  ];
  const suggest = (pointer, context, types, hasAuth) => suggestPaths(rules, pointer, [context],
    paths.filter(([, type]) => types.includes(type)).map(([path]) => path), hasAuth);
  const request = '/$defs/HttpRequest/properties/';
  const login = '/$defs/Login/properties/request';
  const query = '/$defs/ReferencedHttpSource/properties/request';
  function field(name, definition, mapTypes, valueTypes, context, hasAuth) {
    const member = '/$defs/' + definition + '/anyOf/1/additionalProperties';
    return {
      whole: suggest(request + name, context, mapTypes, hasAuth),
      values: suggest(member, context, valueTypes, hasAuth),
      valueCalls: ruleAt(rules, member, [context]).calls.builtIn,
    };
  }
  function maps(context, hasAuth) {
    return {
      headers: field('headers', 'HttpHeaders', ['headerMap'], ['string'], context, hasAuth),
      params: field('params', 'HttpParams', ['headerMap', 'paramMap'], ['string', 'integer'], context, hasAuth),
    };
  }
  return {
    login: maps(login, false),
    queryWithAuth: maps(query, true),
    queryWithoutAuth: maps(query, false),
    loginAddress: suggest(request + 'path', login, ['string'], false),
    queryAddress: suggest(request + 'path', query, ['string'], true),
  };
}

// This editor is filling an If condition and the string argument of a host call.
// The condition field uses BooleanExpression. The host contract supplies argument and result types.
function conditionSuggestions(registry) {
  const rules = getAuthoringRules('Action');
  const pointer = '/$defs/If/properties/condition';
  const condition = ruleAt(rules, pointer);
  const argument = ruleAt(rules, '/$defs/ValueCall/oneOf/2/properties/args/items', [pointer]);
  const functions = getAuthoringContracts(registry, { celFunctions: ['formatLabel', 'isReady', 'isEnabled'] });
  const available = functions.celFunctions.host.filter(entry => entry.status === 'available');
  const stringArgument = available.find(entry => entry.name === 'isReady')?.inputs[0];
  const ports = { ready: { type: 'boolean' }, label: { type: 'string' } };
  return {
    topLevel: {
      paths: suggestPaths(rules, pointer, [], Object.keys(ports).filter(name => ports[name].type === 'boolean')
        .map(name => '/ports/' + name)),
      builtIn: condition.calls.builtIn,
      host: condition.calls.host ? available.filter(entry => entry.output.type === 'boolean').map(entry => entry.name) : [],
    },
    stringArgument: {
      builtIn: stringArgument?.type === 'string' ? argument.calls.builtIn : [],
      host: argument.calls.host && stringArgument?.type === 'string'
        ? available.filter(entry => entry.output.type === 'string').map(entry => entry.name) : [],
    },
  };
}

export const conditionFunctions = [
  { name: 'isReady', inputs: [{ type: 'string' }], output: { type: 'boolean' }, run: value => value === 'ready' },
  { name: 'isEnabled', inputs: [], output: { type: 'boolean' }, run: () => true },
];

const component = (id, type) => ({
  kind: 'Component', id,
  spec: {
    ports: { text: { kind: 'Value', required: true, schema: { type } } },
    slots: { icon: {} },
    events: { click: { schema: { type } } },
  },
});

export function authoringExample() {
  const calls = { cel: 0, renderer: 0, resolveResource: 0, authorize: 0, secret: 0, transport: 0 };
  const unexpected = name => () => {
    calls[name]++;
    throw Error('A contract lookup called ' + name);
  };
  const host = type => {
    const registry = createRegistry({
      functions: [
        { name: 'formatLabel', inputs: [{ type }], output: { type: 'string' }, run: unexpected('cel') },
        ...conditionFunctions.map(fn => ({ ...fn, run: unexpected('cel') })),
      ],
    });
    registry.registerResourceSet(defineResourceSet({
      id: 'editor-components', version: '1',
      components: ['app.Button', 'app.Internal'].map(id => ({
        contract: component(id, type), connectorId: 'example', implementation: unexpected('renderer'),
      })),
    }));
    return createRuntime({
      registry, resourceResolver: unexpected('resolveResource'),
      http: { authorize: unexpected('authorize'), resolveSecret: unexpected('secret'), transport: unexpected('transport') },
    });
  };

  const first = host('string');
  const second = host('number');
  try {
    const rules = getAuthoringRules('Query');
    const queryInput = queryRef => {
      const querySchema = rules.schema.$defs[queryRef.split('/').at(-1)];
      return querySchema.properties.transform.$ref.slice(1) + '/properties/input';
    };
    const topQuery = rules.schema.$defs.Query.properties.spec.$ref;
    const inlineQuery = rules.schema.$defs.InlineQuerySource.properties.query.$ref;
    const port = { kind: 'Value', schema: { type: 'string' } };
    const emptyQuery = { sources: {}, transform: { input: [] } };
    const declaration = {
      ports: { outerLabel: port },
      sources: {
        outerItems: { query: emptyQuery },
        nested: {
          query: {
            ports: { innerLabel: port },
            sources: { innerItems: { query: emptyQuery } },
            transform: { input: { '@path': '/sources/innerItems' } },
          },
          inputs: { innerLabel: { '@path': '/ports/outerLabel' } },
        },
      },
      transform: { input: { '@path': '/sources/nested' } },
    };
    const selection = { components: ['app.Button', 'app.Chart'], celFunctions: ['formatLabel'] };
    const before = getAuthoringContracts(first.registry, selection);
    const otherHost = getAuthoringContracts(second.registry, selection);
    first.registry.registerComponentContract(component('app.Chart', 'string'));
    const after = getAuthoringContracts(first.registry, selection);

    return {
      paths: {
        topLevel: suggestPaths(rules, queryInput(topQuery), [], queryPaths(declaration)),
        inline: suggestPaths(rules, queryInput(inlineQuery), [], queryPaths(declaration.sources.nested.query)),
        ...httpSuggestions(rules),
      },
      conditions: conditionSuggestions(first.registry),
      before, otherHost, after, calls,
    };
  } finally {
    first.dispose();
    second.dispose();
  }
}
