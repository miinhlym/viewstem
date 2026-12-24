---
title: 타입 색인
description: React 진입점의 공개 타입과 Core·DOM에서 가져올 타입을 구분합니다.
---

## @viewstem/react

컴포넌트와 함수는 일반 import로, 타입은 `import type`으로 가져옵니다.

```ts
import { ViewstemView, ViewstemSlot, reactComponent, REACT_CONNECTOR_ID } from '@viewstem/react'
import type { ReactComponentProps, ViewstemHandle } from '@viewstem/react'
```

| 이름 | 용도 |
| --- | --- |
| [ViewstemViewProps](../reference/) | 생성형 또는 연결형 속성의 합집합 |
| `ViewstemSourceProps`, `ViewstemAttachedProps` | 각각 source와 view를 필수로 하는 속성 |
| `ViewstemCommonProps` | 두 방식에서 공유하는 콜백, 준비 UI, 연결자, ref |
| [ViewstemHandle](../handle/) | 해당 표시의 완료 대기와 재시도 |
| [`ReactComponent<C>`](../components/) | 계약 C를 구현하는 함수나 클래스 컴포넌트 |
| `ReactComponentProps<C>` | `inputs`, `pending`, `emit` |
| `ViewstemSlotProps` | 슬롯 이름 `name: string` |
| [RendererDiagnostic](../errors/) | onError가 받는 Core 렌더러 진단 |
| `REACT_CONNECTOR_ID` | 기본 React 연결자 ID 상수 `'react'` |

## 관련 패키지

- [@viewstem/core](../../core/) — `View`, `ViewSource`, `ViewOptions`, `ViewApplication`, `InitialReport`, `ComponentContract`, `ComponentInputs`, `ComponentBinding`, `ResourceSet`, `PublicError`
- [@viewstem/dom](../../dom/) — `ComponentConnector`, `ComponentMountContext`, `MountedComponent`
