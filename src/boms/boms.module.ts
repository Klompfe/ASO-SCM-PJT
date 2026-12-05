import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Bom } from './entities/bom.entity';
import { BomItem } from './entities/bom-item.entity';
import { Item } from '../items/entities/item.entity';
import { PurchaseOrder } from '../purchase-orders/entities/purchase-order.entity';
import { BomsController } from './boms.controller';
import { BomsService } from './boms.service';
import { BomDuplicateCheckController } from './bom-duplicate-check.controller';
import { BomDuplicateCheckService } from './bom-duplicate-check.service';

@Module({
  imports: [TypeOrmModule.forFeature([Bom, BomItem, Item, PurchaseOrder])],
  controllers: [BomsController, BomDuplicateCheckController],
  providers: [BomsService, BomDuplicateCheckService],
  exports: [TypeOrmModule],
})
export class BomsModule {}
