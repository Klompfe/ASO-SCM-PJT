import { checkComposition, isOuterFabricCategory, COMPOSITION_MAX_LENGTH_VISION } from '../../sales-orders/utils/vision-guardrails.util';
import { cleanComposition } from './composition-update.util';
import {
  expandCompositionAbbreviation,
  compositionsEquivalent,
  type CompositionExpansionStatus,
  type CompositionExpansionReason,
} from './composition-abbreviation.util';

// PR-264: 겉감 혼용률 일괄 채우기 — 서버 판정(순수 함수, DB 접근 없음). 엑셀의 겉감 혼용률을 기존 겉감 계열 행의 "빈 칸"에만 채운다.
// 확신할 수 없으면 채우지 않고 사유 코드 하나를 돌려준다(fail-closed). 판정 순서가 곧 사유 우선순위다.
// 같은 파일 가드는 자재명을 보지 않는다 — 작지에서 만들어진 기존 행은 이름이 엑셀과 다를 수 있다. 쓰는 값은 규격과 요척뿐이다
// (BOM 행에는 단위 칸이 없고 엑셀 파서도 단위를 만들지 않는다).

export type OuterFabricCompositionFillReason =
  | 'INVALID_INPUT'
  | 'NOT_REGISTERED'
  | 'NO_BOM'
  | 'NO_OUTER_FABRIC_ROW'
  | 'MULTIPLE_OUTER_FABRIC_ROWS'
  | 'INCOMING_OUTER_FABRIC_NOT_ONE'
  | 'NO_INCOMING_COMPOSITION'
  | 'FILE_MISMATCH'
  | 'ALREADY_FILLED_SAME'
  | 'CONFLICT_DIFFERENT'
  // PR-266: 약어 모양인데 확실히 풀 수 없는 값은 빈 칸에 채우지 않는다.
  | 'COMPOSITION_UNRECOGNIZED'
  // 실행 전용: 판정과 쓰기 사이에 그 칸의 값이 바뀌어 쓰지 않았다(서비스의 조건부 UPDATE 가 0행).
  | 'CHANGED_DURING_RUN';

export interface FillLiveRow {
  bomItemId: number;
  category: string | null;
  spec: string | null;
  consumption: number | null;
  composition: string | null;
  // PR-269: 다중 줄 경로의 색상 짝짓기에만 쓴다(1줄 경로는 읽지 않는다).
  colorCode?: string | null;
}

export interface FillJudgeInput {
  styleNo: unknown;
  registered: boolean;
  // null 이면 활성 BOM 없음. 행이 0개여도 NO_BOM.
  liveRows: FillLiveRow[] | null;
  incomingRows: unknown;
}

// PR-269: 다중 줄 경로(outer-fabric-composition-fill-multi.util.ts)에서만 나오는 사유. 위의 목록(프런트 FILL_KNOWN_REASONS 와 대조되는 1줄 경로의
// 12종)에는 넣지 않는다 — 구화면은 이 코드를 모르므로 "확인 필요"로 처리하고 실행하지 않는다.
export type OuterFabricMultiFillReason = 'OUTER_ROWS_TOO_MANY' | 'OUTER_ROW_COUNT_MISMATCH' | 'OUTER_COLOR_NO_MATCH' | 'OUTER_COLOR_AMBIGUOUS';

export type FillValueCheck = 'match' | 'mismatch' | 'notCompared';

export interface FillInfo {
  existingRowCount: number;
  incomingRowCount: number;
  liveOuterFabricRows: number;
  incomingOuterFabricRows: number;
  // 같은 파일 가드의 근거(가드 단계까지 간 경우에만 의미가 있다).
  outerSpec: FillValueCheck;
  outerConsumption: FillValueCheck;
  comparableOtherRows: number; // 겉감이 아닌 기존 행 중 식별에 쓸 수 있는 값이 있는 행 수
  matchedOtherRows: number; // 그중 파일의 겉감 아닌 행과 (규격, 요척)이 1:1 로 대응한 행 수
  // PR-269(다중 줄 경로에서 짝별 가드 단계까지 간 경우에만): 짝별 규격·요척 비교 결과. outerSpec·outerConsumption 은 짝 전체의 요약이다
  // (하나라도 다르면 mismatch, 전부 같으면 match, 그 밖에는 notCompared).
  pairChecks?: { bomItemId: number; incomingIndex: number; spec: FillValueCheck; consumption: FillValueCheck }[];
}

// PR-269: 다중 줄 경로의 줄별 결과(응답에 추가되는 필드). 1줄 경로 응답에는 없다.
export type FillMultiRowStatus = 'fill' | 'NO_INCOMING_COMPOSITION' | 'COMPOSITION_UNRECOGNIZED' | 'ALREADY_FILLED_SAME' | 'CONFLICT_DIFFERENT';
export interface FillMultiRow {
  bomItemId: number;
  incomingIndex: number; // 입력 행 목록에서 엑셀 겉감 줄의 인덱스
  existingColor: string | null;
  incomingColor: string | null;
  matchBasis: 'exact' | 'abbr'; // 색상 짝의 근거(전체 이름 일치 / 약자)
  status: FillMultiRowStatus;
  specCheck: FillValueCheck;
  consumptionCheck: FillValueCheck;
  existingComposition?: string; // ALREADY_FILLED_SAME · CONFLICT_DIFFERENT
  sourceComposition?: string; // 엑셀 원문(앞뒤 공백 제거)
  expandedComposition?: string | null; // 약어 풀이 결과(약어가 아니면 null)
  expansionStatus?: CompositionExpansionStatus;
  expansionDetail?: CompositionExpansionReason;
  incomingComposition?: string; // 채울 값(status==='fill') 또는 비교용 값
}
export interface FillMultiSummary {
  existingCount: number;
  incomingCount: number;
  fillCount?: number;
  // 색상 짝짓기 단계에서 막힌 경우에만(원인 확인용).
  existingColors?: { bomItemId: number; color: string | null }[];
  incomingColors?: { index: number; color: string | null }[];
}

export interface FillJudgement {
  eligible: boolean;
  reason?: OuterFabricCompositionFillReason | OuterFabricMultiFillReason;
  message: string;
  outerRowIndex?: number; // 입력 행 목록에서 겉감 행의 인덱스
  targetBomItemId?: number; // 기존 겉감 행(1줄로 확정된 경우)
  existingComposition?: string; // ALREADY_FILLED_SAME · CONFLICT_DIFFERENT 에서만(알림용)
  incomingComposition?: string; // 채울(채우려던) 값 — PR-266: 약어를 풀 수 있으면 풀이 결과
  // PR-266(추가 필드): 엑셀 원문(앞뒤 공백 제거), 풀이 결과(없으면 null), 풀이 상태와 해석 불가 사유. 값 단계까지 간 경우에만 있다.
  sourceComposition?: string;
  expandedComposition?: string | null;
  expansionStatus?: CompositionExpansionStatus;
  expansionDetail?: CompositionExpansionReason;
  // PR-269(추가 필드, 다중 줄 경로에서만): 이 값이 'multi' 이면 targetBomItemId·outerRowIndex·incomingComposition 은 최상위에 없고 rows 에 있다
  // (구화면이 한 칸 채우기로 오해하지 못하게 일부러 비운다).
  matchMode?: 'multi';
  multi?: FillMultiSummary;
  rows?: FillMultiRow[];
  info: FillInfo;
}

export const COMPOSITION_FILL_MESSAGES: Record<OuterFabricCompositionFillReason | OuterFabricMultiFillReason | 'ELIGIBLE', string> = {
  ELIGIBLE: '비어 있는 겉감 혼용률 1칸을 채울 수 있습니다(다른 값은 바뀌지 않음).',
  INVALID_INPUT: '입력을 해석할 수 없어 채우지 않았습니다.',
  NOT_REGISTERED: '등록되지 않은 스타일이라 채우지 않았습니다.',
  NO_BOM: '자재명세(BOM)가 없거나 비어 있어 채우지 않았습니다.',
  NO_OUTER_FABRIC_ROW: '기존 자재명세에 겉감 행이 없어 채우지 않았습니다.',
  MULTIPLE_OUTER_FABRIC_ROWS: '기존 자재명세에 겉감 행이 2줄 이상이라 채우지 않았습니다(어느 행인지 확신할 수 없음).',
  INCOMING_OUTER_FABRIC_NOT_ONE: '이번 파일의 겉감 행이 정확히 1줄이 아니라 채우지 않았습니다.',
  NO_INCOMING_COMPOSITION: '이번 파일의 겉감 행에 혼용률이 없어 채우지 않았습니다.',
  FILE_MISMATCH: '규격·요척이 기존 자재명세와 충분히 맞지 않아 채우지 않았습니다(다른 스타일의 파일이거나 값 표기가 다를 수 있음).',
  ALREADY_FILLED_SAME: '이미 같은 혼용률이 입력되어 있습니다.',
  CONFLICT_DIFFERENT: '이미 다른 혼용률이 입력되어 있어 기존 값을 유지했습니다.',
  COMPOSITION_UNRECOGNIZED: '혼용률 약어를 해석할 수 없어 채우지 않았습니다(사전에 없는 약어이거나 합계가 100이 아닐 수 있음). 직접 확인해 주세요.',
  CHANGED_DURING_RUN: '확인하는 사이에 값이 바뀌어 채우지 않았습니다. 다시 점검해 주세요.',
  OUTER_ROWS_TOO_MANY: '겉감 계열 행이 9줄 이상이라 채우지 않았습니다(색상별 줄 짝짓기는 8줄까지만 지원).',
  OUTER_ROW_COUNT_MISMATCH: '기존 겉감 계열 행 수와 이번 파일의 겉감 행 수가 달라 채우지 않았습니다.',
  OUTER_COLOR_NO_MATCH: '겉감 줄을 색상으로 짝지을 수 없어 채우지 않았습니다(색상 표기가 다르거나 색상이 비어 있을 수 있음). 직접 확인해 주세요.',
  OUTER_COLOR_AMBIGUOUS: '겉감 줄의 색상 짝이 하나로 정해지지 않아 채우지 않았습니다(같은 색이 겹치거나 약자가 여러 색에 맞음). 직접 확인해 주세요.',
};

const EMPTY_INFO: FillInfo = {
  existingRowCount: 0, incomingRowCount: 0, liveOuterFabricRows: 0, incomingOuterFabricRows: 0,
  outerSpec: 'notCompared', outerConsumption: 'notCompared', comparableOtherRows: 0, matchedOtherRows: 0,
};

export type IncomingRow = { itemName?: unknown; category?: unknown; spec?: unknown; consumption?: unknown; composition?: unknown; colorOf?: unknown; colorCode?: unknown };

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

// 규격: 앞뒤 공백만 정리한다(대소문자·내부 공백·기호 변환 없음). 빈 값·'N/A'·'-' 같은 자리표시자는 "값 없음"(근거로 쓰지 않는다).
export const specValue = (v: unknown): string | null => checkComposition(v, null).composition;

// 요척: 유한한 양수만 값으로 본다(0 은 "못 읽음"). DB 의 decimal 은 문자열로 올 수 있어 호출 측이 숫자로 바꿔 넘긴다.
export const consumptionValue = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);

export function compare<T>(a: T | null, b: T | null): FillValueCheck {
  if (a == null || b == null) return 'notCompared';
  return a === b ? 'match' : 'mismatch';
}

// 겉감이 아닌 행의 식별 값. 규격이 없고 요척이 1(낱개)이거나 둘 다 없으면 어느 스타일에나 흔해 근거로 쓰지 않는다(null).
export function otherSignature(spec: unknown, consumption: unknown): string | null {
  const s = specValue(spec);
  const c = consumptionValue(consumption);
  if (s == null && (c == null || c === 1)) return null;
  return JSON.stringify([s, c]);
}

// 기존 혼용률이 "비어 있음"인가 — null·빈 문자열·공백·자리표시자(checkComposition 과 같은 목록). 길이 상한을 넘는 기존 값은
// checkComposition 이 null 을 돌려주지만 "비어 있음"이 아니다(덮어쓰지 않는다).
export function filledComposition(raw: unknown): string | null {
  const s = cleanComposition(raw);
  if (s == null) return null;
  if (s.length > COMPOSITION_MAX_LENGTH_VISION) return s;
  return checkComposition(s, null).composition;
}

export function judgeOuterFabricCompositionFill(input: FillJudgeInput): FillJudgement {
  const info: FillInfo = { ...EMPTY_INFO };
  const extra: Partial<FillJudgement> = {};
  const no = (reason: OuterFabricCompositionFillReason): FillJudgement => ({
    eligible: false, reason, message: COMPOSITION_FILL_MESSAGES[reason], ...extra, info,
  });

  if (typeof input.styleNo !== 'string' || input.styleNo.trim() === '') return no('INVALID_INPUT');
  if (!Array.isArray(input.incomingRows) || input.incomingRows.length === 0) return no('INVALID_INPUT');
  const rows = input.incomingRows as IncomingRow[];
  if (rows.some((r) => r == null || typeof r !== 'object' || typeof r.itemName !== 'string')) return no('INVALID_INPUT');
  info.incomingRowCount = rows.length;

  if (!input.registered) return no('NOT_REGISTERED');
  if (!input.liveRows || input.liveRows.length === 0) return no('NO_BOM');
  const live = input.liveRows;
  const liveOuter = live.filter((r) => isOuterFabricCategory(r.category));
  info.existingRowCount = live.length;
  info.liveOuterFabricRows = liveOuter.length;
  if (liveOuter.length === 0) return no('NO_OUTER_FABRIC_ROW');
  if (liveOuter.length > 1) return no('MULTIPLE_OUTER_FABRIC_ROWS');
  const target = liveOuter[0];
  extra.targetBomItemId = target.bomItemId;

  const incomingOuterIdx = rows.map((r, i) => (isOuterFabricCategory(str(r.category)) ? i : -1)).filter((i) => i >= 0);
  info.incomingOuterFabricRows = incomingOuterIdx.length;
  if (incomingOuterIdx.length !== 1) return no('INCOMING_OUTER_FABRIC_NOT_ONE');
  const outerRowIndex = incomingOuterIdx[0];
  const incomingOuter = rows[outerRowIndex];
  extra.outerRowIndex = outerRowIndex;

  // 원문은 trim 과 자리표시자 처리만 거친다. PR-266: 약어를 확실히 풀 수 있으면 풀이 결과가 채울 값이고, 약어가 아니면 원문 그대로다.
  const sourceComposition = checkComposition(incomingOuter.composition, null).composition;
  if (sourceComposition == null) return no('NO_INCOMING_COMPOSITION');
  const expansion = expandCompositionAbbreviation(sourceComposition);
  const incomingComposition = expansion.status === 'EXPANDED' ? (expansion.value as string) : sourceComposition;
  extra.sourceComposition = sourceComposition;
  extra.expandedComposition = expansion.status === 'EXPANDED' ? incomingComposition : null;
  extra.expansionStatus = expansion.status;
  if (expansion.reason) extra.expansionDetail = expansion.reason;
  // 해석 불가인 값은 "채울 값"이 아니다(빈 칸이면 아래에서 거부, 기존 값이 있으면 비교용으로만 원문을 보여 준다).
  if (expansion.status !== 'UNRECOGNIZED') extra.incomingComposition = incomingComposition;

  // 같은 파일 가드 ① 겉감 행: 둘 다 값이 있는 항목은 같아야 하고, 규격·요척 중 하나는 실제로 비교돼야 한다.
  info.outerSpec = compare(specValue(target.spec), specValue(incomingOuter.spec));
  info.outerConsumption = compare(consumptionValue(target.consumption), consumptionValue(incomingOuter.consumption));
  const outerMismatch = info.outerSpec === 'mismatch' || info.outerConsumption === 'mismatch';
  const outerCompared = info.outerSpec === 'match' || info.outerConsumption === 'match';
  const outerBoth = info.outerSpec === 'match' && info.outerConsumption === 'match';

  // 같은 파일 가드 ② 나머지 행: (규격, 요척)이 똑같은 파일 행과 1:1 로 대응시킨다.
  const available = new Map<string, number>();
  rows.forEach((r, i) => {
    if (i === outerRowIndex) return;
    const key = otherSignature(r.spec, r.consumption);
    if (key != null) available.set(key, (available.get(key) ?? 0) + 1);
  });
  for (const r of live) {
    if (r === target) continue;
    const key = otherSignature(r.spec, r.consumption);
    if (key == null) continue;
    info.comparableOtherRows++;
    const left = available.get(key) ?? 0;
    if (left > 0) {
      available.set(key, left - 1);
      info.matchedOtherRows++;
    }
  }
  const comparable = info.comparableOtherRows;
  const matched = info.matchedOtherRows;
  // 비교할 수 있는 행이 2줄 이상이면 2줄 이상이면서 절반 이상이 대응해야 한다. 1줄 이하면 근거가 겉감 행뿐이므로
  // 겉감의 규격과 요척이 둘 다 같아야 하고, 비교할 수 있는 그 1줄도 대응해야 한다.
  const othersOk = comparable >= 2 ? matched >= 2 && matched * 2 >= comparable : outerBoth && matched === comparable;
  if (outerMismatch || !outerCompared || !othersOk) return no('FILE_MISMATCH');

  const existing = filledComposition(target.composition);
  if (existing != null) {
    extra.existingComposition = existing;
    extra.incomingComposition = incomingComposition;
    // PR-266: 표기만 다르면(%·쉼표·순서·약어) 같은 값. 확실하지 않으면 앞뒤 공백을 뺀 문자열 비교다. 기존 값은 어느 경우에도 바꾸지 않는다.
    return no(compositionsEquivalent(existing, sourceComposition) ? 'ALREADY_FILLED_SAME' : 'CONFLICT_DIFFERENT');
  }
  if (expansion.status === 'UNRECOGNIZED') return no('COMPOSITION_UNRECOGNIZED');

  return { eligible: true, message: COMPOSITION_FILL_MESSAGES.ELIGIBLE, ...extra, info };
}
