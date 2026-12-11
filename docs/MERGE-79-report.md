# MERGE-79 — PR-274 머지 결과

발주·자재·스타일을 삭제하기 전에 서버가 연결된 기록을 확인하고, 있으면 400 안내로 거부한다. 서버만 변경, 마이그레이션 없음.

## 1. SHA

| 항목 | 값 |
|---|---|
| 머지 전 `origin/main` | `f19a345` |
| 머지한 head (`fix/delete-precheck`) | `76de302cfb74b5598a98ea9c86a6705ef9fef20e` |
| 방식 | fast-forward (머지 커밋 없음), `origin/main` 푸시 완료 |

브랜치가 이미 `f19a345` 를 포함하고 있어 추가 병합과 충돌은 없었다. 푸시할 때 GitHub 가 저장소 이동(`https://github.com/Klompfe/ASO-SCM-PJT.git`)을 알렸으며 원격 주소는 바꾸지 않았다.

## 2. 테스트·빌드

기준 수는 머지 전 `main`(`f19a345`)에서 직접 측정했다.

| | main 측정값 | 하한(측정값 + PR 추가분) | 최종(`76de302`) |
|---|---|---|---|
| 백엔드 jest | 2008 (104 스위트) | 2014 | 2014 (105 스위트) |
| 프런트 vitest | 1329 (114 파일) | 1329 | 1329 |
| e2e `--maxWorkers=2` | 753 (94 스위트) | 779 | 779 (95 스위트) |

- 전부 통과. `=2` 실패가 없어 `=1` 재실행은 하지 않았다.
- e2e 95개 파일 모두 `DB_TYPE=sqlite` 를 설정하며, `test/` 에 PostgreSQL 에 직접 접속하는 코드는 없다. 운영 DB 에 접속하지 않았다.
- 프런트 `tsc -b`, `npm run build` 통과.
- 백엔드 `npm run build` 는 종료코드 0 이었지만 `dist/main.js` 가 생기지 않았다. 대신 `npx tsc -p tsconfig.build.json --incremental false --outDir <저장소 밖 임시 폴더>` 를 실행해 오류 0, `main.js` 생성을 확인했다.

## 3. 변경 파일 (7개, +607 / -2)

- `src/purchase-orders/utils/delete-guards.util.ts` (새 파일)
- `src/purchase-orders/utils/delete-guards.util.spec.ts` (새 파일)
- `src/purchase-orders/purchase-orders.service.ts`
- `src/items/items.service.ts`
- `src/items/items.controller.ts`
- `src/styles/styles.service.ts`
- `test/delete-precheck-flow.e2e-spec.ts` (새 파일)

마이그레이션·엔티티·package.json·lock·`.env*`·프런트·`linked-purchase-order.util.ts`·`vision.service.ts` 변경 없음. 공백 무시 diff 통계가 동일해 줄바꿈만 바뀐 파일은 없다. 기존 테스트 파일은 하나도 수정·삭제되지 않았고 `skip`/`only` 추가도 없다. 새 정규식 0개(TypeScript 파서로 확인), 깨진 문자 0건, 테스트 값은 모두 합성값이다.

## 4. 검사 항목 대조표

### 발주 삭제

| 참조 테이블.컬럼 | FK onDelete | 처리 |
|---|---|---|
| `packing_receipts.purchaseOrderId` | CASCADE (롤·카톤·수출 서류 줄까지 연쇄) | 있으면 거부 |
| `cash_vouchers.relatedPurchaseOrderId` | NO ACTION | 있으면 거부 |
| `tx_receiving.purchaseOrderId` | NO ACTION | 있으면 거부 |
| `purchase_order_lines.purchaseOrderId` | CASCADE | 검사 안 함(발주의 일부) |

### 자재 삭제

| 참조 테이블.컬럼 | FK onDelete | 처리 |
|---|---|---|
| `purchase_order.itemId` | CASCADE | `status ≠ CANCELLED` 가 있으면 거부. 취소 발주는 위 발주 기록 3종이 있으면 거부, 없으면 함께 삭제 |
| `work_orders.itemId` | CASCADE | 있으면 거부 |
| `inventories.itemId` | CASCADE | 수량 > 0 이면 거부, 그 외 행은 함께 삭제 |
| `bom_item_details.materialId` | NO ACTION | 있으면 거부 |
| `supplier_main_items.itemId` | CASCADE | 검사 안 함(후속 후보) |

`purchase_order.status` 는 `NOT NULL DEFAULT 'PENDING'` 이라 상태가 비어 검사를 빠져나가는 행은 없다.

### 스타일 삭제

| 참조 테이블.컬럼 | FK onDelete | 처리 |
|---|---|---|
| `purchase_order.styleNo` | FK 없음 | `status ≠ CANCELLED` 가 있으면 거부. `styleNo` 가 빈 발주는 무관 |
| `export_shipment_lines.styleNo` | FK 없음 | 있으면 거부 |
| `import_shipments.styleNo` | NO ACTION | 있으면 거부 |
| `bom_master`(+ 자재명세 행), `contract`, `order_process_stages`, `order_shipments`, `style_color_size_quantities`, `style_overview` | NO ACTION | 서비스가 직접 삭제(이전 동작 그대로) |

검사는 모두 TypeORM 엔티티 조회이며 운영 코드에 새 원시 SQL 은 없다. 조건은 BOM 행 보호(`linkedPurchaseOrderWhere`)와 별개다.

## 5. 쓰기 전에 검사한다는 근거

| 삭제 | 검사 | 첫 삭제 | 거부 시 |
|---|---|---|---|
| 발주 `purchase-orders.service.ts` `remove` | 556행 | 560행 | 556~560행이 한 트랜잭션, 예외가 밖으로 전파 |
| 자재 `items.service.ts` `remove` | 331행 | 335행 | 같은 트랜잭션. 400 은 343행에서 그대로 다시 던짐 |
| 스타일 `styles.service.ts` `remove` | 146행 | 154~159행 | 트랜잭션 시작(142행) 직후 검사, 178행 rollback 후 179행 재전파 |

- 자재 미리보기(322행)와 실제 삭제(331행)는 같은 함수 `inspectItemDelete` 를 쓴다. 미리보기가 삭제 가능이어도 삭제할 때 다시 검사한다.
- `GET /items/:id/delete-preview` 는 조회만 하고, 로그인이 필요하며(전역 JWT 가드), 응답은 `{ canDelete, blockers, cancelledPurchaseOrderCount }` 로 건수와 안내 문장만 담는다.
- 새 e2e 는 거부 전·후 15개 테이블의 전체 행을 비교한다. `contract`, `order_process_stages`, `order_shipments`, `style_color_size_quantities` 4개는 비교 대상에 없다. 이 4개가 지워지지 않는다는 근거는 코드 순서(검사가 모든 삭제보다 앞, 같은 트랜잭션)다.

## 6. 거부 메시지 원문 (N 은 실행 때 채움)

**발주** — 걸린 항목만 `·` 로 나열
- `포장내역 N건·입출금전표 N건·옛 입고 기록 N건이 연결된 발주는 삭제할 수 없습니다 — 삭제하지 말고 발주를 취소 처리로 진행하세요.`
- 이미 취소된 발주: `…이 연결된 발주는 삭제할 수 없습니다 — 이미 취소 처리된 발주이니 삭제하지 말고 그대로 두세요.`

**자재** — `이 자재는 삭제할 수 없습니다 — ` 뒤에 해당 문장을 이어 붙임
- 발주: `취소되지 않은 발주 N건이 있습니다(먼저 발주를 취소 처리해 주세요).`
- 작업지시: `작업지시 N건이 있습니다(먼저 작업지시를 정리해 주세요).`
- 재고: `재고가 N건(남은 수량 N) 있습니다(먼저 재고를 정리해 주세요).`
- 자재명세: `자재명세 행 N개(스타일 N개)에서 쓰고 있습니다(먼저 자재명세에서 이 자재를 빼거나 다른 자재로 바꿔 주세요).`
- 취소 발주의 기록: `취소된 발주에 포장내역 N건·입출금전표 N건·옛 입고 기록 N건이 남아 있습니다(기록을 보존해야 하므로 이 자재는 그대로 두세요).`

**스타일** — `이 스타일은 삭제할 수 없습니다 — ` 뒤에 이어 붙임
- 발주: `취소되지 않은 발주 N건이 있습니다(먼저 발주를 취소 처리해 주세요).`
- 수출: `수출 서류 줄 N건이 있습니다(수출 기록을 보존해야 하므로 이 스타일은 그대로 두세요).`
- 수입: `수입통관 N건이 있습니다(통관 기록을 보존해야 하므로 이 스타일은 그대로 두세요).`

## 7. 삭제를 호출하는 곳 (전수)

| 위치 | 호출 |
|---|---|
| `items.controller.ts` `DELETE /items/:id` | `itemsService.remove` (로그인만) |
| `purchase-orders.controller.ts` `DELETE /purchase-orders/:id` | `poService.remove` (로그인만) |
| `styles.controller.ts` `DELETE /master-styles/:styleNo` | `stylesService.remove` (MANAGER/ADMIN) |
| 다른 서비스 | 없음 (`work-orders.service.ts` 는 `StylesService` 를 주입받지만 `remove` 는 부르지 않음) |
| `scripts/` | 없음 |
| 프런트 `frontend-app/src` | 세 API 의 DELETE 호출 0건 — 삭제 버튼 없음 |
| 테스트 | `delete-precheck-flow.e2e-spec.ts`(새), `master-style-delete-flow.e2e-spec.ts`(기존) |

- 기존 스타일 삭제 테스트가 계속 통과하는 이유: 그 테스트의 스타일에는 발주·수출 서류·수입통관이 없다.
- 자재 삭제의 실패 응답: 이전에도 성공일 때만 `{ success, message }` 를 돌려주었고 실패는 500 예외였다. 바뀐 점은 연결이 있을 때 400 예외가 나간다는 것이다. 성공 응답은 그대로다.
- 저장소 밖의 도구가 이 API 를 호출하는지는 확인할 수 없다.

## 8. 열려 있는 경로와 한계 (이번에 고치지 않음)

1. 삭제 기록·복구용 "데이터 정리" 메뉴가 없다.
2. 포장내역만 삭제하는 기능이 없다. 포장내역이 있는 발주는 취소만 가능하다.
3. 발주·자재 삭제 API 는 로그인한 누구나 호출할 수 있다(스타일만 MANAGER/ADMIN).
4. FK·CASCADE 는 그대로다. DB 를 직접 조작하면 여전히 연쇄 삭제된다.
5. 스타일을 지우면 취소 발주의 `styleNo` 문자열이 남는다.
6. 승인된 계약은 스타일 삭제 때 조용히 함께 삭제된다. 생산계약·입고 줄의 `styleNo` 문자열은 없는 스타일을 가리킨 채 남는다.
7. 검사와 삭제 사이의 경합(동시에 새 발주·기록이 생기는 경우)은 막지 못한다.
8. 실제 PostgreSQL 에서는 확인하지 않았고, 클릭 동작 자동 테스트가 없다.

검토 중 추가로 확인한 것:
- 스타일 삭제는 승인된 계약뿐 아니라 출고 기록(`order_shipments`)·공정 진행(`order_process_stages`)·색상×사이즈 수량도 함께 지운다(이전 동작 그대로).
- 수출 서류는 "줄"만 검사한다. 서류 머리의 `styleNos` 에만 적힌 스타일은 삭제가 허용되며, 서류는 지워지지 않고 문자열이 남는다.

## 9. 후속 후보

- "데이터 정리" 메뉴(삭제 기록·복구, 포장내역 단독 삭제)
- 승인된 계약이 있는 스타일의 삭제 거부 (출고 기록이 있는 경우도 함께 검토)
- 생산계약·입고 줄의 `styleNo` 정리
- 발주·자재 삭제 API 의 역할 가드(MANAGER/ADMIN)
- 공급업체 주요품목 연쇄 삭제 안내
- FK RESTRICT 단계
- 거부 시 불변 e2e 의 비교 대상에 위 4개 테이블 추가

## 10. 배포 후 확인 (사용자용)

Render 는 코드만 배포한다(마이그레이션·화면 변경 없음). 삭제 버튼이 화면에 없으므로 **화면에서 확인할 것은 없다.** 확인하고 싶다면 API 문서 화면에서 아래의 읽기 전용 조회만 한다.

**주의**
- **DELETE 라고 적힌 줄은 절대 실행하지 않는다.** 실제 데이터가 지워진다.
- 이메일·비밀번호·토큰은 대화창이나 문서에 적거나 붙여 넣지 않는다.

**순서**
1. Render 에서 배포가 끝났는지 확인한다.
2. 브라우저에서 `백엔드 주소/api` 를 연다.
3. `POST /auth/login` 줄을 펼치고 **Try it out** 을 누른 뒤, 평소 이메일과 비밀번호를 넣고 **Execute** 를 누른다.
4. 응답의 `accessToken` 값을 복사한다.
5. 화면 위쪽 **Authorize** 버튼을 누르고, 값을 붙여 넣은 뒤 **Authorize**, **Close** 를 누른다.
6. `GET /items` 줄을 펼치고 **Try it out** → `keyword` 에 발주가 있다고 알고 있는 자재 이름을 넣고 **Execute** → 그 자재의 `id` 숫자를 적어 둔다.
7. `GET /items/{id}/delete-preview` 줄을 펼치고 **Try it out** → `id` 에 그 숫자를 넣고 **Execute** 를 누른다.
8. `canDelete` 가 `false` 이고 `blockers` 에 한국어 안내 문장이 보이면 정상이다(취소되지 않은 발주가 있는 자재 기준).
9. 확인이 끝나면 브라우저 탭을 닫는다.

## 11. 롤백

fast-forward 라 머지 커밋이 없다. 이 PR 의 커밋 범위(`f19a345..76de302`, 커밋 1개)를 되돌린다. 마이그레이션이 없어 DB 작업은 필요 없다.

```
git revert --no-edit f19a345..76de302
git push origin main
```
