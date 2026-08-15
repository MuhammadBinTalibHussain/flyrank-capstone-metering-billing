/**
 * routes/generate.js
 * -------------------
 * POST /generate - the ONE dummy billable endpoint the brief asks for.
 *
 * Order of operations (this order matters and is tested):
 *   1. Validate input (bad input -> clean 4xx, never a crash)
 *   2. Check idempotency key -> if this exact request was already done,
 *      return the SAME result again, no new usage event.
 *   3. Check quota -> if this would exceed the plan limit, reject with
 *      429 (usage exceeded) or 402 (subscription not in good standing).
 *   4. Record the usage event + calculate cost.
 */
const express = require('express');
const { requireTenant } = require('../middleware/tenant');
const { recordUsage } = require('../services/meterService');
const { checkQuota, getUsageThisMonth } = require('../services/quotaService');
const { totalTokensForQuota } = require('../config/pricing');
const { getDb } = require('../db');

const router = express.Router();

router.post('/generate', requireTenant, (req, res) => {
  const idempotencyKey = req.header('Idempotency-Key');
  if (!idempotencyKey) {
    return res.status(400).json({
      error: 'missing_idempotency_key',
      message: 'Send an Idempotency-Key header. Reuse the same value when retrying a request.'
    });
  }

  const { type, input_tokens, cached_input_tokens, output_tokens, reasoning_tokens } =
    req.body || {};

  if (type !== 'api_call' && type !== 'ai_tokens') {
    return res.status(400).json({
      error: 'invalid_type',
      message: 'body.type must be "api_call" or "ai_tokens"'
    });
  }

  let tokenBreakdown;
  let requestedQuantity;

  if (type === 'ai_tokens') {
    const parsed = {
      inputTokens: toNonNegInt(input_tokens),
      cachedInputTokens: toNonNegInt(cached_input_tokens),
      outputTokens: toNonNegInt(output_tokens),
      reasoningTokens: toNonNegInt(reasoning_tokens)
    };
    const hasInvalid = Object.values(parsed).some((v) => v === null);
    if (hasInvalid) {
      return res.status(400).json({
        error: 'invalid_token_counts',
        message:
          'input_tokens, cached_input_tokens, output_tokens, reasoning_tokens must all be non-negative integers.'
      });
    }
    tokenBreakdown = parsed;
    requestedQuantity = totalTokensForQuota(tokenBreakdown);
  } else {
    requestedQuantity = 1;
  }

  // ---- Step: check whether this idempotency key was already used.
  // If so, we skip the quota check entirely - the action already
  // happened once, and a retry must have NO further side effects.
  const db = getDb();
  const existing = db
    .prepare(`SELECT * FROM usage_events WHERE tenant_id = ? AND idempotency_key = ?`)
    .get(req.tenant.id, idempotencyKey);

  if (existing) {
    return res.status(200).json({
      status: 'duplicate_ignored',
      message: 'This idempotency key was already processed. Returning the original result.',
      event: hydrateEvent(existing)
    });
  }

  // ---- Step: quota check, BEFORE we record anything.
  const decision = checkQuota({
    tenantId: req.tenant.id,
    planId: req.tenant.plan_id,
    subscriptionStatus: req.subscriptionStatus,
    type,
    requestedQuantity
  });

  if (!decision.allowed) {
    return res.status(decision.statusCode).json({
      error: decision.statusCode === 429 ? 'quota_exceeded' : 'payment_required',
      message: decision.reason
    });
  }

  // ---- Step: record the usage event (this is where the idempotency
  // guarantee is actually enforced at the database level - see
  // meterService.js).
  const { event, wasDuplicate } = recordUsage({
    tenantId: req.tenant.id,
    type,
    idempotencyKey,
    tokenBreakdown
  });

  return res.status(201).json({
    status: wasDuplicate ? 'duplicate_ignored' : 'recorded',
    event
  });
});

function toNonNegInt(val) {
  if (val === undefined) return 0;
  if (!Number.isInteger(val) || val < 0) return null;
  return val;
}

function hydrateEvent(row) {
  return { ...row, metadata: row.metadata ? JSON.parse(row.metadata) : null };
}

module.exports = router;
