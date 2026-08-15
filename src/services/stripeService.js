/**
 * stripeService.js
 * ----------------
 * Everything that talks to Stripe lives here. Two jobs:
 *   1. Create a Checkout Session so a tenant can subscribe to Pro.
 *   2. Verify + process incoming webhook events, safely.
 *
 * Golden rule for webhooks: NEVER trust a webhook body until its
 * signature has been verified. Anyone can POST fake JSON to your
 * endpoint claiming "this tenant upgraded to Pro" - signature
 * verification is what proves it really came from Stripe.
 */
const Stripe = require('stripe');
const { v4: uuidv4 } = require('uuid');
const { getDb } = require('../db');

function getStripeClient() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) {
    throw new Error(
      'STRIPE_SECRET_KEY is not set. Add your Stripe TEST key to .env (see .env.example).'
    );
  }
  return new Stripe(key);
}

/**
 * Creates a Stripe Checkout Session in TEST MODE for a tenant to
 * subscribe to the Pro plan. The tenant is redirected to Stripe's
 * hosted payment page; we find out the result via webhook, not here.
 */
async function createCheckoutSession({ tenant, successUrl, cancelUrl }) {
  const stripe = getStripeClient();
  const priceId = process.env.STRIPE_PRICE_ID_PRO;
  if (!priceId) {
    throw new Error('STRIPE_PRICE_ID_PRO is not set in .env');
  }

  const session = await stripe.checkout.sessions.create({
    mode: 'subscription',
    customer: tenant.stripe_customer_id || undefined,
    customer_email: tenant.stripe_customer_id ? undefined : tenant.email,
    line_items: [{ price: priceId, quantity: 1 }],
    success_url: successUrl,
    cancel_url: cancelUrl,
    metadata: { tenant_id: tenant.id }
  });

  return session;
}

/**
 * Verifies a raw webhook request body against Stripe's signature header.
 * Throws if verification fails - callers must respond 400 in that case.
 *
 * IMPORTANT: this needs the RAW (unparsed) request body, not JSON.parse'd
 * data, because the signature is computed over the exact bytes Stripe sent.
 */
function verifyWebhookSignature({ rawBody, signatureHeader }) {
  const stripe = getStripeClient();
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!webhookSecret) {
    throw new Error('STRIPE_WEBHOOK_SECRET is not set in .env');
  }
  // Throws Stripe.errors.StripeSignatureVerificationError on a bad signature.
  return stripe.webhooks.constructEvent(rawBody, signatureHeader, webhookSecret);
}

/**
 * Has this exact Stripe event already been processed?
 * This is the deduplication half of webhook idempotency: Stripe
 * guarantees "at least once" delivery, meaning the SAME event can
 * legitimately arrive more than once. We must not apply it twice.
 */
function isEventAlreadyProcessed(eventId) {
  const db = getDb();
  const row = db
    .prepare(`SELECT 1 FROM processed_webhook_events WHERE stripe_event_id = ?`)
    .get(eventId);
  return !!row;
}

function markEventProcessed(eventId, type) {
  const db = getDb();
  db.prepare(
    `INSERT INTO processed_webhook_events (stripe_event_id, type) VALUES (?, ?)`
  ).run(eventId, type);
}

/**
 * Applies the effect of a verified, not-yet-processed Stripe event to
 * our database. This is the ONLY place a tenant's plan/status changes
 * as a result of Stripe activity - our database mirrors Stripe truth
 * through this one function.
 */
function applyStripeEvent(event) {
  const db = getDb();

  if (event.type === 'checkout.session.completed') {
    const session = event.data.object;
    const tenantId = session.metadata && session.metadata.tenant_id;
    if (!tenantId) return { applied: false, reason: 'no tenant_id in metadata' };

    db.prepare(
      `UPDATE tenants SET plan_id = 'pro', stripe_customer_id = COALESCE(stripe_customer_id, ?) WHERE id = ?`
    ).run(session.customer, tenantId);

    upsertSubscription({
      tenantId,
      planId: 'pro',
      stripeSubscriptionId: session.subscription,
      status: 'active'
    });
    return { applied: true };
  }

  if (event.type === 'customer.subscription.updated') {
    const sub = event.data.object;
    const tenant = db
      .prepare(`SELECT * FROM tenants WHERE stripe_customer_id = ?`)
      .get(sub.customer);
    if (!tenant) return { applied: false, reason: 'unknown customer' };

    const planId = sub.status === 'active' || sub.status === 'trialing' ? 'pro' : tenant.plan_id;
    db.prepare(`UPDATE tenants SET plan_id = ? WHERE id = ?`).run(planId, tenant.id);
    upsertSubscription({
      tenantId: tenant.id,
      planId,
      stripeSubscriptionId: sub.id,
      status: sub.status
    });
    return { applied: true };
  }

  if (event.type === 'customer.subscription.deleted') {
    const sub = event.data.object;
    const tenant = db
      .prepare(`SELECT * FROM tenants WHERE stripe_customer_id = ?`)
      .get(sub.customer);
    if (!tenant) return { applied: false, reason: 'unknown customer' };

    db.prepare(`UPDATE tenants SET plan_id = 'free' WHERE id = ?`).run(tenant.id);
    upsertSubscription({
      tenantId: tenant.id,
      planId: 'free',
      stripeSubscriptionId: sub.id,
      status: 'canceled'
    });
    return { applied: true };
  }

  // Event types we don't act on are simply acknowledged and ignored.
  return { applied: false, reason: 'event type not handled' };
}

function upsertSubscription({ tenantId, planId, stripeSubscriptionId, status }) {
  const db = getDb();
  const existing = stripeSubscriptionId
    ? db
        .prepare(`SELECT * FROM subscriptions WHERE stripe_subscription_id = ?`)
        .get(stripeSubscriptionId)
    : null;

  if (existing) {
    db.prepare(
      `UPDATE subscriptions SET plan_id = ?, status = ?, updated_at = ? WHERE id = ?`
    ).run(planId, status, new Date().toISOString(), existing.id);
  } else {
    db.prepare(
      `INSERT INTO subscriptions (id, tenant_id, plan_id, stripe_subscription_id, status, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(uuidv4(), tenantId, planId, stripeSubscriptionId, status, new Date().toISOString());
  }
}

module.exports = {
  getStripeClient,
  createCheckoutSession,
  verifyWebhookSignature,
  isEventAlreadyProcessed,
  markEventProcessed,
  applyStripeEvent
};
