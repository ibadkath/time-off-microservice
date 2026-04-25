import { Controller, Post, Body } from '@nestjs/common';
import { SyncService } from './sync.service';
import { BatchSyncDto } from './dto/batch-sync.dto';

@Controller('sync')
export class SyncController {
  constructor(private readonly syncService: SyncService) {}

  @Post('batch')
  batchReconcile(@Body() dto: BatchSyncDto) {
    return this.syncService.batchReconcile(dto.records);
  }
}
