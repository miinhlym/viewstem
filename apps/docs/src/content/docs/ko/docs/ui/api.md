---
title: 브라우저 UI API
description: 카탈로그 등록, 기존 View 연결, 스타일과 지원 메타데이터 import를 설명합니다.
---

`@viewstem/ui`가 제공하는 `ResourceSet`인 `ui`를 `runtime.registry.registerResourceSet(ui)`로 등록하고 View를 생성합니다. `@viewstem/dom`의 `createRenderer`에 `{ runtime }`을 전달합니다. Vite 같은 브라우저 번들러는 `ui`와 함께 기본 스타일을 불러옵니다. 리소스 ID가 충돌하면 기존 Registry가 유지됩니다.

## 새 View 마운트

`renderer.mount({ target, source, inputs?, url?, onError? })`는 화면 핸들을 즉시 반환합니다.

| 대기 | 결과 |
|---|---|
| `await screen.ready` | 준비를 마치고 렌더러에 연결된 View |
| `await screen.whenRendered()` | 첫 렌더링이나 State 갱신이 DOM에 반영될 때까지 대기 |
| `await screen.whenSettled(application)` | 해당 적용의 최초 Query 보고서와 DOM 반영을 기다립니다. 보고서의 `queryErrors`를 확인합니다. |

최초 적용은 `view.initial`로 관찰합니다. 이후에는 `setInputs()`, `updateDefinition()`, `applyResourceSets()`, `replace()`가 반환한 적용 핸들을 사용합니다. [View 연산](../../core/view/)을 참고하세요.

`await screen.unmount()`는 준비 중인 작업을 취소하고 소유 View와 DOM의 정리를 기다립니다. Query가 요청 실행기에 도달하기 전에 닫으면 요청을 시작하지 않습니다. 이미 시작한 요청에는 중단 신호를 보내고 늦게 도착한 결과는 폐기합니다.

<a id="attach"></a>
<a id="기존-view-대여-연결"></a>

## 기존 View 연결

`renderer.attach(view, target, { onError }?)`는 `whenRendered()`, `whenSettled(application)`, `detach()`를 제공하는 `RenderAttachment`를 반환합니다. `await attachment.detach()`는 해당 연결의 DOM과 구독을 정리합니다. View는 소유자가 폐기합니다.

`mount()`와 `attach()` 모두 문서에 연결되어 있고 아직 다른 마운트나 연결에서 사용 중이지 않은 HTML 요소를 받습니다. 정리가 끝난 뒤 대상을 재사용하세요. `await renderer.dispose()`는 렌더러가 마운트한 화면과 기존 View에 설정한 연결을 정리합니다. 주입한 Runtime을 소유한 앱은 이어서 `runtime.dispose()`를 기다립니다.

## 오류와 진단

| 상황 | 확인할 위치 |
| --- | --- |
| 대상이 없거나 연결되지 않았거나 이미 예약됨 | `mount()` 또는 `attach()`의 동기 예외 |
| View 준비 실패 | `screen.ready`가 정리 후 거절하고 `onError`에서 `prepare` 진단을 받습니다. |
| 컴포넌트 렌더링 실패 | 해당 연결의 `whenRendered()`가 반환한 Promise가 거부되고 `onError`에서 `render` 진단을 받습니다. |
| 화면 갱신 중 노드 정리 실패 | `onError`에서 실패한 `nodeId`가 담긴 `dispose` 진단을 받습니다. 다른 노드는 계속 렌더링합니다. |
| 이후 노드·Query·UI 이벤트 Action·URL·렌더 오류 | `onError` 진단. 최초 Query 실패는 `whenSettled()`의 `queryErrors`에도 기록 |
| 직접 실행한 `view.invokeAction()` 또는 View 변경 실패 | 해당 호출의 Promise 거절 |
| 정리나 새 적용으로 완료 대기가 취소됨 | 대기 Promise가 `CANCELLED`로 거절 |

`onError`는 `{ phase, error, nodeId?, application? }`을 받습니다. `phase`는 `prepare`, `node`, `query`, `action`, `url`, `render`, `dispose` 중 하나입니다. 리터럴 Component 입력이 스키마 검증에 실패하면 `error.input`에 포트 이름이, Component 참조가 있으면 `error.resource`에 해당 Component가 기록됩니다. 렌더러 콜백이 화면 또는 연결 콜백보다 먼저 호출됩니다. 렌더러 콜백이 표시를 닫으면 같은 진단의 남은 콜백은 건너뜁니다. 여러 연결이 같은 View를 관찰하더라도 같은 함수는 한 진단 발생을 한 번 받습니다.

## 스타일과 메타데이터

| Import 경로 | 내용 |
|---|---|
| `@viewstem/ui/styles.css` | 기본 UI 요소에 적용되는 Basecoat Vega 스타일과 Neutral 팔레트 |
| `@viewstem/ui/support.json` | 컴포넌트 ID별로 지원하는 입력 포트, 슬롯, 이벤트 |

호스트가 스타일시트를 직접 불러올 때는 `styles.css` 진입점을 사용하세요. 어두운 팔레트는 마운트 컨테이너의 조상 요소에 `.dark` 클래스나 `data-theme="dark"` 속성을 지정해 적용합니다. 메타데이터 구조와 카탈로그의 지원 범위는 [컴포넌트와 JSON 지원](../components/)에서 확인하세요.

`--viewstem-primary`, `--viewstem-radius` 같은 테마 변수를 조상에 선언할 수 있습니다. 기존 `data-viewstem-ui`는 기존 테마 변수의 범위를 지정합니다. 이 속성 아래에 놓인 외부 컴포넌트도 자기 셋의 스타일을 사용합니다.
