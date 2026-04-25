import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Balance } from '../balances/balance.entity';
import { BalanceRecordDto } from './dto/batch-sync.dto';

@Injectable()
export class SyncService {
  private readonly logger = new Logger(SyncService.name);

  constructor(
    @InjectRepository(Balance)
    private readonly balanceRepo: Repository<Balance>,
  ) {}

  /**
   * Full-corpus reconciliation from HCM (source of truth).
   * Each record is upserted so HCM values overwrite local values,
   * preserving any records not mentioned in the batch.
   */
  async batchReconcile(records: BalanceRecordDto[]): Promise<{ updated: number }> {
    this.logger.log(`Batch reconcile: processing ${records.length} records from HCM`);

    for (const record of records) {
      const existing = await this.balanceRepo.findOne({
        where: { employeeId: record.employeeId, locationId: record.locationId },
      });

      if (existing) {
        existing.amount = record.amount;
        await this.balanceRepo.save(existing);
      } else {
        await this.balanceRepo.save(this.balanceRepo.create(record));
      }
    }

    return { updated: records.length };
  }
}
