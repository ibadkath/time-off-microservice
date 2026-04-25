import { Controller, Get, Post, Body, Query } from '@nestjs/common';
import { BalancesService } from './balances.service';
import { CreateBalanceDto } from './dto/create-balance.dto';

@Controller('balances')
export class BalancesController {
  constructor(private readonly balancesService: BalancesService) {}

  @Post()
  upsert(@Body() dto: CreateBalanceDto) {
    return this.balancesService.upsert(dto);
  }

  @Get()
  findAll() {
    return this.balancesService.findAll();
  }

  @Get('lookup')
  findOne(@Query('employeeId') employeeId: string, @Query('locationId') locationId: string) {
    return this.balancesService.findOne(employeeId, locationId);
  }
}
