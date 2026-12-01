import { COMPOSITION_MAX_LENGTH_VISION } from '../../sales-orders/utils/vision-guardrails.util';

// PR-266: 혼용률 약어 풀이(`P/SP=70/30%` → `POLYESTER 70%, POLYURETHANE 30%`) — 순수 함수(DB·시간·부수효과 없음).
// PR-246 의 "저장은 원문 그대로" 규칙을 사용자 결정으로 바꾼다. 확실히 풀 수 있을 때만 풀고, 애매하면 풀지 않는다(추측 금지).

// 약어 사전 — 여기 한 곳에서만 정의한다. 사전에 없는 코드는 어떤 경우에도 추측하지 않는다.
export const COMPOSITION_ABBREVIATIONS: Readonly<Record<string, string>> = Object.freeze({
  P: 'POLYESTER',
  SP: 'POLYURETHANE',
  R: 'RAYON',
  N: 'NYLON',
  C: 'COTTON',
  A: 'ACRYLIC',
  W: 'WOOL',
  L: 'LINEN',
});

export type CompositionExpansionStatus = 'EXPANDED' | 'NOT_ABBREVIATION' | 'UNRECOGNIZED';
export type CompositionExpansionReason = 'UNKNOWN_CODE' | 'COUNT_MISMATCH' | 'SUM_NOT_100' | 'DUPLICATE_CODE' | 'NON_POSITIVE' | 'TOO_LONG' | 'OTHER';

export interface CompositionExpansion {
  status: CompositionExpansionStatus;
  value?: string; // EXPANDED 일 때만
  reason?: CompositionExpansionReason; // UNRECOGNIZED 일 때만
}

const MAX_CODES = 6;
const SUM_TOLERANCE = 0.01;

// 문법: CODE(/CODE)* [=] N[%](/N[%])* — 공백 허용, 영문 1~3자 코드, ASCII 문자만. 음수는 사유(NON_POSITIVE)를 알려 주려고 문법에는 받아들인다.
// 혼용률은 업로드 파일에서 들어오는 값이다 — 아래 두 정규식은 같은 글자를 나눠 맞추는 방법이 하나뿐이어야 한다(공백은 '=' 나 '%'
// 앞에서만 함께 묶는다). 두 가지 이상이면 맞지 않는 긴 입력에서 시간이 지수로 늘어 서버가 멈춘다(시간 상한 테스트가 고정한다).
const GRAMMAR = /^\s*([A-Za-z]{1,3}(?:\s*\/\s*[A-Za-z]{1,3})*)\s*(?:=\s*)?(-?\d+(?:\.\d+)?(?:\s*%)?(?:\s*\/\s*-?\d+(?:\.\d+)?(?:\s*%)?)*)\s*$/;
// 문법에는 안 맞지만 "코드/코드 … 숫자" 조각이 들어 있는 값(다른 글자·이중 '='·여러 줄 혼재 등).
const CODE_PAIR_FRAGMENT = /(?<![A-Za-z])[A-Za-z]{1,3}\s*\/\s*[A-Za-z]{1,3}(?![A-Za-z])[\s=]*-?\d/;
// 짧은 영문 토막·숫자·기호만으로 된 값(예: "P 70% SP 30%").
// 숫자는 한 글자씩 맞춘다(\d+ 를 반복 안에 넣으면 숫자열을 나누는 방법이 지수로 늘어난다).
const SHORT_TOKENS_ONLY = /^(?:[A-Za-z]{1,3}(?![A-Za-z])|[\d\s%/=,+&.:-])+$/;

// PR-247/248 의 "약어 표기로 보입니다" 판정과 같은 규칙(프런트 looksLikeAbbreviatedComposition — 대조 테스트가 고정한다).
export function looksLikeAbbreviation(value: string): boolean {
  const v = value.trim();
  if (v === '' || v.includes('%')) return false;
  return /[/=]/.test(v) && /\d/.test(v);
}

function hasDictionaryCode(value: string): boolean {
  return (value.match(/[A-Za-z]+/g) ?? []).some((t) => Object.prototype.hasOwnProperty.call(COMPOSITION_ABBREVIATIONS, t.toUpperCase()));
}

function isAbbreviationShaped(value: string): boolean {
  if (GRAMMAR.test(value)) return true;
  if (CODE_PAIR_FRAGMENT.test(value)) return true;
  if (SHORT_TOKENS_ONLY.test(value) && /\d/.test(value) && hasDictionaryCode(value)) return true;
  return looksLikeAbbreviation(value);
}

// "70.0" → "70", "070" → "70". 그 밖의 소수는 입력 그대로 둔다.
const formatNumber = (raw: string): string => raw.replace(/\.0+$/, '').replace(/^0+(?=\d)/, '');

const unrecognized = (reason: CompositionExpansionReason): CompositionExpansion => ({ status: 'UNRECOGNIZED', reason });

export function expandCompositionAbbreviation(raw: unknown): CompositionExpansion {
  if (typeof raw !== 'string') return { status: 'NOT_ABBREVIATION' };
  const value = raw.trim();
  if (value === '') return { status: 'NOT_ABBREVIATION' };

  // 전각 문자(％·전각 숫자·전각 영문·전각 기호)는 풀지 않는다. 반각으로 바꾸면 약어 모양인 값만 "해석 불가"로 알린다.
  if (/[！-～　]/.test(value)) {
    return isAbbreviationShaped(value.normalize('NFKC')) ? unrecognized('OTHER') : { status: 'NOT_ABBREVIATION' };
  }

  const m = GRAMMAR.exec(value);
  if (!m) return isAbbreviationShaped(value) ? unrecognized('OTHER') : { status: 'NOT_ABBREVIATION' };

  const codes = m[1].split('/').map((c) => c.trim().toUpperCase());
  const numbers = m[2].split('/').map((n) => n.replace('%', '').trim());
  if (codes.length > MAX_CODES) return unrecognized('OTHER');
  if (codes.some((c) => !Object.prototype.hasOwnProperty.call(COMPOSITION_ABBREVIATIONS, c))) return unrecognized('UNKNOWN_CODE');
  if (codes.length !== numbers.length) return unrecognized('COUNT_MISMATCH');
  if (new Set(codes).size !== codes.length) return unrecognized('DUPLICATE_CODE');
  const amounts = numbers.map(Number);
  if (amounts.some((n) => !(n > 0))) return unrecognized('NON_POSITIVE');
  const sum = amounts.reduce((a, b) => a + b, 0);
  if (Math.abs(sum - 100) > SUM_TOLERANCE + 1e-9) return unrecognized('SUM_NOT_100');

  // 입력 순서를 그대로 둔다(정렬하지 않는다).
  const expanded = codes.map((c, i) => `${COMPOSITION_ABBREVIATIONS[c]} ${formatNumber(numbers[i])}%`).join(', ');
  // 풀이 결과가 API 의 혼용률 길이 상한을 넘으면 풀지 않는다 — 저장한 값을 다시 보냈을 때 400 이 되는 값을 만들지 않는다.
  if (expanded.length > COMPOSITION_MAX_LENGTH_VISION) return unrecognized('TOO_LONG');
  return { status: 'EXPANDED', value: expanded };
}

// 긴 표기("NAME n%" 를 쉼표로 이은 것, % 는 생략 가능) → 섬유명→퍼센트. 하나라도 해석하지 못하면 null.
export function parseCompositionFibers(value: unknown): Map<string, number> | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const out = new Map<string, number>();
  for (const part of value.split(',')) {
    // 끝의 공백은 '%' 가 있을 때만 두 번으로 나뉜다 — "\s*%?\s*" 로 쓰면 '%' 가 없을 때 같은 공백을 두 반복이 나눠 맞아
    // 길이의 제곱으로 느려진다(시간 상한 테스트가 고정한다).
    const m = /^\s*([A-Za-z](?:[A-Za-z .-]*[A-Za-z.])?)\s+(\d+(?:\.\d+)?)\s*(?:%\s*)?$/.exec(part);
    if (!m) return null;
    const name = m[1].replace(/\s+/g, ' ').trim().toUpperCase();
    const amount = Number(m[2]);
    if (!(amount > 0) || out.has(name)) return null;
    out.set(name, amount);
  }
  return out;
}

function fibersOf(value: string): Map<string, number> | null {
  const expansion = expandCompositionAbbreviation(value);
  if (expansion.status === 'UNRECOGNIZED') return null;
  return parseCompositionFibers(expansion.status === 'EXPANDED' ? expansion.value : value);
}

// 섬유와 퍼센트가 확실히 같을 때만 true(순서·% 표기·쉼표 공백 무시). 어느 한쪽이라도 해석하지 못하면 앞뒤 공백을 뺀 문자열 비교.
export function compositionsEquivalent(a: unknown, b: unknown): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const x = a.trim();
  const y = b.trim();
  if (x === '' || y === '') return false;
  const left = fibersOf(x);
  const right = fibersOf(y);
  if (!left || !right) return x === y;
  if (left.size !== right.size) return false;
  return [...left].every(([name, amount]) => right.has(name) && Math.abs((right.get(name) as number) - amount) < 1e-9);
}

// 저장 경로용: 풀 수 있으면 풀이 결과를, 아니면 들어온 값을 그대로 돌려준다(저장을 막지 않는다).
export function compositionForStorage<T>(value: T): { value: T | string; expandedFrom?: string } {
  const expansion = expandCompositionAbbreviation(value);
  if (expansion.status !== 'EXPANDED') return { value };
  return { value: expansion.value as string, expandedFrom: (value as unknown as string).trim() };
}
