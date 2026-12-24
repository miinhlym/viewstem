---
title: ViewstemView
description: 생성형과 연결형의 속성, 소유권, 재시작 조건을 확인합니다.
---

<a id="viewstemview"></a>

## 속성

| 속성 | 사용 조건 |
| --- | --- |
| `source: ViewSource` | 생성형 필수. `inputs`, `url`, `resourceSets`는 선택이며 기본 셋은 빈 배열입니다. |
| `view: View` | 연결형 필수. 생성형 속성과 함께 쓰지 않습니다. |
| `onReady(view)` | 연결마다 준비 성공 시 한 번 호출합니다. 차트와 슬롯의 표시 완료는 별도로 기다립니다. |
| `pending`, `renderError(error)` | 준비 중과 준비 실패 시 표시할 React 내용입니다. 생략하면 비어 있습니다. |
| `onError(diagnostic)` | `phase`, `error`와 해당하는 경우 `nodeId`, `application`을 받습니다. 개별 차트 오류로 전체 화면을 교체하지 않습니다. |
| `connectors`, `ref` | 추가 연결자 목록과 `ViewstemHandle` 참조입니다. 기본 ID를 포함해 연결자 ID가 중복되면 준비에 실패합니다. |

`source`를 주면 전용 View를 만들고 해제합니다. 생성 설정인 source, inputs, url을 교체하거나 resourceSets·connectors의 항목이나 순서를 바꾸면 다시 연결합니다. 상태를 유지하려면 설정을 고정하고 `onReady`에서 받은 View의 `setInputs`를 호출하세요. `view`를 주면 앱 소유 View에 연결하고 화면 해제 시 연결만 끊습니다. 생성 설정과 함께 쓸 수 없습니다.

차트를 별도 패키지로 배포할 때는 앱과 같은 `@viewstem/react`, `@viewstem/core`, `react`, `react-dom`을 사용하세요. 이 패키지들을 `peerDependencies`에 선언하고 차트 번들에서 제외하세요. 어댑터가 두 번 포함되면 앱이 차트 바인딩을 인식하지 못해 `REFERENCE_NOT_FOUND`가 발생하거나 슬롯이 차트의 Context를 찾지 못할 수 있습니다.

준비 실패 후에는 React의 `key`나 설정을 바꾸세요. DOM과 React 연결자는 기본으로 제공됩니다.

`source`는 기본 Runtime을 사용합니다. 별도 설정이 없으면 공개 HTTP 요청에는 브라우저의 `fetch`를 사용합니다. 앱에서 Action 실행이나 HTTP 목적지를 제한하려면 앱이 직접 Runtime을 만들고, 그 Runtime에서 생성한 View를 `view`로 전달하세요. `authorize`는 Action 실행과 View 변경을, `http.authorize`는 요청 목적지를 검사합니다. [앱에서 정책 설정하기](../guides/manage-view-lifecycle/)

## 다시 연결하는 조건

| 변경 | 결과 |
| --- | --- |
| 새 `source`, `inputs`, `url` 객체 | 내용이 같아도 기존 View를 닫고 다시 만듭니다. |
| 새 `view` | 기존 표시를 해제하고 새 View에 연결합니다. |
| `resourceSets` 또는 `connectors` | 원소나 순서가 달라지면 다시 연결합니다. 같은 원소로 새 배열만 만들면 유지합니다. |
| 콜백, 준비 화면, 상위 테마 변경 | View를 유지합니다. |

`<ViewstemView source={source} inputs={{ days: 7 }} />`처럼 객체를 매번 만들면 지역 상태가 초기화됩니다. [기존 View의 입력 갱신](../guides/manage-view-lifecycle/)을 참고하세요.

## reactComponent와 ViewstemSlot

[컴포넌트와 슬롯](../components/)에서 입력과 이벤트, Context 전달 범위를 확인하세요.

## ViewstemHandle

[표시 핸들](../handle/)에서 완료 대기와 재시도를, [오류와 복구](../errors/)에서 실패 종류별 대응을 확인하세요.
