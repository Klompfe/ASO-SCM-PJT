import * as path from 'path';
import * as fs from 'fs';

const TEST_DB_PATH = path.resolve(__dirname, '../test-db-delete-precheck-flow.sqlite');
process.env.DB_TYPE = 'sqlite';
process.env.DB_DATABASE = TEST_DB_PATH;

import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { DataSource, EntityTarget, ObjectLiteral } from 'typeorm';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { AllExceptionsFilter } from '../src/common/filters/http-exception.filter';
import { TransformInterceptor } from '../src/common/interceptors/transform.interceptor';
import { User, UserRole } from '../src/users/entities/user.entity';
import { Item } from '../src/items/entities/item.entity';
import { PurchaseOrder } from '../src/purchase-orders/entities/purchase-order.entity';
import { PackingReceipt } from '../src/purchase-orders/entities/packing-receipt.entity';
import { PackingReceiptCarton } from '../src/purchase-orders/entities/packing-receipt-carton.entity';
import { CashVoucher, CashVoucherType } from '../src/cash-vouchers/entities/cash-voucher.entity';
import { Receiving } from '../src/transaction/entities/transaction.entities';
import { WorkOrder } from '../src/work-orders/entities/work-order.entity';
import { Inventory } from '../src/inventories/entities/inventory.entity';
import { Bom } from '../src/boms/entities/bom.entity';
import { BomItem } from '../src/boms/entities/bom-item.entity';
import { MasterStyle } from '../src/styles/entities/master-style.entity';
import { StyleOverview } from '../src/styles/entities/style-overview.entity';
import { ExportShipment } from '../src/export-shipments/entities/export-shipment.entity';
import { ExportShipmentLine } from '../src/export-shipments/entities/export-shipment-line.entity';
import { ImportShipment } from '../src/import-shipments/entities/import-shipment.entity';

// PR-274: 발주·자재·스타일 삭제 전에 서버가 연결을 확인하고 400 으로 거부한다. 합성 값만 사용.
describe('삭제 전 연결 확인 (PR-274)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let token: string;
  let userId: number;
  let supplierId: number;
  let seq = 0;
  const tag = Date.now();

  const http = () => app.getHttpServer();
  const auth = (r: request.Test) => r.set('Authorization', `Bearer ${token}`);
  const get = (url: string) => auth(request(http()).get(url));
  const post = (url: string) => auth(request(http()).post(url));
  const patch = (url: string) => auth(request(http()).patch(url));
  const del = (url: string) => auth(request(http()).delete(url));
  const repo = <T extends ObjectLiteral>(entity: EntityTarget<T>) => dataSource.getRepository(entity);

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    await app.init();
    dataSource = moduleFixture.get(DataSource);

    const email = `delete-precheck-${tag}@test.com`;
    await request(http()).post('/auth/register').send({ email, password: 'password123!', name: 'Delete Precheck E2E' });
    await repo(User).update({ email }, { role: UserRole.MANAGER });
    userId = (await repo(User).findOneByOrFail({ email })).id;
    token = (await request(http()).post('/auth/login').send({ email, password: 'password123!' }).expect(201)).body.data.accessToken;
    supplierId = (await post('/suppliers').send({ name: `Test Supplier A ${tag}` }).expect(201)).body.data.id;
  });

  afterAll(async () => {
    await app.close();
    if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
  });

  const SNAPSHOT_ENTITIES: EntityTarget<ObjectLiteral>[] = [
    Item, PurchaseOrder, PackingReceipt, PackingReceiptCarton, CashVoucher, Receiving, WorkOrder, Inventory,
    Bom, BomItem, MasterStyle, StyleOverview, ExportShipment, ExportShipmentLine, ImportShipment,
  ];
  const snapshot = async () => {
    const out: Record<string, unknown[]> = {};
    for (const entity of SNAPSHOT_ENTITIES) {
      const table = repo(entity).metadata.tableName;
      out[table] = await dataSource.query(`SELECT * FROM "${table}" ORDER BY 1`);
    }
    return out;
  };

  const makeItem = async (): Promise<number> => {
    const n = ++seq;
    return (await post('/items').send({ code: `TEST-MAT-${n}-${tag}`, name: `Test Fabric ${n} ${tag}`, type: 'RAW_MATERIAL' }).expect(201)).body.data.id;
  };

  const makeStyle = async () => {
    const styleNo = `TEST-STYLE-${++seq}-${tag}`;
    await post('/mapping/commit').send({
      styleNo,
      overviewData: { styleNo, factory: 'Test Factory', totalQty: 100, buyer: 'Test Buyer', shipDate: '' },
      bomItems: [{ category: 'FABRIC', itemName: `Test Fabric ${styleNo}`, colorCode: 'X', consumption: 1, requiredQty: 100 }],
    }).expect(201);
    const rows = (await get('/boms').query({ styleNo }).expect(200)).body.data.items;
    return { styleNo, materialId: rows[0].material.id as number };
  };

  const makePo = async (itemId: number, styleNo?: string): Promise<number> =>
    (await post('/purchase-orders').send({ supplierId, itemId, quantity: 5, unitPrice: 1, ...(styleNo ? { styleNo } : {}) }).expect(201)).body.data.id;
  const setStatus = (poId: number, status: string) => patch(`/purchase-orders/${poId}/status`).send({ status }).expect(200);

  const addPacking = (poId: number) =>
    post(`/purchase-orders/${poId}/packing-receipts`)
      .send({ materialCategory: 'TRIM', cartons: [{ cartonNo: 'SYN-1', color: '1', qty: 1, itemName: 'Test Item' }] })
      .expect(201);
  const addVoucher = (poId: number) =>
    repo(CashVoucher).save({
      voucherType: CashVoucherType.WITHDRAWAL, voucherDate: new Date('2027-01-01'), amount: 1, counterpartyName: 'Test Party',
      account: 'Test Account', category: 'Test', relatedPurchaseOrderId: poId, createdBy: userId,
    });
  const addReceiving = (poId: number) =>
    repo(Receiving).save({ receivingId: `TEST-RCV-${++seq}-${tag}`, shipmentBatch: '1', rcvdQty: 1, balanceQty: 0, purchaseOrder: { id: poId } });

  // 거부: 400 + 메시지 조각 + DB 가 한 줄도 바뀌지 않음.
  const expectRejected = async (url: string, fragments: string[]) => {
    const before = await snapshot();
    const res = await del(url).expect(400);
    for (const fragment of fragments) expect(res.body.message.message).toContain(fragment);
    expect(await snapshot()).toEqual(before);
  };

  describe('발주 삭제', () => {
    const records: Array<[string, (poId: number) => Promise<unknown>, string]> = [
      ['포장내역', addPacking, '포장내역 1건'],
      ['입출금전표', addVoucher, '입출금전표 1건'],
      ['옛 입고 기록', addReceiving, '옛 입고 기록 1건'],
    ];

    it.each(records)('%s 이 있으면 400 이고 발주와 기록이 그대로다', async (_label, add, fragment) => {
      const poId = await makePo(await makeItem());
      await add(poId);
      await expectRejected(`/purchase-orders/${poId}`, [fragment, '발주는 삭제할 수 없습니다', '취소 처리로 진행하세요']);
    });

    it('걸린 항목이 여러 종류면 걸린 것만 건수와 함께 나열한다', async () => {
      const poId = await makePo(await makeItem());
      await addPacking(poId);
      await addPacking(poId);
      await addVoucher(poId);
      const res = await del(`/purchase-orders/${poId}`).expect(400);
      expect(res.body.message.message).toBe(
        '포장내역 2건·입출금전표 1건이 연결된 발주는 삭제할 수 없습니다 — 삭제하지 말고 발주를 취소 처리로 진행하세요.',
      );
    });

    it('취소 상태여도 포장내역이 있으면 400', async () => {
      const poId = await makePo(await makeItem());
      await addPacking(poId);
      await setStatus(poId, 'CANCELLED');
      await expectRejected(`/purchase-orders/${poId}`, ['포장내역 1건', '이미 취소 처리된 발주']);
    });

    it('연결 없는 발주는 이전처럼 삭제되고 다른 발주는 그대로다', async () => {
      const itemId = await makeItem();
      const poId = await makePo(itemId);
      const otherPoId = await makePo(itemId);
      await addPacking(otherPoId);
      await del(`/purchase-orders/${poId}`).expect(200);
      expect(await repo(PurchaseOrder).findOneBy({ id: poId })).toBeNull();
      expect(await repo(PurchaseOrder).findOneBy({ id: otherPoId })).not.toBeNull();
    });
  });

  describe('자재 삭제와 delete-preview', () => {
    // 미리보기가 막는 사유를 정확히 돌려주고(쓰기 0), 실제 삭제도 같은 판정으로 거부한다.
    const expectBlocked = async (itemId: number, kinds: string[], fragments: string[], cancelledCount = 0) => {
      const before = await snapshot();
      const preview = (await get(`/items/${itemId}/delete-preview`).expect(200)).body.data;
      expect(preview.canDelete).toBe(false);
      expect(preview.blockers.map((b: { kind: string }) => b.kind)).toEqual(kinds);
      for (const b of preview.blockers) expect(b.count).toBeGreaterThan(0);
      expect(preview.cancelledPurchaseOrderCount).toBe(cancelledCount);
      expect(await snapshot()).toEqual(before);
      await expectRejected(`/items/${itemId}`, ['이 자재는 삭제할 수 없습니다', ...fragments]);
    };

    const expectAllowed = async (itemId: number, cancelledCount = 0) => {
      const before = await snapshot();
      const preview = (await get(`/items/${itemId}/delete-preview`).expect(200)).body.data;
      expect(preview).toEqual({ canDelete: true, blockers: [], cancelledPurchaseOrderCount: cancelledCount });
      expect(await snapshot()).toEqual(before);
      await del(`/items/${itemId}`).expect(200);
      expect(await repo(Item).findOneBy({ id: itemId })).toBeNull();
    };

    it('대기 중(PENDING) 발주가 있으면 400', async () => {
      const itemId = await makeItem();
      await makePo(itemId);
      await expectBlocked(itemId, ['ACTIVE_PURCHASE_ORDER'], ['취소되지 않은 발주 1건']);
    });

    it('입고 완료(RECEIVED) 발주가 있으면 400 (입고로 생긴 재고도 함께 알려 준다)', async () => {
      const itemId = await makeItem();
      await setStatus(await makePo(itemId), 'RECEIVED');
      await expectBlocked(itemId, ['ACTIVE_PURCHASE_ORDER', 'STOCK'], ['취소되지 않은 발주 1건', '재고가 1건(남은 수량 5)']);
    });

    it('작업지시가 있으면 400', async () => {
      const itemId = await makeItem();
      await repo(WorkOrder).save({ itemId, targetQuantity: 1 });
      await expectBlocked(itemId, ['WORK_ORDER'], ['작업지시 1건']);
    });

    it('재고 수량이 0 보다 크면 400', async () => {
      const itemId = await makeItem();
      await repo(Inventory).save({ itemId, quantity: 0.5 });
      await expectBlocked(itemId, ['STOCK'], ['재고가 1건(남은 수량 0.5)']);
    });

    it('재고 수량이 0 이면 삭제된다', async () => {
      const itemId = await makeItem();
      await repo(Inventory).save({ itemId, quantity: 0 });
      await expectAllowed(itemId);
    });

    it('자재명세 행이 쓰는 자재는 500 이 아니라 400 이고 행·스타일 수를 알려 준다', async () => {
      const { materialId } = await makeStyle();
      await expectBlocked(materialId, ['BOM_ROW'], ['자재명세 행 1개(스타일 1개)']);
    });

    it('취소 발주만 있으면 삭제되고 그 취소 발주도 함께 지워진다', async () => {
      const itemId = await makeItem();
      const poIds = [await makePo(itemId), await makePo(itemId)];
      for (const id of poIds) await setStatus(id, 'CANCELLED');
      await expectAllowed(itemId, 2);
      for (const id of poIds) expect(await repo(PurchaseOrder).findOneBy({ id })).toBeNull();
    });

    const records: Array<[string, (poId: number) => Promise<unknown>, string]> = [
      ['포장내역', addPacking, '취소된 발주에 포장내역 1건'],
      ['입출금전표', addVoucher, '취소된 발주에 입출금전표 1건'],
      ['옛 입고 기록', addReceiving, '취소된 발주에 옛 입고 기록 1건'],
    ];
    it.each(records)('취소 발주에 %s 이 있으면 400', async (_label, add, fragment) => {
      const itemId = await makeItem();
      const poId = await makePo(itemId);
      await add(poId);
      await setStatus(poId, 'CANCELLED');
      await expectBlocked(itemId, ['CANCELLED_PURCHASE_ORDER_RECORD'], [fragment], 1);
    });

    it('아무 참조가 없으면 삭제된다', async () => {
      await expectAllowed(await makeItem());
    });

    it('없는 자재의 미리보기는 404', async () => {
      await get('/items/99999999/delete-preview').expect(404);
    });

    it('delete-preview 는 GET 만 있다(POST/PUT/PATCH/DELETE 는 404, 쓰기 없음)', async () => {
      const itemId = await makeItem();
      const url = `/items/${itemId}/delete-preview`;
      const before = await snapshot();
      await post(url).expect(404);
      await auth(request(http()).put(url)).expect(404);
      await patch(url).expect(404);
      await del(url).expect(404);
      expect(await snapshot()).toEqual(before);
    });
  });

  describe('스타일 삭제', () => {
    const expectStyleDeleted = async (styleNo: string) => {
      await del(`/master-styles/${styleNo}`).expect(200);
      expect(await repo(MasterStyle).findOneBy({ styleNo })).toBeNull();
    };

    it('취소되지 않은 발주가 있으면 400', async () => {
      const { styleNo, materialId } = await makeStyle();
      await makePo(materialId, styleNo);
      await expectRejected(`/master-styles/${styleNo}`, ['이 스타일은 삭제할 수 없습니다', '취소되지 않은 발주 1건']);
    });

    it('수출 서류 줄이 있으면 400', async () => {
      const { styleNo } = await makeStyle();
      const shipment = await repo(ExportShipment).save({ styleNos: [styleNo] });
      await repo(ExportShipmentLine).save({ exportShipmentId: shipment.id, styleNo, description: 'Test Line', qty: 1, unit: 'EA' });
      await expectRejected(`/master-styles/${styleNo}`, ['수출 서류 줄 1건']);
    });

    it('수입통관이 있으면 500 이 아니라 400', async () => {
      const { styleNo } = await makeStyle();
      await repo(ImportShipment).save({ styleNo });
      await expectRejected(`/master-styles/${styleNo}`, ['수입통관 1건']);
    });

    it('세 가지가 모두 걸리면 모두 건수와 함께 알려 준다', async () => {
      const { styleNo, materialId } = await makeStyle();
      await makePo(materialId, styleNo);
      await makePo(materialId, styleNo);
      const shipment = await repo(ExportShipment).save({ styleNos: [styleNo] });
      await repo(ExportShipmentLine).save({ exportShipmentId: shipment.id, styleNo, description: 'Test Line', qty: 1, unit: 'EA' });
      await repo(ImportShipment).save({ styleNo });
      await expectRejected(`/master-styles/${styleNo}`, ['취소되지 않은 발주 2건', '수출 서류 줄 1건', '수입통관 1건']);
    });

    it('취소 발주만 있으면 이전처럼 삭제되고, 그 발주는 styleNo 를 가진 채 남는다', async () => {
      const { styleNo, materialId } = await makeStyle();
      const poId = await makePo(materialId, styleNo);
      await setStatus(poId, 'CANCELLED');
      await expectStyleDeleted(styleNo);
      expect((await repo(PurchaseOrder).findOneByOrFail({ id: poId })).styleNo).toBe(styleNo);
    });

    it('styleNo 가 빈 발주만 있으면 삭제된다', async () => {
      const { styleNo, materialId } = await makeStyle();
      const poId = await makePo(materialId);
      await expectStyleDeleted(styleNo);
      expect(await repo(PurchaseOrder).findOneBy({ id: poId })).not.toBeNull();
    });

    it('다른 스타일의 발주·통관은 영향을 주지 않는다', async () => {
      const target = await makeStyle();
      const other = await makeStyle();
      const otherPoId = await makePo(other.materialId, other.styleNo);
      await repo(ImportShipment).save({ styleNo: other.styleNo });
      await expectStyleDeleted(target.styleNo);
      expect(await repo(MasterStyle).findOneBy({ styleNo: other.styleNo })).not.toBeNull();
      expect(await repo(PurchaseOrder).findOneBy({ id: otherPoId })).not.toBeNull();
    });
  });
});
