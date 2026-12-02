# MERGE-75 — PR-270 (겉감 혼용률 일괄 채우기 확장, 화면 편) 머지 결과

- 머지: `feat/outer-fabric-composition-fill-multi-ui` → `main`, fast-forward (`bb1bc90..8106e76`). 머지 커밋 없음.
- 커밋: `8106e76` feat(PR-270). 이 브랜치는 `origin/main`(bb1bc90) 바로 위 1커밋이라 Gate B 의 main merge 는 필요 없었다(이미 포함, 이후 main 에 추가된 커밋 없음).
- 성격: 프런트만. 서버 코드·마이그레이션·package.json·lock·`.env*` 변경 없음. 새 의존성 없음, Gemini 호출 없음. Render 영향 없음(프런트는 Cloudflare Pages 가 별도 배포).
- 원격 push 시 "저장소 이동" 안내(`Klompfe/ASO-SCM-PJT`)가 출력됐다. 지시대로 원격 주소는 바꾸지 않았다.

## 변경 파일 (4개, +906 / −11)

| 파일 | 내용 |
|---|---|
| `frontend-app/src/utils/outerFabricCompositionFill.ts` | 다중 줄 해석·적격 판정·성공 판정(`updatedBomItemIds`)·문구 상수 |
| `frontend-app/src/components/OuterFabricCompositionFillPanel.tsx` | 줄별 표, 확인 패널 추가 문장, 배지, 큐에 점검 때 `fillCount` 전달 |
| `frontend-app/src/utils/outerFabricCompositionFillMulti.test.ts` | 신규(순수 함수·계약 테스트) |
| `frontend-app/src/components/OuterFabricCompositionFillMulti.test.tsx` | 신규(정적 렌더) |

`git diff --stat` 과 `--ignore-all-space --stat` 비교: 줄바꿈만 바뀐 파일 없음(4개 파일 모두 CR 0개). 차이 1줄은 아래 "알려진 사소한 사항" 의 공백 1칸.

## 테스트·빌드 (대문자 `C:\dev\backend-api`)

| | 병합 직전 `origin/main`(bb1bc90) 직접 측정 | 이 PR 추가분 | 하한 | 최종(8106e76) |
|---|---|---|---|---|
| 프런트 vitest | 1263 (110 파일) | +57 | 1320 | **1320 (112 파일) 통과** |
| 백엔드 jest | 1989 (103 스위트) | +0 | 1989 | **1989 통과** |
| e2e (`--maxWorkers=2`) | 727 (92 스위트) | +0 | 727 | **727 통과** (`=1` 재실행 불필요) |

- e2e 92개 파일 전부 `process.env.DB_TYPE = 'sqlite'` 설정을 확인한 뒤 실행(운영 DB 접속 없음). 서버 기동·`.env` DB 접근 없음.
- 프런트 `tsc -b` 오류 0, `vite build` 성공(청크 크기 경고만).
- **백엔드 `npm run build`**: `nest build` 가 오류 없이 끝났지만 이 PC 의 반복 현상대로 `dist` 폴더를 만들지 않았다. 그래서 **`npx tsc --noEmit -p tsconfig.build.json` 오류 0** 으로 갈음했다(산출물 생성은 확인하지 못함). 서버 코드 변경이 없는 PR 이다.
- 기존 테스트 삭제·수정 0줄(추가만), skip·only 추가 0건. 기존 12종 사유 대조 테스트·PR-237/250/251/256/259/265/266 관련 기존 테스트는 수정 없이 통과.

## 다중 줄 해석 분기와 적격 조건

- 분기: `interpretFillCheckResponse` 에서 `res.matchMode === 'multi'` 일 때만 `interpretMultiCheck` 로 간다. `matchMode` 없음/`'single'` 은 그 아래 **기존 코드 그대로**.
- 기존 줄 중 바뀐 것(추가 외): ① `isObject` 줄의 공백 1칸(`=(`; 기능 무관) ② `parseInfo` 마지막 return 을 `out` 객체로 바꿈(`pairChecks` 는 있을 때만 덧붙임) ③ `interpretFillRunResponse` 시그니처에 선택 인자 `expectedFillCount` ④ 성공 분기에 다중 판정 삽입(인자 없고 `matchMode` 없는 응답은 이전과 동일하게 `filled`) ⑤ `rejected` 반환에 다중일 때만 `multi:true` 추가 ⑥ `runFillQueue` 호출에 선택 인자 ⑦ `describeFillRun` 의 두 분기 ⑧ 패널의 배지 줄·확인 패널 값 줄(1줄 경로 표현은 else 분기에 그대로) ⑨ `FILL_INTRO_TEXT`.
- 선택 가능(`eligible`) 조건 — 전부 만족해야 한다. 아니면 "확인 필요(`needsCheck`)":
  - 공통: `styleNo` 일치, `applied===false`, `eligible` 은 boolean, `multi.existingCount/incomingCount` 는 0 이상 정수.
  - `res.eligible===true`, `reason` 없음, `info` 있음, 최상위 `targetBomItemId`·`outerRowIndex`·`incomingComposition` 없음(모순).
  - `rows` 는 배열, 길이 1~8, 길이 = `existingCount` = `incomingCount`; `bomItemId`·`incomingIndex` 중복 없음; 보낸 요청에 없는 행을 가리키면 거부; 양쪽 색상 문자열, `matchBasis` 는 `exact|abbr`, `specCheck`·`consumptionCheck` 형식, `status` 는 5종 중 하나.
  - `fill` 줄은 채울 값이 보낸 엑셀 줄에서 나온 것인지 PR-266 과 같은 검사(`verifyFillValue`); 기존 값 줄·해석 불가 줄은 원문이 보낸 값과 일치해야 함.
  - `status==='fill'` 이 1줄 이상, 서버 `fillCount` 가 있으면 그 줄 수와 같아야 함.
  - 선택 헬퍼 `isSelectable` 은 변경 없음(`status==='eligible'` 만 선택) — 다중 줄에서 `eligible` 상태가 되는 경로는 위 분기 하나뿐.

## 상태·줄 상태 매핑

| 응답 | 화면 상태 |
|---|---|
| multi, eligible, 위 조건 충족 | 채울 수 있음(줄별 N줄) — 선택 가능 |
| multi, 사유 `OUTER_ROWS_TOO_MANY` · `OUTER_ROW_COUNT_MISMATCH` · `OUTER_COLOR_NO_MATCH` · `OUTER_COLOR_AMBIGUOUS` | 채울 수 없음 |
| multi, `FILE_MISMATCH` (info 있음) | 다른 파일로 보임 |
| multi, `CONFLICT_DIFFERENT` / `ALREADY_FILLED_SAME` / `NO_INCOMING_COMPOSITION` / `COMPOSITION_UNRECOGNIZED` (rows 검증 통과, `fill` 줄 없음, 해당 사유 줄 존재) | 기존 `FILL_REASON_TO_STATUS` 대로(다른 값 있음 / 이미 채워짐 / 채울 수 없음 / 약어 해석 불가) |
| 그 밖·형식 이상·알 수 없는 상태 | 확인 필요 |

줄 상태(`FILL_MULTI_ROW_STATUS_LABEL`): `fill`→채움, `ALREADY_FILLED_SAME`→이미 같은 값(그대로 둠), `CONFLICT_DIFFERENT`→다른 값 있음(기존 값 유지), `NO_INCOMING_COMPOSITION`→엑셀에 혼용률 없음(건너뜀), `COMPOSITION_UNRECOGNIZED`→약어 해석 불가(건너뜀).

## 성공 판정과 실행 큐

- 성공 = `applied===true && eligible===true`. 점검 때 다중 줄이었던 스타일(`expectedFillCount` 있음)은 추가로 `matchMode==='multi'` 이고 `updatedBomItemIds` 가 **중복 없는 id 배열이며 길이가 점검 때의 `fillCount` 와 같을 때만** 성공(`성공(N줄 채움)`). 아니면 성공으로 세지 않고 `LINES_MISMATCH`("확인 필요 — …")로 표시한다. 점검이 다중인데 응답이 단일 형태여도 같은 처리.
- 실행 시점 다중 사유 거부는 `rejected`(쓰지 않음)로 처리. `CHANGED_DURING_RUN` 은 `multi:true` 일 때 "전체 취소됨" 문구.
- 큐(순차 한 번에 하나, 실패 격리, 5xx 연속 2회 중단, 401 즉시 중단, 성공 재전송 차단, 실행 중 잠금)는 PR-265 와 같고 이번 diff 에서 큐 코드가 바뀐 곳은 `expectedFillCount` 선택 인자 추가뿐. 누적 성공 수 불변. 단일 줄 스타일은 인자가 `undefined` 라 이전 판정 그대로.

## 서버 필드 일치 (서버 파일을 직접 읽어 대조)

| 프런트가 읽는 필드 | 서버 정의 위치 | 일치 |
|---|---|---|
| `matchMode:'multi'` | `FillJudgement.matchMode` (`outer-fabric-composition-fill.util.ts`) | ✔ |
| `multi.existingCount/incomingCount/fillCount/existingColors/incomingColors` | `FillMultiSummary` | ✔ |
| `rows[].bomItemId/incomingIndex/existingColor/incomingColor/matchBasis/status/specCheck/consumptionCheck/existingComposition/sourceComposition/expansionDetail/incomingComposition` | `FillMultiRow` | ✔ |
| `info.pairChecks[].bomItemId/incomingIndex/spec/consumption` | `FillInfo.pairChecks` | ✔ |
| `updatedBomItemIds` | `OuterFabricCompositionFillResponse` (`mapping-commit.service.ts`) — 성공 응답에만 | ✔ |
| 사유 4종 / 줄 상태 5종 | `OuterFabricMultiFillReason` / `FillMultiRowStatus` | ✔ (계약 테스트가 서버 파일을 `?raw` 로 읽어 대조) |

이중 unwrap 없음(컨트롤러는 서비스 반환값을 그대로 돌려주고, 프런트는 `{data}` 가 이미 벗겨진 본문을 받는다). 서버는 다중 응답에서 최상위 `targetBomItemId`·`outerRowIndex` 를 일부러 비운다 — 프런트는 이 필드가 있으면 모순으로 보아 선택 불가.

## 화면 문구 원문 (이번에 새로 보이는 것 전부)

- 줄 상태: 위 "줄 상태" 5종 + 완료 후 `채움 완료`. 짝 근거: `색상 일치`, `약자 일치`. 규격·요척: `규격 일치|다름|비교 안 함 · 요척 일치|다름|비교 안 함`.
- 배지: `채울 수 있음(줄별 N줄)`.
- 표 머리: `엑셀 색상` / `시스템 행` / `짝 근거` / `규격·요척` / `채울 값 · 결과`. 셀: `엑셀 행 #n: 자재명`, `BOM 행 #id · 색상 xxx`, `엑셀 원문`, `→ 채울 값(풀이)`, `채울 값`, `저장된 값`, `기존 값`, `엑셀 값`, `사유: …`. 짝별 목록: `BOM 행 #id ↔ 엑셀 행 #n: 규격 … · 요척 …`.
- 색상 목록 제목: `색상 목록(짝이 안 되는 원인 확인용)` — 내용은 `시스템 겉감: BOM 행 #id 색상 / …`, `엑셀 겉감: 엑셀 행 #n 색상 / …`(색상 없으면 `(색상 없음)`).
- 거부 사유 4종:
  - `OUTER_ROWS_TOO_MANY`: 겉감이 8줄을 넘어 채울 수 없습니다.
  - `OUTER_ROW_COUNT_MISMATCH`: 시스템 겉감과 엑셀 겉감의 줄 수가 달라 채울 수 없습니다. (숫자가 있으면: 시스템 겉감 N줄, 엑셀 겉감 M줄로 줄 수가 달라 채울 수 없습니다)
  - `OUTER_COLOR_NO_MATCH`: 색상으로 줄을 짝지을 수 없습니다. 직접 입력해 주세요.
  - `OUTER_COLOR_AMBIGUOUS`: 같은 색상이 겹치거나 짝이 여러 가지로 나와 채울 수 없습니다. 직접 입력해 주세요.
- 안내문 추가(`FILL_MULTI_INTRO_NOTE`): 겉감이 색상별로 여러 줄이면(8줄까지) 엑셀의 색상과 시스템의 색상으로 줄을 짝지어, 줄마다 비어 있는 혼용률 칸만 채웁니다. 짝이 하나로 정해지지 않으면 채우지 않습니다.
- 확인 패널 추가(다중 줄 스타일이 선택에 있을 때만, `FILL_MULTI_CONFIRM_NOTE`): 색상별 겉감 줄은 위 표의 짝대로 줄마다 혼용률 칸만 채웁니다. 이미 값이 있는 줄·엑셀에 혼용률이 없는 줄은 바뀌지 않습니다. 한 줄이라도 실행 중 값이 바뀌면 그 스타일은 전부 취소됩니다. 처음에는 1개 스타일만 선택해 결과를 확인하세요.
  - 1줄 경로 문구(`buildFillConfirmMessage`)는 그대로. 선택 0개면 확인 패널·실행이 나오지 않는다(`selectedCount > 0` 조건, 기존).
  - 스타일별 목록: 단일은 `스타일번호 → 값`(기존), 다중은 `엑셀색상 → BOM 행 #id(시스템색상) → 값` 을 `fill` 줄마다.
- 실행 결과: 성공 `성공(N줄 채움)`; 다중 변경 거부 `실행 중 값이 바뀌어 채우지 않았습니다(전체 취소됨). 다시 점검하세요.`; 줄 수 불일치 `확인 필요 — 서버가 쓴 줄 수가 예상과 다릅니다. 이미 일부 또는 전체가 채워졌을 수 있으니 다시 점검하세요.`

### 안내문 `FILL_INTRO_TEXT` 수정

- 전: `엑셀 파일의 겉감 혼용률을, 이미 등록된 스타일의 겉감 행(혼용률이 비어 있는 경우)에만 채웁니다. 이미 값이 있거나 겉감 행이 2줄 이상인 스타일, 다른 파일로 보이는 스타일은 채우지 않습니다. 스타일 정보·자재명·수량·단가 등은 바뀌지 않습니다.`
- 후: `엑셀 파일의 겉감 혼용률을, 이미 등록된 스타일의 겉감 행(혼용률이 비어 있는 경우)에만 채웁니다. 이미 값이 있는 칸과 다른 파일로 보이는 스타일은 채우지 않습니다(겉감이 색상별 여러 줄인 스타일은 아래 안내를 보세요). 스타일 정보·자재명·수량·단가 등은 바뀌지 않습니다.`
- 기존·신규 테스트는 상수 `FILL_INTRO_TEXT` 를 참조(원문 하드코딩 없음). `MULTIPLE_OUTER_FABRIC_ROWS` 사유 문구는 그대로.

## 검토 결과 요약

- 저장소: `localStorage`·`sessionStorage`·`indexedDB` 사용 0(테스트가 소스를 검사). 새 정규식은 `/\s+/g` 1개(자재명 공백 정리)뿐 — 수량자 1개, 인접·중첩 없음. 측정: 5,000자 최악 0.156ms, 50,000자 최악 3.07ms, 5,000→50,000 평균 시간비 8.6(길이비 10).
- 합성 데이터만 사용: 스타일 `SYN-M`·`SYN-1`·`M-1`, 자재명 `OUT-A/B/C`·`LIN`, 색상 `GREY/BLACK/BEIGE`(+약자 `GR/BK/BE`), 혼용 `ZZ 100`·`A/B=1/2`·`Q/P=1/99`·`COTTON 100%`. 깨진 문자 0건.
- 기존 12종 사유 대조 테스트는 수정되지 않았고, 신규 계약 테스트는 서버 파일에서 `OuterFabricMultiFillReason` 4종·`FillMultiRowStatus` 5종을 읽어 대조한다.
- 줄별 표가 보여 주는 정보(엑셀 색상·엑셀 자재명·시스템 BOM 행 번호와 색상·짝 근거·규격 요척·채울 값)로 사용자가 짝이 틀렸는지 알아볼 수 있다(양쪽 색상이 나란히 보임). 값은 서버 문자열 그대로이고 자재명만 공백 정리.

### 알려진 사소한 사항

- `isObject` 선언 줄에 의도하지 않은 공백 1칸 변화(`=(`)가 있다(기능 영향 없음). 다음 프런트 수정 때 정리.

## 알려진 한계 (이번 머지에서 고치지 않음)

1. 서버 응답 `rows` 에 시스템 자재명이 없어 "시스템 행" 칸에는 BOM 행 번호와 색상만 표시(서버 변경은 별도).
2. 색상 표기가 규칙 밖이면 서버가 거부 → 직접 입력 필요.
3. 줄 8개 초과 미지원.
4. 같은 파일 가드가 거부하는 스타일은 여전히 거부.
5. 클릭 동작 자동 테스트 없음(정적 렌더·순수 함수만).
6. 실제 PostgreSQL·실제 엑셀 확인 미실시.
7. 구분 `소재`→`겉감`·자재명·공급업체 칸 정리는 별도 작업.

## 후속 후보

- 서버 응답 `rows` 에 시스템 자재명 추가(서버 변경).
- 구분 `소재`→`겉감`, 자재명(색상명 대신 원단명), 공급업체 칸 정리 계획.
- 약어로 저장된 기존 혼용률 정리.
- `isObject` 공백 정리.

## 배포 후 확인 (사용자용)

Cloudflare Pages Production 의 최신 커밋이 `8106e76` 인지 확인하고, 브라우저에서 Ctrl+Shift+R 로 새로 고친 뒤:

1. 겉감이 색상별 여러 줄인 스타일(3색)의 MATERIAL LIST 엑셀을 업로드 목록에 올린다.
2. "겉감 혼용률 점검"에서 줄별 표("엑셀 색상 → 시스템 행 → 채울 값")를 확인하고 캡처한다(짝이 맞는지 눈으로 확인).
3. 짝이 맞으면 그 스타일 1개만 선택해 실행한다.
4. 자재·BOM 조회에서 각 겉감 줄 혼용률이 채워졌는지, 같은 스타일을 다시 점검하면 "이미 채워짐"인지 확인한다.

## 롤백

fast-forward 라 머지 커밋이 없다. 이 PR 의 커밋 범위(`8106e76`, 1커밋)를 `git revert` 한다. **이미 실행해서 쓰인 혼용률 값은 되돌리지 않는다**(화면 코드만 되돌아간다. 서버 PR-269 는 그대로 남는다).
