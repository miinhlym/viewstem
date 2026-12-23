---
title: "URL 어댑터"
description: "명시적으로 소유한 URL 키와 State를 동기화하고 무관한 URL 내용은 유지합니다."
sidebar:
  order: 14
---

명시적으로 소유한 URL 키와 State를 동기화하고 무관한 URL 내용은 유지합니다.

## connectUrl(options)

쓰기 가능한 State 핸들을 만든 뒤 `store.connectUrl(options)`를 호출하면 `UrlConnection`을 반환합니다.

| 옵션 | 기본값 | 계약 |
|---|---|---|
| `adapter` | 필수 | 아래 `UrlAdapter` 메서드를 구현합니다. |
| `bindings` | 필수 | `{ target: StateHandle, key?: string, history?: 'push' \| 'replace' }`의 읽기 전용 배열입니다. |
| binding의 `key` | `p.${target.address.name}` | 이 연결이 소유하는 고유 URL query 키입니다. |
| binding의 `history` | `'replace'` | 같은 변경에 push binding이 하나라도 있으면 push를 요청합니다. |
| `restore` | `true` | 초기 URL을 State에 복원합니다. |
| `limits` | 아래 표 | 양의 안전 정수로 제한을 덮어쓸 수 있습니다. |
| `onError` | 빈 동작 | URL 진단을 받는 `(error: PublicError) => void`입니다. |

Store당 활성 연결은 하나입니다. binding은 해당 Store의 쓰기 가능한 셀이어야 합니다. 대상과 키는 중복할 수 없습니다. 같은 어댑터를 공유하는 연결들도 동시에 같은 키를 소유할 수 없습니다.

값은 JSON으로 직렬화한 뒤 URL 인코딩하므로 문자열의 JSON 따옴표도 포함합니다. Set은 지원하는 배열 표현을 사용합니다. 문자열·숫자·boolean·date·time·datetime과 문자열/숫자 배열·Set을 지원하며 nullable 스칼라는 스키마를 따릅니다. 객체·Map·튜플 배열·모호한 union은 URL 프로필이 아닙니다. 키가 없으면 기준값을 복원합니다. 잘못된 입력은 연결 진단으로 기록하므로 URL 값이 승인됐다고 가정하지 말고 결과 State 스냅샷을 확인하세요.

## UrlAdapter

```ts
interface UrlAdapter {
  read(): string;
  subscribe(listener: () => void): () => void;
  writeOwned(
    patch: Readonly<Record<string, string | null>>,
    context: { readonly mode: 'push' | 'replace'; readonly isCurrent: () => boolean },
  ): void | { readonly applied?: boolean } | PromiseLike<void | { readonly applied?: boolean }>;
}
```

`null`은 query 키 제거입니다. 전달받은 키만 변경하세요. 외부 탐색을 구독하고 해제 함수를 반환합니다. 비동기 쓰기라면 실제 URL 변경 직전에 `isCurrent()`를 검사하고, 오래된 쓰기를 생략할 때 `{ applied: false }`를 반환하세요. `void` 또는 `applied: false`가 없는 객체는 반영한 쓰기로 취급합니다.

## UrlConnection

| 멤버 | 동작 |
|---|---|
| `ready: Promise<void>` | 초기 동기화가 끝나거나 준비 중 연결을 명시적으로 닫으면 이행합니다. 지연 준비가 실패하면 `kind: "connect"` 진단으로 거절됩니다. |
| `isReady(): boolean` | 현재 연결이 열려 있고 초기화가 성공했는지 반환합니다. |
| `restore(): void` | 현재 URL을 다시 읽어 연결된 State에 반영합니다. |
| `getDiagnostics(): readonly UrlDiagnostic[]` | 연결별 오류와 실패 단계 `kind`, 해당할 때 URL `key`를 반환합니다. |
| `removeOwned(selected?): Promise<void \| { applied?: boolean }>` | 전체 또는 선택된 소유 키를 replace 방식으로 제거합니다. 선택 밖의 키에 대기 중인 State 쓰기는 유지합니다. |
| `dispose(): void` | 관찰을 끝내고 키 소유권을 해제합니다. URL 키를 암묵적으로 지우지는 않습니다. |

## 구독자 피드백과 URL 실패

URL 작업에도 [Store의 동기 구독자 피드백 제한](../state-store/#동기-구독자-피드백)을 적용합니다. 연결 준비는 키 예약이나 어댑터 호출 전에 검사하며 즉시 실행하는 최초 복원은 그 시작에 포함됩니다. 버퍼에 모인 탐색 신호와 이후 복원은 baseline 준비나 대기 작업 완료 뒤 재시도하는 경우에도 별도로 검사합니다. 공개 연결만 시작 전 신호를 버퍼링하고 View 소유 연결은 무시합니다.

| 거절된 작업 | 결과 |
|---|---|
| `connectUrl()`이 연결을 반환하기 전에 한도를 초과한 경우 | `LIMIT_EXCEEDED`를 던지고 부분적으로 확보한 리소스를 해제합니다. |
| 준비된 연결에서 직접 호출한 `connection.restore()` | `kind: 'restore'`로 보고하고 반환합니다. 연결과 키 소유권, 대기 중인 쓰기를 유지합니다. |
| 준비 전 수동 복원·외부 탐색·지연된 초기 복원·자동 복원 재시도 | 연결을 닫고 관찰·키 소유권과 대기 쓰기의 유효성을 해제한 뒤 `kind: 'connect'`로 보고합니다. 미완료 `ready`는 거절하며 이미 준비된 연결도 닫힐 수 있습니다. |
| 실제 소유 키가 있는 공개 `removeOwned()` | `{ applied: false }`로 이행하고 `kind: 'replace-cleanup'`으로 보고합니다. 어댑터를 호출하지 않고 revision·대기 출력·초기 복원·소유권과 `ready`를 유지합니다. 거절만으로 재시도를 예약하지 않습니다. |

닫혔거나 일시 중지된 `removeOwned()`와 소유 키가 없는 선택은 기존 빠른 반환을 유지합니다. 키 제거는 URL 변경이므로 폐기 자체가 허용되더라도 이 제한을 받습니다.

각 연결은 같은 Store 거절 오류를 `restore`, `write`, `replace-cleanup` 종류별로 한 번씩 보고합니다. 예를 들어 URL 출력 중 어댑터의 `read()`나 `writeOwned()`가 같은 거절 오류를 동기로 여러 번 던져도 `write` 진단과 `onError` 호출은 한 번입니다. 일반 어댑터 오류와 이후 독립적인 갱신에서 발생한 거절은 각각 보고합니다. 이후 연결이 종료되면 `connect` 오류도 별도로 보고합니다. `getDiagnostics()`나 `onError`로 확인하세요. Store에도 해당 큐 처리의 제한 진단을 한 번 기록합니다.

확정된 State와 동기로 반영한 어댑터 쓰기는 보존합니다. 피드백 원인을 제거한 뒤 재시도하세요. 닫힌 연결은 자동으로 다시 연결하지 않습니다. 이미 승인된 복원을 대기열에서 실행할 때 어댑터의 읽기 함수가 현재 Store 한도 오류를 밖으로 전파하면 수동 복원도 연결을 종료합니다. 읽기 함수에서 쓰기 거절을 처리하고 유효한 URL을 반환하면 복원을 계속합니다. View 소유 연결의 실패는 일치하는 URL 전환에만 반영하고 후속 View·Query 처리는 계속합니다. 아래 URL 바이트·항목 한도는 구독자 피드백 제한과 별개이며 `LIMIT_EXCEEDED` 코드만 같다고 같은 실패는 아닙니다.

## 제한

| 필드 | 기본값 | 측정 대상 |
|---|---:|---|
| `maxOwnedBytes` | 8192 | 인코딩된 소유 query 내용의 UTF-8 바이트 |
| `maxValueBytes` | 4096 | 인코딩된 query 값 하나의 UTF-8 바이트 |
| `maxItems` | 1000 | 배열·Set의 항목 수 |
| `maxKeys` | 128 | binding 수 |

## mergeOwnedUrl(href, patch)

`@viewstem/core`에서 가져옵니다. patch에 포함된 query 키만 교체·제거한 URL 문자열을 반환합니다. 무관한 query 구간의 원래 인코딩과 hash는 보존합니다. 절대 `href`를 전달하는 것이 좋습니다. 상대 주소는 현재 브라우저 위치가 아니라 구현의 임시 기준 주소로 해석합니다.

```js title="merge-url.mjs"
import { mergeOwnedUrl } from '@viewstem/core';
const result = mergeOwnedUrl('https://example.test/?campaign=a%20b&filter=all#list', {
  filter: 'active',
});
console.log(result); // https://example.test/?campaign=a%20b&filter=active#list
```

[State와 URL 가이드](../guides/state-and-url/), [ViewOptions URL 편의 옵션](../runtime/#viewsource-and-viewoptions)을 함께 참고하세요.
