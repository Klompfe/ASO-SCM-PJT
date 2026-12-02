import * as path from 'path';
import * as fs from 'fs';

const TEST_DB_PATH = path.resolve(__dirname, '../test-db-outer-fabric-composition-fill-flow.sqlite');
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

// PR-264: 겉감 혼용률 채우기(서버) — 점검(읽기 전용)과 실행을 실제 API+DB 로 확인한다. 합성 값만, 네트워크 호출 0.
describe('겉감 혼용률 채우기 API (PR-264)', () => {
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
    const email = `outer-comp-${tag}@test.com`;
    await request(http()).post('/auth/register').send({ email, password: 'password123!', name: 'Outer Comp E2E' });
    token = (await request(http()).post('/auth/login').send({ email, password: 'password123!' }).expect(201)).body.data.accessToken;
  });

  afterAll(async () => {
    await app.close();
    if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
  });

  const ov = (styleNo: string) => ({ styleNo, factory: '베트남', totalQty: 100, buyer: 'PR264 Buyer', shipDate: '2026-02-03' });
  // 작지에서 만들어진 모양: 구분 '소재', 자재명은 파일의 이름과 다르다.
  const jakjiRows = (outer: Record<string, unknown> = {}) => [
    { category: '소재', itemName: `작지원단${tag}`, colorCode: 'BK', spec: 'W-150', consumption: 1.37, requiredQty: 137, sheetQty: 137, sheetQtyUnit: 'Y', ...outer },
    { category: '안감', itemName: `작지안감${tag}`, spec: 'L-110', consumption: 0.83, requiredQty: 83 },
    { category: '심지', itemName: `작지심지${tag}`, spec: 'I-90', consumption: 0.21, requiredQty: 21 },
    { category: '부자재', itemName: `작지라벨${tag}`, consumption: 1, requiredQty: 100 },
  ];
  // PR-266: 사전에 없는 약어(X/Y)는 이제 채우지 않으므로, 채울 수 있는 합성 값은 약어가 아닌 표기를 쓴다.
  const FILL = 'FIBERX 60%, FIBERY 40%';
  // MATERIAL LIST 파서가 내보내는 모양(colorOf·spec 문자열, 혼용률은 있을 때만).
  // composition 이 null 이면 파서처럼 필드 자체를 싣지 않는다.
  const fileRows = (composition: string | null = FILL, outer: Record<string, unknown> = {}) => [
    { category: '겉감\r\nOUT-SHELL', itemName: '겉감\r\nOUT-SHELL', colorOf: '', spec: 'W-150', consumption: 1.37, requiredQty: 137, ...(composition === null ? {} : { composition }), ...outer },
    { category: '안감\r\nLINING', itemName: '안감\r\nLINING', colorOf: '', spec: 'L-110', consumption: 0.83, requiredQty: 83, composition: 'Z 100%' },
    { category: 'INTERLINING', itemName: 'INTERLINING', colorOf: '', spec: 'I-90', consumption: 0.21, requiredQty: 21 },
    { category: 'MAIN LABEL', itemName: 'MAIN LABEL', colorOf: '', spec: '', consumption: 1, requiredQty: 100 },
  ];
  // 엑셀에서 만들어진 모양: 파일 행을 그대로 승인(commit)해 만든 BOM(겉감 혼용률만 비움, 안감은 값 있음).
  const excelSeedRows = () => fileRows(null);
  const otherFileRows = () => [
    { category: '겉감 OUT-SHELL', itemName: '겉감 OUT-SHELL', spec: 'W-137', consumption: 2.04, composition: 'P/Q=70/30' },
    { category: '안감', itemName: '안감 LINING', spec: 'L-122', consumption: 1.11 },
    { category: 'MAIN LABEL', itemName: 'MAIN LABEL', spec: '', consumption: 1 },
  ];

  const seed = async (styleNo: string, rows: object[] = jakjiRows()) => {
    await post('/mapping/commit').send({ styleNo, overviewData: ov(styleNo), bomItems: rows }).expect(201);
  };
  const body = (styleNo: string, bomItems: object[] = fileRows()) => ({ styleNo, bomItems });
  const data = async (url: string, payload: object) => (await post(url).send(payload).expect(200)).body.data;
  const bomRows = async (styleNo: string) =>
    (await dataSource.getRepository(Bom).findOneOrFail({ where: { style: { styleNo } }, relations: ['items', 'items.material'] })).items.sort((a, b) => a.id - b.id);
  const outerOf = async (styleNo: string) => (await bomRows(styleNo))[0];
  const setComposition = (id: number, composition: string | null) => dataSource.getRepository(BomItem).update(id, { composition: composition as string });
  // 모든 테이블의 모든 컬럼(외래키 포함)을 원문 그대로 읽는다.
  const snapshot = async () => {
    const out: Record<string, Record<string, unknown>[]> = {};
    for (const meta of dataSource.entityMetadatas) {
      const rows: Record<string, unknown>[] = await dataSource.query(`SELECT * FROM "${meta.tableName}"`);
      out[meta.tableName] = rows.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    }
    return out;
  };

  it.each([
    ['작지 모양', jakjiRows()],
    ['엑셀 모양', excelSeedRows()],
  ])('점검→실행→재점검(%s): composition 한 칸만 바뀌고 모든 테이블의 나머지 값은 그대로다', async (label, rows) => {
    const styleNo = `PR264-FLOW-${label === '작지 모양' ? 'J' : 'E'}-${tag}`;
    await seed(styleNo, rows as object[]);
    await seed(`PR264-BYSTANDER-${label === '작지 모양' ? 'J' : 'E'}-${tag}`, rows as object[]);
    const target = await outerOf(styleNo);
    expect(target.composition ?? null).toBeNull();

    const before = await snapshot();
    const checked = await data(CHECK, body(styleNo));
    expect(checked).toMatchObject({ styleNo, eligible: true, applied: false, targetBomItemId: target.id, outerRowIndex: 0, incomingComposition: FILL });
    expect(await snapshot()).toEqual(before); // 점검은 아무것도 쓰지 않는다

    const ran = await data(RUN, body(styleNo));
    expect(ran).toMatchObject({ styleNo, eligible: true, applied: true, updatedBomItemId: target.id });
    expect(ran.reason).toBeUndefined();

    const after = await snapshot();
    const table = dataSource.getMetadata(BomItem).tableName;
    const expected = { ...before, [table]: before[table].map((r) => (r.id === target.id ? { ...r, composition: FILL } : r)) };
    for (const name of Object.keys(expected)) {
      expect(after[name]).toHaveLength(expected[name].length);
      expect(after[name]).toEqual(expect.arrayContaining(expected[name]));
    }

    const again = await data(CHECK, body(styleNo));
    expect(again).toMatchObject({ eligible: false, applied: false, reason: 'ALREADY_FILLED_SAME', existingComposition: FILL });
    // 멱등: 두 번째 실행은 쓰기 0
    expect(await data(RUN, body(styleNo))).toMatchObject({ eligible: false, applied: false, reason: 'ALREADY_FILLED_SAME' });
    expect(await snapshot()).toEqual(after);
  });

  it('기존 값이 있으면 덮어쓰지 않는다(CONFLICT_DIFFERENT)', async () => {
    const styleNo = `PR264-CONFLICT-${tag}`;
    await seed(styleNo, jakjiRows({ composition: 'M/N=80/20' }));
    const before = await snapshot();
    expect(await data(RUN, body(styleNo))).toMatchObject({ applied: false, reason: 'CONFLICT_DIFFERENT', existingComposition: 'M/N=80/20', incomingComposition: FILL });
    expect(await snapshot()).toEqual(before);
  });

  it('실행은 점검 결과를 믿지 않는다: 점검 뒤에 값이 채워지면 쓰지 않는다', async () => {
    const styleNo = `PR264-STALE-${tag}`;
    await seed(styleNo);
    expect((await data(CHECK, body(styleNo))).eligible).toBe(true);
    const target = await outerOf(styleNo);
    await request(http()).patch(`/boms/items/${target.id}`).set('Authorization', `Bearer ${token}`).send({ composition: 'HAND 100%' }).expect(200);
    const before = await snapshot();
    expect(await data(RUN, body(styleNo))).toMatchObject({ applied: false, reason: 'CONFLICT_DIFFERENT' });
    expect(await snapshot()).toEqual(before);
  });

  it.each([['NULL', null], ['자리표시자', '-']])('판정과 갱신 사이에 값이 바뀌면(읽은 값 %s) 조건부 UPDATE 가 0행이라 CHANGED_DURING_RUN', async (_label, previous) => {
    const styleNo = `PR264-RACE-${previous === null ? 'N' : 'P'}-${tag}`;
    await seed(styleNo);
    const target = await outerOf(styleNo);
    await setComposition(target.id, previous);
    // 서비스가 행을 읽은 직후(판정 전) 같은 연결로 값을 바꿔 "그 사이에 바뀐" 상황을 만든다.
    const original = dataSource.createQueryRunner.bind(dataSource);
    const spy = jest.spyOn(dataSource, 'createQueryRunner').mockImplementationOnce((...args) => {
      const runner = original(...args);
      const find = runner.manager.find.bind(runner.manager);
      (runner.manager as any).find = async (entity: unknown, options: unknown) => {
        const result = await find(entity as never, options as never);
        if (entity === Bom) await runner.query(`UPDATE "bom_item_details" SET composition = 'RACE 100%' WHERE id = ${target.id}`);
        return result;
      };
      return runner;
    });
    try {
      const res = await data(RUN, body(styleNo));
      expect(res).toMatchObject({ applied: false, eligible: false, reason: 'CHANGED_DURING_RUN' });
    } finally {
      spy.mockRestore();
    }
    // 끼워 넣은 변경은 같은 트랜잭션이라 롤백된다. 핵심은 엑셀 값이 쓰이지 않았다는 것.
    expect((await outerOf(styleNo)).composition ?? null).toBe(previous);
  });

  it.each([null, '', '   ', '-'])('비어 있는 기존 값(%p)은 채운다', async (previous) => {
    const styleNo = `PR264-EMPTY-${JSON.stringify(previous).replace(/\W/g, '')}${String(previous).length}-${tag}`;
    await seed(styleNo);
    await setComposition((await outerOf(styleNo)).id, previous);
    expect(await data(RUN, body(styleNo))).toMatchObject({ applied: true, eligible: true });
    expect((await outerOf(styleNo)).composition).toBe(FILL);
  });

  // PR-266: 약어 모양인데 풀 수 없는 값(X/Y=…, a/b/c=…)은 채우지 않는다 — 아래 "PR-266" 테스트가 거부를 확인한다. 약어가 아닌 값은 이전처럼 그대로 저장한다.
  it.each(['FIBERX 100%', 'SYNTHETIC BLEND 60%, OTHER 40%', 'X 60 Y 40', 'Xy 60% Z 40%'])('값 %p 은 변형 없이(앞뒤 공백만 제거) 저장한다', async (value) => {
    const styleNo = `PR264-RAW-${value.replace(/\W/g, '')}-${tag}`;
    await seed(styleNo);
    await data(RUN, body(styleNo, fileRows(`  ${value}  `)));
    expect((await outerOf(styleNo)).composition).toBe(value);
  });

  it('부적격이면 아무것도 쓰지 않고 사유 코드를 돌려준다', async () => {
    const full = `PR264-NO-${tag}`;
    await seed(full);
    const stub = `PR264-STUB-${tag}`;
    await post('/mapping/commit').send({ styleNo: stub, overviewData: ov(stub), bomItems: [] }).expect(201);
    const none = `PR264-NOOUTER-${tag}`;
    await seed(none, jakjiRows().slice(1));
    const two = `PR264-TWO-${tag}`;
    await seed(two, [...jakjiRows(), { category: '겉감', itemName: `겉감둘${tag}`, spec: 'W-150', consumption: 1.37 }]);
    const before = await snapshot();
    const cases: [object, string][] = [
      [body(`PR264-NEVER-${tag}`), 'NOT_REGISTERED'],
      [body(stub), 'NO_BOM'],
      [body(none), 'NO_OUTER_FABRIC_ROW'],
      // PR-269: 기존 겉감 2줄은 이제 색상 짝짓기 경로로 넘어간다. 이 요청은 파일 겉감이 1줄뿐이라 줄 수 불일치로 거부된다(여전히 쓰지 않음).
      // MULTIPLE_OUTER_FABRIC_ROWS 자체는 판정 함수 단위 테스트(outer-fabric-composition-fill.util.spec.ts)가 계속 확인한다.
      [body(two), 'OUTER_ROW_COUNT_MISMATCH'],
      [body(full, fileRows().slice(1)), 'INCOMING_OUTER_FABRIC_NOT_ONE'],
      // PR-269: 파일 겉감이 2줄 이상이면(기존 1줄) 새 경로의 줄 수 불일치로 거부된다. 파일 겉감 0줄은 위 사례처럼 그대로 INCOMING_OUTER_FABRIC_NOT_ONE.
      [body(full, [...fileRows(), fileRows()[0]]), 'OUTER_ROW_COUNT_MISMATCH'],
      [body(full, fileRows('  -  ')), 'NO_INCOMING_COMPOSITION'],
      [body(full, fileRows(null)), 'NO_INCOMING_COMPOSITION'],
      [body(full, fileRows(null, { composition: '' })), 'NO_INCOMING_COMPOSITION'],
      [body(full, fileRows('X/Y=60/40', { spec: 'W-137' })), 'FILE_MISMATCH'],
      [body(full, fileRows('X/Y=60/40', { consumption: 2.04 })), 'FILE_MISMATCH'],
      [body(full, otherFileRows()), 'FILE_MISMATCH'],
      [body(full, []), 'INVALID_INPUT'],
    ];
    for (const [payload, reason] of cases) {
      for (const url of [CHECK, RUN]) {
        expect(await data(url, payload)).toMatchObject({ eligible: false, applied: false, reason });
      }
    }
    expect(await snapshot()).toEqual(before);
  });

  it('동시 실행 두 개가 겹쳐도 적용은 한 번뿐이다', async () => {
    const styleNo = `PR264-CONC-${tag}`;
    await seed(styleNo);
    const results = await Promise.all([post(RUN).send(body(styleNo)), post(RUN).send(body(styleNo))]);
    // 한 요청은 적용되고 다른 요청은 거부 또는 실패(SQLite 단일 연결의 트랜잭션 충돌).
    expect(results.filter((r) => r.status === 200 && r.body.data.applied === true)).toHaveLength(1);
    expect((await outerOf(styleNo)).composition).toBe(FILL);
  });

  it('채운 스타일은 겉감 점검의 "혼용률 비어 있음"에서 빠진다', async () => {
    const styleNo = `PR264-AUD-${tag}`;
    await seed(styleNo);
    const status = async () => (await get(`/boms/outer-fabric-audit?q=${styleNo}`).expect(200)).body.data.items.find((i: any) => i.styleNo === styleNo)?.status;
    expect(await status()).toBe('blank');
    await data(RUN, body(styleNo));
    expect(await status()).toBeUndefined();
  });

  // ── PR-266: 약어 풀이 ──────────────────────────────────────────────
  it('PR-266: 빈 칸 + 약어 엑셀 → 점검이 원문과 풀이값을 알려 주고, 실행하면 풀이값이 저장된다', async () => {
    const styleNo = `PR266-EXP-${tag}`;
    await seed(styleNo);
    const checked = await data(CHECK, body(styleNo, fileRows(' p/sp=70/30% ')));
    expect(checked).toMatchObject({
      eligible: true, applied: false, incomingComposition: 'POLYESTER 70%, POLYURETHANE 30%',
      sourceComposition: 'p/sp=70/30%', expandedComposition: 'POLYESTER 70%, POLYURETHANE 30%', expansionStatus: 'EXPANDED',
    });
    expect((await outerOf(styleNo)).composition ?? null).toBeNull();
    expect(await data(RUN, body(styleNo, fileRows(' p/sp=70/30% ')))).toMatchObject({ applied: true, eligible: true });
    expect((await outerOf(styleNo)).composition).toBe('POLYESTER 70%, POLYURETHANE 30%');
    expect(await data(RUN, body(styleNo, fileRows('P/SP=70/30')))).toMatchObject({ applied: false, reason: 'ALREADY_FILLED_SAME' });
  });

  it('PR-266: 표기만 다른 기존 값은 이미 채워짐(기존 표기 불변), 비율이 다르면 다른 값(불변)', async () => {
    const styleNo = `PR266-EQ-${tag}`;
    await seed(styleNo);
    await setComposition((await outerOf(styleNo)).id, 'POLYESTER 70, POLYURETHANE 30%');
    const before = await snapshot();
    for (const url of [CHECK, RUN]) {
      expect(await data(url, body(styleNo, fileRows('P/SP=70/30%')))).toMatchObject({ applied: false, eligible: false, reason: 'ALREADY_FILLED_SAME', existingComposition: 'POLYESTER 70, POLYURETHANE 30%' });
      expect(await data(url, body(styleNo, fileRows('P/SP=75/25%')))).toMatchObject({ applied: false, eligible: false, reason: 'CONFLICT_DIFFERENT' });
    }
    expect(await snapshot()).toEqual(before);
  });

  it.each(['X/Y=60/40', 'a/b/c=50/30/20', 'P/SP=70/20', 'P/Q=70/30', 'P/SP=100'])('PR-266: 해석할 수 없는 약어 %p 는 점검·실행 모두 거부하고 DB 는 그대로다', async (value) => {
    const styleNo = `PR266-UNR-${value.replace(/\W/g, '')}-${tag}`;
    await seed(styleNo);
    const before = await snapshot();
    for (const url of [CHECK, RUN]) {
      const res = await data(url, body(styleNo, fileRows(value)));
      expect(res).toMatchObject({ eligible: false, applied: false, reason: 'COMPOSITION_UNRECOGNIZED', sourceComposition: value, expandedComposition: null, expansionStatus: 'UNRECOGNIZED' });
      expect(typeof res.expansionDetail).toBe('string');
      expect(res.incomingComposition).toBeUndefined();
    }
    expect(await snapshot()).toEqual(before);
  });

  // ── PR-266: 저장 경로 ──────────────────────────────────────────────
  it('PR-266 저장: commit 새 행·기존 빈 행은 풀어 저장하고 알린다, 해석 불가는 원문 그대로, 형식만 다르면 불변, 안감 기본값 불변', async () => {
    const styleNo = `PR266-SAVE-${tag}`;
    const rows = (outer: string | undefined, extra: object[] = []) => [
      { category: '겉감', itemName: `저장겉감${tag}`, consumption: 1, ...(outer === undefined ? {} : { composition: outer }) },
      ...extra,
    ];
    const commit = async (bomItems: object[]) => (await post('/mapping/commit').send({ styleNo, overviewData: ov(styleNo), bomItems }).expect(201)).body.data;
    const codes = (r: { notices: { code: string }[] }) => r.notices.map((n) => n.code).filter((c) => c.includes('COMPOSITION'));

    const first = await commit(rows('P/SP=70/30%', [
      { category: '배색', itemName: `저장배색${tag}`, consumption: 1, composition: 'P/Q=70/30' },
      { category: '안감', itemName: `저장안감${tag}`, consumption: 1 },
      { category: '심지', itemName: `저장심지${tag}`, consumption: 1 },
    ]));
    let saved = await bomRows(styleNo);
    expect(saved.map((r) => r.composition ?? null)).toEqual(['POLYESTER 70%, POLYURETHANE 30%', 'P/Q=70/30', 'POLYESTER 100%', null]);
    expect(codes(first)).toEqual(['COMPOSITION_ABBREVIATION_EXPANDED', 'LINING_COMPOSITION_DEFAULT']);
    expect(first.warnings.some((w: string) => w.includes('혼용률 약어를 풀어 저장했습니다(원문: P/SP=70/30%'))).toBe(true);

    // 표기만 다른 값 → 불변, 알림 없음
    await setComposition(saved[0].id, 'polyester 70, polyurethane 30');
    expect(codes(await commit(rows('P/SP=70/30%')))).toEqual([]);
    expect((await outerOf(styleNo)).composition).toBe('polyester 70, polyurethane 30');
    // 비율이 다르면 유지, 빈 값은 보존
    expect(codes(await commit(rows('P/SP=75/25')))).toEqual(['COMPOSITION_DIFF_KEPT']);
    await commit(rows(undefined));
    expect((await outerOf(styleNo)).composition).toBe('polyester 70, polyurethane 30');
    // 비어 있던 기존 행 → 풀어서 채움
    await setComposition(saved[0].id, null);
    expect(codes(await commit(rows('p/sp=75/25')))).toEqual(['COMPOSITION_ABBREVIATION_EXPANDED', 'COMPOSITION_FILLED']);
    expect((await outerOf(styleNo)).composition).toBe('POLYESTER 75%, POLYURETHANE 25%');
    // 사람이 "새 값으로 바꾸기"를 고른 행은 이전처럼 교체한다(풀이값)
    const replaced = await post('/mapping/commit').send({ styleNo, overviewData: ov(styleNo), bomItems: rows('W 100%'), decisions: { incoming: [{ index: 0, action: 'update', overwriteComposition: true }] } }).expect(201);
    expect(codes(replaced.body.data)).toEqual(['COMPOSITION_ABBREVIATION_EXPANDED']);
    saved = await bomRows(styleNo);
    expect(saved[0].composition).toBe('WOOL 100%');
  });

  it('PR-266 저장: reconcile 의 OVERWRITE·REPLACE·ADD 도 풀어 저장하고, 해석 불가는 원문 그대로다', async () => {
    const styleNo = `PR266-REC-${tag}`;
    await seed(styleNo);
    const [outer, lining, wadding] = await bomRows(styleNo);
    await setComposition(lining.id, null); // 처음 저장 때 붙은 안감 기본값을 비운다(기존 값이 있으면 유지되는 것이 규칙)
    await setComposition(wadding.id, 'COTTON 100%');
    const res = await post('/mapping/bom-reconcile').send({
      styleNo,
      actions: [
        { type: 'OVERWRITE', bomItemId: outer.id, newItem: { itemName: outer.material.name, composition: 'P/SP=70/30' } },
        { type: 'REPLACE', bomItemId: lining.id, newItem: { itemName: `교체안감${tag}`, composition: 'N 100%' } },
        { type: 'OVERWRITE', bomItemId: wadding.id, newItem: { itemName: wadding.material.name, composition: 'C 100' } },
        { type: 'ADD', newItem: { itemName: `추가A${tag}`, category: '배색', composition: 'R/N/SP=50/45/5' } },
        { type: 'ADD', newItem: { itemName: `추가B${tag}`, category: '배색', composition: 'P/Q=70/30' } },
      ],
    }).expect(201);
    const after = await bomRows(styleNo);
    const by = (name: string) => after.find((r) => r.material.name === name)?.composition ?? null;
    expect(after.find((r) => r.id === outer.id)!.composition).toBe('POLYESTER 70%, POLYURETHANE 30%');
    expect(after.find((r) => r.id === lining.id)!.composition).toBe('NYLON 100%');
    expect(after.find((r) => r.id === wadding.id)!.composition).toBe('COTTON 100%'); // 표기만 다름 → 불변
    expect(by(`추가A${tag}`)).toBe('RAYON 50%, NYLON 45%, POLYURETHANE 5%');
    expect(by(`추가B${tag}`)).toBe('P/Q=70/30');
    const warnings: string[] = res.body.data.warnings;
    expect(warnings.filter((w) => w.includes('혼용률 약어를 풀어 저장했습니다'))).toHaveLength(3);
    expect(warnings.some((w) => w.includes('혼용률이 기존 값과 달라'))).toBe(false);
  });

  it('입력 형식 오류·허용하지 않는 필드는 400, 인증이 없으면 401', async () => {
    for (const url of [CHECK, RUN]) {
      await post(url).send({ styleNo: 'X' }).expect(400);
      await post(url).send({ bomItems: [] }).expect(400);
      await post(url).send({ styleNo: 'X', bomItems: [{ category: '겉감' }] }).expect(400);
      await post(url).send({ styleNo: 'X', bomItems: [{ ...fileRows()[0], unknownField: 1 }] }).expect(400);
      await post(url).send({ styleNo: 'X', bomItems: fileRows(), force: true }).expect(400);
      await post(url).send({ styleNo: 'X', bomItems: fileRows('A'.repeat(501)) }).expect(400);
      await request(http()).post(url).send(body('X')).expect(401);
    }
  });
});
