import { getAuthoringContracts, getAuthoringRules } from '@viewstem/core';

const templateOutputs = { concat: { type: 'string' }, formatString: { type: 'string' } };
const jsonPointer = (...tokens) => '/' + tokens.map(token => token.replaceAll('~', '~0').replaceAll('/', '~1')).join('/');
const schemaAnnotations = new Set('$schema title description default examples readOnly writeOnly deprecated $comment'.split(' '));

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
    [jsonPointer(root, name), true]));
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
  const argumentType = functions.find(entry => entry.name === 'isReady')?.inputs[0]?.type;
  return {
    topLevel: suggest(rules, pointer, { functions, accepts: schema => schema.type === 'boolean',
      paths: [['/ports/ready', { type: 'boolean' }], ['/ports/label', { type: 'string' }]] }),
    stringArgument: suggest(rules, '/$defs/ValueCall/oneOf/2/properties/args/items', {
      ancestors: [pointer], functions, accepts: schema => argumentType !== undefined && schema.type === argumentType,
    }),
  };
}

// The example can establish compatibility for simple types and identical
// schemas without local references. Leave other comparisons to the editor.
function valueFits(source, target) {
  if (source === undefined || source === false || target === undefined || target === false) return false;
  if (target === true) return true;
  if (typeof target.type === 'string' && Object.keys(target).every(key => key === 'type' || schemaAnnotations.has(key))) {
    return source.type === target.type || (source.type === 'integer' && target.type === 'number');
  }
  const expected = JSON.stringify(target);
  return !expected.includes('"$ref":') && JSON.stringify(source) === expected;
}

function inputObjectFits(schema, ports) {
  // A whole object cannot supply unknown keys or bind State and Query handles.
  if (!ports || schema.type !== 'object' || schema.additionalProperties !== false) return false;
  const fields = schema.properties ?? {};
  const required = schema.required ?? [];
  return Object.entries(ports).every(([name, port]) => !port.required || (required.includes(name) && Object.hasOwn(fields, name)))
    && Object.entries(fields).every(([name, source]) =>
      Object.hasOwn(ports, name) && ports[name].kind === 'Value' && valueFits(source, ports[name].schema));
}

function collectionSuggestions(functions, queryPorts, renderPorts, ports) {
  const query = getAuthoringRules('Query');
  const view = getAuthoringRules('View');
  const paths = Object.entries(ports).filter(([, port]) => port.schema !== undefined)
    .map(([name, port]) => [jsonPointer('ports', name), port.schema]);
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
  const inputs = (rules, owner, targetPorts) => {
    const whole = '/$defs/' + owner + '/properties/inputs';
    // The cursor is on inputs itself or on its text entry in both examples.
    const target = targetPorts?.text;
    return {
      whole: candidates(rules, whole, schema => inputObjectFits(schema, targetPorts)),
      value: candidates(rules, '/$defs/Inputs/anyOf/0/additionalProperties',
        schema => target?.kind === 'Value' && valueFits(schema, target.schema), [whole]),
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
    queryInputs: inputs(query, 'InlineQuerySource', queryPorts),
    renderInputs: inputs(view, 'RenderRoot', renderPorts),
  };
}

// The host supplies the Registry, the current declarations, and its publication list.
export function authoringExample(registry, query, collectionPorts, selection) {
  const rules = getAuthoringRules('Query');
  const defs = rules.schema.$defs;
  const queryInput = ref => defs[ref.split('/').at(-1)].properties.transform.$ref.slice(1) + '/properties/input';
  const contracts = getAuthoringContracts(registry, selection);
  const functions = contracts.celFunctions.host.filter(entry => entry.status === 'available');
  const button = contracts.components.find(entry => entry.id === 'app.Button' && entry.status === 'available');
  const inline = query.sources.nested.query;
  const queryPorts = Object.fromEntries(Object.entries(inline.ports ?? {}).map(([name, port]) => [name,
    port.typeRef === undefined ? port
      : { ...port, schema: registry.list({ kind: 'Type', id: port.typeRef })[0]?.spec.schema },
  ]));
  return {
    paths: {
      topLevel: suggest(rules, queryInput(defs.Query.properties.spec.$ref), { paths: queryPaths(query) }).paths,
      inline: suggest(rules, queryInput(defs.InlineQuerySource.properties.query.$ref),
        { paths: queryPaths(inline) }).paths,
      ...httpSuggestions(rules),
    },
    conditions: conditionSuggestions(functions),
    collections: collectionSuggestions(functions, queryPorts, button?.ports, collectionPorts),
    contracts,
  };
}
