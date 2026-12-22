import { createRegistry } from '@viewstem/core';
import { createServerExecutor } from '@viewstem/core/http';

type Caller = { id: string };
const registry = createRegistry();
const execute = createServerExecutor<Caller>({
  registry,
  datasources: { catalog: { '/products': {
    ports: { color: { kind: 'Value', required: true, schema: { type: 'string', enum: ['red', 'blue'] } } },
    select: async (body, context) => ({ body, caller: context.caller.id })
  } } },
  authorize: ({ caller }) => caller.id.length > 0,
  http: { authorize: ({ caller }) => !!caller.id, maxResponseBodyBytes: 1024 },
  requestTimeoutMs: 5000
});
void execute({ datasourceRef: 'catalog', path: '/products', params: { color: 'red' } }, { caller: { id: 'a' } });
// @ts-expect-error caller is required per call
void execute({ datasourceRef: 'catalog', path: '/products' }, {});
// @ts-expect-error destination authorization is required
createServerExecutor<Caller>({ registry, datasources: {}, authorize: () => true, http: { maxResponseBodyBytes: 1 }, requestTimeoutMs: 1 });
// @ts-expect-error selector is required
createServerExecutor<Caller>({ registry, datasources: { a: { '/x': {} } }, authorize: () => true, http: { authorize: () => true, maxResponseBodyBytes: 1 }, requestTimeoutMs: 1 });
// @ts-expect-error operation authorization is required
createServerExecutor<Caller>({ registry, datasources: {}, http: { authorize: () => true, maxResponseBodyBytes: 1 }, requestTimeoutMs: 1 });
// @ts-expect-error response limit is required
createServerExecutor<Caller>({ registry, datasources: {}, authorize: () => true, http: { authorize: () => true }, requestTimeoutMs: 1 });

const http = { authorize: () => true, maxResponseBodyBytes: 512 };
const settings = { registry, datasources: {}, authorize: () => true, requestTimeoutMs: 5000 };
// @ts-expect-error a caller cannot be shared in HTTP configuration
createServerExecutor<Caller>({ ...settings, http: { ...http, caller: { id: 'a' } } });
// @ts-expect-error only one timeout applies to the lookup
createServerExecutor<Caller>({ ...settings, http: { ...http, requestTimeoutMs: 5 } });
// @ts-expect-error filters are string values, not expressions
void execute({ datasourceRef: 'catalog', path: '/products', params: { color: { '@path': '/ports/color' } } }, { caller: { id: 'a' } });
// @ts-expect-error server selectors must produce JSON
createServerExecutor<Caller>({ ...settings, http, datasources: { catalog: { '/products': { select: () => undefined } } } });

createServerExecutor<Caller>({ ...settings, http, concurrency: undefined });
createServerExecutor<Caller>({ ...settings, http, concurrency: { maxActive: 1, maxQueued: 0 } });
// @ts-expect-error queue capacity must be explicit
createServerExecutor<Caller>({ ...settings, http, concurrency: { maxActive: 1 } });
// @ts-expect-error active capacity must be explicit
createServerExecutor<Caller>({ ...settings, http, concurrency: { maxQueued: 1 } });
// @ts-expect-error capacities must be numeric
createServerExecutor<Caller>({ ...settings, http, concurrency: { maxActive: '2', maxQueued: 0 } });

// @ts-expect-error published server connections have fixed URL parameters
createServerExecutor<Caller>({ ...settings, http: { ...http, allowUrlCredentials: true } });

const sharedHttp = { ...http, allowUrlCredentials: false };
// @ts-expect-error shared HTTP settings must also exclude URL credential policies
createServerExecutor<Caller>({ ...settings, http: sharedHttp });
