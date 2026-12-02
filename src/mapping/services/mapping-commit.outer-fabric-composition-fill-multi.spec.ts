import { MappingCommitService } from './mapping-commit.service';

// PR-269: 겉감 계열이 색상별로 여러 줄인 스타일의 채우기 — 점검은 쓰기 0, 실행의 쓰기는 'fill' 줄의 composition 한 칸뿐이고
// 줄마다 읽은 값 그대로일 때만 갱신하며, 한 줄이라도 0행이면 전체 롤백한다 — mock 으로 확인한다. 합성 값만.
describe('MappingCommitService 겉감 혼용률 채우기 — 다중 줄 (PR-269)', () => {
  const WRITE = ['save', 'insert', 'update', 'delete', 'remove', 'softDelete', 'upsert', 'query', 'increment', 'decrement'];

  type Opts = { compositions?: (string | null)[]; affected?: (number | undefined)[]; style?: unknown; lockType?: string; throwAt?: number };
  function build(opts: Opts = {}) {
    const calls: string[] = [];
    const updates: { id?: number; set?: unknown; conds: string[]; params: unknown[] }[] = [];
    const comps = opts.compositions ?? [null, null, null];
    const style = 'style' in opts ? opts.style : { styleNo: 'S1' };
    const colors = ['BE', 'GREY GY', 'DARK BLACK'];
    const items = [
      ...comps.map((c, i) => ({ id: 10 + i, category: '소재', colorCode: colors[i], spec: 'W-150', consumption: '1.37', composition: c })),
      { id: 20, category: '안감', colorCode: 'N/A', spec: 'L-110', consumption: '0.83', composition: null },
      { id: 21, category: '심지', colorCode: 'N/A', spec: 'I-90', consumption: '0.21', composition: null },
    ];
    const boms = [{ id: 1, isActive: true, items }];
    // 잠금 조회(setLock)도 같은 빌더를 쓰므로 update() 전에 where() 가 불려도 안전하게 받는다.
    let cur: { id?: number; set?: unknown; conds: string[]; params: unknown[] } = { conds: [], params: [] };
    const qb: any = {
      update: () => { cur = { conds: [], params: [] }; return qb; },
      set: (v: unknown) => { cur.set = v; return qb; },
      where: (w: string, p?: { id: number }) => { cur.conds.push(w); if (p) cur.id = p.id; return qb; },
      andWhere: (w: string, p?: unknown) => { cur.conds.push(w); if (p) cur.params.push(p); return qb; },
      setLock: () => qb,
      getOne: async () => ({}),
      execute: async () => {
        updates.push(cur);
        calls.push('execute');
        if (opts.throwAt === updates.length) throw new Error('합성 DB 오류');
        const affected = opts.affected ? opts.affected[updates.length - 1] : 1;
        return { affected };
      },
    };
    const manager: any = { findOne: async () => style, find: async () => boms, createQueryBuilder: () => qb };
    for (const m of WRITE) manager[m] = () => { throw new Error(`쓰기 호출 금지: ${m}`); };
    const runner: any = {
      manager,
      isTransactionActive: false,
      connect: async () => undefined,
      release: async () => { calls.push('release'); },
      startTransaction: async () => { calls.push('startTransaction'); runner.isTransactionActive = true; },
      commitTransaction: async () => { calls.push('commit'); runner.isTransactionActive = false; },
      rollbackTransaction: async () => { calls.push('rollback'); runner.isTransactionActive = false; },
    };
    const dataSource: any = { createQueryRunner: () => runner, options: { type: opts.lockType ?? 'sqlite' } };
    return { service: new MappingCommitService(dataSource), calls, updates, manager };
  }

  const fileRow = (category: string, colorOf: string, spec: string, consumption: number, composition?: string) => ({
    category, itemName: `${category} ${colorOf}`.trim(), colorOf, spec, consumption, ...(composition === undefined ? {} : { composition }),
  });
  const payload = (comps: (string | undefined)[] = ['P/SP=70/30', 'P 100%', 'FIBERX 60%, FIBERY 40%']) =>
    ({
      styleNo: 'S1',
      bomItems: [
        fileRow('겉감', 'GREY', 'W-150', 1.37, comps[1]),
        fileRow('겉감', 'BEIGE', 'W-150', 1.37, comps[0]),
        fileRow('겉감', 'BLACK', 'W-150', 1.37, comps[2]),
        fileRow('안감', '', 'L-110', 0.83),
        fileRow('심지', '', 'I-90', 0.21),
      ],
    }) as never;

  it('점검: 트랜잭션을 열지 않고 쓰지 않는다. 줄별 결과와 짝(순서가 달라도 색상으로)이 응답에 있다', async () => {
    const { service, calls, updates } = build();
    const res = await service.checkOuterFabricCompositionFill(payload());
    expect(res).toMatchObject({ eligible: true, applied: false, matchMode: 'multi', multi: { existingCount: 3, incomingCount: 3, fillCount: 3 } });
    expect(res.rows?.map((r) => [r.bomItemId, r.incomingIndex, r.incomingComposition])).toEqual([
      [10, 1, 'POLYESTER 70%, POLYURETHANE 30%'],
      [11, 0, 'POLYESTER 100%'],
      [12, 2, 'FIBERX 60%, FIBERY 40%'],
    ]);
    expect(calls).toEqual(['release']);
    expect(updates).toEqual([]);
  });

  it('실행: fill 줄마다 composition 한 칸만 SET 하고 읽은 값 그대로일 때만 갱신하며, 한 트랜잭션으로 커밋한다', async () => {
    const { service, calls, updates } = build({ compositions: [null, '-', null] });
    const res = await service.fillOuterFabricComposition(payload());
    expect(res).toMatchObject({ applied: true, eligible: true, matchMode: 'multi', updatedBomItemIds: [10, 11, 12] });
    expect(res.updatedBomItemId).toBeUndefined();
    expect(updates.map((u) => u.set)).toEqual([
      { composition: 'POLYESTER 70%, POLYURETHANE 30%' },
      { composition: 'POLYESTER 100%' },
      { composition: 'FIBERX 60%, FIBERY 40%' },
    ]);
    expect(updates.map((u) => u.id)).toEqual([10, 11, 12]); // 안감·심지 행은 건드리지 않는다
    expect(updates.map((u) => u.conds)).toEqual([
      ['id = :id', 'composition IS NULL'],
      ['id = :id', 'composition = :previous'], // 자리표시자 '-' 는 읽은 값 그대로일 때만
      ['id = :id', 'composition IS NULL'],
    ]);
    expect(updates[1].params).toEqual([{ previous: '-' }]);
    expect(calls).toEqual(['startTransaction', 'execute', 'execute', 'execute', 'commit', 'release']);
  });

  it('이미 같은 값·다른 값인 줄은 갱신하지 않고 나머지만 갱신한다', async () => {
    const { service, updates } = build({ compositions: [null, 'POLYESTER 100%', 'WOOL 100%'] });
    const res = await service.fillOuterFabricComposition(payload());
    expect(res).toMatchObject({ applied: true, eligible: true, updatedBomItemIds: [10] });
    expect(res.rows?.map((r) => r.status)).toEqual(['fill', 'ALREADY_FILLED_SAME', 'CONFLICT_DIFFERENT']);
    expect(updates.map((u) => u.id)).toEqual([10]);
  });

  it.each([
    ['첫 줄 0행', [0, 1, 1]],
    ['가운데 줄 0행', [1, 0, 1]],
    ['마지막 줄 0행', [1, 1, 0]],
    ['2행(조건 오류)', [1, 2, 1]],
    ['알 수 없음', [1, undefined, 1]],
  ])('줄 하나라도 갱신 행 수가 1이 아니면(%s) 전체 롤백하고 CHANGED_DURING_RUN — 커밋하지 않는다', async (_label, affected) => {
    const { service, calls, updates } = build({ affected: affected as (number | undefined)[] });
    const res = await service.fillOuterFabricComposition(payload());
    expect(res).toMatchObject({ applied: false, eligible: false, reason: 'CHANGED_DURING_RUN', matchMode: 'multi' });
    expect(res.updatedBomItemIds).toBeUndefined();
    expect(calls).not.toContain('commit');
    expect(calls.filter((c) => c === 'rollback')).toHaveLength(1);
    expect(calls[0]).toBe('startTransaction');
    expect(calls[calls.length - 1]).toBe('release');
    expect(updates.length).toBeLessThanOrEqual(3);
  });

  it('DB 오류는 삼키지 않고 롤백 후 예외를 낸다', async () => {
    const { service, calls } = build({ throwAt: 2 });
    await expect(service.fillOuterFabricComposition(payload())).rejects.toBeDefined();
    expect(calls).toContain('rollback');
    expect(calls).not.toContain('commit');
  });

  it('부적격 실행(색상 짝 없음·가드 거부·채울 줄 없음)은 갱신을 시도하지 않고 롤백만 한다', async () => {
    const noColor = payload();
    (noColor as any).bomItems[1].colorOf = 'RED';
    const mismatch = payload();
    (mismatch as any).bomItems[0].spec = 'W-137';
    const cases: [unknown, Opts, string][] = [
      [noColor, {}, 'OUTER_COLOR_NO_MATCH'],
      [mismatch, {}, 'FILE_MISMATCH'],
      [payload(), { compositions: ['POLYESTER 70%, POLYURETHANE 30%', 'POLYESTER 100%', 'FIBERX 60%, FIBERY 40%'] }, 'ALREADY_FILLED_SAME'],
      [payload(), { style: null }, 'NOT_REGISTERED'],
    ];
    for (const [body, opts, reason] of cases) {
      const { service, calls, updates } = build(opts);
      const res = await service.fillOuterFabricComposition(body as never);
      expect(res).toMatchObject({ applied: false, eligible: false, reason });
      expect(updates).toEqual([]);
      expect(calls).toEqual(reason === 'NOT_REGISTERED' ? ['startTransaction', 'rollback', 'release'] : ['startTransaction', 'rollback', 'release']);
    }
  });

  it('PostgreSQL 에서는 판정 전에 활성 BOM 행을 잠근다(1줄 경로와 같은 공용 잠금)', async () => {
    const { service, manager } = build({ lockType: 'postgres' });
    const locks: string[] = [];
    const real = manager.createQueryBuilder;
    manager.createQueryBuilder = () => {
      const qb = real();
      const setLock = qb.setLock;
      qb.setLock = (mode: string) => { locks.push(mode); return setLock(mode); };
      return qb;
    };
    const res = await service.fillOuterFabricComposition(payload());
    expect(res.applied).toBe(true);
    expect(locks).toEqual(['pessimistic_write']);
  });
});
