import { createTickets } from './concurrency.mjs';
import { capture } from './result.mjs';
import { copy, fields, freeze, name, object, record } from '../definition.mjs';
import { dataEntries, expressionKind, formatParts, pointerKeys } from '../expression-syntax.mjs';
import { compilePorts } from '../ports.mjs';
import { prepareHeaders } from './headers.mjs';
import { createExecution, failure, isParam, joinAddress } from './index.mjs';

const invalid = () => { throw failure('INVALID_DEFINITION'); };
const blocked = () => { throw failure('EXECUTION_BLOCKED'); };
const routePath = /^(?:\/[a-zA-Z0-9_-]+)+$/;

// Registry validation accepts author expressions. Published connections may
// read only the server capabilities available at that point in execution.
function checkTemplate(value, roots) {
  if (!value || typeof value !== 'object') return;
  const checkPath = path => {
    const [root, key, ...rest] = pointerKeys(path);
    if (!roots.includes(root)) invalid();
    if (root === 'secrets' && (!key || rest.length)) invalid();
    if (root === 'auth' && (key !== 'token' || rest.length)) invalid();
  };
  const kind = expressionKind(value);
  if (kind === 'path') return checkPath(value['@path']);
  if (kind === 'call' && value['@call'] === 'formatString') {
    // A computed format string could introduce another reference at runtime.
    for (const part of formatParts(value.args.value)) if (part.path) checkPath(part.path);
    return;
  }
  for (const child of Object.values(value)) checkTemplate(child, roots);
}

function checkHeaders(headers, roots) {
  if (headers === undefined) return;
  checkTemplate(headers, roots);
  if (expressionKind(headers)) return;
  // Check every declared name now, but defer expression results until execution.
  prepareHeaders(Object.fromEntries(dataEntries(object(headers)).map(([name, value]) =>
    [name, expressionKind(value) ? null : value])));
}

// URLSearchParams would silently replace unpaired surrogates after approval.
function isParamString(value) {
  return typeof value === 'string' && value.isWellFormed();
}

function isFixedParam(value) {
  return isParam(value) && (typeof value !== 'string' || value.isWellFormed());
}

function fixedParams(params = {}) {
  if (expressionKind(object(params))) invalid();
  const keys = new Set();
  for (const [key, value] of dataEntries(params)) {
    if (value !== null && !(Array.isArray(value) ? value.every(isFixedParam) : isFixedParam(value))) invalid();
    if (!key.isWellFormed()) invalid();
    keys.add(key);
  }
  return keys;
}

function checkConnection(source, resolveSecret) {
  if (source.kind !== 'Http') invalid();
  joinAddress(source.baseUrl, '/');
  if (Object.keys(source.secrets ?? {}).length && !resolveSecret) invalid();
  checkHeaders(source.headers, ['secrets', 'auth']);
  if (source.auth) {
    const { request, token } = source.auth;
    if (typeof request.method !== 'string') invalid();
    joinAddress(request.baseUrl ?? source.baseUrl, request.path);
    fixedParams(request.params);
    checkHeaders(request.headers, ['secrets']);
    checkTemplate(request.body, ['secrets']);
    checkTemplate(token, ['response']);
  }
  return fixedParams(source.params);
}

function compileRoute(route, fixed) {
  fields(route, ['ports', 'select']);
  const { select, ports = {} } = route;
  if (typeof select !== 'function') invalid();
  const declarations = copy(object(ports));
  for (const [key, port] of Object.entries(declarations)) {
    if (!key || !key.isWellFormed() || fixed.has(key) || key.startsWith('@')) invalid();
    fields(port, ['kind', 'schema', 'required']);
    fields(port.schema, ['type', 'enum']);
    const { type, enum: choices } = port.schema;
    if (type !== 'string' || (choices !== undefined &&
        (!Array.isArray(choices) || !choices.every(isParamString)))) invalid();
  }
  return { select, inputs: compilePorts({ resourceKind: 'Query', ports: declarations }) };
}

function publish(registry, datasources, resolveSecret) {
  if (typeof registry?.get !== 'function') invalid();
  const published = new Map();
  for (const [id, definitions] of Object.entries(object(datasources))) {
    const definition = registry.get('Datasource', name(id));
    if (definition.kind !== 'Datasource' || definition.id !== id) invalid();
    const source = freeze(copy(definition.spec));
    const fixed = checkConnection(source, resolveSecret);
    const routes = new Map();
    for (const [path, route] of Object.entries(object(definitions))) {
      if (!routePath.test(path)) invalid();
      routes.set(path, compileRoute(route, fixed));
    }
    published.set(id, { source, routes });
  }
  return published;
}

async function approved(policy, context) {
  try { return (await policy(context)) === true; }
  catch { return false; }
}

function prepare(published, input, caller, signal) {
  if (caller == null) blocked();
  const request = copy(input);
  fields(request, ['datasourceRef', 'path', 'params']);
  if (!Object.hasOwn(request, 'datasourceRef') || !Object.hasOwn(request, 'path')) blocked();
  const { datasourceRef, path } = request;
  const params = Object.hasOwn(request, 'params') ? object(request.params) : {};
  const connection = published.get(datasourceRef);
  const route = connection?.routes.get(path);
  if (!route) blocked();
  if (!Object.values(params).every(isParamString)) blocked();
  const prepared = route.inputs.prepare(params, { mode: 'explicit' });
  const context = Object.freeze({ caller, datasourceRef, path, params: prepared.ports, signal });
  return { context, source: connection.source, select: route.select };
}

// Leave thenable assimilation to await so a then getter is read only once.
// A plain JSON field named then must not delay the snapshot.
function needsAwait(value) {
  if (value === null || typeof value !== 'object') return typeof value === 'function';
  if (!Array.isArray(value) && !record(value)) return true;
  if (!('then' in value)) return false;
  const then = Object.getOwnPropertyDescriptor(value, 'then');
  return !then || !Object.hasOwn(then, 'value') || typeof then.value === 'function';
}

function serverTickets(options) {
  const limits = Object.hasOwn(options, 'concurrency') ? options.concurrency : undefined;
  if (limits === undefined) return;
  if (Array.isArray(limits)) invalid();
  fields(limits, ['maxActive', 'maxQueued']);
  if (!Object.hasOwn(limits, 'maxActive') || !Object.hasOwn(limits, 'maxQueued')) invalid();
  const { maxActive, maxQueued } = limits;
  if (!Number.isSafeInteger(maxActive) || maxActive < 1 ||
      !Number.isSafeInteger(maxQueued) || maxQueued < 0) invalid();
  return createTickets(maxActive, maxQueued);
}

export function createServerExecutor(options) {
  try {
    fields(options, ['registry', 'datasources', 'authorize', 'http', 'requestTimeoutMs', 'concurrency']);
    const ticket = serverTickets(options);
    const { registry, datasources, authorize, http, requestTimeoutMs } = options;
    fields(http, ['authorize', 'resolveSecret', 'transport', 'clock', 'maxResponseBodyBytes']);
    const { authorize: destination, resolveSecret, transport, clock, maxResponseBodyBytes } = http;
    if (typeof authorize !== 'function' || typeof destination !== 'function' ||
        !Number.isSafeInteger(requestTimeoutMs) || !Number.isSafeInteger(maxResponseBodyBytes) ||
        (resolveSecret !== undefined && typeof resolveSecret !== 'function') ||
        (transport !== undefined && typeof transport !== 'function') ||
        (clock !== undefined && !['now', 'set', 'clear'].every(key => typeof clock[key] === 'function'))) invalid();
    const published = publish(registry, datasources, resolveSecret);
    return createExecution({
      clock, transport, resolveSecret, maxResponseBodyBytes, requestTimeoutMs,
      authorize: context => approved(destination, context),
    }, async (input, caller, signal, check, seat, stop) => {
      let operation;
      try { operation = prepare(published, input, caller, signal); }
      catch { blocked(); }
      const { context, source, select } = operation;
      check();
      if (seat) {
        const entered = seat.enter();
        if (entered === false) {
          stop('QUEUE_FULL');
          check();
        } else if (entered !== true) {
          await entered;
          // Withdrawal wakes the waiter with a committed cancellation or timeout.
          check();
        }
      }
      const allowed = await approved(authorize, context);
      check();
      if (!allowed) blocked();
      return {
        plan: { version: 1, datasource: source, request: { method: 'GET', path: context.path }, inputs: {} },
        params: context.params,
        async select(body, overflow) {
          try {
            const result = select(body, context);
            return capture(needsAwait(result) ? await result : result, maxResponseBodyBytes, check, overflow);
          } catch {
            check();
            throw failure('HTTP_ERROR');
          }
        },
      };
    }, ticket);
  } catch { invalid(); }
}
