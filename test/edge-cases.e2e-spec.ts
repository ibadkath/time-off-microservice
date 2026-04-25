import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { MockHcmServer } from './mock-hcm/mock-hcm.server';
import { createTestApp } from './helpers/app-factory';

/**
 * Edge-Case & Boundary Tests
 *
 * Covers precision, boundary conditions, and multi-location isolation — areas
 * that behave correctly in the happy path but can silently break when decimal
 * arithmetic, exact-boundary checks, or row-isolation assumptions are wrong.
 */
describe('Edge Cases & Boundary Conditions (e2e)', () => {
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

  async function seedLocal(employeeId: string, locationId: string, amount: number) {
    await request(app.getHttpServer())
      .post('/balances')
      .send({ employeeId, locationId, amount })
      .expect(201);
  }

  async function getLocalBalance(employeeId: string, locationId: string): Promise<number> {
    const res = await request(app.getHttpServer())
      .get(`/balances/lookup?employeeId=${employeeId}&locationId=${locationId}`)
      .expect(200);
    return res.body.amount;
  }

  // ── Exact-boundary arithmetic ────────────────────────────────────────────

  it('succeeds when requesting exactly the full remaining balance (balance → 0)', async () => {
    await seedLocal('edge-exact', 'loc-1', 5);

    const res = await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'edge-exact', locationId: 'loc-1', days: 5 });

    expect(res.status).toBe(201);
    expect(res.body.status).toBe('SYNCED');
    expect(await getLocalBalance('edge-exact', 'loc-1')).toBe(0);
  });

  it('fails immediately when balance is exactly 0', async () => {
    await seedLocal('edge-zero', 'loc-1', 0);

    const res = await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'edge-zero', locationId: 'loc-1', days: 1 });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/insufficient balance/i);
    expect(hcm.receivedRequests).toHaveLength(0);
  });

  it('fails when requesting 1 day more than the balance', async () => {
    await seedLocal('edge-over-by-one', 'loc-1', 4);

    const res = await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'edge-over-by-one', locationId: 'loc-1', days: 5 });

    expect(res.status).toBe(400);
    expect(await getLocalBalance('edge-over-by-one', 'loc-1')).toBe(4);
  });

  // ── Decimal days ────────────────────────────────────────────────────────

  it('handles half-day (0.5) requests correctly', async () => {
    await seedLocal('edge-half', 'loc-1', 3);

    const res = await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'edge-half', locationId: 'loc-1', days: 0.5 });

    expect(res.status).toBe(201);
    expect(res.body.days).toBe(0.5);
    expect(await getLocalBalance('edge-half', 'loc-1')).toBeCloseTo(2.5, 5);
  });

  it('accumulates decimal deductions correctly across sequential requests', async () => {
    await seedLocal('edge-decimal-seq', 'loc-1', 3);

    for (let i = 0; i < 3; i++) {
      const res = await request(app.getHttpServer())
        .post('/time-off')
        .send({ employeeId: 'edge-decimal-seq', locationId: 'loc-1', days: 0.5 });
      expect(res.status).toBe(201);
    }

    // 3 - (3 × 0.5) = 1.5
    expect(await getLocalBalance('edge-decimal-seq', 'loc-1')).toBeCloseTo(1.5, 5);
  });

  it('rejects a 0.5-day request when only 0.4 days remain', async () => {
    await seedLocal('edge-decimal-fail', 'loc-1', 0.4);

    const res = await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'edge-decimal-fail', locationId: 'loc-1', days: 0.5 });

    expect(res.status).toBe(400);
    expect(await getLocalBalance('edge-decimal-fail', 'loc-1')).toBeCloseTo(0.4, 5);
  });

  it('handles large decimal balance amounts without precision loss', async () => {
    await seedLocal('edge-large', 'loc-1', 999.75);

    const res = await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'edge-large', locationId: 'loc-1', days: 0.25 });

    expect(res.status).toBe(201);
    expect(await getLocalBalance('edge-large', 'loc-1')).toBeCloseTo(999.5, 5);
  });

  // ── Multi-location isolation ─────────────────────────────────────────────

  it('tracks balances independently per location for the same employee', async () => {
    await seedLocal('edge-multi', 'loc-nyc', 10);
    await seedLocal('edge-multi', 'loc-la', 5);
    await seedLocal('edge-multi', 'loc-chi', 8);

    // Deduct from NYC
    await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'edge-multi', locationId: 'loc-nyc', days: 3 })
      .expect(201);

    // Deduct from LA
    await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'edge-multi', locationId: 'loc-la', days: 5 })
      .expect(201);

    // Chicago untouched
    expect(await getLocalBalance('edge-multi', 'loc-nyc')).toBe(7);
    expect(await getLocalBalance('edge-multi', 'loc-la')).toBe(0);
    expect(await getLocalBalance('edge-multi', 'loc-chi')).toBe(8);
  });

  it('insufficient balance at one location does not block requests at another', async () => {
    await seedLocal('edge-block', 'loc-nyc', 1);
    await seedLocal('edge-block', 'loc-la', 10);

    // NYC fails
    const nycRes = await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'edge-block', locationId: 'loc-nyc', days: 5 });
    expect(nycRes.status).toBe(400);

    // LA succeeds independently
    const laRes = await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'edge-block', locationId: 'loc-la', days: 5 });
    expect(laRes.status).toBe(201);

    expect(await getLocalBalance('edge-block', 'loc-nyc')).toBe(1);
    expect(await getLocalBalance('edge-block', 'loc-la')).toBe(5);
  });

  it('a failed HCM rollback at one location does not touch another location balance', async () => {
    await seedLocal('edge-rollback-iso', 'loc-nyc', 10);
    await seedLocal('edge-rollback-iso', 'loc-la', 10);
    hcm.failForEmployees.add('edge-rollback-iso');

    // Both requests fail at HCM — both should roll back independently
    await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'edge-rollback-iso', locationId: 'loc-nyc', days: 4 });

    await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'edge-rollback-iso', locationId: 'loc-la', days: 6 });

    expect(await getLocalBalance('edge-rollback-iso', 'loc-nyc')).toBe(10);
    expect(await getLocalBalance('edge-rollback-iso', 'loc-la')).toBe(10);
  });

  // ── Batch sync edge cases ────────────────────────────────────────────────

  it('batch sync with an empty records array makes no changes', async () => {
    await seedLocal('edge-empty-batch', 'loc-1', 10);

    await request(app.getHttpServer())
      .post('/sync/batch')
      .send({ records: [] })
      .expect(201);

    expect(await getLocalBalance('edge-empty-batch', 'loc-1')).toBe(10);
  });

  it('batch sync sets a balance to exactly 0', async () => {
    await seedLocal('edge-batch-zero', 'loc-1', 15);

    await request(app.getHttpServer())
      .post('/sync/batch')
      .send({ records: [{ employeeId: 'edge-batch-zero', locationId: 'loc-1', amount: 0 }] })
      .expect(201);

    expect(await getLocalBalance('edge-batch-zero', 'loc-1')).toBe(0);
  });

  it('batch sync handles decimal amounts without precision loss', async () => {
    await seedLocal('edge-batch-decimal', 'loc-1', 10);

    await request(app.getHttpServer())
      .post('/sync/batch')
      .send({ records: [{ employeeId: 'edge-batch-decimal', locationId: 'loc-1', amount: 7.25 }] })
      .expect(201);

    expect(await getLocalBalance('edge-batch-decimal', 'loc-1')).toBeCloseTo(7.25, 5);
  });

  it('batch sync updates multiple locations for the same employee independently', async () => {
    await seedLocal('edge-batch-multi', 'loc-nyc', 5);
    await seedLocal('edge-batch-multi', 'loc-la', 5);

    await request(app.getHttpServer())
      .post('/sync/batch')
      .send({
        records: [
          { employeeId: 'edge-batch-multi', locationId: 'loc-nyc', amount: 12 },
          { employeeId: 'edge-batch-multi', locationId: 'loc-la', amount: 3 },
        ],
      })
      .expect(201);

    expect(await getLocalBalance('edge-batch-multi', 'loc-nyc')).toBe(12);
    expect(await getLocalBalance('edge-batch-multi', 'loc-la')).toBe(3);
  });

  // ── DTO validation ───────────────────────────────────────────────────────

  it('rejects a time-off request with days = 0', async () => {
    await seedLocal('edge-dto', 'loc-1', 10);

    const res = await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'edge-dto', locationId: 'loc-1', days: 0 });

    expect(res.status).toBe(400);
  });

  it('rejects a time-off request with negative days', async () => {
    await seedLocal('edge-dto-neg', 'loc-1', 10);

    const res = await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'edge-dto-neg', locationId: 'loc-1', days: -3 });

    expect(res.status).toBe(400);
  });

  it('rejects a balance upsert with a negative amount', async () => {
    const res = await request(app.getHttpServer())
      .post('/balances')
      .send({ employeeId: 'edge-bal-neg', locationId: 'loc-1', amount: -5 });

    expect(res.status).toBe(400);
  });
});
