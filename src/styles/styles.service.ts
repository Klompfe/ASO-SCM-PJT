import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import { MasterStyle } from './entities/master-style.entity';
import { StyleOverview, StyleOverviewStatus } from './entities/style-overview.entity';
import { Contract } from './entities/contract.entity';
import { OrderProcessStage } from './entities/order-process-stage.entity';
import { OrderShipment } from './entities/order-shipment.entity';
import { StyleColorSizeQuantity, QuantityMarket } from './entities/style-color-size-quantity.entity';
import { Bom } from '../boms/entities/bom.entity';
import { BomItem } from '../boms/entities/bom-item.entity';
import { CreateMasterStyleDto } from './dto/create-master-style.dto';
import { UpdateMasterStyleDto } from './dto/update-master-style.dto';
import { BrandPrefixRulesService } from '../brand-prefix-rules/brand-prefix-rules.service';
import { classifyBrand } from '../common/utils/brand-classifier.util';
import { findSimilarStyleNos } from './utils/style-no-similarity.util';
import { findStyleDeleteBlockers, styleDeleteMessage } from '../purchase-orders/utils/delete-guards.util';

export interface MasterStyleWithBrand extends MasterStyle {
  brand: string | null;
}

@Injectable()
export class StylesService {
  constructor(
    @InjectRepository(MasterStyle)
    private readonly masterStyleRepository: Repository<MasterStyle>,
    @InjectRepository(StyleOverview)
    private readonly overviewRepository: Repository<StyleOverview>,
    @InjectRepository(StyleColorSizeQuantity)
    private readonly colorSizeQuantityRepository: Repository<StyleColorSizeQuantity>,
    private readonly dataSource: DataSource,
    private readonly brandPrefixRulesService: BrandPrefixRulesService,
  ) {}

  async findAll(filter?: { styleNo?: string; targetRddFrom?: string; targetRddTo?: string; itemType?: string; brand?: string }): Promise<MasterStyleWithBrand[]> {
    const qb = this.masterStyleRepository
      .createQueryBuilder('style')
      .leftJoinAndSelect('style.overview', 'overview');

    if (filter?.styleNo) {
      qb.andWhere('style.styleNo LIKE :styleNo', { styleNo: `%${filter.styleNo}%` });
    }
    if (filter?.targetRddFrom) {
      qb.andWhere('overview.targetRdd >= :targetRddFrom', { targetRddFrom: filter.targetRddFrom });
    }
    if (filter?.targetRddTo) {
      qb.andWhere('overview.targetRdd <= :targetRddTo', { targetRddTo: filter.targetRddTo });
    }
    // PR-101: itemType은 카테고리성 값이라 부분일치가 아니라 정확히 일치로 필터링한다.
    if (filter?.itemType) {
      qb.andWhere('overview.itemType = :itemType', { itemType: filter.itemType });
    }

    const styles = await qb.getMany();

    // PR-111: 브랜드는 스타일번호 접두사로 조회 시점에 계산되는 값이라 DB 컬럼이
    // 아니다 — SQL WHERE로 거를 수 없어 규칙을 불러와 메모리에서 계산/필터한다.
    const rules = await this.brandPrefixRulesService.findAll();
    const decorated = styles.map((style) =>
      Object.assign(style, { brand: classifyBrand(style.styleNo, rules) }),
    );

    if (filter?.brand) {
      return decorated.filter((s) => s.brand === filter.brand);
    }
    return decorated;
  }

  async create(dto: CreateMasterStyleDto): Promise<MasterStyle> {
    const existing = await this.masterStyleRepository.findOne({ where: { styleNo: dto.styleNo } });
    if (existing) {
      throw new BadRequestException(`이미 존재하는 스타일입니다: ${dto.styleNo}`);
    }

    const style = this.masterStyleRepository.create({ styleNo: dto.styleNo });
    const overview = this.overviewRepository.create({
      factory: dto.factory,
      buyer: dto.buyer,
      totalQty: dto.totalQty,
      brand: dto.brand,
      itemType: dto.itemType,
      productionType: dto.productionType,
      targetRdd: new Date(dto.targetRdd),
      cmtPrice: dto.cmtPrice ?? null,
      fobPrice: dto.fobPrice ?? null,
      status: StyleOverviewStatus.PENDING_APPROVAL,
      style,
    });
    style.overview = overview;

    return this.masterStyleRepository.save(style);
  }

  // PR-141: 등록 시 받는 필드(overview 쪽)만 수정한다 — styleNo(PK, 다른 테이블이
  // 문자열로 참조)는 UpdateMasterStyleDto에 없어 여기 도달하지 않는다. 넘어온 필드만
  // 갱신하고(부분 수정), 나머지는 기존 값을 그대로 둔다.
  async update(styleNo: string, dto: UpdateMasterStyleDto): Promise<MasterStyle> {
    const style = await this.masterStyleRepository.findOne({
      where: { styleNo },
      relations: ['overview'],
    });
    if (!style) {
      throw new NotFoundException(`등록된 스타일이 없습니다: ${styleNo}`);
    }
    if (!style.overview) {
      throw new NotFoundException(`스타일 ${styleNo}의 개요 정보를 찾을 수 없습니다.`);
    }

    if (dto.factory !== undefined) style.overview.factory = dto.factory;
    if (dto.buyer !== undefined) style.overview.buyer = dto.buyer;
    if (dto.totalQty !== undefined) style.overview.totalQty = dto.totalQty;
    if (dto.brand !== undefined) style.overview.brand = dto.brand;
    if (dto.itemType !== undefined) style.overview.itemType = dto.itemType;
    if (dto.productionType !== undefined) style.overview.productionType = dto.productionType;
    if (dto.targetRdd !== undefined) style.overview.targetRdd = new Date(dto.targetRdd);
    if (dto.cmtPrice !== undefined) style.overview.cmtPrice = dto.cmtPrice;
    if (dto.fobPrice !== undefined) style.overview.fobPrice = dto.fobPrice;

    await this.overviewRepository.save(style.overview);
    return style;
  }

  // [정리] MasterStyle 삭제 — 모든 관련 FK가 ON DELETE NO ACTION으로 걸려 있어(초기
  // 마이그레이션 확인) DB가 자동으로 cascade 삭제해주지 않는다. Bom/BomItem/Contract/
  // OrderProcessStage/OrderShipment/StyleOverview까지 이 서비스에서 순서대로 직접
  // 지워야 하며, 하나라도 실패하면 전부 롤백되도록 QueryRunner 트랜잭션으로 묶는다
  // (GEMINI.md 4.2절 패턴). Item.styleNo는 FK가 아니라 값만 저장하는 컬럼이라
  // (item.entity.ts 주석 참고, 순환 의존 회피 목적) 여기서 건드리지 않는다 — 스타일
  // 삭제 후에도 해당 styleNo를 참조하는 완제품 Item은 그대로 남는다(기존 설계).
  async remove(styleNo: string): Promise<void> {
    const style = await this.masterStyleRepository.findOne({
      where: { styleNo },
      relations: ['overview'],
    });
    if (!style) {
      throw new NotFoundException(`등록된 스타일이 없습니다: ${styleNo}`);
    }

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      // PR-274: 어떤 삭제보다 먼저 발주·수출 서류·수입통관 연결을 확인한다.
      const blockers = await findStyleDeleteBlockers(queryRunner.manager, styleNo);
      if (blockers.length > 0) {
        throw new BadRequestException(styleDeleteMessage(blockers));
      }

      const boms = await queryRunner.manager.find(Bom, { where: { style: { styleNo } } });
      const bomIds = boms.map((b) => b.id);
      if (bomIds.length > 0) {
        await queryRunner.manager
          .createQueryBuilder()
          .delete()
          .from(BomItem)
          .where('"bomId" IN (:...bomIds)', { bomIds })
          .execute();
        await queryRunner.manager.delete(Bom, { id: In(bomIds) });
      }

      await queryRunner.manager.delete(Contract, { styleNo });
      await queryRunner.manager.delete(OrderProcessStage, { styleNo });
      await queryRunner.manager.delete(OrderShipment, { styleNo });
      // PR-212: style_color_size_quantities의 FK도 다른 styleNo 참조 테이블과 같은 ON
      // DELETE NO ACTION이라, 먼저 지우지 않으면 스타일 삭제가 FK 위반으로 막힌다.
      await queryRunner.manager.delete(StyleColorSizeQuantity, { styleNo });

      const overviewId = style.overview?.id;
      await queryRunner.manager.delete(MasterStyle, { styleNo });
      if (overviewId) {
        await queryRunner.manager.delete(StyleOverview, { id: overviewId });
      }

      await queryRunner.commitTransaction();
    } catch (err) {
      await queryRunner.rollbackTransaction();
      throw err;
    } finally {
      await queryRunner.release();
    }
  }

  // PR-212: 색상×사이즈 수량 조회(읽기 전용) — 권한은 다른 스타일 조회 API(findAll/
  // findSimilar)와 같다(가드 없음). 수량이 없으면 빈 배열(404 아님, DB에 아직 수량
  // 블록이 저장되지 않은 스타일을 조회해도 "조회 실패"가 아니라 "수량표 없음"이다).
  // 사이즈 순서는 저장 당시 엑셀 열 순서를 그대로 보존하는 유일한 신호인 id(자동증가,
  // 커밋 시 열 순서대로 insert됨) 오름차순으로 처음 등장한 순서를 쓴다.
  async getColorSizeQuantities(styleNo: string): Promise<{
    styleNo: string;
    sizes: string[];
    rows: { color: string; size: string; qty: number }[];
    totalByColor: { color: string; qty: number }[];
    grandTotal: number;
  }> {
    const rows = await this.colorSizeQuantityRepository.find({
      where: { styleNo, market: QuantityMarket.DOMESTIC },
      order: { id: 'ASC' },
    });

    const sizes: string[] = [];
    for (const r of rows) {
      if (!sizes.includes(r.size)) sizes.push(r.size);
    }

    const totalByColorMap = new Map<string, number>();
    for (const r of rows) {
      totalByColorMap.set(r.color, (totalByColorMap.get(r.color) ?? 0) + r.qty);
    }

    return {
      styleNo,
      sizes,
      rows: rows.map((r) => ({ color: r.color, size: r.size, qty: r.qty })),
      totalByColor: [...totalByColorMap.entries()].map(([color, qty]) => ({ color, qty })),
      grandTotal: rows.reduce((sum, r) => sum + r.qty, 0),
    };
  }

  // PR-198: 작지 AI가 스타일번호 끝 영문 구분자를 놓치는 오인식을 사람에게 알려주기
  // 위한 읽기 전용 조회 — 기존 findAll 응답(브랜드 분류 등)에는 영향 없음. 전체
  // 스타일번호만 가져와(가벼운 쿼리) 순수 함수로 비교한다.
  async findSimilar(styleNo: string): Promise<{ styleNo: string }[]> {
    const all = await this.masterStyleRepository.find({ select: ['styleNo'] });
    const candidates = findSimilarStyleNos(styleNo, all.map((s) => s.styleNo));
    return candidates.map((s) => ({ styleNo: s }));
  }
}
