// PR-269: 겉감 계열이 색상별로 여러 줄인 스타일에서 "시스템 줄 ↔ 엑셀 줄"을 색상으로 짝짓는 순수 함수(DB 접근 없음).
// 확신할 수 없으면 짝을 만들지 않는다(fail-closed). 순서·자재명·추측으로는 절대 짝을 정하지 않는다. 정규식을 쓰지 않는다(문자열 분할·반복문만).

export const COLOR_MAX_LENGTH = 40; // 한 색상 값의 길이 상한(넘으면 비교 불가)
export const COLOR_MAX_TOKENS = 6; // 한 색상 값의 단어 수 상한(넘으면 비교 불가)
export const OUTER_MATCH_MAX_ROWS = 8; // 한쪽 줄 수 상한(완전 짝짓기를 모두 세므로 작게 둔다)

export type ColorCompat = 'exact' | 'abbr';

// 단어 구분자: 공백류와 / - , — 길이가 짧은 고정 목록이라 문자 비교로 충분하다.
const isSeparator = (ch: string): boolean => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v' || ch === '/' || ch === '-' || ch === ',';

// 색상 값 → 대문자 토큰 목록. 비교할 수 없으면 null(문자열이 아님·비어 있음·상한 초과·"색상 없음" 표기).
export function normalizeColor(value: unknown): string[] | null {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (v === '' || v.length > COLOR_MAX_LENGTH) return null;
  const upper = v.toUpperCase();
  const tokens: string[] = [];
  let cur = '';
  for (let i = 0; i < upper.length; i++) {
    const ch = upper[i];
    if (isSeparator(ch)) {
      if (cur !== '') { tokens.push(cur); cur = ''; }
    } else {
      cur += ch;
    }
    if (tokens.length > COLOR_MAX_TOKENS) return null;
  }
  if (cur !== '') tokens.push(cur);
  if (tokens.length === 0 || tokens.length > COLOR_MAX_TOKENS) return null;
  // "색상 없음" 표기(N/A · NA · FREE · NONE)는 색상이 아니다 — 'N/A' 는 N·A 두 토큰으로 갈라지므로 이어 붙여 본다.
  const flat = tokens.join('');
  if (flat === 'NA' || flat === 'FREE' || flat === 'NONE') return null;
  return tokens;
}

// abbr 이 full 의 약자인가: 길이 2~3, 첫 글자가 같고, 나머지 글자가 full 안에 순서대로(부분 수열) 나타난다. full 이 더 길어야 한다.
export function isAbbreviationOf(abbr: string, full: string): boolean {
  if (abbr.length < 2 || abbr.length > 3 || full.length <= abbr.length) return false;
  if (abbr[0] !== full[0]) return false;
  let j = 1;
  for (let i = 1; i < full.length && j < abbr.length; i++) {
    if (full[i] === abbr[j]) j++;
  }
  return j === abbr.length;
}

// 여러 단어 색상의 첫 글자를 이은 약자(DARK GREY → DG). 한 단어면 null.
const initials = (tokens: readonly string[]): string | null => (tokens.length >= 2 ? tokens.map((t) => t[0]).join('') : null);

// 두 색상(정규화된 토큰)의 호환 관계. 'exact' 는 한쪽의 단어 하나가 다른 쪽의 단어 하나와 같을 때,
// 'abbr' 는 한쪽 단어가 다른 쪽 단어의 약자이거나 한쪽의 머리글자 약자가 다른 쪽의 단어와 같을 때. 그 밖에는 null.
export function colorCompatibility(a: readonly string[] | null, b: readonly string[] | null): ColorCompat | null {
  if (!a || !b) return null;
  for (const x of a) for (const y of b) if (x === y) return 'exact';
  for (const x of a) for (const y of b) if (isAbbreviationOf(x, y) || isAbbreviationOf(y, x)) return 'abbr';
  const ia = initials(a);
  const ib = initials(b);
  if (ia && ia.length <= 3 && b.includes(ia)) return 'abbr';
  if (ib && ib.length <= 3 && a.includes(ib)) return 'abbr';
  return null;
}

export type OuterColorMatchFailure = 'OUTER_COLOR_NO_MATCH' | 'OUTER_COLOR_AMBIGUOUS';
export interface OuterColorPair {
  liveIndex: number;
  incomingIndex: number;
  basis: ColorCompat;
}
export type OuterColorMatch = { ok: true; pairs: OuterColorPair[] } | { ok: false; reason: OuterColorMatchFailure };

// 같은 색(단어 집합이 같음)이 한쪽에 두 번 있으면 어느 줄인지 정할 수 없다.
function hasDuplicateColor(colors: (string[] | null)[]): boolean {
  const seen = new Set<string>();
  for (const tokens of colors) {
    if (!tokens) continue;
    const key = [...tokens].sort().join(' ');
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}

// 시스템 줄과 엑셀 줄의 색상 값 목록으로 완전 일대일 짝짓기를 찾는다. 강한(exact)·약한(abbr) 호환 간선을 모두 넣은 그래프에서
// 완전 짝짓기가 정확히 하나일 때만 채택한다 — 약한 간선 때문에 대안 짝짓기가 하나라도 생기면 모호로 거부한다.
// 줄 수가 같고 1~8줄일 때만 의미가 있다(호출 측이 먼저 검사하지만 여기서도 막는다).
export function matchOuterColors(existingColors: readonly unknown[], incomingColors: readonly unknown[]): OuterColorMatch {
  const n = existingColors.length;
  if (n === 0 || n !== incomingColors.length || n > OUTER_MATCH_MAX_ROWS) return { ok: false, reason: 'OUTER_COLOR_NO_MATCH' };
  const left = existingColors.map(normalizeColor);
  const right = incomingColors.map(normalizeColor);
  if (hasDuplicateColor(left) || hasDuplicateColor(right)) return { ok: false, reason: 'OUTER_COLOR_AMBIGUOUS' };

  const edge: (ColorCompat | null)[][] = left.map((l) => right.map((r) => colorCompatibility(l, r)));
  let count = 0;
  let found: number[] | null = null;
  const chosen: number[] = new Array(n).fill(-1);
  const used: boolean[] = new Array(n).fill(false);
  const walk = (i: number): void => {
    if (count > 1) return; // 둘 이상이면 더 셀 필요 없다
    if (i === n) {
      count++;
      if (count === 1) found = [...chosen];
      return;
    }
    for (let j = 0; j < n; j++) {
      if (used[j] || edge[i][j] === null) continue;
      used[j] = true;
      chosen[i] = j;
      walk(i + 1);
      used[j] = false;
      chosen[i] = -1;
    }
  };
  walk(0);
  if (count === 0 || !found) return { ok: false, reason: 'OUTER_COLOR_NO_MATCH' };
  if (count > 1) return { ok: false, reason: 'OUTER_COLOR_AMBIGUOUS' };
  const match = found as number[];
  return { ok: true, pairs: match.map((j, i) => ({ liveIndex: i, incomingIndex: j, basis: edge[i][j] as ColorCompat })) };
}
