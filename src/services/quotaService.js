/**
 * quotaService.js
 * ---------------
 * Answers two questions honestly:
 *   1. "How much has this tenant used this month?" (rollup)
 *   2. "Can they do one more of this action?" (boundary check)
 *
 * Boundary rule (documented so it's testable, not guessed at):
 *   A request is ALLOWED if (current usage + requested quantity) <= limit.
 *   The request that would make usage EQUAL to the limit is allowed
 *   (you are allowed to use your very last unit). The request that would
 *   push usage PAST the limit is rejected with 429.
 */
const { getDb } = require('../db');
const { PLANS, microsToCents } = require('../config/pricing');

/**
 * Returns start of the current calendar month as an ISO string.
 * All rollups are "this month" rollups - simple and predictable.
 */
function currentPeriodStartISO() {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}

/**
 * Sums usage_events for a tenant + type, for the current month only.
 */
function getUsageThisMonth(tenantId, type) {
  const db = getDb();
  const periodStart = currentPeriodStartISO();
  const row = db
    .prepare(
      `SELECT
         COALESCE(SUM(quantity), 0) as total_quantity,
         COALESCE(SUM(cost_micros), 0) as total_cost_micros,
         COUNT(*) as event_count
       FROM usage_events
       WHERE tenant_id = ? AND type = ? AND created_at >= ?`
    )
    .get(tenantId, type, periodStart);
  return row;
}

/**
 * Full usage summary for a tenant across both usage types - this is
 * exactly what GET /usage returns.
 */
function getUsageSummary(tenantId, planId) {
  const plan = PLANS[planId] || PLANS.free;
  const apiUsage = getUsageThisMonth(tenantId, 'api_call');
  const tokenUsage = getUsageThisMonth(tenantId, 'ai_tokens');

  return {
    plan: plan.id,
    period_start: currentPeriodStartISO(),
    api_calls: {
      used: apiUsage.total_quantity,
      limit: plan.api_call_limit,
      remaining: Math.max(0, plan.api_call_limit - apiUsage.total_quantity)
    },
    ai_tokens: {
      used: tokenUsage.total_quantity,
      limit: plan.ai_token_limit,
      remaining: Math.max(0, plan.ai_token_limit - tokenUsage.total_quantity)
    },
    cost: {
      ai_tokens_cost_cents: microsToCents(tokenUsage.total_cost_micros),
      monthly_plan_price_cents: plan.monthly_price_cents,
      total_cost_cents:
        microsToCents(tokenUsage.total_cost_micros) + plan.monthly_price_cents
    }
  };
}

/**
 * The boundary check. Returns a decision object - it never throws and
 * never sends an HTTP response itself, so it stays easy to unit test.
 *
 * @returns {{ allowed: boolean, reason: string|null, statusCode: number|null }}
 */
function checkQuota({ tenantId, planId, subscriptionStatus, type, requestedQuantity }) {
  // 402: the tenant's subscription itself is not in good standing
  // (e.g. payment failed, subscription canceled). This is a "your plan
  // doesn't allow this at all" situation - separate from "you used it all up".
  if (subscriptionStatus && ['past_due', 'canceled', 'unpaid'].includes(subscriptionStatus)) {
    return {
      allowed: false,
      statusCode: 402,
      reason: `Subscription status is "${subscriptionStatus}". Update your payment method or resubscribe to continue.`
    };
  }

  const plan = PLANS[planId] || PLANS.free;
  const limit = type === 'api_call' ? plan.api_call_limit : plan.ai_token_limit;
  const usage = getUsageThisMonth(tenantId, type);
  const projected = usage.total_quantity + requestedQuantity;

  if (projected > limit) {
    return {
      allowed: false,
      statusCode: 429,
      reason: `Monthly ${type === 'api_call' ? 'API call' : 'AI token'} quota exceeded. Used ${usage.total_quantity}/${limit}. This request needs ${requestedQuantity} more, which would exceed your ${plan.name} plan limit. Upgrade your plan or wait for next month's reset.`
    };
  }

  return { allowed: true, statusCode: null, reason: null };
}

module.exports = { getUsageSummary, getUsageThisMonth, checkQuota, currentPeriodStartISO };
