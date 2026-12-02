import { describe, it, expect } from 'vitest';
import logicSrc from './outerFabricCompositionFill.ts?raw';
import panelSrc from '../components/OuterFabricCompositionFillPanel.tsx?raw';
import {
  FILL_MULTI_REASONS,
  FILL_MULTI_ROW_STATUSES,
  FILL_MULTI_CONFIRM_NOTE,
  FILL_REASON_TEXT,
  checkStateFromFillRun,
  describeFillRun,
  describeMultiReason,
  interpretFillCheckResponse,
  interpretFillRunResponse,
  runFillQueue,
  summarizeFillRun,
  type FillCheckState,
} from './outerFabricCompositionFill';
import { isSelectable, runnableTargets, selectAllEligible, toggleSelection } from './outerFabricSupplement';

// PR-270: 색상별 여러 줄(다중 줄) 응답 해석·성공 판정·실행 큐 — 합성 값만, 네트워크 호출 0.
const V1 = 'X/Y=60/40';
const V2 = 'P/Q=50/50';
const bomItems = [
  { category: '겉감', itemName: 'OUT-A', colorOf: 'BEIGE', spec: 'W-150', consumption: 1.2, composition: V1 },
  { category: '겉감', itemName: 'OUT-B', colorOf: 'GREY', spec: 'W-150', consumption: 1.2, composition: V2 },
  { category: '겉감', itemName: 'OUT-C', colorOf: 'BLACK', spec: 'W-150', consumption: 1.2, composition: '  ZZ 100  ' },
  { category: '안감', itemName: 'LIN', consumption: 1 },
];
const request = { styleNo: 'SYN-M', bomItems };
const info = (over: Record<string, unknown> = {}) => ({ outerSpec: 'match', outerConsumption: 'match', comparableOtherRows: 2, matchedOtherRows: 2, ...over });

const fillRow = (id: number, idx: number, over: Record<string, unknown> = {}) => ({
  bomItemId: id, incomingIndex: idx, existingColor: 'BE', incomingColor: 'BEIGE', matchBasis: 'abbr', status: 'fill',
  specCheck: 'match', consumptionCheck: 'match', sourceComposition: V1, expandedComposition: null, expansionStatus: 'NOT_ABBREVIATION', incomingComposition: V1, ...over,
});
const threeRows = () => [
  fillRow(11, 0),
  fillRow(12, 1, { existingColor: 'GR', incomingColor: 'GREY', sourceComposition: V2, incomingComposition: V2 }),
  fillRow(13, 2, {
    existingColor: 'BK', incomingColor: 'BLACK', matchBasis: 'exact', sourceComposition: 'ZZ 100', expansionStatus: 'EXPANDED', expandedComposition: 'COTTON 100%', incomingComposition: 'COTTON 100%',
  }),
];
const multiRes = (rows: unknown[] = threeRows(), extra: Record<string, unknown> = {}) => ({
  styleNo: 'SYN-M', eligible: true, applied: false, message: 'ok', matchMode: 'multi',
  multi: { existingCount: rows.length, incomingCount: rows.length, fillCount: (rows as { status: string }[]).filter((r) => r.status === 'fill').length },
  rows, info: info({ pairChecks: [{ bomItemId: 11, incomingIndex: 0, spec: 'match', consumption: 'match' }] }), ...extra,
});
const multiNo = (reason: string, extra: Record<string, unknown> = {}) => ({
  styleNo: 'SYN-M', eligible: false, applied: false, reason, message: `m-${reason}`, matchMode: 'multi', multi: { existingCount: 3, incomingCount: 2 }, info: info(), ...extra,
});

describe('① 다중 줄 응답 해석 — 적격', () => {
  it('3줄 모두 fill → 채울 수 있음(줄별 3줄), 단일 대상 필드 없음, 줄별 값·풀이 보존', () => {
    const s = interpretFillCheckResponse(multiRes(), request);
    expect(s.status).toBe('eligible');
    expect(s.multi?.fillCount).toBe(3);
    expect(s.multi?.rows?.map((r) => r.bomItemId)).toEqual([11, 12, 13]);
    expect(s.multi?.rows?.[2]).toMatchObject({ sourceComposition: 'ZZ 100', incomingComposition: 'COTTON 100%', matchBasis: 'exact', incomingItemName: 'OUT-C' });
    expect(s.multi?.rows?.[0].sourceComposition).toBeUndefined(); // 풀지 않은 값은 원문을 따로 담지 않는다
    expect(s.targetBomItemId).toBeUndefined();
    expect(s.outerRowIndex).toBeUndefined();
    expect(s.incomingComposition).toBeUndefined();
    expect(s.info?.pairChecks).toEqual([{ bomItemId: 11, incomingIndex: 0, spec: 'match', consumption: 'match' }]);
  });

  it('일부만 fill(나머지는 건너뜀 상태)도 적격이고 fillCount 는 fill 줄 수', () => {
    const rows = [
      fillRow(11, 0),
      fillRow(12, 1, { status: 'ALREADY_FILLED_SAME', existingComposition: V2, incomingComposition: V2, sourceComposition: V2 }),
      fillRow(13, 2, { status: 'NO_INCOMING_COMPOSITION', sourceComposition: undefined, incomingComposition: undefined, expansionStatus: undefined, expandedComposition: undefined }),
    ];
    const s = interpretFillCheckResponse(multiRes(rows), request);
    expect(s.status).toBe('eligible');
    expect(s.multi?.fillCount).toBe(1);
  });

  it('fill 줄 값은 보낸 엑셀 줄과 대조한다(어긋나면 확인 필요)', () => {
    const rows = threeRows();
    rows[1] = fillRow(12, 1, { incomingComposition: 'Q/P=1/99', sourceComposition: 'Q/P=1/99' });
    expect(interpretFillCheckResponse(multiRes(rows), request).status).toBe('needsCheck');
    const swapped = threeRows();
    swapped[0] = fillRow(11, 1); // 인덱스 1 의 엑셀 값(V2)과 다른 V1 을 주장
    swapped[1] = fillRow(12, 0);
    expect(interpretFillCheckResponse(multiRes(swapped), request).status).toBe('needsCheck');
  });
});

describe('② 다중 줄 — 거부·확인 필요(fail-closed)', () => {
  it('eligible:false 이고 fill 0줄: 대표 사유별 상태와 줄 표시', () => {
    const rows = [
      fillRow(11, 0, { status: 'CONFLICT_DIFFERENT', existingComposition: 'A/B=1/2', incomingComposition: V1 }),
      fillRow(12, 1, { status: 'NO_INCOMING_COMPOSITION', sourceComposition: undefined, incomingComposition: undefined }),
    ];
    const res = multiNo('CONFLICT_DIFFERENT', { multi: { existingCount: 2, incomingCount: 2 }, rows });
    // 보낸 행이 3줄 겉감이어도 rows 는 서버가 짝지은 줄만 가진다 — 줄 수는 multi 요약과 맞아야 한다.
    const s = interpretFillCheckResponse(res, request);
    expect(s).toMatchObject({ status: 'conflict', reason: 'CONFLICT_DIFFERENT' });
    expect(s.multi?.rows).toHaveLength(2);
    const unrec = [fillRow(11, 0, { status: 'COMPOSITION_UNRECOGNIZED', sourceComposition: V1, incomingComposition: undefined })];
    expect(interpretFillCheckResponse(multiNo('COMPOSITION_UNRECOGNIZED', { multi: { existingCount: 1, incomingCount: 1 }, rows: unrec }), request)).toMatchObject({ status: 'unrecognized' });
    const same = [fillRow(11, 0, { status: 'ALREADY_FILLED_SAME', existingComposition: V1, incomingComposition: V1 })];
    expect(interpretFillCheckResponse(multiNo('ALREADY_FILLED_SAME', { multi: { existingCount: 1, incomingCount: 1 }, rows: same }), request)).toMatchObject({ status: 'alreadyFilled' });
    const none = [fillRow(11, 0, { status: 'NO_INCOMING_COMPOSITION', sourceComposition: undefined, incomingComposition: undefined })];
    expect(interpretFillCheckResponse(multiNo('NO_INCOMING_COMPOSITION', { multi: { existingCount: 1, incomingCount: 1 }, rows: none }), request)).toMatchObject({ status: 'notPossible' });
  });

  it('eligible:true 인데 fill 0줄 / fillCount 불일치 / 줄 수 불일치 / 8줄 초과 / 형식 이상 / 알 수 없는 줄 상태 → 확인 필요', () => {
    const noFill = [fillRow(11, 0, { status: 'NO_INCOMING_COMPOSITION', sourceComposition: undefined, incomingComposition: undefined })];
    const nine = Array.from({ length: 9 }, (_, i) => fillRow(100 + i, i % 3));
    const bads: unknown[] = [
      multiRes(noFill),
      multiRes(threeRows(), { multi: { existingCount: 3, incomingCount: 3, fillCount: 2 } }),
      multiRes(threeRows(), { multi: { existingCount: 4, incomingCount: 4, fillCount: 3 } }),
      multiRes(threeRows(), { multi: { existingCount: 3, incomingCount: 2, fillCount: 3 } }),
      multiRes(threeRows(), { multi: undefined }),
      multiRes(nine, { multi: { existingCount: 9, incomingCount: 9, fillCount: 9 } }),
      multiRes([]), multiRes(threeRows(), { rows: 'x' }), multiRes(threeRows(), { rows: undefined }),
      multiRes([fillRow(11, 0), fillRow(11, 1), fillRow(13, 2)]), // bomItemId 중복
      multiRes([fillRow(11, 0), fillRow(12, 0), fillRow(13, 2)]), // incomingIndex 중복
      multiRes([fillRow(11, 0), fillRow(12, 1), fillRow(13, 7)]), // 보내지 않은 행
      multiRes([fillRow(11, 0), fillRow(12, 1, { status: 'SOMETHING_NEW' }), fillRow(13, 2)]),
      multiRes([fillRow(0, 0), fillRow(12, 1), fillRow(13, 2)]),
      multiRes([fillRow(11, 0, { existingColor: '' }), fillRow(12, 1), fillRow(13, 2)]),
      multiRes([fillRow(11, 0, { incomingColor: undefined }), fillRow(12, 1), fillRow(13, 2)]),
      multiRes([fillRow(11, 0, { matchBasis: 'guess' }), fillRow(12, 1), fillRow(13, 2)]),
      multiRes([fillRow(11, 0, { specCheck: 'maybe' }), fillRow(12, 1), fillRow(13, 2)]),
      multiRes([fillRow(11, 0, { incomingComposition: undefined }), fillRow(12, 1), fillRow(13, 2)]),
      multiRes(threeRows(), { info: undefined }),
      multiRes(threeRows(), { reason: 'FILE_MISMATCH' }),
      multiRes(threeRows(), { applied: true }),
      multiRes(threeRows(), { styleNo: 'OTHER' }),
      multiRes(threeRows(), { targetBomItemId: 7 }), // 단일 대상 필드가 섞이면 모순
      multiRes(threeRows(), { outerRowIndex: 0 }),
      multiRes(threeRows(), { incomingComposition: V1 }),
      { data: multiRes() }, // 벗기지 않은 모양
    ];
    for (const res of bads) expect(interpretFillCheckResponse(res, request).status).toBe('needsCheck');
  });

  it('기존 값이 있는 줄은 서버 원문이 보낸 값과 같아야 한다', () => {
    const rows = [fillRow(11, 0, { status: 'CONFLICT_DIFFERENT', existingComposition: 'A/B=1/2', incomingComposition: V1, sourceComposition: 'tampered' })];
    expect(interpretFillCheckResponse(multiNo('CONFLICT_DIFFERENT', { multi: { existingCount: 1, incomingCount: 1 }, rows }), request).status).toBe('needsCheck');
    const noExisting = [fillRow(11, 0, { status: 'CONFLICT_DIFFERENT', existingComposition: undefined, incomingComposition: V1 })];
    expect(interpretFillCheckResponse(multiNo('CONFLICT_DIFFERENT', { multi: { existingCount: 1, incomingCount: 1 }, rows: noExisting }), request).status).toBe('needsCheck');
  });

  it('대표 사유와 줄 상태가 어긋나거나 fill 줄이 섞이면 확인 필요, 알 수 없는 사유·단일 경로 사유도 확인 필요', () => {
    const rows = [fillRow(11, 0, { status: 'NO_INCOMING_COMPOSITION', sourceComposition: undefined, incomingComposition: undefined })];
    const one = { existingCount: 1, incomingCount: 1 };
    expect(interpretFillCheckResponse(multiNo('CONFLICT_DIFFERENT', { multi: one, rows }), request).status).toBe('needsCheck');
    expect(interpretFillCheckResponse(multiNo('NO_INCOMING_COMPOSITION', { multi: one, rows: [fillRow(11, 0)] }), request).status).toBe('needsCheck');
    for (const reason of ['SOMETHING_NEW', 'NOT_REGISTERED', 'NO_BOM', 'INVALID_INPUT', 'CHANGED_DURING_RUN', 'MULTIPLE_OUTER_FABRIC_ROWS', undefined]) {
      expect(interpretFillCheckResponse(multiNo(reason as string), request).status).toBe('needsCheck');
    }
  });
});

describe('③ matchMode 없음/single → 기존 해석 그대로', () => {
  const single = (extra: Record<string, unknown> = {}) => ({
    styleNo: 'SYN-1', eligible: true, applied: false, message: 'ok', outerRowIndex: 0, targetBomItemId: 7, incomingComposition: V1, info: info(), ...extra,
  });
  const req1 = { styleNo: 'SYN-1', bomItems: [{ composition: V1 }] };
  it('matchMode 없음·undefined·"single" 은 단일 경로 결과(multi 없음)이고 같은 결과다', () => {
    const base = interpretFillCheckResponse(single(), req1);
    expect(base).toMatchObject({ status: 'eligible', targetBomItemId: 7, outerRowIndex: 0, incomingComposition: V1 });
    expect(base.multi).toBeUndefined();
    expect(interpretFillCheckResponse(single({ matchMode: undefined }), req1)).toEqual(base);
    expect(interpretFillCheckResponse(single({ matchMode: 'single' }), req1)).toEqual(base);
  });
  it('다중 줄 사유 코드는 matchMode 가 multi 가 아니면 알 수 없는 사유 → 확인 필요', () => {
    for (const reason of FILL_MULTI_REASONS) {
      const res = { styleNo: 'SYN-1', eligible: false, applied: false, reason, message: 'm', info: info() };
      expect(interpretFillCheckResponse(res, req1).status).toBe('needsCheck');
    }
  });
});

describe('④ 새 사유 4종 — 문구·색상 목록', () => {
  it.each([...FILL_MULTI_REASONS])('%s → 채울 수 없음(선택 불가), 문구 있음', (reason) => {
    const s = interpretFillCheckResponse(multiNo(reason), request);
    expect(s).toMatchObject({ status: 'notPossible', reason });
    expect(isSelectable({ check: s }, new Set(), 'k')).toBe(false);
    expect(describeMultiReason(reason, s.multi)).not.toBe('');
  });
  it('원문 그대로의 문구', () => {
    expect(describeMultiReason('OUTER_ROWS_TOO_MANY')).toBe('겉감이 8줄을 넘어 채울 수 없습니다.');
    expect(describeMultiReason('OUTER_ROW_COUNT_MISMATCH', { existingCount: 3, incomingCount: 2 })).toBe('시스템 겉감 3줄, 엑셀 겉감 2줄로 줄 수가 달라 채울 수 없습니다');
    expect(describeMultiReason('OUTER_COLOR_NO_MATCH')).toBe('색상으로 줄을 짝지을 수 없습니다. 직접 입력해 주세요.');
    expect(describeMultiReason('OUTER_COLOR_AMBIGUOUS')).toBe('같은 색상이 겹치거나 짝이 여러 가지로 나와 채울 수 없습니다. 직접 입력해 주세요.');
    expect(FILL_REASON_TEXT.OUTER_ROWS_TOO_MANY).toBeTruthy();
  });
  it('색상 목록이 오면 양쪽 모두 담고, 형식이 이상하면 목록만 생략한다(상태는 유지)', () => {
    const colors = {
      multi: {
        existingCount: 2, incomingCount: 2,
        existingColors: [{ bomItemId: 11, color: 'BE' }, { bomItemId: 12, color: null }],
        incomingColors: [{ index: 0, color: 'BEIGE' }, { index: 1, color: 'GREY' }],
      },
    };
    const s = interpretFillCheckResponse(multiNo('OUTER_COLOR_NO_MATCH', colors), request);
    expect(s.multi?.existingColors).toEqual([{ bomItemId: 11, color: 'BE' }, { bomItemId: 12, color: null }]);
    expect(s.multi?.incomingColors).toHaveLength(2);
    const broken = interpretFillCheckResponse(multiNo('OUTER_COLOR_NO_MATCH', { multi: { ...colors.multi, existingColors: [{ bomItemId: 'x', color: 1 }] } }), request);
    expect(broken.status).toBe('notPossible');
    expect(broken.multi?.existingColors).toBeUndefined();
  });
  it('줄 수가 이상한 요약은 확인 필요', () => {
    expect(interpretFillCheckResponse(multiNo('OUTER_ROW_COUNT_MISMATCH', { multi: { existingCount: -1, incomingCount: 2 } }), request).status).toBe('needsCheck');
    expect(interpretFillCheckResponse(multiNo('OUTER_ROW_COUNT_MISMATCH', { multi: { existingCount: 'x', incomingCount: 2 } }), request).status).toBe('needsCheck');
  });
});

describe('⑥ FILE_MISMATCH(다중 줄) — 짝별 표시', () => {
  it('pairChecks 를 담아 mismatch 로 매핑하고, info 가 없으면 확인 필요', () => {
    const pairChecks = [{ bomItemId: 11, incomingIndex: 0, spec: 'mismatch', consumption: 'match' }, { bomItemId: 12, incomingIndex: 1, spec: 'match', consumption: 'match' }];
    const s = interpretFillCheckResponse(multiNo('FILE_MISMATCH', { multi: { existingCount: 2, incomingCount: 2 }, info: info({ outerSpec: 'mismatch', pairChecks }) }), request);
    expect(s).toMatchObject({ status: 'mismatch', reason: 'FILE_MISMATCH' });
    expect(s.info?.pairChecks).toEqual(pairChecks);
    expect(interpretFillCheckResponse(multiNo('FILE_MISMATCH', { info: undefined }), request).status).toBe('needsCheck');
  });
  it('pairChecks 형식이 이상하면 짝별 표시만 생략한다', () => {
    const s = interpretFillCheckResponse(multiNo('FILE_MISMATCH', { info: info({ pairChecks: [{ bomItemId: 1 }] }) }), request);
    expect(s.status).toBe('mismatch');
    expect(s.info?.pairChecks).toBeUndefined();
  });
});

describe('⑧ 선택 가능 규칙', () => {
  it('적격(eligible)인 다중 줄 스타일만 선택·전체 선택·실행 대상이 된다', () => {
    const ok = interpretFillCheckResponse(multiRes(), request);
    const no = interpretFillCheckResponse(multiNo('OUTER_COLOR_AMBIGUOUS'), request);
    const bad = interpretFillCheckResponse(multiRes(threeRows(), { multi: undefined }), request);
    const rows = [{ key: 'a', check: ok }, { key: 'b', check: no }, { key: 'c', check: bad }];
    expect(selectAllEligible(rows, new Set())).toEqual(new Set(['a']));
    expect(toggleSelection(new Set(), rows, new Set(), 'b')).toEqual(new Set());
    expect(runnableTargets(rows, new Set(['a', 'b', 'c']), new Set()).map((r) => r.key)).toEqual(['a']);
    expect(runnableTargets(rows, new Set(['a']), new Set(['a']))).toEqual([]); // 성공한 스타일은 다시 보내지 않는다
  });
});

describe('⑨ 실행 성공 판정 — applied&&eligible + updatedBomItemIds 길이', () => {
  const run = (extra: Record<string, unknown> = {}) => ({
    styleNo: 'SYN-M', eligible: true, applied: true, matchMode: 'multi', multi: { existingCount: 3, incomingCount: 3, fillCount: 3 }, updatedBomItemIds: [11, 12, 13], ...extra,
  });
  it('길이가 fillCount 와 같은 배열일 때만 성공(N줄 채움)', () => {
    const r = interpretFillRunResponse(run(), 3);
    expect(r).toMatchObject({ kind: 'filled', lines: 3 });
    expect(describeFillRun(r)).toBe('성공(3줄 채움)');
  });
  it.each([
    ['길이 부족', { updatedBomItemIds: [11, 12] }],
    ['길이 초과', { updatedBomItemIds: [11, 12, 13, 14] }],
    ['누락', { updatedBomItemIds: undefined }],
    ['배열 아님', { updatedBomItemIds: '11,12,13' }],
    ['id 이상', { updatedBomItemIds: [11, 12, 'x'] }],
    ['id 중복', { updatedBomItemIds: [11, 11, 12] }],
    ['단일 필드만(updatedBomItemId)', { updatedBomItemIds: undefined, updatedBomItemId: 11 }],
    ['matchMode 없는 성공 응답', { matchMode: undefined }],
  ])('%s → 성공으로 세지 않고 확인 필요', (_name, extra) => {
    const r = interpretFillRunResponse(run(extra), 3);
    expect(r).toMatchObject({ kind: 'failed', reason: 'LINES_MISMATCH' });
    expect(describeFillRun(r)).toContain('다시 점검하세요');
    expect(checkStateFromFillRun(r)).toMatchObject({ status: 'needsCheck' });
    expect(summarizeFillRun([r]).failed).toBe(1);
  });
  it('점검은 단일 줄이었는데 다중 줄 성공이 오면(그 반대도) 성공으로 세지 않는다', () => {
    expect(interpretFillRunResponse(run(), undefined)).toMatchObject({ kind: 'failed', reason: 'LINES_MISMATCH' });
  });
  it('단일 줄 성공 판정은 그대로(applied&&eligible)', () => {
    expect(interpretFillRunResponse({ styleNo: 's', eligible: true, applied: true, updatedBomItemId: 7 })).toMatchObject({ kind: 'filled' });
    expect(describeFillRun({ kind: 'filled' })).toBe('혼용률 채움');
    expect(interpretFillRunResponse({ eligible: true, applied: false }, 3).kind).toBe('failed');
    expect(interpretFillRunResponse({ eligible: false, applied: true }, 3).kind).toBe('failed');
  });
  it('CHANGED_DURING_RUN(전체 취소)은 거부로 표시', () => {
    const r = interpretFillRunResponse({ styleNo: 'SYN-M', eligible: false, applied: false, reason: 'CHANGED_DURING_RUN', matchMode: 'multi' }, 3);
    expect(r).toMatchObject({ kind: 'rejected', reason: 'CHANGED_DURING_RUN' });
    expect(describeFillRun(r)).toBe('실행 중 값이 바뀌어 채우지 않았습니다(전체 취소됨). 다시 점검하세요.');
    // 단일 줄 응답의 같은 사유는 기존 문구 그대로
    expect(describeFillRun(interpretFillRunResponse({ styleNo: 's', eligible: false, applied: false, reason: 'CHANGED_DURING_RUN' }))).toBe('실행 중 값이 바뀌어 채우지 않았습니다. 다시 점검하세요.');
    expect(checkStateFromFillRun(r)).toMatchObject({ status: 'needsCheck' });
  });
  it('실행 시점의 다중 줄 사유 거부는 채우지 않음으로 표시', () => {
    const r = interpretFillRunResponse({ styleNo: 'SYN-M', eligible: false, applied: false, reason: 'OUTER_COLOR_AMBIGUOUS', matchMode: 'multi', multi: { existingCount: 2, incomingCount: 2 } }, 2);
    expect(r).toMatchObject({ kind: 'rejected', reason: 'OUTER_COLOR_AMBIGUOUS' });
    expect(checkStateFromFillRun(r)).toMatchObject({ status: 'notPossible' });
    // matchMode 없이 다중 줄 사유만 오면 알 수 없는 응답
    expect(interpretFillRunResponse({ styleNo: 'SYN-M', eligible: false, applied: false, reason: 'OUTER_COLOR_AMBIGUOUS' }, 2).kind).toBe('failed');
  });
});

describe('⑩ 순차 실행 규칙이 다중 줄 스타일에도 동일', () => {
  type Row = { key: string; multi?: number };
  const okRes = (n: number) => ({ eligible: true, applied: true, matchMode: 'multi', updatedBomItemIds: Array.from({ length: n }, (_, i) => 10 + i) });
  const expected = (r: Row) => r.multi;
  it('한 번에 하나씩, 한 건이 실패해도 계속, 줄 수 불일치는 성공이 아님', async () => {
    const rows: Row[] = [{ key: 'a', multi: 3 }, { key: 'b', multi: 2 }, { key: 'c', multi: 2 }];
    let active = 0; let maxActive = 0; const order: string[] = [];
    const { outcomes, abort } = await runFillQueue(rows, async (r) => {
      active++; maxActive = Math.max(maxActive, active); order.push(r.key);
      await new Promise((res) => setTimeout(res, 1));
      active--;
      if (r.key === 'b') return okRes(1); // 2줄 예상인데 1줄
      return okRes(r.multi as number);
    }, undefined, undefined, expected);
    expect(maxActive).toBe(1);
    expect(order).toEqual(['a', 'b', 'c']);
    expect(abort).toBeNull();
    expect(outcomes.map((o) => o.result.kind)).toEqual(['filled', 'failed', 'filled']);
    expect(outcomes.map((o) => o.result.lines)).toEqual([3, undefined, 2]);
  });
  it('5xx 연속 2회면 남은 스타일은 보내지 않는다', async () => {
    const rows: Row[] = [{ key: 'a', multi: 2 }, { key: 'b', multi: 2 }, { key: 'c', multi: 2 }];
    const sent: string[] = [];
    const { outcomes, abort } = await runFillQueue(rows, async (r) => {
      sent.push(r.key);
      throw { response: { status: 503 } };
    }, undefined, undefined, expected);
    expect(abort).toBe('serverErrors');
    expect(sent).toEqual(['a', 'b']);
    expect(outcomes.map((o) => o.result.kind)).toEqual(['serverError', 'serverError', 'notRun']);
  });
  it('401 이면 즉시 중단', async () => {
    const rows: Row[] = [{ key: 'a', multi: 2 }, { key: 'b', multi: 2 }];
    const sent: string[] = [];
    const { outcomes, abort } = await runFillQueue(rows, async (r) => {
      sent.push(r.key);
      throw { response: { status: 401 } };
    }, undefined, undefined, expected);
    expect(abort).toBe('authExpired');
    expect(sent).toEqual(['a']);
    expect(outcomes[1].result.kind).toBe('notRun');
  });
  it('구/신 응답 혼합 목록: 단일 줄 스타일(expected 없음)과 다중 줄 스타일이 각자의 규칙으로 판정된다', async () => {
    const rows: Row[] = [{ key: 'single' }, { key: 'multi', multi: 2 }];
    const { outcomes } = await runFillQueue(rows, async (r) => (r.key === 'single' ? { eligible: true, applied: true, updatedBomItemId: 5 } : okRes(2)), undefined, undefined, expected);
    expect(outcomes.map((o) => o.result.kind)).toEqual(['filled', 'filled']);
    expect(outcomes[0].result.lines).toBeUndefined();
    expect(outcomes[1].result.lines).toBe(2);
  });
});

describe('⑦ 계약 — 서버 유니온과 대조, ⑫ 저장소 접근 없음', () => {
  it('프런트의 다중 줄 사유 4종·줄 상태 5종이 서버 파일의 타입과 같다(서버에 새 코드가 생기면 실패)', async () => {
    const server = (await import('../../../src/mapping/utils/outer-fabric-composition-fill.util.ts?raw')).default;
    const grab = (marker: string): string[] => {
      const at = server.indexOf(marker);
      expect(at).toBeGreaterThan(-1);
      const end = server.indexOf(';', at);
      return [...server.slice(at, end).matchAll(/'([A-Za-z_]+)'/g)].map((m) => m[1]).sort();
    };
    expect(grab('export type OuterFabricMultiFillReason')).toEqual([...FILL_MULTI_REASONS].sort());
    expect(grab('export type FillMultiRowStatus')).toEqual([...FILL_MULTI_ROW_STATUSES].sort());
    expect(server).toContain("matchMode?: 'multi'");
    // 서버 다중 줄 사유 문구 목록에도 같은 코드만 있다.
    for (const code of FILL_MULTI_REASONS) expect(server).toContain(`${code}:`);
    // 성공 응답의 줄 목록 필드 이름(서버 서비스가 돌려주는 이름과 같아야 한다).
    const service = (await import('../../../src/mapping/services/mapping-commit.service.ts?raw')).default;
    expect(service).toContain('updatedBomItemIds: updatedIds');
    expect(service).toContain('updatedBomItemIds?: number[]');
  });
  it('화면 쪽 코드는 저장소(localStorage·sessionStorage)를 쓰지 않는다', () => {
    for (const src of [logicSrc, panelSrc]) {
      expect(src).not.toMatch(/localStorage|sessionStorage|indexedDB/);
    }
  });
  it('확인 문구 원문', () => {
    expect(FILL_MULTI_CONFIRM_NOTE).toBe(
      '색상별 겉감 줄은 위 표의 짝대로 줄마다 혼용률 칸만 채웁니다. 이미 값이 있는 줄·엑셀에 혼용률이 없는 줄은 바뀌지 않습니다. 한 줄이라도 실행 중 값이 바뀌면 그 스타일은 전부 취소됩니다. 처음에는 1개 스타일만 선택해 결과를 확인하세요.',
    );
  });
  it('FillCheckState 타입이 다중 줄 필드를 가진다(컴파일 확인용)', () => {
    const s: FillCheckState = { status: 'eligible', multi: { existingCount: 1, incomingCount: 1 } };
    expect(s.multi?.existingCount).toBe(1);
  });
});
