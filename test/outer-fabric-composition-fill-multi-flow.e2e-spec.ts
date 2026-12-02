import * as path from 'path';
import * as fs from 'fs';

const TEST_DB_PATH = path.resolve(__dirname, '../test-db-outer-fabric-composition-fill-multi-flow.sqlite');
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

// PR-269: 겉감 혼용률 채우기 — 겉감 계열이 색상별로 여러 줄인 스타일(서버). 점검(읽기 전용)과 실행을 실제 API+DB(SQLite)로 확인한다.
// 합성 값만(색상은 일반 이름), 네트워크 호출 0.
describe('겉감 혼용률 채우기 — 색상별 여러 줄 (PR-269)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let token: string;
  const tag = Date.now();
  const http = () => app.getHttpServer();
  const post = (url: string) => request(http()).post(url).set('Authorization', `Bearer ${token}`);
  const get = (url: string) => request(http()).get(url).set('Authorization', `Bearer ${token}`);
  const CHECK = '/mapping/outer-fabric-composition-fill/check';
  const RUN = '/mapping/outer-fabric-composition-fill';

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    await app.init();
    dataSource = moduleFixture.get(DataSource);
    const email = `outer-multi-${tag}@test.com`;
    await request(http()).post('/auth/register').send({ email, password: 'password123!', name: 'Outer Multi E2E' });
    token = (await request(http()).post('/auth/login').send({ email, password: 'password123!' }).expect(201)).body.data.accessToken;
  });

  afterAll(async () => {
    await app.close();
    if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
  });

  const ov = (styleNo: string) => ({ styleNo, factory: '베트남', totalQty: 100, buyer: 'PR269 Buyer', shipDate: '2026-02-03' });
  // 작지에서 만든 모양: 구분 '소재' 3줄(색상 표기가 약자·혼합), 줄마다 규격·요척이 같다. 자재명은 줄마다 달라 별도 행이다.
  const jakjiRows = (colors = ['BE', 'GREY GY', 'DARK BLACK']) => [
    ...colors.map((colorCode, i) => ({ category: '소재', itemName: `작지원단${i}-${tag}`, colorCode, spec: 'W-150', consumption: 1.37, requiredQty: 137, sheetQty: 137, sheetQtyUnit: 'Y' })),
    { category: '안감', itemName: `작지안감${tag}`, spec: 'L-110', consumption: 0.83, requiredQty: 83 },
    { category: '심지', itemName: `작지심지${tag}`, spec: 'I-90', consumption: 0.21, requiredQty: 21 },
    { category: '부자재', itemName: `작지라벨${tag}`, consumption: 1, requiredQty: 100 },
  ];
  // MATERIAL LIST 파서가 내보내는 모양(색상은 colorOf, 혼용률은 있을 때만).
  const fileRows = (comps: (string | null)[] = ['P/SP=70/30', 'P/SP=70/30', 'P/SP=70/30'], colors = ['BEIGE', 'GREY', 'BLACK'], over: Record<number, Record<string, unknown>> = {}) => [
    ...colors.map((colorOf, i) => ({
      category: '겉감\r\nOUT-SHELL', itemName: '겉감\r\nOUT-SHELL', colorOf, spec: 'W-150', consumption: 1.37, requiredQty: 137,
      ...(comps[i] === null ? {} : { composition: comps[i] }), ...over[i],
    })),
    { category: '안감\r\nLINING', itemName: '안감\r\nLINING', colorOf: '', spec: 'L-110', consumption: 0.83, requiredQty: 83, composition: 'Z 100%' },
    { category: 'INTERLINING', itemName: 'INTERLINING', colorOf: '', spec: 'I-90', consumption: 0.21, requiredQty: 21 },
    { category: 'MAIN LABEL', itemName: 'MAIN LABEL', colorOf: '', spec: '', consumption: 1, requiredQty: 100 },
  ];
  const seed = async (styleNo: string, rows: object[] = jakjiRows()) => {
    await post('/mapping/commit').send({ styleNo, overviewData: ov(styleNo), bomItems: rows }).expect(201);
  };
  const body = (styleNo: string, bomItems: object[] = fileRows()) => ({ styleNo, bomItems });
  const data = async (url: string, payload: object) => (await post(url).send(payload).expect(200)).body.data;
  const bomRows = async (styleNo: string) =>
    (await dataSource.getRepository(Bom).findOneOrFail({ where: { style: { styleNo } }, relations: ['items', 'items.material'] })).items.sort((a, b) => a.id - b.id);
  const outerRows = async (styleNo: string) => (await bomRows(styleNo)).filter((r) => r.category === '소재');
  const compositions = async (styleNo: string) => (await outerRows(styleNo)).map((r) => r.composition ?? null);
  const setComposition = (id: number, composition: string | null) => dataSource.getRepository(BomItem).update(id, { composition: composition as string });
  const snapshot = async () => {
    const out: Record<string, Record<string, unknown>[]> = {};
    for (const meta of dataSource.entityMetadatas) {
      const rows: Record<string, unknown>[] = await dataSource.query(`SELECT * FROM "${meta.tableName}"`);
      out[meta.tableName] = rows.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    }
    return out;
  };
  const POLY = 'POLYESTER 70%, POLYURETHANE 30%';

  it('점검→실행→재점검: 3줄이 풀이값으로 채워지고, 혼용률 칸 3개 외에는 어떤 테이블의 어떤 값도 바뀌지 않는다', async () => {
    const styleNo = `PR269-FLOW-${tag}`;
    await seed(styleNo);
    await seed(`PR269-BYSTANDER-${tag}`);
    const targets = await outerRows(styleNo);
    expect(targets).toHaveLength(3);
    expect(targets.map((r) => r.colorCode)).toEqual(['BE', 'GREY GY', 'DARK BLACK']);
    expect(await compositions(styleNo)).toEqual([null, null, null]);

    const before = await snapshot();
    const checked = await data(CHECK, body(styleNo));
    expect(checked).toMatchObject({ styleNo, eligible: true, applied: false, matchMode: 'multi', multi: { existingCount: 3, incomingCount: 3, fillCount: 3 } });
    expect(checked.rows.map((r: any) => [r.bomItemId, r.incomingIndex, r.matchBasis, r.status, r.incomingComposition])).toEqual([
      [targets[0].id, 0, 'abbr', 'fill', POLY],
      [targets[1].id, 1, 'exact', 'fill', POLY],
      [targets[2].id, 2, 'exact', 'fill', POLY],
    ]);
    expect(checked.targetBomItemId).toBeUndefined();
    expect(await snapshot()).toEqual(before); // 점검은 아무것도 쓰지 않는다

    const ran = await data(RUN, body(styleNo));
    expect(ran).toMatchObject({ styleNo, eligible: true, applied: true, updatedBomItemIds: targets.map((t) => t.id) });
    expect(ran.reason).toBeUndefined();
    expect(await compositions(styleNo)).toEqual([POLY, POLY, POLY]);

    const after = await snapshot();
    const table = dataSource.getMetadata(BomItem).tableName;
    const ids = new Set(targets.map((t) => t.id));
    const expected = { ...before, [table]: before[table].map((r) => (ids.has(r.id as number) ? { ...r, composition: POLY } : r)) };
    for (const name of Object.keys(expected)) {
      expect(after[name]).toHaveLength(expected[name].length);
      expect(after[name]).toEqual(expect.arrayContaining(expected[name]));
    }

    // 값은 BOM 조회로도 보인다.
    const viaApi = (await get(`/boms?styleNo=${styleNo}`).expect(200)).body.data.items.filter((i: any) => i.category === '소재');
    expect(viaApi.map((i: any) => i.composition)).toEqual([POLY, POLY, POLY]);

    // 멱등: 재점검은 채울 줄 0, 두 번째 실행은 쓰기 0
    expect(await data(CHECK, body(styleNo))).toMatchObject({ eligible: false, applied: false, reason: 'ALREADY_FILLED_SAME', multi: { fillCount: 0 } });
    expect(await data(RUN, body(styleNo))).toMatchObject({ eligible: false, applied: false, reason: 'ALREADY_FILLED_SAME' });
    expect(await snapshot()).toEqual(after);
  });

  it('파일의 줄 순서가 달라도 색상으로 올바른 줄에 채운다(줄마다 값이 다름)', async () => {
    const styleNo = `PR269-ORDER-${tag}`;
    await seed(styleNo);
    // 파일 순서: BLACK, BEIGE, GREY — 값: 각각 N / P / C
    const rows = fileRows(['N 100%', 'P 100%', 'C 100%'], ['BLACK', 'BEIGE', 'GREY']);
    await data(RUN, body(styleNo, rows));
    // 시스템 순서는 BE(BEIGE) / GREY GY / DARK BLACK
    expect(await compositions(styleNo)).toEqual(['POLYESTER 100%', 'COTTON 100%', 'NYLON 100%']);
  });

  it('일부 줄은 이미 같은 값·다른 값이면 그 줄은 그대로 두고 나머지만 채운다', async () => {
    const styleNo = `PR269-PARTIAL-${tag}`;
    await seed(styleNo);
    const [a, , c] = await outerRows(styleNo);
    await setComposition(a.id, 'POLYURETHANE 30%, POLYESTER 70%'); // 표기만 다른 같은 값
    await setComposition(c.id, 'WOOL 100%'); // 다른 값
    const checked = await data(CHECK, body(styleNo));
    expect(checked.rows.map((r: any) => r.status)).toEqual(['ALREADY_FILLED_SAME', 'fill', 'CONFLICT_DIFFERENT']);
    const ran = await data(RUN, body(styleNo));
    expect(ran).toMatchObject({ applied: true, eligible: true });
    expect(ran.updatedBomItemIds).toHaveLength(1);
    expect(await compositions(styleNo)).toEqual(['POLYURETHANE 30%, POLYESTER 70%', POLY, 'WOOL 100%']);
  });

  it('엑셀 한 줄이 비었거나 해석 불가 약어이면 그 줄만 건너뛰고 나머지를 채운다', async () => {
    const styleNo = `PR269-SKIP-${tag}`;
    await seed(styleNo);
    const checked = await data(CHECK, body(styleNo, fileRows([null, 'P/SP=70/30', 'X/Y=70/30'])));
    expect(checked.rows.map((r: any) => r.status)).toEqual(['NO_INCOMING_COMPOSITION', 'fill', 'COMPOSITION_UNRECOGNIZED']);
    await data(RUN, body(styleNo, fileRows([null, 'P/SP=70/30', 'X/Y=70/30'])));
    expect(await compositions(styleNo)).toEqual([null, POLY, null]);
  });

  it('채울 줄이 0줄이면 eligible:false 이고 아무것도 쓰지 않는다', async () => {
    const styleNo = `PR269-NONE-${tag}`;
    await seed(styleNo);
    const before = await snapshot();
    for (const url of [CHECK, RUN]) {
      expect(await data(url, body(styleNo, fileRows([null, null, null])))).toMatchObject({ eligible: false, applied: false, reason: 'NO_INCOMING_COMPOSITION' });
    }
    expect(await snapshot()).toEqual(before);
  });

  it('부적격(줄 수·색상·가드)이면 점검과 실행 모두 쓰지 않고 사유 코드를 돌려준다', async () => {
    const styleNo = `PR269-NO-${tag}`;
    await seed(styleNo);
    const eight = jakjiRows(['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8', 'C9']);
    const nine = `PR269-NINE-${tag}`;
    await seed(nine, eight);
    const nineFile = fileRows(Array(9).fill('P 100%'), ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8', 'C9']);
    const dup = `PR269-DUP-${tag}`;
    await seed(dup, jakjiRows(['BEIGE', 'BEIGE', 'GREY']));
    const grey = `PR269-AMBIG-${tag}`;
    await seed(grey, jakjiRows(['GR', 'GE', 'BK']));
    const before = await snapshot();
    const cases: [object, string][] = [
      [body(styleNo, fileRows().filter((_r, i) => i !== 0)), 'OUTER_ROW_COUNT_MISMATCH'], // 파일 겉감 2줄 vs 기존 3줄
      [body(styleNo, fileRows(undefined, ['BEIGE', 'GREY', 'RED'])), 'OUTER_COLOR_NO_MATCH'],
      [body(styleNo, fileRows(undefined, ['RED', 'BLUE', 'PINK'])), 'OUTER_COLOR_NO_MATCH'], // 순서만 같고 색상이 다름
      [body(styleNo, fileRows(undefined, ['BEIGE', 'GREY', ''])), 'OUTER_COLOR_NO_MATCH'], // 색상 없음이 섞임
      [body(nine, nineFile), 'OUTER_ROWS_TOO_MANY'],
      [body(dup, fileRows(undefined, ['BEIGE', 'BEIGE', 'GREY'])), 'OUTER_COLOR_AMBIGUOUS'], // 같은 색 두 줄
      [body(grey, fileRows(undefined, ['GREEN', 'GREY', 'BLACK'])), 'OUTER_COLOR_AMBIGUOUS'], // 약자가 여러 색에 맞음
      [body(styleNo, fileRows(undefined, undefined, { 1: { spec: 'W-137' } })), 'FILE_MISMATCH'],
      [body(styleNo, fileRows(undefined, undefined, { 2: { consumption: 2.04 } })), 'FILE_MISMATCH'],
      [body(styleNo, fileRows().map((r, i) => (i >= 3 ? { ...r, spec: 'Q-9', consumption: 9.9 } : r))), 'FILE_MISMATCH'], // 나머지 행이 다름
    ];
    for (const [payload, reason] of cases) {
      for (const url of [CHECK, RUN]) {
        const res = await data(url, payload);
        expect(res).toMatchObject({ eligible: false, applied: false, reason, matchMode: 'multi' });
        expect(res.message).toEqual(expect.any(String));
      }
    }
    expect(await snapshot()).toEqual(before);
  });

  it('실행 도중 한 줄에서 DB 오류가 나면 이미 갱신한 줄도 롤백되어 DB 가 그대로다(부분 적용 없음)', async () => {
    const styleNo = `PR269-ROLLBACK-${tag}`;
    await seed(styleNo);
    const rows = await outerRows(styleNo);
    const before = await snapshot();
    // 세 번째 줄의 갱신만 DB 가 거부하도록 한다(앞의 두 줄 갱신은 이미 실행된 뒤다).
    await dataSource.query(`CREATE TRIGGER pr269_abort BEFORE UPDATE ON "bom_item_details" WHEN NEW.id = ${rows[2].id} BEGIN SELECT RAISE(ABORT, 'PR269 합성 오류'); END;`);
    try {
      await post(RUN).send(body(styleNo)).expect(500);
    } finally {
      await dataSource.query('DROP TRIGGER IF EXISTS pr269_abort');
    }
    expect(await snapshot()).toEqual(before);
    expect(await compositions(styleNo)).toEqual([null, null, null]);
    // 오류가 사라지면 정상 실행된다.
    expect(await data(RUN, body(styleNo))).toMatchObject({ applied: true, eligible: true });
    expect(await compositions(styleNo)).toEqual([POLY, POLY, POLY]);
  });

  it('1줄 경로는 그대로다: 겉감 1줄 + 파일 1줄은 이전과 같은 응답(새 필드 없음)', async () => {
    const styleNo = `PR269-SINGLE-${tag}`;
    await seed(styleNo, jakjiRows(['BE']));
    const file = fileRows(['FIBERX 60%, FIBERY 40%'], ['BEIGE']);
    const target = (await outerRows(styleNo))[0];
    const checked = await data(CHECK, body(styleNo, file));
    expect(checked).toMatchObject({ eligible: true, applied: false, targetBomItemId: target.id, outerRowIndex: 0, incomingComposition: 'FIBERX 60%, FIBERY 40%' });
    expect(checked.matchMode).toBeUndefined();
    expect(checked.rows).toBeUndefined();
    expect(checked.multi).toBeUndefined();
    const ran = await data(RUN, body(styleNo, file));
    expect(ran).toMatchObject({ applied: true, eligible: true, updatedBomItemId: target.id });
    expect(ran.updatedBomItemIds).toBeUndefined();
    expect(await compositions(styleNo)).toEqual(['FIBERX 60%, FIBERY 40%']);
  });

  it('입력 형식 오류는 400, 인증이 없으면 401', async () => {
    await post(CHECK).send({ styleNo: 'X' }).expect(400);
    await request(http()).post(RUN).send(body('X')).expect(401);
  });
});
