---
title: React 앱에 View 표시하기
description: 기존 React 앱에 기본 UI 배지를 표시하고 준비 화면을 설정합니다.
---

## 1. 패키지 설치

React와 React DOM은 같은 19.x 버전을 사용하세요. 브라우저에서 연결된 HTML 요소에 표시합니다. 서버에서는 빈 표시 대상과 준비 화면만 출력합니다. View 생성과 요청은 클라이언트 커밋 후 시작합니다. 서버에서 만든 View DOM의 수화는 지원하지 않습니다.

```sh
npm install @viewstem/react @viewstem/core @viewstem/ui react@19 react-dom@19
npm install -D @types/react@19 @types/react-dom@19
```

두 번째 명령은 TypeScript 앱용입니다. 기본 UI를 쓰지 않으면 `@viewstem/ui`를 생략할 수 있습니다.

## 2. 첫 View 표시

CSS 가져오기를 지원하는 React 앱에서 `App.tsx`를 아래 코드로 교체하세요. 서버 컴포넌트를 쓰는 앱에서는 클라이언트 컴포넌트로 실행하세요.

```tsx
import { ViewstemView } from '@viewstem/react'
import { ui } from '@viewstem/ui'

const source = {
  render: {
    id: 'greeting',
    componentRef: 'shadcn.Badge',
    inputs: { text: 'Hello, Viewstem' }
  }
}

export default function App() {
  return <main data-viewstem-ui>
    <ViewstemView source={source} resourceSets={[ui]}
      pending={<p>Loading…</p>}
      renderError={error => <p role="alert">{error.message}</p>}
      onError={({ phase, error }) => console.error(phase, error.code)} />
  </main>
}
```

## 3. 표시 결과 확인

화면에 **Hello, Viewstem** 배지가 하나 나타납니다. `source`가 표시할 노드를 정의하고 `resourceSets`가 `shadcn.Badge` 구현을 등록합니다. `ui`는 자동으로 등록되지 않습니다. `pending`은 준비가 빠르면 보이지 않을 수 있습니다.

컴포넌트를 다시 렌더해도 화면을 유지하려면 `source`를 예제처럼 고정하세요. 화면을 닫으면 전용 View가 정리됩니다. [앱 차트를 등록](../write-a-component/)하거나 [앱이 소유한 View를 연결](../manage-view-lifecycle/)할 수도 있습니다.
