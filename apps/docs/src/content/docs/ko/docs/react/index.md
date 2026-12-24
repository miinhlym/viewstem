---
title: React 어댑터
description: React 19 앱에서 View를 표시하고 앱 컴포넌트를 Viewstem의 입력, 이벤트, 슬롯에 연결합니다.
---

`@viewstem/react`로 JSX 안에 View를 표시하고, 앱에서 쓰는 차트나 테이블을 View의 노드로 등록할 수 있습니다. 예를 들어 기본 UI의 기간 필터로 React 차트를 갱신하고, 차트 선택으로 View의 Action을 실행할 수 있습니다.

## 연결 방식 선택

| 원하는 작업 | 사용할 API | 화면을 닫으면 |
| --- | --- | --- |
| 화면마다 새 View 만들기 | [`<ViewstemView source={source} />`](./guides/mount-in-react/) | 컴포넌트가 View와 전용 Runtime을 정리합니다. |
| 기존 View를 한 곳 이상에서 표시하기 | [`<ViewstemView view={view} />`](./guides/manage-view-lifecycle/) | 해당 표시만 해제하고 앱의 View와 State를 유지합니다. |
| View 안에 React 컴포넌트 넣기 | [`reactComponent`와 `ViewstemSlot`](./guides/write-a-component/) | 해당 표시의 포털과 슬롯 자식을 정리합니다. |

앞의 두 방식 중 하나를 고르세요. 어느 쪽이든 React 컴포넌트를 등록할 수 있습니다. [Core](../core/)가 State·Query·Action을 실행하고 [DOM](../dom/)이 자식 배치를 관리합니다. React 차트는 앱 트리의 포털에서 렌더링하므로 상위 Provider의 테마를 받습니다.

## 시작하기

React와 React DOM은 동일한 19.x 버전을 사용합니다. React 18 이하는 지원하지 않습니다. 서버에서는 빈 표시 대상과 준비 화면만 출력하며 View 실행과 요청은 클라이언트에서 시작합니다.

1. [React 앱에 View 표시하기](./guides/mount-in-react/)에서 설치하고 첫 배지를 표시합니다.
2. [입력·이벤트·슬롯 연결하기](./guides/write-a-component/)에서 버튼으로 진행률을 70%에서 100%로 바꿉니다.
3. [기존 View 갱신과 해제](./guides/manage-view-lifecycle/)에서 화면을 닫았다 열어도 선택한 기간을 유지합니다.

## API 레퍼런스

| 항목 | 확인할 내용 |
| --- | --- |
| [ViewstemView](./reference/) | 생성형과 연결형 속성, 준비 화면, 재시작 조건 |
| [컴포넌트와 슬롯](./components/) | `reactComponent`, `ReactComponentProps`, `ViewstemSlot`, Context 범위 |
| [표시 핸들](./handle/) | `whenRendered`, `whenSettled`, `retryFailed` |
| [오류와 복구](./errors/) | 준비 오류, 차트 오류, 입력 대기와 취소 |
| [타입 색인](./types/) | 공개 타입과 가져오는 패키지 |

## 필터와 테마가 있는 실행 예제

저장소 루트에서 `npm run example:react`를 실행하세요. 기간을 바꾸면 State와 Derived를 거쳐 막대 길이가 바뀝니다. 막대를 선택하면 Action이 실행되고 테마 버튼은 앱 Context를 바꿉니다.
