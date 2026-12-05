import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { BomDuplicateCheck, BomDuplicateDetailView, BomDuplicateSummaryView, groupId } from './BomDuplicateCheck';
import { NAV_GROUPS, Sidebar } from './Sidebar';
import type { BomDuplicateDetailResponse, BomDuplicateDetailRow, BomDuplicateSummaryResponse } from '../api/boms.service';

// PR-271: jsdom 이 없어 정적 렌더로 확인한다(클릭은 못 보므로 접힘/펼침은 closed 값으로 확인). 합성 데이터.
const noop = () => {};

const summary: BomDuplicateSummaryResponse = {
  items: [{ styleNo: 'TEST-STYLE-A', activeBomId: 1, bomCount: 2, totalRows: 7, exactDuplicateExtraRows: 1, looseDuplicateExtraRows: 3, linkedRows: 4, skippedEmptyKeyRows: 5 }],
  total: 1, page: 1, limit: 50, styleCount: 3, skippedEmptyKeyRows: 5,
};

const row = (id: number, linkedPoCount: number): BomDuplicateDetailRow => ({
  id, materialId: id, materialName: `Test Fabric ${id}`, category: '겉감', colorCode: 'Color 1', spec: 'Spec A',
  consumption: 1, requiredQty: 10, supplier: null, hasComposition: false, linkedPoCount,
});
const key = { category: '겉감', colorCode: 'COLOR 1', spec: 'SPEC A', consumption: 1 };
const detail: BomDuplicateDetailResponse = {
  styleNo: 'TEST-STYLE-A', activeBomId: 1, bomCount: 2, totalRows: 4, exactDuplicateExtraRows: 1, looseDuplicateExtraRows: 1, skippedEmptyKeyRows: 0, linkedRows: 1,
  groups: [{ kind: 'EXACT', key, rows: [row(1, 2), row(2, 0)] }, { kind: 'LOOSE', key, rows: [row(3, 0), row(4, 0)] }],
  inactiveBoms: [{ bomId: 9, rowCount: 6 }],
};

const renderSummary = (state: Parameters<typeof BomDuplicateSummaryView>[0]['state']) =>
  renderToStaticMarkup(createElement(BomDuplicateSummaryView, { state, onOpen: noop, onPage: noop, onReload: noop }));
const renderDetail = (closed = new Set<string>(), data: BomDuplicateDetailResponse = detail) =>
  renderToStaticMarkup(createElement(BomDuplicateDetailView, { state: { loading: false, error: false, data }, closed, onToggle: noop, onBack: noop, onReload: noop }));

describe('BOM 중복 점검 화면 (PR-271)', () => {
  it('요약 표를 그린다', () => {
    const html = renderSummary({ loading: false, error: false, data: summary });
    for (const text of ['스타일번호', '총 행 수', '정확 중복 여분 행', '의심 중복 여분 행', '발주 연결 행', 'BOM 개수', 'TEST-STYLE-A', '뺀 행 5개']) {
      expect(html).toContain(text);
    }
  });

  it('로딩·오류·빈 결과를 구분한다', () => {
    expect(renderSummary({ loading: true, error: false, data: null })).toContain('50초');
    expect(renderSummary({ loading: false, error: true, data: null })).toContain('목록을 불러오지 못했습니다');
    expect(renderSummary({ loading: false, error: false, data: { ...summary, items: [], total: 0 } })).toContain('조건에 맞는 스타일이 없습니다');
  });

  it('상세: 라벨·그룹 헤더·발주 배지·비활성 BOM', () => {
    const html = renderDetail();
    expect(html).toContain('정확히 같음');
    expect(html).toContain('자재명만 다름(의심)');
    expect(html).toContain('구분 겉감 / 색상 COLOR 1 / 규격 SPEC A / 요척 1');
    expect(html.split('발주 2건 연결(삭제 불가)')).toHaveLength(2);
    expect(html.split('연결(삭제 불가)')).toHaveLength(2);
    expect(html).toContain('BOM #9 6행');
    expect(html).toContain('Test Fabric 3');
  });

  it('접은 그룹은 행을 숨기고 헤더는 남긴다', () => {
    const html = renderDetail(new Set([groupId(detail.groups[1])]));
    expect(html).toContain('Test Fabric 1');
    expect(html).not.toContain('Test Fabric 3');
    expect(html).toContain('자재명만 다름(의심)');
  });

  it('그룹이 없으면 안내한다', () => {
    expect(renderDetail(new Set(), { ...detail, groups: [] })).toContain('중복 그룹이 없습니다');
  });

  it('첫 화면: 보기 전용 안내, 필터 체크 1개(기본 켬)만 있고 쓰기 UI 가 없다', () => {
    const html = renderToStaticMarkup(createElement(BomDuplicateCheck));
    expect(html).toContain('이 화면은 보기만 합니다. 삭제·수정은 되지 않습니다.');
    expect(html.split('type="checkbox"')).toHaveLength(2);
    expect(html).toContain('checked=""');
    expect(renderDetail()).not.toContain('<input');
    const buttons = (renderDetail() + html).match(/<button[\s\S]*?<\/button>/g) ?? [];
    for (const b of buttons) {
      for (const word of ['>삭제', '>수정', '>정리', '>저장']) expect(b).not.toContain(word);
    }
  });

  it('메뉴: "데이터 정리" 그룹의 첫 항목이 "BOM 중복 점검"이고 일반 사용자에게도 보인다', () => {
    const group = NAV_GROUPS.find((g) => g.label === '데이터 정리');
    expect(group?.items[0]).toMatchObject({ id: 'bomDuplicateCheck', label: 'BOM 중복 점검' });
    const html = renderToStaticMarkup(
      createElement(Sidebar, { activeTab: 'dashboard', setActiveTab: noop, userName: '테스터', userRole: 'USER', canManageUsers: false, isManagerOrAdmin: false }),
    );
    expect(html).toContain('BOM 중복 점검');
  });
});
