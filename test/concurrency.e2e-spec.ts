import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { MockHcmServer } from './mock-hcm/mock-hcm.server';
import { createTestApp } from './helpers/app-factory';

describe('Concurrency — no double-spending (e2e)', () => {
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

  it('prevents double-spending when two requests race for the same insufficient balance', async () => {
    // Balance is 5 days; two simultaneous requests each asking for 4 days.
    // Only one should succeed — the other must be rejected.
    await seedBalance('emp-race', 'loc-1', 5);

    const [res1, res2] = await Promise.all([
      request(app.getHttpServer())
        .post('/time-off')
        .send({ employeeId: 'emp-race', locationId: 'loc-1', days: 4 }),
      request(app.getHttpServer())
        .post('/time-off')
        .send({ employeeId: 'emp-race', locationId: 'loc-1', days: 4 }),
    ]);

    const statuses = [res1.status, res2.status];
    expect(statuses).toContain(201);   // exactly one success
    expect(statuses).toContain(400);   // exactly one rejection

    // Final balance must not go negative
    const finalBalance = await getBalance('emp-race', 'loc-1');
    expect(finalBalance).toBeGreaterThanOrEqual(0);
    expect(finalBalance).toBe(1); // 5 - 4 = 1 after exactly one success
  });

  it('allows both requests when balance covers both', async () => {
    await seedBalance('emp-plenty', 'loc-1', 20);

    const [res1, res2] = await Promise.all([
      request(app.getHttpServer())
        .post('/time-off')
        .send({ employeeId: 'emp-plenty', locationId: 'loc-1', days: 5 }),
      request(app.getHttpServer())
        .post('/time-off')
        .send({ employeeId: 'emp-plenty', locationId: 'loc-1', days: 5 }),
    ]);

    expect(res1.status).toBe(201);
    expect(res2.status).toBe(201);
    expect(await getBalance('emp-plenty', 'loc-1')).toBe(10);
  });

  it('handles high concurrency without corrupting the balance', async () => {
    // 10 simultaneous requests of 2 days each against a 10-day balance.
    // Exactly 5 should succeed; balance should end at 0.
    await seedBalance('emp-highload', 'loc-1', 10);

    const responses = await Promise.all(
      Array.from({ length: 10 }, () =>
        request(app.getHttpServer())
          .post('/time-off')
          .send({ employeeId: 'emp-highload', locationId: 'loc-1', days: 2 }),
      ),
    );

    const succeeded = responses.filter((r) => r.status === 201).length;
    const failed = responses.filter((r) => r.status === 400).length;

    expect(succeeded).toBe(5);
    expect(failed).toBe(5);
    expect(await getBalance('emp-highload', 'loc-1')).toBe(0);
  });

  it('is isolated per employee — concurrent requests for different employees do not interfere', async () => {
    await seedBalance('emp-a', 'loc-1', 5);
    await seedBalance('emp-b', 'loc-1', 5);

    const [resA, resB] = await Promise.all([
      request(app.getHttpServer())
        .post('/time-off')
        .send({ employeeId: 'emp-a', locationId: 'loc-1', days: 5 }),
      request(app.getHttpServer())
        .post('/time-off')
        .send({ employeeId: 'emp-b', locationId: 'loc-1', days: 5 }),
    ]);

    expect(resA.status).toBe(201);
    expect(resB.status).toBe(201);
    expect(await getBalance('emp-a', 'loc-1')).toBe(0);
    expect(await getBalance('emp-b', 'loc-1')).toBe(0);
  });
});
