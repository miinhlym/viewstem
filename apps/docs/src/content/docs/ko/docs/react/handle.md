---
title: ViewstemHandle
description: 화면 반영과 최초 Query 완료를 구분하고 실패한 차트를 다시 표시합니다.
---

React 19의 `ref` 속성에 `useRef<ViewstemHandle>(null)`로 만든 참조를 전달하세요. [기존 View 연결 예제](../guides/manage-view-lifecycle/)에서 전체 코드를 볼 수 있습니다.

`onReady`는 View 연결을 알립니다. `whenRendered()`와 `whenSettled(application)`은 첫 표시에서 React가 `ViewstemView`의 `pending`을 제거한 뒤에 성공합니다. Suspense 대체 화면은 남아 있을 수 있습니다.

## whenRendered

`whenRendered(): Promise<void>`는 현재 커밋과 관찰된 슬롯 배치·정리를 기다립니다. Suspense 대체 화면도 커밋에 포함됩니다.

## whenSettled

`whenSettled(application: ViewApplication): Promise<InitialReport>`은 해당 적용의 실행 가능한 최초 Query와 렌더 결과를 기다립니다. 같은 연결에서 성공한 최초 보고는 유지됩니다. 연결 해제 시 대기는 CANCELLED로 끝납니다.

현재 표시 상태를 확인할 때는 `whenRendered()`를 사용하세요. 예를 들어 최초 성공 뒤 테마 변경으로 차트가 실패하면 `whenSettled`는 같은 적용의 최초 성공 보고를 반환하지만 `whenRendered()`는 복구 전까지 거절됩니다.

새로 만든 View가 아직 첫 적용을 유지할 때만 `view.initial`을 전달하세요. 갱신 뒤에는 `setInputs`가 반환한 토큰을 사용합니다. 개별 Query 오류는 `report.queryErrors`에서 확인합니다.

## retryFailed

`retryFailed(): Promise<void>`는 입력이 준비된 실패 차트만 다시 시도합니다. 입력 오류 중에는 그 오류를 우선 표시하고, 이전과 같은 입력이 돌아오면 수동으로 재시도합니다. 다른 값이나 새 State·Query 대상은 자동 복구를 시도합니다. 테마만 수정했다면 직접 재시도하세요. 대상이 없으면 성공하며, 대상이 있으면 표시 전체에 남은 오류도 결과에 포함합니다.

[오류와 복구](../errors/)
