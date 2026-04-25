import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { MockHcmServer } from './mock-hcm/mock-hcm.server';
import { createTestApp } from './helpers/app-factory';

/**
 * HCM Balance Simulation Tests
 *
 * These tests use the mock HCM server's balance-simulation mode, where the
 * server maintains its own ledger and makes real accept/reject decisions based
 * on HCM-side balance — not a static flag.
 *
 * This verifies the "HCM as source of truth" principle: even when the local
 * microservice believes a balance is sufficient, the HCM's decision is final
 * and any local deduction must be rolled back on rejection.
 */
describe('HCM Balance Simulation — source-of-truth enforcement (e2e)', () => {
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

  async function getHcmBalance(employeeId: string, locationId: string): Promise<number> {
    const res = await request(hcm['server'])
      .get(`/balance/${employeeId}/${locationId}`)
      .expect(200);
    return res.body.amount;
  }

  // ── Happy path ──────────────────────────────────────────────────────────

  it('syncs successfully when both local and HCM balances are sufficient', async () => {
    await seedLocal('sim-emp-1', 'loc-1', 10);
    hcm.useBalanceSimulation = true;
    hcm.seedHcmBalance('sim-emp-1', 'loc-1', 10);

    const res = await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'sim-emp-1', locationId: 'loc-1', days: 4 });

    expect(res.status).toBe(201);
    expect(res.body.status).toBe('SYNCED');

    // Both ledgers must be deducted
    expect(await getLocalBalance('sim-emp-1', 'loc-1')).toBe(6);
    expect(hcm.getHcmBalance('sim-emp-1', 'loc-1')).toBe(6);
  });

  it('forwards the correct payload (employeeId, locationId, days, requestId) to HCM', async () => {
    await seedLocal('sim-payload', 'loc-1', 10);
    hcm.useBalanceSimulation = true;
    hcm.seedHcmBalance('sim-payload', 'loc-1', 10);

    const res = await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'sim-payload', locationId: 'loc-1', days: 3 });

    expect(res.status).toBe(201);
    expect(hcm.receivedRequests).toHaveLength(1);

    const sent = hcm.receivedRequests[0];
    expect(sent.employeeId).toBe('sim-payload');
    expect(sent.locationId).toBe('loc-1');
    expect(sent.days).toBe(3);
    expect(sent.requestId).toBe(res.body.id);
  });

  // ── HCM-side balance divergence ─────────────────────────────────────────

  it('rejects and rolls back when local balance is sufficient but HCM balance is not', async () => {
    // Local thinks there are 10 days; HCM only has 3 (e.g. after a direct HCM adjustment)
    await seedLocal('sim-diverge', 'loc-1', 10);
    hcm.useBalanceSimulation = true;
    hcm.seedHcmBalance('sim-diverge', 'loc-1', 3);

    const res = await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'sim-diverge', locationId: 'loc-1', days: 7 });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/hcm rejected/i);

    // Local balance must be fully restored — no permanent deduction
    expect(await getLocalBalance('sim-diverge', 'loc-1')).toBe(10);

    // HCM balance must be untouched — the HCM itself rejected the request
    expect(hcm.getHcmBalance('sim-diverge', 'loc-1')).toBe(3);
  });

  it('rejects when HCM has zero balance regardless of local balance', async () => {
    await seedLocal('sim-hcm-zero', 'loc-1', 15);
    hcm.useBalanceSimulation = true;
    hcm.seedHcmBalance('sim-hcm-zero', 'loc-1', 0);

    const res = await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'sim-hcm-zero', locationId: 'loc-1', days: 1 });

    expect(res.status).toBe(400);
    expect(await getLocalBalance('sim-hcm-zero', 'loc-1')).toBe(15);
  });

  // ── Sequential depletion ────────────────────────────────────────────────

  it('correctly depletes the HCM ledger across multiple sequential requests', async () => {
    await seedLocal('sim-drain', 'loc-1', 20);
    hcm.useBalanceSimulation = true;
    hcm.seedHcmBalance('sim-drain', 'loc-1', 9);

    // Request 1 — HCM has 9, costs 5 → both succeed
    const r1 = await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'sim-drain', locationId: 'loc-1', days: 5 });
    expect(r1.status).toBe(201);
    expect(hcm.getHcmBalance('sim-drain', 'loc-1')).toBe(4);

    // Request 2 — HCM has 4, costs 4 → both succeed
    const r2 = await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'sim-drain', locationId: 'loc-1', days: 4 });
    expect(r2.status).toBe(201);
    expect(hcm.getHcmBalance('sim-drain', 'loc-1')).toBe(0);

    // Request 3 — HCM exhausted → rejected, local rolled back
    const r3 = await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'sim-drain', locationId: 'loc-1', days: 1 });
    expect(r3.status).toBe(400);

    // Local should reflect the two successful deductions only (20 - 5 - 4 = 11)
    expect(await getLocalBalance('sim-drain', 'loc-1')).toBe(11);
    expect(hcm.getHcmBalance('sim-drain', 'loc-1')).toBe(0);
  });

  // ── Batch sync re-alignment ─────────────────────────────────────────────

  it('re-aligns local balance after HCM batch sync, then accepts requests correctly', async () => {
    // Start with a stale local balance (8), HCM already has 15 after an anniversary bonus
    await seedLocal('sim-realign', 'loc-1', 8);
    hcm.useBalanceSimulation = true;
    hcm.seedHcmBalance('sim-realign', 'loc-1', 15);

    // HCM pushes the corrected corpus
    await request(app.getHttpServer())
      .post('/sync/batch')
      .send({ records: [{ employeeId: 'sim-realign', locationId: 'loc-1', amount: 15 }] })
      .expect(201);

    expect(await getLocalBalance('sim-realign', 'loc-1')).toBe(15);

    // Now a request of 10 should succeed against both ledgers
    const res = await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'sim-realign', locationId: 'loc-1', days: 10 });

    expect(res.status).toBe(201);
    expect(await getLocalBalance('sim-realign', 'loc-1')).toBe(5);
    expect(hcm.getHcmBalance('sim-realign', 'loc-1')).toBe(5);
  });

  it('local balance stays stale until batch sync corrects it', async () => {
    // Local has 5, HCM has 2 — without a batch sync the divergence persists
    await seedLocal('sim-stale', 'loc-1', 5);
    hcm.useBalanceSimulation = true;
    hcm.seedHcmBalance('sim-stale', 'loc-1', 2);

    // Request of 3 passes local check (5 >= 3) but HCM rejects (2 < 3)
    const before = await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'sim-stale', locationId: 'loc-1', days: 3 });
    expect(before.status).toBe(400);
    expect(await getLocalBalance('sim-stale', 'loc-1')).toBe(5); // rolled back

    // After batch sync, local matches HCM (2)
    await request(app.getHttpServer())
      .post('/sync/batch')
      .send({ records: [{ employeeId: 'sim-stale', locationId: 'loc-1', amount: 2 }] })
      .expect(201);

    expect(await getLocalBalance('sim-stale', 'loc-1')).toBe(2);

    // Now a request of 2 passes both checks
    const after = await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'sim-stale', locationId: 'loc-1', days: 2 });
    expect(after.status).toBe(201);
    expect(await getLocalBalance('sim-stale', 'loc-1')).toBe(0);
    expect(hcm.getHcmBalance('sim-stale', 'loc-1')).toBe(0);
  });

  // ── HCM request log ─────────────────────────────────────────────────────

  it('does not call HCM at all when local balance is insufficient', async () => {
    await seedLocal('sim-nohcm', 'loc-1', 2);
    hcm.useBalanceSimulation = true;
    hcm.seedHcmBalance('sim-nohcm', 'loc-1', 20);

    await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'sim-nohcm', locationId: 'loc-1', days: 5 });

    // HCM should never have been contacted — local guard fired first
    expect(hcm.receivedRequests).toHaveLength(0);
    expect(hcm.getHcmBalance('sim-nohcm', 'loc-1')).toBe(20);
  });
});
