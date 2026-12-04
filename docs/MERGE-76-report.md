# MERGE-76 — PR-272 (발주가 연결된 BOM 행의 삭제·자재 교체를 서버에서 거부) 머지 결과

PR-272 를 작성하지 않은 새 세션에서 diff 를 직접 읽고 점검했다. 마이그레이션·새 의존성·Gemini 호출 없음. 서버를 띄우지 않았고 운영 DB 에 접속하지 않았다.

## SHA

- 머지 전 `origin/main`: `5ea69f0`
- PR head: `7cef75d` (커밋 1개)
- 머지: `git merge --ff-only` → `main` = `7cef75d`, `origin/main` 푸시 완료. 머지 커밋 없음.
- 브랜치가 `origin/main` 을 이미 포함해 Gate B 의 merge 는 "Already up to date".
- 푸시 때 GitHub 저장소 이동 안내(`Klompfe/ASO-SCM-PJT`)가 나왔다. 원격 주소는 바꾸지 않았다.

## 테스트 (`C:\dev\backend-api`)

| 구분 | main 실측(`5ea69f0`) | 하한 | 최종(`7cef75d`) |
|---|---|---|---|
| 백엔드 jest | 1989 (103 스위트) | 1989 | 1989 (103) |
| 프런트 vitest | 1320 (112 파일) | 1322 | 1322 (113) |
| e2e | 727 (92 스위트) | 736 | 736 (93) |

- e2e 는 main·PR 모두 `--maxWorkers=2` 에서 한 번에 통과. `=1` 재실행 없음.
- e2e 93개 파일 모두 `DB_TYPE='sqlite'` 를 지정한다.
- 프런트 `tsc -b`, `npm run build` 통과.
- 백엔드 `npm run build`: **성공 표시지만 `dist/main.js` 가 생기지 않는 현상이 재현됐다**(새 util 등 일부만 생성). 저장소 밖 출력으로 `tsc -p tsconfig.build.json --incremental false` 전체 컴파일을 해 갈음했다: 오류 0, `main.js` 생성, js 387개 = 비테스트 ts 387개.

## 변경 파일 (9개, +229 / -18)

- `src/boms/boms.service.ts`
- `src/boms/boms.service.spec.ts`
- `src/mapping/services/mapping-commit.service.ts`
- `src/purchase-orders/utils/linked-purchase-order.util.ts` (신규)
- `test/bom-item-delete-and-swap-flow.e2e-spec.ts`
- `test/bom-row-linked-protection.e2e-spec.ts` (신규)
- `frontend-app/src/components/ItemsManager.tsx`
- `frontend-app/src/utils/bomRowDeleteConfirm.ts` (신규)
- `frontend-app/src/utils/bomRowDeleteConfirm.test.ts` (신규)

줄바꿈만 바뀐 파일 없음. 추가된 줄의 정규식 0개(TypeScript 파서 확인), 깨진 문자 0건, skip/only 없음. 테스트 값은 합성값(`ST-1`, `PR272-*`, `PR272공급-*`, `PR272 Buyer`, `합성자재`, `합성`, `교체대상-*`, `대상N-*`, `이웃N-*`, `SYN *`, `0000.00`)과 일반 값(`베트남`, 색상 `X`/`Y`)이다.

## 보호가 추가된 서버 경로

| 경로 | 함수 | 순서 |
|---|---|---|
| `DELETE /boms/items/:id` | `BomsService.deleteItem` (`boms.service.ts:195`) | 조회(없으면 404) → 연결 건수(209) → 거부(213) → 삭제(218) |
| `PATCH /boms/items/:id/material` | `BomsService.swapMaterial` (`boms.service.ts:229`) | 조회(404) → 새 자재 확인(400) → 연결 건수(251) → 거부(254) → 저장(265) |

확인과 쓰기는 한 트랜잭션이 아니라 순서상 먼저다.

### "연결" 판정

`linkedPurchaseOrderWhere(styleNo, itemId)` = `{ styleNo, itemId, status: Not(CANCELLED) }`.

- 같은 스타일 + 같은 자재의 취소 아닌 발주. 입고 완료 포함, 선적은 발주를 거쳐 포함. 취소 발주와 스타일 미연결 발주는 제외.
- **PR-235 와 같은 함수다.** 작지 저장 삭제 보호(`mapping-commit.service.ts:446`)와 작지 비교(`:557`)는 인라인 조건을 이 함수 호출로 바꾼 것뿐이며 조건은 전과 같다.
- 같은 조건을 인라인으로 두고 있는 곳(이번에 바꾸지 않음): `renameMaterial`(`boms.service.ts:311`), 엑셀 diff(`mapping-commit.service.ts:499`), 엑셀 reconcile 제거(`:720`).

### 거부 응답

HTTP 400, DB 불변(e2e 가 BOM 행 전체와 발주 전체를 전/후 비교). `N` 은 연결 발주 건수.

- 삭제: `발주·입고·선적이 연결된 행은 삭제할 수 없습니다 — 이 스타일에 이 자재의 발주(취소 제외) N건이 있습니다.`
- 교체: `발주·입고·선적이 연결된 행은 자재를 교체할 수 없습니다 — 이 스타일에 이 자재의 발주(취소 제외) N건이 있습니다.`

### 연결 없는 행

- 삭제: 쓰기와 응답 형태가 전과 같다(`linkedPurchaseOrderCount` 는 이제 항상 0). 로그 문구만 바뀌었다.
- 교체: DB 쓰기는 전과 같다. **다만 조회에 `bom`, `bom.style` 관계가 추가돼 성공 응답 본문에 `bom`(및 `style`)이 새로 담긴다.** 화면은 이 응답 본문을 쓰지 않는다. 보고된 범위에 없던 차이라 기록한다.
- 동시 삭제: 연결된 행은 둘 다 400. 이미 지워진 행은 404. 연결 없는 행을 정확히 동시에 지우는 경우의 처리는 바뀌지 않았다(자동 테스트 없음).
- 연결된 행은 지금과 같은 자재로 "교체"해도 거부된다.

## 수정된 기존 테스트 2건

의도된 변경("연결돼 있어도 삭제된다" → 거부). 그 밖의 기존 단언 삭제·약화 없음. 연결 0건 삭제 단위 테스트는 그대로 남아 있다.

### `src/boms/boms.service.spec.ts`

전:

```ts
it('정상 삭제되고, Item(자재 마스터)은 건드리지 않으며, 같은 스타일 연결 발주(취소 제외) 건수를 함께 돌려준다', async () => {
  const result = await service.deleteItem(10);
  expect(result).toEqual({ deletedId: 10, linkedPurchaseOrderCount: 2 });
  expect(bomItemRepository.delete).toHaveBeenCalledWith(10);
```

후:

```ts
it('같은 스타일 연결 발주(취소 제외)가 있으면 400 으로 거부하고 삭제하지 않는다(PR-272)', async () => {
  await expect(service.deleteItem(10)).rejects.toThrow(BadRequestException);
  expect(bomItemRepository.delete).not.toHaveBeenCalled();
```

### `test/bom-item-delete-and-swap-flow.e2e-spec.ts`

전:

```ts
it('삭제하면 그 행만 없어지고(Item 마스터는 그대로), 연결된 발주(취소 제외) 건수를 함께 돌려준다', async () => {
  const res = await del(`/boms/items/${bomItemId}`).expect(200);
  expect(res.body.data).toEqual({ deletedId: bomItemId, linkedPurchaseOrderCount: 1 });
```

후:

```ts
it('발주를 취소한 뒤 삭제하면 그 행만 없어진다(Item 마스터·취소 발주는 그대로) — 연결 중에는 400(PR-272)', async () => {
  await del(`/boms/items/${bomItemId}`).expect(400);
  const poId = (await get('/purchase-orders').query({ styleNo }).expect(200)).body.data[0].id;
  await patch(`/purchase-orders/${poId}/status`).send({ status: 'CANCELLED' }).expect(200);

  const res = await del(`/boms/items/${bomItemId}`).expect(200);
  expect(res.body.data).toEqual({ deletedId: bomItemId, linkedPurchaseOrderCount: 0 });
```

## 화면 문구

삭제 확인창에 한 줄 추가. 새 버튼·흐름 없음. 문구는 함수(`bomRowDeleteConfirmMessage`)로 옮겼다.

전:

```
"<자재명>" 행을 이 스타일 자재명세에서 삭제합니다.
이 스타일 BOM에서만 빠집니다. 자재 마스터와 기존 발주는 그대로입니다.
계속하시겠습니까?
```

후:

```
"<자재명>" 행을 이 스타일 자재명세에서 삭제합니다.
이 스타일 BOM에서만 빠집니다. 자재 마스터와 기존 발주는 그대로입니다.
수동 필요수량·단가·혼용률·HS코드는 함께 사라지며 되돌릴 수 없습니다.
계속하시겠습니까?
```

- 서버 거부 메시지는 화면에 보인다. **같은 메시지가 두 번 뜬다**: 공통 응답 인터셉터(`axiosInstance.ts:80`)와 각 핸들러의 `catch` 가 각각 토스트를 띄우기 때문이다. 기존 구조이며 내용이 같아 영향은 작다고 판단했다.
- 삭제 성공 시 "연결된 발주 N건" 안내 분기는 이제 실행되지 않는 코드다(건수가 항상 0).

## 열려 있는 경로와 한계

1. 엑셀 reconcile 의 제거·교체는 연결된 행을 막지 않는다. 제거는 경고만 남기고 삭제한다(`mapping-commit.service.ts:716-726`). **"엑셀 기준으로 모두 맞추기"는 사용 금지.**
2. 스타일 삭제는 발주 확인 없이 BOM 행을 지운다(`styles.service.ts:130`, `:150`).
3. 발주를 삭제·취소하거나 스타일 연결을 해제하면 그 행은 다시 삭제할 수 있다.
4. 스타일에 연결되지 않은 발주는 연결로 치지 않는다.
5. 판정이 (스타일, 자재) 단위라 발주가 있는 자재의 중복 행은 모두 삭제가 거부된다. 중복 정리는 별도 경로가 필요하다.
6. 발주 확인과 삭제 사이에 새 발주가 생기는 경합은 막지 않는다.
7. 정리 도구 없음, 실제 PostgreSQL 미확인, 클릭 동작 자동 테스트 없음.

## 후속 후보

- BOM 중복 점검 화면(PR-271, 읽기 전용)
- 연결된 행의 정리(발주 연결 이동 설계). 별도의 명시적 경로로 만들고 이 PR 의 보호는 완화하지 않는다.
- 삭제 기록 테이블(마이그레이션, Neon 게이트)
- 엑셀 reconcile 제거·교체 보호
- 스타일 삭제 시 발주 확인

## 배포 후 확인 (사용자용)

Render 는 코드만 배포하고(마이그레이션 없음), 프런트는 Cloudflare Pages 가 따로 배포한다. 배포 자체는 이 세션에서 확인하지 않았다.

**먼저** 발주 목록에서 확인에 쓸 발주가 이 스타일에 연결돼 있고 취소 상태가 아닌지 확인한다. 아니면 아래 조작에서 **실제로 삭제·교체된다.**

1. 연결된 행의 "삭제" → 확인 → 거부 메시지를 캡처하고 행이 남았는지 확인한다(같은 메시지가 두 번 뜰 수 있다).
2. 아무 행의 "삭제"를 눌러 새 문장만 확인하고 **취소**한다.
3. 같은 연결 행에서 "자재 교체" → 자재 선택 → 확인 → 거부 메시지를 확인한다. 확인창에서 취소하면 서버 요청이 없어 거부가 나타나지 않는다.

## 롤백

fast-forward 라 머지 커밋이 없다. 이 PR 의 커밋 범위를 revert 한다: `git revert 5ea69f0..7cef75d`
