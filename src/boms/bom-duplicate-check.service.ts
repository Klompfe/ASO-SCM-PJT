import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { Bom } from './entities/bom.entity';
import { BomItem } from './entities/bom-item.entity';
import { PurchaseOrder } from '../purchase-orders/entities/purchase-order.entity';
import { linkedPurchaseOrderWhere } from '../purchase-orders/utils/linked-purchase-order.util';
import { pickActiveBom } from './utils/active-bom.util';
import { analyzeBomDuplicates, type DuplicateCheckRow, type DuplicateKind } from './utils/bom-duplicate-check.util';
import { BomDuplicateCheckQueryDto } from './dto/bom-duplicate-check-query.dto';

// 한 번에 처리하는 스타일 수 — 전체 BOM 행을 한꺼번에 메모리에 올리지 않는다.
const STYLE_CHUNK = 100;
const DEFAULT_LIMIT = 50;

export interface DuplicateCheckSummaryRow {
  styleNo: string;
  activeBomId: number;
  bomCount: number;
  totalRows: number;
  exactDuplicateExtraRows: number;
  looseDuplicateExtraRows: number;
  linkedRows: number;
  skippedEmptyKeyRows: number;
}

export interface DuplicateCheckSummaryResponse {
  items: DuplicateCheckSummaryRow[];
  total: number;
  page: number;
  limit: number;
  // 검색 조건에 맞는 스타일 전체(중복 여부 필터 전)의 합계.
  styleCount: number;
  skippedEmptyKeyRows: number;
}

export interface DuplicateCheckDetailRow extends DuplicateCheckRow {
  materialName: string;
  category: string;
  colorCode: string;
  spec: string;
  consumption: number;
  requiredQty: number;
  supplier: string | null;
  hasComposition: boolean;
  linkedPoCount: number;
}

export interface DuplicateCheckDetailResponse {
  styleNo: string;
  activeBomId: number;
  bomCount: number;
  totalRows: number;
  exactDuplicateExtraRows: number;
  looseDuplicateExtraRows: number;
  skippedEmptyKeyRows: number;
  linkedRows: number;
  groups: { kind: DuplicateKind; key: { category: string; colorCode: string; spec: string; consumption: number }; rows: DuplicateCheckDetailRow[] }[];
  inactiveBoms: { bomId: number; rowCount: number }[];
}

interface BomHead {
  id: number;
  isActive: boolean;
  styleNo: string;
}

const isInactiveFlag = (v: unknown): boolean => v === false || v === 0 || v === '0' || v === 'false';
const linkKey = (styleNo: string, materialId: number) => JSON.stringify([styleNo, materialId]);

// PR-271: SELECT 만 사용한다(저장·삭제·트랜잭션 없음).
@Injectable()
export class BomDuplicateCheckService {
  constructor(
    @InjectRepository(Bom) private readonly bomRepository: Repository<Bom>,
    @InjectRepository(BomItem) private readonly bomItemRepository: Repository<BomItem>,
    @InjectRepository(PurchaseOrder) private readonly purchaseOrderRepository: Repository<PurchaseOrder>,
  ) {}

  async findSummary(query: BomDuplicateCheckQueryDto): Promise<DuplicateCheckSummaryResponse> {
    const page = query.page ?? 1;
    const limit = query.limit ?? DEFAULT_LIMIT;
    const onlyDuplicated = query.onlyDuplicated !== 'false';
    const search = (query.styleNo ?? '').trim().toLowerCase();

    const byStyle = new Map<string, BomHead[]>();
    for (const head of await this.findBomHeads()) {
      if (search && !head.styleNo.toLowerCase().includes(search)) continue;
      const list = byStyle.get(head.styleNo);
      if (list) list.push(head);
      else byStyle.set(head.styleNo, [head]);
    }

    const styles = [...byStyle.entries()];
    const all: DuplicateCheckSummaryRow[] = [];
    for (let i = 0; i < styles.length; i += STYLE_CHUNK) {
      const chunk = styles.slice(i, i + STYLE_CHUNK).map(([styleNo, boms]) => ({ styleNo, bomCount: boms.length, activeBomId: pickActiveBom(boms)!.id }));
      const rowsByBom = await this.findRows(chunk.map((c) => c.activeBomId));
      const linked = await this.countLinkedPurchaseOrders(
        chunk.map((c) => ({ styleNo: c.styleNo, rows: rowsByBom.get(c.activeBomId) ?? [] })),
      );
      for (const { styleNo, bomCount, activeBomId } of chunk) {
        const rows = rowsByBom.get(activeBomId) ?? [];
        const analysis = analyzeBomDuplicates(rows);
        all.push({
          styleNo,
          activeBomId,
          bomCount,
          totalRows: rows.length,
          exactDuplicateExtraRows: analysis.exactDuplicateExtraRows,
          looseDuplicateExtraRows: analysis.looseDuplicateExtraRows,
          linkedRows: rows.filter((r) => r.materialId != null && linked.has(linkKey(styleNo, r.materialId))).length,
          skippedEmptyKeyRows: analysis.skippedEmptyKeyRows,
        });
      }
    }

    const filtered = onlyDuplicated ? all.filter((r) => r.exactDuplicateExtraRows + r.looseDuplicateExtraRows > 0) : all;
    filtered.sort(
      (a, b) =>
        b.looseDuplicateExtraRows - a.looseDuplicateExtraRows ||
        b.exactDuplicateExtraRows - a.exactDuplicateExtraRows ||
        a.styleNo.localeCompare(b.styleNo),
    );

    return {
      items: filtered.slice((page - 1) * limit, page * limit),
      total: filtered.length,
      page,
      limit,
      styleCount: all.length,
      skippedEmptyKeyRows: all.reduce((sum, r) => sum + r.skippedEmptyKeyRows, 0),
    };
  }

  async findDetail(styleNo: string): Promise<DuplicateCheckDetailResponse> {
    const heads = await this.findBomHeads(styleNo);
    const active = pickActiveBom(heads);
    if (!active) {
      throw new NotFoundException(`등록된 자재명세가 없습니다: ${styleNo}`);
    }

    const rowsByBom = await this.findRows(heads.map((h) => h.id));
    const rows = rowsByBom.get(active.id) ?? [];
    const linked = await this.countLinkedPurchaseOrders([{ styleNo, rows }]);
    const detailRows: DuplicateCheckDetailRow[] = rows.map((r) => ({
      ...r,
      linkedPoCount: r.materialId != null ? (linked.get(linkKey(styleNo, r.materialId)) ?? 0) : 0,
    }));
    const analysis = analyzeBomDuplicates(detailRows);

    return {
      styleNo,
      activeBomId: active.id,
      bomCount: heads.length,
      totalRows: detailRows.length,
      exactDuplicateExtraRows: analysis.exactDuplicateExtraRows,
      looseDuplicateExtraRows: analysis.looseDuplicateExtraRows,
      skippedEmptyKeyRows: analysis.skippedEmptyKeyRows,
      linkedRows: detailRows.filter((r) => r.linkedPoCount > 0).length,
      groups: analysis.groups,
      inactiveBoms: heads
        .filter((h) => h.id !== active.id)
        .sort((a, b) => a.id - b.id)
        .map((h) => ({ bomId: h.id, rowCount: (rowsByBom.get(h.id) ?? []).length })),
    };
  }

  private async findBomHeads(styleNo?: string): Promise<BomHead[]> {
    const qb = this.bomRepository
      .createQueryBuilder('b')
      .innerJoin('b.style', 'st')
      .select(['b.id AS "id"', 'b.isActive AS "isActive"', 'st.styleNo AS "styleNo"']);
    if (styleNo !== undefined) qb.where('st.styleNo = :styleNo', { styleNo });
    const raw = await qb.getRawMany();
    return raw.map((r) => ({ id: Number(r.id), isActive: !isInactiveFlag(r.isActive), styleNo: String(r.styleNo) }));
  }

  private async findRows(bomIds: number[]): Promise<Map<number, Omit<DuplicateCheckDetailRow, 'linkedPoCount'>[]>> {
    const result = new Map<number, Omit<DuplicateCheckDetailRow, 'linkedPoCount'>[]>();
    if (bomIds.length === 0) return result;
    const raw = await this.bomItemRepository
      .createQueryBuilder('i')
      .innerJoin('i.bom', 'bm')
      .leftJoin('i.material', 'm')
      .select([
        'i.id AS "id"',
        'bm.id AS "bomId"',
        'm.id AS "materialId"',
        'm.name AS "materialName"',
        'i.category AS "category"',
        'i.colorCode AS "colorCode"',
        'i.spec AS "spec"',
        'i.consumption AS "consumption"',
        'i.requiredQty AS "requiredQty"',
        'i.supplier AS "supplier"',
        'i.composition AS "composition"',
      ])
      .where('bm.id IN (:...bomIds)', { bomIds })
      .orderBy('i.id', 'ASC')
      .getRawMany();

    for (const r of raw) {
      const bomId = Number(r.bomId);
      const row = {
        id: Number(r.id),
        materialId: r.materialId == null ? null : Number(r.materialId),
        materialName: r.materialName ?? '',
        category: r.category ?? '',
        colorCode: r.colorCode ?? '',
        spec: r.spec ?? '',
        consumption: Number(r.consumption),
        requiredQty: Number(r.requiredQty),
        supplier: r.supplier ?? null,
        hasComposition: String(r.composition ?? '').trim() !== '',
      };
      const list = result.get(bomId);
      if (list) list.push(row);
      else result.set(bomId, [row]);
    }
    return result;
  }

  // 판정 조건은 PR-235/272 의 linkedPurchaseOrderWhere 그대로다. 스타일별 조건을 OR 배열로 묶어 한 번에 조회한다(N+1 없음).
  private async countLinkedPurchaseOrders(styles: { styleNo: string; rows: DuplicateCheckRow[] }[]): Promise<Map<string, number>> {
    const where = styles.flatMap(({ styleNo, rows }) => {
      const itemIds = [...new Set(rows.map((r) => r.materialId).filter((id): id is number => id != null))];
      return styleNo && itemIds.length > 0 ? [linkedPurchaseOrderWhere(styleNo, In(itemIds))] : [];
    });
    const counts = new Map<string, number>();
    if (where.length === 0) return counts;
    const orders = await this.purchaseOrderRepository.find({ select: { id: true, styleNo: true, itemId: true }, where });
    for (const po of orders) {
      const key = linkKey(po.styleNo as string, Number(po.itemId));
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }
}
