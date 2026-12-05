import * as path from 'path';
import * as fs from 'fs';

const TEST_DB_PATH = path.resolve(__dirname, '../test-db-bom-duplicate-check.sqlite');
process.env.DB_TYPE = 'sqlite';
process.env.DB_DATABASE = TEST_DB_PATH;

import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { DataSource } from 'typeorm';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { AllExceptionsFilter } from '../src/common/filters/http-exception.filter';
import { TransformInterceptor } from '../src/common/interceptors/transform.interceptor';
import { Bom } from '../src/boms/entities/bom.entity';
import { BomItem } from '../src/boms/entities/bom-item.entity';
import { Item, ItemType } from '../src/items/entities/item.entity';
import { MasterStyle } from '../src/styles/entities/master-style.entity';
import { PurchaseOrder, PurchaseOrderStatus } from '../src/purchase-orders/entities/purchase-order.entity';

// PR-271: BOM 행 중복 점검(읽기 전용 GET 2개). 모두 합성 데이터.
describe('BOM 중복 점검 (PR-271)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let token: string;
  const A = 'TEST-STYLE-A';
  const B = 'TEST-STYLE-B';
  const C = 'TEST-STYLE-C';
  const materials: Item[] = [];
  const rowIds: Record<string, number> = {};
  let oldBomId: number;

  const auth = (r: request.Test) => r.set('Authorization', `Bearer ${token}`);
  const get = (url: string) => auth(request(app.getHttpServer()).get(url));

  const addBom = async (styleNo: string, isActive: boolean) =>
    dataSource.getRepository(Bom).save({ bomNo: `BOM-${styleNo}`, version: '1', isActive, style: { styleNo } });

  const addRow = async (bom: Bom, material: Item, over: Partial<BomItem> = {}) =>
    dataSource.getRepository(BomItem).save({
      bom: { id: bom.id }, material: { id: material.id }, category: '겉감', colorCode: 'Color 1', spec: 'Spec A',
      consumption: 1, requiredQty: 10, supplier: null, unitPrice: 0, remarks: 'N/A', ...over,
    });

  const addPo = (materialIndex: number, styleNo: string | null, status: PurchaseOrderStatus) =>
    dataSource.getRepository(PurchaseOrder).save({ itemId: materials[materialIndex].id, quantity: 1, unitPrice: 1, totalAmount: 1, styleNo, status } as any);

  const snapshot = async () => {
    const result: Record<string, unknown> = {};
    for (const table of ['master_style', 'bom_master', 'bom_item_details', 'items', 'purchase_order', 'purchase_order_lines', 'inventories']) {
      result[table] = await dataSource.query(`SELECT * FROM ${table} ORDER BY 1`);
    }
    return result;
  };

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    await app.init();
    dataSource = app.get(DataSource);
    const email = `bom-dup-check-${Date.now()}@test.com`;
    await request(app.getHttpServer()).post('/auth/register').send({ email, password: 'password123!', name: 'DupCheck' });
    token = (await request(app.getHttpServer()).post('/auth/login').send({ email, password: 'password123!' }).expect(201)).body.data.accessToken;

    for (let i = 0; i < 6; i++) {
      materials.push(await dataSource.getRepository(Item).save({ code: `TEST-MAT-${i}`, name: `Test Fabric ${i}`, type: ItemType.RAW_MATERIAL, unit: 'EA' }));
    }
    for (const styleNo of [A, B, C]) await dataSource.getRepository(MasterStyle).save({ styleNo });

    // A: 비활성 BOM(행 2) + 활성 BOM. EXACT 1쌍(자재0), LOOSE(자재1 추가), 빈 키 행 1.
    const oldBom = await addBom(A, false);
    oldBomId = oldBom.id;
    await addRow(oldBom, materials[0]);
    await addRow(oldBom, materials[0]);
    const activeA = await addBom(A, true);
    rowIds.exact1 = (await addRow(activeA, materials[0])).id;
    rowIds.exact2 = (await addRow(activeA, materials[0], { colorCode: ' color  1 ', consumption: 1.0 })).id;
    rowIds.loose = (await addRow(activeA, materials[1], { composition: 'Synthetic' })).id;
    rowIds.cancelledOnly = (await addRow(activeA, materials[2], { colorCode: 'Color 2' })).id;
    rowIds.otherStylePo = (await addRow(activeA, materials[3], { colorCode: 'Color 3' })).id;
    rowIds.unlinkedPo = (await addRow(activeA, materials[4], { colorCode: 'Color 4' })).id;
    rowIds.received = (await addRow(activeA, materials[5], { colorCode: 'N/A', spec: 'N/A', consumption: 0 })).id;

    // B: LOOSE 여분 2. C: 중복 없음.
    const bomB = await addBom(B, true);
    for (let i = 0; i < 3; i++) await addRow(bomB, materials[i]);
    await addRow(await addBom(C, true), materials[0]);

    await addPo(0, A, PurchaseOrderStatus.PENDING);
    await addPo(0, A, PurchaseOrderStatus.PENDING);
    await addPo(0, A, PurchaseOrderStatus.CANCELLED);
    await addPo(2, A, PurchaseOrderStatus.CANCELLED);
    await addPo(3, C, PurchaseOrderStatus.PENDING);
    await addPo(4, null, PurchaseOrderStatus.PENDING);
    await addPo(5, A, PurchaseOrderStatus.RECEIVED);
  });

  afterAll(async () => {
    await app.close();
    if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
  });

  it('로그인 없이는 401', async () => {
    await request(app.getHttpServer()).get('/boms/duplicate-check').expect(401);
    await request(app.getHttpServer()).get(`/boms/duplicate-check/${A}`).expect(401);
  });

  it('요약: 기본은 중복 있는 스타일만, 의심 여분이 큰 순', async () => {
    const { data } = (await get('/boms/duplicate-check').expect(200)).body;
    expect(data.items.map((r: any) => r.styleNo)).toEqual([B, A]);
    expect(data).toMatchObject({ total: 2, page: 1, limit: 50, styleCount: 3, skippedEmptyKeyRows: 1 });
    expect(data.items[1]).toMatchObject({
      bomCount: 2, totalRows: 7, exactDuplicateExtraRows: 1, looseDuplicateExtraRows: 1, linkedRows: 3, skippedEmptyKeyRows: 1,
    });
    // B 스타일에는 발주가 없다 — A 의 발주(같은 자재)가 넘어오지 않는다.
    expect(data.items[0]).toMatchObject({ totalRows: 3, looseDuplicateExtraRows: 2, linkedRows: 0 });
  });

  it('요약: onlyDuplicated=false · 검색 · 페이지', async () => {
    const all = (await get('/boms/duplicate-check?onlyDuplicated=false').expect(200)).body.data;
    expect(all.items.map((r: any) => r.styleNo)).toEqual([B, A, C]);
    const searched = (await get('/boms/duplicate-check?styleNo=style-a').expect(200)).body.data;
    expect(searched.items.map((r: any) => r.styleNo)).toEqual([A]);
    expect(searched.styleCount).toBe(1);
    const second = (await get('/boms/duplicate-check?page=2&limit=1').expect(200)).body.data;
    expect(second.items.map((r: any) => r.styleNo)).toEqual([A]);
    expect(second.total).toBe(2);
    await get('/boms/duplicate-check?limit=201').expect(400);
    await get('/boms/duplicate-check?page=0').expect(400);
    await get('/boms/duplicate-check?onlyDuplicated=yes').expect(400);
  });

  it('상세: 그룹·발주 연결 건수·비활성 BOM 분리', async () => {
    const { data } = (await get(`/boms/duplicate-check/${A}`).expect(200)).body;
    expect(data.groups.map((g: any) => [g.kind, g.rows.map((r: any) => r.id)])).toEqual([
      ['EXACT', [rowIds.exact1, rowIds.exact2]],
      ['LOOSE', [rowIds.exact1, rowIds.exact2, rowIds.loose]],
    ]);
    expect(data.inactiveBoms).toEqual([{ bomId: oldBomId, rowCount: 2 }]);
    expect(data).toMatchObject({ bomCount: 2, totalRows: 7, linkedRows: 3 });
    const loose = data.groups[1].rows;
    expect(loose.map((r: any) => r.linkedPoCount)).toEqual([2, 2, 0]);
    expect(loose[2]).toMatchObject({ materialName: 'Test Fabric 1', hasComposition: true, consumption: 1, requiredQty: 10 });
  });

  // 같은 합성 데이터에서 삭제 거부(PR-272)와 점검 화면의 연결 표시가 일치하는지 확인한다.
  it('발주 연결 판정이 행 삭제 거부(PR-272)와 같다', async () => {
    const { data } = (await get('/boms/duplicate-check?onlyDuplicated=false&styleNo=STYLE-A').expect(200)).body;
    const linked = [rowIds.exact1, rowIds.exact2, rowIds.received];
    expect(data.items[0].linkedRows).toBe(linked.length);
    for (const id of linked) await auth(request(app.getHttpServer()).delete(`/boms/items/${id}`)).expect(400);

    // 연결 아님(취소만 / 다른 스타일 / 스타일 빈 발주): 임시 BOM 행을 만들어 삭제가 허용되는지 본다.
    const bomRow = await dataSource.getRepository(BomItem).findOneOrFail({ where: { id: rowIds.exact1 }, relations: ['bom'] });
    for (const index of [2, 3, 4]) {
      const temp = await addRow(bomRow.bom, materials[index], { colorCode: 'Color 9' });
      await auth(request(app.getHttpServer()).delete(`/boms/items/${temp.id}`)).expect(200);
    }
  });

  it('읽기 전용: 두 GET 전후로 관련 테이블 내용이 같다', async () => {
    const before = await snapshot();
    await get('/boms/duplicate-check?onlyDuplicated=false').expect(200);
    await get(`/boms/duplicate-check/${A}`).expect(200);
    expect(await snapshot()).toEqual(before);
  });

  it('없는 스타일 상세는 404', async () => {
    await get('/boms/duplicate-check/TEST-STYLE-NONE').expect(404);
  });

  it.each(['post', 'put', 'patch', 'delete'] as const)('쓰기 라우트 없음: %s 는 404', async (method) => {
    await auth(request(app.getHttpServer())[method]('/boms/duplicate-check')).expect(404);
    await auth(request(app.getHttpServer())[method](`/boms/duplicate-check/${A}`)).expect(404);
  });
});
