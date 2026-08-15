/**
 * meterService.js
 * ---------------
 * This is the single most important file in the whole project.
 *
 * The rule: "the same request retried must record exactly one usage event."
 *
 * How we guarantee that (not just hope for it):
 *   1. The database has a UNIQUE constraint on (tenant_id, idempotency_key).
 *      See db.js. That constraint is enforced by SQLite itself - even if
 *      two requests arrive at the exact same millisecond, only one INSERT
 *      can ever succeed.
 *   2. Before inserting, we check whether a row with that key already
 *      exists. If it does, we return the ORIGINAL result and do NOT
 *      touch quota or cost again. This is what "idempotent" means in
 *      practice: calling it twice has the same effect as calling it once.
 */
const { v4: uuidv4 } = require('uuid');
const { getDb } = require('../db');
const {
  calculateTokenCostMicros,
  totalTokensForQuota
} = require('../config/pricing');

class DuplicateKeyRequiredError extends Error {}

/**
 * Records one usage event, idempotently.
 *
 * @param {object} params
 * @param {string} params.tenantId
 * @param {'api_call'|'ai_tokens'} params.type
 * @param {string} params.idempotencyKey - REQUIRED. Caller must generate
 *   a fresh key per logical action, and reuse the SAME key when retrying.
 * @param {object} [params.tokenBreakdown] - required when type === 'ai_tokens'
 * @returns {{ event: object, wasDuplicate: boolean }}
 */
function recordUsage({ tenantId, type, idempotencyKey, tokenBreakdown }) {
  if (!idempotencyKey) {
    throw new DuplicateKeyRequiredError('idempotencyKey is required');
  }

  const db = getDb();

  // Step 1: has this exact (tenant, key) pair been seen before?
  // If yes, we short-circuit and hand back the original event untouched.
  // This is what stops a network retry from creating a second charge.
  const existing = db
    .prepare(
      `SELECT * FROM usage_events WHERE tenant_id = ? AND idempotency_key = ?`
    )
    .get(tenantId, idempotencyKey);

  if (existing) {
    return { event: hydrate(existing), wasDuplicate: true };
  }

  // Step 2: compute quantity + cost for a brand new event.
  let quantity;
  let costMicros = 0;
  let metadata = null;

  if (type === 'api_call') {
    quantity = 1;
  } else if (type === 'ai_tokens') {
    if (!tokenBreakdown) {
      throw new Error('tokenBreakdown is required for type "ai_tokens"');
    }
    quantity = totalTokensForQuota(tokenBreakdown);
    costMicros = calculateTokenCostMicros(tokenBreakdown);
    metadata = JSON.stringify(tokenBreakdown);
  } else {
    throw new Error(`Unknown usage type: ${type}`);
  }

  const row = {
    id: uuidv4(),
    tenant_id: tenantId,
    type,
    quantity,
    cost_micros: costMicros,
    idempotency_key: idempotencyKey,
    metadata,
    created_at: new Date().toISOString()
  };

  try {
    db.prepare(
      `INSERT INTO usage_events
        (id, tenant_id, type, quantity, cost_micros, idempotency_key, metadata, created_at)
       VALUES (@id, @tenant_id, @type, @quantity, @cost_micros, @idempotency_key, @metadata, @created_at)`
    ).run(row);
  } catch (err) {
    // Belt-and-suspenders: if two requests race past the SELECT above at
    // the exact same instant, the UNIQUE constraint rejects the second
    // INSERT. We catch that here and treat it as "already recorded" -
    // exactly the same guarantee, enforced at the database level.
    if (String(err.message).includes('UNIQUE constraint failed')) {
      const winner = db
        .prepare(
          `SELECT * FROM usage_events WHERE tenant_id = ? AND idempotency_key = ?`
        )
        .get(tenantId, idempotencyKey);
      return { event: hydrate(winner), wasDuplicate: true };
    }
    throw err;
  }

  return { event: hydrate(row), wasDuplicate: false };
}

function hydrate(row) {
  return {
    ...row,
    metadata: row.metadata ? JSON.parse(row.metadata) : null
  };
}

module.exports = { recordUsage, DuplicateKeyRequiredError };
