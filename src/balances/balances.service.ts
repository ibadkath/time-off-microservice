import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Balance } from './balance.entity';
import { CreateBalanceDto } from './dto/create-balance.dto';

@Injectable()
export class BalancesService {
  constructor(
    @InjectRepository(Balance)
    private readonly balanceRepo: Repository<Balance>,
  ) {}

  async upsert(dto: CreateBalanceDto): Promise<Balance> {
    const existing = await this.balanceRepo.findOne({
      where: { employeeId: dto.employeeId, locationId: dto.locationId },
    });

    if (existing) {
      existing.amount = dto.amount;
      return this.balanceRepo.save(existing);
    }

    const balance = this.balanceRepo.create(dto);
    return this.balanceRepo.save(balance);
  }

  async findAll(): Promise<Balance[]> {
    return this.balanceRepo.find();
  }

  async findOne(employeeId: string, locationId: string): Promise<Balance> {
    const balance = await this.balanceRepo.findOne({
      where: { employeeId, locationId },
    });
    if (!balance) {
      throw new NotFoundException(
        `No balance for employee ${employeeId} at location ${locationId}`,
      );
    }
    return balance;
  }
}
