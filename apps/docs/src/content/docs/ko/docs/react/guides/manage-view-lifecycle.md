---
title: 기존 View 갱신과 해제
description: 앱이 소유한 View의 입력을 바꾸고 표시를 다시 연결합니다.
---

탭을 닫았다가 다시 열 때 선택한 기간을 유지하려면 View를 탭 밖에서 만드세요. [설치](../mount-in-react/) 후 아래 두 파일을 같은 디렉터리에 둡니다.

`source`는 기본 Runtime을 사용합니다. 별도 설정이 없으면 공개 HTTP 요청에는 브라우저의 `fetch`를 사용합니다. 앱에서 Action 실행이나 HTTP 목적지를 제한하려면 앱이 직접 Runtime을 만들고, 그 Runtime에서 생성한 View를 `view`로 전달하세요. `authorize`는 Action 실행과 View 변경을, `http.authorize`는 요청 목적지를 검사합니다.

## 1. Report.tsx

앱의 Runtime에 `ui`를 등록합니다. `Report`는 `view`를 빌려 표시하고, 버튼을 누르면 전체 입력을 `setInputs`로 교체합니다.

이 보고서는 입력 변경만 필요하므로 View 변경을 허용하고 Action 실행과 HTTP 요청은 모두 거부합니다. 실제 서비스에서는 서버도 요청마다 권한을 확인하세요.

```tsx
import { useRef, useState } from 'react'
import { createRuntime, type View } from '@viewstem/core'
import { ViewstemView, type ViewstemHandle } from '@viewstem/react'
import { ui } from '@viewstem/ui'

export async function createReport() {
  const runtime = createRuntime({
    authorize: ({ operation }) => operation === 'update',
    http: { authorize: () => false }
  })
  try {
    runtime.registry.registerResourceSet(ui)
    const view = await runtime.createView({
      ports: { period: { kind: 'Value', schema: { type: 'string' }, required: true } },
      render: {
        id: 'period', componentRef: 'shadcn.Badge',
        inputs: { text: { '@path': '/ports/period' } }
      }
    }, { inputs: { period: 'Today' } })
    return { view, close: () => runtime.dispose() }
  } catch (error) {
    await runtime.dispose()
    throw error
  }
}

export function Report({ view }: { view: View }) {
  const display = useRef<ViewstemHandle>(null)
  const [visible, setVisible] = useState(true)
  async function changePeriod() {
    const handle = display.current
    if (!handle) return
    const application = await view.setInputs({ period: 'Last 7 days' })
    const report = await handle.whenSettled(application)
    if (report.queryErrors.length) console.error(report.queryErrors)
  }
  return <section data-viewstem-ui>
    <button disabled={!visible} onClick={() => void changePeriod().catch(console.error)}>
      Show week
    </button>
    <button onClick={() => setVisible(!visible)}>{visible ? 'Hide' : 'Show'}</button>
    {visible && <ViewstemView ref={display} view={view} />}
  </section>
}
```

## 2. mountReport.tsx

브라우저에서 비어 있는 별도 요소에 한 번만 마운트하세요. 앱에 이미 React 루트가 있다면 기존 트리에서 `<Report view={view} />`를 사용하고 View를 만든 쪽에서 정리하세요.

```tsx
import { createRoot } from 'react-dom/client'
import { createReport, Report } from './Report.js'

export async function mountReport(target: HTMLElement) {
  const { view, close } = await createReport()
  const root = createRoot(target)
  root.render(<Report view={view} />)
  return async () => {
    root.unmount()
    await close()
  }
}
```

NodeNext를 사용하는 TypeScript 프로젝트에서도 동작하도록 `Report.tsx`를 가져올 때 출력 파일 확장자 `.js`를 썼습니다.

## 3. 기간 유지 확인

브라우저 진입점에서 `const stop = await mountReport(document.getElementById('app')!)`를 호출하세요. 연결된 `<div id="app"></div>`가 필요합니다.

1. **Today** 배지가 보이면 **Show week**를 누릅니다. 배지가 **Last 7 days**로 바뀝니다.
2. **Hide**와 **Show**를 차례로 누릅니다. 표시만 해제했으므로 **Last 7 days**가 그대로 보입니다.
3. 앱을 종료할 때 `await stop()`을 호출합니다. React 루트를 해제한 뒤 Runtime과 그 소유 View를 정리합니다.

`whenSettled`에는 `setInputs`가 반환한 적용 토큰을 넘깁니다. 대기 중 해제하거나 새 적용으로 교체하면 `CANCELLED`가 발생할 수 있습니다. 현재 화면만 확인할 때는 [whenRendered](../../handle/)를 사용하세요.
