import { describe, it, expect, vi } from 'vitest';
import {
  applyExcelBasedDefaults,
  buildBomDiffDraftRows,
  buildDefaultDecisions,
  buildReconcileActions,
  classifyReapprovalState,
  confirmReapprovalApply,
  defaultDecisionFor,
  noMatchBannerText,
  partialHintText,
  reapprovalApplyConfirmMessage,
  summarizeBomDiff,
  withDecision,
  type BomDiffDraftRow,
} from './bomDiffReview';
import type { BomDiffRow, BomSimilarPair } from '../api/mapping.service';

// PR-275: "재승인(병합)" 비교 화면 — 일치 행이 하나도 없을 때 새 행이 자동 "추가"되어 BOM 이 두 배가 되는 것을 막는다. 합성 값만 사용.
const existingRow = (n: number) => ({
  bomItemId: n, itemName: `Test Fabric ${n}`, category: 'FABRIC', colorCode: 'N/A', spec: 'N/A', consumption: 1, linkedPoCount: 0,
});
const incomingRow = (n: number) => ({
  itemName: `TEST FABRIC ${n} (WOVEN)`, category: 'FABRIC', colorCode: 'N/A', spec: 'N/A', consumption: 1,
});

const onlyExisting = (count: number, from = 1): BomDiffRow[] =>
  Array.from({ length: count }, (_, i) => ({ type: 'ONLY_EXISTING' as const, existing: existingRow(from + i) }));
const onlyNew = (count: number, from = 1): BomDiffRow[] =>
  Array.from({ length: count }, (_, i) => ({ type: 'ONLY_NEW' as const, incoming: incomingRow(from + i) }));
const same = (n: number): BomDiffRow => ({ type: 'SAME', existing: existingRow(n), incoming: { ...incomingRow(n), itemName: existingRow(n).itemName } });

const draft = (rows: BomDiffRow[], similar: BomSimilarPair[] = []): BomDiffDraftRow[] => buildBomDiffDraftRows(rows, similar);
const stateOf = (rows: BomDiffDraftRow[]) => classifyReapprovalState(summarizeBomDiff(rows));

describe('① 일치 행 없음(NO_MATCH) — 새 행 기본 건너뜀, 기존에만 기본 그대로 두기', () => {
  const rows = draft([...onlyExisting(3), ...onlyNew(3)]);

  it('같음·값 다름·유사 짝 0, 기존에만 3, 새 행 3 → NO_MATCH', () => {
    expect(stateOf(rows)).toBe('NO_MATCH');
  });

  it('새 행 3개는 기본 "건너뜀", 기존에만 3개는 기본 "그대로 두기"', () => {
    const decisions = buildDefaultDecisions(rows);
    for (const r of rows) {
      expect(decisions.get(r.key)).toBe(r.type === 'ONLY_NEW' ? 'SKIP' : 'KEEP');
    }
  });

  it('배너 문구에 기존 3행과 엑셀 3행이 들어간다', () => {
    const text = noMatchBannerText(summarizeBomDiff(rows));
    expect(text).toContain('엑셀과 같은 행이 하나도 없습니다');
    expect(text).toContain('기존 3행과 엑셀 3행');
    expect(text).toContain("새 행은 '건너뜀'으로 맞춰 두었습니다");
  });

  it('기본값 그대로 적용하면 서버로 보낼 동작이 하나도 없다(BOM 이 늘지 않는다)', () => {
    expect(buildReconcileActions(rows, buildDefaultDecisions(rows))).toEqual([]);
  });
});

describe('② 일부만 일치(PARTIAL) — 기본값은 이전과 같고 약한 안내만', () => {
  const rows = draft([same(1), ...onlyExisting(2, 10), ...onlyNew(2, 20)]);

  it('같음 1 + 기존에만 2 + 새 행 2 → PARTIAL, 새 행 기본 "추가"', () => {
    expect(stateOf(rows)).toBe('PARTIAL');
    const decisions = buildDefaultDecisions(rows);
    for (const r of rows.filter((x) => x.type === 'ONLY_NEW')) expect(decisions.get(r.key)).toBe('ADD');
  });

  it('약한 안내 문구에 새 행·기존에만 건수가 들어간다', () => {
    expect(partialHintText(summarizeBomDiff(rows))).toBe('이름이 달라 같은 자재가 두 번 들어가는지 확인하세요 — 새 행 2 · 기존에만 2');
  });

  it('PARTIAL 에서는 새 행을 추가로 두어도 확인창이 없다', () => {
    expect(reapprovalApplyConfirmMessage(rows, buildDefaultDecisions(rows))).toBeNull();
  });
});

describe('③④⑤ 경고가 없어야 하는 경우', () => {
  it('③ 새 행만 있고 기존에만 0(순수 추가) → 기본 "추가" 유지, 경고 없음', () => {
    const rows = draft([same(1), ...onlyNew(2, 20)]);
    expect(stateOf(rows)).toBe('NORMAL');
    const decisions = buildDefaultDecisions(rows);
    for (const r of rows.filter((x) => x.type === 'ONLY_NEW')) expect(decisions.get(r.key)).toBe('ADD');
  });

  it('③ 일치 행도 없이 새 행만 있는 경우(기존에만 0)도 NORMAL — 새 BOM 에 엑셀을 얹는 경우와 같다', () => {
    const rows = draft(onlyNew(3));
    expect(stateOf(rows)).toBe('NORMAL');
    expect(defaultDecisionFor(rows[0], stateOf(rows))).toBe('ADD');
  });

  it('④ 기존에만만 있고 새 행 0 → 경고 없음', () => {
    expect(stateOf(draft(onlyExisting(3)))).toBe('NORMAL');
  });

  it('⑤ 유사 짝이 1개라도 있으면 NO_MATCH 가 아니다', () => {
    const pair: BomSimilarPair = { existing: existingRow(1), incoming: incomingRow(1) };
    const rows = draft([...onlyExisting(2, 10), ...onlyNew(2, 20)], [pair]);
    expect(stateOf(rows)).toBe('PARTIAL');
    expect(stateOf(rows)).not.toBe('NO_MATCH');
  });

  it('값 다름이 1개만 있어도 NO_MATCH 가 아니다', () => {
    const diff: BomDiffRow = { type: 'VALUE_DIFF', existing: existingRow(1), incoming: { ...incomingRow(1), itemName: existingRow(1).itemName, consumption: 2 } };
    expect(stateOf(draft([diff, ...onlyExisting(1, 10), ...onlyNew(1, 20)]))).toBe('PARTIAL');
  });

  it('단독 호출(state 없음)은 이전 동작 그대로 — 새 행은 추가', () => {
    expect(defaultDecisionFor({ key: 'k', type: 'ONLY_NEW' })).toBe('ADD');
  });
});

describe('⑥ 적용 직전 확인 — NO_MATCH 에서 새 행을 하나라도 "추가"로 골랐을 때만', () => {
  const rows = draft([...onlyExisting(3), ...onlyNew(3)]);
  const newKeys = rows.filter((r) => r.type === 'ONLY_NEW').map((r) => r.key);

  it('기본값(전부 건너뜀)이면 확인창이 필요 없고 곧바로 보낼 수 있다', () => {
    const confirmFn = vi.fn((_message: string) => false);
    expect(reapprovalApplyConfirmMessage(rows, buildDefaultDecisions(rows))).toBeNull();
    expect(confirmReapprovalApply(rows, buildDefaultDecisions(rows), confirmFn)).toBe(true);
    expect(confirmFn).not.toHaveBeenCalled();
  });

  it('새 행 하나를 "추가"로 바꾸면 확인이 필요하고, 문구에 새 행 수·기존 행 수가 들어간다', () => {
    const decisions = withDecision(buildDefaultDecisions(rows), newKeys[0], 'ADD');
    expect(reapprovalApplyConfirmMessage(rows, decisions)).toBe(
      '같은 자재가 두 번 들어갈 수 있습니다 — 새 행 1개를 추가하고 기존 행 3개는 그대로 둡니다. 계속하시겠습니까?',
    );
  });

  it('확인하지 않으면(취소) 보내지 않고, 확인하면 보낸다', () => {
    const decisions = withDecision(buildDefaultDecisions(rows), newKeys[0], 'ADD');
    const no = vi.fn((_message: string) => false);
    expect(confirmReapprovalApply(rows, decisions, no)).toBe(false);
    expect(no).toHaveBeenCalledTimes(1);
    expect(no.mock.calls[0][0]).toContain('새 행 1개');
    const yes = vi.fn((_message: string) => true);
    expect(confirmReapprovalApply(rows, decisions, yes)).toBe(true);
  });

  it('"엑셀 기준으로 모두 맞추기"도 같은 확인을 탄다', () => {
    const decisions = applyExcelBasedDefaults(rows);
    const message = reapprovalApplyConfirmMessage(rows, decisions);
    expect(message).not.toBeNull();
    expect(message).toContain('새 행 3개를 추가하고 기존 행 0개는 그대로 둡니다');
    expect(confirmReapprovalApply(rows, decisions, () => false)).toBe(false);
  });

  it('새 행을 추가로 바꿨다가 다시 건너뜀으로 되돌리면 확인이 필요 없다', () => {
    const added = withDecision(buildDefaultDecisions(rows), newKeys[0], 'ADD');
    const back = withDecision(added, newKeys[0], 'SKIP');
    expect(reapprovalApplyConfirmMessage(rows, back)).toBeNull();
  });
});

describe('⑦ 사용자의 선택은 보존되고, 분류는 처음 받은 행으로만 정해진다', () => {
  const rows = draft([...onlyExisting(2), ...onlyNew(2)]);

  it('withDecision 은 원본 Map 을 바꾸지 않고 고른 행만 바꾼다', () => {
    const base = buildDefaultDecisions(rows);
    const newKey = rows.find((r) => r.type === 'ONLY_NEW')!.key;
    const next = withDecision(base, newKey, 'ADD');
    expect(base.get(newKey)).toBe('SKIP');
    expect(next.get(newKey)).toBe('ADD');
    for (const r of rows.filter((x) => x.key !== newKey)) expect(next.get(r.key)).toBe(base.get(r.key));
  });

  it('사용자가 "추가"로 바꾼 뒤에도 같은 행으로 다시 판정하면 여전히 NO_MATCH(배너 유지)', () => {
    const decisions = withDecision(buildDefaultDecisions(rows), rows.find((r) => r.type === 'ONLY_NEW')!.key, 'ADD');
    expect(decisions.size).toBe(rows.length);
    expect(stateOf(rows)).toBe('NO_MATCH');
  });
});

describe('⑨ 서버로 보내는 동작 형식은 이전과 같다', () => {
  it('새 행을 "추가"로 고르면 기존과 같은 모양의 ADD 동작 1개가 만들어진다', () => {
    const rows = draft([...onlyExisting(1), ...onlyNew(1)]);
    const decisions = withDecision(buildDefaultDecisions(rows), rows.find((r) => r.type === 'ONLY_NEW')!.key, 'ADD');
    expect(buildReconcileActions(rows, decisions)).toEqual([
      {
        type: 'ADD',
        newItem: { itemName: 'TEST FABRIC 1 (WOVEN)', category: 'FABRIC', colorCode: 'N/A', spec: 'N/A', consumption: 1, composition: undefined },
      },
    ]);
  });
});
