import { useMemo, useRef, useState } from 'react';
import { checkOuterFabricCompositionFill, runOuterFabricCompositionFill, type ParsedStyleResult } from '../api/mapping.service';
import { buildSupplementRows, isSelectable, runnableTargets, selectAllEligible, toggleSelection } from '../utils/outerFabricSupplement';
import {
  ABBREVIATION_NOTICE,
  FILL_ABORT_NOTICE,
  FILL_MULTI_BASIS_LABEL,
  FILL_MULTI_COLOR_LIST_TITLE,
  FILL_MULTI_CONFIRM_NOTE,
  FILL_MULTI_INTRO_NOTE,
  FILL_MULTI_ROW_HEADERS,
  FILL_MULTI_ROW_STATUS_LABEL,
  buildMultiEligibleLabel,
  describeMultiReason,
  describePairCheck,
  FILL_BADGE_CLASS,
  FILL_DONE_HINT,
  FILL_FIRST_TIME_HINT,
  FILL_INTRO_TEXT,
  FILL_REASON_TEXT,
  FILL_STATUS_LABEL,
  FILL_TITLE,
  buildFillConfirmMessage,
  checkStateFromFillRun,
  EQUIVALENCE_NOTE,
  describeEvidence,
  describeExpansionDetail,
  unrecognizedMessage,
  describeFillRun,
  describeIncomingOuterRow,
  describeMismatch,
  formatFillSummary,
  needsAbbreviationNotice,
  runFillChecks,
  runFillQueue,
  summarizeFillRun,
  uncheckedNotice,
  type FillAbortReason,
  type FillCheckState,
  type FillMultiRowView,
  type FillRunResult,
  type FillRunSummary,
} from '../utils/outerFabricCompositionFill';

export interface FillRow {
  key: string;
  styleNo: string;
  style: ParsedStyleResult;
  check?: FillCheckState;
}

export interface FillViewProps {
  rows: FillRow[];
  uncheckedCount: number;
  checking: boolean;
  checkProgress: { done: number; total: number } | null;
  running: boolean;
  runProgress: { done: number; total: number } | null;
  selected: ReadonlySet<string>;
  doneKeys: ReadonlySet<string>;
  runResults: ReadonlyMap<string, FillRunResult>;
  summary: FillRunSummary | null;
  abort: FillAbortReason | null;
  confirming: boolean;
  onCheck: () => void;
  onRecheck: (key: string) => void;
  onToggle: (key: string) => void;
  onSelectAll: () => void;
  onClear: () => void;
  onAsk: () => void;
  onConfirm: () => void;
  onCancelConfirm: () => void;
}

// 혼용률 값은 받은 문자열을 그대로 보여 준다(가공 없음). 앞뒤·연속 공백도 보이도록 pre-wrap.
const Value = ({ label, value }: { label: string; value: string }) => (
  <div>
    {label}: <span className="font-mono font-semibold whitespace-pre-wrap">{value}</span>
  </div>
);

// PR-270: 다중 줄(색상별 여러 줄) 줄별 표 — "엑셀 색상 → 시스템 행 → 채울 값". 값은 받은 문자열 그대로 보여 준다.
function MultiRowValue({ r }: { r: FillMultiRowView }) {
  if (r.status === 'fill') {
    return (
      <>
        {r.sourceComposition ? (
          <>
            <Value label="엑셀 원문" value={r.sourceComposition} />
            <Value label="→ 채울 값(풀이)" value={r.incomingComposition ?? ''} />
          </>
        ) : (
          <Value label="채울 값" value={r.incomingComposition ?? ''} />
        )}
        {needsAbbreviationNotice(r.incomingComposition) && <div className="text-amber-700">{ABBREVIATION_NOTICE}</div>}
      </>
    );
  }
  if (r.status === 'ALREADY_FILLED_SAME') return r.existingComposition ? <Value label="저장된 값" value={r.existingComposition} /> : null;
  if (r.status === 'CONFLICT_DIFFERENT') {
    return (
      <>
        {r.existingComposition && <Value label="기존 값" value={r.existingComposition} />}
        {r.incomingComposition && <Value label="엑셀 값" value={r.incomingComposition} />}
      </>
    );
  }
  if (r.status === 'COMPOSITION_UNRECOGNIZED') {
    return (
      <>
        {r.sourceComposition && <Value label="엑셀 원문" value={r.sourceComposition} />}
        {describeExpansionDetail(r.expansionDetail) && <div className="text-gray-500">사유: {describeExpansionDetail(r.expansionDetail)}</div>}
      </>
    );
  }
  return null;
}

function MultiDetail({ row, done }: { row: FillRow; done: boolean }) {
  const check = row.check as FillCheckState;
  const multi = check.multi;
  if (!multi) return null;
  const rows = multi.rows ?? [];
  return (
    <div className="space-y-1" data-testid={`outer-fill-detail-${row.key}`}>
      {check.status !== 'eligible' && check.reason && <div>{describeMultiReason(check.reason, multi)}</div>}
      {check.status === 'mismatch' && check.info && describeMismatch(check.info).map((line) => <div key={line}>{line}</div>)}
      {check.info?.pairChecks && check.info.pairChecks.length > 0 && (
        <ul className="list-disc pl-4 text-gray-600" data-testid={`outer-fill-pairs-${row.key}`}>
          {check.info.pairChecks.map((p) => (
            <li key={p.bomItemId}>BOM 행 #{p.bomItemId} ↔ 엑셀 행 #{p.incomingIndex + 1}: {describePairCheck(p.spec, p.consumption)}</li>
          ))}
        </ul>
      )}
      {check.info && (check.status === 'mismatch' || check.status === 'eligible') && <div className="text-gray-500">{describeEvidence(check.info)}</div>}
      {(multi.existingColors || multi.incomingColors) && (
        <div className="border rounded p-1 bg-white" data-testid={`outer-fill-colors-${row.key}`}>
          <div className="font-semibold">{FILL_MULTI_COLOR_LIST_TITLE}</div>
          {multi.existingColors && (
            <div>시스템 겉감: {multi.existingColors.map((c) => `BOM 행 #${c.bomItemId} ${c.color ?? '(색상 없음)'}`).join(' / ')}</div>
          )}
          {multi.incomingColors && (
            <div>엑셀 겉감: {multi.incomingColors.map((c) => `엑셀 행 #${c.index + 1} ${c.color ?? '(색상 없음)'}`).join(' / ')}</div>
          )}
        </div>
      )}
      {rows.length > 0 && (
        <table className="min-w-full border text-xs" data-testid={`outer-fill-multi-table-${row.key}`}>
          <thead className="bg-gray-100">
            <tr>{FILL_MULTI_ROW_HEADERS.map((h) => <th key={h} className="border px-1 py-0.5 text-left">{h}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.bomItemId} className={r.status === 'fill' ? '' : 'text-gray-500 bg-gray-50'} data-testid={`outer-fill-multi-row-${row.key}-${r.bomItemId}`} data-status={r.status}>
                <td className="border px-1 py-0.5">
                  <span className="font-mono">{r.incomingColor}</span>
                  {r.incomingItemName && <div className="text-gray-500">엑셀 행 #{r.incomingIndex + 1}: {r.incomingItemName}</div>}
                </td>
                <td className="border px-1 py-0.5">BOM 행 #{r.bomItemId} · 색상 <span className="font-mono">{r.existingColor}</span></td>
                <td className="border px-1 py-0.5">{FILL_MULTI_BASIS_LABEL[r.matchBasis]}</td>
                <td className="border px-1 py-0.5">{describePairCheck(r.specCheck, r.consumptionCheck)}</td>
                <td className="border px-1 py-0.5">
                  <div className="font-semibold">{r.status === 'fill' && done ? '채움 완료' : FILL_MULTI_ROW_STATUS_LABEL[r.status]}</div>
                  <MultiRowValue r={r} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function CheckDetail({ row, done }: { row: FillRow; done: boolean }) {
  const check = row.check;
  if (!check) return null;
  if (check.multi) return <MultiDetail row={row} done={done} />;
  if (check.status === 'eligible') {
    const outer = describeIncomingOuterRow(row.style.bomItems, check.outerRowIndex);
    return (
      <div className="space-y-0.5" data-testid={`outer-fill-detail-${row.key}`}>
        {check.sourceComposition ? (
          // PR-266: 서버가 약어를 풀었으면 "엑셀 원문 → 채울 값(풀이)" 을 둘 다 보여 준다.
          <>
            <Value label="엑셀 원문" value={check.sourceComposition} />
            <Value label={done ? '→ 채운 값(풀이)' : '→ 채울 값(풀이)'} value={check.incomingComposition ?? ''} />
          </>
        ) : (
          <Value label={done ? '채운 값' : '채울 값'} value={check.incomingComposition ?? ''} />
        )}
        {needsAbbreviationNotice(check.incomingComposition) && <div className="text-amber-700">{ABBREVIATION_NOTICE}</div>}
        <div>대상: 기존 겉감 행(BOM 행 #{check.targetBomItemId})</div>
        {outer && <div>{outer}</div>}
        {check.info && <div className="text-gray-500">{describeEvidence(check.info)}</div>}
      </div>
    );
  }
  return (
    <div className="space-y-0.5" data-testid={`outer-fill-detail-${row.key}`}>
      {check.status === 'conflict' && check.existingComposition && <Value label="기존 값" value={check.existingComposition} />}
      {check.status === 'conflict' && check.incomingComposition && <Value label="엑셀 값" value={check.incomingComposition} />}
      {check.status === 'alreadyFilled' && check.existingComposition && <Value label="저장된 값" value={check.existingComposition} />}
      {check.status === 'mismatch' ? (
        <>
          {check.info && describeMismatch(check.info).map((line) => <div key={line}>{line}</div>)}
          {check.info && <div className="text-gray-500">{describeEvidence(check.info)}</div>}
          <div className="text-gray-500">같은 스타일의 파일이라도 규격·요척 표기가 다르면 이렇게 나올 수 있습니다.</div>
        </>
      ) : check.status === 'unrecognized' && check.sourceComposition ? (
        <>
          <div className="whitespace-pre-wrap">{unrecognizedMessage(check.sourceComposition)}</div>
          {describeExpansionDetail(check.expansionDetail) && <div className="text-gray-500">사유: {describeExpansionDetail(check.expansionDetail)}</div>}
        </>
      ) : (
        <div>{(check.reason && FILL_REASON_TEXT[check.reason]) || ''}</div>
      )}
    </div>
  );
}

// PR-265: "겉감 혼용률 일괄 채우기" 구역(표시 컴포넌트). 점검·실행 결과는 화면 상태(메모리)에만 있다.
export function OuterFabricCompositionFillView(p: FillViewProps) {
  const busy = p.checking || p.running;
  const anyChecked = p.rows.some((r) => r.check);
  const targets = runnableTargets(p.rows, p.selected, p.doneKeys);
  const selectedCount = targets.length;
  return (
    <div className="border border-teal-200 rounded p-3 space-y-3 bg-teal-50/40" data-testid="outer-fill">
      <h4 className="font-semibold text-gray-800">{FILL_TITLE}</h4>
      <p className="text-sm text-gray-700" data-testid="outer-fill-intro">{FILL_INTRO_TEXT}</p>
      <p className="text-sm text-gray-700" data-testid="outer-fill-multi-intro">{FILL_MULTI_INTRO_NOTE}</p>
      <p className="text-xs text-gray-600" data-testid="outer-fill-equivalence">{EQUIVALENCE_NOTE}</p>
      {p.uncheckedCount > 0 && (
        <div className="p-2 bg-amber-50 border border-amber-300 text-amber-800 text-sm rounded" data-testid="outer-fill-unchecked">{uncheckedNotice(p.uncheckedCount)}</div>
      )}

      {p.rows.length > 0 && (
        <div className="flex flex-wrap gap-2 items-center">
          <button type="button" onClick={p.onCheck} disabled={busy} className="px-3 py-1.5 text-sm rounded border border-teal-600 text-teal-800 disabled:opacity-50" data-testid="outer-fill-check">
            {p.checking && p.checkProgress ? `점검 중... (${p.checkProgress.done}/${p.checkProgress.total})` : '겉감 혼용률 점검'}
          </button>
          {anyChecked && (
            <>
              <button type="button" onClick={p.onSelectAll} disabled={busy} className="px-3 py-1.5 text-sm rounded border disabled:opacity-50">채울 수 있음 전체 선택</button>
              <button type="button" onClick={p.onClear} disabled={busy} className="px-3 py-1.5 text-sm rounded border disabled:opacity-50">선택 해제</button>
              <button
                type="button"
                onClick={p.onAsk}
                disabled={busy || selectedCount === 0}
                className="px-3 py-1.5 text-sm rounded bg-teal-600 text-white disabled:opacity-50"
                data-testid="outer-fill-run"
              >
                {p.running && p.runProgress ? `채우는 중... (${p.runProgress.done}/${p.runProgress.total})` : `선택한 스타일의 겉감 혼용률 채우기${selectedCount > 0 ? ` (${selectedCount})` : ''}`}
              </button>
            </>
          )}
        </div>
      )}

      {anyChecked && <p className="text-xs text-amber-800 font-medium" data-testid="outer-fill-first-hint">{FILL_FIRST_TIME_HINT}</p>}

      {p.confirming && !busy && selectedCount > 0 && (
        <div className="border border-amber-300 bg-amber-50 rounded p-3 space-y-2" data-testid="outer-fill-confirm">
          <p className="text-sm">{buildFillConfirmMessage(selectedCount)}</p>
          {targets.some((r) => r.check?.multi) && <p className="text-sm font-medium" data-testid="outer-fill-multi-confirm-note">{FILL_MULTI_CONFIRM_NOTE}</p>}
          <details className="text-xs text-gray-700">
            <summary className="cursor-pointer">채울 스타일과 값 ({selectedCount})</summary>
            <ul className="list-disc pl-5 mt-1">
              {targets.map((r) => (
                <li key={r.key}>
                  <span className="font-mono">{r.styleNo}</span>
                  {r.check?.multi ? (
                    <ul className="list-disc pl-5" data-testid={`outer-fill-confirm-lines-${r.key}`}>
                      {(r.check.multi.rows ?? []).filter((m) => m.status === 'fill').map((m) => (
                        <li key={m.bomItemId}>
                          {m.incomingColor} → BOM 행 #{m.bomItemId}({m.existingColor}) → <span className="font-mono whitespace-pre-wrap">{m.incomingComposition}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <> → <span className="font-mono whitespace-pre-wrap">{r.check?.incomingComposition}</span></>
                  )}
                  {r.check?.sourceComposition && <span className="text-gray-500"> (엑셀 원문: <span className="font-mono whitespace-pre-wrap">{r.check.sourceComposition}</span>)</span>}
                </li>
              ))}
            </ul>
          </details>
          <div className="flex gap-2">
            <button type="button" onClick={p.onConfirm} className="px-3 py-1.5 text-sm rounded bg-teal-600 text-white">계속</button>
            <button type="button" onClick={p.onCancelConfirm} className="px-3 py-1.5 text-sm rounded border">취소</button>
          </div>
        </div>
      )}

      {p.abort && <div className="p-2 bg-red-50 border border-red-300 text-red-700 text-sm rounded" data-testid="outer-fill-aborted">{FILL_ABORT_NOTICE[p.abort]}</div>}

      {p.summary && (
        <div className="space-y-1" data-testid="outer-fill-summary">
          <div className="text-sm font-semibold text-gray-800">{formatFillSummary(p.doneKeys.size, p.summary)}</div>
          {p.doneKeys.size > 0 && <div className="text-xs text-green-800">{FILL_DONE_HINT}</div>}
        </div>
      )}

      {anyChecked && (
        <div className="overflow-x-auto">
          <table className="min-w-full border text-sm" data-testid="outer-fill-table">
            <thead className="bg-gray-100">
              <tr>
                <th className="border px-2 py-1" />
                <th className="border px-2 py-1 text-left">스타일</th>
                <th className="border px-2 py-1 text-left">상태</th>
                <th className="border px-2 py-1 text-left">값·사유</th>
                <th className="border px-2 py-1 text-left">실행 결과</th>
                <th className="border px-2 py-1" />
              </tr>
            </thead>
            <tbody>
              {p.rows.map((r) => {
                const done = p.doneKeys.has(r.key);
                const result = p.runResults.get(r.key);
                const check = r.check;
                const canSelect = isSelectable(r, p.doneKeys, r.key);
                return (
                  <tr key={r.key} data-testid={`outer-fill-row-${r.key}`}>
                    <td className="border px-2 py-1 text-center">
                      <input type="checkbox" checked={canSelect && p.selected.has(r.key)} disabled={busy || !canSelect} onChange={() => p.onToggle(r.key)} aria-label={`${r.styleNo} 선택`} />
                    </td>
                    <td className="border px-2 py-1 font-mono">{r.styleNo}</td>
                    <td className="border px-2 py-1">
                      {/* 채운 직후에는 "채움 완료". 다시 점검해 새 상태를 받으면 그 상태를 보여 준다(재전송 차단은 doneKeys 로 유지). */}
                      {done && (!check || check.status === 'eligible') ? (
                        <span className="text-xs px-2 py-0.5 rounded font-semibold bg-green-600 text-white" data-testid={`outer-fill-badge-${r.key}`}>채움 완료</span>
                      ) : check ? (
                        <span className={`text-xs px-2 py-0.5 rounded font-semibold ${FILL_BADGE_CLASS[check.status]}`} data-testid={`outer-fill-badge-${r.key}`}>{check.status === 'eligible' && check.multi?.fillCount ? buildMultiEligibleLabel(check.multi.fillCount) : FILL_STATUS_LABEL[check.status]}</span>
                      ) : (
                        <span className="text-xs text-gray-400">점검 전</span>
                      )}
                    </td>
                    <td className="border px-2 py-1 text-xs text-gray-700"><CheckDetail row={r} done={done} /></td>
                    <td className="border px-2 py-1 text-xs text-gray-700">
                      {result ? <div data-testid={`outer-fill-result-${r.key}`}>{describeFillRun(result)}</div> : '-'}
                    </td>
                    <td className="border px-2 py-1 text-center whitespace-nowrap">
                      {check?.status === 'needsCheck' && check.reason !== 'DUPLICATE' && !done && (
                        <button type="button" disabled={busy} onClick={() => p.onRecheck(r.key)} className="px-2 py-0.5 text-xs rounded border border-red-400 text-red-700 disabled:opacity-50">다시 점검</button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// PR-265: 컨테이너 — 업로드 목록(parsedStyles)과 등록 여부(existsMap)를 받아 점검·순차 실행을 수행한다. 점검·실행 결과는 이 컴포넌트의 메모리 상태뿐이다.
export function OuterFabricCompositionFillPanel({ styles, existsMap, existsCheckFailed = [] }: {
  styles: ParsedStyleResult[];
  existsMap: Record<string, boolean>;
  existsCheckFailed?: string[];
}) {
  const { checkable, duplicates } = useMemo(() => buildSupplementRows(styles, existsMap), [styles, existsMap]);
  // 점검 결과는 "점검에 쓴 업로드 행 객체"와 함께 둔다 — 목록이 바뀌면(다른 파일 등) 옛 값이 새 파일의 행에 붙어 보이지 않게 버린다.
  const [checks, setChecks] = useState<Map<string, { state: FillCheckState; source: ParsedStyleResult }>>(new Map());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [doneKeys, setDoneKeys] = useState<Set<string>>(new Set());
  const [runResults, setRunResults] = useState<Map<string, FillRunResult>>(new Map());
  const [checking, setChecking] = useState(false);
  const [checkProgress, setCheckProgress] = useState<{ done: number; total: number } | null>(null);
  const [running, setRunning] = useState(false);
  const [runProgress, setRunProgress] = useState<{ done: number; total: number } | null>(null);
  const [summary, setSummary] = useState<FillRunSummary | null>(null);
  const [abort, setAbort] = useState<FillAbortReason | null>(null);
  const [confirming, setConfirming] = useState(false);
  const busyRef = useRef(false); // 더블클릭·겹친 실행 방지(상태 갱신보다 먼저 막는다)

  const rows: FillRow[] = useMemo(
    () => [
      ...checkable.map((r) => {
        const saved = checks.get(r.key);
        return { key: r.key, styleNo: r.styleNo, style: r.style, check: saved && saved.source === r.style ? saved.state : undefined };
      }),
      // 같은 번호의 시트가 둘 이상 — 점검하지 않고 전부 "확인 필요(중복)".
      ...duplicates.map((r, i) => ({ key: `${r.key}#${i}`, styleNo: r.styleNo, style: r.style, check: { status: 'needsCheck' as const, reason: 'DUPLICATE' } })),
    ],
    [checkable, duplicates, checks],
  );
  const uncheckedCount = new Set(existsCheckFailed.filter((s) => existsMap[s] !== true && styles.some((x) => x.styleNo === s))).size;
  if (rows.length === 0 && uncheckedCount === 0) return null;

  const payload = (row: FillRow) => ({ styleNo: row.styleNo, bomItems: row.style.bomItems ?? [] });
  const unselect = (key: string) => setSelected((prev) => { const n = new Set(prev); n.delete(key); return n; });

  const checkRows = async (targets: FillRow[], withProgress: boolean) => {
    if (withProgress) setCheckProgress({ done: 0, total: targets.length });
    const { states, authExpired } = await runFillChecks(
      targets,
      (row) => checkOuterFabricCompositionFill(payload(row)),
      withProgress ? (done, total) => setCheckProgress({ done, total }) : undefined,
    );
    setChecks((prev) => {
      const next = new Map(prev);
      for (const t of targets) next.set(t.key, { state: states.get(t.key)!, source: t.style });
      return next;
    });
    if (authExpired) setAbort('authExpired');
  };

  const handleCheck = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setChecking(true);
    setSummary(null);
    setAbort(null);
    setConfirming(false);
    setSelected(new Set()); // 다시 점검하면 선택은 항상 비어 있는 상태에서 시작한다(기본 선택 없음)
    setRunResults(new Map());
    try {
      await checkRows(rows.filter((r) => r.check?.reason !== 'DUPLICATE'), true);
    } finally {
      setChecking(false);
      setCheckProgress(null);
      busyRef.current = false;
    }
  };

  const handleRecheck = async (key: string) => {
    if (busyRef.current) return;
    const row = rows.find((r) => r.key === key);
    if (!row || row.check?.reason === 'DUPLICATE') return;
    busyRef.current = true;
    setChecking(true);
    setConfirming(false);
    unselect(key);
    setRunResults((prev) => { const n = new Map(prev); n.delete(key); return n; });
    try {
      await checkRows([row], false);
    } finally {
      setChecking(false);
      busyRef.current = false;
    }
  };

  // 순차 실행 — 서버 응답만 신뢰한다(서버가 트랜잭션 안에서 다시 판정).
  const handleConfirm = async () => {
    const targets = runnableTargets(rows, selected, doneKeys);
    if (targets.length === 0 || busyRef.current) return;
    busyRef.current = true;
    setRunning(true);
    setConfirming(false);
    setAbort(null);
    setSummary(null);
    setRunProgress({ done: 0, total: targets.length });
    try {
      const { outcomes, abort: stopped } = await runFillQueue(
        targets,
        (row) => runOuterFabricCompositionFill(payload(row)),
        (done, total, { row, result }) => {
          setRunProgress({ done, total });
          setRunResults((prev) => new Map(prev).set(row.key, result));
          if (result.kind === 'filled') setDoneKeys((prev) => new Set(prev).add(row.key));
          const next = checkStateFromFillRun(result);
          if (next) setChecks((prev) => new Map(prev).set(row.key, { state: next, source: row.style }));
          if (result.kind !== 'notRun') unselect(row.key);
        },
        undefined,
        (row) => row.check?.multi?.fillCount, // PR-270: 다중 줄 스타일은 점검 때의 채울 줄 수와 같을 때만 성공으로 센다
      );
      setSummary(summarizeFillRun(outcomes.map((o) => o.result)));
      setAbort(stopped);
    } finally {
      setRunning(false);
      setRunProgress(null);
      busyRef.current = false;
    }
  };

  return (
    <OuterFabricCompositionFillView
      rows={rows}
      uncheckedCount={uncheckedCount}
      checking={checking}
      checkProgress={checkProgress}
      running={running}
      runProgress={runProgress}
      selected={selected}
      doneKeys={doneKeys}
      runResults={runResults}
      summary={summary}
      abort={abort}
      confirming={confirming}
      onCheck={handleCheck}
      onRecheck={handleRecheck}
      onToggle={(key) => setSelected((prev) => toggleSelection(prev, rows, doneKeys, key))}
      onSelectAll={() => setSelected(selectAllEligible(rows, doneKeys))}
      onClear={() => setSelected(new Set())}
      onAsk={() => setConfirming(true)}
      onConfirm={handleConfirm}
      onCancelConfirm={() => setConfirming(false)}
    />
  );
}
