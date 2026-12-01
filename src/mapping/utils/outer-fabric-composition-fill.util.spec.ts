import { judgeOuterFabricCompositionFill, filledComposition, type FillLiveRow } from './outer-fabric-composition-fill.util';

// PR-264: 겉감 혼용률 채우기 판정. 전부 합성 값.
const row = (bomItemId: number, category: string | null, spec: string | null, consumption: number | null, composition: string | null = null): FillLiveRow => ({
  bomItemId, category, spec, consumption, composition,
});

// 작지에서 만들어진 모양: 구분 '소재', 자재명은 파일과 다르다(판정은 이름을 받지도 않는다). 낱개 부자재는 규격 N/A·요척 1.
const jakjiLive = (): FillLiveRow[] => [
  row(1, '소재', 'W-150', 1.37),
  row(2, '안감', 'L-110', 0.83),
  row(3, '심지', 'I-90', 0.21),
  row(4, '부자재', 'N/A', 1),
];
// 엑셀에서 만들어진 모양: 구분은 ITEM 칸 원문.
const excelLive = (): FillLiveRow[] => [
  row(11, '겉감\r\nOUT-SHELL', 'W-150', 1.37),
  row(12, '안감\r\nLINING', 'L-110', 0.83),
  row(13, 'INTERLINING', 'N/A', 0.21),
  row(14, 'MAIN LABEL', 'N/A', 1),
];
// PR-266: 사전에 없는 약어(X/Y)는 이제 채우지 않으므로, 채울 수 있는 합성 값은 약어가 아닌 표기를 쓴다.
const FILL = 'FIBERX 60%, FIBERY 40%';
// 파일(파서 출력 모양): 규격 없는 칸은 빈 문자열.
const file = (outer: Record<string, unknown> = {}) => [
  { category: '겉감\r\nOUT-SHELL', itemName: '겉감 OUT-SHELL', spec: 'W-150', consumption: 1.37, composition: FILL, ...outer },
  { category: '안감\r\nLINING', itemName: '안감 LINING', spec: 'L-110', consumption: 0.83 },
  { category: 'INTERLINING', itemName: 'INTERLINING', spec: '', consumption: 0.21 },
  { category: 'INTERLINING', itemName: 'INTERLINING 2', spec: 'I-90', consumption: 0.21 },
  { category: 'MAIN LABEL', itemName: 'MAIN LABEL', spec: '', consumption: 1 },
];
// 다른 스타일의 파일(겉감 규격·요척이 다름).
const otherFile = () => [
  { category: '겉감 OUT-SHELL', itemName: '겉감 OUT-SHELL', spec: 'W-137', consumption: 2.04, composition: 'P/Q=70/30' },
  { category: '안감', itemName: '안감 LINING', spec: 'L-122', consumption: 1.11 },
  { category: 'MAIN LABEL', itemName: 'MAIN LABEL', spec: '', consumption: 1 },
];

const judge = (over: Record<string, unknown> = {}) =>
  judgeOuterFabricCompositionFill({ styleNo: 'SYN-1', registered: true, liveRows: jakjiLive(), incomingRows: file(), ...over } as never);
const withTarget = (patch: Partial<FillLiveRow>, rows = jakjiLive()) => [{ ...rows[0], ...patch }, ...rows.slice(1)];

describe('judgeOuterFabricCompositionFill (PR-264)', () => {
  it.each([
    ['① 작지 모양(구분 소재)', jakjiLive(), 1],
    ['② 엑셀 모양(구분 겉감 OUT-SHELL)', excelLive(), 11],
    ['② 구분 겉감', withTarget({ category: '겉감' }), 1],
  ])('%s: 빈 겉감 1줄 + 파일 겉감 1줄이면 채울 수 있고 값은 그대로다', (_label, liveRows, targetId) => {
    expect(judge({ liveRows })).toMatchObject({ eligible: true, targetBomItemId: targetId, outerRowIndex: 0, incomingComposition: FILL });
  });

  it('③ 기존 겉감 계열 0줄·2줄 이상은 거부', () => {
    expect(judge({ liveRows: jakjiLive().slice(1) }).reason).toBe('NO_OUTER_FABRIC_ROW');
    expect(judge({ liveRows: [...jakjiLive(), row(9, '겉감', 'W-150', 1.37, 'A 100%')] }).reason).toBe('MULTIPLE_OUTER_FABRIC_ROWS');
  });

  it('④ 파일의 겉감 계열 0줄·2줄 이상은 거부', () => {
    expect(judge({ incomingRows: file().slice(1) }).reason).toBe('INCOMING_OUTER_FABRIC_NOT_ONE');
    expect(judge({ incomingRows: [...file(), file()[0]] }).reason).toBe('INCOMING_OUTER_FABRIC_NOT_ONE');
  });

  it.each([undefined, null, '', '   ', '-', '—', 'N/A', 'na', '없음', '해당없음', 'null', 60, {}, 'A'.repeat(501)])(
    '⑤ 파일 혼용률이 %p 이면 NO_INCOMING_COMPOSITION',
    (composition) => {
      expect(judge({ incomingRows: file({ composition }) })).toMatchObject({ eligible: false, reason: 'NO_INCOMING_COMPOSITION' });
    },
  );

  it('⑥ 이미 같은 값 / 다른 값: 거부하고 두 값을 알려 준다(대소문자·공백 차이는 다른 값)', () => {
    const incomingRows = file({ composition: 'X/Y=60/40' }); // 해석할 수 없는 표기는 앞뒤 공백을 뺀 문자열 비교
    expect(judge({ incomingRows, liveRows: withTarget({ composition: ' X/Y=60/40 ' }) })).toMatchObject({
      eligible: false, reason: 'ALREADY_FILLED_SAME', existingComposition: 'X/Y=60/40', incomingComposition: 'X/Y=60/40',
    });
    for (const composition of ['X/Y=70/30', 'x/y=60/40', 'X/Y = 60/40', 'X/Y=60/40%']) {
      expect(judge({ incomingRows, liveRows: withTarget({ composition }) })).toMatchObject({ eligible: false, reason: 'CONFLICT_DIFFERENT', existingComposition: composition });
    }
  });

  it('기존 값의 "비어 있음"은 checkComposition 의 자리표시자 기준이고, 길이 상한을 넘는 기존 값은 비어 있음이 아니다', () => {
    for (const composition of [null, '', '   ', '-', 'N/A', '없음']) {
      expect(judge({ liveRows: withTarget({ composition }) }).eligible).toBe(true);
    }
    const long = 'A'.repeat(501);
    expect(filledComposition(long)).toBe(long);
    expect(judge({ liveRows: withTarget({ composition: long }) }).reason).toBe('CONFLICT_DIFFERENT');
  });

  it('⑦ 겉감 행의 규격 또는 요척이 다르면 FILE_MISMATCH(나머지 행이 모두 맞아도)', () => {
    expect(judge({ incomingRows: file({ spec: 'W-137' }) })).toMatchObject({ reason: 'FILE_MISMATCH', info: { outerSpec: 'mismatch', outerConsumption: 'match' } });
    expect(judge({ incomingRows: file({ consumption: 1.38 }) })).toMatchObject({ reason: 'FILE_MISMATCH', info: { outerSpec: 'match', outerConsumption: 'mismatch' } });
    // 규격 표기는 앞뒤 공백만 정리한다(느슨하게 맞추지 않는다).
    expect(judge({ incomingRows: file({ spec: 'w-150' }) }).reason).toBe('FILE_MISMATCH');
    expect(judge({ incomingRows: file({ spec: 'W 150' }) }).reason).toBe('FILE_MISMATCH');
    expect(judge({ incomingRows: file({ spec: '  W-150 ' }) }).eligible).toBe(true);
  });

  it('겉감 행에서 비교할 수 있는 값이 하나도 없으면 거부, 하나만 비교되면 나머지 행의 근거가 있어야 통과', () => {
    expect(judge({ incomingRows: file({ spec: '', consumption: 0 }) })).toMatchObject({ reason: 'FILE_MISMATCH', info: { outerSpec: 'notCompared', outerConsumption: 'notCompared' } });
    expect(judge({ liveRows: withTarget({ spec: 'N/A', consumption: 0 }) }).reason).toBe('FILE_MISMATCH');
    expect(judge({ liveRows: withTarget({ spec: 'N/A' }) })).toMatchObject({ eligible: true, info: { outerSpec: 'notCompared', outerConsumption: 'match', comparableOtherRows: 2, matchedOtherRows: 2 } });
  });

  it.each([['작지 모양', jakjiLive()], ['엑셀 모양', excelLive()]])('⑧ %s: 다른 스타일의 파일은 거부', (_label, liveRows) => {
    expect(judge({ liveRows, incomingRows: otherFile() }).reason).toBe('FILE_MISMATCH');
  });

  it('⑧ 겉감 규격·요척이 우연히 같아도 나머지 행이 대응하지 않으면 거부', () => {
    const incomingRows = [file()[0], ...otherFile().slice(1)];
    expect(judge({ incomingRows })).toMatchObject({ reason: 'FILE_MISMATCH', info: { outerSpec: 'match', outerConsumption: 'match', comparableOtherRows: 2, matchedOtherRows: 0 } });
  });

  it('⑧ 낱개 부자재(규격 없음·요척 1)는 몇 줄이 맞아도 근거가 되지 않는다', () => {
    const generic = [0, 1, 2, 3, 4].map((i) => row(20 + i, '부자재', 'N/A', 1));
    const liveRows = [...jakjiLive().slice(0, 3), ...generic];
    const incomingRows = [file()[0], ...generic.map((_g, i) => ({ category: '부자재', itemName: `G${i}`, consumption: 1 }))];
    expect(judge({ liveRows, incomingRows })).toMatchObject({ reason: 'FILE_MISMATCH', info: { comparableOtherRows: 2, matchedOtherRows: 0 } });
  });

  it('비교할 수 있는 나머지 행은 2줄 이상 그리고 절반 이상이 대응해야 한다', () => {
    const others = (n: number) => Array.from({ length: n }, (_v, i) => row(30 + i, '부자재', `S-${i}`, 2));
    const incoming = (n: number) => [file()[0], ...Array.from({ length: n }, (_v, i) => ({ category: '부자재', itemName: `F${i}`, spec: `S-${i}`, consumption: 2 }))];
    const run = (liveN: number, matchN: number) => judge({ liveRows: [jakjiLive()[0], ...others(liveN)], incomingRows: incoming(matchN) });
    expect(run(2, 1).reason).toBe('FILE_MISMATCH'); // 절반이지만 1줄뿐
    expect(run(2, 2).eligible).toBe(true);
    expect(run(4, 2).eligible).toBe(true); // 정확히 절반
    expect(run(5, 2).reason).toBe('FILE_MISMATCH');
    expect(run(5, 3).eligible).toBe(true);
  });

  it('대응은 1:1 이다 — 파일의 한 행이 기존 여러 행을 대신하지 않는다', () => {
    const liveRows = [jakjiLive()[0], row(2, '부자재', 'S', 2), row(3, '부자재', 'S', 2), row(4, '부자재', 'S', 2), row(5, '부자재', 'S', 2)];
    const incomingRows = [file()[0], { category: '부자재', itemName: 'A', spec: 'S', consumption: 2 }];
    expect(judge({ liveRows, incomingRows })).toMatchObject({ reason: 'FILE_MISMATCH', info: { comparableOtherRows: 4, matchedOtherRows: 1 } });
  });

  it('비교할 수 있는 나머지 행이 1줄 이하이면 겉감의 규격과 요척이 둘 다 같아야 하고 그 1줄도 대응해야 한다', () => {
    const only = [jakjiLive()[0]];
    expect(judge({ liveRows: only }).eligible).toBe(true);
    expect(judge({ liveRows: withTarget({ spec: 'N/A' }, only) }).reason).toBe('FILE_MISMATCH');
    expect(judge({ liveRows: only, incomingRows: file({ consumption: 0 }) }).reason).toBe('FILE_MISMATCH');
    expect(judge({ liveRows: [jakjiLive()[0], jakjiLive()[1]] }).eligible).toBe(true);
    expect(judge({ liveRows: [jakjiLive()[0], row(2, '안감', 'L-999', 9)] }).reason).toBe('FILE_MISMATCH');
  });

  it('⑨ 미등록·BOM 없음·잘못된 입력', () => {
    expect(judge({ registered: false }).reason).toBe('NOT_REGISTERED');
    expect(judge({ liveRows: null }).reason).toBe('NO_BOM');
    expect(judge({ liveRows: [] }).reason).toBe('NO_BOM');
    for (const over of [{ styleNo: '' }, { styleNo: '  ' }, { styleNo: 3 }, { incomingRows: [] }, { incomingRows: 'x' }, { incomingRows: [null] }, { incomingRows: [{ category: '겉감' }] }]) {
      expect(judge(over)).toMatchObject({ eligible: false, reason: 'INVALID_INPUT' });
    }
  });

  it('겉감 판정은 서버 공용 함수와 같다 — FABRIC·부소재·원단 소재는 겉감이 아니다', () => {
    for (const category of ['FABRIC', '부소재', '원단 소재', 'INTERLINING', '안감']) {
      expect(judge({ liveRows: withTarget({ category }) }).reason).toBe('NO_OUTER_FABRIC_ROW');
      expect(judge({ incomingRows: file({ category }) }).reason).toBe('INCOMING_OUTER_FABRIC_NOT_ONE');
    }
  });
});
