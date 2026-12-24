---
title: "@viewstem/dom"
description: 직접 구현한 DOM 컴포넌트로 View를 마운트하고 컴포넌트 셋의 CSS 범위를 지정합니다.
---

[Core와 DOM을 설치](../installation/#install-dom)하면 직접 구현한 브라우저 컴포넌트로 View를 표시할 수 있습니다. 아래 예제에는 브라우저 번들러와 `id="app"`인 HTML 요소가 필요합니다.

## 직접 구현한 컴포넌트로 마운트하기

```ts
import { createRuntime, defineResourceSet } from '@viewstem/core';
import { createRenderer, DOM_CONNECTOR_ID, type DomComponent } from '@viewstem/dom';

const label: DomComponent = {
  mount({ parent, anchor, node }) {
    const element = parent.ownerDocument.createElement('span');
    element.textContent = String(node.inputs.text);
    parent.insertBefore(element, anchor);
    return {
      update(next) { element.textContent = String(next.inputs.text); },
      setPending(pending) { element.toggleAttribute('aria-busy', pending); },
      dispose() { element.remove(); },
    };
  },
};

const target = document.getElementById('app');
if (!target) throw new Error('Missing #app.');
const runtime = createRuntime();
runtime.registry.registerResourceSet(defineResourceSet({
  id: 'app-labels',
  version: '1',
  components: [{
    contract: {
      kind: 'Component',
      id: 'Label',
      spec: { ports: { text: { kind: 'Value', schema: { type: 'string' } } } },
    },
    connectorId: DOM_CONNECTOR_ID,
    implementation: label,
  }],
}));

const renderer = createRenderer({ runtime });
const mounted = renderer.mount({
  target,
  source: { render: { id: 'label', componentRef: 'Label', inputs: { text: 'Hello from DOM' } } },
});
await mounted.whenRendered();

export async function shutdown() {
  try {
    await renderer.dispose();
  } finally {
    await runtime.dispose();
  }
}
```

<a id="렌더러와-연결자-레퍼런스"></a>

## 렌더러와 ComponentConnector

| API | 동작 |
| --- | --- |
| `createRenderer({ runtime, connectors })` | 전달받은 Runtime을 사용합니다. `connectors`에 추가 `ComponentConnector`를 전달할 수 있습니다. |
| `renderer.mount({ target, source, fallback })` | 렌더러가 관리하는 새 View를 만듭니다. `fallback`은 선택 항목입니다. |
| `renderer.attach(view, target)` | 기존 View를 표시하고 `RenderAttachment`를 반환합니다. `detach()`로 렌더링 연결을 해제합니다. |
| `renderer.dispose()` | 렌더러의 연결을 해제합니다. 앱이 소유한 Runtime은 앱에서 별도로 정리합니다. |
| `DomComponent.mount(context)` | `context.parent`의 `context.anchor` 앞에 소유 DOM을 삽입하고 `MountedComponent`를 반환합니다. |


<a id="componentconnector"></a>

사용자 정의 연결자는 `@viewstem/dom`에서 `ComponentConnector` 타입을 가져옵니다. 각 연결자는 고유한 `id`, 구현 연결을 검사하는 `accepts(implementation)`, `MountedComponent`를 반환하는 `mount(implementation, context)`를 제공합니다. 선택적 `renderUnready`는 준비되지 않은 노드의 렌더링을 허용합니다.

마운트한 컴포넌트는 `update(node, signal)`, `setPending(pending)`, `dispose()`를 구현합니다. 마운트나 갱신보다 오래 걸릴 수 있는 작업은 전달된 중단 신호를 따릅니다. `context.provideSlot(name, host, before?)`로 이름이 있는 자식 호스트를 등록하고, 등록을 철회할 때 반환된 정리 함수를 호출합니다. 등록된 Viewstem 자식의 배치와 해제는 렌더러가 담당합니다.

비동기로 DOM을 갱신하는 `ComponentConnector`는 반환하는 `MountedComponent`에 `whenRendered(signal)`을 구현합니다. 렌더러는 해당 컴포넌트와 슬롯에 배치한 자식의 렌더링이 끝날 때까지 기다립니다. View의 소유권과 완료·실패 처리 방식은 [공통 런타임·렌더링 계약](../guides/runtime-and-rendering/)을 참고하세요. 기본 컴포넌트는 [@viewstem/ui](../ui/)에서 제공됩니다.

## 비동기 연결자의 후속 변경

초기 렌더 뒤에도 슬롯 위치가 바뀌는 연결자는 변경을 시작할 때 `const end = context.beginRender?.()`로 대기를 등록하고 성공·실패·취소 모두에서 `end?.()`를 호출하세요. 같은 투영의 슬롯 변경은 해당 슬롯의 자식만 다시 배치합니다. 연결자가 직접 감지한 렌더 오류는 `context.reportFailure?.(error)`로 알립니다.

- `retainFailure: true`를 설정하면 같은 입력의 실패가 유지됩니다. 표시 옵션 `registerRetry`로 받은 함수에 연결자 ID를 넘기면 입력이 준비된 실패 노드만 재시도합니다.
- `context.projection?.()`은 현재 적용 세대와 투영 번호를 반환합니다. `updatePending(signal)`은 다른 입력이 대기 중일 때도 마지막 State·Query 핸들에서 새 값을 읽을 수 있게 합니다.
- `createRenderer`의 `onViewClosed(view)`는 View가 닫혀 연결이 종료될 때 호출됩니다. `onDisposal(diagnostic)`을 지정하면 정리 중 오류를 자원마다 한 번씩 이 콜백에서 받습니다.

## 컴포넌트 셋의 CSS 범위 지정하기

DOM과 CSS 빌드에 같은 패키지 고유 ID를 사용합니다. 소유 요소에는 `@viewstem/dom/styles`에서 가져온 `createStyleScope`의 `createElement`, `createElementNS`, `mark`를 사용합니다. 빌린 슬롯과 호스트 요소는 기존 범위를 따릅니다.

CSS 빌드에서는 `@viewstem/dom/styles/postcss`의 `scopeUiCss`를 가져옵니다. CSS import를 해석한 뒤 `scopeUiCss(id)`를 PostCSS에 전달합니다. 플러그인은 선택자의 최종 대상을 제한하고 내부 커스텀 속성·레이어·애니메이션 이름에 접두사를 붙입니다. 호스트가 이름으로 설정하는 속성에는 `publicProperties`를 사용합니다. JavaScript에서 내부 속성을 바꿀 때는 스타일 범위의 `localProperty(name)`을 사용합니다.

생성한 CSS를 컴포넌트 셋과 함께 배포합니다. 폰트 정의처럼 문서 전체에 적용되는 자원은 호스트 스타일시트에서 관리합니다.
