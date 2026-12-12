import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';

vi.mock('../api/mapping.service', () => ({ commitMapping: vi.fn(), getBomDiff: vi.fn(), reconcileBom: vi.fn() }));

import { BomDiffReviewView } from './MappingPreviewModal';
import {
  buildBomDiffDraftRows,
  buildDefaultDecisions,
  summarizeBomDiff,
  withDecision,
  type BomDiffDraftRow,
  type BomDiffRowDecision,
} from '../utils/bomDiffReview';
import type { BomDiffRow } from '../api/mapping.service';

// PR-275: 재승인 비교 화면의 배너·약한 안내 줄 정적 렌더. 합성 값만 사용. (클릭 동작은 정적 렌더로 검증할 수 없다.)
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

const render = (rows: BomDiffDraftRow[], decisions?: Map<string, BomDiffRowDecision>, applied = false) =>
  renderToStaticMarkup(
    createElement(BomDiffReviewView, {
      rows,
      decisions: decisions ?? buildDefaultDecisions(rows),
      summary: summarizeBomDiff(rows),
      applying: false,
      applied: applied ? ({ styleNo: 'TEST-STYLE-A', applied: { overwritten: 0, added: 0, removed: 0, replaced: 0 }, remainingBomItemCount: 3, warnings: [] } as never) : null,
      error: null,
      onDecisionChange: vi.fn(),
      onApplyExcelDefaults: vi.fn(),
      onApply: vi.fn(),
      onClose: vi.fn(),
    }),
  );

describe('재승인 비교 화면 — 일치 행 없음 배너 (PR-275)', () => {
  const rows = buildBomDiffDraftRows([...onlyExisting(3), ...onlyNew(3)], []);

  it('경고 배너가 요약줄보다 앞에 나오고 건수가 들어간다', () => {
    const html = render(rows);
    expect(html).toContain('data-testid="reapproval-no-match-banner"');
    expect(html).toContain('엑셀과 같은 행이 하나도 없습니다 — 기존 3행과 엑셀 3행의 이름이 달라 보입니다.');
    expect(html.indexOf('reapproval-no-match-banner')).toBeLessThan(html.indexOf('같음 0 · 값 다름 0'));
    expect(html).not.toContain('reapproval-partial-hint');
  });

  it('새 행의 동작 드롭다운은 "건너뜀"이 선택되어 있고 "추가"는 선택되어 있지 않다', () => {
    const html = render(rows);
    expect(html).toContain('<option value="SKIP" selected="">건너뜀</option>');
    expect(html).not.toContain('<option value="ADD" selected="">추가</option>');
    expect(html).toContain('<option value="KEEP" selected="">그대로 두기</option>');
  });

  it('사용자가 새 행 하나를 "추가"로 바꾼 상태로 다시 그려도 그 선택은 유지되고 배너도 그대로다', () => {
    const newKey = rows.find((r) => r.type === 'ONLY_NEW')!.key;
    const html = render(rows, withDecision(buildDefaultDecisions(rows), newKey, 'ADD'));
    expect(html).toContain('<option value="ADD" selected="">추가</option>');
    expect(html).toContain('reapproval-no-match-banner');
  });

  it('적용이 끝난 뒤에는 배너를 보이지 않는다', () => {
    expect(render(rows, undefined, true)).not.toContain('reapproval-no-match-banner');
  });

  it('기존 버튼(닫기·적용·엑셀 기준으로 모두 맞추기)은 그대로다', () => {
    const html = render(rows);
    expect(html).toContain('>닫기</button>');
    expect(html).toContain('>적용</button>');
    expect(html).toContain('엑셀 기준으로 모두 맞추기');
  });
});

describe('재승인 비교 화면 — 일부만 일치하면 약한 안내 한 줄만 (PR-275)', () => {
  const rows = buildBomDiffDraftRows([same(1), ...onlyExisting(2, 10), ...onlyNew(2, 20)], []);

  it('요약줄 아래에 약한 안내가 나오고 배너는 없다. 새 행 기본값은 "추가"', () => {
    const html = render(rows);
    expect(html).toContain('data-testid="reapproval-partial-hint"');
    expect(html).toContain('이름이 달라 같은 자재가 두 번 들어가는지 확인하세요 — 새 행 2 · 기존에만 2');
    expect(html).not.toContain('reapproval-no-match-banner');
    expect(html.indexOf('같음 1 · 값 다름 0')).toBeLessThan(html.indexOf('reapproval-partial-hint'));
    expect(html).toContain('<option value="ADD" selected="">추가</option>');
  });
});

describe('재승인 비교 화면 — 경고가 없는 경우 (PR-275)', () => {
  it('순수 추가(기존에만 0)와 기존에만만 있는 경우는 배너도 안내도 없다', () => {
    for (const raw of [[same(1), ...onlyNew(2, 20)], onlyExisting(3)]) {
      const html = render(buildBomDiffDraftRows(raw, []));
      expect(html).not.toContain('reapproval-no-match-banner');
      expect(html).not.toContain('reapproval-partial-hint');
    }
  });
});
