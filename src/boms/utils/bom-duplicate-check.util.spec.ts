import { analyzeBomDuplicates, type DuplicateCheckRow } from './bom-duplicate-check.util';

const row = (id: number, over: Partial<DuplicateCheckRow> = {}): DuplicateCheckRow => ({
  id, materialId: 1, category: '겉감', colorCode: 'Color 1', spec: 'Spec A', consumption: 1, ...over,
});

describe('analyzeBomDuplicates (PR-271)', () => {
  it('EXACT: 같은 자재·구분·색상·규격·요척 행을 묶고 첫 행을 뺀 수를 센다', () => {
    const r = analyzeBomDuplicates([row(1), row(2), row(3), row(4, { colorCode: 'Color 2' })]);
    expect(r.groups.map((g) => [g.kind, g.rows.map((x) => x.id)])).toEqual([['EXACT', [1, 2, 3]]]);
    expect(r.exactDuplicateExtraRows).toBe(2);
    expect(r.looseDuplicateExtraRows).toBe(0);
  });

  it('LOOSE: 자재만 다른 행을 묶고 (행 수 - 1)을 센다', () => {
    const r = analyzeBomDuplicates([row(1), row(2, { materialId: 2 }), row(3, { materialId: 3 })]);
    expect(r.groups.map((g) => g.kind)).toEqual(['LOOSE']);
    expect(r.exactDuplicateExtraRows).toBe(0);
    expect(r.looseDuplicateExtraRows).toBe(2);
  });

  it.each([
    ['다른 자재 행의 id 가 뒤', [row(1), row(2), row(3, { materialId: 2 })]],
    ['다른 자재 행의 id 가 앞', [row(1, { materialId: 2 }), row(2), row(3)]],
  ])('EXACT 에 속한 행은 LOOSE 여분으로 다시 세지 않는다 — %s', (_name, rows) => {
    const r = analyzeBomDuplicates(rows);
    expect(r.exactDuplicateExtraRows).toBe(1);
    expect(r.looseDuplicateExtraRows).toBe(1);
  });

  it('EXACT 그룹끼리만 겹치면 LOOSE 그룹은 보여 주되 여분은 0', () => {
    const r = analyzeBomDuplicates([row(1), row(2), row(3, { materialId: 2 }), row(4, { materialId: 2 })]);
    expect(r.groups.map((g) => g.kind)).toEqual(['EXACT', 'EXACT', 'LOOSE']);
    expect(r.exactDuplicateExtraRows).toBe(2);
    expect(r.looseDuplicateExtraRows).toBe(0);
  });

  it('공백·대소문자·숫자 표기 차이는 같게 본다', () => {
    const r = analyzeBomDuplicates([
      row(1, { colorCode: 'Color 1', spec: 'Spec A', consumption: 1 }),
      row(2, { colorCode: '  color   1 ', spec: 'SPEC a', consumption: '1.0' }),
    ]);
    expect(r.exactDuplicateExtraRows).toBe(1);
  });

  it.each([
    ['색상', { colorCode: 'Color1' }],
    ['규격', { spec: 'Spec B' }],
    ['요척', { consumption: 1.0001 }],
    ['구분', { category: '안감' }],
  ])('%s 값이 실제로 다르면 다르게 본다', (_name, over) => {
    expect(analyzeBomDuplicates([row(1), row(2, over)]).groups).toEqual([]);
    expect(analyzeBomDuplicates([row(1), row(2, { ...over, materialId: 2 })]).groups).toEqual([]);
  });

  it("색상·규격·요척이 모두 빈 행(''·'N/A'·0)은 LOOSE 에서 빼고 센다 — EXACT 는 그대로 본다", () => {
    const empty = { colorCode: 'N/A', spec: '', consumption: 0 };
    const r = analyzeBomDuplicates([row(1, empty), row(2, { ...empty, materialId: 2 }), row(3, { colorCode: '', spec: 'n/a', consumption: '0' })]);
    expect(r.skippedEmptyKeyRows).toBe(3);
    expect(r.groups.map((g) => [g.kind, g.rows.map((x) => x.id)])).toEqual([['EXACT', [1, 3]]]);
    expect(r.looseDuplicateExtraRows).toBe(0);
  });

  it('요척만 있는 행은 LOOSE 후보다', () => {
    const r = analyzeBomDuplicates([row(1, { colorCode: 'N/A', spec: 'N/A' }), row(2, { colorCode: '', spec: '', materialId: 2 })]);
    expect(r.skippedEmptyKeyRows).toBe(0);
    expect(r.looseDuplicateExtraRows).toBe(1);
  });
});
