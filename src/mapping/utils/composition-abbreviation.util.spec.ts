import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';
import {
  COMPOSITION_ABBREVIATIONS,
  expandCompositionAbbreviation,
  parseCompositionFibers,
  compositionsEquivalent,
  compositionForStorage,
  looksLikeAbbreviation,
} from './composition-abbreviation.util';
import { classifyCompositionStatus, resolveCompositionUpdate } from './composition-update.util';
import { judgeOuterFabricCompositionFill } from './outer-fabric-composition-fill.util';

// PR-266: 혼용률 약어 풀이. 합성 비율만 쓴다.
const expand = (v: unknown) => expandCompositionAbbreviation(v);
const PSP = 'POLYESTER 70%, POLYURETHANE 30%';

describe('expandCompositionAbbreviation (PR-266)', () => {
  it('사전은 8개뿐이다', () => {
    expect(COMPOSITION_ABBREVIATIONS).toEqual({ P: 'POLYESTER', SP: 'POLYURETHANE', R: 'RAYON', N: 'NYLON', C: 'COTTON', A: 'ACRYLIC', W: 'WOOL', L: 'LINEN' });
  });

  it.each([
    ['P/SP=70/30%', PSP],
    ['p/sp=70/30', PSP],
    ['  P / SP = 70 / 30 %  ', PSP],
    ['P/SP=70%/30%', PSP],
    ['P/SP 70/30', PSP],
    ['P/SP=70.0/30.00', PSP],
    ['P/SP=070/30', PSP],
    ['P100', 'POLYESTER 100%'],
    ['P 100%', 'POLYESTER 100%'],
    ['P100%', 'POLYESTER 100%'],
    ['P=100', 'POLYESTER 100%'],
    ['R/N/SP=50/45/5', 'RAYON 50%, NYLON 45%, POLYURETHANE 5%'],
    ['P/SP=97.5/2.5', 'POLYESTER 97.5%, POLYURETHANE 2.5%'],
    ['P/SP=70/29.99', 'POLYESTER 70%, POLYURETHANE 29.99%'], // 합계 오차 ±0.01
  ])('① %p → %p', (raw, value) => {
    expect(expand(raw)).toEqual({ status: 'EXPANDED', value });
  });

  it.each(Object.entries(COMPOSITION_ABBREVIATIONS))('② %s 100 → %s', (code, fiber) => {
    expect(expand(`${code} 100%`)).toEqual({ status: 'EXPANDED', value: `${fiber} 100%` });
  });

  it.each([
    ['P/Q=70/30', 'UNKNOWN_CODE'],
    ['X/Y=60/40', 'UNKNOWN_CODE'],
    ['PU 100%', 'UNKNOWN_CODE'],
    ['CO 100', 'UNKNOWN_CODE'],
    ['T/C 65/35', 'UNKNOWN_CODE'],
    ['P/SP=100', 'COUNT_MISMATCH'],
    ['P=70/30', 'COUNT_MISMATCH'],
    ['P/SP=70/20', 'SUM_NOT_100'],
    ['P/SP=70/40', 'SUM_NOT_100'],
    ['P/SP=70/29.98', 'SUM_NOT_100'],
    ['P 73', 'SUM_NOT_100'],
    ['P/P=50/50', 'DUPLICATE_CODE'],
    ['P/SP=100/0', 'NON_POSITIVE'],
    ['P/SP=105/-5', 'NON_POSITIVE'],
    ['P/SP=70/30％', 'OTHER'], // 전각 %
    ['P/SP=７０/３０', 'OTHER'], // 전각 숫자
    ['P/SP==70/30', 'OTHER'], // 이중 =
    ['P/SP=70=30', 'OTHER'],
    ['겉감 P/SP=70/30%', 'OTHER'], // 한글 혼재
    ['P/SP=70/30% R 100%', 'OTHER'], // 한 줄에 두 문법
    ['P/SP=70/30%\nR/N=50/50', 'OTHER'],
    ['P 70% SP 30%', 'OTHER'],
    ['P70/SP30', 'OTHER'],
    ['ABCD=60/40', 'OTHER'], // 약어로 보임(PR-247 판정)
    ['면/폴리=60/40', 'OTHER'],
    ['P/SP/R/N/C/A/W=40/10/10/10/10/10/10', 'OTHER'], // 코드 7개
  ])('③ %p → UNRECOGNIZED(%s), 값을 만들지 않는다', (raw, reason) => {
    expect(expand(raw)).toEqual({ status: 'UNRECOGNIZED', reason });
  });

  it.each([
    PSP, 'POLYESTER 100%', 'COTTON 100', 'Cotton 60% polyester 40%', 'WOOL 90%, POLYURETHANE 10%', 'COTTON 60% / POLYESTER 40%',
    'FIBERX 60%, FIBERY 40%', 'X 60 Y 40', 'Xy 60% Z 40%', '면 100%', '１００％', 'COTTON', '', '   ',
  ])('④ %p → NOT_ABBREVIATION', (raw) => {
    expect(expand(raw)).toEqual({ status: 'NOT_ABBREVIATION' });
  });

  it('⑤ 입력 순서를 유지한다', () => {
    expect(expand('SP/P=30/70').value).toBe('POLYURETHANE 30%, POLYESTER 70%');
  });

  it('⑥ 풀이 결과를 다시 파싱하면 같은 맵이고, 다시 풀지 않는다', () => {
    const value = expand('R/N/SP=50/45/5').value as string;
    expect([...(parseCompositionFibers(value) as Map<string, number>)]).toEqual([['RAYON', 50], ['NYLON', 45], ['POLYURETHANE', 5]]);
    expect(expand(value).status).toBe('NOT_ABBREVIATION');
  });

  it('⑧ 비문자열에 예외가 없다', () => {
    for (const v of [null, undefined, 60, {}, [], true]) {
      expect(expand(v)).toEqual({ status: 'NOT_ABBREVIATION' });
      expect(parseCompositionFibers(v)).toBeNull();
      expect(compositionsEquivalent(v, PSP)).toBe(false);
      expect(compositionsEquivalent(v, v)).toBe(false);
      expect(compositionForStorage(v)).toEqual({ value: v });
    }
  });
});

describe('긴 적대적 입력에서도 바로 끝난다(PR-266 — 정규식 지수 시간 방지)', () => {
  const fill = (unit: string, tail: string) => unit.repeat(Math.floor((500 - tail.length) / unit.length)) + tail;
  it.each([
    ['긴 숫자열', fill('1', '!')],
    ['띄어 쓴 비율 구간', 'P/SP=' + fill('1 / ', '1 !').slice(0, 495)],
    ['% 와 공백이 섞인 구간', 'P/SP=' + fill('1 % / ', '!').slice(0, 495)],
    ['긴 공백', 'P' + ' '.repeat(498) + '!'],
    ['코드 구간', fill('P / ', '!')],
    ['소수 나열', fill('1.', '!')],
    ['짧은 토막 나열', fill('P 1 ', '한')],
    ['긴 표기 모양', 'A' + fill(' ', ' 1 !').slice(0, 499)],
    ['이름 모양 반복', fill('AB. ', '!')],
    ['전각 숫자열', fill('１', '!')],
  ])('%s', (_label, input) => {
    expect(input.length).toBeLessThanOrEqual(500);
    const started = Date.now();
    expandCompositionAbbreviation(input);
    parseCompositionFibers(input);
    compositionsEquivalent(input, 'POLYESTER 100%');
    expect(Date.now() - started).toBeLessThan(200);
  });
});

// PR-266 보강: 위 500자 시험은 길이의 제곱으로 느려지는 결함을 놓쳤다. 더 긴 입력으로 시간 상한을 고정한다.
describe('긴 입력의 처리 시간은 길이에 비례한다(PR-266 보강)', () => {
  const make = (pre: string, unit: string, suf: string, length: number) =>
    pre + unit.repeat(Math.ceil(length / unit.length)).slice(0, length - pre.length - suf.length) + suf;
  const runAll = (s: string) => {
    expandCompositionAbbreviation(s);
    parseCompositionFibers(s);
    compositionsEquivalent(s, 'POLYESTER 100%');
    compositionsEquivalent(s, s);
    looksLikeAbbreviation(s);
  };
  // 예열 1회 뒤 3회 중 가장 빠른 값(일시적인 GC 지연을 뺀다).
  const fastest = (s: string) => {
    runAll(s);
    let best = Infinity;
    for (let i = 0; i < 3; i++) {
      const started = process.hrtime.bigint();
      runAll(s);
      best = Math.min(best, Number(process.hrtime.bigint() - started) / 1e6);
    }
    return best;
  };

  const CASES: [string, string, string, string][] = [
    ['이름·숫자 뒤 긴 공백(알려진 반례)', 'A 1', ' ', '!'],
    ['이름·숫자 뒤 긴 탭', 'A 1', '\t', '!'],
    ['이름·숫자 뒤 긴 줄바꿈', 'A 1', '\n', '한'],
    ['% 뒤 긴 공백', 'A 1%', ' ', '!'],
    ['이름 뒤 긴 공백', 'A', ' ', '!'],
    ['이름 모양 반복', 'A', 'A ', '!'],
    ['점 이름 반복', 'A', '. ', '!'],
    ['코드 뒤 긴 공백', 'P', ' ', '!'],
    ['코드 쌍 반복', '', 'P/SP/', '!'],
    ['비율 구간 반복', 'P/SP=', '1 / ', '!'],
    ['% 구간 반복', 'P/SP=', '1 % /', '!'],
    ['긴 숫자열', '', '1', '!'],
    ['짧은 토막 반복', 'A', 'A1', ' 1'],
    ['쉼표 항목 반복', '', 'A 1,', '!'],
  ];

  it.each(CASES)('5,000자: %s', (_label, pre, unit, suf) => {
    // 고친 코드는 1ms 안팎이다. 느린 CI 를 감안한 상한 15ms — 고치기 전의 반례는 25ms 이상 걸렸다.
    expect(fastest(make(pre, unit, suf, 5000))).toBeLessThan(15);
  });

  it.each(CASES)('20,000자: %s', (_label, pre, unit, suf) => {
    // 길이 4배. 비례하면 수 ms, 제곱이면 400ms 이상이라 장비 속도와 상관없이 갈린다.
    expect(fastest(make(pre, unit, suf, 20000))).toBeLessThan(80);
  });

  it('구조 검사: 선택 문자 양옆에 공백 반복을 나란히 두지 않는다', () => {
    const source = fs.readFileSync(path.resolve(__dirname, 'composition-abbreviation.util.ts'), 'utf8');
    const code = source.replace(/^\s*\/\/.*$/gm, '');
    expect(code).not.toMatch(/\\s\*.\?\\s\*/);
  });
});

// PR-266 보강: 정규식을 고쳐도 해석 결과는 같아야 한다 — 고치기 전 정규식과 대조한다(짧은 입력에서만 실행).
describe('긴 표기 해석 결과는 정규식 수정 전후가 같다(PR-266 보강)', () => {
  const BEFORE = /^\s*([A-Za-z](?:[A-Za-z .-]*[A-Za-z.])?)\s+(\d+(?:\.\d+)?)\s*%?\s*$/;
  const before = (value: string): [string, number][] | null => {
    const m = BEFORE.exec(value);
    if (!m || !(Number(m[2]) > 0)) return null;
    return [[m[1].replace(/\s+/g, ' ').trim().toUpperCase(), Number(m[2])]];
  };
  const after = (value: string) => {
    const parsed = parseCompositionFibers(value);
    return parsed ? [...parsed] : null;
  };

  it.each([
    ['COTTON 100', 'COTTON', 100],
    ['COTTON 100%', 'COTTON', 100],
    ['COTTON 100 %', 'COTTON', 100],
    ['COTTON 100%   ', 'COTTON', 100],
    ['COTTON 100   ', 'COTTON', 100],
    ['COTTON 100 %   ', 'COTTON', 100],
    ['   COTTON    100   %', 'COTTON', 100],
    ['COTTON\t100\t%\t', 'COTTON', 100],
    ['COTTON 100\n', 'COTTON', 100],
    ['recycled  polyester 62.5%', 'RECYCLED POLYESTER', 62.5],
    ['T. FIBER-X 7 %', 'T. FIBER-X', 7],
    ['A 1', 'A', 1],
  ])('일치: %p', (value, name, amount) => {
    expect(after(value)).toEqual([[name, amount]]);
    expect(after(value)).toEqual(before(value));
  });

  it.each([
    'COTTON100%', 'COTTON 100%%', 'COTTON 100 % %', 'COTTON % 100', 'COTTON 100 %!', 'COTTON 100 !', 'COTTON 100 x', '100% COTTON',
    'COTTON', 'COTTON %', 'COTTON 100.%', 'COTTON .5%', 'COTTON -5%', 'COTTON 1 0', '면 100%', 'COTTON- 100%', 'COTTON 0%',
  ])('불일치: %p', (value) => {
    expect(after(value)).toBeNull();
    expect(after(value)).toEqual(before(value));
  });
});

describe('풀이 결과 길이 상한(PR-266 보강)', () => {
  // "POLYESTER 99.99" + 1 을 k 개 + "%" = 16 + k 자. 합계는 100 ±0.01 안이다.
  const single = (k: number) => `P=99.99${'1'.repeat(k)}`;

  it('500자 이하는 풀고, 501자부터는 풀지 않는다', () => {
    const at500 = expand(single(484));
    expect(at500.status).toBe('EXPANDED');
    expect((at500.value as string).length).toBe(500);
    expect(expand(single(485))).toEqual({ status: 'UNRECOGNIZED', reason: 'TOO_LONG' });
  });

  it('보통의 6코드 값은 풀린다', () => {
    const six = expand('SP/P/R/N/C/A=10/10/20/20/20/20');
    expect(six.status).toBe('EXPANDED');
    expect((six.value as string).length).toBeLessThan(100);
  });

  it('입력이 500자 이내라도 풀이 결과가 넘으면: 풀지 않고, 저장 경로에서는 원문 그대로, 같은 값 판정은 문자열 비교', () => {
    const head = 'SP/P/R/N/C/A=10/10/20/20/20/20.';
    const input = `${head}${'0'.repeat(500 - head.length - 1)}1`;
    expect(input).toHaveLength(500);
    expect(expand(input)).toEqual({ status: 'UNRECOGNIZED', reason: 'TOO_LONG' });
    expect(compositionForStorage(input)).toEqual({ value: input });
    expect(compositionsEquivalent(input, input)).toBe(true);
    expect(compositionsEquivalent(input, 'POLYURETHANE 10%, POLYESTER 10%, RAYON 20%, NYLON 20%, COTTON 20%, ACRYLIC 20%')).toBe(false);
  });
});

describe('parseCompositionFibers (PR-266)', () => {
  it('% 가 일부 빠진 긴 표기도 읽는다', () => {
    expect([...(parseCompositionFibers('polyester  70, Polyurethane 30%') as Map<string, number>)]).toEqual([['POLYESTER', 70], ['POLYURETHANE', 30]]);
  });
  it.each(['POLYESTER 50%, POLYESTER 50%', 'COTTON 60% POLYESTER 40%', 'COTTON100%', '면 100%', 'COTTON', 'COTTON 0%', 'A/B 100%', '60% COTTON', '', 'COTTON 100%,'])(
    '해석할 수 없으면 null: %p',
    (v) => expect(parseCompositionFibers(v)).toBeNull(),
  );
});

describe('⑦ compositionsEquivalent (PR-266)', () => {
  it.each([
    ['POLYESTER 70, POLYURETHANE 30%', 'P/SP=70/30%'],
    ['POLYURETHANE 30%, POLYESTER 70%', 'P/SP=70/30'],
    [PSP, 'polyester 70.0 %, polyurethane 30'],
    ['X/Y=60/40', ' X/Y=60/40 '], // 해석 불가 → 문자열 비교
    ['COTTON 60% POLYESTER 40%', 'COTTON 60% POLYESTER 40%'],
  ])('같다: %p ≡ %p', (a, b) => {
    expect(compositionsEquivalent(a, b)).toBe(true);
    expect(compositionsEquivalent(b, a)).toBe(true);
  });
  it.each([
    [PSP, 'P/SP=75/25'],
    [PSP, 'POLYESTER 70%'],
    [PSP, 'POLYESTER 70%, ELASTANE 30%'], // 이름이 다르면 동의어로 보지 않는다
    ['COTTON 60% POLYESTER 40%', 'COTTON 60%, POLYESTER 40%'], // 한쪽을 해석 못 하면 문자열 비교
    ['X/Y=60/40', 'x/y=60/40'],
    ['P/SP=70/20', 'POLYESTER 70%, POLYURETHANE 20%'], // 해석 불가 약어는 같다고 하지 않는다
    ['', ''],
  ])('다르다: %p ≠ %p', (a, b) => {
    expect(compositionsEquivalent(a, b)).toBe(false);
  });
});

describe('저장 판정과의 관계 (PR-266)', () => {
  it('비교 화면의 상태(classifyCompositionStatus)는 바꾸지 않는다 — 표기만 달라도 differs', () => {
    expect(classifyCompositionStatus(PSP, 'P/SP=70/30%')).toBe('differs');
    expect(classifyCompositionStatus('POLYESTER 70, POLYURETHANE 30', PSP)).toBe('differs');
  });
  it('저장 판정: 표기만 다르면 same(불변·알림 없음), 덮어쓰기를 고르면 이전처럼 교체, 비율이 다르면 유지', () => {
    const old = 'POLYESTER 70, POLYURETHANE 30';
    expect(resolveCompositionUpdate(old, PSP, false)).toEqual({ status: 'same', value: old, changed: false, keptDifferent: false });
    expect(resolveCompositionUpdate(old, PSP, true)).toMatchObject({ status: 'differs', value: PSP, changed: true });
    expect(resolveCompositionUpdate(old, 'POLYESTER 75%, POLYURETHANE 25%', false)).toMatchObject({ changed: false, keptDifferent: true });
  });
  it('compositionForStorage: 풀 수 있으면 풀이값과 원문, 아니면 들어온 값 그대로', () => {
    expect(compositionForStorage(' P/SP=70/30 ')).toEqual({ value: PSP, expandedFrom: 'P/SP=70/30' });
    for (const v of ['P/Q=70/30', '  자유 문장  ', '', PSP]) expect(compositionForStorage(v)).toEqual({ value: v });
  });
});

describe('겉감 채우기 판정 (PR-266)', () => {
  const live = (composition: string | null) => [{ bomItemId: 1, category: '소재', spec: 'W-150', consumption: 1.37, composition }];
  const judge = (excel: string, existing: string | null = null, spec = 'W-150') =>
    judgeOuterFabricCompositionFill({ styleNo: 'SYN-1', registered: true, liveRows: live(existing), incomingRows: [{ category: '겉감', itemName: 'O', spec, consumption: 1.37, composition: excel }] });

  it('EXPANDED: 채울 값은 풀이값이고 원문을 함께 돌려준다', () => {
    expect(judge('P/SP=70/30%')).toMatchObject({ eligible: true, incomingComposition: PSP, sourceComposition: 'P/SP=70/30%', expandedComposition: PSP, expansionStatus: 'EXPANDED' });
  });
  it('NOT_ABBREVIATION: 원문 그대로', () => {
    expect(judge('FIBERX 100%')).toMatchObject({ eligible: true, incomingComposition: 'FIBERX 100%', sourceComposition: 'FIBERX 100%', expandedComposition: null, expansionStatus: 'NOT_ABBREVIATION' });
  });
  it('UNRECOGNIZED + 빈 칸: 거부하고 채울 값이 없다', () => {
    const r = judge('P/SP=70/20');
    expect(r).toMatchObject({ eligible: false, reason: 'COMPOSITION_UNRECOGNIZED', sourceComposition: 'P/SP=70/20', expandedComposition: null, expansionStatus: 'UNRECOGNIZED', expansionDetail: 'SUM_NOT_100' });
    expect(r.incomingComposition).toBeUndefined();
  });
  it('기존 값이 있으면 같음/다름이 먼저다(해석 불가 값은 문자열이 같을 때만 같음)', () => {
    expect(judge('P/SP=70/30%', 'POLYESTER 70, POLYURETHANE 30%').reason).toBe('ALREADY_FILLED_SAME');
    expect(judge('P/SP=75/25%', PSP).reason).toBe('CONFLICT_DIFFERENT');
    expect(judge('X/Y=60/40', 'X/Y=60/40').reason).toBe('ALREADY_FILLED_SAME');
    expect(judge('X/Y=60/40', PSP)).toMatchObject({ reason: 'CONFLICT_DIFFERENT', existingComposition: PSP, incomingComposition: 'X/Y=60/40' });
  });
  it('가드가 값 단계보다 앞이다(순서 불변) — 다른 파일이면 해석 불가여도 FILE_MISMATCH', () => {
    const r = judge('X/Y=60/40', null, 'W-137');
    expect(r.reason).toBe('FILE_MISMATCH');
  });
});

describe('PR-247/248 "약어로 보임" 판정과 서버 판정의 일치', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../../../frontend-app/src/utils/compositionReview.ts'), 'utf8');
  const fn = source.slice(source.indexOf('export function looksLikeAbbreviatedComposition'));
  const js = ts.transpileModule(fn.slice(0, fn.indexOf('\n}') + 2).replace('export ', ''), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
  const front = new Function(`${js}; return looksLikeAbbreviatedComposition;`)() as (v: string) => boolean;

  it.each(['R/N/SP=50/45/5', 'C/P=60/40', ' C/P 60/40 ', 'A=1', 'C/P=60%/40%', 'POLYESTER 100%', '', 'COTTON', 'A/B', '면/폴리=60/40', 'X 60 Y 40'])(
    '%p',
    (v) => expect(looksLikeAbbreviation(v)).toBe(front(v)),
  );
  it('프런트가 "약어로 보임"이라 하는 값은 서버에서 EXPANDED 또는 UNRECOGNIZED 다', () => {
    for (const v of ['R/N/SP=50/45/5', 'C/P=60/40', 'A=1', '면/폴리=60/40', 'X/Y=60/40']) {
      expect(expand(v).status).not.toBe('NOT_ABBREVIATION');
    }
  });
});
