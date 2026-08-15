/**
 * tests/webhooks.test.js
 * -------------------------
 * Proves two things about POST /webhooks/stripe, without needing any
 * real network call to Stripe (signature construction/verification is
 * pure local cryptography, provided by the official `stripe` package):
 *
 *   1. A forged/invalid signature is rejected with 400. Nothing changes.
 *   2. The exact same real event, delivered twice, is only applied once.
 *
 * Together these correspond to acceptance Probe 4, and Probe 3's
 * "webhook flips the tenant Free -> Pro" behavior.
 */
const { freshDb, createTenant } = require('./helpers');
const Stripe = require('stripe');

let app;
let request;
let stripe;

beforeEach(() => {
  freshDb();
  app = require('../src/app');
  request = require('supertest')(app);
  stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
});

function signPayload(payloadObject) {
  const payloadString = JSON.stringify(payloadObject);
  const header = stripe.webhooks.generateTestHeaderString({
    payload: payloadString,
    secret: process.env.STRIPE_WEBHOOK_SECRET
  });
  return { payloadString, header };
}

function buildCheckoutCompletedEvent({ tenantId, customerId, subscriptionId, eventId }) {
  return {
    id: eventId,
    object: 'event',
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_test_123',
        object: 'checkout.session',
        customer: customerId,
        subscription: subscriptionId,
        metadata: { tenant_id: tenantId }
      }
    }
  };
}

describe('POST /webhooks/stripe — signature verification', () => {
  test('a forged/invalid signature is rejected with 400 and changes nothing', async () => {
    const tenant = createTenant({ planId: 'free' });
    const event = buildCheckoutCompletedEvent({
      tenantId: tenant.id,
      customerId: 'cus_fake',
      subscriptionId: 'sub_fake',
      eventId: 'evt_forged_1'
    });
    const payloadString = JSON.stringify(event);

    const res = await request
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 'this_is_not_a_real_signature')
      .send(payloadString);

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_signature');

    // Confirm the tenant's plan did NOT change.
    const db = require('../src/db').getDb();
    const row = db.prepare(`SELECT plan_id FROM tenants WHERE id = ?`).get(tenant.id);
    expect(row.plan_id).toBe('free');
  });

  test('a validly signed checkout.session.completed event flips the tenant Free -> Pro', async () => {
    const tenant = createTenant({ planId: 'free' });
    const event = buildCheckoutCompletedEvent({
      tenantId: tenant.id,
      customerId: 'cus_real_123',
      subscriptionId: 'sub_real_123',
      eventId: 'evt_real_1'
    });
    const { payloadString, header } = signPayload(event);

    const res = await request
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', header)
      .send(payloadString);

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('processed');

    const db = require('../src/db').getDb();
    const row = db.prepare(`SELECT plan_id FROM tenants WHERE id = ?`).get(tenant.id);
    expect(row.plan_id).toBe('pro');

    // GET /usage should now report Pro's higher limits.
    const usageRes = await require('supertest')(app).get('/usage').set('X-Tenant-Id', tenant.id);
    expect(usageRes.body.api_calls.limit).toBeGreaterThan(1000);
  });

  test('the SAME event delivered twice (a Stripe retry) is applied only once', async () => {
    const tenant = createTenant({ planId: 'free' });
    const event = buildCheckoutCompletedEvent({
      tenantId: tenant.id,
      customerId: 'cus_real_456',
      subscriptionId: 'sub_real_456',
      eventId: 'evt_replayed_1'
    });
    const { payloadString, header } = signPayload(event);

    const first = await request
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', header)
      .send(payloadString);
    expect(first.status).toBe(200);
    expect(first.body.status).toBe('processed');

    // Stripe redelivers the exact same event (same id, same signature).
    const second = await request
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', header)
      .send(payloadString);
    expect(second.status).toBe(200);
    expect(second.body.status).toBe('duplicate_ignored');

    // Only one row in processed_webhook_events for this event id.
    const db = require('../src/db').getDb();
    const count = db
      .prepare(`SELECT COUNT(*) as n FROM processed_webhook_events WHERE stripe_event_id = ?`)
      .get(event.id).n;
    expect(count).toBe(1);
  });

  test('customer.subscription.deleted moves a Pro tenant back to Free', async () => {
    const tenant = createTenant({ planId: 'pro' });
    const db = require('../src/db').getDb();
    db.prepare(`UPDATE tenants SET stripe_customer_id = ? WHERE id = ?`).run(
      'cus_to_cancel',
      tenant.id
    );

    const event = {
      id: 'evt_cancel_1',
      object: 'event',
      type: 'customer.subscription.deleted',
      data: {
        object: {
          id: 'sub_to_cancel',
          object: 'subscription',
          customer: 'cus_to_cancel',
          status: 'canceled'
        }
      }
    };
    const { payloadString, header } = signPayload(event);

    const res = await request
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', header)
      .send(payloadString);

    expect(res.status).toBe(200);
    const row = db.prepare(`SELECT plan_id FROM tenants WHERE id = ?`).get(tenant.id);
    expect(row.plan_id).toBe('free');
  });
});
