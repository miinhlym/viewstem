---
title: ViewstemView
description: 기존 Svelte 트리에서 View를 만들거나 빌려 렌더링합니다.
sidebar:
  order: 4
---

## ViewstemView

`@viewstem/svelte`에서 가져옵니다. `source`만 전달하면 자체 Runtime에서 View를 만들고, `renderer`를 함께 전달하면 그 렌더러를 사용합니다. 앱이 만든 View는 `renderer`와 `view`를 함께 전달합니다. 모든 경로에서 부모 Svelte context를 상속합니다. [마운트 가이드](../guides/mount-in-svelte/)에 실행 예제가 있습니다.

```svelte
<ViewstemView {source} resourceSets={[ui]} />
<ViewstemView {renderer} source={{ ref: 'settings' }} inputs={{ accountId }} />
<ViewstemView {renderer} view={sharedView} />
```

## ViewstemViewProps

`ViewstemViewProps`는 기존 View를 표시할 때의 prop 타입입니다. `ViewstemSourceProps`는 전달받은 렌더러로 View를 생성할 때의 타입입니다. 독립 화면까지 포함한 전체 prop 타입은 `ViewstemViewComponentProps` 또는 `ComponentProps<typeof ViewstemView>`입니다.

`view`와 `source` 중 하나를 전달하세요. `view`는 `renderer`를 요구하며 `resourceSets`는 외부 렌더러 없이 `source`를 생성할 때 사용합니다. 잘못된 조합은 `INVALID_DEFINITION`입니다. `onError`는 화면 진단을 관찰하고 `fallback`은 개별 노드 오류를 표시합니다.

## source로 View 만들기

브라우저에서 마운트된 뒤 View 생성을 시작합니다. 서버와 hydration 직전에는 빈 영역입니다. `source`는 인라인 `ViewSpec` 또는 `{ ref }`입니다. Svelte의 `$state`로 만든 인라인 정의도 전달할 수 있습니다.

초기화 시 `renderer`, `source`, `inputs`, `resourceSets`를 캡처합니다. 독립 화면에서는 브라우저 마운트 뒤 Runtime과 렌더러를 만들고 셋을 순서대로 등록한 다음 View를 준비합니다. 이후 설정이 바뀌어 새 화면이나 새 소유권이 필요하면 `{#key}`로 컴포넌트를 다시 만드세요.

준비 중에는 `pending` 스니펫을, 실패하면 `prepareError(error)` 스니펫을 표시할 수 있습니다. 준비 실패는 `onError`에 `prepare` 진단으로 전달됩니다. 컴포넌트를 제거하거나 렌더러를 폐기하면 준비를 취소하고 생성한 View를 폐기합니다. 공유 렌더러와 주입 Runtime의 수명은 호스트가 관리합니다.

Query가 요청 실행기에 도달하기 전에 닫으면 요청을 시작하지 않습니다. 이미 시작한 요청에는 중단 신호를 보냅니다. 정상 취소는 진행 중인 대기를 끝내며 `prepareError`와 `onError`를 호출하지 않습니다.

## whenRendered

`bind:this`로 얻은 인스턴스에서 `whenRendered()`는 DOM 반영을 기다립니다. `source` 준비 중에 호출하면 생성과 첫 DOM 반영을 기다립니다. 준비에 실패하면 해당 공개 오류가 전달되고, 연결을 정리하면 `CANCELLED`로 대기가 끝납니다. 이후 Core가 새 렌더링 데이터를 전달하면 노드 렌더링 오류에서 복구할 수 있습니다.

초기 Query 보고나 View 직접 제어가 필요하면 호스트가 View를 만들고 전달합니다. 인스턴스에서 `whenSettled(view.initial)`을 호출하면 Query 보고와 DOM 반영을 기다립니다. 기존 연결에서 시작한 대기는 연결을 교체하거나 닫으면 `CANCELLED`로 거절됩니다. `view`를 교체한 뒤에는 새 View의 적용 토큰을 전달하세요. 다른 View의 토큰은 `INVALID_DEFINITION`입니다. 닫힌 연결에서는 이전 성공 보고도 다시 읽을 수 없습니다.

<a id="borrowing-a-view"></a>
<a id="기존-view-빌리기"></a>

## 기존 View 표시하기

전달한 `view`나 `renderer`가 바뀌면 연결을 교체합니다. 컴포넌트를 제거하면 연결과 구독을 해제합니다. View와 주입한 Runtime은 호스트가 폐기합니다.

View와 렌더러가 같은 Runtime을 사용하면 동일한 Registry를 참조합니다. 호스트가 소유한 Runtime을 공유하려면 `createRenderer({ runtime })`으로 렌더러를 생성하세요.

다른 Runtime의 View를 표시할 때는 View를 생성하는 Runtime에 컴포넌트를 등록하세요. 렌더러는 View에 바인딩된 구현에 맞는 `ComponentConnector`를 사용합니다. 예를 들어 `svelteComponent()`로 등록한 구현은 렌더러에 내장된 Svelte 커넥터로 표시할 수 있습니다. 사용자 정의 `ComponentConnector`가 필요하면 렌더러를 만들 때 `connectors`에 전달하세요.

같은 규칙이 [`renderer.attach`](../renderer/#attach)에도 적용됩니다. Svelte 앱의 자식 컴포넌트로 렌더링하려면 `ViewstemView`를, DOM 요소에 렌더러가 관리하는 루트를 만들려면 `attach`를 사용하세요.

[오류와 폴백](../errors/)에서 앱 루트 오류 정책을 확인할 수 있습니다.
