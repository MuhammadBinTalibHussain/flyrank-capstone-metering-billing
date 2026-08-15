/**
 * pricing.js
 * -----------
 * ALL money in this file is handled as INTEGERS. Never floats.
 *
 * Why integers? Floating point math (0.1 + 0.2 !== 0.3 in JavaScript) can
 * silently lose or gain fractions of a cent. Over millions of billing
 * events those tiny errors add up to real money. So we never store a
 * price as "$0.002" - we store it as a whole number of "micro-dollars".
 *
 *   1 dollar      = 1,000,000 micro-dollars
 *   1 cent        =    10,000 micro-dollars
 *
 * Every calculation below is (integer * integer) which always produces
 * another exact integer. We only ever convert to cents/dollars at the
 * very last step, for display - and we round only once, at that point.
 */

// ---------------------------------------------------------------------
// PLAN QUOTAS
// Two plans, two usage types. This is the "realistic scope" the brief
// asks for - small on purpose.
// ---------------------------------------------------------------------
const PLANS = {
  free: {
    id: 'free',
    name: 'Free',
    api_call_limit: 1000, // calls per month
    ai_token_limit: 100000, // tokens per month
    monthly_price_cents: 0,
    stripe_price_id: process.env.STRIPE_PRICE_ID_PRO || null // not used for free
  },
  pro: {
    id: 'pro',
    name: 'Pro',
    api_call_limit: 100000, // calls per month
    ai_token_limit: 10000000, // tokens per month
    monthly_price_cents: 2900, // $29.00/month
    stripe_price_id: process.env.STRIPE_PRICE_ID_PRO || null
  }
};

// ---------------------------------------------------------------------
// AI TOKEN PRICING (in micro-dollars PER TOKEN)
// Modeled on real-world provider pricing rules (e.g. Gemini / OpenAI):
//   - cached input tokens are cheaper than fresh input tokens
//   - reasoning ("thinking") tokens are billed at the OUTPUT rate,
//     not as their own category
//   - the four categories are NEVER just added together and priced once;
//     each has its own rate
// ---------------------------------------------------------------------
const TOKEN_RATES_MICRO_DOLLARS_PER_TOKEN = {
  input: 2, // $2.00 per 1,000,000 input tokens
  cachedInput: 1, // $1.00 per 1,000,000 cached input tokens (cheaper)
  output: 8, // $8.00 per 1,000,000 output tokens
  // reasoning tokens are NOT a separate rate - they are billed
  // at the output rate. See calculateTokenCostMicros() below.
};

/**
 * Calculates the exact cost of one AI-token usage event.
 * Returns an integer number of micro-dollars (never a float).
 *
 * @param {object} tokens
 * @param {number} tokens.inputTokens
 * @param {number} tokens.cachedInputTokens
 * @param {number} tokens.outputTokens
 * @param {number} tokens.reasoningTokens
 * @returns {number} cost in micro-dollars (integer)
 */
function calculateTokenCostMicros({
  inputTokens = 0,
  cachedInputTokens = 0,
  outputTokens = 0,
  reasoningTokens = 0
}) {
  for (const [name, val] of Object.entries({
    inputTokens,
    cachedInputTokens,
    outputTokens,
    reasoningTokens
  })) {
    if (!Number.isInteger(val) || val < 0) {
      throw new Error(`${name} must be a non-negative integer, got: ${val}`);
    }
  }

  const inputCost = inputTokens * TOKEN_RATES_MICRO_DOLLARS_PER_TOKEN.input;
  const cachedInputCost =
    cachedInputTokens * TOKEN_RATES_MICRO_DOLLARS_PER_TOKEN.cachedInput;

  // Reasoning tokens count as OUTPUT tokens for pricing purposes.
  // This is the rule that's easy to get wrong: they are NOT free,
  // and they are NOT their own bucket.
  const outputCost =
    (outputTokens + reasoningTokens) * TOKEN_RATES_MICRO_DOLLARS_PER_TOKEN.output;

  return inputCost + cachedInputCost + outputCost;
}

/**
 * Total tokens consumed, for QUOTA purposes.
 * All four categories count against the tenant's monthly token quota.
 */
function totalTokensForQuota({
  inputTokens = 0,
  cachedInputTokens = 0,
  outputTokens = 0,
  reasoningTokens = 0
}) {
  return inputTokens + cachedInputTokens + outputTokens + reasoningTokens;
}

/**
 * Converts an exact micro-dollar amount into whole cents for display,
 * rounding only once, only at the boundary where we show the number
 * to a human.
 */
function microsToCents(micros) {
  return Math.round(micros / 10000);
}

function microsToDollars(micros) {
  return (micros / 1000000).toFixed(6);
}

module.exports = {
  PLANS,
  TOKEN_RATES_MICRO_DOLLARS_PER_TOKEN,
  calculateTokenCostMicros,
  totalTokensForQuota,
  microsToCents,
  microsToDollars
};
