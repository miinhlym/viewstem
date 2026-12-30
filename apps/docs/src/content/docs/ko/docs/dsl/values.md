---
title: 값 표현식
description: 리터럴과 @path, @call 문법 및 위치별 참조 범위를 설명합니다.
sidebar:
  order: 2
---

## 구성별 실행 예제

각 링크에서 실제 JSON, 필요한 리소스와 입력, 예상 결과를 함께 확인하고 실행할 수 있습니다. 아래 표는 선택지 탐색용이며 필드의 필수 여부와 제약은 이어지는 레퍼런스를 따릅니다.

| 구성 | 주요 필드 | 실행 예제 |
| --- | --- | --- |
| Literal / path / call | `@path`, `@call`, `args` | <a class="doc-example-action" href="/ko/examples/value-call/">예제 열기</a> |
| 입력 객체 전체 | `inputs: {"@path": "/ports/notice"}` | <a class="doc-example-action" href="/ko/examples/input-object/">예제 열기</a> |
| 함수가 반환한 입력 객체 전체 | `inputs: {"@call": "makeNotice", "args": [...]}` | <a class="doc-example-action" href="/ko/examples/input-object-call/">함수 예제 실행</a> |
| Event payload | `/event` | <a class="doc-example-action" href="/ko/examples/event-payload/">예제 열기</a> |

## ValueExpression과 PathExpression

`ValueExpression`은 평가를 지원하는 필드에 놓인 JSON 값입니다. 평가기는 배열과 일반 객체를 재귀적으로 방문합니다. 문자열, 숫자, 불리언, null은 리터럴입니다. 경로와 함수 호출은 아래 객체 형식을 따릅니다.

| 형식 | 결과 |
| --- | --- |
| `{"@path":"/ports/title"}` | 원래 타입을 유지한 참조 값. 객체에는 `@path` 키 하나만 둡니다. |
| `{"@call":"concat","args":["A","B"]}` | 사용 가능한 함수의 결과. 객체에는 `@call`과 `args`만 둡니다. |
| `{"@@path":"/ports/title"}` | 실제 키가 `@path`이고 값은 문자열인 데이터 객체. |
| `{"path":"/ports/title"}` | 일반 데이터 객체. `path` 키에는 표현식 의미가 없습니다. |

동적 필드에서 실제 데이터 키가 `@`로 시작하면 앞에 `@`를 한 번 더 붙입니다. 평가기는 맨 앞의 `@` 하나를 제거하고, 반환된 데이터를 다시 평가하지 않습니다. `@literal`처럼 인식하지 못하는 단일 `@` 키나 다른 키를 섞은 표현식은 `INVALID_EXPRESSION` 오류를 냅니다. 스키마 객체, 포트 기본값, reaction의 값, 참조 ID, CEL 소스 문자열은 작성한 그대로 사용합니다.

<a id="inputexpressions"></a>

`InputExpressions`에는 이름별 표현식 맵 또는 입력 객체 전체를 반환하는 `@path`나 `@call` 하나를 넣을 수 있습니다. 예를 들어 `"inputs": {"@path": "/ports/notice"}`는 Value 포트가 담고 있는 객체의 `text`와 `variant`를 함께 전달합니다. Core는 표현식을 평가한 뒤 결과의 키와 값을 받는 포트에 맞춰 검사합니다. [State나 Query 포트](/ko/docs/dsl/state-and-ports/#포트)는 이름별로 대상을 직접 가리키는 경로를 연결하세요. 호스트 JS에서 받는 입력은 이미 평가된 값 또는 핸들입니다.

이 View는 호스트에서 알림 객체를 받습니다. 예를 들어 `{"notice":{"text":"Trail open","variant":"default"}}`를 입력으로 넘겨 마운트하세요. 실행 예제에서 두 키를 함께 바꿀 수 있습니다.

```json title="whole-inputs.json"
{
  "ports": {
    "notice": {
      "kind": "Value",
      "required": true,
      "schema": {
        "type": "object",
        "properties": { "text": { "type": "string" }, "variant": { "enum": ["default", "destructive"] } },
        "required": ["text", "variant"],
        "additionalProperties": false
      }
    }
  },
  "render": {
    "id": "notice",
    "componentRef": "shadcn.Alert.Root",
    "inputs": { "@path": "/ports/notice" }
  }
}
```

<a id="whole-inputs-call"></a>

### `@call`로 입력 객체 전체 반환하기

알림은 `makeNotice`가 반환하는 객체를 입력으로 받습니다. 실행 예제에는 함수가 등록되어 있습니다. 첫 번째 인자를 `true`로 바꾸면 통제 안내 문구와 `destructive` 스타일이 함께 표시됩니다. [함수 예제 실행](/ko/examples/input-object-call/)

```json title="whole-inputs-call.json"
{
  "render": {
    "id": "trail-notice",
    "componentRef": "shadcn.Alert.Root",
    "inputs": {
      "@call": "makeNotice",
      "args": [false, "산책로를 이용할 수 있습니다.", "산책로가 통제되었습니다."]
    }
  }
}
```

앱에서도 같은 함수를 등록하세요. `createRenderer({ runtime })`에 아래 `runtime`을 넘기고 위 View JSON을 마운트합니다.

```js title="makeNotice 등록"
import { createRuntime } from '@viewstem/core';
import { ui } from '@viewstem/ui';

const runtime = createRuntime({
  functions: [{
    name: 'makeNotice',
    inputs: [{ type: 'boolean' }, { type: 'string' }, { type: 'string' }],
    output: {
      type: 'object',
      properties: { text: { type: 'string' }, variant: { enum: ['default', 'destructive'] } },
      required: ['text', 'variant'],
      additionalProperties: false,
    },
    run: (closed, openText, closedText) => closed
      ? { text: closedText, variant: 'destructive' }
      : { text: openText, variant: 'default' },
  }],
});
runtime.registry.registerResourceSet(ui);
```

## 경로로 읽기

경로는 `/`로 시작합니다. JSON Pointer 규칙에 따라 `~`에는 `~0`을, `/`에는 `~1`을 씁니다. 객체 자체의 데이터 속성과 실제 존재하는 배열 원소만 읽습니다. 배열 인덱스는 10진수이며 `0` 외에는 앞에 0을 붙일 수 없습니다. 배열 길이, 상속 속성, 네이티브 Set과 Map의 원소는 이 경로 문법으로 읽을 수 없습니다.

| 평가 위치 | 루트 |
| --- | --- |
| 노드 inputs, `when`, `repeat.items`, `repeat.key` | `/ports`, `/states`, `/queries`, `/actions`, 현재 범위의 `/repeat` 별칭 |
| 노드 `on`의 `inputs`와 `emit.payload` | 위의 노드 입력에서 읽을 수 있는 경로와 이벤트 payload를 제공하는 `/event` |
| State `initial`과 Derived `inputs` | `/ports`, `/states` |
| `QueryUse`의 입력과 실행 조건 | `/ports`, `/states`, `/queries` |
| 중첩 Query 소스 입력 | 상위 Query의 `/ports` |
| Query 변환 | `/ports`, `/sources` |
| Action 단계의 입력, 조건, 값, 메시지와 Action 출력 | `/ports`, 현재 범위에서 완료된 결과의 `/steps` |
| HTTP 템플릿 | 위치별 `/ports`, `/secrets`, `/auth/token` 또는 `/response`. [HTTP 표현식 문맥](/ko/docs/dsl/datasources/#표현식-문맥) 참고. |

슬롯 전달에는 `{"@path":"/slots/content"}` 같은 구조 전용 경로를 사용합니다. Variable의 CEL 식은 포트에 선언한 이름을 직접 사용합니다. [VariableSpec](/ko/docs/dsl/state-and-ports/#variablespec)을 참고하세요.

## 값 함수 호출

| 함수 | 인수와 결과 |
| --- | --- |
| `concat` | 문자열 표현식 배열. 순서대로 이어 붙이며 빈 배열은 빈 문자열을 반환합니다. |
| `formatString` | 문자열로 평가되는 `value` 필드 하나를 가진 객체. `${/absolute/path}`의 절대 경로에서 문자열, 유한 숫자, 불리언, `null`을 읽어 삽입합니다. `$$`는 달러 기호 하나를 만듭니다. |
| 등록한 순수 함수 | 함수의 입력 스키마로 검증하는 인수 배열. 동기 반환값은 출력 스키마로 검증합니다. [CEL 함수](/ko/docs/core/cel/)를 참고하세요. |

`title`이 `"A"`이고 `cost`가 `12`이면 아래 결과는 `Project A costs $12`입니다.

```json title="format-title.json"
{
  "@call": "formatString",
  "args": { "value": "Project ${/ports/title} costs $$${/ports/cost}" }
}
```

## 값의 누락, 대기, 오류

선언되지 않은 이름이나 유효하지 않은 배열 인덱스는 참조 오류입니다. 없는 데이터 속성을 읽으면 `INPUT_NOT_READY`가, 스칼라나 `null` 아래를 탐색하면 `TYPE_MISMATCH`가 발생할 수 있습니다. 자동 평가에서는 준비 중인 의존 값의 `pending` 상태를 유지합니다. `ready` 상태의 `null`, `false`, `0`도 모두 유효한 값입니다. 함수 호출과 문자열 보간은 의존 값이 준비되지 않았거나 평가에 실패하면 그 상태를 전파합니다. [값과 입력](/ko/docs/concepts/values-and-inputs/)과 [Core 타입](/ko/docs/core/types/#valuesnapshot)을 참고하세요.
