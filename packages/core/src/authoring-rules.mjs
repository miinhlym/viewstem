import corePackage from '../package.json' with { type: 'json' };
import { freeze } from './definition.mjs';
import { fail } from './errors.mjs';
import { expressionScopes as scopes } from './expression-scopes.mjs';
import { resourceKinds, resourceSchema } from '../../../schemas/resource-schemas.mjs';

export const coreVersion = corePackage.version;

const schemaField = (definition, field) => '/$defs/' + definition + '/properties/' + field;
const builtinResults = { concat: 'string', formatString: 'string' };
const httpAddressRoots = scopes.http.filter(root => root !== 'secrets');
const httpMapDefinitions = { headers: 'HttpHeaders', params: 'HttpParams' };
const hostArgument = '/$defs/ValueCall/oneOf/2/properties/args/items';
const inputValue = '/$defs/Inputs/anyOf/0/additionalProperties';
const objectValue = '/$defs/ValueExpression/anyOf/2/additionalProperties';

function template(schemaPointer, pathRoots, result, { http = false, contextPointer } = {}) {
  return {
    schemaPointer,
    ...(contextPointer && { contextPointer }),
    syntax: 'template',
    pathRoots,
    calls: {
      builtIn: Object.entries(builtinResults).filter(([, type]) => result === 'value' || result.includes(type))
        .map(([name]) => name),
      host: !http,
    },
    ...(pathRoots.includes('auth') && { conditionalRoots: { auth: 'datasourceAuth' } }),
  };
}

function typedTemplate(schemaPointer, pathRoots, result) {
  return [
    template(schemaPointer, pathRoots, result),
    // The called function's input contract determines each argument's type.
    template(hostArgument, pathRoots, 'value', { contextPointer: schemaPointer }),
  ];
}

function inputs(schemaPointer, pathRoots) {
  return [
    ...typedTemplate(schemaPointer, pathRoots, ['object']),
    template(inputValue, pathRoots, 'value', { contextPointer: schemaPointer }),
  ];
}

function directPath(schemaPointer, pathRoots) {
  return { schemaPointer, syntax: 'path', pathRoots };
}

function httpMapRules(field, schemaPointer, pathRoots, contextPointer) {
  const valuePointer = '/$defs/' + httpMapDefinitions[field] + '/anyOf/1/additionalProperties';
  const mapRoots = pathRoots.filter(root => root !== 'secrets');
  return [
    // An entire header or parameter declaration must resolve to a record.
    template(schemaPointer, mapRoots, ['object'], { http: true, contextPointer }),
    template(valuePointer, pathRoots, field === 'headers' ? ['string', 'null'] : ['string', 'number', 'boolean', 'null', 'array'],
      { http: true, contextPointer: contextPointer ?? schemaPointer }),
  ];
}

function httpRequestRules(contextPointer, addressRoots, requestRoots) {
  return [
    ...['method', 'path', 'baseUrl'].map(field =>
      template(schemaField('HttpRequest', field), addressRoots, ['string'], { http: true, contextPointer })),
    ...['headers', 'params'].flatMap(field =>
      httpMapRules(field, schemaField('HttpRequest', field), requestRoots, contextPointer)),
    template(schemaField('HttpRequest', 'body'), requestRoots, 'value', { http: true, contextPointer }),
  ];
}

const concatArray = schemaField('Concat', 'with') + '/items';
const joinRight = schemaField('Join', 'right');
const joinRow = joinRight + '/anyOf/0/items';
const repeatItems = schemaField('Repeat', 'items');

const rules = [
  { schemaPointer: schemaField('VariableSpec', 'expression'), syntax: 'cel' },
  template(schemaField('Transform', 'input'), scopes.queryTransform, 'value'),
  ...typedTemplate(concatArray, scopes.queryTransform, ['array']),
  template(concatArray + '/anyOf/0/items', scopes.queryTransform, 'value'),
  ...typedTemplate(joinRight, scopes.queryTransform, ['array']),
  ...typedTemplate(joinRow, scopes.queryTransform, ['object']),
  template(objectValue, scopes.queryTransform, 'value', { contextPointer: joinRow }),
  ...['ReferencedQuerySource', 'InlineQuerySource'].flatMap(definition =>
    inputs(schemaField(definition, 'inputs'), scopes.portsOnly)),
  // Login can fall back to the shared base URL before an auth token exists.
  template(schemaField('DatasourceSpec', 'baseUrl'), scopes.portsOnly, ['string'], { http: true }),
  ...['headers', 'params'].flatMap(field =>
    httpMapRules(field, schemaField('DatasourceSpec', field), scopes.http)),
  directPath(schemaField('Login', 'request'), scopes.portsOnly),
  template(schemaField('Login', 'token'), scopes.loginToken, ['string'], { http: true }),
  ...httpRequestRules(schemaField('Login', 'request'), scopes.portsOnly, scopes.loginRequest),
  ...['ReferencedHttpSource', 'InlineHttpSource'].flatMap(definition =>
    httpRequestRules(schemaField(definition, 'request'), httpAddressRoots, scopes.http)),
  ...['ActionInvoke', 'ActionQuery', 'ActionVariable'].flatMap(definition =>
    inputs(schemaField(definition, 'inputs'), scopes.action)),
  ...['If', 'Assert'].flatMap(definition => typedTemplate(schemaField(definition, 'condition'), scopes.action, ['boolean'])),
  template(schemaField('Assert', 'message'), scopes.action, ['string']),
  template(schemaField('SetState', 'value'), scopes.action, 'value'),
  template(schemaField('ActionSpec', 'output') + '/properties/value', scopes.action, 'value'),
  directPath(schemaField('SetState', 'target'), scopes.portsOnly),
  directPath(schemaField('RefreshQuery', 'target'), scopes.portsOnly),
  template(schemaField('State', 'initial'), scopes.state, 'value'),
  ...inputs(schemaField('Derived', 'inputs'), scopes.state),
  ...inputs(schemaField('QueryUse', 'inputs'), scopes.queryUse),
  ...['executeWhen', 'autoRefreshWhen'].flatMap(field =>
    typedTemplate(schemaField('QueryUse', field), scopes.queryUse, ['boolean'])),
  directPath(schemaField('Reaction', 'watch') + '/items', scopes.state),
  directPath(schemaField('Reaction', 'target'), scopes.state),
  ...['RenderRoot', 'ComponentNode'].flatMap(definition => [
    ...inputs(schemaField(definition, 'inputs'), scopes.render),
    ...typedTemplate(schemaField(definition, 'when'), scopes.render, ['boolean']),
  ]),
  ...typedTemplate(repeatItems, scopes.render, ['array']),
  template(repeatItems + '/anyOf/0/items', scopes.render, 'value'),
  ...typedTemplate(schemaField('Repeat', 'key'), scopes.render, ['string', 'number']),
  directPath('/$defs/SlotPath', scopes.slot),
  template(schemaField('EmitBinding', 'payload'), scopes.event, 'value'),
  ...inputs(schemaField('ActionCall', 'inputs'), scopes.event),
];

const snapshots = new Map();

export function getAuthoringRules(kind) {
  if (!resourceKinds.includes(kind)) fail('INVALID_DEFINITION', { location: '/kind' });
  if (!snapshots.has(kind)) {
    const schema = structuredClone(resourceSchema(kind));
    const hasDefinition = pointer => Object.hasOwn(schema.$defs, pointer.split('/')[2]);
    const expressionRules = rules.filter(rule => hasDefinition(rule.schemaPointer)
      && (!rule.contextPointer || hasDefinition(rule.contextPointer)));
    snapshots.set(kind, freeze({ coreVersion, schema, expressionRules }));
  }
  return snapshots.get(kind);
}
