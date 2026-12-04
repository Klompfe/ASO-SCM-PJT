import * as path from 'path';
import * as fs from 'fs';

const TEST_DB_PATH = path.resolve(__dirname, '../test-db-bom-row-linked-protection.sqlite');
process.env.DB_TYPE = 'sqlite';
process.env.DB_DATABASE = TEST_DB_PATH;

import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { DataSource } from 'typeorm';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { AllExceptionsFilter } from '../src/common/filters/http-exception.filter';
import { TransformInterceptor } from '../src/common/interceptors/transform.interceptor';
import { PurchaseOrder } from '../src/purchase-orders/entities/purchase-order.entity';

// PR-272: 발주(취소 제외)가 연결된 BOM 행은 행별 삭제·자재 교체를 서버가 거부한다. 합성 값만 사용.
describe('연결된 BOM 행의 삭제·자재 교체 거부 (PR-272)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let token: string;
  let supplierId: number;
  let otherMaterialId: number;
  let seq = 0;
  const tag = Date.now();

  const auth = (r: request.Test) => r.set('Authorization', `Bearer ${token}`);
  const http = () => app.getHttpServer();
  const post = (url: string) => auth(request(http()).post(url));
  const get = (url: string) => auth(request(http()).get(url));
  const patch = (url: string) => auth(request(http()).patch(url));
  const del = (url: string) => auth(request(http()).delete(url));

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    await app.init();
    dataSource = moduleFixture.get(DataSource);
    const email = `bom-row-protect-${tag}@test.com`;
    await request(http()).post('/auth/register').send({ email, password: 'password123!', name: 'BOM Row Protect E2E' });
    token = (await request(http()).post('/auth/login').send({ email, password: 'password123!' }).expect(201)).body.data.accessToken;
    supplierId = (await post('/suppliers').send({ name: `PR272공급-${tag}` }).expect(201)).body.data.id;
    otherMaterialId = (await post('/items').send({ code: `PR272-OTHER-${tag}`, name: `교체대상-${tag}`, type: 'RAW_MATERIAL' }).expect(201)).body.data.id;
  });

  afterAll(async () => {
    await app.close();
    if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
  });

  // 새 스타일에 2행(대상 + 이웃)을 만들고, 대상 행에 수동 값·혼용률·HS코드를 채운다.
  async function makeStyle() {
    const n = ++seq;
    const styleNo = `PR272-${n}-${tag}`;
    await post('/mapping/commit').send({
      styleNo,
      overviewData: { styleNo, factory: '베트남', totalQty: 100, buyer: 'PR272 Buyer', shipDate: '' },
      bomItems: [
        { category: '부자재', itemName: `대상${n}-${tag}`, colorCode: 'X', consumption: 1, requiredQty: 100 },
        { category: '부자재', itemName: `이웃${n}-${tag}`, colorCode: 'Y', consumption: 1, requiredQty: 100 },
      ],
    }).expect(201);
    const items = (await get('/boms').query({ styleNo }).expect(200)).body.data.items;
    const target = items[0];
    await patch(`/boms/items/${target.id}`).send({ manualRequiredQty: 77, composition: 'SYN 100%', hsCode: '0000.00', unitPrice: 3 }).expect(200);
    return { styleNo, rowId: target.id as number, materialId: target.material.id as number, neighborId: items[1].id as number };
  }

  const makePo = async (itemId: number, styleNo?: string): Promise<number> =>
    (await post('/purchase-orders').send({ supplierId, itemId, quantity: 5, unitPrice: 1, ...(styleNo ? { styleNo } : {}) }).expect(201)).body.data.id;
  const setStatus = (poId: number, status: string) => patch(`/purchase-orders/${poId}/status`).send({ status }).expect(200);

  const snapshot = async () => ({
    rows: await dataSource.query('SELECT * FROM bom_item_details ORDER BY id'),
    orders: await dataSource.getRepository(PurchaseOrder).find({ order: { id: 'ASC' } }),
  });

  const linkKinds: Array<[string, (poId: number) => Promise<unknown>]> = [
    ['대기 중 발주', async () => undefined],
    ['입고 완료만(대기 중 발주 없음)', (poId) => setStatus(poId, 'RECEIVED')],
    ['포장내역(선적 전 단계)이 있는 발주', (poId) =>
      post(`/purchase-orders/${poId}/packing-receipts`)
        .send({ materialCategory: 'TRIM', cartons: [{ cartonNo: 'SYN-1', color: '1', qty: 1, itemName: '합성' }] })
        .expect(201)],
    ['선적(shipment)에 묶인 입고 발주', async (poId) => {
      await setStatus(poId, 'RECEIVED');
      const shipmentId = (await post('/shipments').send({ shipmentNumber: `SYN-SHIP-${poId}-${tag}` }).expect(201)).body.data.id;
      await dataSource.getRepository(PurchaseOrder).update(poId, { shipmentId });
      expect((await dataSource.getRepository(PurchaseOrder).findOneByOrFail({ id: poId })).shipmentId).toBe(shipmentId);
    }],
  ];

  describe.each(linkKinds)('연결 종류: %s', (_label, link) => {
    it('삭제·교체 모두 400 이고 BOM 행과 발주가 그대로다', async () => {
      const s = await makeStyle();
      await link(await makePo(s.materialId, s.styleNo));
      const before = await snapshot();

      const delRes = await del(`/boms/items/${s.rowId}`).expect(400);
      expect(JSON.stringify(delRes.body.message)).toContain('발주·입고·선적이 연결된 행은 삭제할 수 없습니다');
      const swapRes = await patch(`/boms/items/${s.rowId}/material`).send({ materialId: otherMaterialId }).expect(400);
      expect(JSON.stringify(swapRes.body.message)).toContain('발주·입고·선적이 연결된 행은 자재를 교체할 수 없습니다');

      expect(await snapshot()).toEqual(before);
    });
  });

  it('연결 없는 행의 삭제는 그 행만 지우고 다른 행·발주는 그대로다', async () => {
    const s = await makeStyle();
    const before = await snapshot();
    const res = await del(`/boms/items/${s.rowId}`).expect(200);
    expect(res.body.data).toEqual({ deletedId: s.rowId, linkedPurchaseOrderCount: 0 });
    const after = await snapshot();
    expect(after.rows).toEqual(before.rows.filter((r: any) => r.id !== s.rowId));
    expect(after.orders).toEqual(before.orders);
  });

  it.each([
    ['취소된 발주만', async (s: { materialId: number; styleNo: string }) => setStatus(await makePo(s.materialId, s.styleNo), 'CANCELLED')],
    ['스타일 미연결 발주(PR-235 판정에서 세지 않음)', async (s: { materialId: number }) => makePo(s.materialId)],
  ])('%s 이면 교체와 삭제가 기존대로 된다', async (_label, link) => {
    const s = await makeStyle();
    await link(s);
    const swapped = await patch(`/boms/items/${s.rowId}/material`).send({ materialId: otherMaterialId }).expect(200);
    expect(swapped.body.data.material.id).toBe(otherMaterialId);
    expect(swapped.body.data.manualRequiredQty).toBeNull();
    await del(`/boms/items/${s.rowId}`).expect(200);
  });

  it('연결된 행을 동시에 두 번 삭제해도 둘 다 400 이고 행이 남는다', async () => {
    const s = await makeStyle();
    await makePo(s.materialId, s.styleNo);
    const results = await Promise.all([del(`/boms/items/${s.rowId}`), del(`/boms/items/${s.rowId}`)]);
    expect(results.map((r) => r.status)).toEqual([400, 400]);
    const items = (await get('/boms').query({ styleNo: s.styleNo }).expect(200)).body.data.items;
    expect(items.map((i: any) => i.id)).toEqual([s.rowId, s.neighborId]);
  });

  it('교차 확인: 작지 비교(PR-235)의 canDelete 와 행별 삭제의 허용 여부가 행마다 같다', async () => {
    const s = await makeStyle();
    await setStatus(await makePo(s.materialId, s.styleNo), 'RECEIVED');
    const compare = await post('/sales-orders/bom-compare').send({
      overview: { styleNo: s.styleNo, styleName: null, itemType: null, brand: null, productionType: 'CMT', factory: '베트남', buyer: null, totalQty: 100, targetRdd: null, documentDate: null },
      bomItems: [],
      sizeSpecs: [],
      workNotes: null,
    }).expect(201);
    const verdicts = compare.body.data.rows.map((r: any) => [r.existing.bomItemId, r.existing.canDelete] as [number, boolean]);
    expect(verdicts.map((v: [number, boolean]) => v[1]).sort()).toEqual([false, true]);
    for (const [rowId, canDelete] of verdicts) {
      await del(`/boms/items/${rowId}`).expect(canDelete ? 200 : 400);
    }
  });
});
