import {
  createRegistry, createRuntime, defineResourceSet, getAuthoringContracts, getAuthoringRules,
} from '@viewstem/core';

const templateOutputs = { concat: { type: 'string' }, formatString: { type: 'string' } };

// An editor supplies the schema nodes matched at the cursor and the names
// available in the current declaration, such as ports declared in an inline Query.
function ruleAt(rules, pointer, ancestors = []) {
  const atPointer = rules.expressionRules.filter(rule => rule.schemaPointer === pointer);
  return ancestors.map(context => atPointer.find(entry => entry.contextPointer === context)).find(Boolean)
    ?? atPointer.find(entry => entry.contextPointer === undefined);
}

function suggest(rules, pointer, {
  ancestors = [], paths = [], functions = [], accepts = () => true, datasourceHasAuth = false,
} = {}) {
  const rule = ruleAt(rules, pointer, ancestors);
  const result = { paths: [], builtIn: [], host: [] };
  if (!rule || rule.syntax === 'cel') return result;
  result.paths = paths.filter(([path, schema]) => {
    const root = path.split('/')[1];
    return rule.pathRoots.includes(root) && accepts(schema)
      && (root !== 'auth' || rule.conditionalRoots?.auth !== 'datasourceAuth' || datasourceHasAuth);
  }).map(([path]) => path);
  if (rule.syntax === 'template') {
    result.builtIn = rule.calls.builtIn.filter(name => Object.hasOwn(templateOutputs, name) && accepts(templateOutputs[name]));
    // A template call with a reserved name always invokes its built-in.
    if (rule.calls.host) result.host = functions.filter(entry => !Object.hasOwn(templateOutputs, entry.name)
      && accepts(entry.output)).map(entry => entry.name);
  }
  return result;
}

function queryPaths(query) {
  return ['ports', 'sources'].flatMap(root => Object.keys(query[root] ?? {}).map(name =>
    ['/' + root + '/' + name.replaceAll('~', '~0').replaceAll('/', '~1'), true]));
}

function httpSuggestions(rules) {
  // The sample host knows each path's type from its ports and HTTP scope.
  const map = type => ({ type: 'object', additionalProperties: { type } });
  const text = { type: 'string' };
  const paths = [
    ['/ports/headerMap', map('string')], ['/ports/paramMap', map('integer')], ['/ports/label', text],
    ['/ports/limit', { type: 'integer' }], ['/secrets/key', text], ['/auth', map('string')], ['/auth/token', text],
  ];
  const candidates = (pointer, context, accepts, datasourceHasAuth) =>
    suggest(rules, pointer, { paths, ancestors: [context], accepts, datasourceHasAuth });
  const request = '/$defs/HttpRequest/properties/';
  const login = '/$defs/Login/properties/request';
  const query = '/$defs/ReferencedHttpSource/properties/request';
  function field(name, definition, valueTypes, context, hasAuth) {
    const member = '/$defs/' + definition + '/anyOf/1/additionalProperties';
    const value = candidates(member, context, schema => valueTypes.includes(schema.type), hasAuth);
    return {
      whole: candidates(request + name, context, schema => schema.type === 'object'
        && valueTypes.includes(schema.additionalProperties?.type), hasAuth).paths,
      values: value.paths,
      valueCalls: value.builtIn,
    };
  }
  function maps(context, hasAuth) {
    return {
      headers: field('headers', 'HttpHeaders', ['string'], context, hasAuth),
      params: field('params', 'HttpParams', ['string', 'integer'], context, hasAuth),
    };
  }
  return {
    login: maps(login, false),
    queryWithAuth: maps(query, true),
    queryWithoutAuth: maps(query, false),
    loginAddress: candidates(request + 'path', login, schema => schema.type === 'string', false).paths,
    queryAddress: candidates(request + 'path', query, schema => schema.type === 'string', true).paths,
  };
}

// This editor is filling an If condition and the string argument of a host call.
// The condition field uses BooleanExpression. The host contract supplies argument and result types.
function conditionSuggestions(functions) {
  const rules = getAuthoringRules('Action');
  const pointer = '/$defs/If/properties/condition';
  const stringArgument = functions.find(entry => entry.name === 'isReady').inputs[0];
  return {
    topLevel: suggest(rules, pointer, { functions, accepts: schema => schema.type === 'boolean',
      paths: [['/ports/ready', { type: 'boolean' }], ['/ports/label', { type: 'string' }]] }),
    stringArgument: suggest(rules, '/$defs/ValueCall/oneOf/2/properties/args/items', {
      ancestors: [pointer], functions, accepts: schema => schema.type === stringArgument.type,
    }),
  };
}

const text = { type: 'string' };
const row = { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] };
const rowArray = { type: 'array', items: row };
const textArray = { type: 'array', items: text };
const inputObject = { type: 'object', properties: { text }, required: ['text'] };

function collectionSuggestions(functions, inputPort) {
  const query = getAuthoringRules('Query');
  const view = getAuthoringRules('View');
  const paths = [
    ['/ports/rows', rowArray], ['/ports/labels', textArray], ['/ports/row', row],
    ['/ports/bindings', inputObject], ['/ports/label', text],
  ];
  const isArray = schema => schema.type === 'array';
  const hasField = (schema, name, type) => schema.type === 'object'
    && schema.required?.includes(name) && schema.properties?.[name]?.type === type;
  const isRow = schema => hasField(schema, 'id', 'integer');
  const isText = schema => schema.type === 'string';
  const candidates = (rules, pointer, accepts, ancestors) => suggest(rules, pointer, { paths, functions, accepts, ancestors });
  const joinRight = '/$defs/Join/properties/right';
  const joinRow = joinRight + '/anyOf/0/items';
  const concatArray = '/$defs/Concat/properties/with/items';
  const repeatItems = '/$defs/Repeat/properties/items';
  const inputs = (rules, owner, port) => {
    const whole = '/$defs/' + owner + '/properties/inputs';
    return {
      whole: candidates(rules, whole, schema => hasField(schema, 'text', port.type)),
      value: candidates(rules, '/$defs/Inputs/anyOf/0/additionalProperties', schema => schema.type === port.type, [whole]),
    };
  };
  // The example fills the label property in a Join row and a string item in each other array.
  return {
    joinRight: candidates(query, joinRight, schema => isArray(schema) && isRow(schema.items ?? {})),
    joinRow: candidates(query, joinRow, isRow),
    joinValue: candidates(query, '/$defs/ValueExpression/anyOf/2/additionalProperties', isText, [joinRow]),
    concatArray: candidates(query, concatArray, isArray),
    concatValue: candidates(query, concatArray + '/anyOf/0/items', isText),
    repeatItems: candidates(view, repeatItems, isArray),
    repeatValue: candidates(view, repeatItems + '/anyOf/0/items', isText),
    repeatKey: candidates(view, '/$defs/Repeat/properties/key', isText),
    queryInputs: inputs(query, 'InlineQuerySource', text),
    renderInputs: inputs(view, 'RenderRoot', inputPort),
  };
}

export const exampleFunctions = [
  { name: 'formatLabel', inputs: [text], output: text, run: value => value },
  { name: 'isReady', inputs: [{ type: 'string' }], output: { type: 'boolean' }, run: value => value === 'ready' },
  { name: 'isEnabled', inputs: [], output: { type: 'boolean' }, run: () => true },
  // These CEL names overlap the template built-ins and must not be offered as Boolean @call candidates.
  ...Object.keys(templateOutputs).map(name => ({ name, inputs: [text], output: { type: 'boolean' }, run: () => true })),
  { name: 'makeRows', inputs: [], output: rowArray, run: () => [{ id: 1 }] },
  { name: 'makeLabels', inputs: [], output: textArray, run: () => ['label'] },
  { name: 'makeInputs', inputs: [text], output: inputObject, run: value => ({ text: value }) },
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
      functions: exampleFunctions.map(fn => ({ ...fn, run: unexpected('cel'),
        ...(fn.name === 'formatLabel' && { inputs: [{ type }] }),
      })),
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
    const functions = getAuthoringContracts(first.registry, { celFunctions: exampleFunctions.map(fn => fn.name) })
      .celFunctions.host.filter(entry => entry.status === 'available');

    return {
      paths: {
        topLevel: suggest(rules, queryInput(topQuery), { paths: queryPaths(declaration) }).paths,
        inline: suggest(rules, queryInput(inlineQuery), { paths: queryPaths(declaration.sources.nested.query) }).paths,
        ...httpSuggestions(rules),
      },
      conditions: conditionSuggestions(functions),
      collections: collectionSuggestions(functions, before.components[0].ports.text.schema),
      before, otherHost, after, calls,
    };
  } finally {
    first.dispose();
    second.dispose();
  }
}
