---
title: "HTTP 실행기"
description: "브라우저에서 HTTP 요청을 실행하거나 서버가 관리하는 Datasource의 조회 경로를 공개합니다."
sidebar:
  order: 15
---

브라우저에서 HTTP 요청을 실행하거나 서버가 관리하는 Datasource의 조회 경로를 공개합니다.

```ts
import { createHttpExecutor, createServerExecutor } from '@viewstem/core/http';
import type { HttpExecutorOptions, HttpExecutionPlan, HttpResponse, RequestExecutor } from '@viewstem/core/http';
```

| 목적 | 사용할 API |
| --- | --- |
| 브라우저에서 공개 API 직접 조회 | `createRuntime()` |
| 자동 Query를 포함한 내장 HTTP 요청마다 권한 검사 | [`createRuntime({ http: { authorize } })`](../runtime/) |
| 신뢰하는 실행 계획을 받아 상태, 헤더, 본문 반환 | [`createHttpExecutor()`](#createhttpexecutoroptions) |
| 서버가 관리하는 경로와 조회 조건만 허용하고 선별한 JSON 반환 | [`createServerExecutor()`](#createserverexecutoroptions) |

## createHttpExecutor(options?)

`(plan: HttpExecutionPlan, context?: { signal?: AbortSignal }) => Promise<HttpResponse>`를 반환합니다. Runtime의 `requestExecutor`로 주입할 수 있습니다.

| HttpExecutorOptions | 타입 / 기본값 | 동작 |
|---|---|---|
| `transport` | `typeof fetch`, 전역 `fetch` | 평가한 URL과 요청 옵션을 받습니다. |
| `requestTimeoutMs` | 양의 안전 정수, 30000 | 권한·비밀값 해석·Login·본 요청 전체에 한 제한 시간을 적용합니다. |
| `maxResponseBodyBytes` | 양의 안전 정수, 기본 제한 없음 | Login과 데이터 응답의 본문 크기를 각각 바이트 단위로 제한합니다. |
| `caller` | `unknown`, undefined | 권한과 비밀값 해석에 전달하는 신뢰할 수 있는 호스트 신원·문맥입니다. |
| `authorize` | `({ caller, destination, method }) => Awaitable<boolean>`, 없으면 공개 요청 허용 | 비밀값 사용 전과 query 파라미터 평가 뒤 목적지를 검사합니다. secret/Login 계획에는 필수입니다. |
| `allowUrlCredentials` | boolean 또는 함수, 기본 `true` | URL에서 Secret과 Login 토큰 참조를 제한합니다. |
| `resolveSecret` | `(reference, { caller, destination, signal }) => Awaitable<string>` | 이름으로 참조한 비밀값을 해석합니다. 기본은 `EXECUTION_BLOCKED`이며 신뢰하는 서버에 둡니다. |
| `clock` | `{ now(): number, set(callback, milliseconds): unknown, clear(token): void }` | 제한 시간용 시계입니다. 기본은 performance 시간과 시스템 타이머이며 Runtime의 `TimerClock`과 메서드 이름이 다릅니다. |

Login과 데이터 요청마다 `authorize`는 비밀값을 조회하기 전과 최종 URL로 전송하기 전에 같은 메서드를 받습니다. `method`는 동적 표현식까지 평가하고 검증한 대문자 문자열입니다. 호스트가 URL별로 허용할 메서드를 결정합니다. [상태 확인 예제](#예제)에서는 지정한 URL에 GET만 허용합니다.

`now()`와 타이머는 함께 전진하는 단조 시계의 밀리초 값을 기준으로 동작해야 합니다. `now()`와 `set()`에서 발생한 예외는 HTTP 오류 규칙을 적용합니다. `clear()`에서 예외가 발생해도 확정한 실행 결과를 반환합니다.

실행 문맥의 선택적 signal은 전체 작업을 취소합니다. 사용자 transport/resolver도 취소 신호를 받아 자신의 작업을 중단해야 합니다. 취소·시간 초과는 각각 `CANCELLED`, `TIMEOUT`으로 거절합니다.

### 운영 환경에서 HTTPS 강제

실행기를 만들 때 기존 HTTP 목적지 승인 함수에 HTTPS 조건을 추가하세요. 허용할 호출자, 메서드와 목적지는 계속 호스트가 결정합니다. 개발 환경에서는 기존 설정을 그대로 사용하세요.

```ts
import type { Awaitable } from '@viewstem/core';

export function httpsOnly<T extends { destination: string }>(
  authorize: (request: T) => Awaitable<boolean>
) {
  return (request: T) =>
    new URL(request.destination).protocol === 'https:' && authorize(request);
}
```

기존 목적지 승인 함수가 `authorizeRequest`라면 다음 위치에 `httpsOnly(authorizeRequest)`를 지정하세요.

- `createHttpExecutor`에서는 `authorize`에 지정합니다.
- `createRuntime`에서는 자동 Query에도 적용되도록 `http.authorize`에 지정합니다.
- `createServerExecutor`에서는 `http.authorize`에 지정하고 조회 권한을 검사하는 최상위 `authorize`는 유지합니다.

직접 실행기에서 `authorize`를 생략했다면 먼저 호스트의 승인 정책을 정하세요. 프로토콜만 검사하면 기존에 차단되던 Login이나 Secret을 포함한 실행 계획이 허용될 수 있습니다.

실행기는 Login과 데이터 요청을 각각 검사합니다. Login 주소가 HTTP이면 아무 요청도 보내지 않습니다. HTTPS로 Login에 성공한 뒤 데이터 주소가 HTTP이면 Login만 전송됩니다. 차단된 요청은 URL을 변경하지 않고 `EXECUTION_BLOCKED`로 실패합니다. 자동 Query에서는 `report.queryErrors`를 확인하세요.

콜백은 호출자, 메서드와 목적지를 받습니다. 이 세 값이 같으면 한쪽 요청에만 Secret 헤더가 있어도 두 요청을 구분할 수 없습니다. 호스트가 요청 정의를 통제하고 인증정보가 포함되지 않음을 보장할 수 있을 때만 HTTP 예외를 허용하세요. HTTPS에서도 URL 인증정보 제한은 유지하세요.

### URL 인증정보 제한

호스트에서 `allowUrlCredentials: false`를 설정하면 URL에 Secret이나 Login 토큰을 넣는 요청을 차단합니다. 예를 들어 `headers: { 'X-API-Key': { '@path': '/secrets/key' } }`는 계속 사용할 수 있습니다. 생략하거나 `true`로 두면 기존 동작을 유지합니다.

다음 예제는 인증된 호출자와 기존 호스트 정책을 받아 Runtime을 만듭니다. 날씨 조회 API에만 `weather-key`를 쿼리 파라미터로 보낼 수 있습니다. `caller`는 호스트가 인증 결과에서 설정하고, `authorize`와 `resolveSecret`은 각각 목적지와 Secret 접근 권한을 계속 검사해야 합니다.

```ts
import { createRuntime, type HttpRuntimeOptions, type Registry } from '@viewstem/core';

type ForecastHost = { registry: Registry } &
  Required<Pick<HttpRuntimeOptions['http'], 'caller' | 'authorize' | 'resolveSecret'>>;

export function createForecastRuntime({ registry, caller, authorize, resolveSecret }: ForecastHost) {
  return createRuntime({
    registry,
    http: {
      caller,
      authorize,
      resolveSecret,
      allowUrlCredentials({ caller, destination, method, source, reference }) {
        const url = new URL(destination);
        return caller === 'forecast-service' &&
          url.origin === 'https://weather.example.com' &&
          url.pathname === '/v1/forecast' && method === 'GET' &&
          source === 'secret' && reference === 'weather-key';
      }
    }
  });
}
```

기존 View의 컴포넌트가 등록된 Registry(예: `existingRuntime.registry`)를 `registry`로 전달하세요. `createForecastRuntime`이 반환한 Runtime을 그대로 사용하세요. 아래 Query를 기존 View의 `queries: { forecast: { query: forecastQuery } }`로 등록하면 View를 만들 때 자동으로 실행됩니다.

```ts
import type { QuerySpec } from '@viewstem/core';

const forecastQuery = {
  sources: {
    weather: {
      datasource: {
        kind: 'Http',
        baseUrl: 'https://weather.example.com',
        secrets: { key: 'weather-key' }
      },
      request: {
        method: 'GET',
        path: '/v1/forecast',
        params: { apiKey: { '@path': '/secrets/key' } }
      }
    }
  },
  transform: { input: { '@path': '/sources/weather' } }
} satisfies QuerySpec;
```

호출자가 `forecast-service`이고 호스트가 두 경로를 모두 승인하며 키 조회와 API 응답이 성공한다고 가정합니다. `path`만 바꿔 비교하세요. `const report = await view.whenSettled(view.initial)`로 결과를 확인할 수 있습니다.

| 경로 | Secret 조회 | HTTP 전송 | `report.queryErrors` |
| --- | --- | --- | --- |
| `/v1/forecast` | 1회 | 1회 | 빈 배열 |
| `/v1/history` | 0회 | 0회 | 첫 항목의 `error.code`가 `EXECUTION_BLOCKED` |

`secrets: { key: 'weather-key' }`에서 `reference`는 실제 값을 조회할 때 쓰는 `weather-key`입니다. Login 토큰은 `source: 'login'`이며 참조 식별자가 없습니다. 정책은 쿼리 파라미터를 붙이기 전의 주소를 받습니다. Login과 데이터 요청마다 참조별로 한 번씩, Login 토큰은 한 번까지 검사합니다. 비동기 함수도 사용할 수 있습니다. 명시적인 `true` 이외의 결과와 예외는 `EXECUTION_BLOCKED`로 처리합니다.

예외는 쿼리 파라미터에만 적용되며 이름과 관계없이 해당 인증정보를 허용합니다. 공통 값이 나중에 덮어써져도 검사합니다. 제한 모드에서는 경로와 기본 주소에 토큰을 쓸 수 없습니다. 일반 입력 속 비밀값은 탐지하지 않습니다. 클라이언트가 보낸 이름만 신뢰하지 말고 Login 발급처도 확인하세요. 기존 `authorize`는 허용된 값이 포함된 최종 URL을 받으므로 기록에 주의하세요.

### 응답 크기 제한

아래 예시는 응답 하나당 최대 5 MiB를 허용합니다. Login을 사용한다면 기존 `authorize` 정책도 실행기에 전달하세요.

```js
import { createRuntime } from '@viewstem/core';
import { createHttpExecutor } from '@viewstem/core/http';

const runtime = createRuntime({
  requestExecutor: createHttpExecutor({ maxResponseBodyBytes: 5 * 1024 * 1024 }),
});
```

실행기는 `Content-Length`와 무관하게 Fetch가 압축을 푼 뒤 제공하는 바이트를 셉니다. 상한을 초과하면 읽기를 중단하고 취소를 요청하며 `LIMIT_EXCEEDED`로 실패합니다. 부분 결과를 반환하지 않으며 Login 실패 시 데이터 요청을 보내지 않습니다. 이미 수신한 청크와 파싱에 쓰는 메모리는 상한을 초과할 수 있습니다.

상한이 있으면 사용자 정의 `transport`는 읽지 않은 Fetch 응답을 반환해야 합니다. 이미 소비했거나 잠긴 본문은 `HTTP_ERROR`로 거부합니다. 잘못된 상한은 실행기 생성 시 `INVALID_DEFINITION`으로 거부합니다.

## HttpExecutionPlan

| 필드 | 필수 값 |
|---|---|
| `version` | 리터럴 `1` |
| `requestId` | 요청 식별 문자열 |
| `datasource` | `kind: 'Http'`인 `DatasourceSpec` |
| `request` | method/path와 선택적 덮어쓰기 값을 가진 `HttpRequest` |
| `inputs` | 현재 Query에서 준비된 Value 입력 전체를 JSON 전송 형식으로 변환한 읽기 전용 레코드입니다. 적용된 기본값과 요청에서 읽지 않는 입력도 포함합니다. |

[실행 계획 입력 제한 예제](../guides/http-and-actions/#원격-실행기에-전달할-입력-제한하기)

`RequestExecutor`는 `(plan, { signal: AbortSignal })`을 받아 `HttpResponse`를 동기 또는 비동기로 반환합니다. 원격 실행을 연결하는 호스트 경계이며 클라이언트가 보낸 계획을 임의 목적지에 접근할 권한으로 취급하면 안 됩니다. Runtime은 지원하는 네이티브 컬렉션을 이 경계 전에 전송 표현으로 변환합니다.

## 응답과 요청 동작

`HttpResponse`는 `status: number`, `headers: Readonly<Record<string, string>>`, `body: JsonValue`입니다. Query의 소스 표현식은 응답 본문을 읽습니다. Login 토큰을 추출하는 표현식은 본문을 포함한 응답 객체 전체를 읽을 수 있습니다.

기본 실행기는 GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS를 받습니다. `credentials: 'omit'`, `redirect: 'manual'`로 요청합니다. 2xx 외 응답·잘못된 JSON·지원하지 않는 응답 content-type·잘못된 Login 토큰은 `HTTP_ERROR`입니다. JSON 미디어 타입은 JSON으로, `text/*`는 문자열로 파싱하고 HEAD/204/205의 본문은 `null`입니다. 헤더·파라미터 병합, 본문 표현식, Login 필드는 [DSL Datasource](../../dsl/datasources/)에서 설명합니다.

## 예제

```js title="http-executor.mjs"
import { createHttpExecutor } from '@viewstem/core/http';
const execute = createHttpExecutor({
  authorize: ({ destination, method }) =>
    destination === 'https://example.test/health' && method === 'GET',
  transport: async () => new Response('{"ok":true}', {
    headers: { 'content-type': 'application/json' },
  }),
});
const response = await execute({
  version: 1, requestId: 'example', inputs: {},
  datasource: { kind: 'Http', baseUrl: 'https://example.test' },
  request: { method: 'GET', path: '/health' },
});
console.log(response.body); // { ok: true }
```

전송을 mock으로 대체하므로 실제 네트워크 요청은 보내지 않습니다. Query에 연결하는 전체 흐름은 [HTTP와 코드 Action 연결하기](../guides/http-and-actions/)에 있습니다.

## createServerExecutor(options)

서버 전용 실행기는 등록할 때 URL 파라미터를 제한합니다. `createServerExecutor`는 `http.allowUrlCredentials`를 지원하지 않습니다. 값이 `false`여도 공유 설정에서 이 옵션을 제외하세요. 생성 시 오류가 발생하는지만으로 옵션의 포함 여부를 판단할 수 없습니다.

서버에서 공개할 GET 경로를 비공개 Registry의 Datasource ID별로 등록합니다. 반환된 함수는 요청과 인증된 호출 문맥을 별도로 받아 공개할 JSON을 반환합니다. 브라우저의 Runtime에는 호스트의 공개 주소를 가리키는 별도 Datasource를 등록하세요. 이 함수는 Runtime의 `requestExecutor`로 사용할 수 없습니다.

실행기를 생성할 때 Login과 데이터 요청에 직접 지정한 헤더 이름과 값을 검사합니다. 잘못된 선언은 비밀값 조회나 네트워크 요청 전에 `INVALID_DEFINITION`으로 거절합니다. 표현식으로 지정한 헤더는 실행 중 평가 결과를 검사합니다.

[상품 조회 예제](../guides/http-and-actions/#서버에서-상품-조회-허용하기)에서 브라우저 Query와 서버를 연결하는 방법을 확인하세요.

`execute({ datasourceRef, path, params? }, { caller, signal? })`는 선별한 JSON으로 이행하는 Promise를 반환합니다. `ports`를 생략한 경로에는 조회 조건을 보낼 수 없습니다. 연결이나 정책을 변경하면 실행기를 다시 생성하세요. 진행 중인 요청까지 중단하려면 기존 요청의 신호도 취소하세요.

| 상황 | 오류 코드 |
| --- | --- |
| 실행기 생성 시 필수 정책이 없거나 연결 설정이 잘못됨 | `INVALID_DEFINITION` |
| 미등록 ID·경로, 선언하지 않은 입력, 필수 값 누락 또는 승인 거부 | `EXECUTION_BLOCKED` |
| 실행 자리와 대기열 모두 포화 | `QUEUE_FULL` |
| 데이터 응답이 JSON이 아니거나 204·205인 경우, Login 토큰 추출 또는 결과 선별 실패 | `HTTP_ERROR` |
| Login 응답, 데이터 응답 또는 선별 결과가 각각의 크기 제한을 초과함 | `LIMIT_EXCEEDED` |
| 호출 취소 또는 제한 시간 초과 | `CANCELLED` 또는 `TIMEOUT` |

Core는 `select`가 JSON을 동기 반환하면 다른 작업에 실행을 넘기기 전에 결과를 복사합니다. 비동기 결과는 Core가 값을 전달받은 시점에 복사합니다. 호출마다 새 결과를 반환하세요. 중첩 객체와 배열까지 포함해 값이 바뀌지 않는 데이터만 요청 간에 공유하세요.

`select`에서 배열을 반환할 때는 빈 칸 없이 원소를 채우세요. 합계 등은 배열에 속성으로 붙이지 말고 `{ items, total }`처럼 객체에 담으세요. Core는 공백 없는 JSON의 UTF-8 바이트를 계산하며 같은 값이 여러 번 나타나면 매번 계산합니다. 크기 초과가 먼저 확인되면 나머지 값을 검사하지 않고 `LIMIT_EXCEEDED`로 종료합니다. 배열의 추가 속성 등 잘못된 JSON을 먼저 발견하면 `HTTP_ERROR`로 종료합니다.

### 조회 중 호출자 정보 유지

Core는 대기열에서 기다리는 동안에도 전달받은 `caller`를 참조합니다. 공유 실행기는 서버 모듈 내부에 두고, 모든 조회가 하나의 함수를 거치도록 하세요. 이 함수에서 실행기를 호출하기 전에 인증된 세션에서 필요한 필드만 복사합니다. 조회 중에는 각 콜백이 전달받은 `caller`에서 신원과 권한을 확인하세요.

아래 예제에서는 전송과 세션을 모의로 구성합니다. 바깥 객체만 동결하면 역할 목록은 세션과 공유될 수 있습니다. 역할 이름이 담긴 문자열 배열도 복사한 뒤 동결하세요. 중첩 객체가 있다면 각 객체도 따로 복사해 동결하세요. 권한 하나만 필요하다면 대신 `canReadCatalog: session.roles.includes('catalog:read')`처럼 불리언 값을 저장하고 `authorize`에서 `caller.canReadCatalog`를 검사해도 됩니다.

`lookupProducts`를 호출하기 전에 인증된 세션의 조직 ID가 유효하고 역할 목록이 문자열 배열인지 확인하세요. 검증이나 복사에 실패하면 호스트에서 조회를 거절하세요. 원본 세션을 대신 실행기에 전달하지 마세요.

```js title="server-executor.mjs"
import { createRegistry } from '@viewstem/core';
import { createServerExecutor } from '@viewstem/core/http';

const registry = createRegistry([{
  kind: 'Datasource', id: 'catalog',
  spec: { kind: 'Http', baseUrl: 'https://catalog.example.test' },
}]);

const execute = createServerExecutor({
  registry,
  datasources: {
    catalog: {
      '/products': {
        ports: {
          color: { kind: 'Value', required: true, schema: { type: 'string', enum: ['red', 'blue'] } },
        },
        select: (items, { caller }) => items
          .filter(item => item.tenant === caller.tenant)
          .map(({ name }) => ({ name })),
      },
    },
  },
  authorize: ({ caller }) => caller.roles.includes('catalog:read'),
  http: {
    authorize: ({ method, destination }) => method === 'GET'
      && new URL(destination).origin === 'https://catalog.example.test',
    maxResponseBodyBytes: 1048576,
    transport: async () => Response.json([
      { tenant: 'A', name: 'Keyboard', cost: 40 },
      { tenant: 'B', name: 'Monitor', cost: 90 },
    ]),
  },
  requestTimeoutMs: 5000,
});

function lookupProducts(session, color, signal) {
  const caller = Object.freeze({
    tenant: session.tenant,
    roles: Object.freeze([...session.roles]),
  });
  return execute(
    { datasourceRef: 'catalog', path: '/products', params: { color } },
    { caller, signal },
  );
}

const session = { tenant: 'A', roles: ['catalog:read'] };
const pending = lookupProducts(session, 'red');
session.tenant = 'B';
session.roles.length = 0;
console.log(JSON.stringify(await pending)); // [{"name":"Keyboard"}]
```

첫 조회는 A 조직의 Keyboard를 반환합니다. 변경된 세션으로 다시 조회하면 B 조직에서 읽기 권한이 없어 `EXECUTION_BLOCKED`로 실패합니다. 호출 시점에 복사한 값에는 이후의 권한 철회가 반영되지 않습니다. 권한 철회를 즉시 적용하려면 호스트에서 해당 권한으로 대기 중이거나 실행 중인 조회를 각 호출의 `AbortSignal`을 통해 취소하세요. 이미 외부 API로 보낸 요청은 취소해도 되돌릴 수 없습니다. 결과를 전달하기 직전에 권한을 다시 확인하면 정보 노출을 추가로 방지할 수 있습니다.

Login 응답에서 토큰을 추출할 수 없으면 `HTTP_ERROR`로 종료하고 데이터 요청을 보내지 않습니다.

실행기 생성 시 등록된 연결과 정책을 고정합니다. 경로의 각 구간에는 ASCII 영문, 숫자, 하이픈과 밑줄만 사용하세요. `params`에는 선언된 문자열만 허용합니다. 포트는 문자열 스키마, 선택적 문자열 enum과 `required`를 지원합니다. 기본값과 `typeRef`는 지원하지 않습니다. 고정 파라미터와 이름이 겹치면 등록이 거부됩니다. 대상 API가 대소문자나 별칭을 같은 키로 해석하는지도 호스트에서 확인하세요. 포트의 enum 항목이나 Login과 데이터 요청의 고정 파라미터 이름과 문자열 값(배열 원소 포함)에 짝이 없는 UTF-16 서로게이트가 있으면 등록이 거부됩니다.

작업 `authorize`와 목적지 `http.authorize`는 모두 명시적으로 true를 반환해야 합니다. Secret을 등록했다면 `http.resolveSecret`을 제공하세요. `select`는 호출자가 볼 수 있는 행과 필드만 반환해야 합니다. `requestTimeoutMs`는 입력 준비부터 대기, 승인, 결과 검증까지 적용되며 `http.maxResponseBodyBytes`는 Login 응답, 데이터 응답, 선택한 JSON 각각에 적용됩니다. 두 값은 양의 안전 정수입니다.

호스트에서 중복 키, 모호한 경로, GET 이외 메서드와 본문을 거부하세요. 브라우저 메뉴를 제한하는 것만으로는 같은 HTTP 요청을 구분할 수 없습니다. 비공개 연결이나 실행 계획을 입력으로 받지 말고 기존 중계 경로도 격리하세요. 성공과 오류 모두 `Cache-Control: private, no-store`를 설정하고 내부 오류를 노출하지 마세요.

### 동시 조회 제한

한 실행기를 여러 호출자가 공유하고 생성 옵션에 `concurrency: { maxActive: 2, maxQueued: 2 }`를 추가하면 두 건은 실행하고 두 건은 기다립니다. 모두 찬 상태에서 유효한 요청이 더 들어오면 작업 승인, 비밀 조회, 전송 전에 `QUEUE_FULL`로 거절합니다. [서버 예제](../guides/http-and-actions/#동시-조회-제한하기)에서 외부 응답 처리 방법을 확인하세요.

생략하면 기존 병렬 실행을 유지합니다. 설정할 때는 두 값을 함께 지정하세요. `maxActive`는 양의 안전 정수, `maxQueued`는 0 이상의 안전 정수입니다. 0이면 기다리지 않습니다. 잘못된 설정은 생성 시 `INVALID_DEFINITION`으로 거절합니다.

입력 검증 후 대기열에 도착한 순서로 자리를 배정합니다. 호출 시점부터 종료까지 중첩된 권한 정보를 포함한 `caller`를 변경하지 마세요. 대기 중 취소나 만료를 감지하면 즉시 대기 자리를 비웁니다. 타이머가 늦어지면 감지 전까지 자리를 차지할 수 있습니다. 5초 중 2초를 기다리면 실행에는 최대 3초가 남습니다.

작업 승인부터 Login, 데이터 조회, 결과 선별까지 한 자리를 사용합니다. 같은 실행기의 콜백에서 다시 그 실행기의 완료를 기다리면 시간 초과까지 막힐 수 있습니다. 호출이 종료되면 자리를 반환하지만 취소 신호를 무시한 전송은 계속될 수 있습니다. 교체 전후 실행기에는 각자 상한이 적용됩니다. 실제 연결 수, 사용자별 속도와 서버 전체 제한은 호스트에서 관리하세요.
