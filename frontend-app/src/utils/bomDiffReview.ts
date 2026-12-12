import type { BomDiffRow, BomSimilarPair, BomDiffExistingRow, BomDiffIncomingRow, BomReconcileAction } from '../api/mapping.service';

// PR-198: 자재명세 엑셀 업로드 저장 전 "기존 BOM과 비교" 화면의 순수 로직 — 백엔드
// bom-diff 응답(rows + similarPairs)을 화면 표 1개로 합치고, 행 유형별 기본 동작을
// 정하고, "엑셀 기준으로 모두 맞추기"가 체크만 채우고, 사람이 고른 것만 실제 적용
// 액션(bom-reconcile 요청)으로 바꾼다. 어떤 자동 확정도 하지 않는다(buildReconcileActions는
// decisions에 명시적으로 담긴 것만 변환한다).
export type BomDiffRowDecision = 'SKIP' | 'OVERWRITE' | 'ADD' | 'KEEP' | 'REMOVE' | 'REPLACE';

export interface BomDiffDraftRow {
  key: string;
  type: BomDiffRow['type'] | 'SIMILAR';
  existing?: BomDiffExistingRow;
  incoming?: BomDiffIncomingRow;
}

// rows(SAME/VALUE_DIFF/ONLY_NEW/ONLY_EXISTING)와 similarPairs(제안)를 표 1개로 합친다
// — SIMILAR 짝은 한 줄로 보여준다. 순서는 rows 먼저, similarPairs 다음(둘 다 원래 순서 유지).
export function buildBomDiffDraftRows(rows: BomDiffRow[], similarPairs: BomSimilarPair[]): BomDiffDraftRow[] {
  const fromRows: BomDiffDraftRow[] = rows.map((r, i) => ({
    key: `row-${i}`,
    type: r.type,
    existing: r.existing,
    incoming: r.incoming,
  }));
  const fromSimilar: BomDiffDraftRow[] = similarPairs.map((p, i) => ({
    key: `similar-${i}`,
    type: 'SIMILAR',
    existing: p.existing,
    incoming: p.incoming,
  }));
  return [...fromRows, ...fromSimilar];
}

// 행 유형별 기본 동작. VALUE_DIFF는 건너뜀(사람이 "엑셀 값으로 덮어쓰기"를 직접 골라야
// 함), ONLY_NEW는 추가, ONLY_EXISTING은 그대로 두기(제거는 사람이 직접 고름), SIMILAR은
// 기본 선택 없음, SAME은 할 일이 없다 — 전부 SKIP(아무 액션도 만들지 않음)으로 표현한다.
// PR-275: "일치 행 없음"(NO_MATCH)이면 새 행의 기본 동작이 추가가 아니라 건너뜀이다 — 이름이 달라
// 같은 자재가 두 번 들어가는 것을 막는다. state 를 안 주면 이전과 같다(새 행은 추가).
export function defaultDecisionFor(row: BomDiffDraftRow, state: ReapprovalState = 'NORMAL'): BomDiffRowDecision {
  switch (row.type) {
    case 'ONLY_NEW':
      return state === 'NO_MATCH' ? 'SKIP' : 'ADD';
    case 'ONLY_EXISTING':
      return 'KEEP';
    default:
      return 'SKIP';
  }
}

export function buildDefaultDecisions(rows: BomDiffDraftRow[]): Map<string, BomDiffRowDecision> {
  const state = classifyReapprovalState(summarizeBomDiff(rows));
  return new Map(rows.map((r) => [r.key, defaultDecisionFor(r, state)]));
}

// 사용자가 드롭다운에서 고른 값만 바꾼 새 Map — 다른 행의 선택은 그대로 둔다.
export function withDecision(
  decisions: Map<string, BomDiffRowDecision>,
  key: string,
  decision: BomDiffRowDecision,
): Map<string, BomDiffRowDecision> {
  const next = new Map(decisions);
  next.set(key, decision);
  return next;
}

// "엑셀 기준으로 모두 맞추기" — 체크만 채워 줄 뿐이고, 사람이 [적용]을 눌러야 저장된다.
// VALUE_DIFF→덮어쓰기, ONLY_NEW→추가, SIMILAR→교체, ONLY_EXISTING→제거.
export function applyExcelBasedDefaults(rows: BomDiffDraftRow[]): Map<string, BomDiffRowDecision> {
  const map = new Map<string, BomDiffRowDecision>();
  for (const row of rows) {
    switch (row.type) {
      case 'VALUE_DIFF':
        map.set(row.key, 'OVERWRITE');
        break;
      case 'ONLY_NEW':
        map.set(row.key, 'ADD');
        break;
      case 'ONLY_EXISTING':
        map.set(row.key, 'REMOVE');
        break;
      case 'SIMILAR':
        map.set(row.key, 'REPLACE');
        break;
      default:
        map.set(row.key, 'SKIP');
    }
  }
  return map;
}

export interface BomDiffSummary {
  same: number;
  valueDiff: number;
  onlyNew: number;
  onlyExisting: number;
  similar: number;
}

export function summarizeBomDiff(rows: BomDiffDraftRow[]): BomDiffSummary {
  const summary: BomDiffSummary = { same: 0, valueDiff: 0, onlyNew: 0, onlyExisting: 0, similar: 0 };
  for (const row of rows) {
    if (row.type === 'SAME') summary.same++;
    else if (row.type === 'VALUE_DIFF') summary.valueDiff++;
    else if (row.type === 'ONLY_NEW') summary.onlyNew++;
    else if (row.type === 'ONLY_EXISTING') summary.onlyExisting++;
    else if (row.type === 'SIMILAR') summary.similar++;
  }
  return summary;
}

// PR-275: 서버가 처음 돌려준 분류(rows)로만 판정한다 — 사용자의 드롭다운 선택(decisions)은 영향을 주지 않는다.
// NO_MATCH = 같음·값 다름·유사 짝이 0 이고 기존에만 ≥ 1 이고 새 행 ≥ 1.
// PARTIAL  = 일치(같음+값 다름+유사 짝) ≥ 1 이면서 새 행 ≥ 1 과 기존에만 ≥ 1 이 함께 있음.
// NORMAL   = 그 밖(순수 추가, 기존에만만 있음, 전부 일치 등) — 이전과 같다.
export type ReapprovalState = 'NO_MATCH' | 'PARTIAL' | 'NORMAL';

export function classifyReapprovalState(summary: BomDiffSummary): ReapprovalState {
  if (summary.onlyNew < 1 || summary.onlyExisting < 1) return 'NORMAL';
  const matched = summary.same + summary.valueDiff + summary.similar;
  return matched === 0 ? 'NO_MATCH' : 'PARTIAL';
}

export function noMatchBannerText(summary: BomDiffSummary): string {
  return `엑셀과 같은 행이 하나도 없습니다 — 기존 ${summary.onlyExisting}행과 엑셀 ${summary.onlyNew}행의 이름이 달라 보입니다. 이대로 추가하면 같은 자재가 두 번 들어갑니다. 새 행은 '건너뜀'으로 맞춰 두었습니다.`;
}

export function partialHintText(summary: BomDiffSummary): string {
  return `이름이 달라 같은 자재가 두 번 들어가는지 확인하세요 — 새 행 ${summary.onlyNew} · 기존에만 ${summary.onlyExisting}`;
}

// "적용" 직전 확인창 문구. NO_MATCH 에서 새 행을 하나라도 "추가"로 골랐을 때만 문구를 돌려주고(= 확인 필요),
// 아니면 null(확인창 없음). 기존 행 수는 제거·교체로 고르지 않은(그대로 남는) 행이다.
export function reapprovalApplyConfirmMessage(
  rows: BomDiffDraftRow[],
  decisions: Map<string, BomDiffRowDecision>,
): string | null {
  if (classifyReapprovalState(summarizeBomDiff(rows)) !== 'NO_MATCH') return null;
  const addCount = rows.filter((r) => r.type === 'ONLY_NEW' && decisions.get(r.key) === 'ADD').length;
  if (addCount === 0) return null;
  const keptCount = rows.filter((r) => r.type === 'ONLY_EXISTING' && decisions.get(r.key) !== 'REMOVE').length;
  return `같은 자재가 두 번 들어갈 수 있습니다 — 새 행 ${addCount}개를 추가하고 기존 행 ${keptCount}개는 그대로 둡니다. 계속하시겠습니까?`;
}

// 서버로 보내도 되는가: 확인이 필요 없으면 true, 필요하면 사용자가 확인해야만 true.
export function confirmReapprovalApply(
  rows: BomDiffDraftRow[],
  decisions: Map<string, BomDiffRowDecision>,
  confirmFn: (message: string) => boolean,
): boolean {
  const message = reapprovalApplyConfirmMessage(rows, decisions);
  return message === null ? true : confirmFn(message);
}

function incomingToNewItem(incoming: BomDiffIncomingRow): Record<string, unknown> {
  return {
    itemName: incoming.itemName,
    category: incoming.category ?? undefined,
    colorCode: incoming.colorCode ?? undefined,
    spec: incoming.spec ?? undefined,
    consumption: incoming.consumption ?? undefined,
    // PR-248: 엑셀 혼용률 — 비어 있으면 보내지 않는다(서버 규칙: 기존 값을 지우거나 조용히 바꾸지 않음).
    composition: incoming.composition?.trim() ? incoming.composition.trim() : undefined,
  };
}

// 사람이 고른 동작만 bom-reconcile 요청 액션으로 바꾼다 — SKIP/KEEP(동작 없음)인 행은
// 건너뛴다("동작이 없는 행은 그대로 둔다"). [적용]을 누르기 전까지는 호출되지 않는다.
export function buildReconcileActions(
  rows: BomDiffDraftRow[],
  decisions: Map<string, BomDiffRowDecision>,
): BomReconcileAction[] {
  const actions: BomReconcileAction[] = [];
  for (const row of rows) {
    const decision = decisions.get(row.key) ?? 'SKIP';
    if (decision === 'SKIP' || decision === 'KEEP') continue;
    if (decision === 'OVERWRITE' && row.existing && row.incoming) {
      actions.push({ type: 'OVERWRITE', bomItemId: row.existing.bomItemId, newItem: incomingToNewItem(row.incoming) });
    } else if (decision === 'ADD' && row.incoming) {
      actions.push({ type: 'ADD', newItem: incomingToNewItem(row.incoming) });
    } else if (decision === 'REMOVE' && row.existing) {
      actions.push({ type: 'REMOVE', bomItemId: row.existing.bomItemId });
    } else if (decision === 'REPLACE' && row.existing && row.incoming) {
      actions.push({ type: 'REPLACE', bomItemId: row.existing.bomItemId, newItem: incomingToNewItem(row.incoming) });
    }
  }
  return actions;
}
