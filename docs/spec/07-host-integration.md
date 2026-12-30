# 호스트 등록 · 렌더러 연결

Core JS/TS 루트는 `createRegistry`, `createStateStore`, `createRuntime`, `defineResourceSet`, `defineCodeAction`, 작성 규칙과 계약 조회 API, URL·Grid 유틸리티를 공개한다. HTTP·CEL 직접 실행기는 하위 경로에서 제공한다. Registry·Store·Runtime·View는 타입과 공개 핸들로 사용한다. `authorize`의 update owner는 공개 View, invoke owner는 메서드 없는 수명 식별 객체다. 코드 Action의 구현 함수는 권한 콜백에 노출하지 않는다.

U37 구현: 실제 JS/TS API는 [core README](../../packages/core/README.md)와 [공개 타입](../../packages/core/src/index.d.ts)에 구체화했다. `NodeSnapshot`은 이름별 `slots`와 평탄한 `children`을 함께 제공한다. 기존 화면은 주입한 정의를 유지하고 `replace`/새 createView에서 새 Registry 정의를 주입한다. 아래 예제·SDK 표와 공개 선언은 같은 이름을 사용하며 최소 계약·권한·초기 완료 의미는 그대로 따른다.

한 View 스냅샷 안에서 `slots`와 `children`에 나타나는 같은 인스턴스는 하나의 불변 `NodeSnapshot`을 공유한다. 각 배열의 순서는 그대로이며 객체 정체성은 서로 다른 스냅샷을 가로질러 보장하지 않는다.

U39–U40에서 Svelte 클라이언트 렌더러와 실행 중인 View를 빌리는 `ViewstemView`를 도입했다. 그때의 공개 호출은 [Svelte 구현 인계](https://github.com/miinhlym/viewstem/blob/4cc2d048d9c1c6237e62add7057cb595116dc607/docs/handoff/svelte-implementation-2026-11-02.md)에 기록했다. 현재 호출은 아래 D150을 따른다.


기준일: 2026-10-28 · Viewstem v1 설계 계약

[명세 시작점](../VIEWSTEM-SPEC.md) · 이 문서는 최종 명세의 주제별 상세다. **확정**과 **구체화 필요/구현 제안/이전 승인 이관**을 구분해 읽는다. JSON은 계약 설명이며 실행 검증 완료를 뜻하지 않는다.

공통 브라우저 기반과 DOM·Svelte 연결자, 리소스 셋의 실행 중 등록 및 View별 적용은 [리소스 셋 명세](12-resource-sets-browser.md)를 따른다. `mount().ready`는 View 준비와 표시 연결 성립을 기다리고 연결별 `whenRendered()`는 렌더 결과를 보고한다.

## JS/TS 호스트 API · D150

DOM과 Svelte의 명령형 연결을 공통 `createRenderer → mount → unmount`로 이행한다. `mount`는 준비 중에도 해제할 수 있는 화면 핸들을 동기로 반환하고, 기존 View를 빌리는 `attach`는 연결만 소유한다. View에 입력·전체 정의·교체·독립 Action 연산을 둔다. 초기 데이터와 DOM 완료는 지정한 적용을 기준으로 관찰한다.

새 적용은 후보를 준비한 뒤 **Registry·Store·View와 URL 예약을 하나의 동기 구간에서 확정**한다. 구독자에게 그 결과를 함께 보인 뒤 소유 URL 정리 및 연결을 실행한다. URL 후처리 오류는 새 적용의 진단으로 남으며 최초 Query는 정리 및 URL 입력 준비 순서를 따른다. 두 명령형 렌더러는 같은 Core 설치에서 대상 예약을 공유한다.

[구현 계획과 수락 기준](https://github.com/miinhlym/viewstem/blob/4cc2d048d9c1c6237e62add7057cb595116dc607/docs/designs/viewstem-resource-sets-implementation-2026-11-16.md)에 적용 순서와 호스트 예제를 둔다. 공개 시그니처는 [Core 타입](../../packages/core/src/index.d.ts), [DOM 사용법](../../packages/dom/README.ko.md), [Svelte 사용법](../../packages/svelte/README.ko.md)을 따른다.

**D151 · Svelte 트리에서 View 생성.** `ViewstemView`는 기존 View를 `view`로 빌리거나 `source`와 초기 `inputs`로 클라이언트에서 새 View를 만든다. 두 방식 모두 부모 context를 상속한다. 소유 View의 최초 설정은 컴포넌트 수명에 고정한다. 새 View는 `{#key}`로 다시 마운트한다. 컴포넌트 제거 또는 렌더러 폐기는 준비를 취소하고 소유 View를 정리한다. 대여 View의 수명은 호스트가 관리한다. `whenRendered()`는 생성과 첫 DOM 반영을 기다리며 Core 적용 핸들을 알고 있으면 같은 컴포넌트의 `whenSettled(application)`으로 Query와 DOM 완료를 함께 관찰한다. 최초 적용 핸들을 직접 읽어야 하는 호스트는 View를 만들고 `view` prop으로 빌려준다. [Svelte 레퍼런스](../../apps/docs/src/content/docs/ko/docs/svelte/viewstem-view.md)를 따른다.

소유 View의 생성 설정은 컴포넌트 초기화 시점에 캡처하고, 클라이언트 마운트 뒤 생성한다. 이미 커밋한 State의 알림 중 렌더러를 폐기하면 확정한 Registry 변경은 보존하며 최초 Query를 시작하기 전에 소유 View를 닫는다. 렌더러 폐기 Promise는 소유 View 정리가 끝난 뒤 이행한다. 기존 표시 연결에서 시작한 완료 대기는 교체 또는 폐기에 따라 취소되며, 닫힌 연결의 캐시는 조회할 수 없다.

**D165 · 독립 Svelte 화면의 소유권.** `<ViewstemView {source} resourceSets={[ui]} />`는 클라이언트에서 자체 Runtime·렌더러를 만들고, 첫 설정으로 캡처한 셋을 등록한 뒤 View를 준비한다. 셋 등록이나 준비가 실패하면 준비 진단을 전달하고 실패한 수명을 정리한다. 화면을 제거하면 준비 취소와 전체 정리를 컴포넌트가 관리한다. 여러 화면에서 Runtime을 공유할 때는 앱이 소유한 렌더러를 전달한다. `resourceSets`와 외부 `renderer`는 함께 사용할 수 없으며 `view`는 외부 렌더러를 요구한다. 기본 UI 셋은 직접 전달하거나 다른 셋의 의존성으로 등록한다. `browser` 조건을 선택하는 번들러는 두 경우 모두 `@viewstem/ui`와 함께 기본 CSS를 포함한다. [D170 스타일 로딩 계약](12-resource-sets-browser.md#ui-셋의-스타일-소유권)을 따른다.

**D152 · 소유 View의 실행 차단과 정리.** 브라우저와 Svelte의 `mount()`, Svelte의 `ViewstemView source`는 같은 소유 생성 경로를 쓴다. 후보 View는 참조 해결 전에 소유자에 등록한다. 공개 Core `createView()`와 `replace()`의 준비 신호는 동기 확정 직전까지 유효하다. 호스트의 종료는 View 수명 전체에 적용하며, 확정 후 알림 중에 닫으면 Registry 커밋과 외부 소유 셀을 보존하고 해당 View의 실행을 차단한다.

렌더러 전체를 닫을 때는 모든 소유 화면의 실행 자격을 먼저 무효화한다. Store 트랜잭션, 알림 또는 순수 함수 실행 중 종료를 요청하면 실행을 차단한 뒤 구조를 바꾸는 정리를 해당 구간 밖에서 수행한다. `unmount()`와 렌더러 `dispose()`는 소유 scope·구독·타이머·표시 연결의 정리를 기다린다. 진행 중 HTTP와 resolver에는 중단 신호를 전달하며, URL은 `isCurrent()`로 늦은 반영을 차단한다. 이 외부 작업들의 응답은 종료 완료의 조건에 포함하지 않는다. 대여 연결 해제는 View와 다른 표시 연결의 수명을 유지한다.

DOM과 Svelte의 명령형 연결은 종료 호출 즉시 해당 연결에서 새 이벤트의 Action 시작을 막는다. 큐에 있는 DOM 이벤트는 전달 직전에 연결을 확인하고 보관한 Svelte `emit`은 `CANCELLED`를 반환한다. 권한 검사나 실행 상태 알림 도중 연결이 닫혀도 아직 시작하지 않은 Action은 실행하지 않는다. 대여 View에서 이미 시작한 Action은 View 수명을 따른다. 직접 호스팅한 Svelte 대여 연결은 부모 컴포넌트가 소유한다.

호스트 타이머와 URL 어댑터에서 돌아온 뒤에도 종료 상태를 확인한다. HTTP 실행기 호출과 URL 복원·쓰기는 해당 수명이 유효할 때만 시작한다. 호환 갱신에서는 유지한 Query 사용과 캐시를 보존한다. Store 알림 중 시작한 갱신·재시도는 최신 Query 설정이 적용된 뒤 판정한다. 닫히거나 교체된 연결에서 진행 중인 표시 대기는 `CANCELLED`로 끝난다.

**D153 · 렌더러와 화면의 오류 관찰.** `mount()`, `attach()`, `ViewstemView`는 렌더러 관찰자 다음에 화면 관찰자를 호출한다. 각 호출 직전에 연결과 관찰자의 수명을 확인한다. 같은 진단 발생에는 연결이나 렌더러를 가로질러 함수 참조당 한 번 전달한다. 새 연결의 현재 노드·Query 오류와 현재 적용의 URL 진단은 발생 당시의 불변 공개 데이터를 사용한다. Query 실행 실패는 다음 실행에 의해 투영에서 가려져도 당시 관찰자에게 전달한다. 연결의 렌더 실패는 해당 연결의 관찰자에게만 전달한다. 관찰자 예외·Promise 거절과 정상 취소는 새 진단을 만들지 않는다. 자동 표시 및 소유 자원 정리 실패는 `dispose` 진단으로 전달한다. 직접 요청한 정리는 반환 Promise로 실패를 관찰할 수 있다.

화면 갱신 중 자동 정리가 실패하면 실패한 노드 ID를 `dispose` 진단에 담고, 해당 노드의 DOM을 제거한 뒤 나머지 렌더를 계속한다. 표시할 노드가 정상적으로 반영되면 렌더 완료 대기는 성공한다.

명령형 화면과 `ViewstemView`는 공통 표시 연결에서 렌더 호출, 완료 대기, 이벤트 시작과 진단에 실제 View와 연결의 수명을 적용한다. 렌더러 관찰자가 View, Runtime 또는 화면을 닫으면 그 연결의 화면 관찰자에게 같은 갱신 진단을 전달하지 않는다. 대여 표시가 살아 있고 렌더러만 폐기됐다면 화면 관찰자는 계속 진단을 받는다. 프레임워크가 화면을 제거할 때 발생한 연결 자체의 정리 실패는 일반 갱신과 별도로 한 번 보고한다.

## 작성 규칙과 계약 조회

- `getAuthoringRules(kind)`는 Registry 없이 7종 리소스의 기존 JSON Schema와 위치별 표현식 규칙을 돌려준다. 규칙은 스키마의 JSON Pointer를 사용하고 같은 위치의 규칙이 문맥에 따라 달라질 때만 문맥의 포인터를 제공한다. HTTP 후보는 기본 실행기를 따른다. Login 요청 전체와 헤더·파라미터 전체의 표현식 후보는 각 필드에 맞는 객체를 참조하는 경로다. 헤더·파라미터의 개별 값에는 타입에 맞는 경로와 내장 호출을 제안한다. Secret 경로는 목적지 승인 뒤 평가하는 헤더·파라미터의 개별 값과 본문에서 제안한다. 정의 검증과 실행에는 기존 Core 규칙을 적용한다.
- Boolean 조건식의 최상위에는 결과가 Boolean인 경로와 호출만 제안한다. 호스트 함수의 반환 타입은 공개 계약을 사용한다. 호출 인자 위치는 조건식 포인터가 지정된 규칙과 호스트 함수의 입력 타입을 사용하고, 문자열을 받는 인자에는 문자열 내장 호출을 제안할 수 있다.
- 템플릿에서 `concat`과 `formatString`의 반환 타입은 문자열이다. 같은 이름의 호스트 CEL 계약은 템플릿 후보 판정에 사용하지 않는다.
- 배열 표현식은 배열을 반환하는 후보를 사용한다. `Join.right`는 조인 키를 가진 객체의 배열이고, `Concat.with`는 추가 배열 표현식들을 담는 목록이며, `Repeat.items`의 원소는 값이다. 배열 원소와 객체 속성은 해당 위치에 맞는 후보를 사용한다. `Repeat.key`는 문자열 또는 유한한 숫자를 받는다. `inputs` 전체를 표현식으로 작성할 때는 입력 객체를 반환하는 후보를 사용한다. 개별 입력값은 연결 대상의 포트 계약을 따른다. 값으로 넘기는 포트와 State·Query 핸들을 연결하는 포트의 작성 규칙을 구분한다.
- `getAuthoringContracts(registry, { components, celFunctions })`는 호스트가 조회할 때 지정한 Component ID와 CEL 이름의 계약을 반환한다. 형식이 올바른 미등록 이름은 그 항목에 `notRegistered`로 표시한다. 지정 범위 밖의 이름에 관한 등록 정보는 응답에 포함되지 않는다.
- Component는 ID·이름, 포트·슬롯·이벤트의 사용 계약을 제공한다. 포트의 등록 기본값은 `hasDefault`로 표시한다. `typeRef`는 같은 Registry에서 해석해 주석을 보존한 `schema`로 반환한다. CEL 계약은 `builtIn`과 `host`로 나눈다. 내장 오버로드는 인자·반환 타입과 수신자·매크로를 표시하고, 호스트 계약은 등록된 입력·반환 스키마를 제공한다.
- 두 응답은 `coreVersion`과 중첩 데이터까지 읽기 전용인 JSON을 반환한다. Registry 변경은 다음 조회에 반영된다. 구현 함수, 렌더 트리와 런타임 값은 호스트에 속한다. 조회 중 호스트 실행과 외부 요청·Secret 조회가 없어야 한다. 잘못된 인자는 위치를 포함한 `INVALID_DEFINITION`으로 실패한다.

호출 예제는 [패키지 소비 예제](../../packages/core/examples/authoring.mjs)를 참조한다.

## 10.8 서비스 연결과 에이전트의 같은 경로

아래 예제는 Svelte 앱의 어댑터와 재사용 정의를 등록하고 화면을 연결한다. 저장 서비스는 호스트가 제공한다.

```js
import { defineResourceSet } from '@viewstem/core';
import { createRenderer, svelteComponent } from '@viewstem/svelte';

const renderer = createRenderer();
renderer.runtime.registry.registerResourceSet(defineResourceSet({
  id: 'editor', version: '1',
  components: [svelteComponent(buttonContract, ButtonAdapter)],
}));
renderer.runtime.registry.registerAction(confirmContract, confirmImplementation);
renderer.runtime.registry.registerResources(resources);

const screen = renderer.mount({ source: { ref: 'editor-view' }, target: element });
const view = await screen.ready;
await screen.whenSettled(view.initial);
await serviceApi.saveDefinition(view.exportDefinition());
```

공개 대상·입력·호출자 권한을 검사하고 실제 서버 쓰기는 서버가 다시 검증한다. export/save는 서비스가 선택한 명시적 저장 흐름이다.

**등록 식별은 확정:** 위 함수명과 무관하게 같은 등록 집합은 `(kind, id)`로 정의를 구별한다. Query와 Component가 같은 ID인 것은 허용한다. 코드형·선언형 Component끼리 또는 코드형·선언형 Action끼리 같은 ID이면 해당 종류 안의 중복 오류다. `xxxRef`는 기대 종류만 찾으며 다른 종류나 구현 방식으로 fallback하지 않는다. [등록 계약](../VIEWSTEM-SPEC.md#41-정의와-인스턴스)의 예시와 U01을 따른다.

준비된 UI의 점진 표시, 독립 Query 오류, 렌더 완료는 [적용과 완료](#최소-sdk와-적용-완료)의 규칙을 따른다. 모든 정의가 인라인이고 외부 요청이 없으면 resolver나 사용자 실행기를 연결할 필요가 없다. [E61, E68]

## 최소 SDK와 적용 완료

**확정(U13, D150):** 공개 View 연산과 완료 핸들은 [D150 구현 계획](https://github.com/miinhlym/viewstem/blob/4cc2d048d9c1c6237e62add7057cb595116dc607/docs/designs/viewstem-host-api-implementation-2026-11-13.md)의 API를 따른다. [U42 검증 기록](https://github.com/miinhlym/viewstem/blob/4cc2d048d9c1c6237e62add7057cb595116dc607/docs/handoff/public-api-naming-verification-results.json)은 이전 인터페이스의 증거다.

| 표면 | 계약 |
|---|---|
| createRegistry() | 등록 집합 생성. registerResources(resources)는 묶음 전체 구조·참조·순환 검증 후 원자 등록 |
| registry.fork() | 호출 시점의 등록 구성으로 독립 Registry를 동기 생성. [후보 Registry 계약](12-resource-sets-browser.md#후보-registry) |
| defineResourceSet(input) / registry.registerResourceSet(set) | 선언·코드 구현·의존 셋을 담아 검증 후 함께 게시 |
| defineCodeAction(input).implement(handler) | 코드 Action 계약을 선언하고 셋 등록·교체용 엔트리를 생성 |
| registry.replaceResource(entry) | 같은 등록 유형의 리소스를 명시적으로 교체. 코드 Action은 입출력과 필수 기능을 보존 |
| registry.registerAction(entry) | 코드 Action 엔트리 전체 등록. 입력·출력과 구현, 필수 호스트 기능을 함께 보존 |
| registry.registerAction(definition, implementation) | 코드형 Action의 공개 정의와 실행 함수 등록. 같은 종류 ID 중복 거절. 타입에서 필수인 입력에는 해당 포트와 required:true를 요구 |
| registry.updateResource(definition) | 의존 정의까지 검증한 뒤 기존 정의를 교체. 등록된 코드 Action이나 바인딩을 유지하는 코드 Component의 계약이 직접 또는 Type 갱신으로 바뀌면 원자적으로 거절. 새 Action 계약은 새 ID로 등록하고 Component 계약은 바인딩과 함께 명시적으로 교체 |
| registry.registerComponentContract(contract) | 코드 Component의 계약 등록. View에서 곧바로 표시할 때는 해당 ID에 구현 바인딩 필요 |
| createStateStore() | 서비스가 소유할 core Store 생성. createScope()로 격리된 소유 범위 생성 |
| createRuntime(options?) | Registry 생략 시 생성, stateStore·resourceResolver 선택, [http 정책](01-datasource-auth.md) 또는 requestExecutor 선택. Store 생략 시 core가 생성·소유하며 주입 Store의 수명은 서비스가 유지. 실제 필요한 의존성이 없을 때만 오류 |
| runtime.createView(source, options?) | 구조를 확정한 뒤 View 반환. `view.initial`로 최초 적용을 식별 |
| runtime.invokeAction(request) | View 없이 Runtime 수명 안에서 독립 호출 시작. 선택적 `signal`로 해당 호출 취소 |
| view.updateDefinition(viewSpec, options?) / view.setInputs(inputs, options?) | 다음 전체 View spec 또는 입력을 원자 reconcile. 같은 owner·노드 ID·대상 정의의 상태 유지. 확정 전 `signal` 취소나 실패 시 기존 정의·상태 유지 |
| view.applyResourceSets(options) | 현재 수명에서 대상 셋과 의존 셋을 추가하고 전달받은 정의·입력·State와 같이 확정 |
| view.replace(source, options?) | 같은 View의 내부 수명 교체. 준비 실패는 기존 View를 보존하며 성공은 적용 핸들을 반환 |
| view.exportDefinition() | 현재 View spec을 반환. 독립 리소스로 저장할 kind/id/name 외피는 서비스가 부여. 자동 저장·runtime snapshot export 아님 |
| runtime.dispose() / view.dispose() | 소유 실행을 즉시 막고 구조 정리 완료 또는 실패를 Promise로 반환. 서비스 Store의 외부 소유 셀은 유지. 반복 호출은 같은 Promise를 반환 |
| view.invokeAction({actionRef 또는 action, inputs?, signal?}) | View 수명 안에서 독립 호출 시작. 공개 대상·권한·입력 검증 후 실행하고 실제 결과/void 또는 공통 오류 반환 |
| context.invokeAction({actionRef 또는 action, inputs?}) | 코드 Action의 부모에 연결된 하위 호출. 부모 owner·스택·취소를 상속하며 변경 불가. 명시 입력·대상·권한·출력 검증 후 결과/오류 Promise 반환 [U35] |

**Runtime 설정 전달(D183).** `createRuntime`은 지원하는 설정을 원본 객체에서 각 한 번 읽는다. 클래스 getter와 열거되지 않는 속성도 적용하며 관계없는 속성값은 읽지 않는다. Svelte `createRenderer`가 Runtime을 생성할 때도 같은 규칙을 적용한다. 기존 Runtime을 주입할 때는 생성 옵션을 함께 지정할 수 없다. 생성 옵션의 존재만으로 값을 읽기 전에 `INVALID_DEFINITION`을 반환하며 주입 Runtime은 호스트 소유로 유지한다. `connectors`와 `onError`는 두 경로 모두 허용한다.

최초 적용은 `view.initial`이 식별하고 각 변경은 새 `ViewApplication`을 반환한다. `view.whenSettled(application)`은 해당 적용의 실행 가능한 최초 Query가 정리되면 `{generation, queryErrors}`를 반환한다. 개별 오류는 보고에 넣고 다른 준비된 UI는 먼저 표시할 수 있다. 외부 입력이나 gate를 기다리는 Query는 완료를 막지 않는다. 적용 구조나 타입 검증이 실패하면 기존 View와 Store를 보존한다. 완료 전에 적용이 폐기되거나 대체되면 `CANCELLED`다.

DOM·Svelte 명령형 연결과 Svelte `ViewstemView`는 `whenSettled(application)`에서 같은 적용의 DOM 반영도 기다린다. 연결의 `whenRendered()`는 현재 DOM 반영만 관찰한다. 이후 브라우저 paint는 별도다.

View는 적용 시점의 Registry 정의와 코드 핸들러를 보관한다. 새 View와 `view.replace()`는 최신 Registry를 사용하고 `view.updateDefinition()`은 현재 수명에 주입된 Registry를 사용한다. 코드 Action 갱신의 비교 기준과 이전 절차는 [코드 Action 등록과 갱신](04-action.md#코드-action-등록과-갱신)을 따른다.

View가 투영을 계산·발행하는 중 구독자가 State를 변경하면 재계산 요청을 버리지 않고 기존 microtask 큐에 합친다. 현재 전달 중인 snapshot은 유지하며, 통지를 마친 뒤 후속 투영에서 변경된 입력을 발행한다. 통지 중 새 구독은 현재 값을 한 번 읽는다. 최초 콜백이 던지면 구독 등록을 되돌리며, 폐기 뒤 구독하면 값을 재생하지 않는다. 커밋 전의 View 변경은 같은 큐에서 최신 요청으로 대체된다. 예약된 투영이 남아 있으면 해당 적용의 초기 완료를 먼저 확정하지 않는다. View 폐기 뒤에는 예약 작업이 발행하지 않으며, 교체 뒤에는 현재 정의와 수명으로 계산한다. 일반적인 State 쓰기나 core 이벤트 전체를 별도 비동기 실행 엔진으로 바꾸는 것은 아니다. [D131 구현·회귀 검증](https://github.com/miinhlym/viewstem/blob/4cc2d048d9c1c6237e62add7057cb595116dc607/docs/handoff/view-subscription-projection-fix-2026-11-06.md)을 따른다.

update는 유지할 State의 계약과 기존 연결을 새 정의로 재검증한다. `createView()`와 `replace()`의 구조 준비에서만 누락된 정의를 resolver로 조회한다. Resolver는 미발견을 `undefined`로 반환할 수 있다. `updateDefinition()`·`applyResourceSets()`·독립 Action 실행은 해당 호출이 선택한 Registry의 정의를 사용한다. 데이터 Query·코드 Action은 구조 검증 뒤 실행한다. native 실행 context는 `{inputs, signal, invokeAction, capabilities}`이며 State/Query inputs에는 호출 한정 핸들을 넣는다. `capabilities`에는 Action이 요구하고 Runtime에서 공급한 기능을 담는다. 서비스 연결층이 공개 대상과 호출자 권한을 먼저 확인한다.

U35의 하위 호출은 부모가 끝난 뒤 사용할 수 없고, 대기하지 않은 자손도 부모 종료 시 취소한다. 별도 UI 관찰 id를 받지 않으며 입력·결과의 의미와 신뢰 코드 경계는 [Action 하위 호출 계약](04-action.md#재귀확장-실행의-경계)을 따른다. JS/TS 문맥의 함수명은 `invokeAction`으로 구체화했으며 다른 언어에서도 같은 수명·오류 의미를 유지한다.

### Action 실행 권한

**D159 · 권한 콜백의 Action 식별자.** `authorize`의 `operation: 'invoke'` 컨텍스트는 읽기 전용 `resource`를 받는다. 등록된 Action은 그 호출이 실제 실행에 쓰는 Registry 스냅샷에서 해석한 Action의 `{ kind: 'Action', id }`를 전달한다. 인라인 Action에는 `null`을 전달한다.

View 이벤트, Runtime·View의 직접 호출과 모든 하위 호출에서 이 규칙을 사용한다. 하위 호출의 권한 검사는 그 하위 Action 자체를 식별한다. 이벤트 관찰 ID와 단계 ID는 Action 리소스 ID와 별개다.

### 독립 Action 호출의 취소

**D160 · 호출 단위 취소.** `runtime.invokeAction(request)`와 `view.invokeAction(request)`는 요청 객체에서 선택적 `signal: AbortSignal`을 받는다. 신호가 이미 취소됐으면 권한 검사와 본문 실행 전에 `CANCELLED`로 거절한다. 실행 중에 신호가 취소되면 해당 호출과 그 하위 호출을 취소하고 호출자의 Promise를 `CANCELLED`로 거절한다. 같은 Runtime이나 View의 다른 독립 호출에는 이 취소를 전파하지 않는다.

호출 신호는 Runtime 또는 View의 수명에 따른 기존 취소와 함께 적용한다. 하위 호출은 부모의 취소를 상속한다. 취소 후 도착한 결과는 폐기하며 이미 발생한 State 변경과 외부 효과는 보존한다. [Action 실행 수명](04-action.md#재귀확장-실행의-경계)

## 상태·Query 핸들과 시계

State의 논리 주소는 `{scopeId, name}`이고 실제 셀 핸들은 생성 세대에 고정한다. scopeId는 core가 발급하며 local name에 `/` 등을 이어 붙여 정체성을 추측하지 않는다. 이름으로 다시 조회한 새 셀과 폐기된 옛 핸들은 다르다.

- StateScope는 registerState(name, declaration), getState(name), removeState(name), dispose()를 제공한다. 중복 등록·미등록 조회/제거는 오류다. 셀 교체는 명시 replaceState(name, declaration)로 수행한다.
- StateHandle은 read(), getSnapshot(), write(value)를 제공한다. read/getSnapshot은 [값 준비 상태](10-value-contracts.md#값-준비-상태의-읽기)를 따르며 쓰기는 전체 값 교체다. reset()은 최초 확정 초기 snapshot을 복원한다. snapshot이 missing이면 missing으로 복원하며 undefined 쓰기로 구현하지 않는다.
- QueryHandle은 getSnapshot(), refresh(), retry()를 제공한다. 호출에 묶인 핸들의 쓰기·갱신·재시도는 호출 취소 후 거절하지만 원래 공유 대상이나 다른 호출의 핸들을 폐기하지 않는다.
- Store.subscribe(selector, listener)는 전체·한 주소·주소 배열을 받으며 구독 해제 함수를 반환한다. 정확한 관찰 payload와 URL/reaction 연결은 [Store 상세](09-state-store-and-url.md#store-주소관찰reaction의-현행-매핑)를 따른다.

시간 공급 인터페이스는 `Clock.now(): epoch milliseconds`와 `Clock.subscribe(listener): unsubscribe`로 둔다. now는 유한한 안전 정수이며 listener는 같은 종류의 시각을 받는다. 서비스는 `scope.connectClock(target, clock)`으로 숫자 State에 시각을 연결하고 그 값을 계산 입력으로 전달한다. Query 실행 타이머는 `createRuntime({ clock })`의 `TimerClock`으로 별도 제어한다. 구독은 만든 owner가 해제하며 초기값/reset을 매 tick마다 다시 실행하지 않는다. core가 숨은 현재 시각이나 기본 tick 주기를 CEL에 넣지 않는다. 업무 시간대는 [U14의 명시 Value 입력](10-value-contracts.md#명시-업무-시간대와-달력-연산)으로 별도 연결한다. Clock의 epoch milliseconds는 날짜 데이터의 공개 문자열 표현과 별개이며 명시 변환 없이 날짜 State에 저장하지 않는다. [U13, U14]

## 공통 오류와 진단

**확정(U13):** 공개 오류는 `{code, message, resource?, instanceId?, location?, input?, cause?}`다. code·message는 필수, resource는 `{kind,id}`, location은 해당 선언 문서의 JSON Pointer이며 변환 단계는 배열 인덱스로 식별한다. input은 문제 포트 이름이다. cause도 같은 정제된 오류 형태이며 원본 예외·stack·전체 입력·secret·Login 응답을 그대로 직렬화하지 않는다. value 자체를 메시지에 붙이지 않아도 경로·원인을 식별할 수 있어야 한다.

code는 INVALID_DEFINITION, REFERENCE_NOT_FOUND, TYPE_MISMATCH, TYPE_CONTRACT_MISMATCH, INVALID_EXPRESSION, INPUT_NOT_READY, VALUE_PENDING, EXECUTION_BLOCKED, QUERY_REFRESH_DISABLED, INVALID_RETRY_STATE, ACTION_RECURSION, ASSERTION_FAILED, HTTP_ERROR, TIMEOUT, CANCELLED, LIMIT_EXCEEDED, INTERNAL_ERROR를 기본으로 한다. 하위 실행 실패를 일반 성공값으로 치환하지 않고 cause와 location을 보존한다. 선택 모듈의 별도 오류 코드 등록은 후속 설계 범위다. 현재 JS/TS 정제기는 알려진 Core 코드만 외부 예외에서 보존한다.

**오류 정제의 실패 격리(U23):** 외부 콜백이 던진 값은 안전한 오류 DTO라고 가정하지 않는다. code를 확인할 때 getter·상속된 속성·임의 문자열 변환을 실행하지 않고, 직접 저장된 알려진 문자열 코드만 사용한다. Proxy의 속성 검사 등 메타데이터 확인 자체가 실패하는 경우도 정제 경계 안에서 처리한다. HTTP 실행 경로의 알 수 없거나 안전하게 읽을 수 없는 예외는 값·원본 예외·stack을 포함하지 않는 고정 HTTP_ERROR로 반환한다. 이미 확정된 TIMEOUT/CANCELLED는 유지한다. 신뢰할 수 있는 내부 위치·원인의 정제된 진단을 제공하는 기존 계약은 유지하며, 외부 예외 객체를 그대로 복사·로그 출력하는 대체 경로를 두지 않는다.

**U22 문제의 수정·검증(U23):** [독립 HTTP 실험 P35–P38](https://github.com/miinhlym/viewstem/blob/4cc2d048d9c1c6237e62add7057cb595116dc607/docs/handoff/t2-http-boundary-2026-10-29.md)에서 직접 저장된 코드만 확인하고 속성 검사 실패도 고정 오류로 처리하도록 보완했다. getter·Proxy·형 변환·오염된 다른 필드·늦은 예외와 TIMEOUT/CANCELLED 경합을 검증했다. 수정 전 소스·결과는 별도 보존하며, 실제 core 전체 오류 처리의 완료를 뜻하지 않는다.

**U34 독립 State 실험:** 오류 정제 중 다시 발생하는 예외와 `null`·`false` 등의 reject 값도 실패로 처리한다. 알 수 없는 State/관찰 콜백 예외는 고정 INTERNAL_ERROR로 격리하며 다른 관찰자 통지를 막지 않는다. 폐기된 의존 셀의 결과를 현재 성공값으로 유지하지 않고 세대에 묶인 CANCELLED로 전파한다. [실행 범위와 회귀](https://github.com/miinhlym/viewstem/blob/95ae7c22f6829e6acba0a1bf0ed181178fdba090/experiments/t3-state/README.md)는 실제 core SDK 구현과 구별한다.

이 오류 표면과 값 snapshot은 서로 다른 계약이다. Action 관찰의 error와 Query 관찰의 error에는 같은 오류를 넣되 각 리소스의 status/data 의미는 유지한다. 네트워크·취소·동시 교체에서의 실제 적합성은 구현 후 검증해야 한다.

공용 리소스는 `runtime.registry.exportResource`로, 현재 화면의 ViewSpec은 `view.exportDefinition`으로 추출한다. Store는 `writeBatch`, `registerReaction`, `getDiagnostics`, URL 연결은 `getDiagnostics`를 제공한다. Svelte `whenRendered()`는 현재 projection의 DOM 반영을 기다리며 Query 완료·paint를 보장하지 않는다. State JSON의 `initial`은 초기값이며 공개 View의 `initial`은 최초 적용 핸들이다.

## 컴포넌트 등록

브라우저 기본 UI는 `@viewstem/ui`의 `ui` 셋을 `registry.registerResourceSet(ui)`로 등록하거나 다른 셋의 의존성으로 제공한다. 실제 입력·이벤트·슬롯의 범위는 [UI 사용법](../../packages/ui/README.ko.md)과 패키지의 `support.json`을 따른다.

코드 Component 셋은 계약, 연결자 ID, 구현을 한 바인딩으로 등록한다. Svelte는 `svelteComponent(contract, component)`로 바인딩을 만들 수 있다. 이미 등록한 코드 Component의 바인딩을 명시적으로 교체하려면 `registry.replaceResource({ component })`를 호출한다. [Svelte 등록 API](../../apps/docs/src/content/docs/ko/docs/svelte/renderer.md)를 참고한다.

## 서버 소유 HTTP 작업 연결

서버는 실제 업스트림 주소와 자격 증명을 가진 비공개 Registry를 유지하고 공개 작업표를 등록한다. 브라우저 Registry에는 같은 ID로 호스트의 공개 URL을 등록한다. 브라우저 메뉴 제한은 신뢰 경계가 아니다. 같은 공개 URL의 인라인 요청이나 직접 작성한 GET도 서버에서 동일하게 승인해야 하며 v1 실행 계획이나 비공개 연결 정의를 서버에 전달하지 않는다.

```ts
import { createRegistry } from '@viewstem/core'
import { createServerExecutor } from '@viewstem/core/http'

const privateRegistry = createRegistry([{
  kind: 'Datasource', id: 'catalog',
  spec: {
    kind: 'Http', baseUrl: 'https://catalog.example.test',
    secrets: { key: 'catalog-api-key' },
    headers: { 'X-API-Key': { '@path': '/secrets/key' } }
  }
}])
const productPorts = {
  color: { kind: 'Value', required: true, schema: { type: 'string', enum: ['red', 'blue'] } }
} as const
const execute = createServerExecutor({
  registry: privateRegistry,
  datasources: { catalog: {
    '/products': { ports: productPorts, select: publicProducts },
    '/categories': { select: publicCategories }
  } },
  authorize: canRead,
  http: { authorize: allowDestination, resolveSecret, maxResponseBodyBytes: 1048576 },
  requestTimeoutMs: 5000
})
// 호스트가 GET /data/catalog/products?color=red를 검증하고 파싱한 결과
const { id, tenantId, role } = session.user
const caller = Object.freeze({ id, tenantId, role })
const result = await execute(
  { datasourceRef: 'catalog', path: '/products', params: { color: 'red' } },
  { caller, signal: request.signal }
)
return Response.json(result, { headers: { 'Cache-Control': 'private, no-store' } })
```

실행기는 `caller` 참조를 유지한다. 호스트는 인증된 세션의 신원과 권한을 호출별로 복사해 호출 시점부터 대기 시간을 포함해 호출이 끝날 때까지 고정한다. 예시는 원시 값만 사용한다. 중첩 객체는 별도 복사와 불변 처리가 필요하다.

같은 ID라도 서버 실행기는 생성 시 서버의 `registry.get('Datasource', 'catalog')`에서만 원본을 가져온다. 브라우저에서 `https://app.example.test/data/catalog`를 등록했다면 기존 Query의 `GET /products`가 호스트에 도달한다. 호스트가 제공하는 `resolveSecret(reference, { caller, destination, signal })`은 승인된 목적지와 호출자에 대해 비밀 사용 권한을 확인하고 거부 시 예외를 던진다. 해당 요청은 전송되지 않는다.

호스트는 라우팅과 인증 후 중복 키, 모호한 인코딩, 비정규 경로, 과도한 입력, GET 이외 메서드와 본문을 거절한다. 들어온 자격 증명은 전달하지 않는다. 성공과 오류 모두 공유 캐시에 저장되지 않도록 설정하고 오류는 내부 주소와 비밀을 제거한다. 호스트는 호출자의 행·필드 권한, 속도 및 전체 동시성 제한을 책임진다. 기존 특권 v1 릴레이는 교체하거나 서버 자격 증명에서 격리한다. 설정 변경은 실행기를 교체하고 긴급 철회에는 진행 중 호출을 취소한다.

### 서버 실행기별 동시 실행 제한

`createServerExecutor`의 `concurrency: { maxActive: 2, maxQueued: 2 }`는 한 인스턴스의 모든 작업과 호출자를 합산해 두 건을 실행하고 두 건까지 대기시킨다. 생략하거나 `undefined`를 전달하면 기존 병렬 실행을 유지한다. 두 값은 생성 시 함께 지정한다. `maxActive`는 양의 안전 정수, `maxQueued`는 0 이상의 안전 정수다. 잘못된 설정은 `INVALID_DEFINITION`으로 거절한다. 대기 상한 0은 빈 실행 자리가 없으면 바로 거절한다는 뜻이다.

요청을 복사하고 검증한 뒤 취소와 기한을 확인하고 대기열에 도착한 순서로 실행 자리를 배정한다. 예약된 자리도 실행 수에 포함한다. 한 자리는 작업 승인, 목적지 검사, Secret 조회, Login, 데이터 요청과 결과 검증을 포함한다. 포화 시 이 단계들을 시작하지 않고 `QUEUE_FULL`과 고정 메시지 `Server execution queue is full`로 거절한다. 외부 콜백의 예외로 이 코드를 생성할 수 없다. 작업 승인 전이므로 유효하지만 권한이 없는 요청도 대기하거나 포화로 거절될 수 있다. 경로·입력의 유효성이 비공개라면 접근 권한을 먼저 검사하거나 미등록·권한 거부·포화의 외부 응답을 통일한다. 응답 시간까지 같아지지는 않는다.

`requestTimeoutMs`는 입력 준비부터 대기와 결과 검증까지 하나의 기한이다. 대기 중 취소나 만료를 감지하면 즉시 대기 자리를 비우고 이후 실행하지 않는다. 타이머가 지연되면 만료 감지 전까지 대기 건수에 포함될 수 있다. 자리 인계 후에도 승인 직전에 다시 검사한다. 처음 확정한 종료 원인을 유지한다. 최상위 호출은 종료 시 확보한 자리를 정확히 한 번 반환한다. 비동기 콜백의 늦은 완료를 기다리지 않으며 동기 작업을 선점하지 않는다.

호스트는 인스턴스를 공유하고 같은 실행기의 콜백에서 해당 실행기를 다시 호출해 완료를 기다리는 순환을 피한다. 하위 작업에 취소 신호를 전달한다. 교체 전후 인스턴스는 각자 제한하므로 필요하면 기존 작업을 먼저 종료한다. 취소에 응답하지 않는 전송의 실제 연결 수와 서비스 전체 상한은 호스트에서 관리한다.
