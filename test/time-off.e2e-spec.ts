import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { MockHcmServer } from './mock-hcm/mock-hcm.server';
import { createTestApp } from './helpers/app-factory';

describe('Time-Off — core request lifecycle (e2e)', () => {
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

  it('returns 400 when no balance record exists for the employee', async () => {
    const res = await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'ghost-emp', locationId: 'loc-1', days: 3 });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/no balance record/i);
  });

  it('returns 400 when balance is insufficient', async () => {
    await seedBalance('emp-low', 'loc-1', 2);

    const res = await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'emp-low', locationId: 'loc-1', days: 5 });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/insufficient balance/i);

    // Balance must be unchanged
    const bal = await request(app.getHttpServer())
      .get('/balances/lookup?employeeId=emp-low&locationId=loc-1')
      .expect(200);
    expect(bal.body.amount).toBe(2);
  });

  it('creates a SYNCED request and deducts the balance on success', async () => {
    await seedBalance('emp-ok', 'loc-1', 10);

    const res = await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'emp-ok', locationId: 'loc-1', days: 4 });

    expect(res.status).toBe(201);
    expect(res.body.status).toBe('SYNCED');
    expect(res.body.days).toBe(4);

    const bal = await request(app.getHttpServer())
      .get('/balances/lookup?employeeId=emp-ok&locationId=loc-1')
      .expect(200);
    expect(bal.body.amount).toBe(6);

    expect(hcm.receivedRequests).toHaveLength(1);
    expect(hcm.receivedRequests[0].employeeId).toBe('emp-ok');
  });

  it('lists all time-off requests', async () => {
    await seedBalance('emp-list', 'loc-1', 20);
    await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'emp-list', locationId: 'loc-1', days: 1 })
      .expect(201);

    const res = await request(app.getHttpServer()).get('/time-off').expect(200);
    const empRequests = res.body.filter((r: any) => r.employeeId === 'emp-list');
    expect(empRequests.length).toBeGreaterThanOrEqual(1);
  });

  it('fetches a single request by id', async () => {
    await seedBalance('emp-single', 'loc-1', 10);
    const created = await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'emp-single', locationId: 'loc-1', days: 2 })
      .expect(201);

    const fetched = await request(app.getHttpServer())
      .get(`/time-off/${created.body.id}`)
      .expect(200);

    expect(fetched.body.id).toBe(created.body.id);
    expect(fetched.body.status).toBe('SYNCED');
  });

  it('validates dto — rejects missing fields', async () => {
    await request(app.getHttpServer())
      .post('/time-off')
      .send({ employeeId: 'emp-x' })
      .expect(400);
  });
});
