import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

// PR-271: BOM 중복 점검 요약 조회 조건(읽기 전용).
export class BomDuplicateCheckQueryDto {
  @ApiPropertyOptional({ description: '중복 있는 스타일만(기본 true)', enum: ['true', 'false'] })
  @IsOptional()
  @IsIn(['true', 'false'])
  onlyDuplicated?: 'true' | 'false';

  @ApiPropertyOptional({ description: '페이지 번호(기본 1)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ description: '페이지당 건수(기본 50, 최대 200)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @ApiPropertyOptional({ description: '스타일 번호 검색(부분일치, 대소문자 무시)' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  styleNo?: string;
}
