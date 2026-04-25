import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Balance } from './balances/balance.entity';
import { TimeOffRequest } from './time-off/time-off-request.entity';
import { BalancesModule } from './balances/balances.module';
import { TimeOffModule } from './time-off/time-off.module';
import { HcmModule } from './hcm/hcm.module';
import { SyncModule } from './sync/sync.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        type: 'sqlite',
        database: config.get('DATABASE_PATH', 'time-off.db'),
        entities: [Balance, TimeOffRequest],
        synchronize: true,
      }),
    }),
    BalancesModule,
    TimeOffModule,
    HcmModule,
    SyncModule,
  ],
})
export class AppModule {}
