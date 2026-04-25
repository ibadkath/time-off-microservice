import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource } from 'typeorm';
import { TimeOffRequest, RequestStatus } from './time-off-request.entity';
import { HcmService } from '../hcm/hcm.service';

/**
 * Promise-chaining mutex. Each task runs after the previous one settles,
 * regardless of success or failure. Needed because TypeORM's async sqlite3
 * driver uses a single shared connection — concurrent BEGIN TRANSACTION calls
 * fail with "cannot start a transaction within a transaction".
 */
class AsyncMutex {
  private tail: Promise<void> = Promise.resolve();

  use<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.tail.then(() => fn());
    this.tail = result.then(
      () => {},
      () => {},
    );
    return result;
  }
}

@Injectable()
export class TimeOffService {
  private readonly logger = new Logger(TimeOffService.name);
  private readonly dbMutex = new AsyncMutex();

  constructor(
    @InjectRepository(TimeOffRequest)
    private readonly requestRepo: Repository<TimeOffRequest>,
    private readonly dataSource: DataSource,
    private readonly hcmService: HcmService,
  ) {}

  async submit(employeeId: string, locationId: string, days: number): Promise<TimeOffRequest> {
    // Serialize the read-check-deduct to prevent double-spending
    const requestId = await this.dbMutex.use(() =>
      this.checkAndDeduct(employeeId, locationId, days),
    );

    // HCM call is outside the mutex — it runs concurrently with other requests'
    // check-and-deduct phases and doesn't touch shared DB state.
    try {
      await this.hcmService.submitTimeOff({ employeeId, locationId, days, requestId });
      await this.requestRepo.update(requestId, { status: RequestStatus.SYNCED });
    } catch (hcmErr: any) {
      this.logger.warn(
        `HCM rejected request ${requestId}: ${hcmErr.message}. Reverting local balance.`,
      );
      await this.dbMutex.use(() => this.revert(requestId, employeeId, locationId, days));
      throw new BadRequestException(`HCM rejected the time-off request: ${hcmErr.message}`);
    }

    return this.requestRepo.findOne({ where: { id: requestId } });
  }

  private async checkAndDeduct(
    employeeId: string,
    locationId: string,
    days: number,
  ): Promise<number> {
    return this.dataSource.transaction(async (manager) => {
      const rows: any[] = await manager.query(
        'SELECT id, amount FROM balances WHERE employeeId = ? AND locationId = ?',
        [employeeId, locationId],
      );

      if (!rows.length) {
        throw new BadRequestException(
          `No balance record for employee ${employeeId} at location ${locationId}`,
        );
      }

      const current = parseFloat(rows[0].amount);

      if (current < days) {
        throw new BadRequestException(
          `Insufficient balance. Available: ${current}, Requested: ${days}`,
        );
      }

      await manager.query('UPDATE balances SET amount = amount - ? WHERE id = ?', [
        days,
        rows[0].id,
      ]);

      await manager.query(
        `INSERT INTO time_off_requests (employeeId, locationId, status, days, createdAt)
         VALUES (?, ?, ?, ?, datetime('now'))`,
        [employeeId, locationId, RequestStatus.PENDING, days],
      );

      const [{ id }] = await manager.query('SELECT last_insert_rowid() as id');
      return id as number;
    });
  }

  private async revert(
    requestId: number,
    employeeId: string,
    locationId: string,
    days: number,
  ): Promise<void> {
    try {
      await this.dataSource.transaction(async (manager) => {
        await manager.query(
          'UPDATE balances SET amount = amount + ? WHERE employeeId = ? AND locationId = ?',
          [days, employeeId, locationId],
        );
        await manager.query('UPDATE time_off_requests SET status = ? WHERE id = ?', [
          RequestStatus.REJECTED,
          requestId,
        ]);
      });
    } catch (revertErr: any) {
      this.logger.error(
        `CRITICAL: Failed to revert balance for request ${requestId}: ${revertErr.message}`,
      );
    }
  }

  async findAll(): Promise<TimeOffRequest[]> {
    return this.requestRepo.find({ order: { createdAt: 'DESC' } });
  }

  async findOne(id: number): Promise<TimeOffRequest> {
    return this.requestRepo.findOne({ where: { id } });
  }
}
