/**
 * routes/checkout.js
 * -------------------
 * POST /checkout - starts a Stripe Checkout Session (test mode) so a
 * tenant can subscribe to the Pro plan. We do NOT update the tenant's
 * plan here - we only find out it succeeded later, via a verified
 * webhook (see routes/webhooks.js). This is deliberate: payment truth
 * lives at Stripe, never in an HTTP response the client could fake.
 */
const express = require('express');
const { requireTenant } = require('../middleware/tenant');
const { createCheckoutSession } = require('../services/stripeService');

const router = express.Router();

router.post('/checkout', requireTenant, async (req, res) => {
  try {
    const baseUrl = process.env.APP_BASE_URL || 'http://localhost:3000';
    const session = await createCheckoutSession({
      tenant: req.tenant,
      successUrl: `${baseUrl}/checkout/success`,
      cancelUrl: `${baseUrl}/checkout/cancel`
    });
    res.status(200).json({ checkout_url: session.url, session_id: session.id });
  } catch (err) {
    res.status(500).json({ error: 'stripe_error', message: err.message });
  }
});

module.exports = router;
