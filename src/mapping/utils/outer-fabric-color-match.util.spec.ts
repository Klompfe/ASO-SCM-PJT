import { colorCompatibility, isAbbreviationOf, matchOuterColors, normalizeColor } from './outer-fabric-color-match.util';

// PR-269: 겉감 색상 호환·짝짓기 — 순수 함수. 색상은 BEIGE/GREY 같은 일반 이름의 합성 값만 쓴다.
const compat = (a: unknown, b: unknown) => colorCompatibility(normalizeColor(a), normalizeColor(b));

describe('normalizeColor', () => {
  it.each([
    ['  beige  ', ['BEIGE']],
    ['dark   grey', ['DARK', 'GREY']],
    ['DARK-GREY', ['DARK', 'GREY']],
    ['BEIGE/BE', ['BEIGE', 'BE']],
    ['beige,be', ['BEIGE', 'BE']],
    ['BEIGE\tBE\r\n', ['BEIGE', 'BE']],
  ])('%p → %p (대소문자·공백·구분자 변형)', (input, expected) => {
    expect(normalizeColor(input)).toEqual(expected);
  });

  it.each([[''], ['   '], ['N/A'], ['n/a'], ['NA'], ['FREE'], ['free'], ['NONE'], ['-'], [null], [undefined], [12], [{}], [['BEIGE']]])(
    '색상 없음·비문자열 %p 은 비교할 수 없다(null, 예외 없음)',
    (input) => {
      expect(normalizeColor(input)).toBeNull();
    },
  );

  it('길이 40자 초과·단어 7개 초과는 비교할 수 없다(경계 값은 허용)', () => {
    expect(normalizeColor('A'.repeat(40))).toEqual(['A'.repeat(40)]);
    expect(normalizeColor('A'.repeat(41))).toBeNull();
    expect(normalizeColor('A B C D E F')).toHaveLength(6);
    expect(normalizeColor('A B C D E F G')).toBeNull();
  });
});

describe('isAbbreviationOf', () => {
  it.each([
    ['BE', 'BEIGE', true], ['BK', 'BLACK', true], ['GR', 'GREY', true], ['GY', 'GREY', true], ['BLK', 'BLACK', true],
    ['BE', 'BE', false], // 같은 글자는 약자가 아니라 정확 일치
    ['BE', 'B', false], ['B', 'BEIGE', false], // 1글자는 약자가 아니다
    ['EB', 'BEIGE', false], // 첫 글자가 달라서
    ['BG', 'BEIGE', true], ['BEIG', 'BEIGE', false], // 4글자는 약자로 보지 않는다
    ['KB', 'BLACK', false], ['RD', 'BEIGE', false],
  ])('%s ⊂ %s → %p', (abbr, full, expected) => {
    expect(isAbbreviationOf(abbr, full)).toBe(expected);
  });
});

describe('colorCompatibility', () => {
  it('① 정확 일치(단어 하나가 같음)', () => {
    expect(compat('BEIGE', 'BEIGE')).toBe('exact');
    expect(compat('BEIGE BE', 'BEIGE')).toBe('exact');
    expect(compat('beige', 'Beige')).toBe('exact');
    expect(compat('DARK GREY DG', 'GREY')).toBe('exact');
  });

  it('② 약자(순서대로 나타나는 부분 수열 + 첫 글자 같음)와 여러 단어의 머리글자', () => {
    expect(compat('BE', 'BEIGE')).toBe('abbr');
    expect(compat('BEIGE', 'BE')).toBe('abbr'); // 방향 무관
    expect(compat('BK', 'BLACK')).toBe('abbr');
    expect(compat('GR', 'GREY')).toBe('abbr');
    expect(compat('DG', 'DARK GREY')).toBe('abbr');
    expect(compat('DARK GREY', 'DG')).toBe('abbr');
  });

  it('③ 비호환: 서로 다른 색, 첫 글자가 다른 약자', () => {
    expect(compat('RD', 'BEIGE')).toBeNull();
    expect(compat('BEIGE', 'GREY')).toBeNull();
    expect(compat('BEIGE', 'BLACK')).toBeNull();
    expect(compat('DG', 'GREY')).toBeNull(); // 머리글자 약자는 전체 색상(여러 단어)에만 맞는다
  });

  it('③ 약자 규칙상 BE 는 BLUE 에도 맞는다(모호 판정의 근거)', () => {
    expect(compat('BE', 'BLUE')).toBe('abbr');
    expect(compat('BE', 'BEIGE')).toBe('abbr');
  });

  it('④ 색상 없음은 어느 쪽이든 호환 없음', () => {
    for (const none of ['N/A', '', 'FREE', null, undefined]) {
      expect(compat(none, 'BEIGE')).toBeNull();
      expect(compat('BEIGE', none)).toBeNull();
      expect(compat(none, none)).toBeNull();
    }
  });

  it('⑤ 길이·단어 수 상한 초과는 호환 없음', () => {
    expect(compat('BEIGE'.repeat(10), 'BEIGE'.repeat(10))).toBeNull();
    expect(compat('A B C D E F G', 'A')).toBeNull();
  });

  it('⑧ 입력이 이상해도 예외 없이 null', () => {
    expect(() => colorCompatibility(null, null)).not.toThrow();
    expect(compat(Symbol.iterator as never, 'BEIGE')).toBeNull();
  });
});

describe('matchOuterColors', () => {
  const pairsOf = (r: ReturnType<typeof matchOuterColors>) => (r.ok === true ? r.pairs.map((p) => [p.liveIndex, p.incomingIndex, p.basis]) : r);

  it('유일한 짝짓기를 채택한다(전체 이름 일치)', () => {
    expect(pairsOf(matchOuterColors(['BEIGE', 'GREY', 'BLACK'], ['BEIGE', 'GREY', 'BLACK']))).toEqual([[0, 0, 'exact'], [1, 1, 'exact'], [2, 2, 'exact']]);
  });

  it('순서가 뒤바뀌어도 색상으로 올바르게 짝짓는다', () => {
    expect(pairsOf(matchOuterColors(['BEIGE', 'GREY', 'BLACK'], ['BLACK', 'BEIGE', 'GREY']))).toEqual([[0, 1, 'exact'], [1, 2, 'exact'], [2, 0, 'exact']]);
  });

  it('시스템은 약자·혼합, 엑셀은 전체 이름이어도 짝짓는다(근거가 짝마다 기록된다)', () => {
    const r = matchOuterColors(['BE', 'BK', 'GR'], ['GREY', 'BEIGE', 'BLACK']);
    expect(pairsOf(r)).toEqual([[0, 1, 'abbr'], [1, 2, 'abbr'], [2, 0, 'abbr']]);
  });

  it('순서만 같고 색상이 다르면 거부(OUTER_COLOR_NO_MATCH) — 순서로 추측하지 않는다', () => {
    expect(matchOuterColors(['BEIGE', 'GREY'], ['RED', 'BLACK'])).toEqual({ ok: false, reason: 'OUTER_COLOR_NO_MATCH' });
  });

  it('짝이 없는 줄이 하나라도 있으면 거부', () => {
    expect(matchOuterColors(['BEIGE', 'GREY', 'BLACK'], ['BEIGE', 'GREY', 'RED'])).toEqual({ ok: false, reason: 'OUTER_COLOR_NO_MATCH' });
  });

  it('색상이 비어 있는 줄이 섞이면 거부', () => {
    expect(matchOuterColors(['BEIGE', 'N/A'], ['BEIGE', 'GREY'])).toEqual({ ok: false, reason: 'OUTER_COLOR_NO_MATCH' });
    expect(matchOuterColors(['BEIGE', 'GREY'], ['BEIGE', ''])).toEqual({ ok: false, reason: 'OUTER_COLOR_NO_MATCH' });
  });

  it('약자가 여러 색에 맞아 대안 짝짓기가 생기면 모호(OUTER_COLOR_AMBIGUOUS)', () => {
    // GR·GE 는 둘 다 GREEN 과 GREY 에 맞는다(첫 글자 같고 나머지가 순서대로 나타남) → 완전 짝짓기가 둘.
    expect(matchOuterColors(['GR', 'GE'], ['GREEN', 'GREY'])).toEqual({ ok: false, reason: 'OUTER_COLOR_AMBIGUOUS' });
    // 같은 단어(GREY)를 공유하는 두 색은 서로 바뀌어도 맞는다.
    expect(matchOuterColors(['DARK GREY', 'LIGHT GREY'], ['DARK GREY', 'LIGHT GREY'])).toEqual({ ok: false, reason: 'OUTER_COLOR_AMBIGUOUS' });
  });

  it('약자가 한 색에만 맞으면 유일한 짝이다(BE/BL 는 BEIGE/BLUE 에 한 가지로만 짝지어진다)', () => {
    expect(pairsOf(matchOuterColors(['BE', 'BL'], ['BEIGE', 'BLUE']))).toEqual([[0, 0, 'abbr'], [1, 1, 'abbr']]);
    // 약자가 맞는 색이 없는 줄이 있으면 짝이 없다.
    expect(matchOuterColors(['BE', 'BK'], ['BEIGE', 'BLUE'])).toEqual({ ok: false, reason: 'OUTER_COLOR_NO_MATCH' });
  });

  it('강한 호환만으로 유일해도 약한 간선이 대안을 만들면 거부', () => {
    // 시스템 [BEIGE, BE], 엑셀 [BEIGE, BLUE]: BEIGE 는 BEIGE 에만 맞으므로 BE 는 BLUE 로 가야 한다 → 대안 없음, 채택.
    expect(pairsOf(matchOuterColors(['BEIGE', 'BE'], ['BEIGE', 'BLUE']))).toEqual([[0, 0, 'exact'], [1, 1, 'abbr']]);
    // 시스템 [BE, BEIGE], 엑셀 [BEIGE, BLUE]: 같은 구성의 순서만 바뀐 경우도 같은 짝.
    expect(pairsOf(matchOuterColors(['BE', 'BEIGE'], ['BEIGE', 'BLUE']))).toEqual([[0, 1, 'abbr'], [1, 0, 'exact']]);
    // 시스템 [BE, BEIGE], 엑셀 [BEIGE, BEIGE X]: 두 엑셀 줄이 모두 BEIGE 를 포함 → 같은 색이 한쪽에 두 번이 아니라도 대안 짝이 생겨 모호.
    expect(matchOuterColors(['BE', 'BEIGE'], ['BEIGE', 'BEIGE X'])).toEqual({ ok: false, reason: 'OUTER_COLOR_AMBIGUOUS' });
  });

  it('같은 색이 한쪽에 두 번 있으면 모호(짝이 하나뿐이어도 거부)', () => {
    expect(matchOuterColors(['BEIGE', 'BEIGE'], ['BEIGE', 'GREY'])).toEqual({ ok: false, reason: 'OUTER_COLOR_AMBIGUOUS' });
    expect(matchOuterColors(['BEIGE', 'GREY'], ['BEIGE', 'beige'])).toEqual({ ok: false, reason: 'OUTER_COLOR_AMBIGUOUS' });
    expect(matchOuterColors(['BEIGE BE', 'BE BEIGE'], ['BEIGE', 'GREY'])).toEqual({ ok: false, reason: 'OUTER_COLOR_AMBIGUOUS' });
  });

  it('줄 수가 다르거나 0줄이거나 8줄을 넘으면 짝짓지 않는다', () => {
    expect(matchOuterColors(['BEIGE'], ['BEIGE', 'GREY']).ok).toBe(false);
    expect(matchOuterColors([], []).ok).toBe(false);
    const nine = ['A1', 'B2', 'C3', 'D4', 'E5', 'F6', 'G7', 'H8', 'I9'];
    expect(matchOuterColors(nine, nine).ok).toBe(false);
    const eight = nine.slice(0, 8);
    expect(matchOuterColors(eight, [...eight].reverse()).ok).toBe(true);
  });

  it('8줄의 모호한 구성도 빨리 끝난다(완전 짝짓기를 둘까지만 센다)', () => {
    const same = Array.from({ length: 8 }, (_, i) => `BEIGE X${i}`);
    const t0 = Date.now();
    expect(matchOuterColors(same, same)).toEqual({ ok: false, reason: 'OUTER_COLOR_AMBIGUOUS' });
    expect(Date.now() - t0).toBeLessThan(200);
  });
});

describe('적대적 입력 시간 시험(정규식을 쓰지 않으므로 선형이어야 한다)', () => {
  const time = (fn: () => void): number => {
    const t0 = process.hrtime.bigint();
    fn();
    return Number(process.hrtime.bigint() - t0) / 1e6;
  };
  const worst = (fn: () => void) => Math.min(time(fn), time(fn), time(fn));
  const adversarial = (n: number) => [
    'A'.repeat(n),
    'A '.repeat(n / 2),
    '/'.repeat(n),
    'A/'.repeat(n / 2),
    ' '.repeat(n) + 'A',
    'BEIGE '.repeat(n / 6),
  ];

  it('5,000자 입력은 10ms 이내', () => {
    for (const input of adversarial(5000)) {
      expect(worst(() => { normalizeColor(input); colorCompatibility(normalizeColor(input), normalizeColor('BEIGE')); })).toBeLessThan(10);
    }
  });

  it('50,000자/5,000자 시간비가 20 이하(제곱 이상으로 늘지 않는다)', () => {
    for (let k = 0; k < 6; k++) {
      const small = worst(() => normalizeColor(adversarial(5000)[k]));
      const large = worst(() => normalizeColor(adversarial(50000)[k]));
      expect(large / Math.max(small, 0.01)).toBeLessThanOrEqual(20);
    }
  });
});
