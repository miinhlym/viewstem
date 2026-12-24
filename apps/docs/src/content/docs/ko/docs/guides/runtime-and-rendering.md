---
title: 런타임과 렌더링 수명
description: 하나의 View를 여러 화면에 표시할 때 대기와 정리의 범위를 선택합니다.
---

[Core](../../core/)는 View와 State를 소유합니다. [DOM](../../dom/), [React](../../react/) 또는 [Svelte](../../svelte/) 렌더러는 View를 화면에 연결합니다. View 하나를 여러 곳에 표시할 수 있으며 렌더링 결과는 연결마다 따로 확인합니다.

<a id="마운트와-표시-연결"></a>

## 새 View 마운트와 기존 View 연결

`mount()`는 렌더러가 관리하는 새 View를 만듭니다. `unmount()`하면 View의 수명이 끝나고 대기 중인 작업이 취소됩니다. `attach(view, target)`는 기존 View를 표시합니다. `detach()`로 렌더링 연결을 해제한 뒤에도 호스트가 View를 관리합니다. 앱이 닫힐 때 렌더러와 앱이 소유한 Runtime을 정리합니다.

React에서는 `<ViewstemView source={source} />`가 View를 생성하고 `<ViewstemView view={view} />`는 기존 View에 연결합니다. 해제는 React가 처리합니다. 연결형의 View와 Runtime은 계속 앱이 소유합니다. [React API](../../react/errors/)에서 준비 실패와 재시도 동작을 확인하세요.

## 필요한 완료 신호 기다리기

| 신호 | 확인하는 범위 |
| --- | --- |
| `mounted.ready` | View 준비가 끝나고 렌더러에 연결됩니다. |
| `mounted.whenRendered()` | 해당 연결의 DOM 반영 결과를 기다립니다. Query 실행과 브라우저 페인트는 별도로 진행됩니다. |
| `view.initial` | View의 최초 적용을 식별하는 `ViewApplication` 핸들입니다. |
| `await view.whenSettled(view.initial)` | 최초 적용에서 실행 가능한 Query가 끝날 때까지 기다리고 `InitialReport`를 반환합니다. 보고서의 `queryErrors`에서 오류를 확인합니다. |
| `await handle.whenSettled(application)` | React 표시 핸들은 최초 Query 처리와 해당 연결의 렌더 결과까지 기다립니다. 이후의 표시 변경은 `handle.whenRendered()`로 확인합니다. |

렌더링에 실패하면 해당 연결의 오류를 확인하세요. 한 연결에서 실패해도 View와 다른 연결은 계속 사용할 수 있습니다. 부모 슬롯을 교체하면 자식 DOM 인스턴스가 다시 만들어질 수 있습니다. View 노드의 수명이 유지되면 Core State는 보존됩니다.

## 호스트 기능 제공하기

필요한 기능을 사용하는 Action을 실행하기 전에 호스트에서 그 기능을 제공합니다. 필수 호스트 기능이 없으면 Action은 첫 단계가 실행되기 전에 실패합니다. 비밀 참조나 Login을 사용하는 요청은 [HTTP 실행기](../../core/http/)로 서버 측 비밀 해석과 목적지 권한 검사를 제공합니다.
