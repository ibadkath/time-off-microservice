import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule } from '@nestjs/config';
import { Balance } from '../../src/balances/balance.entity';
import { TimeOffRequest } from '../../src/time-off/time-off-request.entity';
import { BalancesModule } from '../../src/balances/balances.module';
import { TimeOffModule } from '../../src/time-off/time-off.module';
import { HcmModule } from '../../src/hcm/hcm.module';
import { SyncModule } from '../../src/sync/sync.module';

export async function createTestApp(hcmPort: number): Promise<INestApplication> {
  process.env.HCM_BASE_URL = `http://127.0.0.1:${hcmPort}`;

  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
      TypeOrmModule.forRoot({
        type: 'sqlite',
        database: ':memory:',
        entities: [Balance, TimeOffRequest],
        synchronize: true,
        dropSchema: true,
      }),
      BalancesModule,
      TimeOffModule,
      HcmModule,
      SyncModule,
    ],
  }).compile();

  const app = moduleRef.createNestApplication();
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.init();
  return app;
}
