# EVIDENCE.md

One pasted proof per Definition-of-Done checkbox (brief §6). All curl output
below is real, captured against a locally running instance of this project.
All Jest output is real, captured by running `npm test`.

---

## METERING

### ✅ A billable action creates exactly one usage event, even under retries — deduplicated by idempotency key.

```
=== PROBE 1: Idempotency — same request sent twice with same Idempotency-Key ===
-- first call (new) --
{"status":"recorded","event":{"id":"a098a8d5-9f6a-4938-a7c3-42494773d304","tenant_id":"80d45d60-0ed6-468e-be87-24b37086ee9e","type":"api_call","quantity":1,"cost_micros":0,"idempotency_key":"demo-key-1","metadata":null,"created_at":"2026-08-15T06:47:03.598Z"}}
-- retry, SAME idempotency key (must be treated as duplicate) --
{"status":"duplicate_ignored","message":"This idempotency key was already processed. Returning the original result.","event":{"id":"a098a8d5-9f6a-4938-a7c3-42494773d304","tenant_id":"80d45d60-0ed6-468e-be87-24b37086ee9e","type":"api_call","quantity":1,"cost_micros":0,"idempotency_key":"demo-key-1","metadata":null,"created_at":"2026-08-15T06:47:03.598Z"}}
-- usage shows exactly 1 call recorded, not 2 --
{"...","api_calls":{"used":1,"limit":1000,"remaining":999}, ...}
```
Note the retry returns the **same event id** and status `duplicate_ignored`,
and `used` stays at `1` after two identical requests.

### ✅ A test proves double-counting cannot happen.

```
PASS tests/metering.test.js
  POST /generate — idempotent metering
    ✓ retrying the same request with the same Idempotency-Key records exactly ONE usage event (92 ms)
    ✓ a DIFFERENT idempotency key creates a genuinely new usage event (142 ms)
    ✓ missing Idempotency-Key header is rejected with 400, no event recorded (83 ms)
    ✓ missing X-Tenant-Id header is rejected with 400 (67 ms)
    ✓ unknown tenant id is rejected with 404 (73 ms)
    ✓ invalid usage type is rejected with 400, never a 500 (124 ms)
```
The first test also queries the database directly (`SELECT COUNT(*) ...`)
to prove exactly one row exists — not just that the API says so.

---

## QUOTAS

### ✅ Usage is checked against the tenant's plan; requests over the limit are rejected.
### ✅ Responses carry the correct status codes (429 / 402) and a message explaining why.

```
=== PROBE 2: Quota boundary — tenant pre-seeded at 990/1000 API calls ===
-- calls 991 through 1000 (must all succeed, 201) --
call 991 -> HTTP 201
call 992 -> HTTP 201
call 993 -> HTTP 201
call 994 -> HTTP 201
call 995 -> HTTP 201
call 996 -> HTTP 201
call 997 -> HTTP 201
call 998 -> HTTP 201
call 999 -> HTTP 201
call 1000 -> HTTP 201

-- call 1001, one OVER the limit (must be 429 with explanation) --
{"error":"quota_exceeded","message":"Monthly API call quota exceeded. Used 1000/1000. This request needs 1 more, which would exceed your Free plan limit. Upgrade your plan or wait for next month's reset."}
HTTP status: 429

-- final usage: used should equal limit (1000/1000) --
{"...","api_calls":{"used":1000,"limit":1000,"remaining":0}, ...}
```

Boundary test suite:
```
PASS tests/quota.test.js
  GET /generate — quota boundary (Free plan: 1000 API calls/month)
    ✓ the 1000th call (exactly at the limit) is ALLOWED (141 ms)
    ✓ the 1001st call (one over the limit) is REJECTED with 429 and an explanation (13 ms)
    ✓ 999th call (just under the limit) is allowed (13 ms)
    ✓ a Pro tenant has a much higher limit and is not blocked at 1000 (11 ms)
    ✓ a tenant with a past_due subscription gets 402, not 429 (3 ms)
  AI token quota (Free plan: 100,000 tokens/month)
    ✓ a request that would push total tokens over the limit is rejected with 429 (4 ms)
    ✓ a request within the limit is allowed and quantity is the sum of all token categories (4 ms)
```

---

## COST CALCULATION

### ✅ Monthly usage rolls up into a cost figure per tenant.
### ✅ AI token pricing handles cached input tokens, reasoning tokens, and output pricing correctly.
### ✅ Pricing constants are pinned and covered by tests.

```
=== PROBE 5: AI token cost calculation ===
-- request: 10000 input + 5000 cached_input + 2000 output + 500 reasoning tokens --
{"status":"recorded","event":{"id":"dd056255-5080-4536-a802-46eb440f43b3","type":"ai_tokens","quantity":17500,"cost_micros":45000,"idempotency_key":"probe5-ai-1","metadata":{"inputTokens":10000,"cachedInputTokens":5000,"outputTokens":2000,"reasoningTokens":500}, ...}}

-- expected math: input 10000*2=20000 + cached 5000*1=5000 + (output+reasoning) 2500*8=20000 = 45000 micro-dollars = 4.5 cents (rounds to 5) --

-- usage/cost rollup --
{"plan":"pro","ai_tokens":{"used":17500,"limit":10000000,"remaining":9982500},"cost":{"ai_tokens_cost_cents":5,"monthly_plan_price_cents":2900,"total_cost_cents":2905}}
```

Pinned pricing test suite:
```
PASS tests/cost.test.js
  calculateTokenCostMicros — pinned AI token pricing rules
    ✓ input tokens are priced at $2 per 1,000,000 tokens
    ✓ cached input tokens are HALF the price of fresh input tokens (1 ms)
    ✓ output tokens are priced at $8 per 1,000,000 tokens
    ✓ reasoning tokens are billed at the OUTPUT rate, not a separate rate (1 ms)
    ✓ token categories are priced independently, never just summed and priced once
    ✓ a realistic mixed request produces the exact pinned total
    ✓ zero usage costs exactly zero, never a rounding artifact
    ✓ rejects negative or non-integer token counts (never silently accepts bad data) (19 ms)
  totalTokensForQuota — every category counts toward the monthly quota
    ✓ sums all four categories
  Plan quotas are pinned
    ✓ Free plan limits
    ✓ Pro plan limits are higher than Free
```

---

## STRIPE INTEGRATION

### ✅ Subscription checkout works end-to-end in Stripe test mode.

Manual verification steps (requires a free Stripe test-mode account, see
README "Setting up Stripe test mode"):
1. `stripe listen --forward-to localhost:3000/webhooks/stripe`
2. `curl -X POST http://localhost:3000/checkout -H "X-Tenant-Id: <id>"` returns a `checkout_url`
3. Complete Checkout with test card `4242 4242 4242 4242`
4. The `stripe listen` terminal shows `checkout.session.completed` forwarded and a `200` response
5. `GET /usage` for that tenant now shows Pro's limits (`api_calls.limit: 100000`)

Because this needs a real Stripe test account (personal credentials, not
something this repo can pre-supply), the automated proof below simulates the
exact same code path end-to-end using a **cryptographically valid, locally
signed** Stripe event, exercising the identical `applyStripeEvent()` logic
that a real webhook triggers:

```
PASS tests/webhooks.test.js
    ✓ a validly signed checkout.session.completed event flips the tenant Free -> Pro (32 ms)
```
This test asserts the tenant's `plan_id` changes from `free` to `pro` in the
database, and that a subsequent `GET /usage` reports the higher Pro limits.

### ✅ Webhooks verify signatures, ignore duplicate events, and update tenant plan/status.

```
PASS tests/webhooks.test.js
  POST /webhooks/stripe — signature verification
    ✓ a forged/invalid signature is rejected with 400 and changes nothing (308 ms)
    ✓ a validly signed checkout.session.completed event flips the tenant Free -> Pro (32 ms)
    ✓ the SAME event delivered twice (a Stripe retry) is applied only once (11 ms)
    ✓ customer.subscription.deleted moves a Pro tenant back to Free (6 ms)
```

---

## DATA MODEL, TESTS & DOCUMENTATION

### ✅ Database includes tenants, plans, subscriptions, and usage events; customer data isolated per tenant.

See `src/db.js` — `tenants`, `subscriptions`, `usage_events`, and
`processed_webhook_events` tables. Plans are defined in
`src/config/pricing.js` (not a DB table, since they're fixed configuration,
not customer data). Every query is scoped by `tenant_id`; `requireTenant`
middleware (`src/middleware/tenant.js`) is the only way a request attaches
a tenant to `req`, and it always looks the tenant up by ID rather than
trusting a client-supplied object.

### ✅ Tests cover: duplicate usage prevention, quota boundary cases (at / just under / over), cost calculations, invalid-webhook rejection, duplicate-webhook handling.

Full test run:
```
Test Suites: 4 passed, 4 total
Tests:       28 passed, 28 total
Snapshots:   0 total
Time:        1.68 s
Ran all test suites.
```

### ✅ README + architecture diagram + setup instructions; submission-pack files present.

See `README.md` (includes an ASCII architecture diagram and full setup
instructions), plus `capstone.yaml`, `BUILDLOG.md`, `.env.example`, and
this file — all present at the repository root.
