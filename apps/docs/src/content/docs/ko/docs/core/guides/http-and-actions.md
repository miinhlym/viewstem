---
title: "HTTP와 코드 Action 연결하기"
description: "HTTP 실행기를 주입하고 앱 함수를 타입이 있는 Action으로 노출합니다."
sidebar:
  order: 3
---

HTTP 실행기를 주입하고 앱 함수를 타입이 있는 Action으로 노출합니다.

## 일정한 결과를 내는 예제 실행하기

아래 Node 예제는 로컬 mock transport를 사용하므로 실제 네트워크 요청을 보내지 않습니다. Core를 설치한 프로젝트에 `http-action.mjs`로 저장하고 Node로 실행하세요.

```js title="http-action.mjs"
import { createRegistry, createRuntime, defineCodeAction, defineResourceSet } from '@viewstem/core';
import { createHttpExecutor } from '@viewstem/core/http';

const registry = createRegistry();
registry.registerResourceSet(defineResourceSet({
  id: 'projection', version: '1',
  components: [{
    contract: { kind: 'Component', id: 'Empty', spec: {} },
    connectorId: 'projection-example', implementation: {},
  }],
}));
const label = defineCodeAction({
  definition: {
    kind: 'Action', id: 'label',
    spec: {
      ports: { name: { kind: 'Value', schema: { type: 'string' }, required: true } },
      output: { schema: { type: 'string' } },
    },
  },
});
registry.registerAction(label.implement(({ inputs }) => `Hello, ${inputs.name}`));
const execute = createHttpExecutor({
  authorize: ({ destination }) => new URL(destination).origin === 'https://api.example.test',
  transport: async () => new Response(JSON.stringify({ title: 'Project' }), {
    headers: { 'content-type': 'application/json' },
  }),
});
const runtime = createRuntime({ registry, requestExecutor: execute });
const view = await runtime.createView({
  queries: { project: { query: {
    sources: { main: {
      datasource: { kind: 'Http', baseUrl: 'https://api.example.test' },
      request: { method: 'GET', path: '/projects/1' },
    } },
    transform: { input: { '@path': '/sources/main/title' } },
  } } },
  render: { id: 'empty', componentRef: 'Empty' },
});
const report = await view.whenSettled(view.initial);
console.log(report.queryErrors.length); // 0
console.log(view.getQuery('project').getSnapshot().data); // Project
console.log(await view.invokeAction({ actionRef: 'label', inputs: { name: 'Viewstem' } }));
// Hello, Viewstem
await runtime.dispose();
```

Query는 응답 본문을 `Project`로 변환합니다. 코드 Action은 준비된 입력을 받아 스키마로 검증되는 문자열을 반환합니다. Action 등록 항목은 선언한 계약과 호스트 함수를 결합합니다. 예제의 Component에는 렌더러 없이 View를 준비하고 스냅샷을 읽는 데 필요한 바인딩만 등록합니다.

## 실제 전송 연결하기

기본 전송은 `fetch`입니다. 호스트가 직접 실행 계획을 중계한다면 `requestExecutor(plan, { signal })`에서 전달받은 계획과 실제 호출자의 권한을 서버에서 검증하세요. 서버가 관리하는 연결만 허용하려면 아래와 같이 공개 GET 경로를 제공하세요. 이 경우 브라우저는 실행 계획을 보내지 않습니다.

## 서버에서 상품 조회 허용하기

사용자는 색상을 선택하고 서버는 연결 주소, 허용할 색상과 공개할 상품 정보를 결정합니다. 브라우저와 서버의 Registry에 같은 ID인 `catalog`를 등록해도 각자 다른 주소를 사용합니다.

1. 브라우저 Query가 호스트에 `GET /data/catalog/products?color=red`를 보냅니다.
2. 호스트는 인증된 세션에서 호출자를 정하고 요청을 검증한 뒤 [`createServerExecutor`](../../http/#createserverexecutoroptions)로 만든 함수에 조회 조건과 호출 문맥을 따로 전달합니다.
3. 서버는 조회 권한과 목적지를 검사하고 비공개 API를 호출합니다. `select`는 호출자 조직의 상품명만 반환합니다.

아래 코드를 `catalog-lookup.mjs`로 저장하고 Node에서 실행하세요. 한 파일에서 양쪽 전송과 인증된 세션을 모의합니다. 실제 배포에서는 서버 코드와 비공개 Registry를 브라우저 번들에서 제외하세요.

```js title="catalog-lookup.mjs"
import { createRegistry, createRuntime, defineResourceSet } from '@viewstem/core';
import { createServerExecutor } from '@viewstem/core/http';

// Server
let upstreamCalls = 0;
const execute = createServerExecutor({
  registry: createRegistry([{
    kind: 'Datasource', id: 'catalog',
    spec: { kind: 'Http', baseUrl: 'https://catalog.example.test' },
  }]),
  datasources: {
    catalog: {
      '/products': {
        ports: {
          color: { kind: 'Value', required: true, schema: { type: 'string', enum: ['red', 'blue'] } },
        },
        select: (rows, { caller }) => rows
          .filter(row => row.tenant === caller.tenant)
          .map(({ name }) => ({ name })),
      },
    },
  },
  authorize: ({ caller }) => caller.canReadCatalog,
  requestTimeoutMs: 5000,
  http: {
    maxResponseBodyBytes: 1048576,
    authorize: ({ destination, method }) => method === 'GET'
      && new URL(destination).origin === 'https://catalog.example.test',
    transport(url) {
      upstreamCalls++;
      const rows = [
        { tenant: 'A', color: 'red', name: 'Shirt', cost: 10 },
        { tenant: 'B', color: 'red', name: 'Hat', cost: 5 },
      ];
      return Response.json(rows.filter(row => row.color === url.searchParams.get('color')));
    },
  },
});

async function handle(url, init, session) {
  const headers = { 'Cache-Control': 'private, no-store' };
  const match = /^\?color=([a-z]+)$/.exec(url.search);
  if (init.method !== 'GET' || init.body != null || url.pathname !== '/data/catalog/products' || !match) {
    return new Response(null, { status: 400, headers });
  }
  const caller = Object.freeze({ tenant: session.tenant, canReadCatalog: session.canReadCatalog });
  try {
    const result = await execute(
      { datasourceRef: 'catalog', path: '/products', params: { color: match[1] } },
      { caller, signal: init.signal },
    );
    return Response.json(result, { headers });
  } catch (error) {
    return new Response(null, { status: error.code === 'EXECUTION_BLOCKED' ? 403 : 502, headers });
  }
}

// Browser
const registry = createRegistry([{
  kind: 'Datasource', id: 'catalog',
  spec: { kind: 'Http', baseUrl: 'https://app.example.test/data/catalog' },
}]);
registry.registerResourceSet(defineResourceSet({
  id: 'preview', version: '1',
  components: [{
    contract: { kind: 'Component', id: 'Empty', spec: {} },
    connectorId: 'preview', implementation: {},
  }],
}));
const query = {
  ports: { color: { kind: 'Value', required: true, schema: { type: 'string' } } },
  sources: { products: {
    datasourceRef: 'catalog',
    request: { method: 'GET', path: '/products', params: { color: { '@path': '/ports/color' } } },
  } },
  transform: { input: { '@path': '/sources/products' } },
};

async function lookup(color, transport) {
  const runtime = createRuntime({ registry, http: {
    authorize: ({ destination, method }) => method === 'GET'
      && new URL(destination).origin === 'https://app.example.test',
    transport,
  } });
  try {
    const view = await runtime.createView({
      queries: { list: { query, inputs: { color } } },
      render: { id: 'empty', componentRef: 'Empty' },
    });
    const report = await view.whenSettled(view.initial);
    if (report.queryErrors.length) throw report.queryErrors[0].error;
    console.log(JSON.stringify(view.getQuery('list').getSnapshot().data));
  } finally {
    await runtime.dispose();
  }
}

// Simulate authenticated sessions on the host.
for (const [color, canReadCatalog] of [['red', true], ['red', false], ['green', true]]) {
  const session = { tenant: 'A', canReadCatalog };
  await lookup(color, async (url, init) => {
    const response = await handle(url, init, session);
    console.log(init.method, url.pathname + url.search, response.status);
    return response;
  }).catch(error => console.log(error.code));
}
console.log('Upstream calls:', upstreamCalls);
```

첫 요청은 `200`과 `[{"name":"Shirt"}]`를 반환합니다. 다른 조직의 상품과 원가는 제외됩니다. 조회 권한이 없는 사용자와 허용되지 않은 색상(`green`)은 모두 서버에서 `EXECUTION_BLOCKED`로 거절합니다. 예제의 호스트는 이를 `403`으로 변환하고 브라우저 Query는 `HTTP_ERROR`를 보고합니다. 세 요청 중 첫 요청만 비공개 API를 호출합니다.

실제 호스트에서는 URL 정규화 전에 원본 경로와 중복 키를 검사하고 입력 크기를 제한하세요. 브라우저가 보낸 신원이나 권한을 그대로 사용하지 마세요. 기본 HTTP 전송은 `credentials: 'omit'`을 사용합니다. 세션 쿠키가 필요하면 브라우저의 `http.transport`에서 허용한 동일 출처의 엔드포인트에 한해 `fetch(url, { ...init, credentials: 'same-origin' })`을 호출하세요. 브라우저의 쿠키를 비공개 API로 전달하지 마세요.

## 동시 조회 제한하기

서버 시작 시 `createLookup({ transport, authorize })`를 한 번 호출하고 반환된 함수를 공유하세요. 이 예제는 승인된 사용자가 상품 이름 전체를 볼 수 있다고 가정합니다. 인증과 HTTP 입력 검사는 호스트에서 먼저 처리하고 잘못된 HTTP 형식은 400으로 거절하세요.

한 건을 처리하는 동안 추가 요청은 기다리지 않고 거절됩니다. 이 서비스는 경로와 입력의 유효성을 공개하지 않기 위해 미등록 경로, 승인 거절, 포화에 모두 빈 403 응답을 보냅니다. 응답 시간은 달라질 수 있습니다. 상위 API 실패는 502로 구분합니다.

`lookup`을 호출하기 전에 인증된 세션에서 [이번 조회에 필요한 신원과 권한을 복사하세요](../../http/#조회-중-호출자-정보-유지). 복사한 값을 `caller`로 전달하고 조회가 끝날 때까지 변경하지 마세요.

```js title="bounded-lookup.mjs"
import { createRegistry } from '@viewstem/core';
import { createServerExecutor } from '@viewstem/core/http';

export function createLookup({ transport, authorize }) {
  const baseUrl = 'https://catalog.example.test';
  const execute = createServerExecutor({
    registry: createRegistry([
      { kind: 'Datasource', id: 'catalog', spec: { kind: 'Http', baseUrl } },
    ]),
    datasources: { catalog: {
      '/products': {
        select: rows => rows.map(({ name }) => {
          if (typeof name !== 'string') throw new Error();
          return { name };
        }),
      },
    } },
    concurrency: { maxActive: 1, maxQueued: 0 },
    requestTimeoutMs: 5000,
    authorize,
    http: {
      transport,
      authorize: ({ method, destination }) =>
        method === 'GET' && new URL(destination).origin === baseUrl,
      maxResponseBodyBytes: 65536,
    },
  });
  const headers = { 'Cache-Control': 'private, no-store' };
  return async function lookup(request, { caller, signal }) {
    try {
      const data = await execute(request, { caller, signal });
      return Response.json(data, { headers });
    } catch (error) {
      const hidden = error.code === 'EXECUTION_BLOCKED' || error.code === 'QUEUE_FULL';
      return new Response(null, { status: hidden ? 403 : 502, headers });
    }
  };
}
```

## 열람실 조회 연결하기

[열람실 예제](../../../../examples/server-lookup/)의 서버는 위 상품 예제처럼 호출자를 인증하고 허용된 GET 요청만 실행합니다. 서버에서 공개한 `/rooms`의 `room` 입력은 `reading`과 `media`만 허용하세요. 선택기는 직원용 메모를 제외합니다.

- 승인하면 HTTP 200과 `{"room":"열람실","free":8,"total":12}`를 반환합니다.
- 직원실처럼 허용되지 않은 조회는 HTTP 403과 빈 본문을 반환합니다. 서버 장애는 502 등 별도 상태로 전달합니다.

일반 HTTP 실행기는 403과 502를 모두 `HTTP_ERROR`로 처리합니다. 아래 코드를 `room-executor.mjs`로 저장하세요. 이 실행기는 열람실 요청에만 사용합니다. 브라우저에서 응답 상태를 확인해 403만 거절로 표시하고, 성공한 응답은 검증 후 좌석 정보로 표시합니다. `request`, `approved`, `denied`, `seats`는 화면에서 사용하는 값입니다. 서버에서 이 구조를 만들 필요가 없습니다.

```js title="room-executor.mjs"
import { createHttpExecutor } from '@viewstem/core/http';

/**
 * @param {(url: URL, signal?: AbortSignal | null) => Promise<Response>} send
 * @returns {import('@viewstem/core').RequestExecutor}
 */
export function createRoomExecutor(send) {
  return async (plan, context) => {
    if (plan.datasource.auth || plan.request.body !== undefined) {
      throw { code: 'EXECUTION_BLOCKED', message: 'Expected a room lookup' };
    }
    let request = '';
    let denied = false;
    const execute = createHttpExecutor({
      maxResponseBodyBytes: 4096,
      authorize: ({ method }) => method === 'GET',
      transport: async (input, init) => {
        const url = new URL(String(input));
        request = 'GET ' + url.pathname + url.search;
        const response = await send(url, init?.signal);
        denied = response.status === 403;
        if (!response.ok) void response.body?.cancel().catch(() => {});
        return response;
      },
    });

    try {
      const { status, body: seats } = await execute(plan, context);
      if (status !== 200 || !seats || typeof seats !== 'object' || Array.isArray(seats) ||
          Object.keys(seats).length !== 3 ||
          typeof seats.room !== 'string' || !seats.room.trim() ||
          !Number.isSafeInteger(seats.free) || !Number.isSafeInteger(seats.total) ||
          seats.free < 0 || seats.total < 1 || seats.free > seats.total) {
        throw { code: 'HTTP_ERROR', message: 'Invalid room response' };
      }
      return { status, headers: {}, body: { request, approved: true, denied: false, seats } };
    } catch (error) {
      if (!denied || error.code !== 'HTTP_ERROR') throw error;
      return { status: 403, headers: {}, body: { request, approved: false, denied: true } };
    }
  };
}
```

[빠른 시작](../../../quickstart/)에서 런타임 생성 부분을 아래 코드로 교체하세요. 예제의 `resources.json`에서 `library-api`의 `baseUrl`을 앱과 같은 출처로 설정하세요. 마운트 전에 `runtime.registry.registerResources(resources)`로 이 배열을 등록하고 `view.json`을 마운트하세요. 아래 코드는 같은 출처의 세션 쿠키를 사용합니다.

```js
import { createRuntime } from '@viewstem/core';
import { createRoomExecutor } from './room-executor.mjs';

const requestExecutor = createRoomExecutor((url, signal) => {
  if (url.origin !== location.origin || url.pathname !== '/rooms') {
    throw new Error('Unexpected room endpoint');
  }
  return fetch(url, { signal, credentials: 'same-origin', redirect: 'manual' });
});
const runtime = createRuntime({ requestExecutor });
```

열람실을 조회한 뒤 직원실을 조회하세요. 이전 좌석 수가 사라지고 거절 안내가 나타납니다. Action은 Query 전에 결과를 지우므로 서버 오류나 잘못된 응답에도 이전 승인이 남지 않습니다. 미리보기는 미등록 경로도 모의 서버에서 거절합니다. 위 브라우저 코드는 다른 경로를 전송 전에 차단합니다.

## 원격 실행기에 전달할 입력 제한하기

상품 조회에 `color`만 사용해도 HTTP 소스를 직접 연결하면 화면 제목인 `caption`까지 실행 계획에 포함됩니다. 제목을 로컬에 남기려면 `color` 포트만 선언한 중첩 Query에 조회를 맡기고 상위 Query의 변환에서 제목을 붙이세요.

| 연결 방식 | 실행 계획의 `inputs` | 최종 요청 경로 |
|---|---|---|
| 직접 연결 | `{"color":"red","caption":"Featured"}` | `/products?color=red` |
| 중첩 Query | `{"color":"red"}` | `/products?color=red` |

아래 코드를 `query-plan-inputs.mjs`로 저장하고 Node에서 실행하세요. 직접 연결과 중첩 Query 순으로 실행 계획을 JSON으로 직렬화한 뒤 로컬에서 다시 읽습니다. 각 경우의 입력, 모의 전송 URL, View의 조회 결과를 출력합니다. 외부 서버에는 전송하지 않습니다.

```js title="query-plan-inputs.mjs"
import { createRegistry, createRuntime, defineResourceSet } from '@viewstem/core';
import { createHttpExecutor } from '@viewstem/core/http';

const text = { kind: 'Value', schema: { type: 'string' }, required: true };
const products = {
  datasourceRef: 'catalog',
  request: {
    method: 'GET', path: '/products',
    params: { color: { '@path': '/ports/color' } },
  },
};
const registry = createRegistry([
  { kind: 'Datasource', id: 'catalog',
    spec: { kind: 'Http', baseUrl: 'https://api.example.test' } },
  { kind: 'Query', id: 'productsByColor', spec: {
    ports: { color: text },
    sources: { main: products },
    transform: { input: { '@path': '/sources/main' } },
  } },
]);
registry.registerResourceSet(defineResourceSet({
  id: 'preview', version: '1',
  components: [{
    contract: { kind: 'Component', id: 'Empty', spec: {} },
    connectorId: 'preview', implementation: {},
  }],
}));

const execute = createHttpExecutor({
  authorize: ({ destination }) => new URL(destination).origin === 'https://api.example.test',
  transport(url) {
    console.log(String(url));
    return Response.json(['shirt']);
  },
});
const runtime = createRuntime({
  registry,
  requestExecutor(plan, context) {
    const copy = JSON.parse(JSON.stringify(plan));
    console.log(JSON.stringify(copy.inputs));
    return execute(copy, context);
  },
});

const nested = {
  queryRef: 'productsByColor',
  inputs: { color: { '@path': '/ports/color' } },
};
for (const source of [products, nested]) {
  const query = {
    ports: { color: text, caption: text },
    sources: { products: source },
    transform: { input: {
      title: { '@path': '/ports/caption' },
      items: { '@path': '/sources/products' },
    } },
  };
  const view = await runtime.createView({
    queries: { list: { query, inputs: { color: 'red', caption: 'Featured' } } },
    render: { id: 'empty', componentRef: 'Empty' },
  });
  const report = await view.whenSettled(view.initial);
  if (report.queryErrors.length) throw report.queryErrors[0].error;
  console.log(JSON.stringify(view.getQuery('list').getSnapshot().data));
}
await runtime.dispose();
```

두 경우 모두 View의 결과는 `{"title":"Featured","items":["shirt"]}`입니다. 중첩 Query의 포트에 기본값이 적용되면 그 값도 실행기에 전달됩니다. 데이터소스 공통 설정과 Login 요청에서 읽는 포트도 중첩 Query에 준비하세요.

상위 Query에 직접 연결한 다른 HTTP 소스에는 여전히 `caption`이 전달됩니다. 서버로 중계하는 모든 소스를 확인하고 서버에서 실행 계획과 호출 권한을 검증하세요.

## 취소와 오류 처리하기

취소 가능한 작업에는 Action 핸들러의 `signal`을 전달합니다. `context.invokeAction()`은 부모의 취소·재귀 문맥을 상속하는 하위 호출을 만듭니다. 별도 `view.invokeAction({ ... })`은 해당 View가 소유하는 독립 실행입니다. 취소 뒤 State 쓰기와 Query 갱신은 거절하지만 이미 완료된 외부 효과까지 되돌리지는 않습니다.

초기 Query 실패는 `report.queryErrors`에서, Action 실패는 `invokeAction`이 반환하는 Promise의 거절에서 확인합니다. 결과 스키마가 맞지 않으면 `TYPE_MISMATCH`, 목적지 권한이 거절되면 `EXECUTION_BLOCKED`입니다.

[Registry의 코드 Action](../../registry/#code-actions), [Runtime](../../runtime/), [HTTP](../../http/)에서 세부 계약을 확인하세요.
