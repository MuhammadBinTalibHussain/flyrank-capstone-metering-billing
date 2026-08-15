/**
 * tests/quota.test.js
 * ---------------------
 * Proves the quota boundary is exact: the request AT the limit is
 * allowed, the request that would go OVER the limit is rejected with
 * 429 and a clear message. Corresponds to acceptance Probe 2.
 */
const { freshDb, createTenant } = require('./helpers');

let app;
let request;

beforeEach(() => {
  freshDb();
  app = require('../src/app');
  request = require('supertest')(app);
});

async function makeApiCall(request, tenantId, key) {
  return request
    .post('/generate')
    .set('X-Tenant-Id', tenantId)
    .set('Idempotency-Key', key)
    .send({ type: 'api_call' });
}

describe('GET /generate — quota boundary (Free plan: 1000 API calls/month)', () => {
  test('the 1000th call (exactly at the limit) is ALLOWED', async () => {
    const tenant = createTenant({ planId: 'free' });

    // Insert 999 prior calls directly for test speed.
    const db = require('../src/db').getDb();
    const insert = db.prepare(
      `INSERT INTO usage_events (id, tenant_id, type, quantity, cost_micros, idempotency_key, created_at)
       VALUES (lower(hex(randomblob(16))), ?, 'api_call', 1, 0, ?, datetime('now'))`
    );
    for (let i = 0; i < 999; i++) insert.run(tenant.id, `bulk-${i}`);

    // This is call #1000 - exactly at the limit.
    const res = await makeApiCall(request, tenant.id, 'call-1000');
    expect(res.status).toBe(201);

    const usage = await request.get('/usage').set('X-Tenant-Id', tenant.id);
    expect(usage.body.api_calls.used).toBe(1000);
  });

  test('the 1001st call (one over the limit) is REJECTED with 429 and an explanation', async () => {
    const tenant = createTenant({ planId: 'free' });
    const db = require('../src/db').getDb();
    const insert = db.prepare(
      `INSERT INTO usage_events (id, tenant_id, type, quantity, cost_micros, idempotency_key, created_at)
       VALUES (lower(hex(randomblob(16))), ?, 'api_call', 1, 0, ?, datetime('now'))`
    );
    for (let i = 0; i < 1000; i++) insert.run(tenant.id, `bulk-${i}`);

    const res = await makeApiCall(request, tenant.id, 'call-1001');
    expect(res.status).toBe(429);
    expect(res.body.error).toBe('quota_exceeded');
    expect(res.body.message).toEqual(expect.stringContaining('quota exceeded'));

    // And usage must NOT have been recorded.
    const usage = await request.get('/usage').set('X-Tenant-Id', tenant.id);
    expect(usage.body.api_calls.used).toBe(1000);
  });

  test('999th call (just under the limit) is allowed', async () => {
    const tenant = createTenant({ planId: 'free' });
    const db = require('../src/db').getDb();
    const insert = db.prepare(
      `INSERT INTO usage_events (id, tenant_id, type, quantity, cost_micros, idempotency_key, created_at)
       VALUES (lower(hex(randomblob(16))), ?, 'api_call', 1, 0, ?, datetime('now'))`
    );
    for (let i = 0; i < 998; i++) insert.run(tenant.id, `bulk-${i}`);

    const res = await makeApiCall(request, tenant.id, 'call-999');
    expect(res.status).toBe(201);
  });

  test('a Pro tenant has a much higher limit and is not blocked at 1000', async () => {
    const tenant = createTenant({ planId: 'pro' });
    const db = require('../src/db').getDb();
    const insert = db.prepare(
      `INSERT INTO usage_events (id, tenant_id, type, quantity, cost_micros, idempotency_key, created_at)
       VALUES (lower(hex(randomblob(16))), ?, 'api_call', 1, 0, ?, datetime('now'))`
    );
    for (let i = 0; i < 1000; i++) insert.run(tenant.id, `bulk-${i}`);

    const res = await makeApiCall(request, tenant.id, 'call-1001-pro');
    expect(res.status).toBe(201);
  });

  test('a tenant with a past_due subscription gets 402, not 429', async () => {
    const tenant = createTenant({ planId: 'free' });
    const db = require('../src/db').getDb();
    db.prepare(
      `INSERT INTO subscriptions (id, tenant_id, plan_id, status, updated_at)
       VALUES (lower(hex(randomblob(16))), ?, 'free', 'past_due', datetime('now'))`
    ).run(tenant.id);

    const res = await makeApiCall(request, tenant.id, 'call-pastdue');
    expect(res.status).toBe(402);
    expect(res.body.error).toBe('payment_required');
  });
});

describe('AI token quota (Free plan: 100,000 tokens/month)', () => {
  test('a request that would push total tokens over the limit is rejected with 429', async () => {
    const tenant = createTenant({ planId: 'free' });
    const res = await request
      .post('/generate')
      .set('X-Tenant-Id', tenant.id)
      .set('Idempotency-Key', 'big-token-request')
      .send({ type: 'ai_tokens', input_tokens: 60000, output_tokens: 60000 });

    expect(res.status).toBe(429);
    expect(res.body.error).toBe('quota_exceeded');
  });

  test('a request within the limit is allowed and quantity is the sum of all token categories', async () => {
    const tenant = createTenant({ planId: 'free' });
    const res = await request
      .post('/generate')
      .set('X-Tenant-Id', tenant.id)
      .set('Idempotency-Key', 'ok-token-request')
      .send({
        type: 'ai_tokens',
        input_tokens: 1000,
        cached_input_tokens: 500,
        output_tokens: 300,
        reasoning_tokens: 200
      });

    expect(res.status).toBe(201);
    expect(res.body.event.quantity).toBe(1000 + 500 + 300 + 200);
  });
});
