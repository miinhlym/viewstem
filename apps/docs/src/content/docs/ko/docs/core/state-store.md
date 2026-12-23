---
title: "StateStore"
description: "View 밖에서 타입이 있는 State를 소유하고 변경을 원자적으로 조정합니다."
sidebar:
  order: 13
---

View 밖에서 타입이 있는 State를 소유하고 변경을 원자적으로 조정합니다.

```ts
import { createStateStore } from '@viewstem/core';
import type { StateStore, StateScope, StateHandle, ValueSnapshot, StoreObservation, Clock } from '@viewstem/core';
```

## createStateStore()

scope가 없는 `StateStore`를 반환합니다. 호스트가 만든 Store는 `createRuntime({ registry, stateStore })`에 주입할 수 있으며 폐기도 호스트가 맡습니다.

## Store 메서드

| 메서드 | 인자 / 반환값 | 계약 |
|---|---|---|
| `createScope()` | `StateScope` 반환 | 독립된 이름 공간과 수명을 만듭니다. |
| `transaction(run)` | 동기 콜백; 해당 결과 반환 | 값·구조·scope 수명을 원자적으로 변경합니다. 예외가 나면 롤백합니다. Promise/thenable 반환은 금지합니다. |
| `writeBatch(changes)` | 읽기 전용 `[StateHandle, unknown][]`; void | 모든 대상과 값을 검증한 뒤 반영합니다. 같은 대상이 중복되면 배치를 거절합니다. |
| `subscribe(selector, listener)` | `null`, `StateAddress` 하나 또는 주소 배열; 구독 해제 함수 | 트랜잭션 밖에서는 즉시, 안에서는 커밋 시 최초 관찰값을 전달합니다. `null`은 전체 State입니다. |
| `registerReaction(owner, reaction)` | 발급된 `StateScope`; `{ watch: StateHandle[], target: StateHandle, value: unknown }`; 해제 함수 | 감시 값이 바뀌면 고정값을 설정합니다. watch는 비어 있으면 안 되며 중복 target reaction과 순환을 거절합니다. |
| `connectUrl(options)` | `UrlConnection` 반환 | Store당 활성 연결 하나입니다. [URL](../url/)에서 설명합니다. |
| `getDiagnostics()` | `readonly PublicError[]` | Store 관찰자와 정리 오류를 모읍니다. URL 연결 오류는 `connection.getDiagnostics()`에서 읽습니다. |
| `dispose()` | void | URL, 모든 scope, 시계 구독, 관찰자를 정리합니다. |

reaction은 같은 변경 확정 과정에 포함됩니다. 호출자가 같은 배치에서 reaction의 target을 명시적으로 썼다면 해당 확정 과정에서는 명시적 쓰기가 우선합니다. listener에서 발생한 쓰기는 현재 전달 중인 관찰값을 바꾸지 않고 큐에 들어갑니다. listener 예외는 진단으로 기록합니다.

## 트랜잭션 안에서 구독하기

`store.transaction()` 안에서 등록한 구독은 가장 바깥쪽 트랜잭션이 성공해야 시작합니다. 예를 들어 0을 1로 바꾸고 구독한 뒤 다시 0으로 되돌리면 새 구독자는 0을 한 번 받습니다. 기존 구독자는 최종 값이 같아 통지를 받지 않습니다. 변경이 있으면 기존 구독자에게 먼저 알리고, 새 구독자에게는 등록 순서대로 확정값과 `changes: []`를 전달합니다.

구독 콜백에서 시작한 트랜잭션은 반환 후 대기열에서 차례가 왔을 때 확정됩니다. 구독만 등록해도 앞선 쓰기를 기다립니다. 롤백하거나 첫 통지 전에 구독을 해제하거나 Store를 폐기하면 해당 구독은 시작하지 않습니다.

이전에 최초 콜백으로 작업 중인 값을 확인했다면 본문에서 State 핸들의 `read()`를 호출하세요. 함께 롤백해야 하는 쓰기도 본문에서 실행하세요. 최초 콜백의 쓰기는 커밋 후 별도로 처리합니다.

## 동기 구독자 피드백

구독을 연결할 때 State마다 쓰기 주체를 하나로 정하고 쓰기를 단방향으로 유지하세요. 예를 들어 호스트는 `source`를 쓰고 이 구독자만 `doubled`를 씁니다.

```js
import { createStateStore } from '@viewstem/core';

const store = createStateStore();
const scope = store.createScope();
const source = scope.registerState('source', { schema: { type: 'number' }, initial: 0 });
const doubled = scope.registerState('doubled', { schema: { type: 'number' }, initial: 0 });
const key = JSON.stringify([source.address.scopeId, source.address.name]);
const stop = store.subscribe(source.address, observation => {
  if (!observation.changes.length) return;
  const snapshot = observation.states[key];
  if (snapshot?.status === 'ready') doubled.write(snapshot.value * 2);
});
source.write(3);
console.log(doubled.read()); // 6
stop();
store.dispose();
```

Store는 최초 호출이 반환되기 전에 구독자가 예약한 쓰기를 처리합니다. 구독자들이 서로의 입력을 계속 바꾸면 호출이 끝나지 않을 수 있어 두 가지 고정 한도를 적용합니다.

- **최대 512회차**까지 처리합니다. 최초 변경은 0회차입니다. 그때 구독자들이 예약한 쓰기 전체가 1회차이고, 1회차를 처리하면서 예약한 쓰기는 2회차입니다.
- **후속 작업은 최대 10,000회**까지 시작할 수 있습니다. 2회차를 위한 작업부터 셉니다. 배치나 최상위 트랜잭션은 나중에 변경을 반영하는 과정까지 합쳐 한 번으로 셉니다. Scope와 Reaction 생성, Clock 연결, URL 작업 등 독립적인 호출은 각각 셉니다. 실패한 시도, 같은 값을 쓰는 작업, 읽기만 하는 트랜잭션도 포함합니다. 구독자 수와 값의 개수는 세지 않습니다.

여러 State 포트를 거치는 `write()`와 `reset()`은 포트 검증에 실패해도 한 번만 셉니다. 이미 취소된 Action 핸들이 첫 포트에 도달하기 전에 호출을 거절하면 `CANCELLED` 오류가 발생하고 횟수를 소비하지 않습니다.

대기열을 처리하는 동안 URL 어댑터의 읽기 함수나 오류 처리기가 독립적으로 시작한 쓰기는 즉시 실행되더라도 계산합니다. 재생 중인 작업의 콜백이 새 트랜잭션을 시작하면 내부 쓰기까지 합쳐 한 번으로 셉니다. 확정된 변경을 화면에 반영하는 View 갱신은 추가로 세지 않습니다. View 구독자의 새 쓰기는 따로 셉니다.

한도를 넘으면 같은 연쇄의 새 변경을 거절합니다. 구독자 안에서 직접 호출한 Store 작업은 `LIMIT_EXCEEDED` 오류를 던집니다. 다른 구독자에게도 변경을 알리고, 이미 승인한 작업은 예약 순서대로 마칩니다. 읽기와 구독, 구독 해제와 자원 정리는 가능합니다. 정리 중 새로 시작하는 변경에는 같은 한도를 적용합니다. 트랜잭션을 되돌리는 동안 Clock 중지 콜백에서 같은 Store에 새 변경을 요청하면 이미 발생한 한도 오류가 있을 때는 그 오류를, 그 외에는 `CANCELLED`를 던집니다. [URL 작업별 실패 처리](../url/#구독자-피드백과-url-실패)도 확인하세요.

구독자가 오류를 잡아도 `store.getDiagnostics()`에 연쇄당 한 번 기록됩니다. 오류의 `location` 문자열을 JSON으로 읽으면 원인인 `reason`과 시도한 회차인 `round`가 있습니다. `reason`은 `rounds` 또는 `work`이며 두 한도를 동시에 넘으면 `rounds`입니다. 관찰한 첫 주소가 있거나 작업 시작 전에 대상을 하나로 특정할 수 있으면 `state`에 `{ scopeId, name }`도 담습니다. State 값은 기록하지 않습니다.

대기열을 비우면 횟수는 초기화되고 구독과 진단은 유지됩니다. 반복 원인을 제거한 뒤 다시 쓰세요. 정상적으로 끝날 긴 연쇄도 한도를 넘을 수 있습니다. 이 보호는 같은 Store의 동기 쓰기에 적용됩니다. 첫 회차의 크기, 실행 시간, 비동기 반복, Store 간 반복, 호스트 코드 내부의 재귀는 제한하지 않습니다. 등록한 순수 함수는 런타임이 반환값을 읽을 때도 부수 효과를 일으키지 않아야 합니다. [State 공유와 URL 동기화](../guides/state-and-url/)도 참고하세요.

## StateScope

`scopeId`는 이름 공간을 식별합니다. 아래 이름은 모두 해당 scope 안의 이름입니다.

| 메서드 | 계약 |
|---|---|
| `registerState<T>(name, { schema, initial? })` | `StateHandle<T>`를 만듭니다. 이름 중복은 거절합니다. 호스트 선언은 인라인 `schema`와 선택적 네이티브 `initial`만 받으며 `typeRef`, Derived, 표현식 평가는 지원하지 않습니다. |
| `replaceState<T>(name, declaration)` | 존재하는 셀을 교체합니다. 새 generation을 발급하고 이전 핸들을 무효화합니다. |
| `getState(name)` | 기존 `StateHandle<unknown>`을 반환하고 없으면 `REFERENCE_NOT_FOUND`입니다. |
| `removeState(name)` | 셀과 영향을 받는 reaction을 제거합니다. |
| `connectClock(target, clock)` | `clock.now()`를 즉시 쓰고 이후 epoch 밀리초 값을 구독합니다. 해제 함수를 반환하며 값은 대상 스키마가 허용하는 안전 정수여야 합니다. |
| `dispose()` | 이 scope의 셀·소유 reaction·시계 구독을 끝냅니다. 반복 호출할 수 있습니다. |

`Clock`은 `now(): number`와 `subscribe(listener: (epochMilliseconds: number) => void): () => void`를 제공합니다. 앱에 주입하는 명시적인 시간 값입니다. Query 타이머는 별도 [TimerClock](../runtime/)을 사용합니다.

## StateHandle

| 멤버 | 계약 |
|---|---|
| `address` | 읽기 전용 `{ scopeId: string, name: string }`인 `StateAddress`입니다. |
| `generation` | 현재 셀 세대를 식별하는 번호입니다. |
| `read()` | 읽기 전용 현재 값입니다. missing이면 `undefined`, pending/error이면 오류를 던집니다. |
| `getSnapshot()` | 판별 가능한 `ValueSnapshot<T>`입니다. 준비되지 않은 값을 다룰 때 사용합니다. |
| `write(value)` | 스키마로 검증하는 네이티브 값입니다. `undefined`와 Derived에 대한 쓰기는 금지합니다. |
| `reset()` | 초기 기준값으로 복원합니다. 초기값이 없었다면 missing으로 돌아가며 `undefined`를 쓰는 동작이 아닙니다. |

`ValueSnapshot<T>`는 `{ status: 'missing' }`, `{ status: 'pending' }`, `{ status: 'ready', value: DeepReadonly<T> }`, `{ status: 'error', error: PublicError }` 중 하나입니다. 네이티브 값은 격리하고 Set/Map 내부까지 스냅샷을 읽기 전용으로 제공합니다. 제거·교체·폐기된 핸들은 재사용할 수 없으므로 구조 교체 후 현재 핸들을 얻으세요.

## StoreObservation

`states`는 직렬화한 주소 키별 값 스냅샷이며 `values`는 같은 키의 준비된 값만 포함합니다. 키는 단순 State 이름이 아니라 `JSON.stringify([scopeId, name])`입니다. `changes`는 `{ kind: 'added' | 'updated' | 'removed' | 'replaced', target: StateAddress, generation: number }` 항목을 가집니다. 최초 통지에서는 `changes`가 비어 있습니다. 삭제된 값은 없어도 삭제 기록은 changes에 남습니다.

실행 예제는 [State 공유와 URL 동기화](../guides/state-and-url/)에 있습니다. 리소스의 State·Derived 선언은 [DSL State와 포트](../../dsl/state-and-ports/)에서 설명합니다.
