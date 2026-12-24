---
title: 오류와 복구
description: 준비 실패와 표시 실패를 구분하고 재시도할 시점을 선택합니다.
---

## 화면 상태로 원인 찾기

| 증상 | 확인할 사항 | 대응 |
| --- | --- | --- |
| 준비 실패 화면이 계속 보임 | `source`와 `view`를 섞었거나 연결자 ID가 중복됐는지 확인합니다. | 설정을 고치고 전달하거나 `key`를 바꿔 새로 시작합니다. |
| 차트만 사라지고 다른 UI는 남음 | `onError`의 `phase`, `nodeId`, `error.code`를 확인합니다. | 차트 오류, 선언하지 않은 슬롯 또는 같은 이름의 중복을 고칩니다. |
| 차트가 보이지만 클릭할 수 없음 | `pending`이면 직전 값이 남아 있어도 입력을 기다리는 중입니다. | 필수 입력과 Query 상태를 확인합니다. |
| 대기가 `CANCELLED`로 끝남 | 연결 해제나 적용 교체로 이전 작업이 끝났는지 확인합니다. | 현재 연결의 핸들과 최신 적용 토큰을 사용합니다. |

## 차트 복구하기

차트가 입력 A에서 실패하고 이어서 입력 자체에 오류가 생기면 입력 오류를 먼저 확인하세요. 입력이 다시 A가 되면 원래 렌더 실패가 남습니다. 값이 바뀌거나 State·Query 연결 대상이 교체되면 자동으로 다시 시도합니다. 같은 핸들의 내부 값만 바뀌면 자동으로 재시도하지 않습니다.

테마 설정을 고친 뒤에는 변경이 반영된 화면에서 아래 버튼으로 다시 시도하세요. `display`는 [ViewstemView에 연결한 ref](../guides/manage-view-lifecycle/)입니다.

```tsx
import type { RefObject } from 'react'
import type { ViewstemHandle } from '@viewstem/react'

export function Retry({ display }: { display: RefObject<ViewstemHandle | null> }) {
  return <button onClick={() => {
    void display.current?.retryFailed().catch(console.error)
  }}>Retry chart</button>
}
```

이 요청은 Query를 다시 보내지 않습니다. 동시에 누른 요청은 한 번으로 합칩니다. 복구 대상이 있었다면 다른 연결자의 오류가 남아 있어도 대기는 거절됩니다. [표시 핸들](../handle/)에서 결과의 범위를 확인하세요.
