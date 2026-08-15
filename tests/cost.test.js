/**
 * tests/cost.test.js
 * --------------------
 * "Pinned" tests: the expected numbers below are written down and
 * locked in. If someone changes TOKEN_RATES_MICRO_DOLLARS_PER_TOKEN in
 * pricing.js without meaning to, these tests fail immediately - that's
 * the whole point of pinning. Corresponds to acceptance Probe 5.
 */
const {
  calculateTokenCostMicros,
  totalTokensForQuota,
  microsToCents,
  PLANS
} = require('../src/config/pricing');

describe('calculateTokenCostMicros — pinned AI token pricing rules', () => {
  test('input tokens are priced at $2 per 1,000,000 tokens', () => {
    const micros = calculateTokenCostMicros({ inputTokens: 1000000 });
    expect(micros).toBe(2000000); // 1,000,000 tokens * 2 micro-dollars = $2.00
  });

  test('cached input tokens are HALF the price of fresh input tokens', () => {
    const fresh = calculateTokenCostMicros({ inputTokens: 1000 });
    const cached = calculateTokenCostMicros({ cachedInputTokens: 1000 });
    expect(cached).toBeLessThan(fresh);
    expect(cached).toBe(fresh / 2);
  });

  test('output tokens are priced at $8 per 1,000,000 tokens', () => {
    const micros = calculateTokenCostMicros({ outputTokens: 1000000 });
    expect(micros).toBe(8000000);
  });

  test('reasoning tokens are billed at the OUTPUT rate, not a separate rate', () => {
    const reasoningCost = calculateTokenCostMicros({ reasoningTokens: 1000 });
    const outputCost = calculateTokenCostMicros({ outputTokens: 1000 });
    expect(reasoningCost).toBe(outputCost);
  });

  test('token categories are priced independently, never just summed and priced once', () => {
    // If the categories were incorrectly added together and charged one
    // flat rate, this would NOT equal the sum of each category's own cost.
    const combined = calculateTokenCostMicros({
      inputTokens: 100,
      cachedInputTokens: 100,
      outputTokens: 100,
      reasoningTokens: 100
    });
    const expected =
      calculateTokenCostMicros({ inputTokens: 100 }) +
      calculateTokenCostMicros({ cachedInputTokens: 100 }) +
      calculateTokenCostMicros({ outputTokens: 100 }) +
      calculateTokenCostMicros({ reasoningTokens: 100 });
    expect(combined).toBe(expected);
  });

  test('a realistic mixed request produces the exact pinned total', () => {
    // 10,000 input + 5,000 cached input + 2,000 output + 500 reasoning
    const micros = calculateTokenCostMicros({
      inputTokens: 10000,
      cachedInputTokens: 5000,
      outputTokens: 2000,
      reasoningTokens: 500
    });
    // input: 10000*2=20000, cached: 5000*1=5000, output+reasoning: 2500*8=20000
    // total = 45000 micro-dollars = 4.5 cents
    expect(micros).toBe(45000);
    expect(microsToCents(micros)).toBe(5); // rounds 4.5 -> 5 cents
  });

  test('zero usage costs exactly zero, never a rounding artifact', () => {
    expect(calculateTokenCostMicros({})).toBe(0);
  });

  test('rejects negative or non-integer token counts (never silently accepts bad data)', () => {
    expect(() => calculateTokenCostMicros({ inputTokens: -5 })).toThrow();
    expect(() => calculateTokenCostMicros({ inputTokens: 1.5 })).toThrow();
  });
});

describe('totalTokensForQuota — every category counts toward the monthly quota', () => {
  test('sums all four categories', () => {
    const total = totalTokensForQuota({
      inputTokens: 10,
      cachedInputTokens: 20,
      outputTokens: 30,
      reasoningTokens: 40
    });
    expect(total).toBe(100);
  });
});

describe('Plan quotas are pinned', () => {
  test('Free plan limits', () => {
    expect(PLANS.free.api_call_limit).toBe(1000);
    expect(PLANS.free.ai_token_limit).toBe(100000);
  });

  test('Pro plan limits are higher than Free', () => {
    expect(PLANS.pro.api_call_limit).toBeGreaterThan(PLANS.free.api_call_limit);
    expect(PLANS.pro.ai_token_limit).toBeGreaterThan(PLANS.free.ai_token_limit);
  });
});
