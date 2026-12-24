---
title: Viewstem UI
description: 프레임워크에 독립적인 UI 패키지로 브라우저에서 Viewstem JSON을 렌더링합니다.
---

`@viewstem/ui`는 Basecoat Vega 스타일과 Neutral 색상 팔레트를 적용한 shadcn 컴포넌트 카탈로그를 `ui` ResourceSet으로 제공합니다. [`@viewstem/core`](../core/)가 View를 실행하고 [`@viewstem/dom`](../dom/)이 컴포넌트를 브라우저 DOM 컨테이너에 렌더링합니다. 순수 JavaScript, React, Vue, Svelte 앱에서 같은 DOM 연결 API를 사용할 수 있습니다.

React 컴포넌트와 기본 UI를 한 View에서 사용하려면 [React 차트 예제](../react/guides/write-a-component/)에서 두 리소스 셋의 등록 방법을 확인하세요.

## 가이드

- [브라우저에 View 마운트](guides/mount-in-browser/)에서 패키지를 설치하고 버튼을 렌더링한 뒤 화면을 정리합니다.
- [컴포넌트 카탈로그](components/)에서 예제를 찾고 DOM 렌더러가 지원하는 입력, 슬롯, 이벤트를 확인합니다.

## 레퍼런스

- [브라우저 UI API](api/)에서 `mount()`, `attach()`, 진단, 스타일시트와 지원 메타데이터를 확인합니다.
