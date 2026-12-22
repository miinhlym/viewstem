import type { Awaitable, HttpExecutionPlan, HttpResponse, JsonValue, Registry } from './index.js';
export type { HttpExecutionPlan, HttpResponse, RequestExecutor } from './index.js';

type UrlCredentialContext = Parameters<NonNullable<HttpExecutorOptions['authorize']>>[0] & (
  | { readonly source: 'secret'; readonly reference: string }
  | { readonly source: 'login'; readonly reference?: never }
);

export interface HttpExecutorOptions {
  /** Omit or pass true for legacy behavior. A callback can grant exceptions only in query parameters. */
  readonly allowUrlCredentials?: boolean | ((context: UrlCredentialContext) => Awaitable<boolean>) | undefined;
  /** Positive safe integer per Login or data response, measured on the Fetch body stream. Omit for no limit. */
  readonly maxResponseBodyBytes?: number;
  readonly transport?: typeof fetch; readonly requestTimeoutMs?: number; readonly caller?: unknown;
  readonly clock?: { readonly now: () => number; readonly set: (callback: () => void, milliseconds: number) => unknown; readonly clear: (token: unknown) => void };
  readonly authorize?: (context: {
    readonly caller: unknown;
    readonly destination: string;
    readonly method: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS';
  }) => Awaitable<boolean>;
  readonly resolveSecret?: (reference: string, context: { readonly caller: unknown; readonly destination: string; readonly signal: AbortSignal }) => Awaitable<string>;
}
export function createHttpExecutor(options?: HttpExecutorOptions): (plan: HttpExecutionPlan, context?: { readonly signal?: AbortSignal }) => Promise<HttpResponse>;

type ServerRequest = {
  readonly datasourceRef: string;
  readonly path: string;
  readonly params?: Readonly<Record<string, string>>;
};
type ServerContext<Caller> = Required<ServerRequest> & {
  readonly caller: Caller;
  readonly signal: AbortSignal;
};
type ServerPort = {
  readonly kind: 'Value';
  readonly required?: boolean;
  readonly schema: { readonly type: 'string'; readonly enum?: readonly string[] };
  readonly default?: never;
  readonly typeRef?: never;
};
type ServerRoute<Caller> = {
  readonly ports?: Readonly<Record<string, ServerPort>>;
  readonly select: (body: JsonValue, context: ServerContext<Caller>) => Awaitable<JsonValue>;
};
type ServerHttpOptions<Caller> = Pick<HttpExecutorOptions, 'transport' | 'clock'> & {
  readonly caller?: never;
  readonly requestTimeoutMs?: never;
  readonly allowUrlCredentials?: never;
  /** Enforced separately on Login, data and the serialized public result. */
  readonly maxResponseBodyBytes: number;
  readonly authorize: (context: {
    readonly caller: Caller;
    readonly destination: string;
    readonly method: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS';
  }) => Awaitable<boolean>;
  readonly resolveSecret?: (reference: string, context: {
    readonly caller: Caller;
    readonly destination: string;
    readonly signal: AbortSignal;
  }) => Awaitable<string>;
};

/**
 * Publish selected GET paths from a private Registry.
 * Pass a stable, authenticated caller snapshot per invocation. The executor retains
 * the reference. Keep identity and permissions immutable until the call settles.
 */
export function createServerExecutor<Caller>(options: {
  readonly registry: Registry;
  readonly datasources: Readonly<Record<string, Readonly<Record<string, ServerRoute<Caller>>>>>;
  readonly authorize: (context: ServerContext<Caller>) => Awaitable<boolean>;
  readonly http: ServerHttpOptions<Caller>;
  /** Shared across calls to this executor. Omit to retain unrestricted parallel execution. */
  readonly concurrency?: {
    /** Positive safe integer. Counts logical calls, including approval and selection. */
    readonly maxActive: number;
    /** Nonnegative safe integer. Zero rejects immediately with QUEUE_FULL when busy. */
    readonly maxQueued: number;
  } | undefined;
  /** One deadline covering preparation, waiting, approval, HTTP and result selection. */
  readonly requestTimeoutMs: number;
}): (request: ServerRequest, context: {
  readonly caller: Caller;
  readonly signal?: AbortSignal;
}) => Promise<JsonValue>;

export {};
