# MERGE-78 — PR-273 머지 결과

## 요약
- 브랜치 `fix/reconcile-protect-linked`, head `5409a14` → `main` fast-forward 머지·push 완료 (`fb611c3..5409a14`).
- 마이그레이션 없음, 프런트 변경 없음. Render 는 코드만 배포. (push 시 "저장소 이동" 안내가 나왔으나 원격 주소는 바꾸지 않음.)
- 이 브랜치는 `origin/main`(fb611c3) 위에 커밋 1개만 얹은 상태였고, main 에 144d930 이후 추가된 것은 문서 커밋(MERGE-77 등)뿐이라 merge 가 필요 없었다.

## 변경 파일 (3개, 줄바꿈만 바뀐 파일 없음 — `--stat` 과 `--ignore-all-space --stat` 동일)
- `src/mapping/services/mapping-commit.service.ts`
- `src/mapping/services/mapping-commit.service.spec.ts`
- `test/bom-excel-reconcile-flow.e2e-spec.ts`
- 마이그레이션·엔티티·package.json·lock·.env·프런트·vision·겉감/혼용률 코드 변경 없음.

## 검사 위치 (핵심)
- `reconcile()` 안, **요청의 모든 action 을 훑는 별도 루프**에서 검사하고, 쓰기를 하는 두 번째 루프보다 **앞**에 있다. 이 시점까지의 DB 접근은 `find`/`count` 읽기뿐이라 거부 시 쓰기가 일어나지 않는다(Item 신규 생성 포함 — `findOrCreateMaterial` 은 쓰기 루프에서만 호출).
- 예외는 `try` 안에서 throw → `catch` 가 `rollbackTransaction()` 호출 → `BadRequestException` 그대로 재전파. 트랜잭션 롤백에는 의존하지 않고 "쓰기 전 거부"가 기본이며, 롤백은 이중 안전장치다.
- 판정: `linkedPurchaseOrderWhere(styleNo, materialId)` (PR-272 와 동일, 함수 본문 diff 없음). REMOVE 는 그 행의 자재, REPLACE 는 **교체 전 기존 자재** 기준. 같은 자재는 `Map` 으로 한 번만 조회(N+1 아님, 서로 다른 자재 수만큼 count 1회).
- 거부 응답: HTTP 400, 메시지
  - `발주·입고·선적이 연결된 행은 엑셀 기준으로 제거할 수 없습니다 — <구분/자재/색상/규격 발주 N건; …>`
  - `발주·입고·선적이 연결된 행은 엑셀 기준으로 교체할 수 없습니다 — …`
  - 둘 다면 ` / ` 로 연결, 10건 초과 시 ` 외 N건`, 끝에 `. 적용된 내용은 없습니다.`
- 프런트 표시 경로: `MappingPreviewModal.tsx` handleApply catch(약 474–481행) → `getErrorMessage`(`utils/errorMessage.ts`) → `BomDiffReviewView` 의 `role="alert"` 빨간 박스(약 310–311행). 응답 `warnings` 에서 REMOVE 경고가 사라진 것에 의존하는 프런트 코드·테스트는 검색 결과 없음.
- 서버 진입점: `mapping-commit.controller.ts` 의 `POST bom-reconcile` → `reconcile()` 하나뿐(프런트 호출도 `reconcileBom` 한 곳).

## 바뀐 기존 테스트 (전/후)
- 단위 spec: `REMOVE — 행을 제거해도 … 연결 발주가 있으면 warnings에 남는다`(count=3, warnings 에 `연결된 발주(취소 제외) 3건`) → `REMOVE — 연결된 발주가 없으면 행만 제거하고 …`(count=0, `warnings` 가 `[]`).
- e2e: `REMOVE해도 자재 마스터(Item)와 기존 발주는 그대로 남는다`(201, 경고 단언, 행 제거됨) → `연결된 발주가 있는 행의 REMOVE 는 400 이고 행·자재 마스터·발주가 그대로 남는다`.
- 보조: 단위 spec `beforeEach` 에서 count 목 초기화(다른 테스트 단언 변경 없음).
- 지운 죽은 코드: REMOVE 분기 안의 건수 조회·경고 push 7줄(이제 검사 단계에서 연결되면 이미 거부되므로 도달 불가).
- 그 밖의 단언 삭제·약화·skip·only 없음. 새 정규식 0개. 추가 줄은 합성값(`Test …`, `TEST-STYLE-A`, `RCL-LINK-*`)만 사용.

## 테스트 결과 (대문자 `C:\dev\backend-api`, SQLite e2e — 운영 DB 접속 없음)
| | 이 PR 보고 수치 | 이번 실측(5409a14) |
|---|---|---|
| 백엔드 jest | 2008 (+7) | **2008 통과** (104 스위트) |
| 프런트 vitest | 1329 (+0) | **1329 통과** (114 파일) |
| e2e (`--maxWorkers=2`) | 753 (+6) | **753 통과** (94 스위트), 1회에서 통과 |
- 프런트 `tsc -b` 오류 0, 프런트 `npm run build` 성공.
- 백엔드는 `nest build` 대신 `npx tsc -p tsconfig.build.json --noEmit` 로 오류 0 만 확인(`dist` 산출물은 확인하지 않음).
- **측정 한계(정직한 기록):** 병합 직전 `origin/main` 단독 수를 새로 돌려 측정하지는 않았다. main 은 144d930 이후 문서 커밋뿐이라 코드가 같고, 하한은 MERGE-77 측정값(2001/1329/747) + 이 PR 추가 `it` 수(단위 7, e2e 6)와 실측이 정확히 일치하는 것으로 대신 확인했다.

## 열려 있는 경로와 한계 (이번 머지에서 고치지 않음)
1. 발주·자재·스타일 삭제 보호 없음(PR-274).
2. `renameMaterial`·diff 건수 표시는 같은 조건을 직접 적고 있음(공용 함수 아님).
3. 스타일 연결이 없는 발주는 연결로 세지 않음.
4. (스타일, 자재) 단위 판정이라 같은 자재의 중복 행은 모두 같이 막힘(중복 정리는 별도 경로). 같은 이름으로 REPLACE 해도 막힘.
5. 판정과 쓰기 사이 경합은 막지 않음(행 잠금 없음).
6. 실제 PostgreSQL 미확인, 클릭 동작 자동 테스트 없음.
7. 운영 규칙 "엑셀 기준으로 모두 맞추기 사용 금지"는 아래 화면 확인이 끝날 때까지 유지(이 문서가 해제하지 않음).
- 보호된 경로: boms.service `deleteItem`·`swapMaterial`, mapping-commit 의 commit 삭제 선택, `compareSalesOrderBom`, 그리고 이번 reconcile 제거·교체.

## 후속 후보
- PR-274: 발주·자재·스타일 삭제 사전 확인
- PILOT-33: 점검 SQL(사용자가 Neon 테스트 브랜치에서 실행)
- 데이터 정리 탭(삭제 기록 테이블 포함)
- 같은 자재 중복 행 정리 경로
- `renameMaterial`·diff 직접 조건의 공용 함수화

## 배포 후 확인 (사용자용)
1. 연결 발주(취소 아님)가 있는 스타일의 자재명세 엑셀을 올려 비교 화면을 연다.
2. "모두 맞추기"가 아니라, "연결 발주 ⚠"가 표시된 행 하나에 직접 "제거"를 체크 → [적용].
3. 빨간 알림 박스에 "연결된 행은 엑셀 기준으로 제거할 수 없습니다 — …"와 행 정보·발주 건수가 뜨는지 확인.
4. 자재명세 화면을 새로고침해 그 행이 남아 있는지 확인.
5. "교체"도 같은 방식으로 확인.
6. 연결 안 된 행의 제거는 이전처럼 되는지 확인.

## 롤백
fast-forward 라 머지 커밋이 없다. 커밋 `5409a14` 를 `git revert` 하면 된다(마이그레이션 없음).
