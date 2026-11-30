# MERGE-69 — PR-264 머지 결과 (겉감 혼용률 일괄 채우기 서버 편)

## 결과
- 승인(`승인: PR-264`)에 따라 `feat/outer-fabric-composition-fill-server` 를 `main` 에 fast-forward 머지하고 푸시했습니다.
- `main`: `96f936f` → `20ae718735aeb7fa6428270f6c28705a9867b8ba` (커밋 1개, 별도 머지 커밋 없음)
- 서버만 바뀌었습니다. 마이그레이션·package/lock·프런트·새 의존성·Gemini 호출 없음. 운영 DB 를 쓰는 서버 기동·스크립트는 실행하지 않았습니다.
- **화면이 없어(PR-265) 머지 직후 새로 쓸 수 있는 기능은 없습니다.** 영향은 서버 배포와 겉감 보충(PR-258)의 잠금 코드 공용화입니다.
- 푸시할 때 저장소 이동 안내(`Klompfe/ASO-SCM-PJT`)가 나왔고 원격 주소는 바꾸지 않았습니다.
- **배포 상태와 실제 PostgreSQL 동작은 확인하지 않았습니다.**
- 이 머지는 PR-264 를 작성한 세션에서 실행했습니다. diff 와 코드를 다시 읽었지만 작성자와 분리된 검토는 아닙니다.

## 테스트
| 항목 | 머지 전 main(96f936f) 직접 측정 | 하한(측정 + 추가분) | 최종 |
|---|---|---|---|
| 백엔드 jest | 1645 | 1684 (+39) | 1684 통과 |
| 프런트 vitest | 1206 | 1206 (+0) | 1206 통과 |
| e2e `--maxWorkers=2` | 684 | 702 (+18) | 702 통과 (91 스위트) |

- e2e 는 main·최종 모두 첫 실행에서 통과했습니다.
- 최신 `origin/main` merge 는 "Already up to date" 입니다(main 에 추가된 커밋 0개).
- 프런트 `tsc -b`·build 통과.
- 작업 PC 에서 백엔드 `npm run build` 는 이번에도 종료 코드 0 이었지만 `dist` 를 만들지 않았습니다. 저장소 밖에 `--incremental false` 로 컴파일해 오류 0 과 `main.js` 출력을 확인한 결과로 갈음했습니다.
- 겉감·혼용률 회귀(겉감 점검·보충·짝·소재·혼용률 저장/인식/엑셀 스위트, 비교 화면 프런트 테스트)는 기존 테스트 파일 수정 0 으로 통과했습니다. PR-259·263 은 프런트 vitest 에 포함됩니다.

## 변경 파일 (6개, +795/−10)
- `src/mapping/utils/outer-fabric-composition-fill.util.ts` (신규)
- `src/mapping/utils/outer-fabric-composition-fill.util.spec.ts` (신규)
- `src/mapping/services/mapping-commit.outer-fabric-composition-fill.spec.ts` (신규)
- `test/outer-fabric-composition-fill-flow.e2e-spec.ts` (신규)
- `src/mapping/services/mapping-commit.service.ts`
- `src/mapping/controllers/mapping-commit.controller.ts`

공백 무시 통계는 +794/−9 입니다. 차이 1줄은 잠금 코드를 옮기며 위치·들여쓰기가 바뀐 주석 1줄이고, 줄바꿈만 바뀐 파일은 없습니다.

## 엔드포인트
- `POST /mapping/outer-fabric-composition-fill/check` — 읽기 전용
- `POST /mapping/outer-fabric-composition-fill` — 실행
- 요청 `{ styleNo, bomItems }` — PR-258 과 같은 `BomDiffRequestDto`, 전역 ValidationPipe(`whitelist`·`forbidNonWhitelisted`). 혼용률 필드는 `composition`.
- HTTP: 판정과 무관하게 200. 입력 형식 오류·허용하지 않는 필드·혼용률 500자 초과는 400, 인증 없으면 401(전역 `JwtAuthGuard`, 별도 역할 제한 없음).
- 응답 `{ data: { styleNo, eligible, applied, reason?, message, outerRowIndex?, targetBomItemId?, incomingComposition?, existingComposition?, updatedBomItemId?, info } }`. 전역 `TransformInterceptor` 가 감싸고 프런트 axios 인터셉터(`axiosInstance.ts`)가 바깥 `data` 를 벗깁니다.
- `info`: `existingRowCount, incomingRowCount, liveOuterFabricRows, incomingOuterFabricRows, outerSpec, outerConsumption, comparableOtherRows, matchedOtherRows`
- **성공 판정: `data.applied === true` 이고 `data.eligible === true`.** 그 밖은 모두 실패·거부로 처리해야 합니다.

### 사유 코드 (평가 순서)
| 순서 | 코드 | 뜻 |
|---|---|---|
| 1 | `INVALID_INPUT` | 스타일 번호 공백, 행 0개, 자재명이 문자열이 아닌 행 |
| 2 | `NOT_REGISTERED` | 미등록 스타일 |
| 3 | `NO_BOM` | 활성 BOM 없음 또는 행 0개 |
| 4 | `NO_OUTER_FABRIC_ROW` | 기존 겉감 계열 0줄 |
| 5 | `MULTIPLE_OUTER_FABRIC_ROWS` | 기존 겉감 계열 2줄 이상 |
| 6 | `INCOMING_OUTER_FABRIC_NOT_ONE` | 파일 겉감 계열이 정확히 1줄이 아님 |
| 7 | `NO_INCOMING_COMPOSITION` | 파일 겉감 혼용률이 비었거나 자리표시자 |
| 8 | `FILE_MISMATCH` | 같은 파일 가드 실패 |
| 9 | `ALREADY_FILLED_SAME` / `CONFLICT_DIFFERENT` | 이미 같은 값 / 다른 값(쓰기 0) |
| 실행 전용 | `CHANGED_DURING_RUN` | 조건부 갱신이 정확히 1행이 아니어서 롤백 |

- DB 오류는 삼키지 않고 롤백 후 500 입니다.
- 겉감 계열 판정은 기존 `isOuterFabricCategory`(`소재` 정확 일치 포함)를 재사용합니다.

## PR-258 잠금 코드 공용화 — 전/후
전(`runOuterFabricSupplement` 안, 96f936f):
```ts
let lockedBomId: number | null = null;
if (apply && style && this.dataSource.options.type === 'postgres') {
  // 동시 요청이 겹쳐 겉감 행이 둘 생기지 않도록 활성 BOM 행을 잠근다(잠금을 얻은 뒤에 아래에서 행을 다시 읽어 판정한다).
  const light = await manager.find(Bom, { where: { style: { styleNo } } });
  const pickedLight = pickActiveBom(light);
  if (pickedLight) {
    await manager.createQueryBuilder(Bom, 'b').setLock('pessimistic_write').where('b.id = :id', { id: pickedLight.id }).getOne();
    lockedBomId = pickedLight.id;
  }
}
```
후:
```ts
const lockedBomId = apply && style ? await this.lockActiveBomRow(manager, styleNo) : null;

private async lockActiveBomRow(manager: EntityManager, styleNo: string): Promise<number | null> {
  if (this.dataSource.options.type !== 'postgres') return null;
  const light = await manager.find(Bom, { where: { style: { styleNo } } });
  const picked = pickActiveBom(light);
  if (!picked) return null;
  await manager.createQueryBuilder(Bom, 'b').setLock('pessimistic_write').where('b.id = :id', { id: picked.id }).getOne();
  return picked.id;
}
```
**판단: 동작 동일.**
- 잠금 방식·대상 조회·조건·순서(스타일 조회 → 가벼운 BOM 조회 → 잠금 → 행 재조회)와 같은 트랜잭션 매니저 사용이 같습니다.
- DB 분기(PostgreSQL 만), 예외 전파(같은 `try`/`catch` 에서 롤백 후 500), 호출 인자와 `lockedBomId` 값(로그에만 사용)이 같습니다.
- 알려진 미세 차이: SQLite 실행 경로에서 도우미를 `await` 하면서 비동기 한 틱이 늘었습니다. 쿼리·결과는 같고 PostgreSQL 경로에는 해당하지 않습니다.
- 확인 방법: 저장소 밖 임시 스크립트로 96f936f 와 브랜치의 서비스를 가짜 데이터소스(DB 접속 없음)에 연결해 128개 조합(postgres/sqlite, 점검/실행, 스타일 유무, 잠금 실패, BOM 유무, 적격/부적격, 공백 스타일 번호)의 호출 순서·인자·로그·반환값을 비교했습니다. **차이 0건.** 가짜 객체 비교이므로 실제 PostgreSQL 실행 검증은 아닙니다.
- PR-258 기존 테스트(단위·e2e)는 수정 없이 통과했습니다.

## 쓰기 범위
- 점검: 트랜잭션·잠금·쓰기 없음(SELECT 만). 단위 "사전 판정: 트랜잭션을 열지 않고 적격이어도 쓰지 않는다…", e2e 흐름의 점검 전후 스냅샷 비교.
- 실행: 부분 UPDATE 하나뿐이고 엔티티 `save()` 를 쓰지 않습니다. `bom_item_details` 에는 자동 갱신 시각·버전 컬럼과 구독자가 없습니다. PostgreSQL 방언으로 만든 SQL(접속 없이 생성):
  - `UPDATE "bom_item_details" SET "composition" = $1 WHERE "id" = $2 AND "composition" IS NULL`
  - `UPDATE "bom_item_details" SET "composition" = $1 WHERE "id" = $2 AND "composition" = $3`
- **읽었던 값이 그대로일 때만 갱신**합니다. 영향 행이 정확히 1이 아니면 롤백하고 `CHANGED_DURING_RUN` 입니다. 설치된 TypeORM 의 PostgreSQL 드라이버는 `affected` 를 `rowCount` 로 채웁니다.
- e2e "점검→실행→재점검(작지/엑셀 모양)" 은 모든 엔티티 테이블의 `SELECT *`(전 컬럼·외래키)를 전후 비교해 대상 행의 `composition` 만 달라짐을 확인합니다(행 수 일치 + 기대 행 포함 비교).
- 멱등·재검증: 같은 흐름에서 두 번째 실행은 `ALREADY_FILLED_SAME`·쓰기 0. e2e "실행은 점검 결과를 믿지 않는다…", "판정과 갱신 사이에 값이 바뀌면…"(NULL·`-`).

## 같은 파일 가드 (`outer-fabric-composition-fill.util.ts`)
- 자재명은 비교하지 않습니다. 규격(앞뒤 공백만 정리, 빈 값·`N/A`·`-` 등은 값 없음)과 요척(양수만 값)만 씁니다. BOM 행에는 단위 컬럼이 없습니다.
- 겉감 행: 양쪽에 값이 있는 항목은 같아야 하고, 둘 중 하나 이상은 실제로 비교돼야 합니다.
- 나머지 행: (규격, 요척)이 똑같은 행끼리 1:1 대응. "규격 없음 + 요척 1 또는 없음"인 행은 어느 스타일에나 흔해 근거에서 뺍니다.
  - 비교 가능한 기존 행 2줄 이상: 대응 2줄 이상 **그리고** 절반 이상
  - 1줄 이하: 겉감의 규격·요척이 **둘 다** 같아야 하고, 그 1줄이 있으면 대응해야 함
- 합성 두 모양: 작지 모양(`소재`, 이름 다름)·엑셀 모양(이름 같음) 모두 정상 파일 통과, 다른 파일 거부. 테스트: 단위 "① 작지 모양…", "② 엑셀 모양…", "⑧ …다른 스타일의 파일은 거부", e2e "점검→실행→재점검(…)", "부적격이면…". e2e 의 "다른 파일" 거부 사례는 작지 모양 BOM 에 대한 것이고, 엑셀 모양의 거부는 단위 테스트로 확인합니다.
- 한계
  - **항상 거부되는 구조**: 겉감의 규격·요척 중 하나만 비교되고, 비교 가능한 나머지 행이 1줄 이하인 BOM.
  - **값이 모두 같은 다른 스타일의 파일은 구분하지 못합니다.** 스타일 식별은 요청의 `styleNo` 에 의존합니다.
  - 겉감 한 줄뿐인 BOM 은 겉감의 규격·요척 일치만으로 통과합니다.
  - 규격 표기의 대소문자·내부 공백 차이도 불일치입니다.

## 값 처리와 알려진 불일치
- 파일 값은 앞뒤 공백 제거와 자리표시자 처리만 거쳐 그대로 저장합니다(e2e "값 %p 은 변형 없이 저장" — 합성 `X/Y=60/40` 계열). 빈 값·`-`·`—`·`N/A`·`NA`·`없음`·`해당없음`·`NULL` 은 `NO_INCOMING_COMPOSITION`. 기존 값이 있으면 덮어쓰지 않습니다.
- **자리표시자 판정 불일치**: 이 기능은 기존 값 `-` 등을 비어 있음으로 보고 채웁니다(`filledComposition` → `checkComposition`). 겉감 점검은 `composition.trim() === ''` 일 때만 비어 있음으로 봅니다(`outer-fabric-audit.util.ts:140`). 그래서 그런 스타일은 점검의 "혼용률 비어 있음" 목록에 나오지 않습니다. 점검 판정은 이번에 바꾸지 않았습니다.

## 알려진 한계
- 겉감 여러 줄 스타일 미지원, 자재명 갱신 없음, 화면은 PR-265.
- **PostgreSQL 잠금 코드는 SQLite e2e 로 실행되지 않습니다.** 실제 DB 에서는 첫 사용 때 확인됩니다. 첫 사용에서 500 이 나면 서버 로그의 오류 첫 줄을 기록하고 **공용화된 잠금 코드(`lockActiveBomRow`)를 먼저 의심**합니다. 새 실행 API 의 조건부 UPDATE 도 실제 PostgreSQL 에서는 돌려 보지 않았습니다.
- BOM 행 잠금은 BOM 화면의 행 수정을 막지 않습니다(대상 칸은 조건부 갱신이 보호). 판정과 커밋 사이에 다른 경로가 겉감 행을 더 추가하는 경우는 막지 못합니다.
- 실제 데이터의 가드 통과율은 확인하지 않았습니다. 배포 후 읽기 전용 점검 API 결과로 확인합니다. `FILE_MISMATCH` 가 많으면 **기준을 바꾸기 전에 `info` 에서 어느 값이 다른지 먼저** 봅니다.
- MERGE-68 의 비교 화면 기본 삭제 위험 ①②는 이 PR 이 다루지 않았고 그대로 남습니다(프런트 변경 0).

## 배포 후 사용자 확인 (1가지)
겉감 보충이 공용 잠금 코드를 쓰게 됐으므로, Render 배포 후 **겉감 행이 없는 스타일 1개**로 "겉감 행 일괄 보충"을 한 번 실행해 500 없이 **"겉감 행 추가됨"** 이 나오는지 확인합니다. 이 실행은 실제 데이터에 겉감 행 1개를 추가합니다. 이상하면 즉시 아래 방법으로 롤백합니다.

## 롤백
fast-forward 머지라 머지 커밋이 없습니다. `git revert 20ae718735aeb7fa6428270f6c28705a9867b8ba` 후 push 합니다(force-push 금지). DB 스키마 작업은 필요 없습니다. 코드를 되돌려도 이미 추가·입력된 데이터는 남습니다.
