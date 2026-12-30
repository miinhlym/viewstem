import corePackage from '../package.json' with { type: 'json' };
import { freeze } from './definition.mjs';
import { fail } from './errors.mjs';
import { expressionScopes as scopes } from './expression-scopes.mjs';
import { resourceKinds, resourceSchema } from '../../../schemas/resource-schemas.mjs';

export const coreVersion = corePackage.version;

const schemaField = (definition, field) => '/$defs/' + definition + '/properties/' + field;
const builtinCalls = ['concat', 'formatString'];
const httpAddressRoots = scopes.http.filter(root => root !== 'secrets');
const httpMapDefinitions = { headers: 'HttpHeaders', params: 'HttpParams' };

function template(schemaPointer, pathRoots, {
  http = false, contextPointer, allowCalls = true, allowStringCalls = allowCalls,
} = {}) {
  return {
    schemaPointer,
    ...(contextPointer && { contextPointer }),
    syntax: 'template',
    pathRoots,
    calls: { builtIn: allowStringCalls ? builtinCalls : [], host: allowCalls && !http },
    ...(pathRoots.includes('auth') && { conditionalRoots: { auth: 'datasourceAuth' } }),
  };
}

function booleanCondition(contextPointer, pathRoots) {
  return [
    template(contextPointer, pathRoots, { allowStringCalls: false }),
    // The condition evaluates to Boolean, but a host call can take string arguments.
    template('/$defs/ValueCall/oneOf/2/properties/args/items', pathRoots, { contextPointer }),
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
    template(schemaPointer, mapRoots, { http: true, contextPointer, allowCalls: false }),
    template(valuePointer, pathRoots, { http: true, contextPointer: contextPointer ?? schemaPointer }),
  ];
}

function httpRequestRules(contextPointer, addressRoots, requestRoots) {
  return [
    ...['method', 'path', 'baseUrl'].map(field =>
      template(schemaField('HttpRequest', field), addressRoots, { http: true, contextPointer })),
    ...['headers', 'params'].flatMap(field =>
      httpMapRules(field, schemaField('HttpRequest', field), requestRoots, contextPointer)),
    template(schemaField('HttpRequest', 'body'), requestRoots, { http: true, contextPointer }),
  ];
}

const rules = [
  { schemaPointer: schemaField('VariableSpec', 'expression'), syntax: 'cel' },
  template(schemaField('Transform', 'input'), scopes.queryTransform),
  template(schemaField('Concat', 'with'), scopes.queryTransform),
  template(schemaField('Join', 'right'), scopes.queryTransform),
  ...['ReferencedQuerySource', 'InlineQuerySource'].map(definition =>
    template(schemaField(definition, 'inputs'), scopes.portsOnly)),
  // Login can fall back to the shared base URL before an auth token exists.
  template(schemaField('DatasourceSpec', 'baseUrl'), scopes.portsOnly, { http: true }),
  ...['headers', 'params'].flatMap(field =>
    httpMapRules(field, schemaField('DatasourceSpec', field), scopes.http)),
  directPath(schemaField('Login', 'request'), scopes.portsOnly),
  template(schemaField('Login', 'token'), scopes.loginToken, { http: true }),
  ...httpRequestRules(schemaField('Login', 'request'), scopes.portsOnly, scopes.loginRequest),
  ...['ReferencedHttpSource', 'InlineHttpSource'].flatMap(definition =>
    httpRequestRules(schemaField(definition, 'request'), httpAddressRoots, scopes.http)),
  ...['ActionInvoke', 'ActionQuery', 'ActionVariable'].map(definition =>
    template(schemaField(definition, 'inputs'), scopes.action)),
  ...['If', 'Assert'].flatMap(definition => booleanCondition(schemaField(definition, 'condition'), scopes.action)),
  template(schemaField('Assert', 'message'), scopes.action),
  template(schemaField('SetState', 'value'), scopes.action),
  template(schemaField('ActionSpec', 'output') + '/properties/value', scopes.action),
  directPath(schemaField('SetState', 'target'), scopes.portsOnly),
  directPath(schemaField('RefreshQuery', 'target'), scopes.portsOnly),
  template(schemaField('State', 'initial'), scopes.state),
  template(schemaField('Derived', 'inputs'), scopes.state),
  template(schemaField('QueryUse', 'inputs'), scopes.queryUse),
  ...['executeWhen', 'autoRefreshWhen'].flatMap(field =>
    booleanCondition(schemaField('QueryUse', field), scopes.queryUse)),
  directPath(schemaField('Reaction', 'watch') + '/items', scopes.state),
  directPath(schemaField('Reaction', 'target'), scopes.state),
  ...['RenderRoot', 'ComponentNode'].flatMap(definition => [
    template(schemaField(definition, 'inputs'), scopes.render),
    ...booleanCondition(schemaField(definition, 'when'), scopes.render),
  ]),
  ...['items', 'key'].map(field => template(schemaField('Repeat', field), scopes.render)),
  directPath('/$defs/SlotPath', scopes.slot),
  template(schemaField('EmitBinding', 'payload'), scopes.event),
  template(schemaField('ActionCall', 'inputs'), scopes.event),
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
