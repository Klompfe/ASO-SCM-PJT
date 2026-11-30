import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import managerSrc from './ItemsManager.tsx?raw';
import { OuterFabricCompositionFillView, OuterFabricCompositionFillPanel, type FillViewProps, type FillRow } from './OuterFabricCompositionFillPanel';
import type { ParsedStyleResult } from '../api/mapping.service';
import { ABBREVIATION_NOTICE, FILL_DONE_HINT, FILL_FIRST_TIME_HINT, FILL_INTRO_TEXT, buildFillConfirmMessage, type FillCheckState, type FillInfoView } from '../utils/outerFabricCompositionFill';

// PR-265: jsdom 이 없어 클릭·체크 동작은 못 본다 — 정적 렌더(문구·상태·값 표시·버튼 활성)만 확인한다. 합성 값만.
const VALUE = 'X/Y=60/40';
const style = (styleNo: string): ParsedStyleResult => ({
  sheetName: `s-${styleNo}`, styleNo, matchStatus: null,
  bomItems: [{ id: 1, category: '겉감\r\nOUT-SHELL', itemName: '겉감 OUT-SHELL', spec: 'W-150', consumption: 1.37, composition: VALUE }],
});
const row = (styleNo: string, check?: FillCheckState): FillRow => ({ key: styleNo, styleNo, style: style(styleNo), check });
const info: FillInfoView = { outerSpec: 'match', outerConsumption: 'match', comparableOtherRows: 3, matchedOtherRows: 2 };
const eligible = (value = VALUE): FillCheckState => ({ status: 'eligible', incomingComposition: value, outerRowIndex: 0, targetBomItemId: 7, info });

const base = (over: Partial<FillViewProps> = {}): FillViewProps => ({
  rows: [], uncheckedCount: 0, checking: false, checkProgress: null, running: false, runProgress: null, selected: new Set(), doneKeys: new Set(), runResults: new Map(),
  summary: null, abort: null, confirming: false,
  onCheck: vi.fn(), onRecheck: vi.fn(), onToggle: vi.fn(), onSelectAll: vi.fn(), onClear: vi.fn(), onAsk: vi.fn(), onConfirm: vi.fn(), onCancelConfirm: vi.fn(), ...over,
});
const render = (over: Partial<FillViewProps> = {}) => renderToStaticMarkup(createElement(OuterFabricCompositionFillView, base(over)));
const buttonTag = (html: string, id: string) => html.match(new RegExp('<button[^>]*data-testid="' + id + '"[^>]*>'))?.[0] ?? '';
const boxes = (html: string) => [...html.matchAll(/<input type="checkbox"([^>]*)\/>/g)].map((m) => m[1]);
// 작은따옴표는 HTML 에서 &#x27; 로 출력된다.
const unescape = (html: string) => html.replace(/&#x27;/g, "'").replace(/&gt;/g, '>');

describe('겉감 혼용률 일괄 채우기 구역 (PR-265)', () => {
  it('점검 전: 제목·안내문·점검 버튼만', () => {
    const html = render({ rows: [row('A-1')] });
    expect(html).toContain('겉감 혼용률 일괄 채우기');
    expect(html).toContain(FILL_INTRO_TEXT);
    expect(html).toContain('겉감 혼용률 점검');
    expect(html).not.toContain('outer-fill-table');
    expect(html).not.toContain('outer-fill-run');
    expect(html).not.toContain('outer-fill-unchecked');
  });

  const all = () => [
    row('A-1', eligible()),
    row('B-1', { status: 'alreadyFilled', reason: 'ALREADY_FILLED_SAME', existingComposition: VALUE, incomingComposition: VALUE }),
    row('C-1', { status: 'conflict', reason: 'CONFLICT_DIFFERENT', existingComposition: 'P/Q=70/30', incomingComposition: VALUE }),
    row('D-1', { status: 'notPossible', reason: 'MULTIPLE_OUTER_FABRIC_ROWS' }),
    row('E-1', { status: 'mismatch', reason: 'FILE_MISMATCH', info: { ...info, outerSpec: 'mismatch' } }),
    row('F-1', { status: 'needsCheck', reason: 'CALL_FAILED' }),
    row('G-1', { status: 'needsCheck', reason: 'DUPLICATE' }),
  ];

  it('③⑧ 상태 6종 표시, 채울 값·대상 행·엑셀 행·약어 안내, 다른 값은 두 값과 유지 안내, 기본 선택 없음', () => {
    const html = unescape(render({ rows: all() }));
    for (const label of ['채울 수 있음', '이미 채워짐', '다른 값 있음', '채울 수 없음', '다른 파일로 보임', '확인 필요']) expect(html).toContain(label);
    expect(html).toContain(`채울 값: <span class="font-mono font-semibold whitespace-pre-wrap">${VALUE}</span>`);
    expect(html).toContain('대상: 기존 겉감 행(BOM 행 #7)');
    expect(html).toContain('엑셀 겉감 행: 구분 겉감 OUT-SHELL · 규격 W-150 · 요척 1.37');
    expect(html).toContain('대조: 겉감 규격 일치 · 겉감 요척 일치 · 다른 자재 2/3줄 일치');
    expect(html).toContain(ABBREVIATION_NOTICE);
    expect(html).toContain('기존 값: <span class="font-mono font-semibold whitespace-pre-wrap">P/Q=70/30</span>');
    expect(html).toContain('엑셀 값: <span');
    expect(html).toContain('기존 값을 유지합니다.');
    expect(html).toContain('겉감 행이 2줄 이상이라 채울 수 없습니다.');
    expect(html).toContain('겉감 행의 규격이 다릅니다.');
    expect(html).toContain(FILL_FIRST_TIME_HINT);
    expect(html).not.toMatch(/checked=""/);
    expect(buttonTag(html, 'outer-fill-run')).toContain('disabled=""'); // ⑨ 선택 0개면 비활성
    expect(boxes(html)).toHaveLength(7);
    expect(boxes(html).filter((b) => !b.includes('disabled=""'))).toHaveLength(1); // ② 채울 수 있음만
    expect((html.match(/>다시 점검<\/button>/g) ?? []).length).toBe(1);
  });

  it('% 가 있는 표기에는 약어 안내가 없다', () => {
    expect(render({ rows: [row('A-1', eligible('COTTON 100%'))] })).not.toContain(ABBREVIATION_NOTICE);
  });

  it('선택할 수 없는 상태의 키가 선택 목록에 남아 있어도 체크되지 않고 실행 대상이 아니다', () => {
    const html = render({ rows: all(), selected: new Set(['B-1', 'C-1', 'E-1', 'F-1']), confirming: true });
    expect(html).not.toMatch(/checked=""/);
    expect(buttonTag(html, 'outer-fill-run')).toContain('disabled=""');
    expect(html).not.toContain('outer-fill-confirm');
  });

  it('⑨ 확인 패널: 문구 원문과 채울 스타일·값 목록', () => {
    const html = render({ rows: [row('A-1', eligible()), row('B-1', eligible())], selected: new Set(['A-1']), confirming: true });
    expect(html).toContain(buildFillConfirmMessage(1));
    expect(html).toContain('채울 스타일과 값 (1)');
    expect(html).toMatch(/<li><span class="font-mono">A-1<\/span> → <span class="font-mono whitespace-pre-wrap">X\/Y=60\/40<\/span><\/li>/);
    expect(html).toContain('선택한 스타일의 겉감 혼용률 채우기 (1)');
    expect(buttonTag(html, 'outer-fill-run')).not.toContain('disabled=""');
  });

  it('실행·점검 중에는 버튼과 체크박스가 잠기고 진행률이 보이며 확인 패널은 닫힌다', () => {
    const html = render({ rows: [row('A-1', eligible())], selected: new Set(['A-1']), running: true, confirming: true, runProgress: { done: 1, total: 3 } });
    expect(html).toContain('채우는 중... (1/3)');
    expect(buttonTag(html, 'outer-fill-run')).toContain('disabled=""');
    expect(buttonTag(html, 'outer-fill-check')).toContain('disabled=""');
    expect(boxes(html).every((b) => b.includes('disabled=""'))).toBe(true);
    expect(html).not.toContain('outer-fill-confirm');
    expect(render({ rows: [row('A-1', eligible())], checking: true, checkProgress: { done: 2, total: 5 } })).toContain('점검 중... (2/5)');
  });

  it('⑦⑪ 결과: 성공 행은 "채움 완료"(선택 불가), 누적 성공 수, 완료 안내, 중단 안내', () => {
    const html = unescape(render({
      rows: [row('A-1', eligible()), row('B-1', eligible()), row('C-1', { status: 'needsCheck', reason: 'RUN_FAILED' })],
      doneKeys: new Set(['A-1', 'B-1']),
      runResults: new Map([['A-1', { kind: 'filled' as const }], ['C-1', { kind: 'authExpired' as const }]]),
      summary: { alreadyFilled: 0, conflict: 0, rejected: 0, failed: 1, notRun: 0 },
      abort: 'authExpired',
    }));
    expect(html).toContain('성공 2(이 화면 누적)'); // 이번 실행에서 성공이 없어도 누적
    expect(html).toContain(FILL_DONE_HINT);
    expect(html).toContain('채움 완료');
    expect(html).toContain('채운 값: ');
    expect(html).toContain('혼용률 채움');
    expect(html).toContain('로그인이 만료되어 남은 스타일에는 요청을 보내지 않았습니다.');
    expect(boxes(html).every((b) => b.includes('disabled=""'))).toBe(true);
    expect(render({ rows: [row('A-1', eligible())], abort: 'serverErrors' })).toContain('서버 오류가 연속 2회 발생해');
  });

  it('채운 스타일을 다시 점검하면 "이미 채워짐"이 보이고, 여전히 선택할 수 없다', () => {
    const html = render({ rows: [row('A-1', { status: 'alreadyFilled', reason: 'ALREADY_FILLED_SAME', existingComposition: VALUE, incomingComposition: VALUE })], doneKeys: new Set(['A-1']), selected: new Set(['A-1']) });
    expect(html).toContain('>이미 채워짐</span>');
    expect(html).not.toContain('채움 완료');
    expect(html).toContain('저장된 값: ');
    expect(boxes(html)[0]).toContain('disabled=""');
    expect(html).not.toMatch(/checked=""/);
    expect(buttonTag(html, 'outer-fill-run')).toContain('disabled=""');
  });

  it('컨테이너: 등록된 스타일이 있으면 그리고, 없으면 비운다. 확인 실패가 있으면 "점검하지 못한 스타일" 안내', () => {
    const panel = (existsMap: Record<string, boolean>, existsCheckFailed?: string[]) =>
      renderToStaticMarkup(createElement(OuterFabricCompositionFillPanel, { styles: [style('A-1'), style('B-1')], existsMap, existsCheckFailed }));
    expect(panel({ 'A-1': false, 'B-1': false })).toBe('');
    expect(panel({ 'A-1': true })).toContain('겉감 혼용률 점검');
    const onlyFailed = panel({ 'A-1': false, 'B-1': false }, ['A-1', 'B-1', 'GONE-1']);
    expect(onlyFailed).toContain('점검하지 못한 스타일 2개');
    expect(onlyFailed).not.toContain('outer-fill-check');
    expect(panel({ 'A-1': true, 'B-1': false }, ['B-1'])).toContain('점검하지 못한 스타일 1개');
    // 나중에 등록이 확인된 스타일은 세지 않는다
    expect(panel({ 'A-1': true, 'B-1': true }, ['B-1'])).not.toContain('outer-fill-unchecked');
  });

  it('업로드 목록에서 겉감 보충 구역 바로 아래에 놓이고, 확인 실패 목록은 보관 대상에 넣지 않는다', () => {
    const at = managerSrc.indexOf('<OuterFabricCompositionFillPanel');
    expect(at).toBeGreaterThan(managerSrc.indexOf('<OuterFabricSupplementPanel'));
    expect(at).toBeLessThan(managerSrc.indexOf('<StyleReviewList'));
    expect(managerSrc).toContain('saveUploadReview({ styles: parsedStyles, existsMap, failuresBySheet })');
  });
});
