import { describe, it, expect, vi } from 'vitest';
import logicSrc from './outerFabricCompositionFill.ts?raw';
import panelSrc from '../components/OuterFabricCompositionFillPanel.tsx?raw';
import bulkPanelSrc from '../components/CompositionBulkPanel.tsx?raw';
import serviceSrc from '../api/mapping.service.ts?raw';
import { buildSupplementRows, runnableTargets, selectAllEligible, toggleSelection, isSelectable } from './outerFabricSupplement';
import {
  ABBREVIATION_NOTICE,
  FILL_KNOWN_REASONS,
  FILL_REASON_TEXT,
  FILL_REASON_TO_STATUS,
  buildFillConfirmMessage,
  checkStateFromFillRun,
  describeEvidence,
  describeFillRun,
  describeIncomingOuterRow,
  describeMismatch,
  formatFillSummary,
  interpretFillCheckResponse,
  interpretFillRunError,
  interpretFillRunResponse,
  needsAbbreviationNotice,
  runFillChecks,
  runFillQueue,
  summarizeFillRun,
  type FillCheckState,
  type FillInfoView,
  type FillRunResult,
} from './outerFabricCompositionFill';

// PR-265: 겉감 혼용률 일괄 채우기(화면 편) 순수 로직 — 합성 값만, 네트워크 호출 0.
const VALUE = 'X/Y=60/40';
const bomItems = [
  { category: '겉감\r\nOUT-SHELL', itemName: '겉감 OUT-SHELL', spec: 'W-150', consumption: 1.37, composition: VALUE },
  { category: '안감', itemName: 'LIN', consumption: 1 },
];
const request = { styleNo: 'SYN-1', bomItems };
const info = (over: Partial<FillInfoView> = {}) => ({
  existingRowCount: 4, incomingRowCount: 5, liveOuterFabricRows: 1, incomingOuterFabricRows: 1,
  outerSpec: 'match', outerConsumption: 'match', comparableOtherRows: 2, matchedOtherRows: 2, ...over,
});
// 서버 응답 본문(axios 인터셉터가 { data } 를 벗긴 뒤의 모양 — 서버 e2e 의 res.body.data 와 같은 필드).
const eligibleRes = (extra: Record<string, unknown> = {}) => ({
  styleNo: 'SYN-1', eligible: true, applied: false, message: 'ok', outerRowIndex: 0, targetBomItemId: 7, incomingComposition: VALUE, info: info(), ...extra,
});
const rejected = (reason: string, extra: Record<string, unknown> = {}) => ({
  styleNo: 'SYN-1', eligible: false, applied: false, reason, message: `m-${reason}`, targetBomItemId: 7, incomingComposition: VALUE,
  existingComposition: 'P/Q=70/30', info: info({ outerSpec: 'mismatch' }), ...extra,
});

describe('interpretFillCheckResponse (PR-265)', () => {
  it('eligible:true → 채울 수 있음: 채울 값 원문·대상 행·근거를 담는다', () => {
    expect(interpretFillCheckResponse(eligibleRes(), request)).toMatchObject({
      status: 'eligible', incomingComposition: VALUE, outerRowIndex: 0, targetBomItemId: 7, info: { outerSpec: 'match', matchedOtherRows: 2 },
    });
  });

  it.each([
    ['ALREADY_FILLED_SAME', 'alreadyFilled'],
    ['CONFLICT_DIFFERENT', 'conflict'],
    ['NO_OUTER_FABRIC_ROW', 'notPossible'],
    ['MULTIPLE_OUTER_FABRIC_ROWS', 'notPossible'],
    ['INCOMING_OUTER_FABRIC_NOT_ONE', 'notPossible'],
    ['NO_INCOMING_COMPOSITION', 'notPossible'],
    ['NO_BOM', 'notPossible'],
    ['NOT_REGISTERED', 'notPossible'],
    ['FILE_MISMATCH', 'mismatch'],
    ['INVALID_INPUT', 'needsCheck'],
    ['CHANGED_DURING_RUN', 'needsCheck'],
  ])('① 사유 %s → %s', (reason, status) => {
    expect(interpretFillCheckResponse(rejected(reason), request)).toMatchObject({ status, reason });
  });

  it('① 알려진 사유 12종이 전부 매핑되고, 서버 util 의 코드 목록과 같다', async () => {
    expect(FILL_KNOWN_REASONS).toHaveLength(12); // PR-266: COMPOSITION_UNRECOGNIZED 추가
    expect(Object.keys(FILL_REASON_TO_STATUS).sort()).toEqual([...FILL_KNOWN_REASONS].sort());
    const server = (await import('../../../src/mapping/utils/outer-fabric-composition-fill.util.ts?raw')).default;
    const union = server.slice(server.indexOf('export type OuterFabricCompositionFillReason'), server.indexOf('export interface FillLiveRow'));
    expect([...union.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]).sort()).toEqual([...FILL_KNOWN_REASONS].sort());
  });

  it('① 알 수 없는 사유·필드 누락·형식 이상·applied 모순은 모두 확인 필요', () => {
    const bads: unknown[] = [
      null, undefined, 'ok', 42, [], [eligibleRes()], {},
      { data: eligibleRes() }, // 벗기지 않은 모양
      rejected('SOMETHING_NEW'), rejected(undefined as never),
      eligibleRes({ applied: true }), eligibleRes({ applied: undefined }), eligibleRes({ eligible: 'true' }), eligibleRes({ eligible: undefined }),
      eligibleRes({ reason: 'FILE_MISMATCH' }), eligibleRes({ styleNo: 'OTHER' }), eligibleRes({ styleNo: undefined }),
      eligibleRes({ incomingComposition: undefined }), eligibleRes({ incomingComposition: '  ' }), eligibleRes({ incomingComposition: 60 }),
      eligibleRes({ incomingComposition: 'X/Y=70/30' }), // 보낸 엑셀 값과 다름
      eligibleRes({ outerRowIndex: undefined }), eligibleRes({ outerRowIndex: -1 }), eligibleRes({ outerRowIndex: 1 }), eligibleRes({ outerRowIndex: 9 }),
      eligibleRes({ targetBomItemId: undefined }), eligibleRes({ targetBomItemId: 0 }), eligibleRes({ targetBomItemId: '7' }),
      eligibleRes({ info: undefined }), eligibleRes({ info: info({ outerSpec: 'maybe' as never }) }), eligibleRes({ info: info({ matchedOtherRows: -1 }) }),
      rejected('CONFLICT_DIFFERENT', { existingComposition: undefined }), rejected('CONFLICT_DIFFERENT', { incomingComposition: undefined }),
      rejected('ALREADY_FILLED_SAME', { existingComposition: '' }), rejected('FILE_MISMATCH', { info: undefined }),
    ];
    for (const res of bads) expect(interpretFillCheckResponse(res, request).status).toBe('needsCheck');
  });

  it('⑧ 값은 변형하지 않는다 — 보낸 값의 앞뒤 공백만 제거된 형태와 같아야 하고 그대로 담는다', () => {
    const spaced = { styleNo: 'SYN-1', bomItems: [{ composition: '  a/b = 50/50  ' }] };
    expect(interpretFillCheckResponse(eligibleRes({ incomingComposition: 'a/b = 50/50' }), spaced).incomingComposition).toBe('a/b = 50/50');
    expect(interpretFillCheckResponse(eligibleRes({ incomingComposition: 'A/B = 50/50' }), spaced).status).toBe('needsCheck');
    const conflict = interpretFillCheckResponse(rejected('CONFLICT_DIFFERENT'), request);
    expect([conflict.existingComposition, conflict.incomingComposition]).toEqual(['P/Q=70/30', VALUE]);
  });
});

const rowsOf = (...states: (FillCheckState | undefined)[]) => states.map((check, i) => ({ key: `K${i}`, styleNo: `S${i}`, style: { styleNo: `S${i}`, bomItems }, check }));

describe('선택 규칙 (PR-265)', () => {
  const rows = rowsOf(
    { status: 'eligible' }, { status: 'alreadyFilled' }, { status: 'conflict' }, { status: 'notPossible' }, { status: 'mismatch' }, { status: 'needsCheck' }, undefined, { status: 'eligible' },
  );
  it('② eligible 이 아니면 선택할 수 없다(③ 전체 선택도 채울 수 있음만)', () => {
    expect(selectAllEligible(rows, new Set())).toEqual(new Set(['K0', 'K7']));
    for (const key of ['K1', 'K2', 'K3', 'K4', 'K5', 'K6']) {
      expect(toggleSelection(new Set(), rows, new Set(), key).size).toBe(0);
      expect(isSelectable(rows.find((r) => r.key === key)!, new Set(), key)).toBe(false);
    }
    expect(runnableTargets(rows, new Set(rows.map((r) => r.key)), new Set()).map((r) => r.key)).toEqual(['K0', 'K7']);
  });
  it('⑦ 성공한 스타일은 다시 선택·전송되지 않는다', () => {
    expect(runnableTargets(rows, new Set(['K0', 'K7']), new Set(['K0'])).map((r) => r.key)).toEqual(['K7']);
    expect(toggleSelection(new Set(), rows, new Set(['K0']), 'K0').size).toBe(0);
  });
  it('④ 같은 스타일 번호가 둘 이상이면 점검 대상에서 전부 빠진다', () => {
    const styles = [{ sheetName: 'a', styleNo: 'D-1' }, { sheetName: 'b', styleNo: 'd-1' }, { sheetName: 'c', styleNo: 'E-1' }];
    const { checkable, duplicates } = buildSupplementRows(styles, { 'D-1': true, 'd-1': true, 'E-1': true });
    expect(checkable.map((r) => r.styleNo)).toEqual(['E-1']);
    expect(duplicates).toHaveLength(2);
  });
});

const httpError = (status: number) => Object.assign(new Error('x'), { response: { status } });

describe('runFillChecks — 점검 (PR-265)', () => {
  const targets = (n: number) => Array.from({ length: n }, (_v, i) => ({ key: `K${i}`, styleNo: 'SYN-1', style: request }));

  it('동시 요청은 최대 3개, 한 건의 실패·시간 초과·5xx·4xx 는 그 스타일만 확인 필요', async () => {
    let active = 0;
    let max = 0;
    const replies: unknown[] = [eligibleRes(), Object.assign(new Error('t'), { code: 'ECONNABORTED' }), httpError(500), httpError(400), new Error('net'), eligibleRes(), eligibleRes()];
    const progress: number[] = [];
    const { states, authExpired } = await runFillChecks(targets(7), async (row) => {
      active++;
      max = Math.max(max, active);
      await new Promise((r) => setTimeout(r, 1));
      active--;
      const reply = replies[Number(row.key.slice(1))];
      if (reply instanceof Error) throw reply;
      return reply;
    }, (done) => progress.push(done));
    expect(max).toBe(3);
    expect([...states.values()].map((s) => s.status)).toEqual(['eligible', 'needsCheck', 'needsCheck', 'needsCheck', 'needsCheck', 'eligible', 'eligible']);
    expect(authExpired).toBe(false);
    expect(progress).toHaveLength(7);
  });

  it('401 이 나오면 아직 보내지 않은 스타일에는 요청을 보내지 않는다', async () => {
    const check = vi.fn().mockRejectedValue(httpError(401));
    const { states, authExpired } = await runFillChecks(targets(12), check);
    expect(authExpired).toBe(true);
    expect(check.mock.calls.length).toBeLessThanOrEqual(3); // 이미 동시에 나간 것까지만
    expect([...states.values()].every((s) => s.status === 'needsCheck' && s.reason === 'AUTH_EXPIRED')).toBe(true);
    expect(states.size).toBe(12);
  });
});

describe('실행 결과 해석 (PR-265)', () => {
  it('⑥ applied:true 이고 eligible:true 만 성공', () => {
    expect(interpretFillRunResponse(eligibleRes({ applied: true, updatedBomItemId: 7 })).kind).toBe('filled');
    for (const res of [eligibleRes(), eligibleRes({ applied: 'true' }), eligibleRes({ applied: 1 }), { applied: true }, { applied: true, eligible: false }, { data: eligibleRes({ applied: true }) }, null, 'x', [], {}]) {
      expect(interpretFillRunResponse(res).kind).not.toBe('filled');
    }
  });

  it('서버 거부는 사유에 맞는 상태로 바뀌고, CHANGED_DURING_RUN 은 다시 점검 문구', () => {
    const changed = interpretFillRunResponse(rejected('CHANGED_DURING_RUN'));
    expect(changed).toMatchObject({ kind: 'rejected', reason: 'CHANGED_DURING_RUN' });
    expect(describeFillRun(changed)).toBe('실행 중 값이 바뀌어 채우지 않았습니다. 다시 점검하세요.');
    expect(checkStateFromFillRun(changed)).toMatchObject({ status: 'needsCheck' });
    expect(checkStateFromFillRun(interpretFillRunResponse(rejected('CONFLICT_DIFFERENT')))).toMatchObject({ status: 'conflict', existingComposition: 'P/Q=70/30', incomingComposition: VALUE });
    expect(checkStateFromFillRun(interpretFillRunResponse(rejected('ALREADY_FILLED_SAME')))?.status).toBe('alreadyFilled');
    for (const bad of [rejected('NEW_CODE'), rejected('INVALID_INPUT'), rejected('FILE_MISMATCH', { eligible: true })]) {
      expect(interpretFillRunResponse(bad).kind).toBe('failed');
    }
  });

  it('예외 분류: 401 은 로그인 만료, 5xx 는 서버 오류, 400·시간 초과·네트워크는 실패 — 모두 다시 점검 전에는 선택 불가', () => {
    expect(interpretFillRunError(httpError(401)).kind).toBe('authExpired');
    expect(interpretFillRunError(httpError(503)).kind).toBe('serverError');
    expect(interpretFillRunError(httpError(400))).toMatchObject({ kind: 'failed', reason: 'HTTP_400' });
    expect(interpretFillRunError({ code: 'ECONNABORTED' })).toMatchObject({ kind: 'failed', reason: 'TIMEOUT' });
    expect(interpretFillRunError(new Error('x'))).toMatchObject({ kind: 'failed', reason: 'NETWORK' });
    for (const kind of ['failed', 'serverError', 'authExpired'] as const) expect(checkStateFromFillRun({ kind })?.status).toBe('needsCheck');
    for (const kind of ['filled', 'notRun'] as const) expect(checkStateFromFillRun({ kind })).toBeNull();
  });
});

describe('⑤ runFillQueue (PR-265)', () => {
  const rows = Array.from({ length: 6 }, (_v, i) => `S${i}`);
  const ok = { eligible: true, applied: true };

  it('한 번에 하나씩 입력 순서대로, 실패가 있어도 계속(400·시간 초과·네트워크·거부)', async () => {
    let active = 0;
    let max = 0;
    const order: string[] = [];
    const replies: unknown[] = [ok, httpError(400), Object.assign(new Error('t'), { code: 'ECONNABORTED' }), new Error('net'), rejected('FILE_MISMATCH'), ok];
    const { outcomes, abort } = await runFillQueue(rows, async (row) => {
      active++;
      max = Math.max(max, active);
      order.push(row);
      await new Promise((r) => setTimeout(r, 1));
      active--;
      const reply = replies[order.length - 1];
      if (reply instanceof Error) throw reply;
      return reply;
    });
    expect(max).toBe(1);
    expect(order).toEqual(rows);
    expect(abort).toBeNull();
    expect(outcomes.map((o) => o.result.kind)).toEqual(['filled', 'failed', 'failed', 'failed', 'rejected', 'filled']);
  });

  it('5xx 가 연속 2회면 남은 스타일은 호출하지 않는다', async () => {
    const run = vi.fn().mockResolvedValueOnce(ok).mockRejectedValueOnce(httpError(500)).mockRejectedValueOnce(httpError(502)).mockResolvedValue(ok);
    const { outcomes, abort } = await runFillQueue(rows, run);
    expect(abort).toBe('serverErrors');
    expect(run).toHaveBeenCalledTimes(3);
    expect(outcomes.map((o) => o.result.kind)).toEqual(['filled', 'serverError', 'serverError', 'notRun', 'notRun', 'notRun']);
  });

  it('5xx 가 연속이 아니면 중단하지 않는다', async () => {
    const run = vi.fn().mockRejectedValueOnce(httpError(500)).mockResolvedValueOnce(ok).mockRejectedValueOnce(httpError(500)).mockResolvedValue(ok);
    const { abort } = await runFillQueue(rows, run);
    expect(abort).toBeNull();
    expect(run).toHaveBeenCalledTimes(6);
  });

  it('401 은 한 번에 즉시 중단 — 남은 스타일에 요청을 보내지 않는다', async () => {
    const run = vi.fn().mockResolvedValueOnce(ok).mockRejectedValueOnce(httpError(401)).mockResolvedValue(ok);
    const { outcomes, abort } = await runFillQueue(rows, run);
    expect(abort).toBe('authExpired');
    expect(run).toHaveBeenCalledTimes(2);
    expect(outcomes.map((o) => o.result.kind)).toEqual(['filled', 'authExpired', 'notRun', 'notRun', 'notRun', 'notRun']);
    expect(describeFillRun(outcomes[3].result)).toBe('로그인이 만료되어 실행하지 않았습니다.');
  });
});

describe('요약·설명·문구 (PR-265)', () => {
  it('⑪ 성공 수는 넘겨받은 누적값이고, 나머지는 마지막 실행을 센다', () => {
    const results: FillRunResult[] = [
      { kind: 'filled' }, { kind: 'rejected', reason: 'ALREADY_FILLED_SAME' }, { kind: 'rejected', reason: 'CONFLICT_DIFFERENT' }, { kind: 'rejected', reason: 'FILE_MISMATCH' },
      { kind: 'rejected', reason: 'CHANGED_DURING_RUN' }, { kind: 'failed' }, { kind: 'serverError' }, { kind: 'authExpired' }, { kind: 'notRun' },
    ];
    const s = summarizeFillRun(results);
    expect(s).toEqual({ alreadyFilled: 1, conflict: 1, rejected: 2, failed: 3, notRun: 1 });
    expect(formatFillSummary(5, s)).toBe('성공 5(이 화면 누적) · 이번 실행: 이미 채워짐 1 · 다른 값 있음 1 · 채우지 않음(채울 수 없음 등) 2 · 실패(확인 필요) 3 · 실행하지 않음 1');
  });

  it('FILE_MISMATCH 설명은 info 로 만든다', () => {
    const base: FillInfoView = { outerSpec: 'match', outerConsumption: 'match', comparableOtherRows: 4, matchedOtherRows: 1 };
    expect(describeMismatch({ ...base, outerSpec: 'mismatch', outerConsumption: 'mismatch' })).toEqual(['겉감 행의 규격이 다릅니다.', '겉감 행의 요척이 다릅니다.']);
    expect(describeMismatch({ ...base, outerSpec: 'notCompared', outerConsumption: 'notCompared' })).toEqual(['겉감 행의 규격·요척을 비교할 수 없습니다.']);
    expect(describeMismatch(base)[0]).toContain('비교 가능한 4줄 중 1줄 일치');
    expect(describeMismatch({ ...base, comparableOtherRows: 1, matchedOtherRows: 0 })[0]).toContain('1줄의 규격·요척이 맞지 않습니다');
    expect(describeMismatch({ ...base, outerSpec: 'notCompared', comparableOtherRows: 0, matchedOtherRows: 0 })[0]).toContain('다른 자재가 부족합니다');
    expect(describeEvidence(base)).toBe('대조: 겉감 규격 일치 · 겉감 요척 일치 · 다른 자재 1/4줄 일치');
  });

  it('엑셀 겉감 행 설명(범위 밖이면 없음)', () => {
    expect(describeIncomingOuterRow(bomItems, 0)).toBe('엑셀 겉감 행: 구분 겉감 OUT-SHELL · 규격 W-150 · 요척 1.37');
    expect(describeIncomingOuterRow(bomItems, 5)).toBeNull();
    expect(describeIncomingOuterRow(bomItems, undefined)).toBeNull();
  });

  it('약어 안내는 PR-247/248 과 같은 판정·같은 문구', () => {
    expect(needsAbbreviationNotice(VALUE)).toBe(true);
    expect(needsAbbreviationNotice('COTTON 60% POLYESTER 40%')).toBe(false);
    expect(needsAbbreviationNotice(undefined)).toBe(false);
    expect(bulkPanelSrc).toContain(ABBREVIATION_NOTICE);
  });

  it('확인 문구와 사유 문구(원문)', () => {
    expect(buildFillConfirmMessage(2)).toBe('선택한 2개 스타일의 겉감 행 혼용률 칸만 채웁니다. 이미 값이 있는 칸, 자재명, 수량, 단가 등 다른 정보는 바뀌지 않습니다. 처음에는 1개 스타일만 선택해 결과를 확인하세요.');
    expect(FILL_REASON_TEXT.MULTIPLE_OUTER_FABRIC_ROWS).toBe('겉감 행이 2줄 이상이라 채울 수 없습니다.');
    expect(FILL_REASON_TEXT.NO_INCOMING_COMPOSITION).toBe('엑셀에 겉감 혼용률이 비어 있습니다.');
  });

  it('⑩ 새 파일은 저장소에 접근하지 않는다 / API 는 서버 경로를 쓰고 응답을 다시 벗기지 않는다', () => {
    for (const raw of [logicSrc, panelSrc]) {
      const code = raw.replace(/\/\/.*$/gm, '');
      expect(code).not.toMatch(/sessionStorage|localStorage|saveUploadReview|indexedDB/);
      expect(code).not.toMatch(/\.data\b/);
    }
    const block = serviceSrc.slice(serviceSrc.indexOf('// PR-265'), serviceSrc.indexOf('// PR-132'));
    expect(block).toContain("'/mapping/outer-fabric-composition-fill/check'");
    expect(block).toContain("'/mapping/outer-fabric-composition-fill'");
    expect(block.replace(/\/\/.*$/gm, '')).not.toMatch(/\.data\b|\.then\(/);
  });
});
