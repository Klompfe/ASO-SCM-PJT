import { MappingCommitService } from './mapping-commit.service';

// PR-264: 사전 판정은 읽기 전용, 부적격 실행은 쓰기 0, 적격 실행의 쓰기는 composition 하나뿐 — mock 으로 확인한다.
describe('MappingCommitService 겉감 혼용률 채우기 — 쓰기 범위 (PR-264)', () => {
  const WRITE = ['save', 'insert', 'update', 'delete', 'remove', 'softDelete', 'upsert', 'query', 'increment', 'decrement'];

  function build(opts: { composition?: string | null; affected?: number; style?: unknown; throwOnExecute?: boolean }) {
    const calls: string[] = [];
    const sets: unknown[] = [];
    const wheres: string[] = [];
    const style = 'style' in opts ? opts.style : { styleNo: 'S1' };
    const boms = [{ id: 1, isActive: true, items: [{ id: 10, category: '소재', spec: 'W-150', consumption: '1.37', composition: opts.composition ?? null }] }];
    const qb: any = {
      update: () => qb,
      set: (v: unknown) => { sets.push(v); return qb; },
      where: (w: string) => { wheres.push(w); return qb; },
      andWhere: (w: string) => { wheres.push(w); return qb; },
      execute: async () => {
        calls.push('execute');
        if (opts.throwOnExecute) throw new Error('합성 DB 오류');
        return { affected: 'affected' in opts ? opts.affected : 1 };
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
    const dataSource: any = { createQueryRunner: () => runner, options: { type: 'sqlite' } };
    return { service: new MappingCommitService(dataSource), calls, sets, wheres };
  }

  const payload = { styleNo: 'S1', bomItems: [{ category: '겉감', itemName: '겉감 OUT-SHELL', spec: 'W-150', consumption: 1.37, composition: ' FIBERX 60%, FIBERY 40% ' }] } as never;

  it('사전 판정: 트랜잭션을 열지 않고 적격이어도 쓰지 않는다(DB 의 decimal 문자열 요척도 비교된다)', async () => {
    const { service, calls, sets } = build({});
    const res = await service.checkOuterFabricCompositionFill(payload);
    expect(res).toMatchObject({ eligible: true, applied: false, targetBomItemId: 10, incomingComposition: 'FIBERX 60%, FIBERY 40%' });
    expect(calls).toEqual(['release']);
    expect(sets).toEqual([]);
  });

  it('적격 실행: SET 은 composition 하나뿐이고, 읽은 값 그대로일 때만 갱신하는 조건이 붙는다', async () => {
    const empty = build({});
    expect(await empty.service.fillOuterFabricComposition(payload)).toMatchObject({ applied: true, eligible: true, updatedBomItemId: 10 });
    expect(empty.sets).toEqual([{ composition: 'FIBERX 60%, FIBERY 40%' }]);
    expect(empty.wheres).toEqual(['id = :id', 'composition IS NULL']);
    expect(empty.calls).toEqual(['startTransaction', 'execute', 'commit', 'release']);

    const placeholder = build({ composition: '-' });
    await placeholder.service.fillOuterFabricComposition(payload);
    expect(placeholder.wheres).toEqual(['id = :id', 'composition = :previous']);
  });

  it.each([0, 2, undefined])('갱신된 행 수가 %p 이면 롤백하고 CHANGED_DURING_RUN', async (affected) => {
    const { service, calls } = build({ affected });
    const res = await service.fillOuterFabricComposition(payload);
    expect(res).toMatchObject({ applied: false, eligible: false, reason: 'CHANGED_DURING_RUN' });
    expect(res.updatedBomItemId).toBeUndefined();
    expect(calls).toEqual(['startTransaction', 'execute', 'rollback', 'release']);
  });

  it('부적격 실행(이미 다른 값·미등록)은 갱신을 시도하지 않고 롤백만 한다', async () => {
    for (const [opts, reason] of [[{ composition: 'P 100%' }, 'CONFLICT_DIFFERENT'], [{ style: null }, 'NOT_REGISTERED']] as const) {
      const { service, calls, sets } = build(opts);
      expect(await service.fillOuterFabricComposition(payload)).toMatchObject({ applied: false, eligible: false, reason });
      expect(sets).toEqual([]);
      expect(calls).toEqual(['startTransaction', 'rollback', 'release']);
    }
  });

  it('DB 오류는 삼키지 않고 롤백 후 예외를 낸다', async () => {
    const { service, calls } = build({ throwOnExecute: true });
    await expect(service.fillOuterFabricComposition(payload)).rejects.toThrow();
    expect(calls).toEqual(['startTransaction', 'execute', 'rollback', 'release']);
  });
});
