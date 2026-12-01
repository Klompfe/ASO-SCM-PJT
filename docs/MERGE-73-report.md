# MERGE-73 결과 — PR-267 (겉감 행 일괄 보충에 혼용률 약어 풀이 적용 + 안내 문구 정정)

작성·보강 세션과 다른 새 세션에서 diff 를 직접 읽고 점검했다. 이 문서의 혼용률 값은 모두 합성 값이다.

## 1. SHA 와 머지

| 항목 | 값 |
|---|---|
| 대상 브랜치 | `feat/outer-fabric-supplement-expand-composition` |
| PR head | `43f6e91f4160c4ab78be77af640c1fb44e8f2c64` |
| 병합 전 `main` | `ae5417c1d20d5edc7f009dd488acdc93284d73fc` (브랜치가 전부 포함 — `origin/main` merge 결과 "Already up to date", 그 뒤 main 에 추가된 커밋 없음) |
| 커밋 | `43f6e91` 1개 |
| 머지 | `git merge --ff-only` → `main` = `43f6e91`, `git push origin main` 성공 |
| 승인 | 지시서의 `승인: PR-267` |

push 때 GitHub 가 저장소 이동 안내를 보냈다. 원격 주소는 바꾸지 않았다.

## 2. 테스트

병합 전 `main`(`ae5417c`)을 체크아웃해 직접 측정했고, 하한은 측정값 + 이 PR 추가분이다. 모두 대문자 `C:\dev\backend-api` 에서 실행했다.

| 구분 | main 측정 | 추가분 | 하한 | PR 결과 |
|---|---|---|---|---|
| 백엔드 jest | 1864 (99 스위트) | +13 | 1877 | 1877 통과 (100 스위트) |
| 프런트 vitest | 1261 (109 파일) | +2 | 1263 | 1263 통과 (110 파일) |
| e2e `--maxWorkers=2` | 711 (91 스위트) | +7 | 718 | 718 통과 (91 스위트), `=1` 재실행 불필요 |

- 전체 실행은 main·PR 각각 1회다. 실패한 스위트는 없다.
- e2e 로그의 `POST /mapping/outer-fabric-supplement` 500 1건(`SQLITE_ERROR: cannot start a transaction within a transaction`)은 main 로그에도 똑같이 1건 있다. PR-258 의 동시 호출 시험 구간에서 난 것으로 보이며(로그와 시험을 개별로 대응시켜 확인하지는 않았다), 이 PR 이전부터의 로그다.
- 프런트 `tsc -b`, `npm run build`: 통과(청크 500 kB 초과 경고만).
- 백엔드 `npm run build`: **종료 코드 0 이지만 `dist` 가 만들어지지 않았다**(이 PC 에서 반복된 현상, 원인 미확정). 대신 저장소 밖에 `tsc -p tsconfig.build.json --incremental false` 로 컴파일해 오류 0, JS 384개(spec 제외 `src` TS 384개와 같음), `main.js`·`data-source.js` 생성을 확인했다.
- 테스트 DB: e2e 91개 파일 모두 `src` 를 불러오기 전에 `DB_TYPE=sqlite` 를 설정한다. 테스트 셸에서는 Gemini·Anthropic API 키를 가짜 값으로 덮어썼다. 운영 DB 에 대한 서버 기동·마이그레이션·스크립트·조회는 하지 않았다.

## 3. 변경 파일 (5개, +165 / -3)

```
A frontend-app/src/components/OuterFabricSupplementIntro.test.tsx          (+28)
M frontend-app/src/utils/outerFabricSupplement.ts                          (+1 / -1)
A src/mapping/services/mapping-commit.outer-fabric-supplement-composition.spec.ts (+88)
M src/mapping/services/mapping-commit.service.ts                           (+3 / -2)
M test/outer-fabric-supplement-flow.e2e-spec.ts                            (+45 / -0)
```

- 마이그레이션, package.json, lock, `.env*`, 데이터 파일, `composition-abbreviation.util.ts`, 겉감 일괄 채우기·점검 코드, 작지 비교·저장 화면, `vision.service.ts`, `boms.service.ts`, `prompt-reports/`, `CLAUDE.md` 는 변경 없음.
- `git diff --stat` 과 `--ignore-all-space --stat` 가 같다. 줄바꿈만 바뀐 파일은 없다.
- 변경 파일 5개: UTF-8 정상, CRLF·BOM 없음, 깨진 문자 검색 0건.
- 기존 테스트의 삭제·수정 줄 0, skip·only 추가 0, 새 정규식 0개(TypeScript 파서로 파일별 전/후 비교).
- 추가된 줄의 비율 조합은 `70/30`, `70/20`, `100`, `10/10/20/20/20/20.…` 과 그 풀이값뿐이며 모두 합성 값이다.

## 4. 서버 변경 (`mapping-commit.service.ts`, `runOuterFabricSupplement`)

전:

```ts
      // 혼용률은 PR-246 규칙의 정규화(앞뒤 공백 제거, 빈 값은 null)만 거쳐 저장한다.
      const newItem: CommitBomItemDto = { ...row, composition: cleanComposition(row.composition) ?? undefined };
```

후:

```ts
      // PR-267: 다른 저장 경로(PR-266)와 같은 규칙 — 정리(앞뒤 공백 제거, 빈 값은 null) 뒤에 약어를 푼다. 풀 수 없으면 원문 그대로
      // 저장한다(보충을 막지 않는다). 응답에는 알림 필드가 없어 따로 알리지 않는다.
      const newItem: CommitBomItemDto = { ...row, composition: compositionForStorage(cleanComposition(row.composition)).value ?? undefined };
```

- `commit()` 의 새 행 저장과 같은 호출(`compositionForStorage(cleanComposition(…))`)이며 공용 함수를 그대로 가져다 쓴다.
- 풀이 불가·`TOO_LONG` 이면 정리된 원문(앞뒤 공백 제거)이 저장되고 예외가 없다. 값이 없거나 공백뿐이면 null.
- 대상 판정·잠금·응답 필드는 diff 에 없다. 점검(check)은 쓰기 코드에 도달하기 전에 반환한다.

`bom_item_details.composition` 쓰기 지점(`src`, spec·migrations 제외 검색 기준). 이번 diff 가 바꾼 것은 3번의 보충 호출뿐이다.

1. `commit()` 새 행 저장
2. reconcile `OVERWRITE`/`REPLACE` (`applyNewItemValues`)
3. `createBomRowFromNewItem` — reconcile `ADD` 와 겉감 보충이 함께 사용
4. 겉감 혼용률 일괄 채우기 (`runOuterFabricCompositionFill` 의 UPDATE)
5. 병합 (`applyIncomingToExistingBomItem`)
6. BOM 행 직접 수정 (`boms.service.ts` `updateItem`)
7. 라벨 기본 세트 추가 (`boms.service.ts` `addLabelSet`, 항상 null)

## 5. 안내 문구 (`INTRO_TEXT`)

전:

> 이미 등록된 스타일 중 겉감 행이 없는 스타일에 겉감 행만 추가합니다. 스타일 정보·오더개요·선적일·계약·기존 자재 행은 바뀌지 않습니다. 추가된 겉감 행의 혼용률은 비어 있습니다(이후 입력).

후:

> 이미 등록된 스타일 중 겉감 행이 없는 스타일에 겉감 행만 추가합니다. 스타일 정보·오더개요·선적일·계약·기존 자재 행은 바뀌지 않습니다. 엑셀에 겉감 혼용률이 있으면 추가되는 겉감 행에 함께 채워지고(약어는 풀어서 저장하며, 풀 수 없는 값은 원문 그대로 저장), 없으면 비어 있습니다.

프런트의 비테스트 변경은 이 문자열 한 줄뿐이다.

## 6. 알려진 한계 (이번 머지에서 고치지 않음)

1. 보충 점검(check) 응답에 혼용률 필드가 없어 실행 전에 저장될 풀이값을 미리 볼 수 없다.
2. 보충 완료 안내는 "겉감 혼용률 비어 있음"으로 바뀐다고 말하지만, 혼용률이 함께 채워지면 겉감 점검 목록에서 사라진다(이 PR 이전부터의 문구 불일치).
3. 이미 약어로 저장된 값은 그대로다.
4. 클릭 동작 자동 테스트가 없다.
5. 실제 PostgreSQL·실제 엑셀 확인은 하지 않았다.

## 7. 후속 후보

- 보충 완료 안내 문구 정정
- 보충 점검 표에 혼용률 미리보기
- 이미 약어로 저장된 혼용률의 읽기 전용 조사(PR-268)와 소급 정리

## 8. 배포

마이그레이션이 없어 Render 는 코드만 배포하고, 프런트는 Cloudflare Pages 가 따로 배포한다. 이 세션에서는 배포 상태를 확인하지 않았다.

### 배포 후 확인 (사용자용)

1. 아직 보충하지 않은 "겉감 행 없음" 스타일과 그 엑셀로 "겉감 보충 점검"을 실행해 안내문과 표를 확인한다(캡처).
2. **1개 스타일만** 선택해 "겉감 행 추가"를 실행한다.
3. BOM 조회에서 겉감 혼용률이 `POLYESTER …%, …` 형태로 풀려 저장됐는지 확인한다(풀 수 없는 표기였다면 원문 그대로가 정상).

## 9. 롤백

fast-forward 라 머지 커밋이 없다. `ae5417c..43f6e91` 범위의 커밋을 revert 한다. **revert 해도 이미 풀어서 저장한 혼용률 값은 되돌아가지 않는다.**
