import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { BomDuplicateCheckService } from './bom-duplicate-check.service';
import { BomDuplicateCheckQueryDto } from './dto/bom-duplicate-check-query.dto';

// PR-271: GET 만 둔다(읽기 전용). 인증은 기존 BOM 조회와 같은 전역 JWT 가드, 역할 제한 없음.
@ApiTags('자재명세(BOM)')
@ApiBearerAuth()
@Controller('boms/duplicate-check')
export class BomDuplicateCheckController {
  constructor(private readonly service: BomDuplicateCheckService) {}

  @Get()
  @ApiOperation({ summary: 'BOM 행 중복 점검 요약 — 활성 BOM 기준 스타일별(읽기 전용)' })
  findSummary(@Query() query: BomDuplicateCheckQueryDto) {
    return this.service.findSummary(query);
  }

  @Get(':styleNo')
  @ApiOperation({ summary: 'BOM 행 중복 점검 상세 — 한 스타일의 중복 그룹(읽기 전용)' })
  findDetail(@Param('styleNo') styleNo: string) {
    return this.service.findDetail(styleNo);
  }
}
