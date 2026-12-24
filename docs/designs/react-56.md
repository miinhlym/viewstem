# React에서 Viewstem 대시보드와 앱 컴포넌트를 함께 쓰기

이슈 #56 · 설계 제안 · 기준 9025446 · 아직 출시된 API가 아니다.

## 문제와 목표

React 앱은 오늘도 DOM 요소에 View를 붙일 수 있다. 그러나 앱마다 화면 전환 중의 준비 취소, 기존 View의 소유권, React 차트의 입력과 이벤트, 슬롯 정리를 직접 연결해야 한다. 공식 패키지의 가치는 이 코드를 한 번 검증해 공유하는 데 있다. 첫 출시는 배포 파일을 설치한 예제 앱이 아래 검사를 통과한 뒤 결정한다.

성공 시 앱은 한 Registry에 기본 UI와 차트를 등록한다. 기간 필터를 바꾸면 State에서 계산한 Derived가 차트 입력을 바꾸고, 점을 선택하면 기존 View의 Action이 한 번 실행된다. 앱의 테마가 바뀌면 차트도 갱신된다. 같은 JSON을 DOM과 Svelte에서 계속 쓸 수 있다. 각 환경에는 해당 구현이 등록되어야 한다.

첫 범위는 React와 React DOM의 동일한 19.x 버전 조합(각 peer ^19.0.0), 브라우저의 연결된 HTML 요소, TypeScript와 ESM이다. 서버에서는 동일한 빈 표시 대상과 준비 화면만 출력한다. View 실행, 데이터 요청, 포털 생성은 클라이언트 커밋 이후에만 시작한다. View 내용의 SSR, 기존 View DOM 수화, React Native, 독립 React 루트 제공, 임의 JSX의 JSON 직렬화는 제외한다.

## 현재 계약과 제안 경계

[브라우저 명세](../spec/12-resource-sets-browser.md)에서 Core는 View, State, Action과 적용 세대를 소유하고 표시 연결마다 완료와 실패를 관찰한다. [Core 렌더러](../../packages/core/src/renderer.mjs)는 대상 중복을 거부하고 정리가 끝나야 잠금을 푼다. [DOM 연결](../../packages/dom/src/connection.ts)은 한 노드의 비동기 완료를 기다린 뒤 제공된 슬롯에 자식을 배치한다. [연결자 계약](../../packages/dom/src/connector.ts)은 입력, 취소, 이벤트, 슬롯, 정리 훅을 제공한다. 기본 UI는 DOM 연결자로 계속 실행한다.

Core에 생성형과 연결형의 종료 통지와 정리 오류 수집을, DOM에 후속 렌더 대기·실패 보존·명시적 재시도를 추가한다. 둘 다 선택 기능이며 대상 잠금과 기존 연결자의 완료 동작은 유지한다. React 의존성은 어댑터에 둔다.

DOM은 노드의 순서와 범위를 관리하고 React는 각 차트의 전용 div 안에 포털로 그린다. 차트 호스트와 슬롯 div는 flex/grid의 직접 자식이 될 수 있다. 슬롯 div 안은 Viewstem 자식 전용이다.

표시 대상·차트 호스트·슬롯 div의 직접 부모는 HTML의 div, section, article, main, aside, header, footer, nav, figure, form, fieldset, li, td, th만 지원한다. JSX 배치는 앱이 책임진다. 연결자가 만드는 호스트는 삽입 전에 검사하며, 허용되지 않은 위치에서는 해당 노드만 실패하고 한 번 진단한다.

포털은 ViewstemView 위 Provider의 값을 받는다. 슬롯 속 다른 React 노드는 별도 포털이므로 차트 내부 Provider의 값은 받지 않는다. DOM과 Svelte에는 React Context를 전달하지 않는다. React 이벤트는 포털을 만든 트리로 전파된다. Viewstem 이벤트는 명시적인 emit만 사용한다. 같은 View를 서로 다른 Provider 아래에 붙이면 입력을 공유하고 테마와 렌더 결과는 독립적이다.

## 공개 API 제안

다음 예시는 앱이 준비한 dashboard, chartContract, SalesChart를 사용한다. dashboard는 chartContract.id를 참조하고 선택 이벤트에 Action을 바인딩한다. UI의 browser 진입점에 CSS가 포함된다. 별도로 관리하는 앱은 [UI 설치 안내](../../packages/ui/README.ko.md)에 따라 `@viewstem/ui/styles.css`를 불러온다.

~~~tsx
import { defineResourceSet } from '@viewstem/core'
import { ui } from '@viewstem/ui'
import { ViewstemView, reactComponent } from '@viewstem/react'

const charts = defineResourceSet({
  id: 'charts', version: '1',
  components: [reactComponent(chartContract, SalesChart)]
})
const sets = [ui, charts] as const
export function Dashboard() {
  return <ViewstemView source={dashboard} resourceSets={sets}
    pending={<p>준비 중</p>} renderError={e => <p>{e.code}</p>} />
}
~~~

- 생성형은 `source: ViewSource`만 필수다. [ViewOptions](../../packages/core/src/index.d.ts)의 `inputs`와 `url`, `resourceSets?: readonly ResourceSet[]`는 선택이다. `resourceSets`만 기본값이 `[]`이다. 앱이 지정하지 않은 `inputs`와 `url`만 어댑터가 생략한다. 어댑터가 기본으로 등록하는 UI는 없다. 앱이 ui를 직접 등록하거나 ui에 의존하는 리소스 셋을 등록하면 UI를 쓸 수 있다. 누락된 리소스는 기존 Core의 준비·노드 오류 규칙을 따른다. 전용 Runtime을 만들고 셋을 순서대로 등록한다. 별도 HTTP 정책이나 공유 Registry가 필요하면 앱이 Runtime에서 View를 준비해 연결형을 쓴다.
- 연결형은 `view: View`가 필수이며 공통 선택 속성을 함께 쓸 수 있다. 생성형 전용 속성과 섞거나 양쪽 모두 없으면 타입 오류이며 JS에서는 INVALID_DEFINITION으로 준비 실패한다. 앱은 View와 그 Runtime을 소유한다. 화면을 닫아도 다른 연결과 State가 남는다.
- 공통 선택 속성은 `pending: ReactNode`, `renderError: (error: PublicError) => ReactNode`, `onReady: (view: View) => void`, `onError: (diagnostic: RendererDiagnostic) => void`, `ref: Ref<ViewstemHandle>`, `connectors: readonly ComponentConnector[]`이다. 준비 중과 준비 실패의 기본 화면은 비어 있다. 연결이 준비되면 활성 연결마다 한 번 onReady를 호출한다. 준비 화면 제거는 아래 표시 대기로 확인한다. 이후 노드 실패는 onError에 보고하며 화면 전체를 교체하지 않는다.
- 생성형의 View는 세션이 소유한다. onReady가 넘긴 View에서 앱이 직접 dispose()를 호출해도 해당 세션은 종료된다. Core가 스스로 View를 닫아도 같은 절차를 따른다. 화면은 빈 상태가 되며 같은 설정으로 다시 렌더해도 되살리지 않는다. 새 생성 설정이나 key 변경으로만 재시작한다.

설정을 바꾸면 이전 연결을 정리한 뒤 새로 시작한다. source, view, inputs, url은 참조 또는 값이 바뀌면 교체로 본다. 리소스 셋과 추가 연결자는 원소와 순서가 같으면 새 배열도 허용한다. 콜백이나 준비 화면만 바꾸면 연결은 유지한다.

### 차트와 슬롯

- `reactComponent<C extends ComponentContract>(contract: C, component: ComponentType<ReactComponentProps<NoInfer<C>>>): ComponentBinding`은 connectorId 'react'인 바인딩을 반환한다. 함수와 클래스 컴포넌트를 받는다. 타입상 허용되더라도 memo나 lazy 객체를 직접 넘기면 reactComponent 호출 시 동기적으로 INVALID_DEFINITION을 던진다. 함수 컴포넌트로 감싸서 전달한다. `ReactComponentProps<C>`는 읽기 전용 `inputs: ComponentInputs<C>`, `pending: boolean`, `emit(event: string, payload: unknown): Promise<unknown>`를 갖는다. 이벤트 이름과 값은 Core가 실행 시 검증한다. 최초 준비 전에는 컴포넌트를 만들지 않는다. 이후 대기에는 직전 입력을 유지하고 pending을 켠다.
- 차트는 내부에 `<ViewstemSlot name="legend" />`를 렌더한다. 슬롯 배치를 확정할 때 한 포털 안에서 이름마다 한 위치만 허용한다. 확정 전에 사라진 일시적 중복은 허용한다. 다른 포털은 같은 이름을 쓸 수 있다. 미선언 이름과 중복 위치는 해당 포털의 렌더 오류다. 포털 밖에서 쓰면 렌더 중 React 오류를 던진다. 가장 가까운 앱 오류 경계가 처리하며 Viewstem 진단은 발생하지 않는다. 슬롯 제거 시 표시 자식만 정리한다. 다른 요소로 옮기면 자식 React 지역 상태는 초기화될 수 있다. 같은 호스트에서 순서만 바뀌면 기존 노드 수명에 따른다.

### 표시 대기와 재시도

- ViewstemHandle은 `whenRendered(): Promise<void>`와 `whenSettled(application: ViewApplication): Promise<InitialReport>`를 제공한다. 두 메서드 모두 첫 성공 전에 해당 연결의 준비 화면(pending)이 제거된 React 커밋을 기다린다. onReady는 연결 준비 시점에 호출한다. 전자는 준비와 현재 표시의 커밋 및 슬롯 처리를 기다린다. 후자는 [해당 적용의 실행 가능한 최초 Query와 DOM 반영](../spec/07-host-integration.md#최소-sdk와-적용-완료)을 기다린다. 결과의 queryErrors에서 개별 Query 오류를 확인한다. 외부 입력이나 실행 조건을 기다리는 Query는 완료를 막지 않는다. 준비 실패는 원래 공개 오류, 해제는 CANCELLED다. Suspense가 빈 대체 화면을 커밋해도 그 회차는 슬롯 정리 뒤 완료된다. 실제 차트가 나타나면서 슬롯을 제공하면 별도 표시 작업이 시작된다. 화면 페인트나 모든 후속 데이터 요청을 보증하지 않는다. 생성 직후 첫 적용이 유지되는 동안에만 `await handle.whenSettled(view.initial)`을 쓴다. 이미 갱신한 외부 View는 앱이 보관한 최신 적용을 전달한다. 최초 적용이 교체됐다면 예전 토큰은 CANCELLED가 될 수 있다. 현재 화면만 기다릴 때는 `await handle.whenRendered()`를 쓴다.
- `handle.retryFailed(): Promise<void>`는 현재 표시에서 실패가 확정된 React 컴포넌트 중 입력이 준비된 대상을 한 번 다시 그린다. 잘못된 테마를 복구한 뒤 앱이 명시적으로 호출한다. View와 필터 State, 정상 차트의 지역 상태는 유지한다. 다른 표시에는 영향을 주지 않는다. 준비 실패나 Query 재요청에는 사용하지 않는다. 연결 후 대상이 없으면 재조정 없이 성공한다. 한 건 이상 재시도하면 해당 표시 전체에 미해소 오류가 없는 경우 값 없이 성공한다. 대상 차트가 모두 복구돼도 같은 화면에 다른 연결자의 미해소 오류가 남아 있으면 거절한다. 정상 형제는 이 요청 때문에 다시 그리지 않는다.

### 필터를 유지하며 입력 바꾸기

생성형에서 `inputs` 객체의 참조를 교체하면 이전 View를 닫고 새로 만든다. 같은 내용의 객체를 매 렌더마다 만들면 필터도 매번 초기화된다. 앱이 화면 초기화를 원할 때만 생성 설정을 교체한다. 필터를 유지하려면 설정을 고정하고 onReady로 받은 View에서 다음처럼 입력 전체를 갱신한다. 연결형에서는 앱이 이미 소유한 View에 같은 방법을 쓴다.

~~~ts
const application = await view.setInputs(nextInputs)
const report = await handle.whenSettled(application)
~~~

위 예시는 같은 View가 계속 연결돼 있다고 가정한다. State를 소유한 View나 컴포넌트의 수명, 노드 ID, 연결한 정의와 반복 키 경로가 같아야 상태가 유지된다. 예를 들어 반복 항목의 키를 바꾸면 노드 ID가 같아도 새 항목의 초기 상태로 시작한다. 대기 중 새 적용이 확정되면 이전 대기는 취소된다. 외부 View에 연결하기 전에 앱이 갱신했다면 application을 보관하고 연결 후 그 토큰으로 대기한다.

## 표시 수명과 오류 처리

DOM과 React 연결자를 기본 제공한다. 두 모드 모두 Svelte 등 추가 연결자를 받을 수 있다. 기본 ID를 포함한 중복 ID는 준비 실패다. 연결자가 없는 노드는 기존 DOM 오류로 격리한다. 앱과 차트 패키지는 Core와 React 어댑터 사본을 공유한다. 앱의 Context에 접근할 수 있으므로 [신뢰한 구현](../spec/12-resource-sets-browser.md)만 등록한다.

표시 연결마다 활성 포털을 `Map`으로 관리한다. 각 차트가 변경되면 해당 항목을 갱신하고, 예약한 마이크로태스크가 실행될 때까지 모인 변경을 하나의 목록 스냅샷으로 만들어 구독자에게 한 번 알린다. 같은 투영이라도 비동기 작업이 끝나는 시점에 따라 여러 배치가 생길 수 있다.

이전 구현은 차트마다 목록을 복사해 활성 차트 N개를 모두 갱신할 때 목록 처리에 O(N²)이 들었다. 현재는 한 배치에서 목록을 한 번 복사하므로 스냅샷 생성 비용은 O(N)이다. 차트 하나만 바뀌어도 전체 활성 목록을 복사한다. 같은 투영의 슬롯 변경으로 갱신하는 자식의 범위는 [슬롯 변경의 영향 범위](#슬롯-변경의-영향-범위)를 따른다.

준비 실패 시 오류 화면을 유지한다. 같은 속성으로 다시 렌더해도 재시작하지 않는다. 재시도하려면 React의 `key`를 바꾸거나 생성 설정을 교체한다. 정상 취소는 오류를 표시하지 않는다. 외부 View를 앱이 먼저 닫으면 표시를 비우고 기존 핸들의 대기는 CANCELLED로 끝낸다. 새 View를 전달하면 다시 연결한다.

표시를 교체하거나 해제할 때는 모든 연결자에서 새 Action을 시작할 권한을 즉시 철회한다. 슬롯 제거나 설정 교체 시 차트 정리 중 발생하는 예외는 기존 포털의 오류 경계에서 처리한다. 표시 전체를 언마운트할 때는 앱의 상위 오류 경계가 필요하다. 외부 View에서 이미 시작한 Action은 표시를 해제해도 계속 실행된다. 폐기된 차트의 `emit`을 기다리면 `CANCELLED`로 거절되며, `void emit(...)`으로 호출해도 취소가 브라우저의 미처리 거절로 전파되지 않는다.

준비 중 해제하거나 StrictMode에서 다시 연결해도 폐기된 연결은 화면을 바꾸거나 onReady를 호출할 수 없다. 정리 하나가 실패해도 나머지를 계속 정리한다. 실패한 자원마다 해당 연결의 마지막 onError에 한 번씩 보고한다. 새 연결에는 이전 오류를 보내지 않는다.

### 슬롯 변경의 영향 범위

투영은 Core가 표시 연결에 보내는 화면 스냅샷이다. 한 적용 안에서도 State 변경이나 Query 완료로 새 투영이 생길 수 있다. React의 테마 변경만으로는 Core 투영이 바뀌지 않는다. [적용과 투영의 대기 규칙](../spec/12-resource-sets-browser.md)을 따른다.

같은 View 투영에서 슬롯이 늦게 나타나거나 이동·교체·철회되면 **변경된 슬롯의 이전 자식과 새 자식만** 처리한다. 최초 제공과 재시도에도 같은 원칙을 적용한다. 무관한 형제에게 추가 갱신이나 완료 대기를 요청하지 않는다. 새 Core 투영이 도착하면 그 투영의 갱신 규칙을 따른다.

- 예를 들어 A의 Suspense가 풀려 범례 슬롯이 생기면 A의 범례만 연결한다. 이미 완료된 B가 다음 갱신에서 멈추도록 설정돼 있어도 이번 배치는 끝나야 한다.
- 입력 대기 중에는 같은 위치의 자식을 유지한다. 하위 슬롯이 사라지면 조상의 입력을 기다리지 않고 정리한다. 위치가 바뀌면 이전 자식의 정리를 끝내고 필요한 입력이 준비된 뒤 최신 위치에만 연결한다.
- 변경을 관찰한 뒤 호출한 `whenRendered()`는 해당 커밋과 슬롯 정리·배치를 기다린다. 이미 진행 중인 작업과 같은 표시의 미해소 오류는 여전히 결과에 포함한다. 아직 관찰하지 않은 React 효과는 기다리지 않는다.

### 렌더 실패와 입력 오류가 이어질 때

차트 오류나 슬롯 중복은 해당 포털과 종속 자식에 한정한다. 실패를 감지하면 즉시 그 인스턴스의 이벤트를 차단한다. 대기 중이거나 폐기된 차트도 새 Action을 시작할 수 없다. 이전 인스턴스의 emit은 복구 후에도 CANCELLED로 거절한다. 이미 시작한 Action은 되돌리지 않는다.

**같은 노드가 입력 A로 렌더에 실패한 뒤 입력 자체에 오류가 생기면 입력 오류를 우선 표시한다.** 기존 렌더 실패와 마지막으로 전달한 준비된 입력 A는 보존한다. 입력 대기나 오류를 새 입력으로 간주하지 않는다.

| 이후 상태 | 표시와 대기 결과 |
| --- | --- |
| 입력 대기 중 | 차트를 다시 만들지 않는다. 기존 렌더 실패가 남아 있어 현재 표시 대기는 거절된다. |
| 입력 오류 | 입력 오류를 현재 실패로 보고한다. 기존 렌더 실패를 다시 진단하지 않고 명시적 재시도 대상에서도 제외한다. |
| 같은 A가 다시 준비됨 | 자동 재시도 없이 원래 렌더 실패로 대기를 거절한다. 앱이 `retryFailed()`로 복구할 수 있다. |
| 다른 B가 준비됨 | 한 번 자동 재시도한다. 성공하면 이 노드의 실패를 해소하고, 다시 실패하면 새 실패를 보고한다. |
| 노드 교체 또는 제거 | 이전 실패를 폐기한다. 새 노드는 독립적으로 시작한다. |

값은 [Core의 변경 동등성](../spec/10-value-contracts.md)을 따르고 State·Query는 연결 대상이 바뀌면 새 입력으로 본다. 같은 핸들의 내부 값 변경은 정상 차트에 전달하되 실패한 차트를 자동 재시도하지 않는다. 테마만 되돌린 경우에도 명시적으로 재시도한다. 동시 재시도는 한 번으로 합치고 적용 교체나 종료 시 취소한다.

실패는 원인별로 한 번 진단한다. 투영이 바뀌어 이전 대기가 취소돼도 같은 노드와 입력의 미해소 실패는 다음 표시 대기에 반영한다. 이미 끝난 대기는 바뀌지 않는다. 예를 들어 최초 표시 성공 후 테마 오류가 나면 `whenRendered()`는 복구 전까지 거절되지만 같은 연결과 적용의 `whenSettled(application)`는 최초 성공 보고를 반환한다. 최초 성공 전에는 미해소 오류로 거절될 수 있다. 연결 해제 후에는 CANCELLED가 우선한다.

## 대안과 선택

DOM 래퍼만 제공하면 기존 차트를 재사용하려는 앱마다 연결자를 다시 작성한다. 노드별 createRoot는 독립 실행에 유리하지만 앱 Provider 전달을 수동으로 복제해야 한다. 모든 노드를 React가 다시 해석하면 기존 DOM 슬롯과 실패 처리 규칙을 이중 관리한다. 그래서 포털과 기존 브라우저 렌더러를 조합한다. React 없이 설치하는 소비자에는 React 의존성이 생기지 않는다.

## 검증과 출시 조건

1. 공통 계층 공개 전에 React 후보 패키지를 설치한 앱으로 React 19.0과 최신 안정 19.x를 검증한다. DOM·Svelte·React에서 같은 정의를 실행하고 한 화면에서 필터 변경, 차트 선택, 테마 전파와 독립적인 표시 해제를 확인한다. 기존 연결자와 React 미설치 소비자의 동작을 유지한다.
2. 두 모드에서 준비 취소, 중복 해제, 정리 실패, 슬롯 변경과 위 오류 전환을 검증한다. 특히 늦은 슬롯 제공으로 형제 갱신이 생기지 않는지, 입력 오류 뒤 A와 B의 재시도 횟수가 각각 0회와 1회인지 확인한다.
3. 공통 패키지를 먼저 출시하고 검증한 Core·DOM 버전에 맞춰 React 패키지를 출시한다. 각 단계에서 [저장소 검증](../verification.md)과 양 언어 Examples·Playground 확인을 통과해야 한다. [게시 절차](../releasing.md)에 따라 공개 패키지와 소스 일치를 확인한 뒤 사이트를 전환한다.

## 결정 이력

설계 검토 후 일반 슬롯 변경도 해당 분기에 한정하고, 입력 오류가 해소된 뒤에는 마지막으로 전달한 준비된 입력과 비교해 복구 여부를 정했다. 내부 자료구조·호출 순서·파일 배치는 구현 단계에서 결정한다.
