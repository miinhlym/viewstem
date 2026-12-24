# @viewstem/react

React와 React DOM은 같은 19.x 버전을 사용하세요. 브라우저에서 연결된 HTML 요소에 표시합니다. 서버에서는 빈 표시 대상과 준비 화면만 출력합니다. View 생성과 요청은 클라이언트 커밋 후 시작합니다. 서버에서 만든 View DOM의 수화는 지원하지 않습니다.

저장소에서 먼저 확인하려면 루트에서 `npm ci` 후 `npm run example:react`를 실행하세요. 아래 설치 명령은 npm에 게시된 버전용입니다.

```sh
npm install @viewstem/react @viewstem/core @viewstem/ui react@19 react-dom@19
npm install -D @types/react@19 @types/react-dom@19
```

이미 React 19 앱을 사용 중이라면 설치된 React와 React DOM의 버전을 맞추세요. 두 번째 명령은 TypeScript 앱용입니다. 기본 UI를 쓰지 않으면 `@viewstem/ui`를 생략할 수 있습니다.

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

## 앱에서 이미 실행 중인 View 연결하기

`source`는 기본 Runtime을 사용합니다. 별도 설정이 없으면 공개 HTTP 요청에는 브라우저의 `fetch`를 사용합니다. 앱에서 Action 실행이나 HTTP 목적지를 제한하려면 앱이 직접 Runtime을 만들고, 그 Runtime에서 생성한 View를 `view`로 전달하세요. `authorize`는 Action 실행과 View 변경을, `http.authorize`는 요청 목적지를 검사합니다.

앱의 Runtime에 필요한 리소스 셋을 등록하고 View를 만든 경우에는 `view`만 전달하세요. 다음 예시는 전체 입력이 `days` 하나인 별도의 View를 가정합니다. 표시를 해제해도 View는 유지되며 마지막에 앱이 직접 정리합니다.

```tsx
import { useRef } from 'react'
import type { View } from '@viewstem/core'
import { ViewstemView, type ViewstemHandle } from '@viewstem/react'

export function Report({ view }: { view: View }) {
  const display = useRef<ViewstemHandle>(null)
  async function refresh() {
    const handle = display.current
    if (!handle) return
    const application = await view.setInputs({ days: 7 })
    const report = await handle.whenSettled(application)
    console.log(report.queryErrors)
  }
  return <section>
    <button onClick={() => void refresh().catch(console.error)}>Last 7 days</button>
    <ViewstemView view={view} ref={display} />
  </section>
}
```

`setInputs`는 전체 입력을 교체합니다. 반환된 적용 토큰으로 해당 갱신을 기다리세요. 같은 연결에서 더 새 적용이 확정되거나 표시가 해제되면 이전 대기는 `CANCELLED`로 끝날 수 있습니다.

## 필터와 테마가 있는 실행 예제

저장소 루트에서 `npm run example:react`를 실행하세요. 기간을 바꾸면 State와 Derived를 거쳐 막대 길이가 바뀝니다. 막대를 선택하면 Action이 실행되고 테마 버튼은 앱 Context를 바꿉니다.

## ViewstemView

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

## reactComponent와 ViewstemSlot

`reactComponent(contract, Chart)`에 함수나 클래스 컴포넌트를 전달합니다. memo나 lazy는 함수로 감싸세요. 차트는 읽기 전용 `inputs`, 대기 여부 `pending`, Action을 요청하는 `emit(event, payload)`를 받습니다. 대기 중에는 직전 입력을 유지하며 이벤트를 시작할 수 없습니다.

포털은 ViewstemView 위의 Context를 받습니다. 슬롯 안의 다른 포털에는 차트 내부 Provider가 전파되지 않습니다. `ViewstemSlot`은 선언한 이름마다 한 곳에서만 사용합니다. 위치를 옮기면 자식의 지역 상태가 초기화될 수 있습니다. 표시 대상과 차트, 슬롯은 div를 사용하므로 표 안에서는 td나 th 안에 두세요.

슬롯의 이름은 계약에 선언해야 합니다. 같은 포털에서 같은 이름의 슬롯이 두 곳에 남으면 그 차트만 실패합니다. 슬롯을 제거하면 해당 자식을 정리합니다. 포털 밖에서 사용하면 앱의 React 오류 경계가 처리합니다.

슬롯 제거 또는 표시 설정 교체 중 차트 정리 코드가 예외를 던지면 이전 표시의 `onError`로 `dispose` 진단을 전달합니다. `ViewstemView` 전체를 언마운트할 때 발생하는 정리 예외는 상위에 유지되는 React 오류 경계에서 처리하세요.

표시 대상·차트·슬롯을 직접 감쌀 수 있는 HTML 요소는 `div`, `section`, `article`, `main`, `aside`, `header`, `footer`, `nav`, `figure`, `form`, `fieldset`, `li`, `td`, `th`입니다.

## ViewstemHandle

`onReady`는 View 연결을 알립니다. `whenRendered()`와 `whenSettled(application)`은 첫 표시에서 React가 `ViewstemView`의 `pending`을 제거한 뒤에 성공합니다. Suspense 대체 화면은 남아 있을 수 있습니다.

연결된 동안 `ref.current`에서 다음 메서드를 호출합니다.

- `whenRendered(): Promise<void>`는 현재 커밋과 관찰된 슬롯 배치·정리를 기다립니다. Suspense 대체 화면도 커밋에 포함됩니다.
- `whenSettled(application: ViewApplication): Promise<InitialReport>`은 해당 적용의 실행 가능한 최초 Query와 렌더 결과를 기다립니다. 같은 연결에서 성공한 최초 보고는 유지됩니다. 연결 해제 시 대기는 CANCELLED로 끝납니다.
- `retryFailed(): Promise<void>`는 입력이 준비된 실패 차트만 다시 시도합니다. 입력 오류 중에는 그 오류를 우선 표시하고, 이전과 같은 입력이 돌아오면 수동으로 재시도합니다. 다른 값이나 새 State·Query 대상은 자동 복구를 시도합니다. 테마만 수정했다면 직접 재시도하세요. 대상이 없으면 성공하며, 대상이 있으면 표시 전체에 남은 오류도 결과에 포함합니다.

현재 표시 상태를 확인할 때는 `whenRendered()`를 사용하세요. 예를 들어 최초 성공 뒤 테마 변경으로 차트가 실패하면 `whenSettled`는 같은 적용의 최초 성공 보고를 반환하지만 `whenRendered()`는 복구 전까지 거절됩니다.
