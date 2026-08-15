/**
 * routes/webhooks.js
 * -------------------
 * POST /webhooks/stripe
 *
 * Two guarantees this endpoint must give, and how:
 *   1. FORGED events are rejected with 400.
 *      -> stripeService.verifyWebhookSignature() checks the cryptographic
 *         signature Stripe attaches to every real event. If it doesn't
 *         match, we never look at the payload at all.
 *   2. REPLAYED (duplicate) events are processed only once.
 *      -> Every real Stripe event has a unique `id`. Before applying an
 *         event's effect, we check processed_webhook_events. If we've
 *         seen this id before, we acknowledge with 200 and do nothing
 *         further - Stripe stops retrying, and our data doesn't change
 *         twice.
 *
 * IMPORTANT: this route needs the RAW request body (not JSON-parsed),
 * because Stripe's signature is computed over the exact bytes sent.
 * See src/app.js where we mount express.raw() only for this one path.
 */
const express = require('express');
const {
  verifyWebhookSignature,
  isEventAlreadyProcessed,
  markEventProcessed,
  applyStripeEvent
} = require('../services/stripeService');

const router = express.Router();

router.post('/webhooks/stripe', (req, res) => {
  const signature = req.header('stripe-signature');

  let event;
  try {
    event = verifyWebhookSignature({ rawBody: req.body, signatureHeader: signature });
  } catch (err) {
    // Signature didn't match -> we cannot trust this payload came from
    // Stripe. Reject it. Nothing in our database changes.
    return res.status(400).json({ error: 'invalid_signature', message: err.message });
  }

  if (isEventAlreadyProcessed(event.id)) {
    // Same event, seen again (Stripe's "at least once" delivery). We
    // acknowledge so Stripe stops retrying, but we do NOT re-apply it.
    return res.status(200).json({ status: 'duplicate_ignored', event_id: event.id });
  }

  const result = applyStripeEvent(event);
  markEventProcessed(event.id, event.type);

  return res.status(200).json({ status: 'processed', applied: result.applied, event_id: event.id });
});

module.exports = router;
