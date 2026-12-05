import { useEffect, useState } from 'react';
import {
  getBomDuplicateDetail,
  getBomDuplicateSummary,
  type BomDuplicateDetailResponse,
  type BomDuplicateGroup,
  type BomDuplicateSummaryResponse,
} from '../api/boms.service';

const PAGE_SIZE = 50;
const READ_ONLY_NOTICE = '이 화면은 보기만 합니다. 삭제·수정은 되지 않습니다.';
const LOADING_MESSAGE = '불러오는 중... 서버가 쉬고 있었다면 첫 응답에 50초 정도 걸릴 수 있습니다.';
const KIND_LABEL: Record<BomDuplicateGroup['kind'], { label: string; className: string }> = {
  EXACT: { label: '정확히 같음', className: 'bg-red-100 text-red-800' },
  LOOSE: { label: '자재명만 다름(의심)', className: 'bg-amber-100 text-amber-800' },
};
const TH = 'border px-2 py-1 text-left';
const TD = 'border px-2 py-1';
const NUM = 'border px-2 py-1 text-right';

const show = (v: string) => (v === '' ? '(빈 값)' : v);
export const groupId = (g: BomDuplicateGroup) => `${g.kind}-${g.rows[0]?.id}`;

export interface LoadState<T> {
  loading: boolean;
  error: boolean;
  data: T | null;
}

export function BomDuplicateSummaryView({ state, onOpen, onPage, onReload }: {
  state: LoadState<BomDuplicateSummaryResponse>;
  onOpen: (styleNo: string) => void;
  onPage: (page: number) => void;
  onReload: () => void;
}) {
  const { loading, error, data } = state;
  if (loading) return <div className="text-sm text-gray-500" data-testid="bom-dup-loading">{LOADING_MESSAGE}</div>;
  if (error || !data) {
    return (
      <div className="p-3 bg-red-50 border border-red-300 rounded text-red-700 text-sm" data-testid="bom-dup-error">
        목록을 불러오지 못했습니다.
        <button type="button" className="ml-2 px-2 py-0.5 text-xs rounded border border-red-400 bg-white" onClick={onReload}>다시 조회</button>
      </div>
    );
  }
  const lastPage = Math.max(1, Math.ceil(data.total / data.limit));
  return (
    <div className="space-y-2">
      <p className="text-sm text-gray-700" data-testid="bom-dup-summary-line">
        조회한 스타일 {data.styleCount}개 중 목록 {data.total}개 · 색상·규격·요척이 모두 비어 의심 판정에서 뺀 행 {data.skippedEmptyKeyRows}개
      </p>
      {data.items.length === 0 ? (
        <div className="p-3 bg-gray-50 border border-gray-300 rounded text-sm" data-testid="bom-dup-empty">조건에 맞는 스타일이 없습니다.</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full border text-sm" data-testid="bom-dup-table">
            <thead className="bg-gray-100">
              <tr>
                <th className={TH}>스타일번호</th>
                <th className={TH}>총 행 수</th>
                <th className={TH}>정확 중복 여분 행</th>
                <th className={TH}>의심 중복 여분 행</th>
                <th className={TH}>발주 연결 행</th>
                <th className={TH}>BOM 개수</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((it) => (
                <tr key={it.styleNo}>
                  <td className={TD}>
                    <button type="button" className="font-mono text-blue-700 underline" onClick={() => onOpen(it.styleNo)}>{it.styleNo}</button>
                  </td>
                  <td className={NUM}>{it.totalRows}</td>
                  <td className={NUM}>{it.exactDuplicateExtraRows}</td>
                  <td className={NUM}>{it.looseDuplicateExtraRows}</td>
                  <td className={NUM}>{it.linkedRows}</td>
                  <td className={NUM}>{it.bomCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {(lastPage > 1 || data.page > 1) && (
        <div className="flex items-center gap-2 text-sm">
          <button type="button" className="px-2 py-0.5 border rounded disabled:opacity-40" disabled={data.page <= 1} onClick={() => onPage(data.page - 1)}>이전</button>
          <span>{data.page} / {lastPage} 쪽</span>
          <button type="button" className="px-2 py-0.5 border rounded disabled:opacity-40" disabled={data.page >= lastPage} onClick={() => onPage(data.page + 1)}>다음</button>
        </div>
      )}
    </div>
  );
}

export function BomDuplicateDetailView({ state, closed, onToggle, onBack, onReload }: {
  state: LoadState<BomDuplicateDetailResponse>;
  closed: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onBack: () => void;
  onReload: () => void;
}) {
  const { loading, error, data } = state;
  return (
    <div className="space-y-3">
      <button type="button" className="px-3 py-1 text-sm border rounded" onClick={onBack}>← 목록으로</button>
      {loading && <div className="text-sm text-gray-500" data-testid="bom-dup-loading">{LOADING_MESSAGE}</div>}
      {!loading && (error || !data) && (
        <div className="p-3 bg-red-50 border border-red-300 rounded text-red-700 text-sm" data-testid="bom-dup-error">
          상세를 불러오지 못했습니다.
          <button type="button" className="ml-2 px-2 py-0.5 text-xs rounded border border-red-400 bg-white" onClick={onReload}>다시 조회</button>
        </div>
      )}
      {!loading && !error && data && (
        <>
          <div className="text-sm font-semibold text-gray-800">
            <span className="font-mono">{data.styleNo}</span> · 총 {data.totalRows}행 · 정확 중복 여분 {data.exactDuplicateExtraRows} · 의심 중복 여분 {data.looseDuplicateExtraRows} · 발주 연결 {data.linkedRows}행
          </div>
          {data.inactiveBoms.length > 0 && (
            <div className="p-2 bg-gray-50 border rounded text-sm" data-testid="bom-dup-inactive">
              사용하지 않는 BOM {data.inactiveBoms.length}개(중복 계산에서 제외): {data.inactiveBoms.map((b) => `BOM #${b.bomId} ${b.rowCount}행`).join(', ')}
            </div>
          )}
          {data.groups.length === 0 && (
            <div className="p-3 bg-gray-50 border border-gray-300 rounded text-sm" data-testid="bom-dup-empty">중복 그룹이 없습니다.</div>
          )}
          {data.groups.map((g) => {
            const id = groupId(g);
            const open = !closed.has(id);
            return (
              <div key={id} className="border rounded" data-testid={`bom-dup-group-${id}`}>
                <button type="button" aria-expanded={open} className="w-full flex flex-wrap items-center gap-2 px-3 py-2 text-left text-sm bg-gray-100" onClick={() => onToggle(id)}>
                  <span>{open ? '▼' : '▶'}</span>
                  <span className={`text-xs px-2 py-0.5 rounded font-semibold ${KIND_LABEL[g.kind].className}`}>{KIND_LABEL[g.kind].label}</span>
                  <span>구분 {show(g.key.category)} / 색상 {show(g.key.colorCode)} / 규격 {show(g.key.spec)} / 요척 {g.key.consumption}</span>
                  <span className="font-semibold">{g.rows.length}행</span>
                </button>
                {open && (
                  <div className="overflow-x-auto">
                    <table className="min-w-full text-sm">
                      <thead>
                        <tr>
                          {['행 ID', '구분', '자재명', '자재 ID', '색상', '규격', '요척', '필요수량', '공급업체', '혼용률', '발주'].map((h) => (
                            <th key={h} className={TH}>{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {g.rows.map((r) => (
                          <tr key={r.id}>
                            <td className={TD}>{r.id}</td>
                            <td className={TD}>{r.category}</td>
                            <td className={TD}>{r.materialName || '-'}</td>
                            <td className={TD}>{r.materialId ?? '-'}</td>
                            <td className={TD}>{r.colorCode}</td>
                            <td className={TD}>{r.spec}</td>
                            <td className={NUM}>{r.consumption}</td>
                            <td className={NUM}>{r.requiredQty}</td>
                            <td className={TD}>{r.supplier || '-'}</td>
                            <td className={TD}>{r.hasComposition ? '있음' : '없음'}</td>
                            <td className={TD}>
                              {r.linkedPoCount > 0 ? (
                                <span className="text-xs px-2 py-0.5 rounded bg-blue-100 text-blue-900 font-semibold whitespace-nowrap">발주 {r.linkedPoCount}건 연결(삭제 불가)</span>
                              ) : '-'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })}
        </>
      )}
    </div>
  );
}

// 키가 바뀌면 다시 조회한다. 늦게 도착한 이전 응답은 버리고, 조회 중에는 이전 값을 보이지 않는다.
function useLoad<T>(key: string, load: () => Promise<T>): LoadState<T> {
  const [result, setResult] = useState<{ key: string; error: boolean; data: T | null }>({ key: '', error: false, data: null });
  useEffect(() => {
    let alive = true;
    load().then(
      (data) => { if (alive) setResult({ key, error: false, data }); },
      () => { if (alive) setResult({ key, error: true, data: null }); },
    );
    return () => { alive = false; };
    // load 는 key 에 담긴 값만 사용한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return result.key === key ? { loading: false, error: result.error, data: result.data } : { loading: true, error: false, data: null };
}

function DetailContainer({ styleNo, onBack }: { styleNo: string; onBack: () => void }) {
  const [reload, setReload] = useState(0);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const state = useLoad(JSON.stringify([styleNo, reload]), () => getBomDuplicateDetail(styleNo));
  const toggle = (id: string) => setClosed((prev) => {
    const next = new Set(prev);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  return <BomDuplicateDetailView state={state} closed={closed} onToggle={toggle} onBack={onBack} onReload={() => setReload((n) => n + 1)} />;
}

export function BomDuplicateCheck() {
  const [onlyDuplicated, setOnlyDuplicated] = useState(true);
  const [input, setInput] = useState('');
  const [styleNo, setStyleNo] = useState('');
  const [page, setPage] = useState(1);
  const [reload, setReload] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const state = useLoad(JSON.stringify([onlyDuplicated, styleNo, page, reload]), () =>
    getBomDuplicateSummary({ onlyDuplicated, styleNo: styleNo || undefined, page, limit: PAGE_SIZE }),
  );
  const search = () => { setStyleNo(input.trim()); setPage(1); setReload((n) => n + 1); };

  return (
    <div className="space-y-3">
      <p className="p-2 bg-blue-50 border border-blue-300 rounded text-sm font-semibold text-blue-900">{READ_ONLY_NOTICE}</p>
      {selected !== null ? (
        <DetailContainer styleNo={selected} onBack={() => setSelected(null)} />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <label className="flex items-center gap-1">
              <input type="checkbox" checked={onlyDuplicated} onChange={(e) => { setOnlyDuplicated(e.target.checked); setPage(1); }} />
              중복 있는 스타일만 보기
            </label>
            <input className="border rounded px-2 py-1 w-64" placeholder="스타일번호 검색" maxLength={100} value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') search(); }} />
            <button type="button" className="px-3 py-1 border rounded" onClick={search}>검색</button>
          </div>
          <BomDuplicateSummaryView state={state} onOpen={setSelected} onPage={setPage} onReload={() => setReload((n) => n + 1)} />
        </>
      )}
    </div>
  );
}
