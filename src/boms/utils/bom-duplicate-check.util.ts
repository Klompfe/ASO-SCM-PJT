import { normalizeColorForMatch } from '../../work-orders/utils/material-requirements.util';

// PR-271: 활성 BOM 안의 "행 중복" 계산(순수 함수, 읽기 전용).
//  - 정규화: 구분·색상·규격은 기존 normalizeColorForMatch(앞뒤 공백 제거·연속 공백 1칸·대소문자 무시), 요척은 숫자 비교.
//  - 색상·규격의 'N/A' 는 "빈 값"의 저장 관례라 빈 값과 같게 본다.
//  - EXACT: (구분, materialId, 색상, 규격, 요척)이 같은 행 2개 이상.
//  - LOOSE: (구분, 색상, 규격, 요척)이 같고 materialId 가 2종류 이상. "중복 확정"이 아니라 의심이다.
//    색상·규격·요척(0 포함)이 모두 빈 행은 LOOSE 후보에서 뺀다(skippedEmptyKeyRows).
//  - 여분 행: EXACT 는 그룹마다 (행 수 - 1). LOOSE 는 EXACT 에 속하지 않은 행만 센다. 그룹에 EXACT 행이 있으면
//    남길 1행은 그쪽에 있다고 보아 나머지 행 전부를, 없으면 (행 수 - 1)을 센다(행 순서와 무관).

export interface DuplicateCheckRow {
  id: number;
  materialId: number | null;
  category: string | null;
  colorCode: string | null;
  spec: string | null;
  consumption: unknown;
}

export type DuplicateKind = 'EXACT' | 'LOOSE';

export interface DuplicateGroup<T extends DuplicateCheckRow> {
  kind: DuplicateKind;
  key: { category: string; colorCode: string; spec: string; consumption: number };
  rows: T[];
}

export interface DuplicateAnalysis<T extends DuplicateCheckRow> {
  groups: DuplicateGroup<T>[];
  exactDuplicateExtraRows: number;
  looseDuplicateExtraRows: number;
  skippedEmptyKeyRows: number;
}

const blankToEmpty = (v: string | null | undefined): string => {
  const n = normalizeColorForMatch(v);
  return n === 'N/A' ? '' : n;
};

function keyOf(row: DuplicateCheckRow) {
  const n = Number(row.consumption);
  return {
    category: normalizeColorForMatch(row.category),
    colorCode: blankToEmpty(row.colorCode),
    spec: blankToEmpty(row.spec),
    consumption: Number.isFinite(n) ? n : 0,
  };
}

function groupBy<T>(rows: T[], keyFn: (row: T) => string): T[][] {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const key = keyFn(row);
    const list = map.get(key);
    if (list) list.push(row);
    else map.set(key, [row]);
  }
  return [...map.values()];
}

export function analyzeBomDuplicates<T extends DuplicateCheckRow>(input: T[]): DuplicateAnalysis<T> {
  const rows = [...input].sort((a, b) => a.id - b.id);
  const groups: DuplicateGroup<T>[] = [];
  const exactIds = new Set<number>();
  let exactDuplicateExtraRows = 0;
  let looseDuplicateExtraRows = 0;

  const exactKey = (r: T) => {
    const k = keyOf(r);
    return JSON.stringify([k.category, r.materialId, k.colorCode, k.spec, k.consumption]);
  };
  for (const members of groupBy(rows, exactKey)) {
    if (members.length < 2) continue;
    groups.push({ kind: 'EXACT', key: keyOf(members[0]), rows: members });
    exactDuplicateExtraRows += members.length - 1;
    for (const m of members) exactIds.add(m.id);
  }

  const isEmptyKey = (r: T) => {
    const k = keyOf(r);
    return k.colorCode === '' && k.spec === '' && k.consumption === 0;
  };
  const candidates = rows.filter((r) => !isEmptyKey(r));
  const looseKey = (r: T) => {
    const k = keyOf(r);
    return JSON.stringify([k.category, k.colorCode, k.spec, k.consumption]);
  };
  for (const members of groupBy(candidates, looseKey)) {
    if (new Set(members.map((m) => m.materialId)).size < 2) continue;
    groups.push({ kind: 'LOOSE', key: keyOf(members[0]), rows: members });
    const outsideExact = members.filter((m) => !exactIds.has(m.id)).length;
    looseDuplicateExtraRows += outsideExact === members.length ? outsideExact - 1 : outsideExact;
  }

  return {
    groups,
    exactDuplicateExtraRows,
    looseDuplicateExtraRows,
    skippedEmptyKeyRows: rows.length - candidates.length,
  };
}
