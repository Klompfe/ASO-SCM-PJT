import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { OuterFabricCompositionFillView, type FillViewProps, type FillRow } from './OuterFabricCompositionFillPanel';
import type { ParsedStyleResult } from '../api/mapping.service';
import { FILL_INTRO_TEXT, FILL_MULTI_CONFIRM_NOTE, interpretFillCheckResponse, type FillCheckState, type FillRunResult } from '../utils/outerFabricCompositionFill';

// PR-270: 줄별 미리보기 정적 렌더(jsdom 없음 — 클릭 동작은 확인하지 못한다). 합성 값만.
const V1 = 'X/Y=60/40';
const V2 = 'P/Q=50/50';
const style = (styleNo: string): ParsedStyleResult => ({
  sheetName: `s-${styleNo}`, styleNo, matchStatus: null,
  bomItems: [
    { id: 1, category: '겉감', itemName: 'OUT-A', colorOf: 'BEIGE', spec: 'W-150', consumption: 1.2, composition: V1 },
    { id: 2, category: '겉감', itemName: 'OUT-B', colorOf: 'GREY', spec: 'W-150', consumption: 1.2, composition: V2 },
    { id: 3, category: '겉감', itemName: 'OUT-C', colorOf: 'BLACK', spec: 'W-150', consumption: 1.2, composition: 'ZZ 100' },
  ],
});
const info = { outerSpec: 'match', outerConsumption: 'match', comparableOtherRows: 2, matchedOtherRows: 2 } as const;
const fill = (id: number, idx: number, over: Record<string, unknown> = {}) => ({
  bomItemId: id, incomingIndex: idx, existingColor: 'BE', incomingColor: 'BEIGE', matchBasis: 'abbr', status: 'fill', specCheck: 'match', consumptionCheck: 'match',
  sourceComposition: V1, expandedComposition: null, expansionStatus: 'NOT_ABBREVIATION', incomingComposition: V1, ...over,
});
const rowsAll = () => [
  fill(11, 0),
  fill(12, 1, { existingColor: 'GR', incomingColor: 'GREY', matchBasis: 'exact', sourceComposition: V2, incomingComposition: V2 }),
  fill(13, 2, { existingColor: 'BK', incomingColor: 'BLACK', sourceComposition: 'ZZ 100', expansionStatus: 'EXPANDED', expandedComposition: 'COTTON 100%', incomingComposition: 'COTTON 100%' }),
];
const res = (rows: unknown[], extra: Record<string, unknown> = {}) => ({
  styleNo: 'M-1', eligible: true, applied: false, message: 'ok', matchMode: 'multi',
  multi: { existingCount: rows.length, incomingCount: rows.length }, rows, info, ...extra,
});
const interpret = (r: unknown): FillCheckState => interpretFillCheckResponse(r, { styleNo: 'M-1', bomItems: style('M-1').bomItems });
const mrow = (key: string, check?: FillCheckState): FillRow => ({ key, styleNo: key, style: { ...style(key), styleNo: key }, check });
const mixedRows = () => [
  fill(11, 0),
  fill(12, 1, { status: 'CONFLICT_DIFFERENT', existingColor: 'GR', incomingColor: 'GREY', existingComposition: 'A/B=1/2', incomingComposition: V2, sourceComposition: V2 }),
  fill(13, 2, { status: 'NO_INCOMING_COMPOSITION', existingColor: 'BK', incomingColor: 'BLACK', sourceComposition: undefined, incomingComposition: undefined }),
];

const base = (over: Partial<FillViewProps> = {}): FillViewProps => ({
  rows: [], uncheckedCount: 0, checking: false, checkProgress: null, running: false, runProgress: null, selected: new Set(), doneKeys: new Set(), runResults: new Map(),
  summary: null, abort: null, confirming: false,
  onCheck: vi.fn(), onRecheck: vi.fn(), onToggle: vi.fn(), onSelectAll: vi.fn(), onClear: vi.fn(), onAsk: vi.fn(), onConfirm: vi.fn(), onCancelConfirm: vi.fn(), ...over,
});
const render = (over: Partial<FillViewProps> = {}) => renderToStaticMarkup(createElement(OuterFabricCompositionFillView, base(over)));
const unescape = (html: string) => html.replace(/&#x27;/g, "'").replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const buttonTag = (html: string, id: string) => html.match(new RegExp('<button[^>]*data-testid="' + id + '"[^>]*>'))?.[0] ?? '';

describe('⑦ 줄별 표 정적 렌더', () => {
  const state = interpret(res(rowsAll()));
  it('상태는 "채울 수 있음(줄별 3줄)", 표는 항상 보이고 엑셀 색상 → 시스템 행 → 채울 값 순서의 열', () => {
    expect(state.status).toBe('eligible');
    const html = unescape(render({ rows: [mrow('M-1', state)] }));
    expect(html).toContain('채울 수 있음(줄별 3줄)');
    expect(html).toContain('outer-fill-multi-table-M-1');
    const heads = ['엑셀 색상', '시스템 행', '짝 근거', '규격·요척', '채울 값 · 결과'];
    const positions = heads.map((h) => html.indexOf(`>${h}</th>`));
    expect(positions.every((p) => p > -1)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(html).toContain('BOM 행 #11 · 색상 <span class="font-mono">BE</span>');
    expect(html).toContain('<span class="font-mono">BEIGE</span>');
    expect(html).toContain('엑셀 행 #1: OUT-A');
    expect(html).toContain('색상 일치');
    expect(html).toContain('약자 일치');
    expect(html).toContain('규격 일치 · 요척 일치');
    expect(html).toContain(FILL_INTRO_TEXT);
  });
  it('풀이: 원문과 풀이값을 함께, 풀지 않은 값은 그대로(원문 변형 없음)', () => {
    const html = unescape(render({ rows: [mrow('M-1', state)] }));
    expect(html).toContain('엑셀 원문: <span class="font-mono font-semibold whitespace-pre-wrap">ZZ 100</span>');
    expect(html).toContain('→ 채울 값(풀이): <span class="font-mono font-semibold whitespace-pre-wrap">COTTON 100%</span>');
    expect(html).toContain(`채울 값: <span class="font-mono font-semibold whitespace-pre-wrap">${V1}</span>`);
  });
  it('건너뛰는 줄은 회색으로 구분하고 사유 문구와 값(기존 값·엑셀 값)을 보여 준다', () => {
    const s = interpret(res(mixedRows()));
    expect(s.status).toBe('eligible');
    const html = unescape(render({ rows: [mrow('M-1', s)] }));
    expect(html).toContain('채울 수 있음(줄별 1줄)');
    expect(html).toContain('다른 값 있음(기존 값 유지)');
    expect(html).toContain('엑셀에 혼용률 없음(건너뜀)');
    expect(html).toContain('기존 값: <span class="font-mono font-semibold whitespace-pre-wrap">A/B=1/2</span>');
    expect(html).toContain(`엑셀 값: <span class="font-mono font-semibold whitespace-pre-wrap">${V2}</span>`);
    const tr = (id: number) => html.match(new RegExp(`<tr class="([^"]*)"[^>]*data-testid="outer-fill-multi-row-M-1-${id}"`))?.[1] ?? '';
    expect(tr(11)).toBe('');
    expect(tr(12)).toContain('text-gray-500');
    expect(tr(13)).toContain('text-gray-500');
  });
  it('이미 같은 값 / 약어 해석 불가 줄 문구', () => {
    const rows = [
      fill(11, 0, { status: 'ALREADY_FILLED_SAME', existingComposition: V1, incomingComposition: V1 }),
      fill(12, 1, { status: 'COMPOSITION_UNRECOGNIZED', existingColor: 'GR', incomingColor: 'GREY', sourceComposition: V2, incomingComposition: undefined, expansionDetail: 'SUM_NOT_100' }),
      fill(13, 2, { existingColor: 'BK', incomingColor: 'BLACK', sourceComposition: 'ZZ 100', expansionStatus: 'EXPANDED', expandedComposition: 'COTTON 100%', incomingComposition: 'COTTON 100%' }),
    ];
    const html = unescape(render({ rows: [mrow('M-1', interpret(res(rows)))] }));
    expect(html).toContain('이미 같은 값(그대로 둠)');
    expect(html).toContain('약어 해석 불가(건너뜀)');
    expect(html).toContain('사유: 합계가 100이 아닙니다');
  });
  it('채움 완료 후에는 fill 줄이 "채움 완료"로 보이고 결과 문구는 성공(N줄 채움)', () => {
    const result: FillRunResult = { kind: 'filled', lines: 3 };
    const html = unescape(render({ rows: [mrow('M-1', state)], doneKeys: new Set(['M-1']), runResults: new Map([['M-1', result]]) }));
    expect(html).toContain('성공(3줄 채움)');
    expect(html).toContain('채움 완료');
  });
});

describe('④⑥ 거부 사유·색상 목록·짝별 표시', () => {
  const no = (reason: string, extra: Record<string, unknown> = {}) => ({
    styleNo: 'M-1', eligible: false, applied: false, reason, message: reason, matchMode: 'multi', multi: { existingCount: 3, incomingCount: 2 }, info, ...extra,
  });
  it.each([
    ['OUTER_ROWS_TOO_MANY', '겉감이 8줄을 넘어 채울 수 없습니다.'],
    ['OUTER_ROW_COUNT_MISMATCH', '시스템 겉감 3줄, 엑셀 겉감 2줄로 줄 수가 달라 채울 수 없습니다'],
    ['OUTER_COLOR_NO_MATCH', '색상으로 줄을 짝지을 수 없습니다. 직접 입력해 주세요.'],
    ['OUTER_COLOR_AMBIGUOUS', '같은 색상이 겹치거나 짝이 여러 가지로 나와 채울 수 없습니다. 직접 입력해 주세요.'],
  ])('%s 문구, 선택 불가', (reason, text) => {
    const html = unescape(render({ rows: [mrow('M-1', interpret(no(reason)))] }));
    expect(html).toContain(text);
    expect(html).toContain('채울 수 없음');
    expect(html).toMatch(/<input type="checkbox"[^>]*disabled/);
  });
  it('색상 목록이 있으면 시스템·엑셀 양쪽을 보여 주고, 없으면 목록 영역이 없다', () => {
    const withColors = no('OUTER_COLOR_NO_MATCH', {
      multi: {
        existingCount: 2, incomingCount: 2,
        existingColors: [{ bomItemId: 11, color: 'BE' }, { bomItemId: 12, color: null }],
        incomingColors: [{ index: 0, color: 'BEIGE' }, { index: 1, color: 'GREY' }],
      },
    });
    const html = unescape(render({ rows: [mrow('M-1', interpret(withColors))] }));
    expect(html).toContain('시스템 겉감: BOM 행 #11 BE / BOM 행 #12 (색상 없음)');
    expect(html).toContain('엑셀 겉감: 엑셀 행 #1 BEIGE / 엑셀 행 #2 GREY');
    expect(unescape(render({ rows: [mrow('M-1', interpret(no('OUTER_COLOR_NO_MATCH')))] }))).not.toContain('outer-fill-colors-');
  });
  it('FILE_MISMATCH(다중 줄)는 다른 파일로 보임 + 짝별 규격·요척 표시', () => {
    const r = no('FILE_MISMATCH', {
      multi: { existingCount: 2, incomingCount: 2 },
      info: { ...info, outerSpec: 'mismatch', pairChecks: [{ bomItemId: 11, incomingIndex: 0, spec: 'mismatch', consumption: 'match' }, { bomItemId: 12, incomingIndex: 1, spec: 'match', consumption: 'match' }] },
    });
    const html = unescape(render({ rows: [mrow('M-1', interpret(r))] }));
    expect(html).toContain('다른 파일로 보임');
    expect(html).toContain('겉감 행의 규격이 다릅니다.');
    expect(html).toContain('BOM 행 #11 ↔ 엑셀 행 #1: 규격 다름 · 요척 일치');
    expect(html).toContain('BOM 행 #12 ↔ 엑셀 행 #2: 규격 일치 · 요척 일치');
  });
  it('이상한 다중 줄 응답은 확인 필요(선택 불가, 다시 점검 버튼)', () => {
    const html = render({ rows: [mrow('M-1', interpret(res(rowsAll(), { multi: undefined })))] });
    expect(html).toContain('확인 필요');
    expect(html).toContain('다시 점검');
    expect(html).toMatch(/<input type="checkbox"[^>]*disabled/);
  });
});

describe('⑪⑧ 확인 패널·선택', () => {
  const eligibleMulti = () => interpret(res(rowsAll()));
  const singleEligible: FillCheckState = { status: 'eligible', incomingComposition: V1, outerRowIndex: 0, targetBomItemId: 7, info };
  it('다중 줄 스타일이 선택에 포함되면 추가 문장과 줄별 값 목록을 보여 준다', () => {
    const html = unescape(render({ rows: [mrow('M-1', eligibleMulti())], selected: new Set(['M-1']), confirming: true }));
    expect(html).toContain(FILL_MULTI_CONFIRM_NOTE);
    expect(html).toContain('선택한 1개 스타일의 겉감 행 혼용률 칸만 채웁니다.');
    expect(html).toContain('BEIGE → BOM 행 #11(BE)');
    expect(html).toContain('COTTON 100%');
  });
  it('1줄 스타일만 선택하면 기존 문구 그대로(추가 문장 없음)', () => {
    const html = unescape(render({ rows: [mrow('S-1', singleEligible)], selected: new Set(['S-1']), confirming: true }));
    expect(html).not.toContain('outer-fill-multi-confirm-note');
    expect(html).not.toContain('위 표의 짝대로');
    expect(html).toContain(`S-1</span> → <span class="font-mono whitespace-pre-wrap">${V1}</span>`);
  });
  it('구/신 혼합 목록: 둘 다 선택되면 추가 문장이 나오고 두 스타일 모두 선택 가능', () => {
    const html = unescape(render({ rows: [mrow('S-1', singleEligible), mrow('M-1', eligibleMulti())], selected: new Set(['S-1', 'M-1']), confirming: true }));
    expect(html).toContain('위 표의 짝대로');
    expect(html).toContain('선택한 2개 스타일');
    expect([...html.matchAll(/<input type="checkbox"([^>]*)\/>/g)].every((m) => !/disabled/.test(m[1]))).toBe(true);
  });
  it('선택 0개면 실행 버튼 비활성, 기본 선택 없음', () => {
    const html = render({ rows: [mrow('M-1', eligibleMulti())] });
    expect(buttonTag(html, 'outer-fill-run')).toContain('disabled');
    expect([...html.matchAll(/<input type="checkbox"([^>]*)\/>/g)].every((m) => !/checked=""/.test(m[1]))).toBe(true);
  });
  it('실행 결과 문구: 줄 수 불일치는 성공이 아닌 확인 필요 안내, CHANGED_DURING_RUN 은 전체 취소 안내', () => {
    const mismatch: FillRunResult = { kind: 'failed', reason: 'LINES_MISMATCH' };
    const changed: FillRunResult = { kind: 'rejected', reason: 'CHANGED_DURING_RUN', multi: true };
    const html = unescape(render({ rows: [mrow('M-1', eligibleMulti()), mrow('M-2', eligibleMulti())], runResults: new Map([['M-1', mismatch], ['M-2', changed]]) }));
    expect(html).toContain('확인 필요 — 서버가 쓴 줄 수가 예상과 다릅니다. 이미 일부 또는 전체가 채워졌을 수 있으니 다시 점검하세요.');
    expect(html).toContain('실행 중 값이 바뀌어 채우지 않았습니다(전체 취소됨). 다시 점검하세요.');
  });
});
