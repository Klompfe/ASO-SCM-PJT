# MERGE-74 결과 — PR-269 (겉감 혼용률 일괄 채우기 확장, 서버 편)

작성·보강 세션과 다른 새 세션에서 diff 를 처음부터 직접 읽고 점검했다. 이 문서의 색상·혼용률 값은 모두 합성 값이다.

## 1. SHA 와 머지

| 항목 | 값 |
|---|---|
| 대상 브랜치 | `feat/outer-fabric-composition-fill-multi-server` |
| PR head | `644db76abfc13fa4a5297e6e4010e60a6ae77624` (1커밋) |
| 병합 전 `main` | `c2757e41cc1cdfe99aa1551892530a23031c8942` — 브랜치가 그 바로 위(merge-base 동일). 합칠 것이 없었고 이후 main 에 추가된 커밋도 없음 |
| 머지 | `git merge --ff-only` → `main` = `644db76`, `git push origin main` 성공 |
| 승인 | 지시서의 `승인: PR-269` |

push 때 GitHub 가 저장소 이동 안내를 보냈다(`Klompfe/ASO-SCM-PJT`). 원격 주소는 바꾸지 않았다.

## 2. 테스트 (대문자 `C:\dev\backend-api`)

병합 전 `main`(`c2757e4`)을 체크아웃해 직접 측정했다. 하한 = 측정값 + 이 PR 추가분.

| 구분 | main 측정 | 추가분 | 하한 | PR 결과 |
|---|---|---|---|---|
| 백엔드 jest | 1877 (100 스위트) | +112 | 1989 | 1989 통과 (103 스위트) |
| 프런트 vitest | 1263 (110 파일) | +0 | 1263 | 1263 통과 (110 파일) |
| e2e (`--maxWorkers=2`) | 718 (91 스위트) | +9 | 727 | 727 통과 (92 스위트), `=2` 에서 한 번에 통과 |

- 모든 e2e 파일이 `DB_TYPE = 'sqlite'` 를 설정함을 시작 전에 확인했다(운영 DB 접속 없음).
- 프런트 `tsc -b` 오류 0, `vite build` 성공.
- 백엔드 `npm run build` 는 성공 표시를 하지만 `dist/` 를 만들지 않는 이 PC 의 반복 현상이 재현됐다(`dist/main.js`·`dist/data-source.js` 없음). 대신 `npx tsc -p tsconfig.build.json --noEmit` 로 오류 0 을 확인해 갈음했다. 저장소 밖 증분 없는 컴파일은 아니고 `--noEmit` 검사다.

## 3. 변경 파일 (9개, +1296 / -13, 공백만 바뀐 파일 없음)

- `src/mapping/services/mapping-commit.service.ts` — 판정 호출을 `judgeOuterFabricCompositionFillWithMulti` 로 바꾸고 다중 줄 실행 분기 추가, 기존 행 조회에 `colorCode` 추가
- `src/mapping/utils/outer-fabric-composition-fill.util.ts` — 순수 `export`·타입·응답 필드 추가(제거된 줄은 `import`/타입 선언/`export` 키워드가 붙기 전 줄뿐)
- 신규 `outer-fabric-color-match.util.ts`(+ spec), `outer-fabric-composition-fill-multi.util.ts`(+ spec)
- 신규 `mapping-commit.outer-fabric-composition-fill-multi.spec.ts`, 신규 e2e `outer-fabric-composition-fill-multi-flow.e2e-spec.ts`, 기존 e2e 1개 수정(아래 §8)

마이그레이션·package.json·lock·`.env*`·엑셀·이미지·프런트·`composition-abbreviation.util.ts`·보충/점검/작지 코드·`boms.service.ts`·`vision.service.ts`·`prompt-reports/`·`CLAUDE.md` 변경 없음. 새 정규식 0개, 새 의존성·Gemini 호출 없음, 깨진 문자 0건, `skip`/`only` 추가 없음.

## 4. 새 경로 적용 조건과 판정 순서

1줄 경로 함수(PR-264/266)를 **먼저 그대로 호출**한다. 그 결과가 아래일 때만 새 경로로 넘어간다.

- `MULTIPLE_OUTER_FABRIC_ROWS` (기존 겉감 n≥2), 또는
- `INCOMING_OUTER_FABRIC_NOT_ONE` 이면서 기존 겉감 1줄 · 엑셀 겉감 m≥2

n=1·m=1, n=1·m=0 과 앞 단계(`INVALID_INPUT`·`NOT_REGISTERED`·`NO_BOM`·`NO_OUTER_FABRIC_ROW`)는 1줄 경로 결과를 그대로 돌려준다(단위 테스트가 `toEqual` 로 확인).

새 경로 순서: 줄 수 한도(8) → 줄 수 일치 → 색상 짝짓기(유일해야 함) → 짝별 같은 파일 가드 → 줄별 혼용률 판정.

새 사유 코드 4종: `OUTER_ROWS_TOO_MANY`, `OUTER_ROW_COUNT_MISMATCH`, `OUTER_COLOR_NO_MATCH`, `OUTER_COLOR_AMBIGUOUS`.

줄별 상태: `fill` / `NO_INCOMING_COMPOSITION` / `COMPOSITION_UNRECOGNIZED` / `ALREADY_FILLED_SAME`(`compositionsEquivalent`) / `CONFLICT_DIFFERENT`. 스타일 `eligible` = `fill` 1줄 이상 + 앞 단계 통과. `fill` 이 아닌 줄과 이미 값이 있는 줄은 쓰지 않는다.

## 5. 색상 호환·유일성 규칙

- 정규화: 앞뒤 공백 제거, 대문자, 구분자(공백류·`/`·`-`·`,`)로 단어 분리. 길이 40자·단어 6개 초과는 비교 불가. 빈 값·`N/A`·`NA`·`FREE`·`NONE` 은 색상 없음(호환 없음). 정규식 미사용(문자 반복만).
- 강한 호환(exact): 한쪽 단어 하나가 다른 쪽 단어 하나와 같음. 약한 호환(abbr): 길이 2~3 약자(첫 글자 같고 나머지가 순서대로 나타나는 부분 수열), 또는 여러 단어 색상의 머리글자 약자.
- 유일성: 완전 일대일 짝짓기를 모두 세어 정확히 1개일 때만 채택. 둘 이상이면 `OUTER_COLOR_AMBIGUOUS`, 같은 색(단어 집합 동일)이 한쪽에 두 번이면 `OUTER_COLOR_AMBIGUOUS`, 짝이 없으면 `OUTER_COLOR_NO_MATCH`.

## 6. 독립 반례 시험 (이 세션에서 합성 입력으로 직접 실행)

| 입력(시스템 vs 엑셀) | 결과 |
|---|---|
| `BE,GR,BK` vs `BEIGE,GREY,BLACK` | 채택(BE→BEIGE, GR→GREY, BK→BLACK) |
| 같은 색을 순서만 뒤바꿔 입력 | 채택, 짝은 여전히 올바름 |
| `BEIGE,GREY` vs `RED,BLUE` (순서만 같음) | 거부 NO_MATCH |
| `GR,GE` vs `GREEN,GREY` | 거부 AMBIGUOUS |
| `DARK GREY,LIGHT GREY` 단어 공유 | 거부 AMBIGUOUS |
| 같은 색 2줄(좌/우 각각) | 거부 AMBIGUOUS |
| `N/A`·빈 값·`NONE,FREE` 포함 | 거부 NO_MATCH |
| 줄 8개 / 9개 | 채택 / 거부 |
| 반례 `BR,BLUE`↔`BROWN,BLUE` | 채택, 짝 올바름(`BR`은 `BLUE` 약자가 아님) |
| 반례 `BL,BLUE`↔`BLACK,BLUE` | 채택, 짝 올바름(`BLUE`가 정확 일치로 소거되어 유일) |
| 반례 `BEIGE BE,GREY`↔`BE,GR` (전체+약자 혼합) | 채택, 짝 올바름 |
| 반례 `NAVY,NAVY BLUE`↔`NAVY BLUE,NAVY` (부분 문자열) | 거부 AMBIGUOUS |
| 반례 `RED,DARK RED`↔`DARK RED,RED` | 거부 AMBIGUOUS |
| 반례 `OFF WHITE,WHITE`↔`WHITE,OFF WHITE` | 거부 AMBIGUOUS |
| 반례 `BG,BEIGE`↔`BEIGE,BGE` (약자가 두 색에 맞음) | 거부 AMBIGUOUS |
| 반례 `DG,XX`↔`DARK GREY,DARK GREEN` | 거부 NO_MATCH |
| 반례 `PK,PEACH`↔`PINK,PEACH` / `BLK,WHT`↔`BLACK,WHITE` / `DG,LG`↔`DARK GREY,LIGHT GREEN` | 채택, 모두 올바른 짝 |
| 반례 `B,W`↔`BLACK,WHITE` (한 글자 약자) | 거부 NO_MATCH |

잘못 채택된 사례 0건. 채택된 사례는 모두 정확 일치 또는 약자로 소거한 결과 한 가지 짝뿐이다. 입력 길이 500/5,000/50,000자의 호출당 시간은 0.006 / 0.004 / 0.007 ms(상한 5,000자 10ms·시간비 20 이내). 한계: 두 쪽의 색상 표기가 서로 호환되면서 실제로는 다른 색을 가리키는 경우는 이 방식으로 알 수 없다(짝이 유일하게 호환되는 한 채택).

## 7. 쓰기 안전

- 점검(check)은 `apply=false` 라 트랜잭션을 시작하지 않고 UPDATE 코드에 닿지 않는다.
- 실행은 `lockActiveBomRow`(PostgreSQL 에서 활성 BOM 행 `pessimistic_write` 잠금) 뒤에 **라이브 행을 다시 읽어 전체 판정을 다시 수행**한다. 모든 쓰기는 같은 트랜잭션(`queryRunner`) 안.
- UPDATE: `UPDATE <BomItem 테이블> SET composition = <fill 줄의 풀이값> WHERE id = :id AND (composition IS NULL | composition = :판정 때 읽은 값)`. SET 은 혼용률 칸 하나뿐이고 엔티티 `save` 를 쓰지 않는다. 쓰는 값은 PR-266 풀이 결과이며 `fill` 줄만 쓴다. 기존 값이 있는 줄은 대상이 아니다.
- 한 줄이라도 `affected !== 1` 이면 `rollbackTransaction` 후 `CHANGED_DURING_RUN`(`applied:false`, `eligible:false`)으로 응답한다. 부분 적용 경로 없음.
- 쿼리빌더 `update().set().where()` 만 사용(RETURNING·SQLite 전용 함수 없음) — 기존 PR-264/267 의 1줄 경로와 같은 방식.

## 8. 수정된 기존 테스트 (`test/outer-fabric-composition-fill-flow.e2e-spec.ts`)

| 전 | 후 |
|---|---|
| `[body(two), 'MULTIPLE_OUTER_FABRIC_ROWS'],` | `[body(two), 'OUTER_ROW_COUNT_MISMATCH'],` |
| `[body(full, [...fileRows(), fileRows()[0]]), 'INCOMING_OUTER_FABRIC_NOT_ONE'],` | `[body(full, [...fileRows(), fileRows()[0]]), 'OUTER_ROW_COUNT_MISMATCH'],` |

새 경로가 그 상황(기존 2줄·엑셀 1줄 / 기존 1줄·엑셀 2줄 이상)을 처리하게 된 의도된 변경이다. 같은 표의 `eligible:false`·`applied:false`·DB 불변 단언은 그대로이고, 단언 삭제·약화·skip 은 없다. `MULTIPLE_OUTER_FABRIC_ROWS` 자체는 `outer-fabric-composition-fill.util.spec.ts` 가 계속 확인한다.

## 9. 응답 추가 필드와 구화면 호환

추가만 있다: `matchMode:'multi'`, `multi`, `rows[]`, `info.pairChecks[]`, `updatedBomItemIds[]`, 사유 코드 4종. 1줄 경로 응답은 완전히 같다(`toEqual` 로 검증). 다중 줄 응답은 최상위에 `targetBomItemId`·`outerRowIndex`·`incomingComposition` 을 일부러 두지 않는다.

구화면(`frontend-app/src/utils/outerFabricCompositionFill.ts`, 이 PR 에서 변경 없음)은 `eligible:true` 응답을 `incomingComposition`·`outerRowIndex`·`targetBomItemId`·`info` 가 모두 있을 때만 선택 가능으로 보고, 하나라도 없으면 "확인 필요(선택 불가)"로 처리한다. 새 사유 코드는 `isKnownReason` 에서 걸려 같은 처리다. 따라서 **서버만 배포돼도 구화면에서는 실행 경로가 열리지 않는다.**

## 10. 알려진 한계 (이번에 고치지 않음)

① 색상 표기가 규칙 밖이면 거부되어 직접 입력 필요 ② 줄 8개 초과 미지원 ③ 같은 파일 가드가 거부하는 스타일은 여전히 거부 ④ 화면은 PR-270 — 구화면은 다중 줄 응답을 "확인 필요(선택 불가)"로만 처리 ⑤ 서버는 점검 결과를 몰라 점검 시점과 비교하지 못함(잠금 안 재판정 + 줄별 조건부 갱신 + 전체 롤백으로 대신) ⑥ 실제 PostgreSQL·실제 엑셀 확인 미실시 ⑦ 클릭 동작 자동 테스트 없음 ⑧ 구분 `소재`→`겉감`·자재명·공급업체 칸 정리는 별도 작업.

## 11. 후속

- **PR-270(화면)**: 줄별 미리보기 "엑셀 색상 → 시스템 행 → 채울 값", 확인 패널, 선택·실행.
- 구분 `소재`→`겉감`, 자재명, 공급업체 칸 정리 계획(별도 작업).

## 12. 배포 후 확인 (사용자용)

화면이 아직 없으므로 이번에는 **Render 배포 확인(최신 커밋 `644db76` Live, `/health`)만** 한다. 업로드·점검·실행은 PR-270 배포 후. 마이그레이션이 없어 Render 는 코드만 배포하고 프런트는 변경이 없다.

## 13. 롤백

fast-forward 머지라 머지 커밋이 없다. 이 PR 의 커밋 범위(`c2757e4..644db76`)를 `git revert` 한다. 이미 쓴 혼용률 값은 되돌리지 않는다(이 서버 기능은 화면이 없어 아직 운영에서 쓰는 경로가 없다).
