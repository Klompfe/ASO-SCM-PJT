import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { OuterFabricCompositionFillView, type FillViewProps, type FillRow } from './OuterFabricCompositionFillPanel';
import type { ParsedStyleResult } from '../api/mapping.service';
import { NOTICE_CODE_LABELS, noticeCodeLabel } from '../utils/commitNotices';
import { isSelectable, selectAllEligible } from '../utils/outerFabricSupplement';
import {
  ABBREVIATION_NOTICE,
  EQUIVALENCE_NOTE,
  FILL_REASON_TO_STATUS,
  checkStateFromFillRun,
  describeExpansionDetail,
  describeFillRun,
  interpretFillCheckResponse,
  interpretFillRunResponse,
  unrecognizedMessage,
  type FillCheckState,
} from '../utils/outerFabricCompositionFill';

// PR-266: 약어 풀이 표시(화면 편). 합성 비율만.
const RAW = 'P/SP=70/30%';
const EXPANDED = 'POLYESTER 70%, POLYURETHANE 30%';
const request = { styleNo: 'SYN-1', bomItems: [{ composition: ` ${RAW} ` }] };
const info = { outerSpec: 'match', outerConsumption: 'match', comparableOtherRows: 2, matchedOtherRows: 2 };
const eligible = (extra: Record<string, unknown> = {}) => ({
  styleNo: 'SYN-1', eligible: true, applied: false, outerRowIndex: 0, targetBomItemId: 7, info,
  incomingComposition: EXPANDED, sourceComposition: RAW, expandedComposition: EXPANDED, expansionStatus: 'EXPANDED', ...extra,
});
const unrecognized = (extra: Record<string, unknown> = {}) => ({
  styleNo: 'SYN-1', eligible: false, applied: false, reason: 'COMPOSITION_UNRECOGNIZED', outerRowIndex: 0, targetBomItemId: 7, info,
  sourceComposition: RAW, expandedComposition: null, expansionStatus: 'UNRECOGNIZED', expansionDetail: 'SUM_NOT_100', ...extra,
});

describe('점검 응답 해석 (PR-266)', () => {
  it('EXPANDED: 채울 값은 풀이값, 원문을 함께 담는다', () => {
    expect(interpretFillCheckResponse(eligible(), request)).toMatchObject({ status: 'eligible', incomingComposition: EXPANDED, sourceComposition: RAW });
  });

  it('NOT_ABBREVIATION: 원문이 채울 값이고 원문 줄을 따로 만들지 않는다', () => {
    const state = interpretFillCheckResponse(eligible({ incomingComposition: RAW, expandedComposition: null, expansionStatus: 'NOT_ABBREVIATION' }), request);
    expect(state).toMatchObject({ status: 'eligible', incomingComposition: RAW });
    expect(state.sourceComposition).toBeUndefined();
  });

  it('새 필드가 없는 응답(이전 서버)은 이전처럼: 채울 값이 보낸 값과 같을 때만', () => {
    const old = (incomingComposition: string) => ({ styleNo: 'SYN-1', eligible: true, applied: false, outerRowIndex: 0, targetBomItemId: 7, info, incomingComposition });
    expect(interpretFillCheckResponse(old(RAW), request).status).toBe('eligible');
    expect(interpretFillCheckResponse(old(EXPANDED), request).status).toBe('needsCheck');
  });

  it('앞뒤가 맞지 않으면 확인 필요(선택 불가)', () => {
    for (const bad of [
      eligible({ sourceComposition: 'P/SP=75/25' }), // 보낸 값과 다른 원문
      eligible({ sourceComposition: undefined }),
      eligible({ expandedComposition: 'POLYESTER 75%, POLYURETHANE 25%' }),
      eligible({ expandedComposition: null }),
      eligible({ expansionStatus: 'UNRECOGNIZED' }),
      eligible({ expansionStatus: 'SOMETHING' }),
      eligible({ expansionStatus: undefined }),
      eligible({ expansionStatus: 'NOT_ABBREVIATION' }), // 원문과 다른 채울 값
      eligible({ outerRowIndex: 3 }),
      unrecognized({ sourceComposition: undefined }),
      unrecognized({ sourceComposition: 'X/Y=60/40' }),
      unrecognized({ outerRowIndex: undefined }),
      unrecognized({ applied: true }),
      unrecognized({ reason: 'COMPOSITION_SOMETHING' }),
    ]) {
      expect(interpretFillCheckResponse(bad, request).status).toBe('needsCheck');
    }
  });

  it('COMPOSITION_UNRECOGNIZED → 약어 해석 불가(선택 불가)', () => {
    expect(FILL_REASON_TO_STATUS.COMPOSITION_UNRECOGNIZED).toBe('unrecognized');
    const state = interpretFillCheckResponse(unrecognized(), request);
    expect(state).toMatchObject({ status: 'unrecognized', sourceComposition: RAW, expansionDetail: 'SUM_NOT_100' });
    const rows = [{ key: 'A', check: state }];
    expect(isSelectable(rows[0], new Set(), 'A')).toBe(false);
    expect(selectAllEligible(rows, new Set()).size).toBe(0);
  });

  it('실행 응답: 해석 불가 거부는 성공이 아니고 행 상태가 바뀐다', () => {
    const r = interpretFillRunResponse(unrecognized());
    expect(r).toMatchObject({ kind: 'rejected', reason: 'COMPOSITION_UNRECOGNIZED' });
    expect(checkStateFromFillRun(r)).toMatchObject({ status: 'unrecognized', sourceComposition: RAW });
    expect(describeFillRun(r)).toContain('해석할 수 없어 채우지 않습니다');
    expect(interpretFillRunResponse(eligible({ applied: true })).kind).toBe('filled');
  });

  it('사유 세부 설명 — 모르는 코드는 보여 주지 않는다', () => {
    expect(describeExpansionDetail('UNKNOWN_CODE')).toBe('사전에 없는 약어가 있습니다');
    expect(describeExpansionDetail('NEW')).toBeNull();
    expect(describeExpansionDetail('toString')).toBeNull();
    expect(describeExpansionDetail(undefined)).toBeNull();
  });
});

const style: ParsedStyleResult = { sheetName: 's', styleNo: 'A-1', matchStatus: null, bomItems: [{ id: 1, category: '겉감', itemName: 'O', spec: 'W-150', consumption: 1, composition: RAW }] };
const row = (check: FillCheckState): FillRow => ({ key: 'A-1', styleNo: 'A-1', style, check });
const base = (over: Partial<FillViewProps>): FillViewProps => ({
  rows: [], uncheckedCount: 0, checking: false, checkProgress: null, running: false, runProgress: null, selected: new Set(), doneKeys: new Set(), runResults: new Map(),
  summary: null, abort: null, confirming: false,
  onCheck: vi.fn(), onRecheck: vi.fn(), onToggle: vi.fn(), onSelectAll: vi.fn(), onClear: vi.fn(), onAsk: vi.fn(), onConfirm: vi.fn(), onCancelConfirm: vi.fn(), ...over,
});
const render = (over: Partial<FillViewProps>) => renderToStaticMarkup(createElement(OuterFabricCompositionFillView, base(over))).replace(/&#x27;/g, "'");
const value = (v: string) => `<span class="font-mono font-semibold whitespace-pre-wrap">${v}</span>`;

describe('화면 표시 (PR-266)', () => {
  const expandedState: FillCheckState = { status: 'eligible', incomingComposition: EXPANDED, sourceComposition: RAW, outerRowIndex: 0, targetBomItemId: 7 };

  it('채울 수 있음: 엑셀 원문과 채울 값(풀이)을 둘 다 보여 주고 약어 안내는 없다. 형식 무시 안내 한 줄', () => {
    const html = render({ rows: [row(expandedState)] });
    expect(html).toContain(`엑셀 원문: ${value(RAW)}`);
    expect(html).toContain(`→ 채울 값(풀이): ${value(EXPANDED)}`);
    expect(html).not.toContain(ABBREVIATION_NOTICE);
    expect(html).toContain(EQUIVALENCE_NOTE);
  });

  it('풀이가 없으면 이전 표시 그대로', () => {
    const html = render({ rows: [row({ status: 'eligible', incomingComposition: 'FIBERX 100%', outerRowIndex: 0, targetBomItemId: 7 })] });
    expect(html).toContain(`채울 값: ${value('FIBERX 100%')}`);
    expect(html).not.toContain('엑셀 원문');
    expect(html).not.toContain('(풀이)');
  });

  it('확인 패널 목록과 채운 뒤 표시에도 원문이 함께 나온다', () => {
    const confirm = render({ rows: [row(expandedState)], selected: new Set(['A-1']), confirming: true });
    expect(confirm).toContain(`(엑셀 원문: <span class="font-mono whitespace-pre-wrap">${RAW}</span>)`);
    expect(render({ rows: [row(expandedState)], doneKeys: new Set(['A-1']) })).toContain(`→ 채운 값(풀이): ${value(EXPANDED)}`);
  });

  it('약어 해석 불가: 배지·원문이 든 문구·사유, 체크 불가', () => {
    const html = render({ rows: [row({ status: 'unrecognized', reason: 'COMPOSITION_UNRECOGNIZED', sourceComposition: 'X/Y=60/40', expansionDetail: 'UNKNOWN_CODE' })], selected: new Set(['A-1']) });
    expect(html).toContain('>약어 해석 불가</span>');
    expect(html).toContain(unrecognizedMessage('X/Y=60/40'));
    expect(html).toContain('사유: 사전에 없는 약어가 있습니다');
    expect(html).not.toMatch(/checked=""/);
    expect(html.match(/<input type="checkbox"([^>]*)\/>/)?.[1]).toContain('disabled=""');
    expect(html.match(/<button[^>]*data-testid="outer-fill-run"[^>]*>/)?.[0]).toContain('disabled=""');
  });

  it('저장 알림 라벨', () => {
    expect(NOTICE_CODE_LABELS.COMPOSITION_ABBREVIATION_EXPANDED).toBe('혼용률 약어 풀이');
    expect(noticeCodeLabel('COMPOSITION_ABBREVIATION_EXPANDED')).toBe('혼용률 약어 풀이');
  });
});
