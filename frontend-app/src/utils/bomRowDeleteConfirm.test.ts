import { describe, expect, it } from 'vitest';
import { bomRowDeleteConfirmMessage } from './bomRowDeleteConfirm';
import { getErrorMessage } from './errorMessage';

describe('BOM 행 삭제 문구 (PR-272)', () => {
  it('확인창에 함께 사라지는 값 안내가 있고 기존 문장은 그대로다', () => {
    expect(bomRowDeleteConfirmMessage('합성자재')).toBe(
      '"합성자재" 행을 이 스타일 자재명세에서 삭제합니다.\n' +
        '이 스타일 BOM에서만 빠집니다. 자재 마스터와 기존 발주는 그대로입니다.\n' +
        '수동 필요수량·단가·혼용률·HS코드는 함께 사라지며 되돌릴 수 없습니다.\n계속하시겠습니까?',
    );
  });

  it('서버의 거부 응답(400)은 일반 문구로 뭉개지지 않고 서버 메시지가 보인다', () => {
    const message = '발주·입고·선적이 연결된 행은 삭제할 수 없습니다 — 이 스타일에 이 자재의 발주(취소 제외) 1건이 있습니다.';
    const err = { response: { data: { statusCode: 400, message: { statusCode: 400, error: 'Bad Request', message } } } };
    expect(getErrorMessage(err, '삭제에 실패했습니다.')).toBe(message);
  });
});
