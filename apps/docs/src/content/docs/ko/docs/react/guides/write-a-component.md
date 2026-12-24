---
title: 입력·이벤트·슬롯 연결하기
description: React 차트에서 Action을 실행하고 Viewstem 자식을 슬롯에 배치합니다.
---

먼저 [React 앱에 패키지를 설치](../mount-in-react/)하세요. 이 예제에서는 하나의 진행률을 React와 View가 함께 사용합니다.

| 연결 지점 | 역할 |
| --- | --- |
| `Progress` 계약의 `value` | View State에서 읽은 정수를 차트의 `inputs.value`로 전달합니다. |
| `finish` 이벤트 | 클릭을 View의 `SetState` 단계에 연결합니다. |
| `legend` 슬롯 | 차트 안에서 기본 UI의 배지를 표시할 자리를 정합니다. |

## React 차트에서 View의 State 바꾸기

아래 코드를 `Dashboard.tsx`에 넣고 앱에서 `<Dashboard />`를 렌더하세요. 브라우저 번들러에서 CSS 가져오기를 지원해야 합니다. 서버 컴포넌트를 사용하는 앱에서는 클라이언트 컴포넌트로 실행하세요.

```tsx
import { defineResourceSet, type ViewSpec } from '@viewstem/core'
import { reactComponent, ViewstemSlot, ViewstemView } from '@viewstem/react'
import { ui } from '@viewstem/ui'

const percent = { type: 'integer' } as const
const charts = defineResourceSet({
  id: 'charts', version: '1',
  components: [reactComponent({
    kind: 'Component', id: 'Progress',
    spec: {
      ports: { value: { kind: 'Value', schema: percent, required: true } },
      events: { finish: { schema: true } },
      slots: { legend: {} }
    }
  }, ({ inputs, pending, emit }) => (
    <figure>
      <meter max={100} value={inputs.value} /> {inputs.value}%
      <button disabled={pending || inputs.value === 100}
        onClick={() => void emit('finish', null)}>Finish</button>
      <ViewstemSlot name="legend" />
    </figure>
  ))]
})

const progress = { '@path': '/states/progress' }
const source: ViewSpec = {
  states: { progress: { kind: 'State', schema: percent, initial: 70 } },
  render: {
    id: 'chart', componentRef: 'Progress', inputs: { value: progress },
    on: { finish: {
      action: {
        ports: { target: { kind: 'State', schema: percent, required: true } },
        steps: [{ kind: 'SetState', target: { '@path': '/ports/target' }, value: 100 }]
      },
      inputs: { target: progress }
    } },
    slots: { legend: [
      { id: 'label', componentRef: 'shadcn.Badge', inputs: { text: 'Progress' } }
    ] }
  }
}

export function Dashboard() {
  return <main data-viewstem-ui>
    <ViewstemView source={source} resourceSets={[ui, charts]}
      pending="Loading…" renderError={error => <p role="alert">{error.message}</p>}
      onError={({ phase, error }) => console.error(phase, error.code)} />
  </main>
}
```

처음에는 70%와 기본 UI의 Progress 배지가 보입니다. **Finish**를 누르면 `emit('finish', null)`이 View의 Action을 실행합니다. Action이 progress를 100으로 바꾸면 차트의 `inputs.value`도 100으로 갱신되고 버튼이 비활성화됩니다.

`componentRef`는 등록한 계약의 ID와 일치해야 합니다. `charts`는 React 차트를, `ui`는 legend 슬롯의 배지를 제공합니다. 둘 다 같은 Registry에 등록합니다. 매번 새 View가 만들어지지 않도록 정의와 리소스 셋을 컴포넌트 밖에 뒀습니다.

배지가 사라졌다면 계약의 `slots`, JSX의 `name`, View의 `slots`가 모두 `legend`인지 확인하세요. [슬롯과 Context 규칙](../../components/)과 [오류별 복구 방법](../../errors/)도 참고하세요.
