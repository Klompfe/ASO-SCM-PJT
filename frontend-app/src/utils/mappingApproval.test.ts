import { describe, expect, it } from 'vitest';
import {
  APPROVE_LABEL,
  BADGE_ALREADY_REGISTERED,
  BADGE_PARSE_FAILED,
  BADGE_PENDING,
  BADGE_APPROVAL_FAILED,
  REAPPROVE_LABEL,
  REAPPROVE_NOTICE_POINTS,
  REAPPROVE_NOTICE_TITLE,
  selectBulkApproveTargets,
  selectFailedOnlyTargets,
} from './mappingApproval';

describe('재승인 안내 문구 (PR-130)', () => {
  const all = [REAPPROVE_NOTICE_TITLE, ...REAPPROVE_NOTICE_POINTS].join('\n');

  it('오래된(PR-098 이전) 설명이 남아 있지 않다', () => {
    expect(all).not.toContain('덮어쓰기 로직은 아직 구현되지 않음');
    expect(all).not.toContain('추가로 쌓이며');
    expect(all).not.toContain('자동으로 정리되지 않습니다');
  });

  it('실제 동작(병합)을 설명한다: 자재 행이 있으면 비교 화면, 기존 자재를 자동으로 지우거나 덮어쓰지 않음 (PR-275)', () => {
    expect(REAPPROVE_NOTICE_TITLE).toContain('병합');
    expect(REAPPROVE_NOTICE_TITLE).toContain('기존 자재를 자동으로 지우거나 덮어쓰지 않습니다');
    expect(all).toContain('"기존 자재명세와 비교" 화면이 열립니다');
    expect(all).toContain('"적용"을 눌러야만 저장됩니다');
    expect(all).toContain('자재 행이 하나도 없는 스타일: 비교 없이 바로 저장');
  });

  it('PR-275: 사실과 다른 옛 문장(중복이 쌓이지 않는다, 스타일 정보가 항상 갱신된다)이 더 이상 없다', () => {
    expect(all).not.toContain('중복으로 쌓이지도 않습니다');
    expect(all).not.toContain('새로 나온 자재만 추가됩니다');
    expect(all).not.toContain('이 화면은 그 차이를 알려주지 않으므로');
    // 자재 행이 있으면 총 생산수량·선적일은 바뀌지 않는다는 것을 분명히 한다.
    expect(all).toContain('총 생산수량·선적일 등 스타일 정보는 바뀌지 않습니다');
  });

  it('PR-275: 이름이 달라 새 행으로 나온 자재를 추가하면 같은 자재가 두 번 들어갈 수 있다고 알린다', () => {
    expect(all).toContain('같은 자재가 두 번 들어갈 수 있으니');
  });

  it('스타일 정보는 "값이 있는 항목만 갱신, 빈 항목은 기존 유지, 공장은 예외"라고 정확히 쓴다(기존 값이 무조건 유지된다고 쓰지 않는다)', () => {
    expect(all).toContain('값이 있는 항목만 새 값으로 갱신');
    expect(all).toContain('비어 있는 항목은 기존 값이 유지');
    expect(all).toContain('공장은 기존 값이 이미 있으면 바뀌지 않습니다');
  });

  it('PR-252: 바이어 등 나머지 오더개요 항목은 "비어 있을 때만 채움, 다르면 기존 유지 + 알림"이라고 쓰고, 바이어가 새 값으로 갱신된다고 쓰지 않는다', () => {
    expect(all).toContain('나머지 오더개요 항목은 기존 값이 비어 있을 때만 채우고');
    expect(all).toContain('기존과 다르면 기존 값을 유지');
    expect(all).not.toContain('총 생산수량·바이어·선적일');
  });

  it('PR-275: 요척 차이는 비교 화면에서 행마다 고른다(자동 반영 없음) — 실제로 없는 화면을 약속하지 않는다', () => {
    expect(all).toContain('새 행·기존에만 있는 행을 어떻게 할지는 행마다 고르고');
    expect(all).not.toContain('검토 목록'); // 실제로 없는 화면을 약속하지 않는다
  });
});

describe('버튼/배지 문구 (PR-130)', () => {
  it('재승인 버튼은 실제 동작인 "병합"이고 "덮어쓰기"가 아니다', () => {
    expect(REAPPROVE_LABEL).toBe('재승인(병합)');
    expect(REAPPROVE_LABEL).not.toContain('덮어쓰기');
    expect(APPROVE_LABEL).toBe('저장 및 승인');
  });

  it('배지 문구는 그대로다', () => {
    expect(BADGE_PENDING).toBe('확인 대기');
    expect(BADGE_ALREADY_REGISTERED).toBe('이미 등록됨');
    expect(BADGE_PARSE_FAILED).toBe('파싱 실패');
    expect(BADGE_APPROVAL_FAILED).toBe('승인 실패');
  });
});

// PR-237: "실패한 스타일만 다시 일괄 승인" — 실패로 기록된 것만 골라 기존 일괄승인
// 자격(selectBulkApproveTargets)으로 다시 거른다.
describe('selectFailedOnlyTargets (PR-237)', () => {
  const styles = [
    { sheetName: 'S1', styleNo: 'FAIL-1' },
    { sheetName: 'S2', styleNo: 'OK-1' },
    { sheetName: 'S3', styleNo: 'FAIL-2' },
    { sheetName: 'S4', styleNo: 'FAIL-EXIST' },
  ];
  const failuresBySheet = { S1: { kind: 'unknown', message: 'x' }, S3: { kind: 'network', message: 'y' }, S4: { kind: 'unknown', message: 'z' } };

  it('실패로 기록된 스타일만 고른다(성공했던 S2는 제외)', () => {
    const targets = selectFailedOnlyTargets(styles, {}, failuresBySheet);
    expect(targets.map((s) => s.styleNo).sort()).toEqual(['FAIL-1', 'FAIL-2', 'FAIL-EXIST']);
  });

  it('그 사이 다른 경로로 이미 등록된 스타일은 제외된다(개별 재승인 대상)', () => {
    const targets = selectFailedOnlyTargets(styles, { 'FAIL-EXIST': true }, failuresBySheet);
    expect(targets.map((s) => s.styleNo).sort()).toEqual(['FAIL-1', 'FAIL-2']);
  });

  it('실패가 하나도 없으면 빈 배열', () => {
    expect(selectFailedOnlyTargets(styles, {}, {})).toEqual([]);
  });
});

describe('selectBulkApproveTargets — 일괄승인은 신규 스타일만(동작 변경 없음, PR-130)', () => {
  const styles = [
    { styleNo: 'NEW-1' },
    { styleNo: 'EXIST-1' },
    { styleNo: 'BROKEN-1', parseError: '시트 형식 오류' },
    { styleNo: undefined },
    { styleNo: 'NEW-2' },
    { styleNo: '' },
  ];

  it('이미 등록된 스타일, 파싱 실패, styleNo 없음은 제외하고 신규만 남긴다', () => {
    const targets = selectBulkApproveTargets(styles, { 'NEW-1': false, 'EXIST-1': true, 'BROKEN-1': false, 'NEW-2': false });
    expect(targets.map((s) => s.styleNo)).toEqual(['NEW-1', 'NEW-2']);
  });

  it('existsMap에 없는(확인 실패 등) styleNo는 신규로 본다 — 기존 동작 그대로', () => {
    expect(selectBulkApproveTargets([{ styleNo: 'X' }], {}).map((s) => s.styleNo)).toEqual(['X']);
  });

  it('전부 이미 등록됐으면 대상이 0건이다(화면이 "일괄 승인할 대상이 없습니다"를 띄우는 경우)', () => {
    expect(selectBulkApproveTargets([{ styleNo: 'A' }, { styleNo: 'B' }], { A: true, B: true })).toEqual([]);
  });

  it('병합이 안전하더라도 이미 등록된 스타일을 일괄승인에 포함시키지 않는다(개별 검토 후 재승인)', () => {
    const targets = selectBulkApproveTargets([{ styleNo: 'EXIST' }], { EXIST: true });
    expect(targets).toHaveLength(0);
  });

  it('입력 순서를 유지하고 원본 객체를 그대로 돌려준다', () => {
    const a = { styleNo: 'A', overview: { factory: 'F' } };
    const b = { styleNo: 'B' };
    const targets = selectBulkApproveTargets([a, b], {});
    expect(targets[0]).toBe(a);
    expect(targets[1]).toBe(b);
  });
});
