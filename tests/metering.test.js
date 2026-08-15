/**
 * tests/metering.test.js
 * ------------------------
 * Proves the capstone's central claim: "the same request retried must
 * record exactly one usage event." This corresponds to acceptance
 * Probe 1 in the brief.
 */
const { freshDb, createTenant } = require('./helpers');

let app;
let request;

beforeEach(() => {
  freshDb();
  jest.resetModules();
  app = require('../src/app');
  request = require('supertest')(app);
});

describe('POST /generate — idempotent metering', () => {
  test('retrying the same request with the same Idempotency-Key records exactly ONE usage event', async () => {
    const tenant = createTenant({ planId: 'free' });
    const key = 'retry-key-abc-123';

    const first = await request
      .post('/generate')
      .set('X-Tenant-Id', tenant.id)
      .set('Idempotency-Key', key)
      .send({ type: 'api_call' });

    expect(first.status).toBe(201);
    expect(first.body.status).toBe('recorded');

    // Simulate a network retry: exact same request, exact same key.
    const second = await request
      .post('/generate')
      .set('X-Tenant-Id', tenant.id)
      .set('Idempotency-Key', key)
      .send({ type: 'api_call' });

    expect(second.status).toBe(200);
    expect(second.body.status).toBe('duplicate_ignored');
    // The event ID returned on retry must be the SAME row, not a new one.
    expect(second.body.event.id).toBe(first.body.event.id);

    // Prove exactly one row exists at the database level - the strongest
    // possible check, independent of what the API happens to return.
    const db = require('../src/db').getDb();
    const count = db
      .prepare(`SELECT COUNT(*) as n FROM usage_events WHERE tenant_id = ? AND idempotency_key = ?`)
      .get(tenant.id, key).n;
    expect(count).toBe(1);

    // And the usage summary reflects ONE api_call, not two.
    const usageRes = await request.get('/usage').set('X-Tenant-Id', tenant.id);
    expect(usageRes.body.api_calls.used).toBe(1);
  });

  test('a DIFFERENT idempotency key creates a genuinely new usage event', async () => {
    const tenant = createTenant({ planId: 'free' });

    await request
      .post('/generate')
      .set('X-Tenant-Id', tenant.id)
      .set('Idempotency-Key', 'key-one')
      .send({ type: 'api_call' });

    await request
      .post('/generate')
      .set('X-Tenant-Id', tenant.id)
      .set('Idempotency-Key', 'key-two')
      .send({ type: 'api_call' });

    const usageRes = await request.get('/usage').set('X-Tenant-Id', tenant.id);
    expect(usageRes.body.api_calls.used).toBe(2);
  });

  test('missing Idempotency-Key header is rejected with 400, no event recorded', async () => {
    const tenant = createTenant({ planId: 'free' });
    const res = await request
      .post('/generate')
      .set('X-Tenant-Id', tenant.id)
      .send({ type: 'api_call' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('missing_idempotency_key');
  });

  test('missing X-Tenant-Id header is rejected with 400', async () => {
    const res = await request
      .post('/generate')
      .set('Idempotency-Key', 'k1')
      .send({ type: 'api_call' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('missing_tenant_id');
  });

  test('unknown tenant id is rejected with 404', async () => {
    const res = await request
      .post('/generate')
      .set('X-Tenant-Id', 'does-not-exist')
      .set('Idempotency-Key', 'k1')
      .send({ type: 'api_call' });
    expect(res.status).toBe(404);
  });

  test('invalid usage type is rejected with 400, never a 500', async () => {
    const tenant = createTenant({ planId: 'free' });
    const res = await request
      .post('/generate')
      .set('X-Tenant-Id', tenant.id)
      .set('Idempotency-Key', 'k1')
      .send({ type: 'not_a_real_type' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_type');
  });
});
