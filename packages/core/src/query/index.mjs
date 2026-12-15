import { equal } from '../schema.mjs';
import { normalize, encodeBoundary } from '../values.mjs';
import { protect } from '../immutable.mjs';
import { safeError, at, error as publicError } from '../errors.mjs';
import { compilePorts } from '../ports.mjs';
import { createValueEvaluator, isRecord, validateTemplate } from '../http/expressions.mjs';
import { QueryUsage } from './usage.mjs';

const own = (value, key) => Object.hasOwn(value, key);
const escape = key => key.replace(/~/g, '~0').replace(/\//g, '~1');
const fail = code => { throw { code, message: code }; };
const record = value => { if (!isRecord(value)) fail('INVALID_DEFINITION'); return value; };
const objectSpec = definition => definition?.spec ?? definition;
const wrap = (error, location, resource) => at(error, { location, ...(resource ? { resource } : {}) }, 'HTTP_ERROR');

export function joinRows(left, right, step) {
  if (!Array.isArray(left) || !Array.isArray(right) || !left.every(isRecord) || !right.every(isRecord)) fail('TYPE_MISMATCH');
  const compoundKeys = new Map();
  const keys = (rows, side) => rows.map(row => {
    const tuple = step.on.map(pair => {
      if (!own(row, pair[side])) fail('REFERENCE_NOT_FOUND');
      const key = row[pair[side]];
      if (key !== null && (!['string', 'number', 'boolean'].includes(typeof key) || (typeof key === 'number' && !Number.isFinite(key)))) fail('TYPE_MISMATCH');
      return key;
    });
    if (tuple.length === 1) return tuple[0];
    if (tuple.includes(null)) return null;
    // Intern each primitive part without copying long strings into a serialized key.
    // The final Map identifies the complete tuple for the row index below.
    let key = compoundKeys;
    for (const part of tuple) {
      let next = key.get(part);
      if (!next) key.set(part, next = new Map());
      key = next;
    }
    return key;
  });
  const leftKeys = keys(left, 'left'), rightKeys = keys(right, 'right');
  const result = [], rightFirst = step.mode === 'right';
  const includeUnmatched = rightFirst || step.mode === 'left' || step.mode === undefined;
  const indexedRows = rightFirst ? left : right;
  const indexedKeys = rightFirst ? leftKeys : rightKeys;
  const index = new Map();
  indexedRows.forEach((row, i) => {
    const key = indexedKeys[i];
    if (key === null) return;
    const bucket = index.get(key);
    if (bucket) bucket.push(row); else index.set(key, [row]);
  });
  const outerRows = rightFirst ? right : left;
  const outerKeys = rightFirst ? rightKeys : leftKeys;
  outerRows.forEach((row, i) => {
    const key = outerKeys[i];
    const matches = key === null ? undefined : index.get(key);
    if (matches) {
      for (const match of matches) result.push(rightFirst ? { ...match, ...row } : { ...row, ...match });
    } else if (includeUnmatched) result.push({ ...row });
  });
  return result;
}

// A released slot transfers directly to the oldest waiter, including while its
// continuation is pending. Only direct request plans acquire slots.
function requestSlots(limit) {
  if (!Number.isSafeInteger(limit) || limit <= 0) fail('INVALID_DEFINITION');
  const waiting = new Set();
  let active = 0;
  return {
    acquire(signal) {
      if (active < limit) {
        active++;
        return;
      }
      return new Promise((resolve, reject) => {
        const cancel = () => {
          waiting.delete(admit);
          reject(publicError('CANCELLED'));
        };
        const admit = () => {
          signal.removeEventListener('abort', cancel);
          resolve();
        };
        waiting.add(admit);
        signal.addEventListener('abort', cancel, { once: true });
      });
    },
    release() {
      const next = waiting.values().next().value;
      if (!next) { active--; return; }
      waiting.delete(next);
      next();
    },
  };
}

/** Query definitions are resolved by the registry; usage lifetimes own all reuse. */
export function createQueryEngine({ registry, requestExecutor, maxConcurrentQueryRequests, requestTimeoutMs = 30_000, functions = registry?.functions ?? [], clock = { now: () => performance.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: id => clearTimeout(id) } } = {}) {
  if (!registry || typeof registry.get !== 'function' || typeof requestExecutor !== 'function'
      || !Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs <= 0) fail('INVALID_DEFINITION');
  const slots = maxConcurrentQueryRequests === undefined ? undefined : requestSlots(maxConcurrentQueryRequests);
  const caches = new Map();
  let nextRequest = 0;
  const get = (configuration, kind, id) => {
    const definition = configuration.get(kind, id);
    if (!definition) fail('REFERENCE_NOT_FOUND');
    return definition;
  };
  const resolve = (use, configuration) => {
    if (typeof use === 'string') return { definition: get(configuration, 'Query', use), resource: { kind: 'Query', id: use }, location: '/spec' };
    record(use);
    if (own(use, 'queryRef')) return resolve(use.queryRef, configuration);
    if (own(use, 'query')) return { definition: use.query, location: '/query' };
    return { definition: use, ...(use.id ? { resource: { kind: 'Query', id: use.id } } : {}), location: use.spec ? '/spec' : '' };
  };
  const prepare = (use, inputs, mode = 'explicit', configuration = registry) => {
    const spec = objectSpec(resolve(use, configuration).definition);
    return compilePorts({ resourceKind: 'Query', ports: spec.ports ?? {}, types: configuration.types?.() ?? {} }).prepare(inputs, { mode });
  };
  // Timeouts belong to each request plan, never to an entire composite execution.
  const executePlan = (plan, signal, isOpen, onCleanupError, onFailure) => new Promise((resolve, reject) => {
    const controller = new AbortController();
    let done = false, timer;
    const clear = handle => {
      if (handle === undefined) return;
      try { clock.clearTimeout(handle); }
      catch (cause) { onCleanupError?.(safeError(cause)); }
    };
    const finish = (value, error) => {
      if (done) return;
      done = true;
      signal?.removeEventListener('abort', abort);
      // A waiter may already have a slot and resume before the caller's catch.
      if (error && !signal.aborted) onFailure?.(error);
      controller.abort();
      clear(timer);
      if (error) reject(error); else resolve(value);
    };
    const abort = () => finish(undefined, { code: 'CANCELLED', message: 'CANCELLED' });
    const open = () => !done && !signal?.aborted && isOpen();
    const now = () => typeof clock.now === 'function' ? clock.now() : clock.now;
    let deadline;
    const arm = () => {
      try {
        if (!open()) { abort(); return; }
        const remaining = deadline - now();
        if (!open()) { abort(); return; }
        if (remaining <= 0) finish(undefined, { code: 'TIMEOUT', message: 'TIMEOUT' });
        else {
          const handle = clock.setTimeout(arm, Math.min(remaining, 2_147_483_647));
          if (!open()) { clear(handle); abort(); }
          else timer = handle;
        }
      } catch (cause) { finish(undefined, safeError(cause, 'HTTP_ERROR')); }
    };
    if (!open()) { abort(); return; }
    signal?.addEventListener('abort', abort, { once: true });
    try {
      deadline = now() + requestTimeoutMs;
      arm();
      if (!open()) { abort(); return; }
      Promise.resolve(requestExecutor(plan, { signal: controller.signal })).then(
        value => finish(value), error => finish(undefined, safeError(error, 'HTTP_ERROR')),
      );
    } catch (error) { finish(undefined, safeError(error, 'HTTP_ERROR')); }
  });
  async function execute(use, { registry: configuration = registry, inputs = {}, preparedInputs, signal: parentSignal, owner, fresh = true, isCurrent = () => true, isOpen = () => true, onCleanupError } = {}) {
    const root = resolve(use, configuration), controller = new AbortController();
    const abort = () => controller.abort();
    if (parentSignal?.aborted) abort(); else parentSignal?.addEventListener('abort', abort, { once: true });
    let firstFailure;
    const signal = controller.signal, staged = new Map();
    const committed = owner === undefined ? new Map() : caches.get(owner) ?? new Map();
    const check = () => { if (signal.aborted || !isOpen()) fail('CANCELLED'); };
    const evaluate = createValueEvaluator(check, functions);
    const recordFailure = (error, location, resource, parentSource) => {
      if (firstFailure) return firstFailure;
      const failure = wrap(error, location, resource);
      if (!slots || signal.aborted) return failure;
      // Preserve the full source chain before cancellation can win Promise.all.
      firstFailure = failure;
      for (let parent = parentSource; parent; parent = parent.parent) {
        firstFailure = wrap(firstFailure, parent.location, parent.resource);
      }
      controller.abort();
      return firstFailure;
    };
    const node = async (definition, originalValues, path, location, resource, cacheable, lineage = [], parentSource) => {
      check();
      const spec = objectSpec(definition); record(spec); record(spec.sources); record(spec.transform);
      if (lineage.includes(spec)) fail('INVALID_DEFINITION');
      const nextLineage = [...lineage, spec];
      if (lineage.length && isRecord(originalValues)) for (const [name, port] of Object.entries(spec.ports ?? {})) {
        if (port.required && (!own(originalValues, name) || originalValues[name] === undefined))
          throw publicError('INPUT_NOT_READY', { location: `${location}/ports/${escape(name)}`, ...(resource ? { resource } : {}) });
      }
      const prepared = (lineage.length ? undefined : preparedInputs)
        ?? compilePorts({ resourceKind: 'Query', ports: spec.ports ?? {}, types: configuration.types?.() ?? {} }).prepare(originalValues, { mode: 'explicit' });
      const values = prepared.ports;
      if (prepared.status !== 'ready') fail('INPUT_NOT_READY');
      const key = JSON.stringify(path), cached = committed.get(key);
      if (cacheable && !fresh && cached && cached.definition === definition && equal(cached.inputs, values)) return cached.value;
      const output = Object.create(null);
      await Promise.all(Object.entries(spec.sources).map(async ([alias, source]) => {
        let admitted = false;
        const sourceLocation = `${location}/sources/${escape(alias)}`;
        const sourceFailure = error => recordFailure(error, sourceLocation, resource, parentSource);
        try {
          record(source);
          const declarations = ['queryRef', 'query', 'datasourceRef', 'datasource'].filter(key => own(source, key));
          if (declarations.length !== 1) fail('INVALID_DEFINITION');
          if (own(source, 'queryRef') || own(source, 'query')) {
            if (own(source, 'request')) fail('INVALID_DEFINITION');
            const child = own(source, 'queryRef') ? get(configuration, 'Query', source.queryRef) : source.query;
            const nestedInputs = await evaluate(source.inputs === undefined ? {} : source.inputs, {
              values: { ports: values }, onFailure: slots && sourceFailure,
            });
            record(nestedInputs);
            const referenced = own(source, 'queryRef');
            output[alias] = await node(child, nestedInputs, [...path, alias],
              referenced ? '/spec' : `${sourceLocation}/query${child.spec ? '/spec' : ''}`,
              referenced ? { kind: 'Query', id: source.queryRef } : resource, true, nextLineage,
              slots && { location: sourceLocation, resource, parent: parentSource });
          } else {
            if (own(source, 'inputs')) fail('INVALID_DEFINITION');
            record(source.request);
            const datasource = objectSpec(own(source, 'datasourceRef') ? get(configuration, 'Datasource', source.datasourceRef) : source.datasource);
            const plan = { version: 1, requestId: `viewstem-${++nextRequest}`,
              datasource: normalize(datasource), request: normalize(source.request), inputs: encodeBoundary(values) };
            if (slots) {
              check();
              const pending = slots.acquire(signal);
              if (pending) await pending;
              admitted = true;
              check();
            }
            const response = await executePlan(plan, signal, isOpen, onCleanupError, slots && sourceFailure);
            check(); output[alias] = normalize(response.body);
          }
        } catch (error) {
          throw sourceFailure(error);
        } finally {
          if (admitted) slots.release();
        }
      }));
      check();
      const scope = { values: { ports: values, sources: output } };
      let transformLocation = `${location}/transform/input`;
      const transformFailure = error => recordFailure(error, transformLocation, resource, parentSource);
      if (slots) scope.onFailure = transformFailure;
      if (!own(spec.transform, 'input')) fail('INVALID_DEFINITION');
      let value;
      try { validateTemplate(spec.transform.input, new WeakSet(), functions); value = await evaluate(spec.transform.input, scope); }
      catch (error) { throw transformFailure(error); }
      const steps = spec.transform.steps === undefined ? [] : spec.transform.steps;
      if (!Array.isArray(steps)) fail('INVALID_DEFINITION');
      for (const [index, step] of steps.entries()) {
        transformLocation = `${location}/transform/steps/${index}`;
        try {
          if (step.kind === 'Concat') {
            if (!Array.isArray(step.with)) fail('INVALID_DEFINITION');
            const extra = await evaluate(step.with, scope);
            if (!Array.isArray(value) || !extra.every(Array.isArray)) fail('TYPE_MISMATCH');
            const joined = value.slice();
            for (const items of extra) for (const item of items) joined.push(item);
            value = joined;
          } else if (step.kind === 'Join') {
            if (!['left', 'right', 'inner'].includes(step.mode === undefined ? 'left' : step.mode)
                || !Array.isArray(step.on) || !step.on.length || !step.on.every(pair => isRecord(pair) && typeof pair.left === 'string' && typeof pair.right === 'string')) fail('INVALID_DEFINITION');
            value = joinRows(value, await evaluate(step.right, scope), step);
          } else fail('INVALID_DEFINITION');
          check();
        } catch (error) { throw transformFailure(error); }
      }
      value = protect(normalize(value));
      staged.set(key, { definition, inputs: values, value });
      return value;
    };
    try {
      const value = await node(root.definition, inputs, [root.resource?.id ?? root.definition], root.location, root.resource, false);
      check();
      if (owner !== undefined && isCurrent()) {
        const next = new Map(committed);
        for (const [key, entry] of staged) next.set(key, entry);
        caches.set(owner, next);
      }
      return value;
    } catch (error) { throw firstFailure ?? safeError(error, 'HTTP_ERROR'); }
    finally { parentSignal?.removeEventListener('abort', abort); controller.abort(); }
  }
  const engine = { execute, prepare, forget: owner => caches.delete(owner),
    createUsage: (use, options = {}) => new QueryUsage(engine, use, options) };
  return engine;
}
