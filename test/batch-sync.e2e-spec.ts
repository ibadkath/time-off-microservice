import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { MockHcmServer } from './mock-hcm/mock-hcm.server';
import { createTestApp } from './helpers/app-factory';

describe('Batch Sync — HCM corpus reconciliation (e2e)', () => {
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

  it('overwrites local balances with HCM values (basic reconcile)', async () => {
    await seedBalance('emp-batch-1', 'loc-1', 10);
    await seedBalance('emp-batch-2', 'loc-1', 5);

    const res = await request(app.getHttpServer())
      .post('/sync/batch')
      .send({
        records: [
          { employeeId: 'emp-batch-1', locationId: 'loc-1', amount: 20 },
          { employeeId: 'emp-batch-2', locationId: 'loc-1', amount: 8 },
        ],
      })
      .expect(201);

    expect(res.body.updated).toBe(2);
    expect(await getBalance('emp-batch-1', 'loc-1')).toBe(20);
    expect(await getBalance('emp-batch-2', 'loc-1')).toBe(8);
  });

  it('applies a work-anniversary bonus from HCM', async () => {
    await seedBalance('emp-anniv', 'loc-1', 10);

    // HCM sends the post-bonus total (e.g., + 5 anniversary days)
    await request(app.getHttpServer())
      .post('/sync/batch')
      .send({
        records: [{ employeeId: 'emp-anniv', locationId: 'loc-1', amount: 15 }],
      })
      .expect(201);

    expect(await getBalance('emp-anniv', 'loc-1')).toBe(15);
  });

  it('creates new balance records for employees not yet known locally', async () => {
    const res = await request(app.getHttpServer())
      .post('/sync/batch')
      .send({
        records: [{ employeeId: 'emp-new', locationId: 'loc-99', amount: 12 }],
      })
      .expect(201);

    expect(res.body.updated).toBe(1);
    expect(await getBalance('emp-new', 'loc-99')).toBe(12);
  });

  it('processes a large batch correctly', async () => {
    const records = Array.from({ length: 50 }, (_, i) => ({
      employeeId: `bulk-emp-${i}`,
      locationId: 'loc-bulk',
      amount: i * 2,
    }));

    const res = await request(app.getHttpServer())
      .post('/sync/batch')
      .send({ records })
      .expect(201);

    expect(res.body.updated).toBe(50);

    // Spot-check a few
    expect(await getBalance('bulk-emp-0', 'loc-bulk')).toBe(0);
    expect(await getBalance('bulk-emp-10', 'loc-bulk')).toBe(20);
    expect(await getBalance('bulk-emp-49', 'loc-bulk')).toBe(98);
  });

  it('validates batch dto — rejects malformed payload', async () => {
    await request(app.getHttpServer())
      .post('/sync/batch')
      .send({ records: [{ employeeId: '', locationId: 'loc-1', amount: 5 }] })
      .expect(400);

    await request(app.getHttpServer())
      .post('/sync/batch')
      .send({ records: 'not-an-array' })
      .expect(400);
  });

  it('batch sync does not affect pending time-off requests', async () => {
    await seedBalance('emp-pending-batch', 'loc-1', 10);

    // Submit a successful request first
    await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'emp-pending-batch', locationId: 'loc-1', days: 3 })
      .expect(201);

    // HCM sends updated corpus — balance now reflects 7 remaining
    await request(app.getHttpServer())
      .post('/sync/batch')
      .send({
        records: [{ employeeId: 'emp-pending-batch', locationId: 'loc-1', amount: 7 }],
      })
      .expect(201);

    expect(await getBalance('emp-pending-batch', 'loc-1')).toBe(7);
  });
});
