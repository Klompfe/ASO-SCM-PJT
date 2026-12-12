// PR-130: 엑셀 작업지시서 업로드 → 스타일 미리보기/승인 화면의 문구와 일괄승인 대상 선정.
// 문구는 mapping-commit.service.ts의 실제 commit() 동작(PR-098 병합, PR-123 활성 BOM 재사용)을 그대로 설명한다.

export const APPROVE_LABEL = '저장 및 승인';
// "덮어쓰기"가 아니라 병합이다: 기존 자재를 지우거나 갈아엎지 않고, 스타일 정보는 값이 있는 항목만 갱신한다.
export const REAPPROVE_LABEL = '재승인(병합)';

// PR-275: 재승인은 자재 행이 이미 있는지에 따라 두 갈래다(mapping-commit.service.ts diff()/commit()).
// 자재 행이 있으면 비교 화면(bom-diff → 사람이 고른 동작만 bom-reconcile)이고 스타일 정보는 건드리지 않는다.
// 자재 행이 하나도 없으면 비교 없이 commit() 으로 바로 저장하고 스타일 정보를 병합한다.
export const REAPPROVE_NOTICE_TITLE = '이 Style No는 이미 등록되어 있습니다. 재승인하면 기존 데이터에 "병합"됩니다(기존 자재를 자동으로 지우거나 덮어쓰지 않습니다).';

export const REAPPROVE_NOTICE_POINTS: readonly string[] = [
  '자재 행이 이미 있는 스타일: 바로 저장하지 않고 "기존 자재명세와 비교" 화면이 열립니다. 이 경우 자재 행만 비교·반영되며, 총 생산수량·선적일 등 스타일 정보는 바뀌지 않습니다. 새 행·기존에만 있는 행을 어떻게 할지는 행마다 고르고, "적용"을 눌러야만 저장됩니다.',
  '엑셀과 기존 자재명세의 자재명이 서로 달라 짝이 지어지지 않으면 엑셀 행이 "새 행"으로 나옵니다. 이런 행을 "추가"하면 같은 자재가 두 번 들어갈 수 있으니, 비교 화면의 안내를 확인하세요.',
  '자재 행이 하나도 없는 스타일: 비교 없이 바로 저장되고 엑셀의 자재 행이 새로 추가됩니다. 스타일 정보(총 생산수량·선적일)는 이번 파일에 값이 있는 항목만 새 값으로 갱신되고, 비어 있는 항목은 기존 값이 유지됩니다. 바이어 등 나머지 오더개요 항목은 기존 값이 비어 있을 때만 채우고, 기존과 다르면 기존 값을 유지하며 결과에 알려 드립니다. 단, 공장은 기존 값이 이미 있으면 바뀌지 않습니다.',
];

// 목록 배지 문구
export const BADGE_PENDING = '확인 대기';
export const BADGE_ALREADY_REGISTERED = '이미 등록됨';
export const BADGE_PARSE_FAILED = '파싱 실패';
// PR-237: 승인(일괄/개별)이 실패한 스타일은 목록에서 사라지지 않고 이 배지 + 이유를
// 보여준다(사라져서 원본을 다시 올려야 했던 문제를 막는다).
export const BADGE_APPROVAL_FAILED = '승인 실패';

interface StyleLike {
  styleNo?: string | null;
  parseError?: string | null;
}

// 일괄승인 대상: 파싱에 성공했고 styleNo가 있으며 "아직 등록되지 않은(신규)" 스타일만.
// 재승인이 병합이라 자재가 중복으로 쌓이지는 않지만, 여러 스타일을 개별 확인 없이 한 번에 승인하면 이미 등록된 스타일의
// 스타일 정보가 이번 파일 값으로 갱신될 수 있다(잘못된 파일이면 그대로 반영). 그래서 이미 등록된 스타일은 일괄승인에서 계속 제외하고,
// 목록에서 한 줄씩 열어 내용을 확인한 뒤 개별로 재승인하게 한다.
export function selectBulkApproveTargets<T extends StyleLike>(styles: T[], existsMap: Record<string, boolean>): (T & { styleNo: string })[] {
  return styles.filter((s): s is T & { styleNo: string } => !!s.styleNo && !s.parseError && !existsMap[s.styleNo]);
}

interface StyleLikeWithSheet extends StyleLike {
  sheetName: string;
}

// PR-237: "실패한 스타일만 다시 일괄 승인" — 이전에 승인 실패로 기록된(failuresBySheet에
// 있는) 스타일만 골라, 기존 일괄승인 자격(selectBulkApproveTargets)으로 다시 거른다 —
// 그 사이 다른 경로로 이미 등록된 스타일은 자동으로 제외된다(재승인은 개별로).
export function selectFailedOnlyTargets<T extends StyleLikeWithSheet>(
  styles: T[],
  existsMap: Record<string, boolean>,
  failuresBySheet: Record<string, unknown>,
): (T & { styleNo: string })[] {
  const failedOnly = styles.filter((s) => !!failuresBySheet[s.sheetName]);
  return selectBulkApproveTargets(failedOnly, existsMap);
}
