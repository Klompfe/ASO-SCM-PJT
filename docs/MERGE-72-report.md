# MERGE-72 결과 — PR-266 (혼용률 약어 풀이 + 겉감 일괄 채우기 적용 + 저장 경로 적용 + 정규식 보강)

작성·보강 세션과 다른 새 세션에서 diff 를 직접 읽고 점검했다. 이 문서의 혼용률 값은 모두 합성 값이다.

## 1. SHA 와 머지

| 항목 | 값 |
|---|---|
| 대상 브랜치 | `feat/composition-abbreviation-expand` |
| PR head | `60dc3f4f128cd00ceb02c363f7fd86924cb268a8` |
| 병합 전 `main` | `a2ba9cdc322918f0081ca468281de1f248de78ab` (브랜치가 전부 포함 — `origin/main` merge 결과 "Already up to date", 그 뒤 main 에 추가된 커밋 없음) |
| 커밋 | `cf1cb88`(기능), `60dc3f4`(정규식 1개 수정·풀이 결과 길이 상한·시간 상한 시험, 변경 파일 2개) |
| 머지 | `git merge --ff-only` → `main` = `60dc3f4`, `git push origin main` 성공 |
| 승인 | 지시서의 `승인: PR-266` |

push 때 GitHub 가 저장소 이동 안내를 보냈다. 원격 주소는 바꾸지 않았다. 마이그레이션·새 의존성·Gemini 호출 코드는 없다.

## 2. 테스트

병합 전 `main`(`a2ba9cd`)을 체크아웃해 직접 측정했고, 하한은 측정값 + 이 PR 추가분이다. 모두 대문자 `C:\dev\backend-api` 에서 실행했다.

| 구분 | main 측정 | 추가분 | 하한 | 최종 결과 |
|---|---|---|---|---|
| 백엔드 jest | 1684 (98 스위트) | +180 | 1864 | 1864 통과 (99 스위트), **3회 연속 모두 통과** |
| 프런트 vitest | 1249 | +12 | 1261 | 1261 통과 (109 파일) |
| e2e `--maxWorkers=2` | 702 (91 스위트) | +9 | 711 | 711 통과 (91 스위트), `=1` 재실행 불필요 |

- 프런트 `tsc -b`, `npm run build`: 통과(청크 500 kB 초과 경고만).
- 백엔드 `npm run build`: **종료 코드 0 이지만 `dist` 에는 `mapping/` 만 생기고 `main.js` 가 없었다**(이 PC 에서 반복된 현상. `deleteOutDir` 와 증분 빌드 정보의 조합이 원인 후보이며 확정하지 않았다). 대신 저장소 밖에 `tsc -p tsconfig.build.json --incremental false` 로 컴파일해 오류 0, JS 384개(spec 제외 `src` TS 384개와 같음), `main.js`·`data-source.js` 생성을 확인했다.
- 테스트 DB: e2e 91개 파일 모두 최상단에서 `DB_TYPE=sqlite` 를 설정한다. 운영 DB 에 대한 서버 기동·스크립트·조회는 하지 않았다.

## 3. 변경 파일 (15개, +923 / -50)

```
A frontend-app/src/components/OuterFabricCompositionFillExpansion.test.tsx
M frontend-app/src/components/OuterFabricCompositionFillPanel.tsx
M frontend-app/src/utils/commitNotices.ts
M frontend-app/src/utils/outerFabricCompositionFill.test.ts
M frontend-app/src/utils/outerFabricCompositionFill.ts
M src/mapping/services/mapping-commit.outer-fabric-composition-fill.spec.ts
M src/mapping/services/mapping-commit.service.ts
A src/mapping/utils/composition-abbreviation.util.spec.ts
A src/mapping/utils/composition-abbreviation.util.ts
M src/mapping/utils/composition-update.util.ts
M src/mapping/utils/outer-fabric-composition-fill.util.spec.ts
M src/mapping/utils/outer-fabric-composition-fill.util.ts
M test/composition-excel-flow.e2e-spec.ts
M test/composition-recognition-flow.e2e-spec.ts
M test/outer-fabric-composition-fill-flow.e2e-spec.ts
```

- 마이그레이션, package.json, lock, `.env*`, 데이터 파일, `vision.service.ts`, 겉감 점검·보충, 작지 비교·저장 화면, `boms.service.ts`, `update-bom-item.dto.ts`, `prompt-reports/`, `CLAUDE.md` 는 변경 없음.
- 공백 무시 diff 와의 차이는 `OuterFabricCompositionFillPanel.tsx` 의 들여쓰기 1줄뿐이다. 줄바꿈만 바뀐 파일은 없다(blob 은 모두 LF).
- 깨진 문자·잘못된 UTF-8: 0건.

## 4. 약어 사전 (8개, 모두 사용자 확인 완료)

정의는 `composition-abbreviation.util.ts` 의 `COMPOSITION_ABBREVIATIONS` 한 곳뿐이다.

| 약어 | 풀이 |
|---|---|
| P | POLYESTER |
| SP | POLYURETHANE |
| R | RAYON |
| N | NYLON |
| C | COTTON |
| A | ACRYLIC |
| W | WOOL |
| L | LINEN |

### 풀이 형식 (합성 값)

| 입력 | 결과 |
|---|---|
| `sp/p=2/98` | `POLYURETHANE 2%, POLYESTER 98%` (대문자, 입력 순서 유지) |
| `P/SP=70/30%` | `POLYESTER 70%, POLYURETHANE 30%` |
| 6코드, 합계 100 | 풀림 |
| 7코드 / 전각 / 이중 `=` | `UNRECOGNIZED` (`OTHER`) |
| 사전 밖 코드 | `UNKNOWN_CODE` |
| 코드 수 ≠ 숫자 수 | `COUNT_MISMATCH` |
| 코드 중복 | `DUPLICATE_CODE` |
| 0 이하 | `NON_POSITIVE` |
| 합계가 100 ±0.01 밖 | `SUM_NOT_100` |
| 풀이 결과 500자 초과 | `TOO_LONG` |
| 긴 표기(`POLYESTER 100%`) | `NOT_ABBREVIATION` |

## 5. 저장 경로

### 풀이 적용 (`mapping-commit.service.ts`)

| 경로 | 줄 |
|---|---|
| commit 새 행 | 391–393 (저장 404) |
| commit 기존 행 병합 | 1000–1009 (저장 1025) |
| reconcile OVERWRITE·REPLACE | 671–680 (저장 698, 739) |
| reconcile ADD | 707–710 (생성 769) |
| 겉감 일괄 채우기 | 판정값을 910–911 에서 UPDATE |

`EXPANDED` 가 아니면(`NOT_ABBREVIATION`, `UNRECOGNIZED`, `TOO_LONG`) `compositionForStorage` 가 들어온 값을 그대로 돌려주며 저장을 막지 않는다. 겉감 일괄 채우기만 해석 불가 값을 빈 칸에 채우지 않는다.

### 풀이 미적용 (변경 없음)

- 겉감 보충(PR-258): 840–841 → `createBomRowFromNewItem`
- BOM 화면 직접 수정: `boms.service.ts` `updateItem` (132, 저장 171)

그 밖의 `bom_item_details` 쓰기: `boms.service.ts` 라벨 세트 추가는 `composition: null`, 자재 교체·자재명 변경은 혼용률을 바꾸지 않고, `item-merge.util.ts` 는 `materialId` 만 UPDATE 한다. `src/` 검색에서 다른 `composition` 쓰기 경로는 찾지 못했다.

## 6. PR-246 규칙

| 규칙 | 상태 |
|---|---|
| 저장 값은 원문 그대로 | **바뀜**(사용자 결정): 확실히 풀리는 약어는 풀어 저장 |
| 비어 있음 → 채움 | 그대로 |
| 같음 → 불변 | 그대로. **확장**: `overwrite` 가 아니고 `compositionsEquivalent` 가 true 이면 `differs` 대신 `same`(기존 표기 불변, 알림 없음) |
| 다름 → 유지 | 그대로 |
| 들어온 값이 비면 보존 | 그대로 |
| `overwriteComposition: true` 일 때만 교체 | 그대로(표기만 다른 값도 사람이 고르면 교체) |
| 안감 기본값(비었을 때만) | 그대로. 순서: 정리 → 풀이 → 비었고 안감이면 기본값 |
| 비교 화면 상태(`classifyCompositionStatus`) | 그대로(문자열 비교) |

`compositionsEquivalent` 는 양쪽 모두 해석될 때만 섬유·비율로 비교하고, 한쪽이라도 해석되지 않으면 앞뒤 공백을 뺀 문자열 비교다.

겉감 일괄 채우기: `check`/`execute` 는 같은 함수를 쓰고 실행은 잠금 뒤 다시 판정한다. 기존 판정 순서는 같고, `COMPOSITION_UNRECOGNIZED` 는 맨 뒤(기존 값이 있으면 "같음/다름"이 먼저)다. 응답 필드 `sourceComposition`·`expandedComposition`·`expansionStatus`·`expansionDetail` 이 추가됐다. **같은 파일 가드 구간(31줄)과 비교 보조 함수의 diff 는 0** 이다.

구분 무관 적용: 겉감·안감이 아닌 행의 약어 모양 값도 저장 때 풀린다. `COMPOSITION_ON_NON_FABRIC` 경고를 만드는 `checkComposition` 과 `vision.service.ts` 는 바뀌지 않았다.

## 7. 수정된 기존 테스트 (6개 파일, 삭제 27줄)

skip·only·todo 추가 0건, 삭제된 테스트 파일 0건. 아래 외의 기존 단언 삭제·약화는 없다.

### A. 저장 값 단언·제목 (e2e 2개 파일, 10줄) — 사용자 결정(저장 때 풀이)

`test/composition-excel-flow.e2e-spec.ts` (7줄)

```
- it('처음 승인(commit): 읽은 혼용률이 그대로 저장된다', async () => {
+ it('처음 승인(commit): 읽은 혼용률이 저장된다(사전에 있는 약어는 풀어서)', async () => {
- expect((await byName(shell)).composition).toBe('c/p=60/40');            (5곳)
- expect((await byName(shell)).composition).toBe('c/p=60/40'); // 유지     (1곳)
+ expect((await byName(shell)).composition).toBe('COTTON 60%, POLYESTER 40%');  (같은 6곳)
```

`test/composition-recognition-flow.e2e-spec.ts` (3줄)

```
- it('인식 응답의 혼용률이 후처리를 거쳐 글자 그대로 저장 화면 결과에 담기고, 그대로 저장된다(안감은 인식값이 없어 기존 기본값)', ...
+ it('인식 응답의 혼용률이 후처리를 거쳐 글자 그대로 저장 화면 결과에 담기고, 저장 때 사전 약어는 풀린다(안감은 인식값이 없어 기존 기본값)', ...
- expect((await byName(shellName)).composition).toBe('c/p=60/40');         (2곳)
+ expect((await byName(shellName)).composition).toBe('COTTON 60%, POLYESTER 40%');
```

인식 응답이 원문 그대로라는 단언(`result.bomItems[0].composition` = `c/p=60/40`)은 남아 있다.

### B. PR-264 합성 값 교체 (3개 파일, 15줄) — `X/Y` 는 사전 밖이라 이제 채우지 않음

`mapping-commit.outer-fabric-composition-fill.spec.ts` (3줄)

```
- ... composition: ' X/Y=60/40 ' }] } as never;
+ ... composition: ' FIBERX 60%, FIBERY 40% ' }] } as never;
- expect(res).toMatchObject({ ..., incomingComposition: 'X/Y=60/40' });
+ expect(res).toMatchObject({ ..., incomingComposition: 'FIBERX 60%, FIBERY 40%' });
- expect(empty.sets).toEqual([{ composition: 'X/Y=60/40' }]);
+ expect(empty.sets).toEqual([{ composition: 'FIBERX 60%, FIBERY 40%' }]);
```

`outer-fabric-composition-fill.util.spec.ts` (4줄) — `const FILL = 'FIBERX 60%, FIBERY 40%'` 추가

```
- ... consumption: 1.37, composition: 'X/Y=60/40', ...outer },
+ ... consumption: 1.37, composition: FILL, ...outer },
- ... outerRowIndex: 0, incomingComposition: 'X/Y=60/40' });
+ ... outerRowIndex: 0, incomingComposition: FILL });
- expect(judge({ liveRows: withTarget({ composition: ' X/Y=60/40 ' }) })).toMatchObject({
+ const incomingRows = file({ composition: 'X/Y=60/40' }); // 해석할 수 없는 표기는 앞뒤 공백을 뺀 문자열 비교
+ expect(judge({ incomingRows, liveRows: withTarget({ composition: ' X/Y=60/40 ' }) })).toMatchObject({
- expect(judge({ liveRows: withTarget({ composition }) })).toMatchObject({ ..., reason: 'CONFLICT_DIFFERENT', ... });
+ expect(judge({ incomingRows, liveRows: withTarget({ composition }) })).toMatchObject({ ..., reason: 'CONFLICT_DIFFERENT', ... });
```

⑥ 테스트의 "대소문자·공백 차이는 다른 값" 단언은 해석 불가 표기에 한해 유지된다. 해석되는 값은 표기가 달라도 같은 값이다(사용자 결정).

`test/outer-fabric-composition-fill-flow.e2e-spec.ts` (8줄) — 같은 `FILL` 상수

```
- const fileRows = (composition: string | null = 'X/Y=60/40', ...) => [
+ const fileRows = (composition: string | null = FILL, ...) => [
- expect(checked).toMatchObject({ ..., incomingComposition: 'X/Y=60/40' });
+ expect(checked).toMatchObject({ ..., incomingComposition: FILL });
- ... r.id === target.id ? { ...r, composition: 'X/Y=60/40' } : r ...
+ ... r.id === target.id ? { ...r, composition: FILL } : r ...
- expect(again).toMatchObject({ ..., existingComposition: 'X/Y=60/40' });
+ expect(again).toMatchObject({ ..., existingComposition: FILL });
- ... existingComposition: 'M/N=80/20', incomingComposition: 'X/Y=60/40' });
+ ... existingComposition: 'M/N=80/20', incomingComposition: FILL });
- expect((await outerOf(styleNo)).composition).toBe('X/Y=60/40');          (2곳)
+ expect((await outerOf(styleNo)).composition).toBe(FILL);
- it.each(['X/Y=60/40', 'a/b/c=50/30/20', 'X 60 Y 40', 'Xy 60% Z 40%'])('값 %p 은 변형 없이(앞뒤 공백만 제거) 저장한다', ...
+ it.each(['FIBERX 100%', 'SYNTHETIC BLEND 60%, OTHER 40%', 'X 60 Y 40', 'Xy 60% Z 40%'])('값 %p 은 변형 없이(앞뒤 공백만 제거) 저장한다', ...
```

목록에서 뺀 `X/Y=60/40`·`a/b/c=50/30/20` 은 새 테스트 "해석할 수 없는 약어는 점검·실행 모두 거부하고 DB 는 그대로" 목록에 있다.

### C. 프런트 사유 목록 (1개 파일, 2줄)

```
- it('① 알려진 사유 11종이 전부 매핑되고, 서버 util 의 코드 목록과 같다', ...
+ it('① 알려진 사유 12종이 전부 매핑되고, 서버 util 의 코드 목록과 같다', ...
- expect(FILL_KNOWN_REASONS).toHaveLength(11);
+ expect(FILL_KNOWN_REASONS).toHaveLength(12); // PR-266: COMPOSITION_UNRECOGNIZED 추가
```

서버 코드 목록과의 대조는 남아 있고, 새 파일 `OuterFabricCompositionFillExpansion.test.tsx` 가 새 사유를 다룬다.

## 8. 정규식 전수 점검

TypeScript 파서로 추가·수정 줄을 뽑았다: **프로덕션 12개**(모두 `composition-abbreviation.util.ts`), 테스트 9개, `new RegExp` 0개. 프런트 프로덕션 코드에는 새 정규식이 없다.

```
R1  L33  /^\s*([A-Za-z]{1,3}(?:\s*\/\s*[A-Za-z]{1,3})*)\s*(?:=\s*)?(-?\d+(?:\.\d+)?(?:\s*%)?(?:\s*\/\s*-?\d+(?:\.\d+)?(?:\s*%)?)*)\s*$/
R2  L35  /(?<![A-Za-z])[A-Za-z]{1,3}\s*\/\s*[A-Za-z]{1,3}(?![A-Za-z])[\s=]*-?\d/
R3  L38  /^(?:[A-Za-z]{1,3}(?![A-Za-z])|[\d\s%/=,+&.:-])+$/
R4  L44  /[/=]/
R5  L44  /\d/
R6  L48  /[A-Za-z]+/g
R7  L54  /\d/
R8  L59  /\.0+$/
R9  L59  /^0+(?=\d)/
R10 L69  /[！-～　]/
R11 L101 /^\s*([A-Za-z](?:[A-Za-z .-]*[A-Za-z.])?)\s+(\d+(?:\.\d+)?)\s*(?:%\s*)?$/
R12 L103 /\s+/g
```

구조:

- R1: 반복마다 `/` 가 필수라 나누는 방법이 하나다. `=` 뒤의 `\s*` 는 `=` 가 있을 때만 쓰이고, 각 `\s*%` 는 `%` 가 필수다.
- R2: 비고정이지만 앞 글자 금지 조건으로 시작점이 영문 덩어리마다 하나다. `\s*` 사이에 `/` 가 있고, 뒤의 `[\s=]*` 와 `-?\d` 는 겹치지 않는다.
- R3: 두 선택지의 글자가 겹치지 않는다. 영문 선택지는 덩어리 전체를 먹어야 하고, 다른 선택지는 한 글자씩이다.
- R4·R5·R7·R10: 글자 하나. R6·R12: 단일 수량자.
- R8: `.` 이 필수라 `0+` 구간이 시작점끼리 겹치지 않는다. R9: 앞 고정.
- R11: 이름 안의 `[A-Za-z .-]*` 와 `[A-Za-z.]` 는 글자가 겹치지만 뒤쪽에 수량자가 없다. 끝부분은 `\s*(?:%\s*)?$` 로 수정돼 있어 `%` 가 없으면 공백을 한 수량자만 받는다.

### 시간 (Node v24.18.1, 다른 작업 없이 측정)

입력 = 앞부분 19종 × 단위 127종(2,413 조합: 공백·영문·숫자·`.` `-` `/` `=` `%` `,` 의 1·2글자 전 조합과 추가 조각) + `!`. 정규식은 소스 AST 에서 그대로 컴파일했다. 표는 대상별 최악값(ms, 반복 측정의 최솟값). 비율은 50,000자가 1ms 를 넘은 경우만의 (50,000 ÷ 5,000) 최대값이다.

| 대상 | 500 | 5,000 | 50,000 | 최대 비율 |
|---|---|---|---|---|
| R1 | 0.008 | 0.082 | 0.906 | - |
| R2 | 0.006 | 0.061 | 0.747 | - |
| R3 | 0.005 | 0.050 | 0.479 | - |
| R4 | 0.000 | 0.003 | 0.063 | - |
| R5 | 0.000 | 0.003 | 0.031 | - |
| R6 | 0.011 | 0.094 | 0.823 | - |
| R7 | 0.000 | 0.004 | 0.036 | - |
| R8 | 0.002 | 0.019 | 0.194 | - |
| R9 | 0.000 | 0.003 | 0.026 | - |
| R10 | 0.000 | 0.000 | 0.000 | - |
| R11 | 0.004 | 0.043 | 0.343 | - |
| R12 | 0.016 | 0.123 | 0.985 | - |
| `expandCompositionAbbreviation` | 0.043 | 0.249 | 1.858 | 17.1 |
| `parseCompositionFibers` | 0.006 | 0.218 | 0.595 | - |
| `compositionsEquivalent(s, 'POLYESTER 100%')` | 0.077 | 0.219 | 2.481 | 12.1 |
| `compositionsEquivalent(s, s)` | 0.046 | 0.522 | 4.421 | 13.5 |
| `compositionForStorage` | 0.023 | 0.187 | 1.885 | 12.5 |
| 서버 `looksLikeAbbreviation` | 0.002 | 0.014 | 0.143 | - |
| 프런트 `looksLikeAbbreviatedComposition` | 0.017 | 0.014 | 0.142 | - |

**실패 기준(5,000자 10ms 초과 또는 비율 20 초과) 해당 0건.** 대조군인 수정 전 긴 표기 정규식은 같은 방식에서 500 / 5,000 / 50,000자가 1.47 / 26.96 / 2677.85 ms 였다. 이 점검은 위 조합에 대한 측정과 구조 검토이며 모든 입력에 대한 증명은 아니다.

## 9. 프런트와 화면 문구

`eligible: true` 이고 값 검증을 통과한 행만 선택할 수 있다. 알 수 없는 사유, 필수 값 누락, 새 풀이 필드의 일부 누락·불일치는 "확인 필요"(선택 불가)다. **새 필드 3개(`expansionStatus`·`sourceComposition`·`expandedComposition`)가 모두 없는 응답은 이전 서버 응답으로 보고**, 채울 값이 보낸 값과 같을 때만 이전처럼 선택할 수 있다. 이중 unwrap, sessionStorage·localStorage 사용은 없다.

새 화면 문구(`{…}` 는 값 자리):

- `표기 형식(%·쉼표 등)이 달라도 소재와 비율이 같으면 같은 값으로 봅니다.`
- 상태: `약어 해석 불가`
- `엑셀 원문`, `→ 채울 값(풀이)`, `→ 채운 값(풀이)`
- 확인 목록: ` (엑셀 원문: {원문})`
- `엑셀 혼용률 '{원문}' 을(를) 해석할 수 없어 채우지 않습니다(사전에 없는 약어이거나 합계가 100이 아님). 직접 확인해 주세요.`
- `엑셀 혼용률을 해석할 수 없어 채우지 않습니다(사전에 없는 약어이거나 합계가 100이 아님). 직접 확인해 주세요.` (원문이 없을 때)
- `사유: ` + `사전에 없는 약어가 있습니다` / `약어 수와 비율 수가 다릅니다` / `합계가 100이 아닙니다` / `같은 약어가 두 번 있습니다` / `0 이하의 비율이 있습니다` / `형식을 해석할 수 없습니다`
- 알림 분류: `혼용률 약어 풀이`
- 서버 메시지(채우기): `혼용률 약어를 해석할 수 없어 채우지 않았습니다(사전에 없는 약어이거나 합계가 100이 아닐 수 있음). 직접 확인해 주세요.`
- 서버 알림(저장): `{자재명} 혼용률 약어를 풀어 저장했습니다(원문: {원문} → {저장값})`

## 10. 실제 업무 데이터 점검

추가된 줄을 일반 패턴으로 검색했다. 스타일번호 형태: 0건.

- `/` 로 이은 숫자 조합: `070/30`, `10/10/20/20/20/20`, `100/0`, `105/-5`, `30/70`, `40/10/10/10/10/10/10`, `50/30/20`, `50/45/5`, `50/50`, `60%/40%`, `60/40`, `65/35`, `70 / 30 %`, `70%/30%`, `70.0/30.00`, `70/20`, `70/29.98`, `70/29.99`, `70/30`, `70/30%`, `70/40`, `75/25`, `75/25%`, `80/20`, `97.5/2.5` (`247/248` 은 PR 번호)
- 긴 표기 조합: 위 비율과 합성 섬유명(`FIBERX`, `FIBERY`, `SYNTHETIC BLEND`, `OTHER` 등) 또는 사전 섬유명의 조합

모두 경계값·형식 시험용 합성 값으로 판단했다. 실제 업무 파일과 대조하지는 않았다(업무 파일은 열지 않음).

## 11. 알려진 한계 (이번 머지에서 고치지 않음)

1. 저장 때 풀이가 구분과 무관하게 모든 행에 적용된다(부자재 혼용률 칸의 `L100` 도 `LINEN 100%`).
2. 작지 비교·저장 화면은 형식만 다른 값을 여전히 "다름"으로 표시한다(서버는 같음으로 보고 불변).
3. 작지 저장에서는 "약어를 풀어 저장했습니다" 안내가 화면에 안 보인다.
4. 겉감 보충(PR-258)·BOM 화면 직접 수정은 풀이 미적용이다.
5. ELASTANE·SPANDEX 같은 동의어는 다른 값으로 본다.
6. 서버가 먼저 배포되면 잠깐 이전 화면이 풀이된 행을 "확인 필요"로 표시한다(선택 불가).
7. BOM 직접 수정(`update-bom-item.dto.ts`)의 `composition` 에 길이 제한이 없다.
8. 풀이 결과가 500자를 넘어 `TOO_LONG` 이 되면 화면에 "사유:" 줄이 없고 기본 문구가 정확히 맞지 않는다.
9. 해석 불가 + `FILE_MISMATCH` 이면 응답에서 `incomingComposition` 이 빠진다(화면은 이 경우 값을 쓰지 않음).

추가 한계:

- 클릭 동작 자동 테스트가 없다.
- 실제 엑셀 통과율과 PostgreSQL 실사용은 확인하지 않았다.
- 형식 차이가 없어도 비율 숫자가 다르면 계속 "다른 값 있음"이다.
- 시간 상한 테스트는 느린 CI 에서 확인하지 않았다.

이번 점검에서 추가로 적어 두는 점:

- "다른 값 있음" 상태의 "엑셀 값"에는 약어가 풀리면 **풀이값**이 보이고, 그 상태에서는 엑셀 원문이 따로 보이지 않는다.
- 이전 서버와 새 화면이 섞인 상태에서 원문으로 점검한 뒤, 실행 전에 새 서버가 배포되면 화면에 보였던 원문 대신 풀이값이 저장될 수 있다(코드에서 추론, 재현하지 않음). 배포가 끝난 뒤 다시 점검하고 실행한다.

## 12. 후속 PR 후보

- BOM 직접 수정 `composition` 500자 제한
- `TOO_LONG` 화면 문구
- `FILE_MISMATCH` 응답의 `incomingComposition` 누락
- 작지 비교·저장 화면의 형식 차이 표시
- 부자재 행 풀이 범위

## 13. 배포 후 확인 (사용자용)

마이그레이션이 없어 Render 는 코드만 배포하고, 프런트는 Cloudflare Pages 가 따로 배포한다. 이 세션에서는 배포 상태를 확인하지 않았다. **두 배포가 모두 끝난 뒤** 진행한다.

1. 약어(`P/SP=…`) 엑셀을 업로드 목록에 올린다.
2. "겉감 혼용률 점검"에서 "엑셀 원문 → 채울 값(풀이)" 표시를 확인하고 캡처한다.
3. "채울 수 있음" **1개만** 실행한다.
4. 같은 스타일을 다시 점검해 "이미 채워짐"인지 확인한다.
5. 겉감 점검 탭의 숫자가 줄었는지 확인한다.

## 14. 롤백

`a2ba9cd..60dc3f4` 는 fast-forward 라 머지 커밋이 없다. 롤백은 이 범위의 두 커밋을 revert 한다(`git revert --no-commit a2ba9cd..60dc3f4` 후 커밋). force-push 는 하지 않는다. **이미 풀이되어 저장된 값은 revert 로 되돌아가지 않는다.**
