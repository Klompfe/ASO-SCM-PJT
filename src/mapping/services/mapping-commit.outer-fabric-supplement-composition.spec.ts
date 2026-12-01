import { MappingCommitService } from './mapping-commit.service';
import { Bom } from '../../boms/entities/bom.entity';
import { BomItem } from '../../boms/entities/bom-item.entity';

// PR-267: 겉감 보충이 새 겉감 행에 넣는 혼용률에도 PR-266 의 약어 풀이를 적용한다 — mock 으로 저장 값과 쓰기 범위를 확인한다. 합성 값만.
describe('MappingCommitService 겉감 보충 — 혼용률 약어 풀이 (PR-267)', () => {
  const style = { styleNo: 'S1', overview: { totalQty: 100 } };
  const liveLining = { id: 10, category: '안감', colorCode: 'N/A', spec: 'N/A', consumption: 1, material: { id: 5, name: 'LIN-A' } };

  function build() {
    const saves: { entity: unknown; value: any }[] = [];
    const manager: any = {
      findOne: async () => style,
      find: async (entity: unknown) => (entity === Bom ? [{ id: 1, isActive: true, items: [liveLining] }] : []),
      save: async (entity: unknown, value: any) => {
        saves.push({ entity, value });
        return { id: 99, ...value };
      },
    };
    const runner: any = {
      manager,
      isTransactionActive: false,
      connect: async () => undefined,
      release: async () => undefined,
      startTransaction: async () => { runner.isTransactionActive = true; },
      commitTransaction: async () => { runner.isTransactionActive = false; },
      rollbackTransaction: async () => { runner.isTransactionActive = false; },
    };
    const dataSource: any = { createQueryRunner: () => runner, options: { type: 'sqlite' } };
    return { service: new MappingCommitService(dataSource), saves };
  }

  const payload = (outer: Record<string, unknown>) =>
    ({ styleNo: 'S1', bomItems: [{ category: '겉감', itemName: '겉감 OUT-SHELL', consumption: 1, ...outer }, { category: '안감', itemName: 'LIN-A', consumption: 1 }] }) as never;

  const supplement = async (outer: Record<string, unknown>) => {
    const { service, saves } = build();
    const res = await service.supplementOuterFabric(payload(outer));
    const rows = saves.filter((s) => s.entity === BomItem);
    expect(rows).toHaveLength(1);
    return { res, composition: rows[0].value.composition as string | null, saves };
  };

  // 6코드 + 긴 소수부: 입력은 500자지만 풀이 결과가 500자를 넘는다.
  const head = 'SP/P/R/N/C/A=10/10/20/20/20/20.';
  const tooLong = `${head}${'0'.repeat(500 - head.length - 1)}1`;

  it.each([
    ['① 약어 두 개', 'P/SP=70/30%', 'POLYESTER 70%, POLYURETHANE 30%'],
    ['① 소문자·앞뒤 공백', '  p/sp=70/30  ', 'POLYESTER 70%, POLYURETHANE 30%'],
    ['② 약어 하나', 'P = 100%', 'POLYESTER 100%'],
    ['③ 사전 밖 코드(원문)', 'P/Q=70/30', 'P/Q=70/30'],
    ['③ 합계 오류(원문, 앞뒤 공백만 제거)', ' P/SP=70/20 ', 'P/SP=70/20'],
    ['④ 풀이 결과 500자 초과(원문)', tooLong, tooLong],
    ['⑥ 이미 긴 표기(불변)', 'POLYESTER 70%, POLYURETHANE 30%', 'POLYESTER 70%, POLYURETHANE 30%'],
  ])('%s: 새 겉감 행의 혼용률이 기대값이고 보충은 성공한다', async (_label, input, expected) => {
    const { res, composition } = await supplement({ composition: input });
    expect(res).toMatchObject({ eligible: true, applied: true, addedBomItemId: 99 });
    expect(composition).toBe(expected);
  });

  it.each([
    ['필드 없음', {}],
    ['빈 문자열', { composition: '' }],
    ['공백만', { composition: '   ' }],
    ['null', { composition: null }],
  ])('⑤ 엑셀 혼용률이 없으면(%s) null 이다', async (_label, outer) => {
    const { res, composition } = await supplement(outer);
    expect(res.applied).toBe(true);
    expect(composition).toBeNull();
  });

  it('⑦ 응답 모양은 그대로다(혼용률·알림 필드를 더하지 않는다)', async () => {
    const { res } = await supplement({ composition: 'P/SP=70/30' });
    expect(Object.keys(res).sort()).toEqual(['addedBomItemId', 'applied', 'createdMaterial', 'eligible', 'info', 'message', 'outerRowIndex', 'styleNo']);
  });

  it('⑦ 사전 판정은 약어가 있어도 아무것도 쓰지 않고, 입력 객체를 바꾸지 않는다', async () => {
    const { service, saves } = build();
    const input = payload({ composition: 'P/SP=70/30' });
    const copy = JSON.parse(JSON.stringify(input));
    const checked = await service.checkOuterFabricSupplement(input);
    expect(checked).toMatchObject({ eligible: true, applied: false });
    expect(saves).toEqual([]);
    await service.supplementOuterFabric(input);
    expect(input).toEqual(copy);
  });
});
