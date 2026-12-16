import { createRegistry, createRuntime } from '@viewstem/core';
import { createHttpExecutor, createServerExecutor } from '@viewstem/core/http';
import { createRenderer } from '@viewstem/dom';
import { ui } from '@viewstem/ui';
import { libraryEndpoint, type ExampleDefinition, type Locale } from './definitions';
import { makeNotice } from './notice-function.mjs';

// Both sides run locally. Only the public Datasource is editable in the lesson.
function createRoomLookup(locale: Locale) {
  const baseUrl = 'https://rooms.example.test';
  const execute = createServerExecutor<string>({
    registry: createRegistry([{ kind: 'Datasource', id: 'library-api', spec: { kind: 'Http', baseUrl } }]),
    datasources: { 'library-api': {
      '/rooms': {
        ports: { room: { kind: 'Value', required: true, schema: { type: 'string', enum: ['reading', 'media'] } } },
        select(row) {
          if (!row || typeof row !== 'object' || !('room' in row && 'free' in row && 'total' in row)) {
            throw new Error('Invalid room response');
          }
          return { room: row.room, free: row.free, total: row.total };
        },
      },
    } },
    authorize: ({ caller }) => caller === 'reader',
    requestTimeoutMs: 5000,
    http: {
      authorize: ({ destination, method }) => method === 'GET' && new URL(destination).origin === baseUrl,
      maxResponseBodyBytes: 4096,
      transport: async url => {
        const media = new URL(String(url)).searchParams.get('room') === 'media';
        const room = media ? (locale === 'ko' ? '미디어실' : 'Media room') : (locale === 'ko' ? '열람실' : 'Reading room');
        return Response.json({ room, free: media ? 4 : 8, total: media ? 6 : 12, staffNote: 'Inventory check' });
      },
    },
  });
  return async (url: URL, signal?: AbortSignal) => {
    const params = Object.fromEntries(url.searchParams);
    if (url.searchParams.size !== Object.keys(params).length) return new Response(null, { status: 400 });
    const result = await execute({ datasourceRef: 'library-api', path: url.pathname, params }, { caller: 'reader', signal });
    return Response.json(result);
  };
}

export function createExamplePreview(
  target: HTMLElement,
  definition: ExampleDefinition,
  locale: Locale,
  exampleId: string | undefined,
  onError: NonNullable<Parameters<ReturnType<typeof createRenderer>['attach']>[2]>['onError'],
) {
  let requestCount = 0;
  const lookup = definition.fixture === 'rooms' ? createRoomLookup(locale) : undefined;
  const runtime = createRuntime({
    functions: exampleId === 'input-object-call' ? [makeNotice] : [],
    requestExecutor: createHttpExecutor({ transport: async (url, request) => {
      if (!definition.fixture) throw new Error('No example response is configured.');
      if (definition.fixture === 'rooms') {
        const target = new URL(String(url));
        if (!lookup || target.origin !== libraryEndpoint.baseUrl || request?.method !== 'GET' || request.body != null) {
          return new Response(null, { status: 400 });
        }
        return lookup(target, request.signal ?? undefined);
      }
      const endpoint = libraryEndpoint[definition.fixture];
      if (String(url) !== libraryEndpoint.baseUrl + endpoint.path || request?.method !== endpoint.method) {
        throw new Error('No sample response matches this request.');
      }
      if (definition.fixture === 'reservation') {
        const body: unknown = typeof request.body === 'string' ? JSON.parse(request.body) : null;
        if (body === null || typeof body !== 'object'
          || !('name' in body) || typeof body.name !== 'string'
          || !('slot' in body) || typeof body.slot !== 'string') {
          throw new Error('The sample POST expects a name and a slot.');
        }
        return Response.json({ code: 'LIB-014', name: body.name, slot: body.slot }, { status: 201 });
      }
      const free = 8 - (requestCount++ % 4);
      return Response.json({
        availability: { room: locale === 'ko' ? '열람실' : 'Reading room', free, total: 12 },
        mediaRoom: { room: locale === 'ko' ? '미디어실' : 'Media room', free: 4, total: 6 },
      });
    } }),
  });
  runtime.registry.registerResourceSet(ui);
  if (definition.resources) runtime.registry.registerResources(definition.resources);
  target.setAttribute('data-viewstem-ui', '');
  const renderer = createRenderer({ runtime });

  return {
    async run() {
      const screen = renderer.mount({ target, source: definition.view, inputs: definition.inputs, onError });
      const view = await screen.ready;
      const report = await screen.whenSettled(view.initial);
      const failure = report.queryErrors[0]?.error ?? view.getSnapshot().errors[0];
      if (lookup && failure?.code === 'EXECUTION_BLOCKED') {
        throw new Error(locale === 'ko'
          ? '모의 서버가 조회를 거절했습니다. /rooms 경로에 room 값으로 reading 또는 media만 보내세요.'
          : 'The simulated server denied this lookup. Send only room=reading or room=media to /rooms.');
      }
      if (failure) throw new Error(failure.message);
    },
    async dispose() { await renderer.dispose(); runtime.dispose(); },
  };
}
