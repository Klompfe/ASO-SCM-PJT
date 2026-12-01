import { runWithConcurrency } from './bulkSavePrecheck';
import { looksLikeAbbreviatedComposition } from './compositionReview';
import { MAX_CONSECUTIVE_SERVER_ERRORS, interpretRunError } from './outerFabricSupplement';

// PR-265: 겉감 혼용률 일괄 채우기(화면 편) 순수 로직 — 서버(PR-264) 응답만 신뢰하고, 알 수 없거나 이상한 응답은 모두 "확인 필요"(선택 불가)로 둔다.
// 대상 구성·선택 규칙·예외 분류는 겉감 보충(PR-259)의 함수를 그대로 쓴다(두 구역이 어긋나지 않게). 실행 큐만 따로 둔다 — 이 구역은 401 에서
// 즉시 중단해야 하는데, 겉감 보충 큐를 바꾸면 그 구역의 동작이 달라진다. 이 파일은 저장소·네트워크에 접근하지 않고 혼용률 값을 바꾸지 않는다.

// 서버가 돌려주는 사유 코드(PR-264). 이 목록에 없는 코드는 모두 알 수 없는 응답으로 본다.
export const FILL_KNOWN_REASONS = [
  'INVALID_INPUT',
  'NOT_REGISTERED',
  'NO_BOM',
  'NO_OUTER_FABRIC_ROW',
  'MULTIPLE_OUTER_FABRIC_ROWS',
  'INCOMING_OUTER_FABRIC_NOT_ONE',
  'NO_INCOMING_COMPOSITION',
  'FILE_MISMATCH',
  'ALREADY_FILLED_SAME',
  'CONFLICT_DIFFERENT',
  // PR-266
  'COMPOSITION_UNRECOGNIZED',
  'CHANGED_DURING_RUN',
] as const;
export type FillReason = (typeof FILL_KNOWN_REASONS)[number];

// 'eligible' 이라는 이름은 PR-259 의 선택 규칙(isSelectable)과 맞춘 것이다 — 이 상태만 선택할 수 있다.
export type FillStatus = 'eligible' | 'alreadyFilled' | 'conflict' | 'notPossible' | 'mismatch' | 'unrecognized' | 'needsCheck';

export const FILL_STATUS_LABEL: Record<FillStatus, string> = {
  eligible: '채울 수 있음',
  alreadyFilled: '이미 채워짐',
  conflict: '다른 값 있음',
  notPossible: '채울 수 없음',
  mismatch: '다른 파일로 보임',
  unrecognized: '약어 해석 불가',
  needsCheck: '확인 필요',
};

export const FILL_BADGE_CLASS: Record<FillStatus, string> = {
  eligible: 'bg-green-100 text-green-800 border border-green-300',
  alreadyFilled: 'bg-gray-100 text-gray-700 border border-gray-300',
  conflict: 'bg-orange-100 text-orange-800 border border-orange-300',
  notPossible: 'bg-yellow-100 text-yellow-800 border border-yellow-300',
  mismatch: 'bg-purple-100 text-purple-800 border border-purple-300',
  unrecognized: 'bg-amber-100 text-amber-900 border border-amber-400',
  needsCheck: 'bg-red-100 text-red-700 border border-red-300',
};

// 사유 → 상태. INVALID_INPUT 과 실행 전용 코드(CHANGED_DURING_RUN)가 점검에서 오면 "확인 필요".
export const FILL_REASON_TO_STATUS: Record<FillReason, FillStatus> = {
  ALREADY_FILLED_SAME: 'alreadyFilled',
  CONFLICT_DIFFERENT: 'conflict',
  NOT_REGISTERED: 'notPossible',
  NO_BOM: 'notPossible',
  NO_OUTER_FABRIC_ROW: 'notPossible',
  MULTIPLE_OUTER_FABRIC_ROWS: 'notPossible',
  INCOMING_OUTER_FABRIC_NOT_ONE: 'notPossible',
  NO_INCOMING_COMPOSITION: 'notPossible',
  FILE_MISMATCH: 'mismatch',
  COMPOSITION_UNRECOGNIZED: 'unrecognized',
  INVALID_INPUT: 'needsCheck',
  CHANGED_DURING_RUN: 'needsCheck',
};

export const FILL_REASON_TEXT: Record<string, string> = {
  NOT_REGISTERED: '등록되지 않은 스타일입니다.',
  NO_BOM: '자재명세가 없거나 비어 있어 채울 수 없습니다.',
  NO_OUTER_FABRIC_ROW: '기존 자재명세에 겉감 행이 없어 채울 수 없습니다.',
  MULTIPLE_OUTER_FABRIC_ROWS: '겉감 행이 2줄 이상이라 채울 수 없습니다.',
  INCOMING_OUTER_FABRIC_NOT_ONE: '엑셀의 겉감 행이 정확히 1줄이 아니라 채울 수 없습니다.',
  NO_INCOMING_COMPOSITION: '엑셀에 겉감 혼용률이 비어 있습니다.',
  ALREADY_FILLED_SAME: '엑셀과 같은 혼용률이 이미 입력되어 있습니다.',
  CONFLICT_DIFFERENT: '기존 값을 유지합니다.',
  COMPOSITION_UNRECOGNIZED: '엑셀 혼용률을 해석할 수 없어 채우지 않습니다(사전에 없는 약어이거나 합계가 100이 아님). 직접 확인해 주세요.',
  INVALID_INPUT: '입력을 해석할 수 없어 확인이 필요합니다.',
  CHANGED_DURING_RUN: '실행 중 값이 바뀌어 채우지 않았습니다. 다시 점검하세요.',
  DUPLICATE: '같은 스타일 번호가 업로드 목록에 둘 이상이라 어느 시트가 맞는지 판단할 수 없습니다 — 한 시트만 남기고 다시 점검하세요.',
  CALL_FAILED: '점검 호출에 실패했거나 시간이 초과되었습니다 — 다시 점검하세요.',
  BAD_RESPONSE: '서버 응답을 해석할 수 없어 채울 수 있음으로 보지 않습니다 — 다시 점검하세요.',
  AUTH_EXPIRED: '로그인이 만료되어 점검하지 않았습니다 — 다시 로그인한 뒤 점검하세요.',
  RUN_FAILED: '실행에 실패해 결과를 확인할 수 없습니다 — 다시 점검하세요.',
};

export type FillValueCheck = 'match' | 'mismatch' | 'notCompared';

export interface FillInfoView {
  outerSpec: FillValueCheck;
  outerConsumption: FillValueCheck;
  comparableOtherRows: number;
  matchedOtherRows: number;
}

export interface FillCheckState {
  status: FillStatus;
  reason?: string;
  message?: string;
  incomingComposition?: string; // 채울 값(PR-266: 서버가 약어를 풀었으면 풀이값, 아니면 엑셀 원문)
  sourceComposition?: string; // PR-266: 엑셀 원문 — 풀었거나 해석할 수 없을 때만 담는다
  expansionDetail?: string; // PR-266: 해석 불가 사유 코드
  existingComposition?: string; // 이미 저장된 값
  outerRowIndex?: number; // 업로드 행 목록에서 엑셀 겉감 행의 인덱스
  targetBomItemId?: number; // 채울 대상 기존 BOM 행 번호
  info?: FillInfoView;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isKnownReason = (v: unknown): v is FillReason => typeof v === 'string' && (FILL_KNOWN_REASONS as readonly string[]).includes(v);
const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const isIndex = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;
const isId = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0;
const isValueCheck = (v: unknown): v is FillValueCheck => v === 'match' || v === 'mismatch' || v === 'notCompared';

function parseInfo(v: unknown): FillInfoView | undefined {
  if (!isObject(v)) return undefined;
  const { outerSpec, outerConsumption, comparableOtherRows, matchedOtherRows } = v;
  if (!isValueCheck(outerSpec) || !isValueCheck(outerConsumption) || !isIndex(comparableOtherRows) || !isIndex(matchedOtherRows)) return undefined;
  return { outerSpec, outerConsumption, comparableOtherRows, matchedOtherRows };
}

// 업로드한 행(점검 요청에 실은 것). 혼용률 대조에만 쓴다.
export interface FillRequestStyle {
  styleNo: string;
  bomItems?: { composition?: unknown }[];
}

const bad = (message?: string): FillCheckState => ({ status: 'needsCheck', reason: 'BAD_RESPONSE', ...(message ? { message } : {}) });

// 보낸 엑셀 겉감 행의 혼용률(앞뒤 공백 제거). 인덱스가 이상하거나 값이 없으면 undefined.
const sentComposition = (request: FillRequestStyle, index: unknown): string | undefined => {
  const sent = isIndex(index) ? request.bomItems?.[index]?.composition : undefined;
  return sent == null ? undefined : String(sent).trim();
};

// PR-266: 풀이 필드가 있는 응답에서 "채울 값"이 보낸 값과 앞뒤가 맞는지 확인한다. 필드가 하나도 없는 응답(이전 서버)은 이전처럼
// 채울 값이 보낸 값과 같아야 한다. 맞으면 화면에 원문을 따로 보여 줄 값(풀었을 때만)을 돌려주고, 안 맞으면 null.
function verifyFillValue(res: Record<string, unknown>, sent: string | undefined, incoming: string): { source?: string } | null {
  const { expansionStatus, sourceComposition, expandedComposition } = res;
  if (sent == null) return null;
  if (expansionStatus === undefined && sourceComposition === undefined && expandedComposition === undefined) {
    return sent === incoming ? {} : null;
  }
  if (sourceComposition !== sent) return null;
  if (expansionStatus === 'EXPANDED') return expandedComposition === incoming ? { source: sent } : null;
  if (expansionStatus === 'NOT_ABBREVIATION') return expandedComposition === null && incoming === sent ? {} : null;
  return null;
}

// 사전 점검(check) 응답 → 화면 상태. 응답은 axios 인터셉터가 이미 { data } 를 벗긴 본문이다(여기서 다시 벗기지 않는다).
// 상태를 화면에 보여 주는 데 필요한 값이 하나라도 없거나 이상하면 "확인 필요".
export function interpretFillCheckResponse(res: unknown, request: FillRequestStyle): FillCheckState {
  if (!isObject(res)) return bad();
  const { eligible, applied, reason } = res;
  const message = text(res.message);
  if (res.styleNo !== request.styleNo) return bad(message);
  if (typeof eligible !== 'boolean' || applied !== false) return bad(message); // 읽기 전용 점검이 applied:true 라고 답하면 모순
  const info = parseInfo(res.info);

  if (eligible) {
    const incomingComposition = text(res.incomingComposition);
    if (reason !== undefined || !incomingComposition || !isIndex(res.outerRowIndex) || !isId(res.targetBomItemId) || !info) return bad(message);
    // 화면에 보여 줄 값이 실제로 보낸 엑셀 겉감 행에서 나온 것인지 확인한다.
    const verified = verifyFillValue(res, sentComposition(request, res.outerRowIndex), incomingComposition);
    if (!verified) return bad(message);
    return {
      status: 'eligible', message, incomingComposition, ...(verified.source ? { sourceComposition: verified.source } : {}),
      outerRowIndex: res.outerRowIndex, targetBomItemId: res.targetBomItemId, info,
    };
  }

  if (!isKnownReason(reason)) return bad(message);
  const status = FILL_REASON_TO_STATUS[reason];
  const base: FillCheckState = { status, reason, message };
  if (status === 'alreadyFilled' || status === 'conflict') {
    const existingComposition = text(res.existingComposition);
    const incomingComposition = text(res.incomingComposition);
    if (!existingComposition || !incomingComposition) return bad(message);
    return { ...base, existingComposition, incomingComposition, ...(isId(res.targetBomItemId) ? { targetBomItemId: res.targetBomItemId } : {}) };
  }
  if (status === 'mismatch') return info ? { ...base, info } : bad(message);
  if (status === 'unrecognized') {
    const source = text(res.sourceComposition);
    if (!source || source !== sentComposition(request, res.outerRowIndex)) return bad(message);
    return { ...base, sourceComposition: source, ...(text(res.expansionDetail) ? { expansionDetail: res.expansionDetail as string } : {}) };
  }
  return base;
}

const isUnauthorized = (error: unknown): boolean => isObject(error) && isObject(error.response) && error.response.status === 401;

export const failedFillCheck = (): FillCheckState => ({ status: 'needsCheck', reason: 'CALL_FAILED' });
export const authExpiredCheck = (): FillCheckState => ({ status: 'needsCheck', reason: 'AUTH_EXPIRED' });

export const FILL_CHECK_CONCURRENCY = 3;

// 점검: 동시 3개. 한 스타일의 실패는 그 스타일만 "확인 필요". 401 이 나오면 아직 보내지 않은 스타일에는 요청을 보내지 않는다
// (이미 나간 요청은 끝날 때까지 기다린다).
export async function runFillChecks<R extends { key: string; styleNo: string; style: Pick<FillRequestStyle, 'bomItems'> }>(
  targets: R[],
  checkOne: (row: R) => Promise<unknown>,
  onProgress?: (done: number, total: number) => void,
): Promise<{ states: Map<string, FillCheckState>; authExpired: boolean }> {
  let authExpired = false;
  let done = 0;
  const outcomes = await runWithConcurrency(targets, FILL_CHECK_CONCURRENCY, async (row) => {
    try {
      if (authExpired) return authExpiredCheck();
      return interpretFillCheckResponse(await checkOne(row), { styleNo: row.styleNo, bomItems: row.style.bomItems });
    } catch (error) {
      if (isUnauthorized(error)) {
        authExpired = true;
        return authExpiredCheck();
      }
      return failedFillCheck();
    } finally {
      done++;
      onProgress?.(done, targets.length);
    }
  });
  const states = new Map<string, FillCheckState>();
  targets.forEach((t, i) => {
    const o = outcomes[i];
    states.set(t.key, o.ok ? o.value : failedFillCheck());
  });
  return { states, authExpired };
}

// ── 실행 결과 ──────────────────────────────────────────────────────────
export type FillRunKind = 'filled' | 'rejected' | 'failed' | 'serverError' | 'authExpired' | 'notRun';

export interface FillRunResult {
  kind: FillRunKind;
  reason?: string;
  message?: string;
  at?: string;
  // 서버가 거부하면서 알려 준 새 상태(행에 반영한다).
  state?: FillCheckState;
}

// 실행 응답 → 결과. **applied:true 이고 eligible:true 인 응답만 성공**(filled)이다.
export function interpretFillRunResponse(res: unknown): FillRunResult {
  if (!isObject(res)) return { kind: 'failed', reason: 'BAD_RESPONSE' };
  const { eligible, applied, reason } = res;
  const message = text(res.message);
  if (applied === true && eligible === true) return { kind: 'filled', message };
  if (applied !== false || eligible !== false || !isKnownReason(reason) || reason === 'INVALID_INPUT') {
    return { kind: 'failed', reason: reason === 'INVALID_INPUT' ? reason : 'BAD_RESPONSE', message };
  }
  const status = FILL_REASON_TO_STATUS[reason];
  const state: FillCheckState = { status, reason, message };
  const existingComposition = text(res.existingComposition);
  const incomingComposition = text(res.incomingComposition);
  if (existingComposition) state.existingComposition = existingComposition;
  if (incomingComposition) state.incomingComposition = incomingComposition;
  const sourceComposition = text(res.sourceComposition);
  if (status === 'unrecognized' && sourceComposition) state.sourceComposition = sourceComposition;
  if (status === 'unrecognized' && text(res.expansionDetail)) state.expansionDetail = res.expansionDetail as string;
  const info = parseInfo(res.info);
  if (info) state.info = info;
  return { kind: 'rejected', reason, message, state };
}

// 호출 예외 → 결과. 401 은 로그인 만료(즉시 중단), 그 밖의 분류는 겉감 보충과 같은 함수(5xx / 시간 초과 / 네트워크 / 4xx).
export function interpretFillRunError(error: unknown, now: () => Date = () => new Date()): FillRunResult {
  if (isUnauthorized(error)) return { kind: 'authExpired', reason: 'HTTP_401', at: now().toISOString() };
  const r = interpretRunError(error, now);
  return { kind: r.kind === 'serverError' ? 'serverError' : 'failed', reason: r.reason, at: r.at };
}

// 실행 결과 → 행의 새 점검 상태. 서버 거부는 서버가 알려 준 상태, 결과를 알 수 없는 실패(시간 초과 뒤에는 서버가 이미 채웠을 수도 있다)는
// "확인 필요"로 바꿔 다시 점검하기 전에는 선택되지 않게 한다. 보내지 않은 행·성공 행은 바꾸지 않는다.
export function checkStateFromFillRun(r: FillRunResult): FillCheckState | null {
  if (r.kind === 'rejected') return r.state ?? { status: 'needsCheck', reason: 'RUN_FAILED' };
  if (r.kind === 'failed' || r.kind === 'serverError' || r.kind === 'authExpired') return { status: 'needsCheck', reason: 'RUN_FAILED' };
  return null;
}

// ── 실행 큐 ───────────────────────────────────────────────────────────
export type FillAbortReason = 'serverErrors' | 'authExpired';

export interface FillQueueOutcome<R> {
  row: R;
  result: FillRunResult;
}

// 한 번에 하나씩 순차 실행. 한 건의 실패는 다음 건을 막지 않는다. 단 5xx 가 연속 2회이거나 401 이 한 번이라도 나오면
// 남은 스타일에는 요청을 보내지 않고 'notRun' 으로 표시한다.
export async function runFillQueue<R>(
  rows: R[],
  runOne: (row: R) => Promise<unknown>,
  onProgress?: (done: number, total: number, outcome: FillQueueOutcome<R>) => void,
  now: () => Date = () => new Date(),
): Promise<{ outcomes: FillQueueOutcome<R>[]; abort: FillAbortReason | null }> {
  const outcomes: FillQueueOutcome<R>[] = [];
  let consecutive = 0;
  let abort: FillAbortReason | null = null;
  for (const row of rows) {
    let result: FillRunResult;
    if (abort) {
      result = { kind: 'notRun', reason: abort === 'authExpired' ? 'AUTH_EXPIRED' : 'SERVER_ERRORS' };
    } else {
      try {
        result = interpretFillRunResponse(await runOne(row));
      } catch (error) {
        result = interpretFillRunError(error, now);
      }
      consecutive = result.kind === 'serverError' ? consecutive + 1 : 0;
      if (result.kind === 'authExpired') abort = 'authExpired';
      else if (consecutive >= MAX_CONSECUTIVE_SERVER_ERRORS) abort = 'serverErrors';
    }
    const outcome = { row, result };
    outcomes.push(outcome);
    onProgress?.(outcomes.length, rows.length, outcome);
  }
  return { outcomes, abort };
}

// ── 요약·문구 ─────────────────────────────────────────────────────────
// "성공"은 이 화면에서 성공한 누적 수(호출 측이 넘긴다), 나머지는 마지막 실행의 결과다.
export interface FillRunSummary {
  alreadyFilled: number;
  conflict: number;
  rejected: number; // 채울 수 없음·다른 파일·실행 중 변경
  failed: number; // 실패·서버 오류·로그인 만료
  notRun: number;
}

export function summarizeFillRun(results: FillRunResult[]): FillRunSummary {
  const s: FillRunSummary = { alreadyFilled: 0, conflict: 0, rejected: 0, failed: 0, notRun: 0 };
  for (const r of results) {
    if (r.kind === 'filled') continue;
    if (r.kind === 'notRun') s.notRun++;
    else if (r.kind !== 'rejected') s.failed++;
    else if (r.reason === 'ALREADY_FILLED_SAME') s.alreadyFilled++;
    else if (r.reason === 'CONFLICT_DIFFERENT') s.conflict++;
    else s.rejected++;
  }
  return s;
}

export const formatFillSummary = (totalFilled: number, s: FillRunSummary): string =>
  `성공 ${totalFilled}(이 화면 누적) · 이번 실행: 이미 채워짐 ${s.alreadyFilled} · 다른 값 있음 ${s.conflict} · 채우지 않음(채울 수 없음 등) ${s.rejected} · 실패(확인 필요) ${s.failed} · 실행하지 않음 ${s.notRun}`;

export function describeFillRun(r: FillRunResult): string {
  switch (r.kind) {
    case 'filled': return '혼용률 채움';
    case 'rejected': return r.reason === 'CHANGED_DURING_RUN'
      ? FILL_REASON_TEXT.CHANGED_DURING_RUN
      : `서버가 채우지 않았습니다 — ${(r.reason && FILL_REASON_TEXT[r.reason]) || r.message || '다른 파일로 보입니다.'}`;
    case 'serverError': return `서버 오류 — 관리자에게 알려 주세요(${r.reason ?? ''} · ${r.at ?? ''})`;
    case 'authExpired': return '로그인이 만료되어 실패했습니다 — 다시 로그인한 뒤 점검하세요.';
    case 'notRun': return r.reason === 'AUTH_EXPIRED' ? '로그인이 만료되어 실행하지 않았습니다.' : '서버 오류가 연속으로 발생해 실행하지 않았습니다.';
    default: {
      const why = r.reason === 'TIMEOUT' ? '시간이 초과되었습니다' : r.reason === 'NETWORK' ? '서버에 연결하지 못했습니다' : r.reason === 'BAD_RESPONSE' ? '서버 응답을 해석할 수 없습니다' : r.reason === 'INVALID_INPUT' ? '입력을 해석할 수 없습니다' : (r.reason ?? '알 수 없는 오류');
      return `실패 — ${why}${r.at ? ` (${r.at})` : ''}`;
    }
  }
}

// FILE_MISMATCH 의 이유를 서버 info 로 설명한다(판정은 서버가 하고, 화면은 설명만 한다).
export function describeMismatch(info: FillInfoView): string[] {
  const out: string[] = [];
  if (info.outerSpec === 'mismatch') out.push('겉감 행의 규격이 다릅니다.');
  if (info.outerConsumption === 'mismatch') out.push('겉감 행의 요척이 다릅니다.');
  if (out.length > 0) return out;
  const { outerSpec, outerConsumption, comparableOtherRows: total, matchedOtherRows: matched } = info;
  if (outerSpec !== 'match' && outerConsumption !== 'match') return ['겉감 행의 규격·요척을 비교할 수 없습니다.'];
  if (total >= 2) return [`다른 자재의 규격·요척이 충분히 맞지 않습니다(비교 가능한 ${total}줄 중 ${matched}줄 일치).`];
  if (matched < total) return ['비교할 수 있는 다른 자재 1줄의 규격·요척이 맞지 않습니다.'];
  return ['비교할 수 있는 다른 자재가 부족합니다(이 경우 겉감의 규격과 요척이 모두 비교되어 같아야 합니다).'];
}

const CHECK_WORD: Record<FillValueCheck, string> = { match: '일치', mismatch: '다름', notCompared: '비교 안 함' };

export const describeEvidence = (info: FillInfoView): string =>
  `대조: 겉감 규격 ${CHECK_WORD[info.outerSpec]} · 겉감 요척 ${CHECK_WORD[info.outerConsumption]} · 다른 자재 ${info.matchedOtherRows}/${info.comparableOtherRows}줄 일치`;

// 엑셀 겉감 행 설명 — 서버가 알려 준 인덱스로 업로드 행을 읽는다(범위 밖이면 null).
export function describeIncomingOuterRow(
  bomItems: { category?: unknown; spec?: unknown; consumption?: unknown }[] | undefined,
  index: number | undefined,
): string | null {
  const row = index != null && isIndex(index) ? bomItems?.[index] : undefined;
  if (!row) return null;
  const oneLine = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? v.replace(/\s+/g, ' ').trim() : '-');
  const consumption = typeof row.consumption === 'number' && Number.isFinite(row.consumption) ? String(row.consumption) : '-';
  return `엑셀 겉감 행: 구분 ${oneLine(row.category)} · 규격 ${oneLine(row.spec)} · 요척 ${consumption}`;
}

// PR-266: 해석 불가 사유의 짧은 설명(모르는 코드면 보여 주지 않는다).
const EXPANSION_DETAIL_TEXT: Record<string, string> = {
  UNKNOWN_CODE: '사전에 없는 약어가 있습니다',
  COUNT_MISMATCH: '약어 수와 비율 수가 다릅니다',
  SUM_NOT_100: '합계가 100이 아닙니다',
  DUPLICATE_CODE: '같은 약어가 두 번 있습니다',
  NON_POSITIVE: '0 이하의 비율이 있습니다',
  OTHER: '형식을 해석할 수 없습니다',
};
export const describeExpansionDetail = (code: string | undefined): string | null =>
  code && Object.prototype.hasOwnProperty.call(EXPANSION_DETAIL_TEXT, code) ? EXPANSION_DETAIL_TEXT[code] : null;
export const unrecognizedMessage = (source: string): string =>
  `엑셀 혼용률 '${source}' 을(를) 해석할 수 없어 채우지 않습니다(사전에 없는 약어이거나 합계가 100이 아님). 직접 확인해 주세요.`;
export const EQUIVALENCE_NOTE = '표기 형식(%·쉼표 등)이 달라도 소재와 비율이 같으면 같은 값으로 봅니다.';

// PR-247/248 과 같은 판정·문구(안내만, 값은 바꾸지 않는다).
export const ABBREVIATION_NOTICE = '약어 표기로 보입니다. 수입서류에 쓸 표기를 확인해 주세요';
export const needsAbbreviationNotice = (value: string | undefined): boolean => looksLikeAbbreviatedComposition(value);

export const FILL_TITLE = '겉감 혼용률 일괄 채우기';
export const FILL_INTRO_TEXT =
  '엑셀 파일의 겉감 혼용률을, 이미 등록된 스타일의 겉감 행(혼용률이 비어 있는 경우)에만 채웁니다. 이미 값이 있거나 겉감 행이 2줄 이상인 스타일, 다른 파일로 보이는 스타일은 채우지 않습니다. 스타일 정보·자재명·수량·단가 등은 바뀌지 않습니다.';
export const FILL_FIRST_TIME_HINT = '처음에는 1개 스타일만 선택해 결과를 확인한 뒤 나머지를 진행하세요.';
export const buildFillConfirmMessage = (count: number): string =>
  `선택한 ${count}개 스타일의 겉감 행 혼용률 칸만 채웁니다. 이미 값이 있는 칸, 자재명, 수량, 단가 등 다른 정보는 바뀌지 않습니다. 처음에는 1개 스타일만 선택해 결과를 확인하세요.`;
export const FILL_DONE_HINT = "같은 스타일을 다시 점검해 '이미 채워짐'인지, 자재·BOM 조회 > 겉감 점검 탭의 '겉감 혼용률 비어 있음' 수가 줄었는지 확인하세요.";
export const FILL_ABORT_NOTICE: Record<FillAbortReason, string> = {
  serverErrors: '서버 오류가 연속 2회 발생해 남은 스타일의 실행을 중단했습니다. 서버 상태를 확인한 뒤 다시 점검하세요.',
  authExpired: '로그인이 만료되어 남은 스타일에는 요청을 보내지 않았습니다. 다시 로그인한 뒤 점검하세요.',
};
export const uncheckedNotice = (count: number): string =>
  `점검하지 못한 스타일 ${count}개 — 업로드할 때 등록 여부를 확인하지 못해 이 구역의 대상에서 빠졌습니다. 엑셀 파일을 다시 올려 주세요.`;
