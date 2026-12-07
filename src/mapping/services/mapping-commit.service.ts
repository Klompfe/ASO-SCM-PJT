import { BadRequestException, Injectable, InternalServerErrorException, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource, EntityManager, Not, In } from 'typeorm';
import { MasterStyle } from '../../styles/entities/master-style.entity';
import { StyleOverview, StyleOverviewStatus } from '../../styles/entities/style-overview.entity';
import { StyleColorSizeQuantity, QuantityMarket, QuantitySource } from '../../styles/entities/style-color-size-quantity.entity';
import { Bom } from '../../boms/entities/bom.entity';
import { pickActiveBom } from '../../boms/utils/active-bom.util';
import { BomItem } from '../../boms/entities/bom-item.entity';
import { ImportFile, ImportStatus } from '../../imports/entities/import-file.entity';
import { Item, ItemType } from '../../items/entities/item.entity';
import { PurchaseOrder, PurchaseOrderStatus } from '../../purchase-orders/entities/purchase-order.entity';
import { linkedPurchaseOrderWhere } from '../../purchase-orders/utils/linked-purchase-order.util';
import { CommitMappingDto, CommitBomItemDto } from '../dto/commit-mapping.dto';
import { BomDiffRequestDto } from '../dto/bom-diff.dto';
import { BomReconcileRequestDto } from '../dto/bom-reconcile.dto';
import { SalesOrderBomCompareRequestDto } from '../../sales-orders/dto/sales-order-bom-compare.dto';
import {
  classifyBomDiff,
  type BomDiffExistingRow,
  type BomDiffIncomingRow,
  type BomDiffRow,
  type BomSimilarPair,
} from '../utils/bom-diff.util';
import {
  classifySalesOrderBomCompare,
  type SalesOrderBomCompareExistingRow,
  type SalesOrderBomCompareIncomingRow,
  type SalesOrderBomCompareRow,
} from '../utils/sales-order-bom-compare.util';
import { cleanComposition, resolveCompositionUpdate } from '../utils/composition-update.util';
import { compositionForStorage } from '../utils/composition-abbreviation.util';
import {
  ORDER_OVERVIEW_FIELDS,
  ORDER_OVERVIEW_FIELD_LABELS,
  classifyOrderOverviewField,
  compareOrderOverview,
  type OrderOverviewConflict,
  type OrderOverviewField,
  type OrderOverviewCompareRow,
} from '../utils/order-overview-merge.util';
import { normalizeForFuzzyMatch } from '../../boms/utils/bom-name-normalize.util';
import { findOuterFabricPair } from '../utils/outer-fabric-pair.util';
import { judgeOuterFabricSupplement, type SupplementJudgement } from '../utils/outer-fabric-supplement.util';
import { isOuterFabricCategory } from '../../sales-orders/utils/vision-guardrails.util';
import { COMPOSITION_FILL_MESSAGES,
  type FillJudgement,
  type FillLiveRow,
} from '../utils/outer-fabric-composition-fill.util';
import { judgeOuterFabricCompositionFillWithMulti } from '../utils/outer-fabric-composition-fill-multi.util';

// PR-132: commit()이 사용자에게 알려야 하는 두 종류의 사실을 문자열 패턴이 아니라 구조로 구분한다.
// - NEEDS_REVIEW: 병합 중 "자동 반영을 보류"했다 → 사용자가 확인하고 필요하면 수동으로 고쳐야 한다.
// - AUTO_APPLIED: 시스템이 값을 "자동으로 채웠다"(정보성) → 확인만 하면 된다.
export type CommitNoticeType = 'AUTO_APPLIED' | 'NEEDS_REVIEW';
export type CommitNoticeCode =
  | 'FACTORY_MISMATCH'
  | 'BOM_ITEM_VALUE_DIFF'
  | 'LINING_COMPOSITION_DEFAULT'
  | 'CMT_PRICE_MISMATCH'
  // PR-212: 색상×사이즈 수량 병합/totalQty 후보 관련 알림.
  | 'QTY_KEPT_MANUAL'
  | 'QTY_UPDATED'
  | 'QTY_NOT_IN_SHEET'
  | 'TOTAL_QTY_MISMATCH'
  // PR-246: 기존 행 혼용률 — 비어 있어 채움(AUTO_APPLIED) / 값이 달라 기존 값 유지(NEEDS_REVIEW).
  | 'COMPOSITION_FILLED'
  | 'COMPOSITION_DIFF_KEPT'
  // PR-235: 저장 전 비교 화면에서 "삭제"로 고른 기존 BOM 행을 실제로 지웠다는 알림.
  | 'BOM_ITEM_DELETED'
  // PR-249: 기존 스타일의 오더개요 값이 달라 기존 값을 유지했다(비교 화면에서 항목별로 "새 값 사용"을 골라야 교체).
  | 'ORDER_OVERVIEW_DIFF_KEPT'
  // PR-266: 혼용률 약어를 풀어 저장했다(정보성, 원문을 함께 알린다).
  | 'COMPOSITION_ABBREVIATION_EXPANDED';

export interface CommitNotice {
  type: CommitNoticeType;
  code: CommitNoticeCode;
  message: string;
}

export interface CommitResult {
  success: boolean;
  styleNo: string;
  // PR-132: 구조화된 알림(화면이 유형별로 구분해 보여준다). 문구가 바뀌어도 type/code는 유지된다.
  notices: CommitNotice[];
  // PR-098: 병합 중 자동 반영을 보류한 항목 등을 사람이 읽을 수 있는 문자열로 담는다. notices.message와 같은 내용이며(단일 원천),
  // 수주 등록(작업지시서 업로드, SalesOrdersService.commitAnalysis)와 기존 호출부/테스트가 문자열 배열을 그대로 쓰므로 형태를 바꾸지 않는다.
  warnings: string[];
  // PR-249: 가드가 켜진 요청(작지 저장)에서 기존 값과 달라 유지한 오더개요 항목.
  orderOverviewConflicts?: OrderOverviewConflict[];
}

// PR-249: commit() 호출 옵션 — HTTP /mapping/commit(엑셀)은 옵션 없이 기존 동작 그대로.
export interface CommitOptions {
  // 있으면 오더개요 병합 가드를 켠다(작지 저장 경로). overwrite 는 사용자가 "새 값 사용"을 고른 필드.
  // legacyFields: 가드에서 빼고 기존(옛) 규칙을 그대로 쓸 필드 — 엑셀 승인 경로의 총수량(PR-211/212: 엑셀이 총수량의 기준).
  // keptHint: 유지 알림 문구 끝에 붙는 "어디서 바꿀 수 있는지" 안내(없으면 작지 저장 경로 문구).
  overviewGuard?: { overwrite: ReadonlySet<string>; legacyFields?: ReadonlySet<string>; keptHint?: string };
  // 스타일·BOM 병합이 끝난 뒤, 같은 트랜잭션 안에서 실행된다(예: 승인 대기 계약 생성/갱신). 실패하면 전체 롤백.
  afterMerge?: (manager: EntityManager) => Promise<void>;
}

// PR-266: 약어를 풀어 저장한 행의 알림(비교·저장 규칙은 바꾸지 않는다).
const compositionExpandedNotice = (itemName: string, source: string, saved: string): CommitNotice => ({
  type: 'AUTO_APPLIED',
  code: 'COMPOSITION_ABBREVIATION_EXPANDED',
  message: `${itemName} 혼용률 약어를 풀어 저장했습니다(원문: ${source} → ${saved})`,
});

// BOM 자재 병합 키를 만들 때 빈 값을 기존 저장 관례(빈 값→'N/A')와 동일하게 정규화한다
// — 그래야 예전에 'N/A'로 저장된 행과 이번에 값을 안 보낸 행이 같은 자재로 매칭된다.
const normalizeKeyPart = (v?: string | null): string => (v && v.trim()) || 'N/A';

// PR-100: 안감(조바)류는 작업지시서 자체에 혼용률 표기가 없는 경우가 실무에서 흔하고,
// 그때는 관례상 "폴리에스터 100%"를 기본값으로 채운다(관세사 검토 완료된 실제
// hs_code_classifications.composition 데이터의 표기 관례 — "POLYESTER 100%" 형태를
// 그대로 따른다).
const LINING_DEFAULT_COMPOSITION = 'POLYESTER 100%';

// PR-220: BomItem.sheetQty에 넣을 값 — "유한한 양수일 때만 갱신"(PR-211 방식, 못 읽은
// 값/0/음수로 기존 값을 지우지 않는다). sheetQtyUnit은 sheetQty가 유효할 때만 함께 쓴다
// (단위만 있고 수량이 없는 애매한 상태를 만들지 않기 위함).
function resolveSheetQty(item: { sheetQty?: number; sheetQtyUnit?: string }): { sheetQty: number | null; sheetQtyUnit: string | null } {
  const valid = Number.isFinite(item.sheetQty) && (item.sheetQty as number) > 0;
  return valid ? { sheetQty: item.sheetQty as number, sheetQtyUnit: item.sheetQtyUnit?.trim() || null } : { sheetQty: null, sheetQtyUnit: null };
}

// "안감/조바 계열" 판별 — 오탐 방지를 위해 category === '안감'이거나 itemName에
// "안감"/"조바"가 포함되는 경우로만 좁게 잡는다.
function isLiningItem(category?: string | null, itemName?: string | null): boolean {
  if (category === '안감') return true;
  const name = itemName ?? '';
  return name.includes('안감') || name.includes('조바');
}

// PR-198: bom-diff 응답 — hasExistingBom=false면 rows/similarPairs는 생략되고(화면은
// 비교 없이 바로 기존 저장 경로로 진행), true면 둘 다 채워진다.
export interface BomDiffResponse {
  hasExistingBom: boolean;
  rows?: BomDiffRow[];
  similarPairs?: BomSimilarPair[];
}

// PR-258: 겉감 보충 판정/실행 응답. 판정 필드(eligible·reason·message·info·outerRowIndex)는 사전 판정과 실행이 같고,
// 실행 응답에는 applied(실제로 행을 추가했는지)·addedBomItemId·createdMaterial 이 더해진다(사전 판정은 applied 가 항상 false).
export interface OuterFabricSupplementResponse extends SupplementJudgement {
  styleNo: string;
  applied: boolean;
  addedBomItemId?: number;
  createdMaterial?: boolean;
}

// PR-264: 겉감 혼용률 채우기 판정/실행 응답. 적용 성공은 applied:true 이고 eligible:true(PR-258 과 같은 규약).
export interface OuterFabricCompositionFillResponse extends FillJudgement {
  styleNo: string;
  applied: boolean;
  updatedBomItemId?: number;
  updatedBomItemIds?: number[]; // PR-269: 다중 줄 경로(matchMode:'multi')에서 채운 BOM 행 id 들
}

// PR-235: hasExistingBom=false면 rows는 항상 빈 배열(화면은 비교 없이 바로 저장
// 경로로 진행). true면 same/similar/new/existingOnly로 분류된 rows를 돌려준다.
export interface SalesOrderBomCompareResponse {
  hasExistingBom: boolean;
  rows: SalesOrderBomCompareRow[];
  // PR-249: 기존 스타일의 오더개요 항목별 비교(기존 스타일 + 요청에 overview 가 있을 때만).
  overview?: OrderOverviewCompareRow[];
}

export interface BomReconcileResult {
  styleNo: string;
  applied: { overwritten: number; added: number; removed: number; replaced: number };
  remainingBomItemCount: number;
  warnings: string[];
}

@Injectable()
export class MappingCommitService {
  private readonly logger = new Logger(MappingCommitService.name);

  constructor(
    private readonly dataSource: DataSource,
  ) {}

  async checkExists(styleNo: string): Promise<{ exists: boolean }> {
    const style = await this.dataSource.manager.findOne(MasterStyle, { where: { styleNo } });
    return { exists: !!style };
  }

  // PR-098: 같은 styleNo로 재커밋될 때 기존 StyleOverview/Bom을 통째로 교체·중복
  // 생성하던 것을 "병합"으로 바꿨다 — 실무에서 같은 스타일의 작업지시서가 시간차를
  // 두고 여러 번 들어오고(예: 기존 BK 컬러는 그대로 두고 신규 CR/BR 컬러만 추가),
  // 그때마다 기존 값을 조용히 지워버리면 안 되기 때문이다. StyleOverview는 필드
  // 단위로(비어있으면 기존 유지, 있으면 덮어쓰되 factory만 예외로 경고만 남김) 갱신하고,
  // Bom은 해당 스타일의 최신 것을 재사용하며, BomItem은 (자재명, 색상, 규격) 키가
  // 일치하면 건드리지 않고(수량/요척 차이는 warnings에만 기록) 없으면 새로 추가한다.
  // 기존 BomItem을 지우는 동작은 이 메서드의 책임이 아니다(별도 명시적 삭제로만 가능).
  async commit(payload: CommitMappingDto, options: CommitOptions = {}): Promise<CommitResult> {
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    const notices: CommitNotice[] = [];
    const orderOverviewConflicts: OrderOverviewConflict[] = [];

    try {
      const { styleNo, overviewData, bomItems } = payload;

      // PR-212: 색상×사이즈 합계 — totalQty 후보/불일치 알림(mergeOverview)과 수량 행
      // 병합(mergeColorSizeQuantities) 둘 다에서 쓴다. colorSizeQuantities가 없으면
      // (구버전 프런트 등) 0으로 보고, 둘 다 "시트에 수량 정보 없음"으로 안전하게 넘어간다.
      const incomingQuantities = payload.colorSizeQuantities;
      const quantitySum = (incomingQuantities ?? []).reduce((sum, r) => sum + (Number(r.qty) || 0), 0);

      // 1. Import Log
      await queryRunner.manager.save(ImportFile, {
        fileName: `${styleNo}.csv`,
        styleNo,
        status: ImportStatus.SUCCESS,
      });

      // 2 & 3. MasterStyle & Overview — 기존이 있으면 필드 단위 병합, 없으면 새로 생성.
      let style = await queryRunner.manager.findOne(MasterStyle, { where: { styleNo }, relations: ['overview'] });
      if (!style) {
        style = queryRunner.manager.create(MasterStyle, { styleNo });
      }

      // PR-211 규칙 유지 + PR-212 확장: headerRow 기반 totalQty가 있으면 그 값, 없으면(0)
      // 색상×사이즈 합계 후보(totalQtyCandidate)를 새 스타일의 초기 totalQty로 쓴다.
      const newStyleInitialTotalQty =
        Number.isFinite(overviewData.totalQty) && overviewData.totalQty > 0
          ? overviewData.totalQty
          : Number.isFinite(overviewData.totalQtyCandidate) && (overviewData.totalQtyCandidate as number) > 0
            ? (overviewData.totalQtyCandidate as number)
            : 0;

      if (style.overview) {
        this.mergeOverview(
          style.overview,
          overviewData,
          notices,
          quantitySum,
          options.overviewGuard
            ? {
                overwrite: options.overviewGuard.overwrite,
                conflicts: orderOverviewConflicts,
                legacyFields: options.overviewGuard.legacyFields,
                keptHint: options.overviewGuard.keptHint,
              }
            : undefined,
        );
      } else {
        style.overview = queryRunner.manager.create(StyleOverview, {
          factory: overviewData.factory,
          totalQty: newStyleInitialTotalQty,
          buyer: overviewData.buyer,
          firstShipDate: overviewData.shipDate ? new Date(overviewData.shipDate) : null,
          status: StyleOverviewStatus.PENDING_APPROVAL,
          // Excel 매핑 커밋 경로는 아래 필드를 보내지 않아 그대로 null로 남는다.
          styleName: overviewData.styleName ?? null,
          brand: overviewData.brand ?? null,
          itemType: overviewData.itemType ?? null,
          productionType: overviewData.productionType ?? null,
          targetRdd: overviewData.targetRdd ? new Date(overviewData.targetRdd) : null,
          // PR-168: 미도 전용 수기 CMT단가 — 사람이 확인한 값만 들어온다(위 DTO 주석 참고).
          cmtPrice: overviewData.cmtPrice ?? null,
          style,
        });
      }
      await queryRunner.manager.save(style);

      // PR-212: 색상×사이즈 수량 — 스타일 저장과 같은 트랜잭션에서 병합한다(재업로드 시
      // 전체 삭제 후 삽입이 아니라 키(색상,사이즈) 단위로 비교-갱신).
      await this.mergeColorSizeQuantities(queryRunner.manager, styleNo, incomingQuantities, notices);

      // 4. Bom — 해당 스타일에 이미 Bom이 있으면 pickActiveBom 규칙(활성 BOM 중 최신)으로 골라 재사용하고, 없을 때만
      // 새로 만든다. 사용자가 "BOM 중복 검토"에서 고른 BOM에 새 항목이 병합되도록 다른 화면과 같은 규칙을 쓴다(PR-123).
      const existingBoms = await queryRunner.manager.find(Bom, {
        where: { style: { styleNo } },
        relations: ['items', 'items.material'],
      });
      let bom = pickActiveBom(existingBoms);
      if (!bom) {
        bom = queryRunner.manager.create(Bom, {
          bomNo: `BOM-${styleNo}-001`,
          version: 'V1',
          style,
        });
        await queryRunner.manager.save(bom);
        bom.items = [];
      }

      // PR-233: 이름 비교를 "정규화 일치"로 올린다(normalizeForFuzzyMatch, PR-198).
      // 같은 작지를 재인식해 AI가 공백/괄호 종류/대소문자만 다르게 내는 경우 새 Item을
      // 또 만들지 않는다. 괄호 "안" 내용은 지우지 않으므로(다데<면> → 다데면, 다데<실크>
      // → 다데실크) 실제로 다른 자재는 여전히 구분된다. 정규화 이름이 같은 Item이 이미
      // 여러 개면(과거 중복) id가 가장 작은(가장 오래된) 것을 결정적으로 재사용한다 — 이
      // PR은 과거에 이미 생긴 중복은 정리하지 않는다(별도 PR 대상). 이번 payload 안에서
      // 새로 만든 Item도 바로 아래 맵에 더해 같은 payload의 다른 행이 다시 새 Item을
      // 만들지 않게 한다.
      const allItems = await queryRunner.manager.find(Item);
      const materialsByNormalizedName = new Map<string, Item[]>();
      for (const it of allItems) {
        const key = normalizeForFuzzyMatch(it.name);
        if (!key) continue;
        const arr = materialsByNormalizedName.get(key) ?? [];
        arr.push(it);
        materialsByNormalizedName.set(key, arr);
      }

      // PR-257: 겉감 짝 검증용 — 이번 요청이 행을 추가하기 전의 기존 BOM 행(스냅샷).
      const initialExistingRows = (bom.items ?? []).map((bi) => ({ bomItemId: bi.id, category: bi.category }));

      // PR-235: 저장 전 비교 화면에서 고른 선택 — 없으면(undefined) 비어 있는 Map이라
      // 아래 로직은 전부 기존 동작 그대로 움직인다.
      const incomingDecisionsByIndex = new Map(
        (payload.decisions?.incoming ?? []).map((d) => [d.index, d]),
      );

      for (const [bomItemIndex, item] of bomItems.entries()) {
        // PR-235: mergeInto — commit()의 기본 매칭(정규화 이름+색상+규격)과 무관하게,
        // 사람이 비교 화면에서 고른 특정 기존 BOM 행에 강제로 합친다. 확정 값(수동
        // 필요수량·확정 단가·종류 지정·비고)은 아래 공용 로직이 그대로 보존한다(기존
        // 자연 매칭과 똑같이 sheetQty/sheetQtyUnit만 갱신) — 새 Item도 만들지 않는다
        // ("기존 행의 Item을 그대로 쓴다").
        const decision = incomingDecisionsByIndex.get(bomItemIndex);
        if (decision?.action === 'mergeInto') {
          if (decision.mergeIntoBomItemId == null) {
            throw new BadRequestException(`행 ${bomItemIndex}: mergeInto에는 mergeIntoBomItemId가 필요합니다.`);
          }
          const target = (bom.items ?? []).find((bi) => bi.id === decision.mergeIntoBomItemId);
          if (!target) {
            throw new BadRequestException(`행 ${bomItemIndex}: BOM 행 #${decision.mergeIntoBomItemId}은(는) 스타일 ${styleNo}의 자재명세가 아닙니다.`);
          }
          // PR-257: 겉감이 얽힌 합치기(구분이 서로 다른데 한쪽이라도 겉감 계열)는 "겉감 짝" 규칙을 서버가 라이브 데이터로 다시 검증한다 —
          // 기존 겉감 계열 정확히 1개·새 인식 겉감 계열 정확히 1개이고 그 둘일 때만 허용. 구분이 완전히 같은 합치기(기존 규칙)나
          // 겉감과 무관한 합치기는 기존 동작 그대로다.
          const targetIsOuter = isOuterFabricCategory(target.category);
          const incomingIsOuter = isOuterFabricCategory(item.category);
          if ((targetIsOuter || incomingIsOuter) && (target.category ?? null) !== (item.category ?? null)) {
            const livePair = findOuterFabricPair(
              initialExistingRows,
              bomItems.map((b) => ({ category: b.category })),
            );
            if (!targetIsOuter || !incomingIsOuter || !livePair || livePair.existingBomItemId !== target.id || livePair.incomingIndex !== bomItemIndex) {
              throw new BadRequestException(
                `행 ${bomItemIndex}: 겉감 행 합치기는 기존 겉감 행 1개와 새 인식 겉감 행 1개일 때만 가능합니다 — 이 요청은 겉감 짝 조건을 만족하지 않아 거부했습니다.`,
              );
            }
          }
          await this.applyIncomingToExistingBomItem(item, target, notices, queryRunner, decision.overwriteComposition === true, decision.skipComposition === true);
          continue;
        }

        // 5. Register Material if not exists
        const normalizedItemName = normalizeForFuzzyMatch(item.itemName);
        let material = (materialsByNormalizedName.get(normalizedItemName) ?? [])
          .sort((a, b) => a.id - b.id)[0];
        if (!material) {
          material = await queryRunner.manager.save(Item, {
            code: `MAT-${Math.random().toString(36).substr(2, 5).toUpperCase()}`,
            name: item.itemName,
            type: ItemType.RAW_MATERIAL,
            unit: 'EA',
            // PR-234: 신규 자재는 이번 행이 들고 온 영문 표기를 바로 채운다.
            englishName: item.englishName || undefined,
          });
          if (normalizedItemName) {
            materialsByNormalizedName.set(normalizedItemName, [material]);
          }
        } else if (item.englishName && !material.englishName) {
          // PR-234: 기존 자재는 영문명이 "아직 비어 있을 때만" 채운다 — 이미 값이 있으면
          // 덮어쓰지 않는다(사람이 입력했거나 이전에 채워진 값을 보존).
          material.englishName = item.englishName;
          material = await queryRunner.manager.save(Item, material);
        }

        const colorCode = normalizeKeyPart(item.colorCode);
        const spec = normalizeKeyPart(item.spec);
        const existingBomItem = (bom.items ?? []).find(
          (bi) => bi.material?.id === material.id && bi.colorCode === colorCode && bi.spec === spec,
        );

        if (existingBomItem) {
          await this.applyIncomingToExistingBomItem(item, existingBomItem, notices, queryRunner, decision?.overwriteComposition === true, decision?.skipComposition === true);
          continue;
        }

        // PR-100: 안감(조바)류인데 혼용률이 비어있으면 기본값을 채운다 — 조용히
        // 채우지 않고 warnings에 남겨 사용자가 알 수 있게 한다.
        // PR-266: 정리(trim·빈 값→null) 뒤에 약어를 푼다. 풀 수 없으면 원문 그대로 저장한다(저장을 막지 않는다).
        const stored = compositionForStorage(cleanComposition(item.composition));
        let composition = stored.value;
        if (stored.expandedFrom) notices.push(compositionExpandedNotice(item.itemName, stored.expandedFrom, composition as string));
        if (!composition && isLiningItem(item.category, item.itemName)) {
          composition = LINING_DEFAULT_COMPOSITION;
          notices.push({
            type: 'AUTO_APPLIED',
            code: 'LINING_COMPOSITION_DEFAULT',
            message: `안감 항목 '${item.itemName}' 혼용률 미기재 — 기본값 ${LINING_DEFAULT_COMPOSITION} 자동 적용`,
          });
        }

        const { sheetQty, sheetQtyUnit } = resolveSheetQty(item);
        const savedBomItem = await queryRunner.manager.save(BomItem, {
          bom,
          material,
          category: item.category || 'GENERAL',
          colorCode,
          spec,
          consumption: item.consumption ?? 0,
          requiredQty: item.requiredQty ?? 0,
          // PR-220: 엑셀 매핑 경로는 sheetQty를 보내지 않으므로 항상 null(변경 없음).
          sheetQty,
          sheetQtyUnit,
          // PR-098: 공급처는 작업지시서 문서 자체에는 없는 정보(실제 발주 단계에서
          // 결정)라 AI가 추정해서 채워 보내도 'N/A' 같은 문자열로 확정 저장하지 않는다
          // — "진짜로 빈 값"을 구분할 수 있어야 화면에서 "미정"으로 정확히 표시된다.
          supplier: item.supplier || null,
          unitPrice: item.unitPrice ?? 0,
          remarks: item.remarks || 'N/A',
          composition,
          hsCode: item.hsCode ?? null,
          // PR-175: 사람이 검토 화면에서 확인한 최종 실/테이프 종류만 반영한다(AI
          // 후보를 그대로 저장하지 않음 — commitAnalysis 쪽에서 이미 사람이 확인한
          // 값만 여기로 넘어온다).
          threadType: (item.threadType as any) ?? null,
          tapeType: (item.tapeType as any) ?? null,
        });
        bom.items = [...(bom.items ?? []), savedBomItem];
      }

      // PR-235: 저장 전 비교 화면에서 "삭제"로 고른 기존 행 — 발주(취소 제외)가 하나라도
      // 연결돼 있으면 서버가 다시 검증해 거부한다(화면의 비활성 처리와 별개로, 요청
      // 자체가 조작되거나 화면과 서버 사이에 시간차가 있어도 안전). 자재 마스터(Item)는
      // 절대 삭제하지 않는다 — BomItem(및 그 상세)만 지운다.
      for (const d of payload.decisions?.existing ?? []) {
        if (d.action !== 'delete') continue;
        const target = (bom.items ?? []).find((bi) => bi.id === d.bomItemId);
        if (!target) {
          throw new BadRequestException(`BOM 행 #${d.bomItemId}은(는) 스타일 ${styleNo}의 자재명세가 아닙니다.`);
        }
        const materialId = target.material?.id;
        const linkedCount = materialId
          ? await queryRunner.manager.count(PurchaseOrder, {
              where: linkedPurchaseOrderWhere(styleNo, materialId),
            })
          : 0;
        if (linkedCount > 0) {
          throw new BadRequestException(
            `BOM 행 #${d.bomItemId}(${target.material?.name ?? ''})은(는) 발주 ${linkedCount}건이 연결되어 삭제할 수 없습니다.`,
          );
        }
        await queryRunner.manager.delete(BomItem, target.id);
        bom.items = (bom.items ?? []).filter((bi) => bi.id !== target.id);
        notices.push({
          type: 'AUTO_APPLIED',
          code: 'BOM_ITEM_DELETED',
          message: `${target.material?.name ?? ''}(${target.colorCode}/${target.spec}) 행을 삭제했습니다(자재 마스터는 유지).`,
        });
      }

      if (options.afterMerge) await options.afterMerge(queryRunner.manager);

      await queryRunner.commitTransaction();
      return {
        success: true,
        styleNo,
        notices,
        warnings: notices.map((n) => n.message),
        ...(options.overviewGuard ? { orderOverviewConflicts } : {}),
      };
    } catch (err) {
      await queryRunner.rollbackTransaction();
      if (err instanceof BadRequestException || err instanceof NotFoundException) throw err;
      throw new InternalServerErrorException(err);
    } finally {
      await queryRunner.release();
    }
  }

  // PR-198: 엑셀 업로드 저장 전 "기존 BOM과 비교"(읽기 전용, 저장 안 함). 이미 활성 BOM이
  // 있는 스타일에서만 비교 화면을 보여줄 필요가 있다 — 없으면 그냥 commit()이 새로 만든다.
  async diff(payload: BomDiffRequestDto): Promise<BomDiffResponse> {
    const { styleNo, bomItems } = payload;
    const existingBoms = await this.dataSource.manager.find(Bom, {
      where: { style: { styleNo } },
      relations: ['items', 'items.material'],
    });
    const bom = pickActiveBom(existingBoms);
    if (!bom || (bom.items ?? []).length === 0) {
      return { hasExistingBom: false };
    }

    const materialIds = [...new Set((bom.items ?? []).map((i) => i.material?.id).filter((v): v is number => v != null))];
    const linkedCounts = new Map<number, number>();
    if (materialIds.length > 0) {
      const pos = await this.dataSource.manager.find(PurchaseOrder, {
        where: { styleNo, itemId: In(materialIds), status: Not(PurchaseOrderStatus.CANCELLED) },
      });
      for (const po of pos) {
        linkedCounts.set(po.itemId, (linkedCounts.get(po.itemId) ?? 0) + 1);
      }
    }

    const existingRows: BomDiffExistingRow[] = (bom.items ?? []).map((i) => ({
      bomItemId: i.id,
      itemName: i.material?.name ?? '',
      category: i.category ?? null,
      colorCode: i.colorCode ?? null,
      spec: i.spec ?? null,
      consumption: Number(i.consumption),
      linkedPoCount: (i.material?.id != null ? linkedCounts.get(i.material.id) : undefined) ?? 0,
    }));
    const incomingRows: BomDiffIncomingRow[] = bomItems.map((item) => ({
      itemName: item.itemName,
      category: item.category ?? null,
      colorCode: item.colorCode ?? null,
      spec: item.spec ?? null,
      consumption: item.consumption ?? null,
      composition: item.composition ?? null,
    }));

    const { rows, similarPairs } = classifyBomDiff(existingRows, incomingRows);
    return { hasExistingBom: true, rows, similarPairs };
  }

  // PR-235(PILOT-23 후속): 작지 저장 전 "기존 자재와 비교"(읽기 전용, 저장 안 함) —
  // AI 인식 경로 전용. diff()와 원칙은 같지만(기존 BOM이 없거나 빈 스타일은 비교 없이
  // 바로 저장) commit()이 실제로 쓰는 매칭 키(PR-233 정규화 이름+색상+규격)로 same을
  // 판정해야 화면과 저장 결과가 어긋나지 않는다 — classifyBomDiff(이름 exact-trim)를
  // 쓰지 않고 별도 분류 함수(sales-order-bom-compare.util.ts)를 쓴다.
  async compareSalesOrderBom(payload: SalesOrderBomCompareRequestDto): Promise<SalesOrderBomCompareResponse> {
    const { styleNo, bomItems } = payload;
    // PR-249: 오더개요 항목별 비교(읽기 전용) — 기존 스타일에 오더개요가 있을 때만.
    let overviewRows: OrderOverviewCompareRow[] | undefined;
    if (payload.overview) {
      const existingStyle = await this.dataSource.manager.findOne(MasterStyle, { where: { styleNo }, relations: ['overview'] });
      if (existingStyle?.overview) {
        overviewRows = compareOrderOverview(existingStyle.overview as unknown as Record<string, unknown>, payload.overview);
      }
    }
    const existingBoms = await this.dataSource.manager.find(Bom, {
      where: { style: { styleNo } },
      relations: ['items', 'items.material'],
    });
    const bom = pickActiveBom(existingBoms);
    if (!bom || (bom.items ?? []).length === 0) {
      return { hasExistingBom: false, rows: [], ...(overviewRows ? { overview: overviewRows } : {}) };
    }

    const materialIds = [...new Set((bom.items ?? []).map((i) => i.material?.id).filter((v): v is number => v != null))];
    const linkedCounts = new Map<number, number>();
    const receivedCounts = new Map<number, number>();
    if (materialIds.length > 0) {
      const pos = await this.dataSource.manager.find(PurchaseOrder, {
        where: linkedPurchaseOrderWhere(styleNo, In(materialIds)),
      });
      for (const po of pos) {
        linkedCounts.set(po.itemId, (linkedCounts.get(po.itemId) ?? 0) + 1);
        if (po.status === PurchaseOrderStatus.RECEIVED) {
          receivedCounts.set(po.itemId, (receivedCounts.get(po.itemId) ?? 0) + 1);
        }
      }
    }

    const existingRows: SalesOrderBomCompareExistingRow[] = (bom.items ?? []).map((i) => {
      const linkedPurchaseOrderCount = (i.material?.id != null ? linkedCounts.get(i.material.id) : undefined) ?? 0;
      const linkedReceivingCount = (i.material?.id != null ? receivedCounts.get(i.material.id) : undefined) ?? 0;
      const canDelete = linkedPurchaseOrderCount === 0;
      return {
        bomItemId: i.id,
        itemName: i.material?.name ?? '',
        englishName: i.material?.englishName ?? null,
        category: i.category ?? null,
        colorCode: i.colorCode ?? null,
        spec: i.spec ?? null,
        consumption: Number(i.consumption),
        requiredQty: Number(i.requiredQty),
        unit: i.material?.unit ?? null,
        remarks: i.remarks ?? null,
        composition: i.composition ?? null,
        sheetQty: i.sheetQty != null ? Number(i.sheetQty) : null,
        hasManualOverride: i.manualRequiredQty != null,
        hasConfirmedUnitPrice: Number(i.unitPrice) > 0,
        hasSubtypeAssignment: i.threadType != null || i.tapeType != null,
        linkedPurchaseOrderCount,
        linkedReceivingCount,
        canDelete,
        blockedReason: canDelete
          ? null
          : `발주 ${linkedPurchaseOrderCount}건 연결${linkedReceivingCount > 0 ? `(입고 ${linkedReceivingCount}건 포함)` : ''}`,
      };
    });

    const incomingRows: SalesOrderBomCompareIncomingRow[] = bomItems.map((item) => ({
      itemName: item.itemName,
      englishName: item.englishName ?? null,
      category: item.category ?? null,
      colorCode: item.colorCode ?? null,
      spec: item.spec ?? null,
      consumption: item.consumption ?? null,
      requiredQty: item.requiredQty ?? null,
      composition: item.composition ?? null,
    }));

    const rows = classifySalesOrderBomCompare(existingRows, incomingRows);
    return { hasExistingBom: true, rows, ...(overviewRows ? { overview: overviewRows } : {}) };
  }

  // PR-198: bom-diff 비교 화면에서 사람이 행별로 고른 동작을 적용한다(all-or-nothing —
  // 하나라도 이 스타일 BOM 소속이 아닌 bomItemId가 섞이면 전체 롤백). commit()의
  // "같은 (자재명,색상,규격)이면 절대 덮어쓰지 않는다" 규칙과 달리, 여기서는 사람이
  // 화면에서 명시적으로 고른 행만 실제로 값을 바꾼다.
  async reconcile(payload: BomReconcileRequestDto): Promise<BomReconcileResult> {
    const { styleNo, actions } = payload;
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    const warnings: string[] = [];
    const applied = { overwritten: 0, added: 0, removed: 0, replaced: 0 };

    try {
      const boms = await queryRunner.manager.find(Bom, {
        where: { style: { styleNo } },
        relations: ['items', 'items.material', 'style', 'style.overview'],
      });
      const bom = pickActiveBom(boms);
      if (!bom) {
        throw new NotFoundException(`등록된 자재명세가 없습니다: ${styleNo}`);
      }

      const bomItemIds = new Set((bom.items ?? []).map((i) => i.id));
      for (const action of actions) {
        if ((action.type === 'OVERWRITE' || action.type === 'REMOVE' || action.type === 'REPLACE') && !action.bomItemId) {
          throw new BadRequestException(`${action.type} 동작에는 bomItemId가 필요합니다.`);
        }
        if (action.bomItemId != null && !bomItemIds.has(action.bomItemId)) {
          throw new BadRequestException(`BOM 행 #${action.bomItemId}은(는) 스타일 ${styleNo}의 자재명세가 아닙니다.`);
        }
        if ((action.type === 'OVERWRITE' || action.type === 'ADD' || action.type === 'REPLACE') && !action.newItem) {
          throw new BadRequestException(`${action.type} 동작에는 newItem이 필요합니다.`);
        }
      }

      // PR-273: 연결된 발주(취소 제외)가 있는 BOM 행의 제거·교체는 쓰기 전에 요청 전체를 거부한다(일부만 적용하지 않음).
      // 판정은 PR-272 와 같은 linkedPurchaseOrderWhere — (스타일, 교체 전 기존 자재) 단위라 같은 자재의 중복 행은 함께 막힌다.
      const blockedRemove: string[] = [];
      const blockedReplace: string[] = [];
      const linkedCountByMaterial = new Map<number, number>();
      const seenBlockedRows = new Set<number>();
      for (const action of actions) {
        if (action.type !== 'REMOVE' && action.type !== 'REPLACE') continue;
        const target = (bom.items ?? []).find((i) => i.id === action.bomItemId)!;
        if (seenBlockedRows.has(target.id)) continue;
        const materialId = target.material?.id;
        if (materialId == null) continue;
        let linkedCount = linkedCountByMaterial.get(materialId);
        if (linkedCount === undefined) {
          linkedCount = await queryRunner.manager.count(PurchaseOrder, { where: linkedPurchaseOrderWhere(styleNo, materialId) });
          linkedCountByMaterial.set(materialId, linkedCount);
        }
        if (linkedCount > 0) {
          seenBlockedRows.add(target.id);
          const label = `${target.category ?? ''}/${target.material?.name ?? ''}/${target.colorCode ?? ''}/${target.spec ?? ''} 발주 ${linkedCount}건`;
          (action.type === 'REMOVE' ? blockedRemove : blockedReplace).push(label);
        }
      }
      const describeBlocked = (labels: string[]) =>
        labels.slice(0, 10).join('; ') + (labels.length > 10 ? ` 외 ${labels.length - 10}건` : '');
      if (blockedRemove.length > 0 || blockedReplace.length > 0) {
        const parts: string[] = [];
        if (blockedRemove.length > 0) {
          parts.push(`발주·입고·선적이 연결된 행은 엑셀 기준으로 제거할 수 없습니다 — ${describeBlocked(blockedRemove)}`);
        }
        if (blockedReplace.length > 0) {
          parts.push(`발주·입고·선적이 연결된 행은 엑셀 기준으로 교체할 수 없습니다 — ${describeBlocked(blockedReplace)}`);
        }
        throw new BadRequestException(`${parts.join(' / ')}. 적용된 내용은 없습니다.`);
      }

      const totalQty = Number(bom.style?.overview?.totalQty);
      const hasTotalQty = Number.isFinite(totalQty) && totalQty > 0;
      let items = [...(bom.items ?? [])];

      const findOrCreateMaterial = async (itemName: string): Promise<Item> => {
        let material = await queryRunner.manager.findOne(Item, { where: { name: itemName } });
        if (!material) {
          material = await queryRunner.manager.save(Item, {
            code: `MAT-${Math.random().toString(36).substr(2, 5).toUpperCase()}`,
            name: itemName,
            type: ItemType.RAW_MATERIAL,
            unit: 'EA',
          });
        }
        return material;
      };

      const applyNewItemValues = (bomItem: BomItem, newItem: CommitBomItemDto) => {
        if (newItem.category !== undefined) bomItem.category = newItem.category || 'GENERAL';
        if (newItem.colorCode !== undefined) bomItem.colorCode = normalizeKeyPart(newItem.colorCode);
        if (newItem.spec !== undefined) bomItem.spec = normalizeKeyPart(newItem.spec);
        if (newItem.supplier !== undefined) bomItem.supplier = newItem.supplier || null;
        if (newItem.unitPrice !== undefined) bomItem.unitPrice = newItem.unitPrice ?? 0;
        if (newItem.remarks !== undefined) bomItem.remarks = newItem.remarks || 'N/A';
        // PR-248: 엑셀 reconcile 의 OVERWRITE/REPLACE 도 PR-246 규칙을 따른다 — 기존 혼용률이 비어 있으면 채우고,
        // 같으면 그대로, 다르면 유지(엑셀이 조용히 바꾸지 않음), 들어온 값이 비면 기존 값을 지우지 않는다.
        if (newItem.composition !== undefined) {
          const incoming = compositionForStorage(newItem.composition);
          const comp = resolveCompositionUpdate(bomItem.composition, incoming.value, false);
          if (comp.changed) {
            bomItem.composition = comp.value as string;
            if (incoming.expandedFrom) warnings.push(compositionExpandedNotice(newItem.itemName, incoming.expandedFrom, comp.value as string).message);
          } else if (comp.keptDifferent) {
            warnings.push(`${newItem.itemName} 혼용률이 기존 값과 달라 기존 값을 유지했습니다.`);
          }
        }
        if (newItem.hsCode !== undefined) bomItem.hsCode = newItem.hsCode ?? null;
        if (newItem.threadType !== undefined) bomItem.threadType = (newItem.threadType as any) ?? null;
        if (newItem.tapeType !== undefined) bomItem.tapeType = (newItem.tapeType as any) ?? null;
        if (newItem.consumption !== undefined) {
          const consumption = newItem.consumption ?? 0;
          bomItem.consumption = consumption;
          bomItem.requiredQty = hasTotalQty
            ? Math.round(consumption * totalQty * 10000) / 10000
            : (newItem.requiredQty ?? bomItem.requiredQty);
        }
      };

      for (const action of actions) {
        if (action.type === 'OVERWRITE') {
          const bomItem = items.find((i) => i.id === action.bomItemId)!;
          const before = { consumption: Number(bomItem.consumption), spec: bomItem.spec, colorCode: bomItem.colorCode };
          applyNewItemValues(bomItem, action.newItem!);
          const saved = await queryRunner.manager.save(BomItem, bomItem);
          items = items.map((i) => (i.id === saved.id ? saved : i));
          this.logger.log(`BomItem #${saved.id} 덮어쓰기: ${JSON.stringify(before)} → consumption=${saved.consumption}, spec=${saved.spec}, colorCode=${saved.colorCode}`);
          applied.overwritten++;
        } else if (action.type === 'ADD') {
          const newItem = action.newItem!;
          const material = await findOrCreateMaterial(newItem.itemName);
          // PR-258: 행 생성은 공용 루틴(createBomRowFromNewItem)으로 뺐다 — 동작은 이전과 같고, 겉감 보충도 같은 루틴을 쓴다.
          // PR-266: 약어는 reconcile 의 호출 지점에서 푼다 — createBomRowFromNewItem 은 겉감 보충(PR-258)과 함께 써서 바꾸지 않는다.
          const expanded = compositionForStorage(newItem.composition);
          if (expanded.expandedFrom) warnings.push(compositionExpandedNotice(newItem.itemName, expanded.expandedFrom, expanded.value as string).message);
          const rowInput: CommitBomItemDto = expanded.expandedFrom ? { ...newItem, composition: expanded.value as string } : newItem;
          const saved = await this.createBomRowFromNewItem(queryRunner.manager, bom, material, rowInput, hasTotalQty, totalQty);
          items.push(saved);
          this.logger.log(`BomItem #${saved.id} 추가(엑셀 기준): ${newItem.itemName}`);
          applied.added++;
        } else if (action.type === 'REMOVE') {
          const bomItem = items.find((i) => i.id === action.bomItemId)!;
          await queryRunner.manager.delete(BomItem, bomItem.id);
          items = items.filter((i) => i.id !== bomItem.id);
          this.logger.log(`BomItem #${bomItem.id} 제거(엑셀 기준 — 자재 마스터/발주는 유지)`);
          applied.removed++;
        } else if (action.type === 'REPLACE') {
          const bomItem = items.find((i) => i.id === action.bomItemId)!;
          const newItem = action.newItem!;
          const beforeMaterialId = bomItem.material?.id ?? null;
          bomItem.material = await findOrCreateMaterial(newItem.itemName);
          // PR-231: 자재 교체는 수동 지정 값을 이어가지 않는다(초기화가 기본 — swapMaterial과 동일 원칙).
          bomItem.manualRequiredQty = null;
          bomItem.manualRequiredQtyNote = null;
          bomItem.manualRequiredQtyAt = null;
          applyNewItemValues(bomItem, newItem);
          const saved = await queryRunner.manager.save(BomItem, bomItem);
          items = items.map((i) => (i.id === saved.id ? saved : i));
          this.logger.log(`BomItem #${saved.id} 자재 교체: material ${beforeMaterialId} → ${saved.material?.id}(${newItem.itemName})`);
          applied.replaced++;
        }
      }

      await queryRunner.commitTransaction();
      return { styleNo, applied, remainingBomItemCount: items.length, warnings };
    } catch (err) {
      await queryRunner.rollbackTransaction();
      if (err instanceof BadRequestException || err instanceof NotFoundException) throw err;
      throw new InternalServerErrorException(err);
    } finally {
      await queryRunner.release();
    }
  }

  // PR-258: bom-reconcile ADD 의 행 생성 루틴(원래 reconcile 안에 인라인) — 필요량은 스타일 총수량이 양수면 요척×총수량, 아니면
  // newItem.requiredQty ?? 0. 구분은 비면 'GENERAL', 색상·규격은 normalizeKeyPart, 혼용률은 들어온 값 그대로(없으면 null).
  private async createBomRowFromNewItem(
    manager: EntityManager,
    bom: Bom,
    material: Item,
    newItem: CommitBomItemDto,
    hasTotalQty: boolean,
    totalQty: number,
  ): Promise<BomItem> {
    const consumption = newItem.consumption ?? 0;
    const requiredQty = hasTotalQty ? Math.round(consumption * totalQty * 10000) / 10000 : (newItem.requiredQty ?? 0);
    return manager.save(BomItem, {
      bom,
      material,
      category: newItem.category || 'GENERAL',
      colorCode: normalizeKeyPart(newItem.colorCode),
      spec: normalizeKeyPart(newItem.spec),
      consumption,
      requiredQty,
      supplier: newItem.supplier || null,
      unitPrice: newItem.unitPrice ?? 0,
      remarks: newItem.remarks || 'N/A',
      composition: newItem.composition ?? null,
      hsCode: newItem.hsCode ?? null,
      threadType: (newItem.threadType as any) ?? null,
      tapeType: (newItem.tapeType as any) ?? null,
    });
  }

  // PR-258: 겉감 행 일괄 보충 — 읽기 전용 사전 판정. 스타일 하나의 입력(파싱된 BOM 행)을 라이브 DB 와 비교해
  // judgeOuterFabricSupplement 결과를 돌려준다. 쓰기 쿼리 없음(SELECT 만).
  async checkOuterFabricSupplement(payload: BomDiffRequestDto): Promise<OuterFabricSupplementResponse> {
    return this.runOuterFabricSupplement(payload, false);
  }

  // PR-258: 보충 실행 — 한 트랜잭션 안에서 라이브 상태로 판정을 다시 수행하고, eligible 일 때만 겉감 BomItem 1행을 추가한다.
  // 스타일·오더개요·선적일·계약·색상×사이즈·기존 BOM 행은 읽기만 한다(쓰기는 BomItem 1행 + 필요 시 새 Item 1건).
  async supplementOuterFabric(payload: BomDiffRequestDto): Promise<OuterFabricSupplementResponse> {
    return this.runOuterFabricSupplement(payload, true);
  }

  private async runOuterFabricSupplement(payload: BomDiffRequestDto, apply: boolean): Promise<OuterFabricSupplementResponse> {
    const styleNo = payload?.styleNo;
    const incoming = payload?.bomItems;
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    if (apply) await queryRunner.startTransaction();
    const manager = queryRunner.manager;
    try {
      const style =
        typeof styleNo === 'string' && styleNo.trim() !== ''
          ? await manager.findOne(MasterStyle, { where: { styleNo }, relations: ['overview'] })
          : null;

      // 동시 요청이 겹쳐 겉감 행이 둘 생기지 않도록 활성 BOM 행을 잠근다(잠금을 얻은 뒤에 아래에서 행을 다시 읽어 판정한다).
      const lockedBomId = apply && style ? await this.lockActiveBomRow(manager, styleNo) : null;

      const boms = style ? await manager.find(Bom, { where: { style: { styleNo } }, relations: ['items', 'items.material'] }) : [];
      const bom = pickActiveBom(boms);
      const liveRows: BomDiffExistingRow[] | null = bom
        ? (bom.items ?? []).map((i) => ({
            bomItemId: i.id,
            itemName: i.material?.name ?? '',
            category: i.category ?? null,
            colorCode: i.colorCode ?? null,
            spec: i.spec ?? null,
            consumption: Number(i.consumption),
            linkedPoCount: 0,
          }))
        : null;

      const judgement = judgeOuterFabricSupplement({ styleNo, registered: !!style, liveRows, incomingRows: incoming });
      if (!apply || !judgement.eligible || !bom || !style) {
        if (apply) await queryRunner.rollbackTransaction();
        return { styleNo: typeof styleNo === 'string' ? styleNo : '', applied: false, ...judgement };
      }

      const row = (incoming as CommitBomItemDto[])[judgement.outerRowIndex as number];
      const material = await this.findOrCreateMaterialNormalized(manager, row);
      const totalQty = Number(style.overview?.totalQty);
      const hasTotalQty = Number.isFinite(totalQty) && totalQty > 0;
      // PR-267: 다른 저장 경로(PR-266)와 같은 규칙 — 정리(앞뒤 공백 제거, 빈 값은 null) 뒤에 약어를 푼다. 풀 수 없으면 원문 그대로
      // 저장한다(보충을 막지 않는다). 응답에는 알림 필드가 없어 따로 알리지 않는다.
      const newItem: CommitBomItemDto = { ...row, composition: compositionForStorage(cleanComposition(row.composition)).value ?? undefined };
      const saved = await this.createBomRowFromNewItem(manager, bom, material.item, newItem, hasTotalQty, totalQty);
      await queryRunner.commitTransaction();
      this.logger.log(`겉감 보충: BomItem #${saved.id} 추가(스타일 BOM #${lockedBomId ?? bom.id})`);
      return { styleNo, applied: true, addedBomItemId: saved.id, createdMaterial: material.created, ...judgement };
    } catch (err) {
      if (apply && queryRunner.isTransactionActive) await queryRunner.rollbackTransaction();
      if (err instanceof BadRequestException || err instanceof NotFoundException) throw err;
      throw new InternalServerErrorException(err);
    } finally {
      await queryRunner.release();
    }
  }

  // PR-258: PostgreSQL 에서만 활성 BOM 행 하나를 잠근다(호출 측의 트랜잭션 매니저를 그대로 쓴다). SQLite 는 건너뛴다.
  // 잠금 쿼리가 실패하면 예외가 그대로 올라가 호출 측이 롤백한다(잠금 없이 계속 쓰지 않는다). 겉감 보충과 혼용률 채우기가 같이 쓴다.
  private async lockActiveBomRow(manager: EntityManager, styleNo: string): Promise<number | null> {
    if (this.dataSource.options.type !== 'postgres') return null;
    const light = await manager.find(Bom, { where: { style: { styleNo } } });
    const picked = pickActiveBom(light);
    if (!picked) return null;
    await manager.createQueryBuilder(Bom, 'b').setLock('pessimistic_write').where('b.id = :id', { id: picked.id }).getOne();
    return picked.id;
  }

  // PR-264: 겉감 혼용률 일괄 채우기 — 읽기 전용 사전 판정. 쓰기 쿼리 없음(SELECT 만).
  async checkOuterFabricCompositionFill(payload: BomDiffRequestDto): Promise<OuterFabricCompositionFillResponse> {
    return this.runOuterFabricCompositionFill(payload, false);
  }

  // PR-264: 실행 — 한 트랜잭션 안에서 라이브 상태로 판정을 다시 수행하고, eligible 일 때만 기존 겉감 행 1개의 composition 한 칸을 채운다.
  async fillOuterFabricComposition(payload: BomDiffRequestDto): Promise<OuterFabricCompositionFillResponse> {
    return this.runOuterFabricCompositionFill(payload, true);
  }

  private async runOuterFabricCompositionFill(payload: BomDiffRequestDto, apply: boolean): Promise<OuterFabricCompositionFillResponse> {
    const styleNo = payload?.styleNo;
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    if (apply) await queryRunner.startTransaction();
    const manager = queryRunner.manager;
    try {
      const validStyleNo = typeof styleNo === 'string' && styleNo.trim() !== '';
      const style = validStyleNo ? await manager.findOne(MasterStyle, { where: { styleNo } }) : null;
      if (apply && style) await this.lockActiveBomRow(manager, styleNo);

      const boms = style ? await manager.find(Bom, { where: { style: { styleNo } }, relations: ['items'] }) : [];
      const items = pickActiveBom(boms)?.items ?? null;
      const liveRows: FillLiveRow[] | null = items
        ? items.map((i) => ({
            bomItemId: i.id,
            category: i.category ?? null,
            spec: i.spec ?? null,
            consumption: i.consumption == null ? null : Number(i.consumption),
            composition: i.composition ?? null,
            colorCode: i.colorCode ?? null, // PR-269: 다중 줄 경로의 색상 짝짓기용(1줄 경로는 읽지 않는다)
          }))
        : null;

      // PR-269: 1줄 경로(PR-264/266)를 먼저 그대로 호출하고, 겉감 계열이 여러 줄인 경우에만 색상 짝짓기 경로로 넘어간다.
      const judgement = judgeOuterFabricCompositionFillWithMulti({ styleNo, registered: !!style, liveRows, incomingRows: payload?.bomItems });
      const responseStyleNo = typeof styleNo === 'string' ? styleNo : '';

      // PR-269: 다중 줄 경로 — 판정은 위에서 잠금 안에서 끝났다. 쓰기는 'fill' 줄의 composition 한 칸뿐이고, 줄마다 판정 때 읽은 값 그대로일 때만
      // 갱신한다(1줄 경로와 같은 조건부 UPDATE). 한 줄이라도 0행이면 지금까지의 갱신을 모두 롤백한다(부분 적용 금지).
      if (judgement.matchMode === 'multi') {
        if (!apply || !judgement.eligible) {
          if (apply) await queryRunner.rollbackTransaction();
          return { styleNo: responseStyleNo, applied: false, ...judgement };
        }
        const updatedIds: number[] = [];
        for (const fillRow of (judgement.rows ?? []).filter((r) => r.status === 'fill')) {
          const live = liveRows?.find((r) => r.bomItemId === fillRow.bomItemId);
          const update = manager
            .createQueryBuilder()
            .update(BomItem)
            .set({ composition: fillRow.incomingComposition as string })
            .where('id = :id', { id: fillRow.bomItemId });
          if (!live || live.composition == null) update.andWhere('composition IS NULL');
          else update.andWhere('composition = :previous', { previous: live.composition });
          const result = live ? await update.execute() : { affected: 0 };
          if (result.affected !== 1) {
            await queryRunner.rollbackTransaction();
            return {
              ...judgement,
              styleNo: responseStyleNo,
              applied: false,
              eligible: false,
              reason: 'CHANGED_DURING_RUN',
              message: COMPOSITION_FILL_MESSAGES.CHANGED_DURING_RUN,
            };
          }
          updatedIds.push(fillRow.bomItemId);
        }
        await queryRunner.commitTransaction();
        this.logger.log(`겉감 혼용률 채움(색상별 ${updatedIds.length}줄): BomItem #${updatedIds.join(', #')}`);
        return { styleNo: responseStyleNo, applied: true, updatedBomItemIds: updatedIds, ...judgement };
      }
      const target = liveRows?.find((r) => r.bomItemId === judgement.targetBomItemId);
      if (!apply || !judgement.eligible || !target) {
        if (apply) await queryRunner.rollbackTransaction();
        return { styleNo: responseStyleNo, applied: false, ...judgement };
      }

      // composition 한 칸만 UPDATE 한다(엔티티 save 를 쓰지 않는다). 판정 때 읽은 값 그대로일 때만 쓴다 — BOM 행 잠금을
      // 거치지 않는 다른 수정(BOM 화면의 행 수정 등)이 그 사이에 값을 넣었으면 0행이 되어 덮어쓰지 않는다.
      const update = manager
        .createQueryBuilder()
        .update(BomItem)
        .set({ composition: judgement.incomingComposition as string })
        .where('id = :id', { id: target.bomItemId });
      if (target.composition == null) update.andWhere('composition IS NULL');
      else update.andWhere('composition = :previous', { previous: target.composition });
      const result = await update.execute();
      if (result.affected !== 1) {
        await queryRunner.rollbackTransaction();
        return {
          ...judgement,
          styleNo: responseStyleNo,
          applied: false,
          eligible: false,
          reason: 'CHANGED_DURING_RUN',
          message: COMPOSITION_FILL_MESSAGES.CHANGED_DURING_RUN,
        };
      }
      await queryRunner.commitTransaction();
      this.logger.log(`겉감 혼용률 채움: BomItem #${target.bomItemId}`);
      return { styleNo: responseStyleNo, applied: true, updatedBomItemId: target.bomItemId, ...judgement };
    } catch (err) {
      if (apply && queryRunner.isTransactionActive) await queryRunner.rollbackTransaction();
      if (err instanceof BadRequestException || err instanceof NotFoundException) throw err;
      throw new InternalServerErrorException(err);
    } finally {
      await queryRunner.release();
    }
  }

  // PR-258: commit() 과 같은 매칭(PR-233 정규화 이름, 같은 정규화 이름이 여럿이면 가장 오래된 id)으로 겉감 Item 을 재사용하고, 없을 때만 만든다.
  private async findOrCreateMaterialNormalized(manager: EntityManager, row: CommitBomItemDto): Promise<{ item: Item; created: boolean }> {
    const key = normalizeForFuzzyMatch(row.itemName);
    const names = await manager.find(Item, { select: { id: true, name: true } });
    const matches = key ? names.filter((n) => normalizeForFuzzyMatch(n.name) === key).sort((a, b) => a.id - b.id) : [];
    if (matches.length > 0) {
      const found = await manager.findOneOrFail(Item, { where: { id: matches[0].id } });
      if (row.englishName && !found.englishName) {
        found.englishName = row.englishName; // PR-234: 비어 있을 때만 채운다
        return { item: await manager.save(Item, found), created: false };
      }
      return { item: found, created: false };
    }
    const created = await manager.save(Item, {
      code: `MAT-${Math.random().toString(36).substr(2, 5).toUpperCase()}`,
      name: row.itemName,
      type: ItemType.RAW_MATERIAL,
      unit: 'EA',
      englishName: row.englishName || undefined,
    });
    return { item: created, created: true };
  }

  // commit()의 "이미 등록된 (자재명,색상,규격) 조합" 처리를 공용화한 것 — 자연
  // 매칭(existingBomItem)과 PR-235의 mergeInto(사람이 비교 화면에서 강제로 지정한
  // 기존 행) 양쪽에서 똑같이 쓴다. 확정 값(수동 필요수량·확정 단가·종류 지정·요척·
  // 색상·규격·비고)은 항상 기존 그대로 두고, 차이는 NEEDS_REVIEW 알림으로만 기록한다
  // (사람이 확인 후 수동 변경). sheetQty/sheetQtyUnit만 예외로 갱신한다(PR-220/211).
  private async applyIncomingToExistingBomItem(
    item: CommitBomItemDto,
    existingBomItem: BomItem,
    notices: CommitNotice[],
    queryRunner: ReturnType<DataSource['createQueryRunner']>,
    overwriteComposition = false,
    skipComposition = false,
  ): Promise<void> {
    const newConsumption = item.consumption ?? 0;
    const newRequiredQty = item.requiredQty ?? 0;
    if (
      Number(existingBomItem.consumption) !== Number(newConsumption) ||
      Number(existingBomItem.requiredQty) !== Number(newRequiredQty)
    ) {
      notices.push({
        type: 'NEEDS_REVIEW',
        code: 'BOM_ITEM_VALUE_DIFF',
        message:
          `${item.itemName}(${existingBomItem.colorCode}/${existingBomItem.spec}) 기존 값(요척 ${existingBomItem.consumption}, 소요량 ${existingBomItem.requiredQty}) ` +
          `→ 새 값(요척 ${newConsumption}, 소요량 ${newRequiredQty}) — 자동 반영하지 않음, 확인 후 수동 변경 필요`,
      });
    }
    let needsSave = false;
    const resolved = resolveSheetQty(item);
    if (resolved.sheetQty != null) {
      existingBomItem.sheetQty = resolved.sheetQty;
      existingBomItem.sheetQtyUnit = resolved.sheetQtyUnit;
      needsSave = true;
    }

    // PR-246: 혼용률 — 비어 있음→채움 / 같음→변화 없음 / 다름→기존 값 유지(사람이 "새 값으로
    // 바꾸기"를 눌러 overwriteComposition=true를 보낸 행만 교체) / 들어온 값이 비어 있음→기존 값을
    // 지우지 않음. 화면이 틀려도 이 규칙은 서버가 강제한다.
    const incoming = compositionForStorage(item.composition);
    const comp = skipComposition
      ? resolveCompositionUpdate(existingBomItem.composition, null, false)
      : resolveCompositionUpdate(existingBomItem.composition, incoming.value, overwriteComposition);
    if (comp.changed) {
      const wasEmpty = comp.status === 'fillEmpty';
      existingBomItem.composition = comp.value as string;
      needsSave = true;
      // 실제로 저장하는 경우에만 "풀어 저장했다"고 알린다(유지한 경우에는 알리지 않는다).
      if (incoming.expandedFrom) notices.push(compositionExpandedNotice(item.itemName, incoming.expandedFrom, comp.value as string));
      if (wasEmpty) {
        notices.push({
          type: 'AUTO_APPLIED',
          code: 'COMPOSITION_FILLED',
          message: `${item.itemName}(${existingBomItem.colorCode}/${existingBomItem.spec}) 혼용률이 비어 있어 새 값으로 채웠습니다.`,
        });
      }
    } else if (comp.keptDifferent) {
      notices.push({
        type: 'NEEDS_REVIEW',
        code: 'COMPOSITION_DIFF_KEPT',
        message: `${item.itemName}(${existingBomItem.colorCode}/${existingBomItem.spec}) 혼용률이 기존 값과 달라 기존 값을 유지했습니다 — 바꾸려면 비교 화면의 "새 값으로 바꾸기"를 사용하세요.`,
      });
    }

    if (needsSave) await queryRunner.manager.save(BomItem, existingBomItem);
  }

  // 기존 StyleOverview를 새 값으로 필드 단위 병합한다. factory는 예외: 기존 값이 이미
  // 있으면 새 값이 달라도 자동으로 덮어쓰지 않고 notices(NEEDS_REVIEW)에만 기록한다(관세사/영업
  // 검토 없이 "국가 단위 기본값" 위에 "구체적 공장명"이 실수로 덮어써지는 걸 막기 위함).
  // 나머지 필드는 이번 요청 값이 있으면(null/undefined가 아니면) 덮어쓰고, 없으면
  // 기존 값을 그대로 둔다.
  // PR-249: 오더개요 병합 가드(순수 규칙은 order-overview-merge.util.ts).
  private guardedMergeOrderFields(
    overview: StyleOverview,
    overviewData: CommitMappingDto['overviewData'],
    notices: CommitNotice[],
    guard: { overwrite: ReadonlySet<string>; conflicts: OrderOverviewConflict[]; legacyFields?: ReadonlySet<string>; keptHint?: string },
  ): void {
    const target = overview as unknown as Record<string, unknown>;
    const incomingData = overviewData as unknown as Record<string, unknown>;
    for (const field of ORDER_OVERVIEW_FIELDS) {
      if (guard.legacyFields?.has(field)) continue; // 별도 규칙이 있는 필드는 mergeOverview 의 기존 분기가 처리
      const row = classifyOrderOverviewField(field, target[field], incomingData[field]);
      const apply = row.status === 'fillEmpty' || (row.status === 'differs' && guard.overwrite.has(field));
      if (apply) {
        target[field] = field === 'targetRdd' ? new Date(String(incomingData[field])) : incomingData[field];
      } else if (row.status === 'differs') {
        guard.conflicts.push({ field, existing: row.existing, incoming: row.incoming });
        notices.push({
          type: 'NEEDS_REVIEW',
          code: 'ORDER_OVERVIEW_DIFF_KEPT',
          message: `오더개요 ${ORDER_OVERVIEW_FIELD_LABELS[field as OrderOverviewField]}: 기존 '${row.existing}' → 새 값 '${row.incoming}' — 기존 값을 유지했습니다${guard.keptHint ?? '(개별 저장의 비교 화면에서 항목별로 바꿀 수 있습니다).'}`,
        });
      }
    }
  }

  private mergeOverview(
    overview: StyleOverview,
    overviewData: CommitMappingDto['overviewData'],
    notices: CommitNotice[],
    quantitySum = 0,
    guard?: { overwrite: ReadonlySet<string>; conflicts: OrderOverviewConflict[]; legacyFields?: ReadonlySet<string>; keptHint?: string },
  ): void {
    if (overviewData.factory) {
      if (overview.factory && overview.factory !== overviewData.factory) {
        notices.push({
          type: 'NEEDS_REVIEW',
          code: 'FACTORY_MISMATCH',
          message: `기존 factory 값 '${overview.factory}' → 새 값 '${overviewData.factory}' — 자동 반영하지 않음, 확인 후 수동 변경 필요`,
        });
      } else if (!overview.factory) {
        overview.factory = overviewData.factory;
      }
    }

    // PR-211: MATERIAL LIST의 QTY 칸이 비어 있으면 파서가 0으로 만든다
    // (section-parser.util.ts:40-41, 실측 118/118 시트가 이 칸이 비어 있어 항상 0).
    // `!= null`은 0을 "값이 있다"로 취급해 기존 총수량을 0으로 덮어써 버리는 사고가
    // 있었다(PILOT-13) — 들어온 값이 유한한 양수일 때만 갱신한다. 0/NaN/null/undefined/
    // 음수는 "못 읽음"으로 보고 기존 값을 그대로 둔다.
    // PR-212 확장: headerRow 기반 값(overviewData.totalQty)이 유한한 양수면 기존 PR-211
    // 동작 그대로 항상 갱신한다(기존 값이 양수여도 — 이 경로는 "진짜로 다시 읽은 값"이라
    // PR-211이 막던 "0으로 덮어쓰기 사고"와는 다른 경우). headerRow 값이 못 읽혔고(0 등)
    // 기존 값도 비어 있을 때만 색상×사이즈 합계 후보(totalQtyCandidate)로 채운다 — 이
    // 후보로는 기존 양수 값을 절대 덮어쓰지 않는다(지시서 규칙). 기존 양수 값을 그대로 둔
    // 경우(headerRow로 갱신하지 않은 경우)에만, 합계와 다르면 참고용 알림을 남긴다.
    const existingPositive = Number.isFinite(Number(overview.totalQty)) && Number(overview.totalQty) > 0;
    const oldTotalQty = Number(overview.totalQty);
    const incomingTotalQtyValid = Number.isFinite(overviewData.totalQty) && overviewData.totalQty > 0;

    if (guard) {
      // PR-252: legacyFields(엑셀 경로의 총수량)는 가드에서 빠지므로 아래 기존 총수량 분기를 그대로 탄다.
      // PR-249: 가드 모드 — 총수량·바이어·스타일명·브랜드·품목·임가공·납기는 비어 있으면 채우고, 같으면 그대로,
      // 다르면 유지(충돌 알림), 들어온 값이 비면 보존. 사용자가 항목별로 고른 필드만 교체한다.
      this.guardedMergeOrderFields(overview, overviewData, notices, guard);
    }
    if (!guard || guard.legacyFields?.has('totalQty')) {
      if (incomingTotalQtyValid) {
        overview.totalQty = overviewData.totalQty;
      } else if (!existingPositive && Number.isFinite(overviewData.totalQtyCandidate) && (overviewData.totalQtyCandidate as number) > 0) {
        overview.totalQty = overviewData.totalQtyCandidate as number;
      }
    }

    if (existingPositive && !incomingTotalQtyValid && quantitySum > 0 && oldTotalQty !== quantitySum) {
      notices.push({
        type: 'NEEDS_REVIEW',
        code: 'TOTAL_QTY_MISMATCH',
        message: `기존 총수량 ${oldTotalQty} ↔ 색상×사이즈 합계 ${quantitySum} — 다릅니다(참고용, 자동 반영하지 않음).`,
      });
    }
    if (overviewData.shipDate) overview.firstShipDate = new Date(overviewData.shipDate);
    if (!guard) {
      if (overviewData.buyer) overview.buyer = overviewData.buyer;
      if (overviewData.styleName != null) overview.styleName = overviewData.styleName;
      if (overviewData.brand != null) overview.brand = overviewData.brand;
      if (overviewData.itemType != null) overview.itemType = overviewData.itemType;
      if (overviewData.productionType != null) overview.productionType = overviewData.productionType;
      if (overviewData.targetRdd) overview.targetRdd = new Date(overviewData.targetRdd);
    }

    // PR-168: 미도 전용 수기 CMT단가 — factory와 같은 이유로 재커밋 시 기존 값을
    // 조용히 덮어쓰지 않는다(사람이 한 번 확인해 저장한 단가를 재분석 결과로 실수로
    // 갈아엎지 않기 위함). 값이 다르면 NEEDS_REVIEW로만 기록하고, 기존 값이 아직
    // 없을 때만 채운다.
    if (overviewData.cmtPrice != null) {
      if (overview.cmtPrice != null && Number(overview.cmtPrice) !== overviewData.cmtPrice) {
        notices.push({
          type: 'NEEDS_REVIEW',
          code: 'CMT_PRICE_MISMATCH',
          message: `기존 CMT단가 '${overview.cmtPrice}' → 새 값 '${overviewData.cmtPrice}' — 자동 반영하지 않음, 확인 후 수동 변경 필요`,
        });
      } else if (overview.cmtPrice == null) {
        overview.cmtPrice = overviewData.cmtPrice;
      }
    }
  }

  // PR-212: 재업로드 시 전체 삭제 후 삽입이 아니라 (color,size) 키 단위로 병합한다.
  // - 새 시트에 있는데 기존에 없으면: INSERT(source=MATERIAL_LIST).
  // - 기존이 source=MANUAL이면: 건드리지 않고 알림(QTY_KEPT_MANUAL).
  // - 그 밖의 기존 행(MATERIAL_LIST/AI)이 값이 같으면: 변화 없음. 다르면: UPDATE + 알림(QTY_UPDATED).
  // - 기존에는 있고 새 시트에는 없으면: 삭제하지 않고 알림(QTY_NOT_IN_SHEET)만.
  // incoming이 undefined면(구버전 프런트 등 필드를 안 보낸 요청) 완전히 손대지 않는다 —
  // "시트에 없음"과 "안 보냄"을 구분해야, 파서가 CLOOR/SIZE를 못 찾은 정상 케이스(빈 배열)와
  // 수량 기능 자체를 모르는 옛 요청을 섞어서 기존 행을 "시트에 없다"고 잘못 알리지 않는다.
  private async mergeColorSizeQuantities(
    manager: EntityManager,
    styleNo: string,
    incoming: { color: string; size: string; qty: number }[] | undefined,
    notices: CommitNotice[],
  ): Promise<void> {
    if (!incoming) return;

    const existing = await manager.find(StyleColorSizeQuantity, { where: { styleNo, market: QuantityMarket.DOMESTIC } });
    const existingByKey = new Map(existing.map((e) => [`${e.color}\u0000${e.size}`, e]));
    const incomingKeys = new Set(incoming.map((i) => `${i.color}\u0000${i.size}`));

    let updatedCount = 0;
    let keptManualCount = 0;
    const updatedSamples: string[] = [];

    for (const inc of incoming) {
      const key = `${inc.color}\u0000${inc.size}`;
      const ex = existingByKey.get(key);
      if (!ex) {
        await manager.save(StyleColorSizeQuantity, {
          styleNo,
          color: inc.color,
          size: inc.size,
          market: QuantityMarket.DOMESTIC,
          qty: inc.qty,
          source: QuantitySource.MATERIAL_LIST,
        });
        continue;
      }
      if (ex.source === QuantitySource.MANUAL) {
        keptManualCount++;
        continue;
      }
      if (Number(ex.qty) === Number(inc.qty)) continue;
      const before = ex.qty;
      ex.qty = inc.qty;
      ex.source = QuantitySource.MATERIAL_LIST;
      await manager.save(StyleColorSizeQuantity, ex);
      updatedCount++;
      if (updatedSamples.length < 10) updatedSamples.push(`${inc.color}/${inc.size}: ${before}→${inc.qty}`);
    }

    if (keptManualCount > 0) {
      notices.push({
        type: 'NEEDS_REVIEW',
        code: 'QTY_KEPT_MANUAL',
        message: `색상×사이즈 수량 ${keptManualCount}건은 수동으로 수정된 값이라 건드리지 않았습니다.`,
      });
    }
    if (updatedCount > 0) {
      const sampleText = updatedSamples.join(', ') + (updatedCount > 10 ? ` 등 ${updatedCount}건` : '');
      notices.push({
        type: 'AUTO_APPLIED',
        code: 'QTY_UPDATED',
        message: `색상×사이즈 수량 ${updatedCount}건이 바뀌어 갱신했습니다: ${sampleText}`,
      });
    }
    const notInSheetCount = existing.filter((e) => !incomingKeys.has(`${e.color}\u0000${e.size}`)).length;
    if (notInSheetCount > 0) {
      notices.push({
        type: 'NEEDS_REVIEW',
        code: 'QTY_NOT_IN_SHEET',
        message: `기존 색상×사이즈 수량 ${notInSheetCount}건은 이번 시트에 없어 그대로 두었습니다(삭제하지 않음).`,
      });
    }
  }
}
