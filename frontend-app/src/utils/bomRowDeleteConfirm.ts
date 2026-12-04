// PR-197 의 행 삭제 확인창 문구. PR-272 에서 "함께 사라지는 값" 한 줄을 더했다.
export const bomRowDeleteConfirmMessage = (materialName: string): string =>
  `"${materialName}" 행을 이 스타일 자재명세에서 삭제합니다.\n` +
  '이 스타일 BOM에서만 빠집니다. 자재 마스터와 기존 발주는 그대로입니다.\n' +
  '수동 필요수량·단가·혼용률·HS코드는 함께 사라지며 되돌릴 수 없습니다.\n계속하시겠습니까?';
