---
title: 컴포넌트와 슬롯
description: React 함수나 클래스를 등록하고 Viewstem 자식을 배치합니다.
---

## reactComponent

```ts
import type { ComponentType } from 'react'
import type { ComponentBinding, ComponentContract } from '@viewstem/core'
import type { ReactComponentProps } from '@viewstem/react'

declare function reactComponent<const C extends ComponentContract>(
  contract: C,
  component: ComponentType<ReactComponentProps<NoInfer<C>>>
): ComponentBinding
```

반환한 바인딩을 `defineResourceSet`의 `components`에 추가합니다. View의 `componentRef`에는 함수 이름이 아니라 계약의 `id`를 씁니다. [전체 등록 예제](../guides/write-a-component/)를 참고하세요.

`reactComponent(contract, Chart)`에 함수나 클래스 컴포넌트를 전달합니다. memo나 lazy는 함수로 감싸세요. 차트는 읽기 전용 `inputs`, 대기 여부 `pending`, Action을 요청하는 `emit(event, payload)`를 받습니다. 대기 중에는 직전 입력을 유지하며 이벤트를 시작할 수 없습니다.

## ReactComponentProps

| 속성 | 사용 방법 |
| --- | --- |
| `inputs: ComponentInputs<C>` | Value는 직접 읽습니다. State는 `getSnapshot()`의 `status`가 `'ready'`일 때 `value`를 읽습니다. Query는 `getSnapshot()`의 `data`가 있는지 확인하고 `stale`로 이전 결과인지 구분합니다. |
| `pending: boolean` | 첫 준비 전에는 컴포넌트가 나타나지 않습니다. 이후 대기 중에는 직전 입력을 표시하고 조작을 비활성화하세요. |
| `emit(event, payload): Promise<unknown>` | 계약에 선언한 이벤트를 View의 `on` 처리기로 보냅니다. React 클릭만으로는 Action이 실행되지 않습니다. |

## ViewstemSlot

```tsx
<ViewstemSlot name="legend" />
```

포털은 ViewstemView 위의 Context를 받습니다. 슬롯 안의 다른 포털에는 차트 내부 Provider가 전파되지 않습니다. `ViewstemSlot`은 선언한 이름마다 한 곳에서만 사용합니다. 위치를 옮기면 자식의 지역 상태가 초기화될 수 있습니다. 표시 대상과 차트, 슬롯은 div를 사용하므로 표 안에서는 td나 th 안에 두세요.

슬롯의 이름은 계약에 선언해야 합니다. 같은 포털에서 같은 이름의 슬롯이 두 곳에 남으면 그 차트만 실패합니다. 슬롯을 제거하면 해당 자식을 정리합니다. 포털 밖에서 사용하면 앱의 React 오류 경계가 처리합니다.

표시 대상·차트·슬롯을 직접 감쌀 수 있는 HTML 요소는 `div`, `section`, `article`, `main`, `aside`, `header`, `footer`, `nav`, `figure`, `form`, `fieldset`, `li`, `td`, `th`입니다.

같은 View를 서로 다른 Provider 아래에 연결하면 State는 공유하지만 테마는 표시마다 다릅니다. 같은 투영에서 슬롯이 뒤늦게 나타나면 그 슬롯의 자식만 배치합니다.
