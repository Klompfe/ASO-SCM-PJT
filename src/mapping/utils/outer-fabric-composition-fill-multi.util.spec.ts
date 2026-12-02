import { judgeOuterFabricCompositionFill, type FillJudgement, type FillLiveRow } from './outer-fabric-composition-fill.util';
import { judgeOuterFabricCompositionFillMulti, judgeOuterFabricCompositionFillWithMulti } from './outer-fabric-composition-fill-multi.util';

// PR-269: 겉감 계열이 색상별로 여러 줄인 스타일의 판정. 전부 합성 값(색상은 일반 이름, 혼용률은 임의 소재 이름).
const live = (id: number, category: string, colorCode: string, spec: string, consumption: number, composition: string | null = null): FillLiveRow => ({
  bomItemId: id, category, colorCode, spec, consumption, composition,
});
const inc = (category: string, colorOf: string, spec: string, consumption: number, composition?: string) => ({
  category, itemName: `${category} ${colorOf}`.trim(), colorOf, spec, consumption, ...(composition === undefined ? {} : { composition }),
});

// 작지에서 만든 모양: 구분 '소재' 3줄(색상 BE / GREY / DARK BK 처럼 표기가 제각각), 줄마다 규격·요척이 같다.
const liveRows = (over: Partial<Record<1 | 2 | 3, Partial<FillLiveRow>>> = {}): FillLiveRow[] => [
  { ...live(1, '소재', 'BE', 'W-150', 1.37), ...over[1] },
  { ...live(2, '소재', 'GREY GY', 'W-150', 1.37), ...over[2] },
  { ...live(3, '소재', 'DARK BLACK', 'W-150', 1.37), ...over[3] },
  live(4, '안감', 'N/A', 'L-110', 0.83),
  live(5, '심지', 'N/A', 'I-90', 0.21),
  live(6, '부자재', 'N/A', 'N/A', 1),
];
const fileRows = (comps: (string | undefined)[] = ['P/SP=70/30', 'P/SP=70/30', 'P/SP=70/30'], over: Record<number, Record<string, unknown>> = {}) => [
  { ...inc('겉감', 'BEIGE', 'W-150', 1.37, comps[0]), ...over[0] },
  { ...inc('겉감', 'GREY', 'W-150', 1.37, comps[1]), ...over[1] },
  { ...inc('겉감', 'BLACK', 'W-150', 1.37, comps[2]), ...over[2] },
  inc('안감', '', 'L-110', 0.83),
  inc('심지', '', 'I-90', 0.21),
  inc('부자재', '', '', 1),
];
const judge = (liveOver: FillLiveRow[] = liveRows(), incoming: unknown[] = fileRows(), extra: Record<string, unknown> = {}): FillJudgement =>
  judgeOuterFabricCompositionFillWithMulti({ styleNo: 'SYN-1', registered: true, liveRows: liveOver, incomingRows: incoming, ...extra } as never);
const statuses = (j: FillJudgement) => (j.rows ?? []).map((r) => r.status);

describe('다중 줄 경로로 넘어가는 조건(1줄 경로 불변)', () => {
  const single = (liveOver: FillLiveRow[], incoming: unknown[]) =>
    judgeOuterFabricCompositionFill({ styleNo: 'SYN-1', registered: true, liveRows: liveOver, incomingRows: incoming } as never);

  it('기존 1줄 + 파일 1줄은 1줄 경로 결과를 그대로 돌려준다(새 필드 없음)', () => {
    const one = [live(1, '소재', 'BE', 'W-150', 1.37), ...liveRows().slice(3)];
    const file = [fileRows()[0], ...fileRows().slice(3)];
    const a = judge(one, file);
    expect(a).toEqual(single(one, file));
    expect(a).toMatchObject({ eligible: true, targetBomItemId: 1, outerRowIndex: 0 });
    expect(a.matchMode).toBeUndefined();
    expect(a.rows).toBeUndefined();
    expect(a.multi).toBeUndefined();
  });

  it.each([
    ['앞 단계 INVALID_INPUT', { incomingRows: [] }],
    ['앞 단계 NOT_REGISTERED', { registered: false }],
    ['앞 단계 NO_BOM', { liveRows: [] }],
    ['앞 단계 NO_OUTER_FABRIC_ROW', { liveRows: liveRows().slice(3) }],
  ])('%s 는 여러 줄이어도 그대로(새 경로로 넘어가지 않음)', (_label, over) => {
    const base = { styleNo: 'SYN-1', registered: true, liveRows: liveRows(), incomingRows: fileRows() };
    const a = judgeOuterFabricCompositionFillWithMulti({ ...base, ...over } as never);
    expect(a).toEqual(judgeOuterFabricCompositionFill({ ...base, ...over } as never));
    expect(a.matchMode).toBeUndefined();
  });

  it('기존 1줄 + 파일 0줄은 INCOMING_OUTER_FABRIC_NOT_ONE 그대로', () => {
    const one = [live(1, '소재', 'BE', 'W-150', 1.37), ...liveRows().slice(3)];
    const a = judge(one, fileRows().slice(3));
    expect(a.reason).toBe('INCOMING_OUTER_FABRIC_NOT_ONE');
    expect(a.matchMode).toBeUndefined();
  });

  it('기존 1줄 + 파일 2줄 이상은 줄 수 불일치(새 경로)', () => {
    const one = [live(1, '소재', 'BE', 'W-150', 1.37), ...liveRows().slice(3)];
    const a = judge(one, fileRows());
    expect(a).toMatchObject({ eligible: false, reason: 'OUTER_ROW_COUNT_MISMATCH', matchMode: 'multi', multi: { existingCount: 1, incomingCount: 3 } });
  });

  it('기존 2줄 이상 + 파일 1줄/0줄도 줄 수 불일치(새 경로)', () => {
    expect(judge(liveRows(), [fileRows()[0], ...fileRows().slice(3)])).toMatchObject({ reason: 'OUTER_ROW_COUNT_MISMATCH', multi: { existingCount: 3, incomingCount: 1 } });
    expect(judge(liveRows(), fileRows().slice(3))).toMatchObject({ reason: 'OUTER_ROW_COUNT_MISMATCH', multi: { existingCount: 3, incomingCount: 0 } });
  });
});

describe('줄 수 한도', () => {
  const many = (k: number) => Array.from({ length: k }, (_, i) => live(100 + i, '소재', `COLOR${i}`, 'W-150', 1.37));
  const manyFile = (k: number) => Array.from({ length: k }, (_, i) => inc('겉감', `COLOR${i}`, 'W-150', 1.37, 'P/SP=70/30'));
  it('9줄이면 OUTER_ROWS_TOO_MANY(둘 중 하나라도)', () => {
    expect(judge([...many(9), ...liveRows().slice(3)], [...manyFile(9), ...fileRows().slice(3)]).reason).toBe('OUTER_ROWS_TOO_MANY');
    expect(judge([...many(9), ...liveRows().slice(3)], [...manyFile(2), ...fileRows().slice(3)]).reason).toBe('OUTER_ROWS_TOO_MANY');
    expect(judge([...many(2), ...liveRows().slice(3)], [...manyFile(9), ...fileRows().slice(3)]).reason).toBe('OUTER_ROWS_TOO_MANY');
  });
  it('8줄은 처리한다', () => {
    const j = judge([...many(8), ...liveRows().slice(3)], [...manyFile(8).reverse(), ...fileRows().slice(3)]);
    // 색상이 COLOR0..COLOR7 로 서로 다르고 한 줄도 겹치지 않아 순서가 뒤바뀌어도 짝지어진다.
    expect(j.reason).not.toBe('OUTER_ROWS_TOO_MANY');
    expect(j.matchMode).toBe('multi');
  });
});

describe('색상 짝짓기 단계', () => {
  it('짝이 없으면 OUTER_COLOR_NO_MATCH 이고 색상 목록을 돌려준다', () => {
    const j = judge(liveRows(), fileRows(undefined, { 2: { colorOf: 'RED' } }));
    expect(j).toMatchObject({ eligible: false, reason: 'OUTER_COLOR_NO_MATCH', matchMode: 'multi' });
    expect(j.multi?.existingColors).toEqual([{ bomItemId: 1, color: 'BE' }, { bomItemId: 2, color: 'GREY GY' }, { bomItemId: 3, color: 'DARK BLACK' }]);
    expect(j.multi?.incomingColors?.map((c) => c.color)).toEqual(['BEIGE', 'GREY', 'RED']);
  });

  it('순서만 같고 색상이 다르면 거부', () => {
    const j = judge(liveRows(), fileRows(undefined, { 0: { colorOf: 'RED' }, 1: { colorOf: 'BLUE' }, 2: { colorOf: 'PINK' } }));
    expect(j.reason).toBe('OUTER_COLOR_NO_MATCH');
  });

  it('색상이 비어 있는 겉감 줄이 섞이면 거부(어느 쪽이든)', () => {
    expect(judge(liveRows(), fileRows(undefined, { 1: { colorOf: '' } })).reason).toBe('OUTER_COLOR_NO_MATCH');
    expect(judge(liveRows({ 2: { colorCode: 'N/A' } })).reason).toBe('OUTER_COLOR_NO_MATCH');
  });

  it('모호하면 OUTER_COLOR_AMBIGUOUS(같은 색 두 줄, 약자가 여러 색에 맞음)', () => {
    const dup = [live(1, '소재', 'BEIGE', 'W-150', 1.37), live(2, '소재', 'BEIGE', 'W-150', 1.37), ...liveRows().slice(3)];
    expect(judge(dup, [fileRows()[0], fileRows()[0], ...fileRows().slice(3)]).reason).toBe('OUTER_COLOR_AMBIGUOUS');
    const grey = [live(1, '소재', 'GR', 'W-150', 1.37), live(2, '소재', 'GE', 'W-150', 1.37), ...liveRows().slice(3)];
    const greyFile = [inc('겉감', 'GREEN', 'W-150', 1.37, 'P 100%'), inc('겉감', 'GREY', 'W-150', 1.37, 'P 100%'), ...fileRows().slice(3)];
    expect(judge(grey, greyFile).reason).toBe('OUTER_COLOR_AMBIGUOUS');
  });

  it('엑셀 색상은 colorOf 를 우선하고 없으면 colorCode 를 쓴다(둘이 다르면 색상 없음으로 본다)', () => {
    const viaCode = fileRows(undefined, { 0: { colorOf: undefined, colorCode: 'BEIGE' } });
    expect(judge(liveRows(), viaCode).eligible).toBe(true);
    const conflicting = fileRows(undefined, { 0: { colorOf: 'BEIGE', colorCode: 'RED' } });
    expect(judge(liveRows(), conflicting).reason).toBe('OUTER_COLOR_NO_MATCH');
    const same = fileRows(undefined, { 0: { colorOf: 'BEIGE', colorCode: 'beige' } });
    expect(judge(liveRows(), same).eligible).toBe(true);
  });
});

describe('짝 확정 후 판정', () => {
  it('3줄 모두 비어 있고 엑셀 3줄 모두 약어 → 3줄이 풀이값으로 채워진다', () => {
    const j = judge();
    expect(j).toMatchObject({ eligible: true, matchMode: 'multi', multi: { existingCount: 3, incomingCount: 3, fillCount: 3 } });
    expect(statuses(j)).toEqual(['fill', 'fill', 'fill']);
    expect(j.rows?.map((r) => [r.bomItemId, r.incomingIndex, r.matchBasis, r.incomingComposition])).toEqual([
      [1, 0, 'abbr', 'POLYESTER 70%, POLYURETHANE 30%'],
      [2, 1, 'exact', 'POLYESTER 70%, POLYURETHANE 30%'],
      [3, 2, 'exact', 'POLYESTER 70%, POLYURETHANE 30%'],
    ]);
    expect(j.rows?.[0]).toMatchObject({ existingColor: 'BE', incomingColor: 'BEIGE', sourceComposition: 'P/SP=70/30', expansionStatus: 'EXPANDED', expandedComposition: 'POLYESTER 70%, POLYURETHANE 30%' });
  });

  it('구화면이 한 칸 채우기로 오해하지 않도록 최상위에 단일 대상 필드가 없다', () => {
    const j = judge();
    expect(j.targetBomItemId).toBeUndefined();
    expect(j.outerRowIndex).toBeUndefined();
    expect(j.incomingComposition).toBeUndefined();
    expect(j.reason).toBeUndefined();
  });

  it('순서가 뒤바뀐 파일도 색상으로 올바른 줄에 채운다', () => {
    const f = fileRows(['P 100%', 'N 100%', 'C 100%']);
    const swapped = [f[2], f[0], f[1], ...f.slice(3)];
    const j = judge(liveRows(), swapped);
    expect(j.rows?.map((r) => [r.bomItemId, r.incomingComposition])).toEqual([[1, 'POLYESTER 100%'], [2, 'NYLON 100%'], [3, 'COTTON 100%']]);
  });

  it('줄마다 혼용률이 다르면 줄별로 다른 값', () => {
    const j = judge(liveRows(), fileRows(['P 100%', 'P/SP=70/30', 'FIBERX 60%, FIBERY 40%']));
    expect(j.rows?.map((r) => r.incomingComposition)).toEqual(['POLYESTER 100%', 'POLYESTER 70%, POLYURETHANE 30%', 'FIBERX 60%, FIBERY 40%']);
  });

  it('일부 줄이 이미 같은 값이면 그 줄은 불변이고 나머지만 채운다', () => {
    const k = judge(liveRows({ 2: { composition: 'POLYURETHANE 30%, POLYESTER 70%' } }), fileRows());
    expect(statuses(k)).toEqual(['fill', 'ALREADY_FILLED_SAME', 'fill']);
    expect(k.rows?.[1]).toMatchObject({ existingComposition: 'POLYURETHANE 30%, POLYESTER 70%' });
    expect(k.eligible).toBe(true);
  });

  it('일부 줄이 다른 값이면 그 줄은 유지(CONFLICT_DIFFERENT)하고 나머지만 채운다', () => {
    const j = judge(liveRows({ 3: { composition: 'WOOL 100%' } }), fileRows());
    expect(statuses(j)).toEqual(['fill', 'fill', 'CONFLICT_DIFFERENT']);
    expect(j.eligible).toBe(true);
  });

  it('엑셀 한 줄의 혼용률이 비어 있으면 그 줄만 건너뛴다', () => {
    const j = judge(liveRows(), fileRows(['P 100%', undefined, 'P 100%']));
    expect(statuses(j)).toEqual(['fill', 'NO_INCOMING_COMPOSITION', 'fill']);
    expect(judge(liveRows(), fileRows(['P 100%', '-', 'P 100%'])).rows?.[1].status).toBe('NO_INCOMING_COMPOSITION');
  });

  it('해석 불가 약어 줄만 건너뛴다', () => {
    const j = judge(liveRows(), fileRows(['P 100%', 'X/Y=70/30', 'P 100%']));
    expect(statuses(j)).toEqual(['fill', 'COMPOSITION_UNRECOGNIZED', 'fill']);
    expect(j.rows?.[1]).toMatchObject({ sourceComposition: 'X/Y=70/30', expansionStatus: 'UNRECOGNIZED', expansionDetail: 'UNKNOWN_CODE' });
    expect(j.rows?.[1].incomingComposition).toBeUndefined();
  });

  it('채울 줄이 0줄이면 eligible:false 이고 대표 사유와 줄별 상세가 있다', () => {
    const allSame = judge(liveRows({ 1: { composition: 'POLYESTER 70%, POLYURETHANE 30%' }, 2: { composition: 'POLYESTER 70%, POLYURETHANE 30%' }, 3: { composition: 'POLYESTER 70%, POLYURETHANE 30%' } }));
    expect(allSame).toMatchObject({ eligible: false, reason: 'ALREADY_FILLED_SAME', matchMode: 'multi', multi: { fillCount: 0 } });
    expect(statuses(allSame)).toEqual(['ALREADY_FILLED_SAME', 'ALREADY_FILLED_SAME', 'ALREADY_FILLED_SAME']);

    const mixed = judge(liveRows({ 1: { composition: 'WOOL 100%' }, 2: { composition: 'POLYESTER 70%, POLYURETHANE 30%' } }), fileRows(['P/SP=70/30', 'P/SP=70/30', undefined]));
    expect(mixed).toMatchObject({ eligible: false, reason: 'CONFLICT_DIFFERENT' });
    expect(statuses(mixed)).toEqual(['CONFLICT_DIFFERENT', 'ALREADY_FILLED_SAME', 'NO_INCOMING_COMPOSITION']);

    expect(judge(liveRows(), fileRows([undefined, undefined, undefined])).reason).toBe('NO_INCOMING_COMPOSITION');
    expect(judge(liveRows(), fileRows(['X/Y=1/2', 'X/Y=1/2', 'X/Y=1/2'])).reason).toBe('COMPOSITION_UNRECOGNIZED');
  });

  it('자리표시자·공백만 있는 기존 값은 "비어 있음"으로 보고 채운다(1줄 경로와 같음)', () => {
    const j = judge(liveRows({ 1: { composition: '-' }, 2: { composition: '   ' } }), fileRows());
    expect(statuses(j)).toEqual(['fill', 'fill', 'fill']);
  });
});

describe('같은 파일 가드(짝별 + 나머지 행)', () => {
  it('짝 하나의 규격이 다르면 FILE_MISMATCH 이고 짝별 결과가 info 에 있다', () => {
    const j = judge(liveRows(), fileRows(undefined, { 1: { spec: 'W-137' } }));
    expect(j).toMatchObject({ eligible: false, reason: 'FILE_MISMATCH', matchMode: 'multi' });
    expect(j.info.outerSpec).toBe('mismatch');
    expect(j.info.pairChecks).toEqual([
      { bomItemId: 1, incomingIndex: 0, spec: 'match', consumption: 'match' },
      { bomItemId: 2, incomingIndex: 1, spec: 'mismatch', consumption: 'match' },
      { bomItemId: 3, incomingIndex: 2, spec: 'match', consumption: 'match' },
    ]);
    expect(j.rows).toBeUndefined();
  });

  it('짝 하나의 요척이 다르면 FILE_MISMATCH', () => {
    expect(judge(liveRows(), fileRows(undefined, { 2: { consumption: 2.04 } })).reason).toBe('FILE_MISMATCH');
  });

  it('규격·요척이 둘 다 비교되지 않는 짝이 있으면 FILE_MISMATCH', () => {
    const j = judge(liveRows({ 1: { spec: 'N/A', consumption: null } }), fileRows(undefined, { 0: { spec: '', consumption: undefined } }));
    expect(j.reason).toBe('FILE_MISMATCH');
  });

  it('나머지 행 대응이 모자라면 FILE_MISMATCH(기준은 1줄 경로와 같다)', () => {
    const other = [inc('안감', '', 'L-999', 9.9), inc('심지', '', 'I-999', 9.9), inc('부자재', '', '', 1)];
    expect(judge(liveRows(), [...fileRows().slice(0, 3), ...other]).reason).toBe('FILE_MISMATCH');
    expect(judge(liveRows(), fileRows().slice(0, 3)).reason).toBe('FILE_MISMATCH'); // 나머지 행이 아예 없음
    // 비교할 수 있는 나머지 행 2줄 중 1줄만 대응하면 절반이지만 2줄 미만이라 거부
    const half = [inc('안감', '', 'L-110', 0.83), inc('심지', '', 'I-999', 9.9)];
    expect(judge(liveRows(), [...fileRows().slice(0, 3), ...half]).reason).toBe('FILE_MISMATCH');
  });

  it('나머지 행이 같은 파일 기준을 충족하면 통과한다', () => {
    expect(judge().info).toMatchObject({ comparableOtherRows: 2, matchedOtherRows: 2, outerSpec: 'match', outerConsumption: 'match' });
  });
});

// 1줄 경로의 가드 식과 다중 줄 경로의 가드 식이 같은 의미인지 — 기존 1줄·파일 1줄 상황을 두 판정에 모두 넣어 결과를 대조한다.
describe('1줄 경로와의 교차 검증(가드·줄별 판정이 같은 의미)', () => {
  const liveOne = (over: Partial<FillLiveRow> = {}, others: FillLiveRow[] = liveRows().slice(3)): FillLiveRow[] => [{ ...live(1, '소재', 'BEIGE', 'W-150', 1.37), ...over }, ...others];
  const fileOne = (over: Record<string, unknown> = {}, others: unknown[] = fileRows().slice(3)): unknown[] => [{ ...inc('겉감', 'BEIGE', 'W-150', 1.37, 'P/SP=70/30'), ...over }, ...others];

  const cases: [string, FillLiveRow[], unknown[]][] = [
    ['정상', liveOne(), fileOne()],
    ['규격 다름', liveOne(), fileOne({ spec: 'W-137' })],
    ['요척 다름', liveOne(), fileOne({ consumption: 2.04 })],
    ['규격만 비교됨', liveOne({ consumption: null }), fileOne({ consumption: undefined })],
    ['둘 다 비교 안 됨', liveOne({ spec: 'N/A', consumption: null }), fileOne({ spec: '', consumption: undefined })],
    ['나머지 행 모두 다름', liveOne(), fileOne({}, [inc('안감', '', 'L-9', 9), inc('심지', '', 'I-9', 9)])],
    ['나머지 행 절반', liveOne(), fileOne({}, [inc('안감', '', 'L-110', 0.83), inc('심지', '', 'I-9', 9)])],
    ['나머지 행 없음', liveOne({}, []), fileOne({}, [])],
    ['나머지 1줄만 비교 가능(겉감 둘 다 일치)', liveOne({}, [live(4, '안감', 'N/A', 'L-110', 0.83)]), fileOne({}, [inc('안감', '', 'L-110', 0.83)])],
    ['나머지 1줄만 비교 가능(겉감 규격만 일치)', liveOne({ consumption: null }, [live(4, '안감', 'N/A', 'L-110', 0.83)]), fileOne({ consumption: undefined }, [inc('안감', '', 'L-110', 0.83)])],
    ['기존 값 같음', liveOne({ composition: 'POLYESTER 70%, POLYURETHANE 30%' }), fileOne()],
    ['기존 값 다름', liveOne({ composition: 'WOOL 100%' }), fileOne()],
    ['엑셀 혼용률 없음', liveOne(), fileOne({ composition: undefined })],
    ['해석 불가 약어', liveOne(), fileOne({ composition: 'X/Y=70/30' })],
    ['기존 값 + 해석 불가 약어', liveOne({ composition: 'WOOL 100%' }), fileOne({ composition: 'X/Y=70/30' })],
  ];

  it.each(cases)('%s', (_label, liveInput, fileInput) => {
    const input = { styleNo: 'SYN-1', registered: true, liveRows: liveInput, incomingRows: fileInput } as never;
    const a = judgeOuterFabricCompositionFill(input);
    const b = judgeOuterFabricCompositionFillMulti(input, a.info);
    expect({ eligible: b.eligible, reason: b.reason ?? (b.eligible ? undefined : (b.rows?.[0]?.status as string)) }).toEqual({
      eligible: a.eligible,
      reason: a.reason,
    });
    if (a.eligible) expect(b.rows?.[0].incomingComposition).toBe(a.incomingComposition);
    if (a.reason === 'ALREADY_FILLED_SAME' || a.reason === 'CONFLICT_DIFFERENT') expect(b.rows?.[0].existingComposition).toBe(a.existingComposition);
    // 나머지 행 대응 수도 같다(가드가 간 경우).
    if (b.info.matchedOtherRows != null && a.reason !== 'NO_INCOMING_COMPOSITION') {
      expect([b.info.comparableOtherRows, b.info.matchedOtherRows]).toEqual([a.info.comparableOtherRows, a.info.matchedOtherRows]);
    }
  });
});

describe('응답 순서', () => {
  it('DB 가 행을 어떤 순서로 돌려줘도 rows 는 bomItemId 순이고 짝은 같다', () => {
    const forward = judge(liveRows());
    const shuffled = liveRows();
    const reordered = [shuffled[2], shuffled[0], ...shuffled.slice(3), shuffled[1]];
    const b = judge(reordered);
    expect(b.rows?.map((r) => r.bomItemId)).toEqual([1, 2, 3]);
    expect(b.rows).toEqual(forward.rows);
  });
});
