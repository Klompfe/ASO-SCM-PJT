import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { OuterFabricSupplementView, type SupplementViewProps } from './OuterFabricSupplementPanel';
import { INTRO_TEXT } from '../utils/outerFabricSupplement';

// PR-267: 보충 구역 안내문이 실제 저장 동작과 맞는지 정적 렌더로 확인한다.
const props: SupplementViewProps = {
  rows: [], checking: false, checkProgress: null, running: false, runProgress: null, selected: new Set(), doneKeys: new Set(), runResults: new Map(),
  summary: null, aborted: false, confirming: false,
  onCheck: vi.fn(), onRecheck: vi.fn(), onToggle: vi.fn(), onSelectAll: vi.fn(), onClear: vi.fn(), onAsk: vi.fn(), onConfirm: vi.fn(), onCancelConfirm: vi.fn(), onRetry: vi.fn(),
};

describe('겉감 행 일괄 보충 안내문 (PR-267)', () => {
  const EXPECTED =
    '이미 등록된 스타일 중 겉감 행이 없는 스타일에 겉감 행만 추가합니다. 스타일 정보·오더개요·선적일·계약·기존 자재 행은 바뀌지 않습니다. ' +
    '엑셀에 겉감 혼용률이 있으면 추가되는 겉감 행에 함께 채워지고(약어는 풀어서 저장하며, 풀 수 없는 값은 원문 그대로 저장), 없으면 비어 있습니다.';

  it('정정한 문구를 그대로 보여 준다', () => {
    expect(INTRO_TEXT).toBe(EXPECTED);
    expect(renderToStaticMarkup(createElement(OuterFabricSupplementView, props))).toContain(EXPECTED);
  });

  it('"혼용률은 비어 있습니다(이후 입력)"라는 이전 안내는 없다', () => {
    expect(INTRO_TEXT).not.toContain('혼용률은 비어 있습니다');
    expect(INTRO_TEXT).not.toContain('이후 입력');
  });
});
