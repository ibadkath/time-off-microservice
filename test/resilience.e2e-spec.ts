import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { MockHcmServer } from './mock-hcm/mock-hcm.server';
import { createTestApp } from './helpers/app-factory';

describe('Resilience — HCM failure & balance rollback (e2e)', () => {
  let app: INestApplication;
  let hcm: MockHcmServer;

  beforeAll(async () => {
    hcm = new MockHcmServer();
    const port = await hcm.start();
    app = await createTestApp(port);
  });

  afterAll(async () => {
    await app.close();
    await hcm.stop();
  });

  beforeEach(() => hcm.reset());

  async function seedBalance(employeeId: string, locationId: string, amount: number) {
    await request(app.getHttpServer())
      .post('/balances')
      .send({ employeeId, locationId, amount })
      .expect(201);
  }

  async function getBalance(employeeId: string, locationId: string): Promise<number> {
    const res = await request(app.getHttpServer())
      .get(`/balances/lookup?employeeId=${employeeId}&locationId=${locationId}`)
      .expect(200);
    return res.body.amount;
  }

  it('reverts local balance when HCM returns a 422 error', async () => {
    await seedBalance('emp-fail', 'loc-1', 15);
    hcm.failForEmployees.add('emp-fail');

    const res = await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'emp-fail', locationId: 'loc-1', days: 5 });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/hcm rejected/i);

    // Balance must be fully restored
    expect(await getBalance('emp-fail', 'loc-1')).toBe(15);
  });

  it('stores request as REJECTED after HCM failure', async () => {
    await seedBalance('emp-rej', 'loc-1', 10);
    hcm.failForEmployees.add('emp-rej');

    await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'emp-rej', locationId: 'loc-1', days: 3 });

    const allRequests = await request(app.getHttpServer()).get('/time-off').expect(200);
    const rejected = allRequests.body.filter(
      (r: any) => r.employeeId === 'emp-rej' && r.status === 'REJECTED',
    );
    expect(rejected).toHaveLength(1);
    expect(rejected[0].days).toBe(3);
  });

  it('correctly handles multiple sequential failures without corrupting balance', async () => {
    await seedBalance('emp-multi-fail', 'loc-1', 20);
    hcm.failForEmployees.add('emp-multi-fail');

    for (let i = 0; i < 3; i++) {
      const res = await request(app.getHttpServer())
        .post('/time-off')
        .send({ employeeId: 'emp-multi-fail', locationId: 'loc-1', days: 5 });
      expect(res.status).toBe(400);
    }

    // After 3 failed attempts, balance should still be 20
    expect(await getBalance('emp-multi-fail', 'loc-1')).toBe(20);
  });

  it('allows a subsequent success after a failure restores the balance', async () => {
    await seedBalance('emp-recover', 'loc-1', 10);

    // First request fails at HCM
    hcm.failForEmployees.add('emp-recover');
    await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'emp-recover', locationId: 'loc-1', days: 8 });

    // Balance restored; now remove the failure rule and try again
    hcm.failForEmployees.delete('emp-recover');
    const res = await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'emp-recover', locationId: 'loc-1', days: 8 });

    expect(res.status).toBe(201);
    expect(res.body.status).toBe('SYNCED');
    expect(await getBalance('emp-recover', 'loc-1')).toBe(2);
  });

  it('reverts balance when HCM connection is refused (network error)', async () => {
    await seedBalance('emp-netfail', 'loc-1', 10);
    hcm.forceNetworkError = true;

    const res = await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'emp-netfail', locationId: 'loc-1', days: 4 });

    expect(res.status).toBe(400);
    expect(await getBalance('emp-netfail', 'loc-1')).toBe(10);
  });
});
