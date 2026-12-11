import { EntityManager } from 'typeorm';
import { PurchaseOrder, PurchaseOrderStatus } from '../entities/purchase-order.entity';
import { PackingReceipt } from '../entities/packing-receipt.entity';
import { CashVoucher } from '../../cash-vouchers/entities/cash-voucher.entity';
import { Receiving } from '../../transaction/entities/transaction.entities';
import { WorkOrder } from '../../work-orders/entities/work-order.entity';
import { Inventory } from '../../inventories/entities/inventory.entity';
import { BomItem } from '../../boms/entities/bom-item.entity';
import { ExportShipmentLine } from '../../export-shipments/entities/export-shipment-line.entity';
import { ImportShipment } from '../../import-shipments/entities/import-shipment.entity';
import {
  findPurchaseOrderDeleteBlockers,
  findStyleDeleteBlockers,
  inspectItemDelete,
  purchaseOrderDeleteMessage,
} from './delete-guards.util';

// 조회 함수(count/find)만 가진 가짜 manager — 검사가 쓰기를 부르면 "함수가 아님" 으로 실패한다.
function fakeManager(counts: Map<unknown, number>, rows: Map<unknown, unknown[]> = new Map()): EntityManager {
  return {
    count: jest.fn(async (entity: unknown) => counts.get(entity) ?? 0),
    find: jest.fn(async (entity: unknown) => rows.get(entity) ?? []),
  } as unknown as EntityManager;
}

describe('delete-guards (PR-274)', () => {
  it('발주: 걸린 종류만 돌려준다', async () => {
    const blockers = await findPurchaseOrderDeleteBlockers(
      fakeManager(new Map<unknown, number>([[CashVoucher, 2], [Receiving, 1]])),
      1,
    );
    expect(blockers.map((b) => [b.kind, b.count])).toEqual([['CASH_VOUCHER', 2], ['LEGACY_RECEIVING', 1]]);
  });

  it('발주: 아무 기록이 없으면 빈 배열', async () => {
    expect(await findPurchaseOrderDeleteBlockers(fakeManager(new Map()), 1)).toEqual([]);
  });

  it('발주 메시지: 상태에 따라 다음 할 일이 다르다', () => {
    const blockers = [{ kind: 'PACKING_RECEIPT' as const, count: 3, message: '포장내역 3건' }];
    expect(purchaseOrderDeleteMessage(blockers, PurchaseOrderStatus.PENDING)).toContain('취소 처리로 진행하세요');
    expect(purchaseOrderDeleteMessage(blockers, PurchaseOrderStatus.CANCELLED)).toContain('그대로 두세요');
  });

  it('자재: 취소 발주가 없으면 발주 기록은 조회하지 않고 삭제 가능', async () => {
    const manager = fakeManager(new Map<unknown, number>([[PackingReceipt, 9]]));
    expect(await inspectItemDelete(manager, 1)).toEqual({ canDelete: true, blockers: [], cancelledPurchaseOrderCount: 0 });
  });

  it('자재: 사유가 겹치면 모두 돌려주고, BOM 은 행 수와 스타일 수를 따로 센다', async () => {
    const row = (styleNo: string) => ({ bom: { style: { styleNo } } });
    const preview = await inspectItemDelete(
      fakeManager(
        new Map<unknown, number>([[PurchaseOrder, 1], [WorkOrder, 2]]),
        new Map<unknown, unknown[]>([
          [Inventory, [{ quantity: 3 }, { quantity: 4 }]],
          [BomItem, [row('TEST-STYLE-A'), row('TEST-STYLE-A'), row('TEST-STYLE-B')]],
        ]),
      ),
      1,
    );
    expect(preview.canDelete).toBe(false);
    expect(preview.blockers.map((b) => [b.kind, b.count])).toEqual([
      ['ACTIVE_PURCHASE_ORDER', 1],
      ['WORK_ORDER', 2],
      ['STOCK', 2],
      ['BOM_ROW', 3],
    ]);
    expect(preview.blockers[2].message).toContain('남은 수량 7');
    expect(preview.blockers[3].message).toContain('자재명세 행 3개(스타일 2개)');
  });

  it('스타일: 걸린 종류만 건수와 함께 돌려준다', async () => {
    const blockers = await findStyleDeleteBlockers(
      fakeManager(new Map<unknown, number>([[ExportShipmentLine, 4], [ImportShipment, 1]])),
      'TEST-STYLE-A',
    );
    expect(blockers.map((b) => [b.kind, b.count])).toEqual([['EXPORT_SHIPMENT_LINE', 4], ['IMPORT_SHIPMENT', 1]]);
  });
});
