# MERGE-80 — PR-275 머지 결과

## 요약
- 브랜치 `fix/reapproval-default-skip` head `f569b10` → `main` fast-forward 머지, `origin/main` 푸시 완료(`ce32fe0..f569b10`). 머지 전 `origin/main` = `ce32fe0`, 이 PR 의 커밋은 아직 main 에 없었고 main 에 ce32fe0 이후 추가분 없음(브랜치가 ce32fe0 바로 위 1커밋).
- 프런트만 변경. 백엔드·마이그레이션·package.json·lock·.env 변경 없음 → Neon 게이트·Render 마이그레이션 불필요. `.env` 운영 DB 로 서버를 띄우지 않음.
- 이 세션은 PR-275 작성 세션이 아닌 새 세션(독립 검토).
- 원격 이동 안내("This repository moved")가 push 시 출력됨 — 원격 주소는 바꾸지 않음.

## 테스트 (브랜치 = origin/main + PR-275, merge 할 추가 커밋 없음)
| 구분 | 결과 | 비고 |
|---|---|---|
| 백엔드 jest | 2014 통과 (105 suites) | 백엔드 파일 변경 0 이므로 main 기준과 동일(+0). 별도 main 체크아웃 측정은 생략하고 이 사실로 대체 |
| 프런트 vitest | 1359 통과 (116 files) | PR 보고 기준 main 1329 + 30. main 단독 재측정은 생략(별도 node_modules 필요) — 증가분은 새 테스트 파일 2개·수정 2개로 설명됨 |
| e2e | 779 통과 (95 suites), `--maxWorkers=2` 한 번에 통과 | 모든 e2e 는 SQLite(in-memory) 사용, postgres 접속 코드 없음 확인 |
| 프런트 `tsc -b` / vite build | 통과 | |
| 백엔드 build | 생략 | 백엔드 변경 없음(이 PC 의 `dist` 미생성 현상 때문에 의미 없음) |

## 변경 파일 (7개, +404/−20; 공백 무시 시 +403/−19 — 줄바꿈만 바뀐 파일 없음, 들여쓰기 차이만)
| 파일 | 줄 |
|---|---|
| frontend-app/src/utils/bomDiffReview.ts | +63 / − |
| frontend-app/src/components/MappingPreviewModal.tsx | +25 / − (들여쓰기 포함) |
| frontend-app/src/utils/mappingApproval.ts | +11 / − |
| frontend-app/src/utils/bomDiffReviewReapproval.test.ts (신규) | +188 |
| frontend-app/src/components/BomDiffReviewReapproval.test.tsx (신규) | +105 |
| frontend-app/src/utils/mappingApproval.test.ts | +27 (옛 안내문 단언 교체) |
| frontend-app/src/components/MappingApprovalScreens.test.tsx | +5 (옛 안내문 단언 교체) |

기존 테스트 변경은 옛 안내문 단언 교체뿐(skip/only/단언 삭제 없음, "옛 문장이 없다" 단언 추가). 새 정규식 0, 깨진 문자 0, 백엔드 파일 0.

## 분류 정의와 기본값 근거
- `bomDiffReview.ts` `classifyReapprovalState`: `onlyNew < 1 || onlyExisting < 1` → NORMAL(순수 추가·순수 누락·전부 일치). 그 외 `same+valueDiff+similar === 0` → NO_MATCH, 아니면 PARTIAL. 유사 짝이 1개라도 있으면 NO_MATCH 아님.
- 분류 상태는 서버 `bom-diff` 응답(rows: SAME/VALUE_DIFF/ONLY_NEW/ONLY_EXISTING + similarPairs)을 `buildBomDiffDraftRows` 로 합친 `diffRows` 기준(서버가 짝지은 행은 rows 에서 빠지므로 이중 집계 없음, `bom-diff.util.ts` 110–113 줄). 화면은 `summarizeBomDiff(diffRows)` 로만 판정 — 사용자의 `decisions` 와 무관하므로 드롭다운을 바꿔도 배너가 사라지지 않음(`MappingPreviewModal.tsx` `BomDiffReviewView` 의 `classifyReapprovalState(summary)`).
- 기본값: `defaultDecisionFor(row, state)` — ONLY_NEW 만 NO_MATCH 에서 SKIP, 그 밖(PARTIAL·NORMAL)은 이전과 같은 ADD. ONLY_EXISTING=KEEP, SIMILAR/SAME/VALUE_DIFF=SKIP 그대로.
- 확인창: `handleApply` 맨 앞(`setApplying`·`reconcileBom` 이전)에서 `confirmReapprovalApply(...)` 가 false 면 return → 취소하면 서버 요청 없음. NO_MATCH 이고 새 행 "추가" ≥ 1 일 때만 문구가 있고, 아니면 확인창 없음. "엑셀 기준으로 모두 맞추기"(ONLY_NEW→ADD) 후 "적용" 도 같은 `handleApply` 를 타서 같은 게이트. confirm 은 동기 호출이고 `applying` 이 true 인 동안 버튼이 비활성이라 중복 제출로 우회할 경로 없음.
- 서버 요청 불변: `buildReconcileActions`·`reconcileBom` 요청 코드는 diff 에 없음. SKIP/KEEP 행은 액션에서 생략됨(기존 동작 그대로).

## 노란 안내문 문장별 코드 근거
| 문장 | 근거 |
|---|---|
| 자재 행이 있으면 "기존 자재명세와 비교" 화면이 열린다 | `handleCommit`: `getBomDiff` 후 `hasExistingBom` 이면 `setDiffMode(true)`. 서버 `diff()` 는 BOM 이 있고 items ≥ 1 일 때만 `hasExistingBom: true`(`mapping-commit.service.ts` 484–525) |
| 이때 총 생산수량·선적일 등 스타일 정보는 바뀌지 않는다 | `reconcile()` 은 BomItem/Item 만 저장·삭제하고 `style.overview` 는 읽기만(totalQty 로 요구량 계산) — 스타일·오더개요 쓰기 코드 없음 |
| "적용"을 눌러야만 저장된다 | 비교 화면에서 쓰기는 `handleApply` → `reconcileBom` 한 곳뿐 |
| 자재 행이 없으면 비교 없이 바로 저장 | `handleCommit`: `!diff.hasExistingBom` → `doCommit()`(이 분기는 diff 에서 바뀌지 않음) |
| 스타일 정보 병합 규칙(총 생산수량·선적일 갱신, 바이어 등은 비어 있을 때만, 공장 예외) | 옛 문구를 그대로 유지(재작성 없음) |

옛 문장("중복으로 쌓이지도 않습니다", "새로 나온 자재만 추가됩니다", "이 화면은 그 차이를 알려주지 않으므로")은 화면 코드에서 사라짐(테스트가 부재까지 확인). 단, `mappingApproval.ts` 의 `selectBulkApproveTargets` 위 **주석**에 "재승인이 병합이라 자재가 중복으로 쌓이지는 않지만" 이라는 옛 표현이 남아 있음(화면 문구 아님, 후속 정리 후보).

## 화면 문구 원문
- 빨간 배너(건수는 런타임 값): `엑셀과 같은 행이 하나도 없습니다 — 기존 {기존에만}행과 엑셀 {새 행}행의 이름이 달라 보입니다. 이대로 추가하면 같은 자재가 두 번 들어갑니다. 새 행은 '건너뜀'으로 맞춰 두었습니다.`
- 약한 안내(일부 일치): `이름이 달라 같은 자재가 두 번 들어가는지 확인하세요 — 새 행 {n} · 기존에만 {m}`
- 확인창: `같은 자재가 두 번 들어갈 수 있습니다 — 새 행 {추가 수}개를 추가하고 기존 행 {그대로 두는 수}개는 그대로 둡니다. 계속하시겠습니까?`
- 노란 안내문 제목: `이 Style No는 이미 등록되어 있습니다. 재승인하면 기존 데이터에 "병합"됩니다(기존 자재를 자동으로 지우거나 덮어쓰지 않습니다).`
- 노란 안내문 항목 3개: (1) 자재 행이 이미 있는 스타일은 비교 화면이 열리고 자재 행만 비교·반영되며 스타일 정보는 바뀌지 않고 "적용"을 눌러야만 저장 / (2) 이름이 달라 짝이 안 지어지면 "새 행"으로 나오고 "추가"하면 같은 자재가 두 번 들어갈 수 있음 / (3) 자재 행이 하나도 없는 스타일은 비교 없이 바로 저장, 스타일 정보 병합 규칙은 옛 문구 유지.

## Gate A ④·⑥ 구체 결과
- ④ "모두 맞추기" 경로: 기존에만 행이 REMOVE 로 채워지므로 문구가 `기존 행 0개는 그대로 둡니다` 로 나온다. 숫자 자체는 사실(0개)이고 "두 번 들어간다"는 경고도 이 경로에서는 사실상 과한 편(기존 행이 제거되므로)이지만, 제거된다는 말이 없다. **틀린 정보라기보다 표현이 어색한 것**(서버는 발주 연결 행의 제거를 거부, PR-273). 후속으로 문구 정정 후보.
- ⑥ NO_MATCH 에서 아무것도 바꾸지 않고 "적용": 액션 0개로 `bom-reconcile` 이 호출됨. 서버는 트랜잭션 안에서 읽기·검증만 하고 BomItem/Item 저장·삭제 호출이 없으며 스타일 정보·승인 상태·스냅샷 쓰기도 없다 → 데이터상 무동작(응답은 added/removed 0). 화면은 "적용됨" 결과를 보여주고 `onRefresh`·`onApprovalOutcome({success:true})` 를 호출함(목록 새로고침·성공 표시용, 데이터 변경 아님).

## 열려 있는 경로와 한계 (이번에 고치지 않음)
1. 서버가 같은 자재·색상·규격 "추가"를 거부하지 않음 — 화면 방어(이 PR)가 유일하다.
2. 유사 짝 매칭 개선 — 12/9 운영 사례의 정확한 원인은 미확인(카테고리 불일치가 가장 의심).
3. 이미 중복이 쌓인 스타일은 "BOM 중복 점검"에서 수동 정리.
4. "엑셀 기준으로 모두 맞추기" 경로의 확인창 문구가 이 경우에 딱 맞지 않음(위 ④).
5. 확인창이 `window.confirm` 이라 클릭 동작 자동 테스트가 없음(순수 함수·SSR 렌더만 검증).
6. 실제 브라우저·운영 화면 미확인.

## 후속 후보
- 서버의 동일 자재·색상·규격 "추가" 거부(서버 방어)
- 유사 짝 매칭 개선(카테고리 불일치·오타·단어 순서·후보 2개 이상)
- "모두 맞추기" 확인창 문구 정정
- 이미 중복된 스타일 정리 도구
- `mappingApproval.ts` 주석의 옛 표현 정리

## 배포 후 확인 (사용자용)
프런트만 바뀌므로 Cloudflare Pages 가 배포하고 Render 는 변경 없음.
1. "자재·BOM 조회" 를 연다.
2. "엑셀 업로드" 를 누른다.
3. "업로드된 스타일 목록" 에서 이미 등록된 스타일 번호를 클릭한다.
4. "엑셀 업로드 미리보기(재승인)" 의 노란 안내문이 새 문구(자재 행이 이미 있는 스타일은 비교 화면이 열린다는 내용)인지 본다.
5. "재승인(병합)" 을 누른다.
6. "기존 자재명세와 비교" 위쪽에 빨간 배너가 있고 새 행 동작이 "건너뜀" 인지 본다(일치 행이 하나도 없는 스타일일 때).
7. **절대 "적용" 을 누르지 말고 "닫기" 로 끝낸다.** 운영 데이터에서 확인창 시험 금지(시험용 스타일이 있을 때만 확인창에서 "취소").

## 롤백
fast-forward 라 머지 커밋이 없다. 이 PR 의 커밋(`f569b10`)을 revert 한다. 마이그레이션 없음.
