import { checkComposition, isOuterFabricCategory } from '../../sales-orders/utils/vision-guardrails.util';
import { compositionsEquivalent, expandCompositionAbbreviation } from './composition-abbreviation.util';
import {
  COMPOSITION_FILL_MESSAGES,
  compare,
  consumptionValue,
  filledComposition,
  judgeOuterFabricCompositionFill,
  otherSignature,
  specValue,
  type FillInfo,
  type FillJudgeInput,
  type FillJudgement,
  type FillLiveRow,
  type FillMultiRow,
  type FillMultiRowStatus,
  type FillMultiSummary,
  type FillValueCheck,
  type IncomingRow,
  type OuterFabricCompositionFillReason,
  type OuterFabricMultiFillReason,
} from './outer-fabric-composition-fill.util';
import { OUTER_MATCH_MAX_ROWS, matchOuterColors, normalizeColor } from './outer-fabric-color-match.util';

// PR-269: 겉감 혼용률 일괄 채우기 — 다중 줄 경로. 겉감 계열이 색상별로 여러 줄인 스타일을 "색상으로 줄을 짝지어" 줄별로 채운다.
// 1줄 경로(judgeOuterFabricCompositionFill, PR-264/266)는 한 줄도 바꾸지 않고 먼저 호출한다. 그 결과가
//  · MULTIPLE_OUTER_FABRIC_ROWS (기존 겉감 계열 2줄 이상 — 앞 단계 INVALID_INPUT·NOT_REGISTERED·NO_BOM·NO_OUTER_FABRIC_ROW 는 이미 통과)
//  · INCOMING_OUTER_FABRIC_NOT_ONE 이면서 기존 1줄·파일 2줄 이상
// 일 때만 새 판정으로 넘어간다. 그 밖(1줄·1줄, 기존 1줄·파일 0줄, 앞 단계 거부)은 1줄 경로 결과를 그대로 돌려준다.
// 판정 순서(앞 단계 실패 시 거기서 사유를 반환): 줄 수 한도 → 줄 수 일치 → 색상 짝짓기(유일해야 함) → 짝별 같은 파일 가드 → 줄별 혼용률 판정.

export const MULTI_ELIGIBLE_MESSAGE = '색상으로 짝지은 겉감 줄 중 비어 있는 혼용률 칸만 채울 수 있습니다(다른 값은 바뀌지 않음).';

const REPRESENTATIVE_ORDER: FillMultiRowStatus[] = ['CONFLICT_DIFFERENT', 'COMPOSITION_UNRECOGNIZED', 'NO_INCOMING_COMPOSITION', 'ALREADY_FILLED_SAME'];

// 엑셀 줄의 색상: 파서는 colorOf 에 담고(저장 경로가 colorCode 로 옮김) 직접 보낸 요청은 colorCode 에 담을 수 있다.
// 둘 다 있는데 서로 다르면 어느 쪽이 맞는지 알 수 없으므로 색상 없음으로 본다.
function incomingColorValue(row: IncomingRow): string | null {
  const a = normalizeColor(row.colorOf);
  const b = normalizeColor(row.colorCode);
  if (a && b) return a.join(' ') === b.join(' ') ? (row.colorOf as string).trim() : null;
  if (a) return (row.colorOf as string).trim();
  if (b) return (row.colorCode as string).trim();
  return null;
}
const existingColorValue = (r: FillLiveRow): string | null => (normalizeColor(r.colorCode) ? (r.colorCode as string).trim() : null);

const aggregate = (checks: FillValueCheck[]): FillValueCheck =>
  checks.some((c) => c === 'mismatch') ? 'mismatch' : checks.length > 0 && checks.every((c) => c === 'match') ? 'match' : 'notCompared';

export function judgeOuterFabricCompositionFillWithMulti(input: FillJudgeInput): FillJudgement {
  const single = judgeOuterFabricCompositionFill(input);
  const takeMulti =
    single.reason === 'MULTIPLE_OUTER_FABRIC_ROWS' ||
    (single.reason === 'INCOMING_OUTER_FABRIC_NOT_ONE' && single.info.liveOuterFabricRows === 1 && single.info.incomingOuterFabricRows >= 2);
  if (!takeMulti) return single;
  return judgeOuterFabricCompositionFillMulti(input, single.info);
}

export function judgeOuterFabricCompositionFillMulti(input: FillJudgeInput, base: FillInfo): FillJudgement {
  // 1줄 경로가 이미 검증한 입력이다(문자열 styleNo, 비어 있지 않은 배열, 객체 행·문자열 itemName, 등록·활성 BOM 있음).
  const rows = input.incomingRows as IncomingRow[];
  const live = input.liveRows as FillLiveRow[];
  // DB 가 돌려주는 행 순서는 보장되지 않는다 — 응답의 rows 순서가 매번 같도록 id 순으로 고정한다(짝짓기 결과는 순서와 무관하다).
  const liveOuter = live.filter((r) => isOuterFabricCategory(r.category)).sort((x, y) => x.bomItemId - y.bomItemId);
  const incomingOuterIdx = rows.map((r, i) => (isOuterFabricCategory(typeof r.category === 'string' ? r.category : null) ? i : -1)).filter((i) => i >= 0);
  const n = liveOuter.length;
  const m = incomingOuterIdx.length;

  const info: FillInfo = { ...base, liveOuterFabricRows: n, incomingOuterFabricRows: m };
  const multi: FillMultiSummary = { existingCount: n, incomingCount: m };
  const no = (reason: OuterFabricCompositionFillReason | OuterFabricMultiFillReason, extra: Partial<FillJudgement> = {}): FillJudgement => ({
    eligible: false, reason, message: COMPOSITION_FILL_MESSAGES[reason], matchMode: 'multi', multi, ...extra, info,
  });

  if (n > OUTER_MATCH_MAX_ROWS || m > OUTER_MATCH_MAX_ROWS) return no('OUTER_ROWS_TOO_MANY');
  if (n !== m) return no('OUTER_ROW_COUNT_MISMATCH');

  const existingColors = liveOuter.map(existingColorValue);
  const incomingColors = incomingOuterIdx.map((i) => incomingColorValue(rows[i]));
  const matched = matchOuterColors(existingColors, incomingColors);
  if (matched.ok === false) {
    multi.existingColors = liveOuter.map((r, i) => ({ bomItemId: r.bomItemId, color: existingColors[i] }));
    multi.incomingColors = incomingOuterIdx.map((idx, i) => ({ index: idx, color: incomingColors[i] }));
    return no(matched.reason);
  }

  // 같은 파일 가드 ① 짝별 겉감: PR-264 와 같은 비교 함수(규격·요척). 모든 짝에서 다른 값이 없어야 하고 규격·요척 중 하나는 실제로 비교돼야 한다.
  const pairs = (matched as Extract<typeof matched, { ok: true }>).pairs.map((p) => {
    const target = liveOuter[p.liveIndex];
    const rowIndex = incomingOuterIdx[p.incomingIndex];
    const incoming = rows[rowIndex];
    return {
      target, rowIndex, incoming, basis: p.basis,
      spec: compare(specValue(target.spec), specValue(incoming.spec)),
      consumption: compare(consumptionValue(target.consumption), consumptionValue(incoming.consumption)),
    };
  });
  info.outerSpec = aggregate(pairs.map((p) => p.spec));
  info.outerConsumption = aggregate(pairs.map((p) => p.consumption));
  info.pairChecks = pairs.map((p) => ({ bomItemId: p.target.bomItemId, incomingIndex: p.rowIndex, spec: p.spec, consumption: p.consumption }));
  const outerMismatch = pairs.some((p) => p.spec === 'mismatch' || p.consumption === 'mismatch');
  const outerCompared = pairs.every((p) => p.spec === 'match' || p.consumption === 'match');
  const outerBoth = pairs.every((p) => p.spec === 'match' && p.consumption === 'match');

  // 같은 파일 가드 ② 나머지 행: 겉감 계열이 아닌 행끼리 (규격, 요척)이 똑같은 파일 행과 1:1 로 대응시킨다(PR-264 와 같은 식).
  const outerRowIndexes = new Set(incomingOuterIdx);
  const available = new Map<string, number>();
  rows.forEach((r, i) => {
    if (outerRowIndexes.has(i)) return;
    const key = otherSignature(r.spec, r.consumption);
    if (key != null) available.set(key, (available.get(key) ?? 0) + 1);
  });
  info.comparableOtherRows = 0;
  info.matchedOtherRows = 0;
  for (const r of live) {
    if (liveOuter.includes(r)) continue;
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
  const matchedOthers = info.matchedOtherRows;
  const othersOk = comparable >= 2 ? matchedOthers >= 2 && matchedOthers * 2 >= comparable : outerBoth && matchedOthers === comparable;
  if (outerMismatch || !outerCompared || !othersOk) return no('FILE_MISMATCH');

  // 줄별 혼용률 판정 — 한 줄의 결과가 다른 줄을 막지 않는다. 순서와 의미는 1줄 경로(NO_INCOMING → 기존 값 비교 → 해석 불가 → 채움)와 같다.
  const multiRows: FillMultiRow[] = pairs.map((p) => {
    const out: FillMultiRow = {
      bomItemId: p.target.bomItemId,
      incomingIndex: p.rowIndex,
      existingColor: existingColorValue(p.target),
      incomingColor: incomingColorValue(p.incoming),
      matchBasis: p.basis,
      status: 'fill',
      specCheck: p.spec,
      consumptionCheck: p.consumption,
    };
    const source = checkComposition(p.incoming.composition, null).composition;
    if (source == null) return { ...out, status: 'NO_INCOMING_COMPOSITION' };
    const expansion = expandCompositionAbbreviation(source);
    const value = expansion.status === 'EXPANDED' ? (expansion.value as string) : source;
    out.sourceComposition = source;
    out.expandedComposition = expansion.status === 'EXPANDED' ? value : null;
    out.expansionStatus = expansion.status;
    if (expansion.reason) out.expansionDetail = expansion.reason;
    if (expansion.status !== 'UNRECOGNIZED') out.incomingComposition = value;
    const existing = filledComposition(p.target.composition);
    if (existing != null) {
      out.existingComposition = existing;
      out.incomingComposition = value;
      return { ...out, status: compositionsEquivalent(existing, source) ? 'ALREADY_FILLED_SAME' : 'CONFLICT_DIFFERENT' };
    }
    if (expansion.status === 'UNRECOGNIZED') return { ...out, status: 'COMPOSITION_UNRECOGNIZED' };
    return out;
  });

  const fillCount = multiRows.filter((r) => r.status === 'fill').length;
  multi.fillCount = fillCount;
  if (fillCount > 0) {
    return { eligible: true, message: MULTI_ELIGIBLE_MESSAGE, matchMode: 'multi', multi, rows: multiRows, info };
  }
  const reason = REPRESENTATIVE_ORDER.find((s) => multiRows.some((r) => r.status === s)) as OuterFabricCompositionFillReason;
  return no(reason, { rows: multiRows });
}
