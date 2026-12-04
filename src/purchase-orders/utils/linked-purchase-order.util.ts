import { FindOperator, Not } from 'typeorm';
import { PurchaseOrderStatus } from '../entities/purchase-order.entity';

// PR-235 의 "연결된 BOM 행" 판정(PR-272 에서 공용으로 옮김): 같은 스타일 + 같은 자재의 발주 중
// 취소(CANCELLED)가 아닌 것. 입고는 발주의 상태 전이(RECEIVED)라 포함되고, 선적·통관은 발주를
// 거쳐서만 연결된다. 스타일 미연결 발주(styleNo 없음)는 세지 않는다.
export function linkedPurchaseOrderWhere(styleNo: string, itemId: number | FindOperator<number>) {
  return { styleNo, itemId, status: Not(PurchaseOrderStatus.CANCELLED) };
}
