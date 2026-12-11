import { EntityManager, In, MoreThan, Not } from 'typeorm';
import { PurchaseOrder, PurchaseOrderStatus } from '../entities/purchase-order.entity';
import { PackingReceipt } from '../entities/packing-receipt.entity';
import { CashVoucher } from '../../cash-vouchers/entities/cash-voucher.entity';
import { Receiving } from '../../transaction/entities/transaction.entities';
import { WorkOrder } from '../../work-orders/entities/work-order.entity';
import { Inventory } from '../../inventories/entities/inventory.entity';
import { BomItem } from '../../boms/entities/bom-item.entity';
import { ExportShipmentLine } from '../../export-shipments/entities/export-shipment-line.entity';
import { ImportShipment } from '../../import-shipments/entities/import-shipment.entity';

// PR-274: 발주·자재·스타일 삭제 전 연결 확인. 전부 조회만 한다(쓰기 없음).
// BOM 행 보호(linked-purchase-order.util.ts, PR-235/272/273)와는 조건이 달라 따로 둔다.

export interface DeleteBlocker {
  kind:
    | 'PACKING_RECEIPT'
    | 'CASH_VOUCHER'
    | 'LEGACY_RECEIVING'
    | 'ACTIVE_PURCHASE_ORDER'
    | 'WORK_ORDER'
    | 'STOCK'
    | 'BOM_ROW'
    | 'CANCELLED_PURCHASE_ORDER_RECORD'
    | 'EXPORT_SHIPMENT_LINE'
    | 'IMPORT_SHIPMENT';
  count: number;
  message: string;
}

export interface ItemDeletePreview {
  canDelete: boolean;
  blockers: DeleteBlocker[];
  cancelledPurchaseOrderCount: number;
}

// 발주에 매달린 기록 3종. 포장내역은 DB 연쇄로 조용히 지워지고, 전표·옛 입고 기록은 FK 때문에 삭제가 500 으로 실패한다.
async function countPurchaseOrderRecords(manager: EntityManager, purchaseOrderIds: number[]): Promise<DeleteBlocker[]> {
  if (purchaseOrderIds.length === 0) return [];
  const ids = In(purchaseOrderIds);
  const packing = await manager.count(PackingReceipt, { where: { purchaseOrderId: ids } });
  const vouchers = await manager.count(CashVoucher, { where: { relatedPurchaseOrderId: ids } });
  const receivings = await manager.count(Receiving, { where: { purchaseOrder: { id: ids } } });

  const found: DeleteBlocker[] = [
    { kind: 'PACKING_RECEIPT', count: packing, message: `포장내역 ${packing}건` },
    { kind: 'CASH_VOUCHER', count: vouchers, message: `입출금전표 ${vouchers}건` },
    { kind: 'LEGACY_RECEIVING', count: receivings, message: `옛 입고 기록 ${receivings}건` },
  ];
  return found.filter((b) => b.count > 0);
}

export async function findPurchaseOrderDeleteBlockers(manager: EntityManager, purchaseOrderId: number): Promise<DeleteBlocker[]> {
  return countPurchaseOrderRecords(manager, [purchaseOrderId]);
}

export function purchaseOrderDeleteMessage(blockers: DeleteBlocker[], status: PurchaseOrderStatus): string {
  const nextStep =
    status === PurchaseOrderStatus.CANCELLED
      ? '이미 취소 처리된 발주이니 삭제하지 말고 그대로 두세요.'
      : '삭제하지 말고 발주를 취소 처리로 진행하세요.';
  return `${blockers.map((b) => b.message).join('·')}이 연결된 발주는 삭제할 수 없습니다 — ${nextStep}`;
}

// 자재 삭제 판정 — delete-preview 와 실제 삭제가 같은 이 함수를 쓴다.
export async function inspectItemDelete(manager: EntityManager, itemId: number): Promise<ItemDeletePreview> {
  const blockers: DeleteBlocker[] = [];

  const activeOrders = await manager.count(PurchaseOrder, {
    where: { itemId, status: Not(PurchaseOrderStatus.CANCELLED) },
  });
  if (activeOrders > 0) {
    blockers.push({
      kind: 'ACTIVE_PURCHASE_ORDER',
      count: activeOrders,
      message: `취소되지 않은 발주 ${activeOrders}건이 있습니다(먼저 발주를 취소 처리해 주세요).`,
    });
  }

  const workOrders = await manager.count(WorkOrder, { where: { itemId } });
  if (workOrders > 0) {
    blockers.push({
      kind: 'WORK_ORDER',
      count: workOrders,
      message: `작업지시 ${workOrders}건이 있습니다(먼저 작업지시를 정리해 주세요).`,
    });
  }

  const stocks = await manager.find(Inventory, { where: { itemId, quantity: MoreThan(0) } });
  if (stocks.length > 0) {
    const quantity = stocks.reduce((sum, s) => sum + Number(s.quantity), 0);
    blockers.push({
      kind: 'STOCK',
      count: stocks.length,
      message: `재고가 ${stocks.length}건(남은 수량 ${quantity}) 있습니다(먼저 재고를 정리해 주세요).`,
    });
  }

  const bomRows = await manager.find(BomItem, {
    where: { material: { id: itemId } },
    relations: ['bom', 'bom.style'],
  });
  if (bomRows.length > 0) {
    const styleCount = new Set(bomRows.map((r) => r.bom?.style?.styleNo).filter(Boolean)).size;
    blockers.push({
      kind: 'BOM_ROW',
      count: bomRows.length,
      message: `자재명세 행 ${bomRows.length}개(스타일 ${styleCount}개)에서 쓰고 있습니다(먼저 자재명세에서 이 자재를 빼거나 다른 자재로 바꿔 주세요).`,
    });
  }

  const cancelled = await manager.find(PurchaseOrder, {
    select: { id: true },
    where: { itemId, status: PurchaseOrderStatus.CANCELLED },
  });
  const records = await countPurchaseOrderRecords(manager, cancelled.map((po) => po.id));
  if (records.length > 0) {
    blockers.push({
      kind: 'CANCELLED_PURCHASE_ORDER_RECORD',
      count: records.reduce((sum, r) => sum + r.count, 0),
      message: `취소된 발주에 ${records.map((r) => r.message).join('·')}이 남아 있습니다(기록을 보존해야 하므로 이 자재는 그대로 두세요).`,
    });
  }

  return { canDelete: blockers.length === 0, blockers, cancelledPurchaseOrderCount: cancelled.length };
}

export function itemDeleteMessage(blockers: DeleteBlocker[]): string {
  return `이 자재는 삭제할 수 없습니다 — ${blockers.map((b) => b.message).join(' ')}`;
}

// styleNo 가 빈 발주는 어느 스타일에도 속하지 않으므로 세지 않는다(where styleNo 일치 조건).
export async function findStyleDeleteBlockers(manager: EntityManager, styleNo: string): Promise<DeleteBlocker[]> {
  const activeOrders = await manager.count(PurchaseOrder, {
    where: { styleNo, status: Not(PurchaseOrderStatus.CANCELLED) },
  });
  const exportLines = await manager.count(ExportShipmentLine, { where: { styleNo } });
  const importShipments = await manager.count(ImportShipment, { where: { styleNo } });

  const found: DeleteBlocker[] = [
    {
      kind: 'ACTIVE_PURCHASE_ORDER',
      count: activeOrders,
      message: `취소되지 않은 발주 ${activeOrders}건이 있습니다(먼저 발주를 취소 처리해 주세요).`,
    },
    {
      kind: 'EXPORT_SHIPMENT_LINE',
      count: exportLines,
      message: `수출 서류 줄 ${exportLines}건이 있습니다(수출 기록을 보존해야 하므로 이 스타일은 그대로 두세요).`,
    },
    {
      kind: 'IMPORT_SHIPMENT',
      count: importShipments,
      message: `수입통관 ${importShipments}건이 있습니다(통관 기록을 보존해야 하므로 이 스타일은 그대로 두세요).`,
    },
  ];
  return found.filter((b) => b.count > 0);
}

export function styleDeleteMessage(blockers: DeleteBlocker[]): string {
  return `이 스타일은 삭제할 수 없습니다 — ${blockers.map((b) => b.message).join(' ')}`;
}
