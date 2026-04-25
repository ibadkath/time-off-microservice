import { Controller, Post, Get, Param, Body, ParseIntPipe } from '@nestjs/common';
import { TimeOffService } from './time-off.service';
import { SubmitTimeOffDto } from './dto/submit-time-off.dto';

@Controller('time-off')
export class TimeOffController {
  constructor(private readonly timeOffService: TimeOffService) {}

  @Post()
  submit(@Body() dto: SubmitTimeOffDto) {
    return this.timeOffService.submit(dto.employeeId, dto.locationId, dto.days);
  }

  @Get()
  findAll() {
    return this.timeOffService.findAll();
  }

  @Get(':id')
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.timeOffService.findOne(id);
  }
}
