import { prepareHeaders } from './headers.mjs';
import { createValueEvaluator, expressionKind, dataEntries, validateTemplate } from './expressions.mjs';

// HTTP execution plans are interpreted inside a per-call capability scope.
const messages = {
  INVALID_DEFINITION: 'Invalid HTTP definition', REFERENCE_NOT_FOUND: 'HTTP reference unavailable',
  INVALID_EXPRESSION: 'Invalid HTTP expression', TYPE_MISMATCH: 'Invalid HTTP value type',
  INPUT_NOT_READY: 'HTTP input is not ready',
  HTTP_ERROR: 'HTTP execution failed', TIMEOUT: 'HTTP execution timed out',
  CANCELLED: 'HTTP execution cancelled', EXECUTION_BLOCKED: 'HTTP execution blocked',
};
// Internal terminal codes must not be accepted from arbitrary callback errors.
export function failure(code) {
  if (code === 'QUEUE_FULL') return { code, message: 'Server execution queue is full' };
  if (code === 'LIMIT_EXCEEDED') return { code, message: 'HTTP response body limit exceeded' };
  return { code, message: messages[code] };
}
const invalid = () => { throw failure('INVALID_DEFINITION'); };
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

function publicErrorCode(error) {
  try {
    if (error === null || (typeof error !== 'object' && typeof error !== 'function')) return 'HTTP_ERROR';
    // Do not invoke accessors, walk prototypes, or coerce opaque values.
    // Even descriptor inspection can throw for a Proxy; keep it inside the guard.
    const descriptor = Object.getOwnPropertyDescriptor(error, 'code');
    const code = descriptor?.value;
    if (typeof code === 'string' && own(messages, code)) return code;
  } catch {
    // Never retain the original exception or a failure of the sanitizer itself.
  }
  return 'HTTP_ERROR';
}

export function joinAddress(baseUrl, path) {
  if (typeof baseUrl !== 'string') invalid();
  let base;
  try { base = new URL(baseUrl); } catch { invalid(); }
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || /[?#]/.test(base.href)) invalid();
  if (typeof path !== 'string' || /^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/.test(path)
      || /[?#\\\u0000-\u0020]/.test(path)) invalid();
  // Reject decoded traversal/separators rather than relying on URL normalization.
  for (const part of path.split('/')) {
    let decoded;
    try { decoded = decodeURIComponent(part); } catch { invalid(); }
    if (decoded === '..' || /[\/\\]/.test(decoded)) invalid();
  }
  return new URL(`${base.href.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`);
}
function recordObject(value) {
  if (value === null || typeof value !== 'object') invalid();
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype) invalid();
  return value;
}
export function isParam(value) {
  return typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value);
}
function params(value = {}) {
  recordObject(value);
  const result = new URLSearchParams();
  for (const [key, item] of Object.entries(value)) {
    if (item === null) continue;
    for (const entry of Array.isArray(item) ? item : [item]) {
      if (!isParam(entry)) invalid();
      result.append(key, String(entry));
    }
  }
  return result;
}
function jsonValue(value, active = new WeakSet()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if (value === null || typeof value !== 'object' || active.has(value)) invalid();
  if (!Array.isArray(value)) recordObject(value);
  active.add(value);
  try {
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        if (!own(value, i)) invalid();
        jsonValue(value[i], active);
      }
    } else for (const item of Object.values(value)) jsonValue(item, active);
  } finally { active.delete(value); }
}
const mediaType = value => (value ?? '').split(';')[0].trim().toLowerCase();
const jsonType = type => type === 'application/json' || /^application\/[\w.+-]+\+json$/.test(type);
function encodeBody(template, headers) {
  if (!own(template, 'body')) return undefined;
  if (['GET', 'HEAD'].includes(template.method)) invalid();
  const value = template.body;
  if (!own(headers, 'content-type')) headers['content-type'] = typeof value === 'string' ? 'text/plain;charset=UTF-8' : 'application/json';
  const type = mediaType(headers['content-type']);
  if (jsonType(type)) { jsonValue(value); return JSON.stringify(value); }
  if (type === 'application/x-www-form-urlencoded') return params(value).toString();
  if (type.startsWith('text/') && typeof value === 'string') return value;
  invalid();
}
function headerNames(declaration, literal = false) {
  if (declaration === undefined) return;
  recordObject(declaration);
  if (!literal && expressionKind(declaration)) return;
  const names = literal ? Object.keys(declaration) : dataEntries(declaration).map(([name]) => name);
  prepareHeaders(Object.fromEntries(names.map(name => [name, null])));
}
function requestTemplate(request, allowWhole = false) {
  recordObject(request);
  if (allowWhole && expressionKind(request)) { validateTemplate(request); return; }
  for (const key of ['baseUrl', 'method', 'path', 'headers', 'params', 'body']) validateTemplate(request[key]);
  headerNames(request.headers);
}
const systemClock = { now: () => performance.now(), set: (fn, ms) => setTimeout(fn, ms), clear: id => clearTimeout(id) };

// Cancellation is cooperative. Cleanup must never delay or replace the terminal error.
function cancelBody(stream) {
  try { Promise.resolve(stream.cancel()).catch(() => {}); }
  catch { /* A custom transport may throw synchronously. */ }
}

// Read internal slots across realms without consulting transport-defined properties.
const typedArray = Object.getPrototypeOf(Uint8Array.prototype);
const arrayKind = Object.getOwnPropertyDescriptor(typedArray, Symbol.toStringTag).get;
const arrayBuffer = Object.getOwnPropertyDescriptor(typedArray, 'buffer').get;
const arrayByteOffset = Object.getOwnPropertyDescriptor(typedArray, 'byteOffset').get;
const arrayByteLength = Object.getOwnPropertyDescriptor(typedArray, 'byteLength').get;

// Some runtimes retain a record for each dependent signal until its source
// is collected. Share one private signal even across executor instances.
const cancellations = new WeakMap();
function cancellationGroup(signal) {
  let group = cancellations.get(signal);
  if (!group) {
    // A listener on the caller's signal could be blocked by stopImmediatePropagation.
    const dependent = AbortSignal.any([signal]);
    const pending = new Set();
    dependent.addEventListener('abort', () => {
      for (const cancel of pending) cancel();
    }, { once: true });
    group = { dependent, pending };
    cancellations.set(signal, group);
  }
  return group.pending;
}

function denyCredential() {
  throw failure('EXECUTION_BLOCKED');
}

// One scope per HTTP send. Cache permission, never the credential value.
function restrictedParams(scope, secrets, policy, destination, check, resolve) {
  let approvedSecrets;
  let approvedLogin = false;

  async function approve(identity) {
    if (policy === false) denyCredential();
    check();
    let allowed;
    try { allowed = await policy({ ...destination, ...identity }); }
    catch { allowed = false; }
    check();
    if (allowed !== true) denyCredential();
  }

  return {
    values: scope.values,
    async authorizeAuth() {
      if (!approvedLogin) {
        await approve({ source: 'login' });
        approvedLogin = true;
      }
    },
    async readSecret(alias) {
      if (secrets === undefined || !own(recordObject(secrets), alias)) throw failure('REFERENCE_NOT_FOUND');
      const reference = secrets[alias];
      if (typeof reference !== 'string') invalid();
      if (!approvedSecrets?.has(reference)) {
        await approve({ source: 'secret', reference });
        (approvedSecrets ??= new Set()).add(reference);
      }
      check();
      return resolve(reference);
    },
  };
}

export function createHttpExecutor(options = {}) {
  return createExecution(options);
}

// Only the private server entry can supply admission. Both modes use the same
// clock, terminal state and response cleanup from entry through selection.
export function createExecution({
  transport = fetch, clock = systemClock, requestTimeoutMs = 30000, maxResponseBodyBytes,
  caller: fixedCaller, authorize, allowUrlCredentials = true, resolveSecret = async () => { throw failure('EXECUTION_BLOCKED'); },
} = {}, admit, ticket) {
  if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs <= 0) invalid();
  if (maxResponseBodyBytes !== undefined && (!Number.isSafeInteger(maxResponseBodyBytes) || maxResponseBodyBytes <= 0)) invalid();
  if (authorize !== undefined && typeof authorize !== 'function') invalid();
  if (typeof allowUrlCredentials !== 'boolean' && typeof allowUrlCredentials !== 'function') invalid();
  const restrictUrl = allowUrlCredentials !== true;
  const authorizeRequest = authorize ?? (() => true);
  return async function executeRequest(input, context = {}) {
    let signal, pending, plan;
    let caller = fixedCaller;
    if (admit) {
      // Context access and signal setup can throw before the execution race.
      try {
        if (context == null || !Object.hasOwn(context, 'caller')) throw failure('EXECUTION_BLOCKED');
        signal = context.signal;
        caller = context.caller;
        if (signal) pending = cancellationGroup(signal);
      } catch (error) { throw failure(publicErrorCode(error)); }
    } else {
      signal = context.signal;
      try { plan = structuredClone(input); } catch { throw failure('INVALID_DEFINITION'); }
      if (signal) pending = cancellationGroup(signal);
    }
    const controller = new AbortController();
    const seat = ticket?.();
    let timer;
    let terminal;
    let cleanupBody;
    let deadline;
    let closed = false;
    let rejectStopped;
    const stopped = new Promise((_, reject) => { rejectStopped = reject; });
    function stop(code) {
      if (terminal) return;
      terminal = code;
      seat?.withdraw();
      // A transport may stop propagation of the shared abort event.
      cleanupBody?.();
      controller.abort();
      rejectStopped(failure(code));
    }
    const cancelled = () => stop('CANCELLED');
    function arm() {
      if (closed || terminal) return;
      const remaining = deadline - clock.now();
      if (terminal) return;
      if (remaining <= 0) stop('TIMEOUT');
      else timer = { token: clock.set(onTimer, Math.min(remaining, 2147483647)) };
    }
    function onTimer() {
      try { arm(); }
      catch (error) { if (!terminal) stop(publicErrorCode(error)); }
    }
    function check() {
      // The final deadline check also runs from catch. Guard both host reads.
      try {
        if (!terminal && signal?.aborted) stop('CANCELLED');
        if (!terminal && clock.now() >= deadline) stop('TIMEOUT');
      } catch (error) { if (!terminal) stop(publicErrorCode(error)); }
      if (terminal) throw failure(terminal);
    }
    const evaluate = createValueEvaluator(check);
    async function evaluateHeaders(declaration, scope, literal = false) {
      if (declaration === undefined) return;
      const value = recordObject(literal ? declaration : await evaluate(declaration, scope));
      prepareHeaders(value); // Validate each declaration before evaluating/merging the next one.
      return value; // Keep null entries so they still remove inherited headers during merging.
    }
    async function readLimitedBody(response, json) {
      let reader;
      let output;
      let finished = false;
      function cleanup() {
        if (!reader) return;
        // A failed cancel can leave read() pending. Release on abort without waiting
        // for finally, and drop ownership before invoking transport callbacks.
        const active = reader;
        reader = undefined;
        cleanupBody = undefined;
        if (!finished) {
          // End Fetch consumption even when the transport never settles read().
          output?.error(failure(terminal ?? 'HTTP_ERROR'));
          cancelBody(active);
        }
        try { active.releaseLock(); }
        catch { /* Preserve the execution result. */ }
      }
      try {
        const body = response.body;
        if (response.bodyUsed) throw failure('HTTP_ERROR');
        if (body === null) {
          if (json) throw failure('HTTP_ERROR');
          return '';
        }
        reader = body.getReader();
        cleanupBody = cleanup;
        let remaining = maxResponseBodyBytes;
        const stream = new ReadableStream({
          start(controller) { output = controller; },
          async pull(controller) {
            for (;;) {
              check();
              const { done, value } = await reader.read();
              check();
              if (done) {
                finished = true;
                controller.close();
                cleanup();
                return;
              }
              if (arrayKind.call(value) !== 'Uint8Array') throw failure('HTTP_ERROR');
              const size = arrayByteLength.call(value);
              // Fetch may retain every enqueued chunk until EOF, even empty ones.
              if (size === 0) continue;
              if (size > remaining) {
                stop('LIMIT_EXCEEDED');
                return;
              }
              // Pin the checked range before copying. A length-tracking view can
              // grow concurrently, and the transport can reuse its storage.
              const range = new Uint8Array(arrayBuffer.call(value), arrayByteOffset.call(value), size);
              const copy = new Uint8Array(range);
              remaining -= size;
              controller.enqueue(copy);
              return;
            }
          },
        }, { highWaterMark: 0 });
        check();
        const limited = new Response(stream);
        const result = await (json ? limited.json() : limited.text());
        check();
        if (!json) return result;
        jsonValue(result);
        check();
        return result;
      } catch {
        check();
        // Record the failure before a transport's cancel hook can re-enter the executor.
        stop('HTTP_ERROR');
        throw failure('HTTP_ERROR');
      } finally {
        cleanup();
      }
    }

    async function send(template, defaults, context, { login = false, approvedParams } = {}) {
      check();
      const methodScope = { values: context };
      const addressScope = restrictUrl ? { values: context, authorizeAuth: denyCredential } : methodScope;
      const literal = login && expressionKind(template) !== null;
      const request = recordObject(literal ? await evaluate(template, addressScope) : template);
      if (literal) headerNames(request.headers, true);
      const field = value => literal ? value : evaluate(value, addressScope);
      const method = literal ? request.method : await evaluate(request.method, methodScope);
      if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].includes(method)) invalid();
      // Select before evaluation: an unused fallback never reads a value or secret.
      const baseUrl = request.baseUrl === undefined
        ? await evaluate(defaults.baseUrl, addressScope) : await field(request.baseUrl);
      const path = await field(request.path);
      check();
      const url = joinAddress(baseUrl, path);
      const destination = url.href;
      if (!await authorizeRequest({ caller, method, destination })) throw failure('EXECUTION_BLOCKED');
      check();
      // Only a request with an authorized destination receives this capability.
      // Recursive expressions retain the same scope; token extraction gets none.
      const resolve = reference => resolveSecret(reference, { caller, destination, signal: controller.signal });
      const scope = {
        values: context,
        readSecret: alias => {
          if (!own(plan.datasource.secrets ?? {}, alias)) throw failure('REFERENCE_NOT_FOUND');
          return resolve(plan.datasource.secrets[alias]);
        },
      };
      const headers = prepareHeaders(await evaluateHeaders(defaults.headers, scope), await evaluateHeaders(request.headers, scope, literal));
      const paramScope = restrictUrl
        ? restrictedParams(scope, plan.datasource.secrets, allowUrlCredentials, { caller, destination, method }, check, resolve)
        : scope;
      // Validate each evaluated declaration before merging can erase its type.
      const commonParams = defaults.params === undefined ? undefined : recordObject(await evaluate(defaults.params, paramScope));
      // Server parameters are approved values, never expression templates.
      const requestParams = approvedParams ?? (request.params === undefined ? undefined
        : recordObject(literal ? request.params : await evaluate(request.params, paramScope)));
      const query = Object.assign(Object.create(null), commonParams, requestParams);
      url.search = params(query).toString();
      const evaluated = { method };
      if (own(request, 'body')) evaluated.body = literal ? request.body : await evaluate(request.body, scope);
      const body = encodeBody(evaluated, headers);
      check();
      if (!await authorizeRequest({ caller, method, destination: url.href })) throw failure('EXECUTION_BLOCKED');
      check();
      const response = await transport(url, { method, headers, body,
        signal: controller.signal, redirect: 'manual', credentials: 'omit' });
      try { check(); }
      catch (error) {
        if (maxResponseBodyBytes !== undefined) {
          try { cancelBody(response.body); } catch { /* Ignore inaccessible late bodies. */ }
        }
        throw error;
      }
      const empty = method === 'HEAD' || [204, 205].includes(response.status);
      if (response.status < 200 || response.status > 299 || (admit && !login && empty)) {
        if (admit && response.body) cancelBody(response.body);
        throw failure('HTTP_ERROR');
      }
      let resultBody = null;
      if (!empty) {
        const type = mediaType(response.headers.get('content-type'));
        const json = jsonType(type);
        if (!json && ((admit && !login) || !type.startsWith('text/'))) {
          if (admit && response.body) cancelBody(response.body);
          throw failure('HTTP_ERROR');
        }
        if (maxResponseBodyBytes !== undefined) {
          resultBody = await readLimitedBody(response, json);
        } else if (json) {
          try { resultBody = await response.json(); jsonValue(resultBody); }
          catch { throw failure('HTTP_ERROR'); }
        } else resultBody = await response.text();
      }
      check();
      return { status: response.status, headers: Object.fromEntries(response.headers), body: resultBody };
    }
    async function work() {
      if (signal?.aborted) throw failure('CANCELLED');
      pending?.add(cancelled);
      deadline = clock.now() + requestTimeoutMs;
      arm();
      check();
      let operation;
      if (admit) {
        operation = await admit(input, caller, controller.signal, check, seat, stop);
        check();
        plan = operation.plan;
      }
      if (plan.version !== 1 || plan.datasource?.kind !== 'Http' || !plan.request) invalid();
      recordObject(plan.datasource);
      if (!authorize && (plan.datasource.auth || Object.keys(plan.datasource.secrets ?? {}).length)) throw failure('EXECUTION_BLOCKED');
      for (const key of ['baseUrl', 'headers', 'params']) validateTemplate(plan.datasource[key]);
      headerNames(plan.datasource.headers);
      requestTemplate(plan.request);
      if (plan.datasource.auth) {
        recordObject(plan.datasource.auth);
        requestTemplate(plan.datasource.auth.request, true);
        validateTemplate(plan.datasource.auth.token);
      }
      const context = { ports: plan.inputs };
      if (plan.datasource.auth) {
        const auth = plan.datasource.auth;
        if (auth.kind !== 'Login') invalid();
        const response = await send(auth.request, { baseUrl: plan.datasource.baseUrl }, context, { login: true });
        let token;
        try { token = await evaluate(auth.token, { values: { response } }); }
        catch (error) {
          // A server-owned token path reads the upstream response, never caller inputs.
          if (!operation) throw error;
          check();
          throw failure('HTTP_ERROR');
        }
        if (typeof token !== 'string' || token.length === 0 || /[\u0000-\u0020\u007f]/.test(token)) throw failure('HTTP_ERROR');
        context.auth = { token };
      }
      const response = await send(plan.request, plan.datasource, context, { approvedParams: operation?.params });
      if (!operation) return response;
      check();
      const result = await operation.select(response.body, () => {
        check();
        stop('LIMIT_EXCEEDED');
        check(); // Throw immediately, even while selection is still synchronous.
      });
      check();
      return result;
    }
    try { return await Promise.race([work(), stopped]); }
    catch (error) {
      // A server callback can fail after the deadline before the timer gets a turn.
      if (admit && deadline !== undefined && !terminal) check();
      const code = terminal ?? publicErrorCode(error);
      throw failure(code);
    } finally {
      closed = true;
      pending?.delete(cancelled);
      // Approval and transport can remain pending after the outer race settles.
      seat?.finish();
      try { if (timer) clock.clear(timer.token); }
      catch { /* Timer cleanup cannot replace the settled execution result. */ }
      controller.abort();
    }
  };
}
