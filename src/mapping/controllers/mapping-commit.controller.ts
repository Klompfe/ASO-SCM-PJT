import { BadRequestException, Controller, Get, HttpCode, Post, Body, Query, UseFilters } from '@nestjs/common';
import { MappingCommitService } from '../services/mapping-commit.service';
import { ApiTags, ApiOperation, ApiQuery } from '@nestjs/swagger';
import { CommitMappingDto } from '../dto/commit-mapping.dto';
import { BomDiffRequestDto } from '../dto/bom-diff.dto';
import { BomReconcileRequestDto } from '../dto/bom-reconcile.dto';
import { BomItemValidationErrorFilter } from '../filters/bom-item-validation-error.filter';

@ApiTags('데이터 매핑 커밋 API')
@Controller('mapping')
export class MappingCommitController {
  constructor(private readonly mappingCommitService: MappingCommitService) {}

  @ApiOperation({ summary: '해당 styleNo가 이미 등록(승인)되어 있는지 확인' })
  @ApiQuery({ name: 'styleNo', required: true, example: 'MB62SLM103Z' })
  @Get('check-exists')
  async checkExists(@Query('styleNo') styleNo: string) {
    if (!styleNo) throw new BadRequestException('styleNo는 필수입니다.');
    return await this.mappingCommitService.checkExists(styleNo);
  }

  // PR-236: class-validator의 영문 오류("bomItems.N.필드 must be a string")를 행
  // 번호(1부터)·한글 항목명으로 바꾼다 — 이 라우트에만 적용(전역 아님, 다른 응답
  // 모양·메시지는 그대로).
  @ApiOperation({ summary: '최종 매핑 데이터 저장' })
  @Post('commit')
  @UseFilters(BomItemValidationErrorFilter)
  async commit(@Body() payload: CommitMappingDto) {
    // PR-252: 기존 스타일의 오더개요는 조용히 덮어쓰지 않는다(PR-249 규칙을 같은 코드로 적용) — 총수량만 PR-211/212 규칙(엑셀 값이 기준)을 그대로 쓴다.
    // 신규 스타일은 가드 대상이 아니라 전부 저장된다. 다른 값은 기존 유지 + orderOverviewConflicts 응답.
    return await this.mappingCommitService.commit(payload, {
      overviewGuard: {
        overwrite: new Set<string>(),
        legacyFields: new Set<string>(['totalQty']),
        keptHint: '(오더개요 수정 화면(스타일 관리)에서 바꿀 수 있습니다).',
      },
    });
  }

  // PR-198: 저장 전 "기존 BOM과 비교"(읽기 전용, 저장 안 함) — 화면이 저장 버튼을 누르면
  // 먼저 이걸 호출해 비교 화면을 보여줄지 결정한다.
  @ApiOperation({ summary: '자재명세 엑셀을 기존 BOM과 비교(저장하지 않음)' })
  @Post('bom-diff')
  async bomDiff(@Body() payload: BomDiffRequestDto) {
    return await this.mappingCommitService.diff(payload);
  }

  // PR-258: 겉감 행 일괄 보충 — 이미 등록된 스타일에 겉감 행 1개만 추가한다(스타일 정보·오더개요·선적일·계약·기존 BOM 행은 불변).
  // 사전 판정은 읽기 전용. 요청 하나는 스타일 하나. 판정 결과(eligible 여부)는 HTTP 200 으로 돌려주고 입력 형식 오류만 400 이다.
  @ApiOperation({ summary: '겉감 행 보충 가능 여부 사전 판정(읽기 전용, 저장 안 함)' })
  @Post('outer-fabric-supplement/check')
  @HttpCode(200)
  async outerFabricSupplementCheck(@Body() payload: BomDiffRequestDto) {
    return await this.mappingCommitService.checkOuterFabricSupplement(payload);
  }

  @ApiOperation({ summary: '겉감 행 1개 보충(트랜잭션 안에서 다시 판정, 적격일 때만 추가)' })
  @Post('outer-fabric-supplement')
  @HttpCode(200)
  async outerFabricSupplement(@Body() payload: BomDiffRequestDto) {
    return await this.mappingCommitService.supplementOuterFabric(payload);
  }

  // PR-264: 겉감 혼용률 일괄 채우기 — 기존 겉감 행 1개의 빈 혼용률 칸만 채운다(행 추가·삭제·다른 값 변경 없음).
  // 요청 모양·HTTP 규약은 위 겉감 보충과 같다.
  @ApiOperation({ summary: '겉감 혼용률 채우기 가능 여부 사전 판정(읽기 전용, 저장 안 함)' })
  @Post('outer-fabric-composition-fill/check')
  @HttpCode(200)
  async outerFabricCompositionFillCheck(@Body() payload: BomDiffRequestDto) {
    return await this.mappingCommitService.checkOuterFabricCompositionFill(payload);
  }

  @ApiOperation({ summary: '비어 있는 겉감 혼용률 1칸 채우기(트랜잭션 안에서 다시 판정, 적격일 때만 갱신)' })
  @Post('outer-fabric-composition-fill')
  @HttpCode(200)
  async outerFabricCompositionFill(@Body() payload: BomDiffRequestDto) {
    return await this.mappingCommitService.fillOuterFabricComposition(payload);
  }

  // PR-198: 비교 화면에서 사람이 고른 행별 동작(덮어쓰기/추가/제거/교체)을 적용한다.
  @ApiOperation({ summary: '비교 화면에서 고른 행별 동작을 BOM에 적용' })
  @Post('bom-reconcile')
  async bomReconcile(@Body() payload: BomReconcileRequestDto) {
    return await this.mappingCommitService.reconcile(payload);
  }
}
