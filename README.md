# Usage Metering & Billing Engine

> FlyRank Internship · Backend Track · Capstone

A backend service that answers the three questions every SaaS product has to
answer: **How much has this customer used? How much should they pay? Have
they hit their plan limit?**

It meters usage, enforces monthly quotas, calculates AI-token costs (with the
tricky cached/reasoning-token pricing rules), and integrates Stripe
(test mode) so a customer can upgrade from Free to Pro with a real Checkout
flow and signature-verified webhooks.

## What this system guarantees

- **Exactly-once metering.** Retry the same billable request with the same
  `Idempotency-Key` as many times as you want - exactly one usage event is
  ever recorded. This is enforced at the database level with a `UNIQUE`
  constraint, not just "best effort" application code.
- **Honest quota boundaries.** The request that lands exactly on your limit
  is allowed. The next one is rejected with `429` (quota exceeded) or `402`
  (plan/payment problem), with a message explaining why.
- **Correct AI-token pricing.** Input, cached input, output, and reasoning
  tokens are each priced with their own rate - reasoning tokens bill at the
  output rate, cached input tokens are cheaper, and nothing is ever added
  together and charged one flat price.
- **Safe Stripe webhooks.** Forged requests are rejected with `400`.
  Duplicate deliveries of the same real event (Stripe's "at least once"
  delivery guarantee) are applied only once.
- **Money is never a float.** Every cost is computed and stored as an
  integer number of micro-dollars, and only rounded once, at the very end,
  for display.

## Architecture

```
Client ──► POST /generate (billable action)
             │
             ▼
        requireTenant middleware  (looks up tenant by X-Tenant-Id header)
             │
             ▼
        meterService.recordUsage()
             ├─ idempotency key already seen? ──► return ORIGINAL result, stop
             ├─ quotaService.checkQuota()
             │      ├─ over limit?        ──► 429 Too Many Requests
             │      └─ subscription bad?  ──► 402 Payment Required
             └─ INSERT usage_event (UNIQUE (tenant_id, idempotency_key))
                     │
                     ▼
             costService / pricing.js computes cost in micro-dollars

Client ──► GET /usage ──► rollup(usage_events for this month) ──► { used, limit, cost }

Customer ──► POST /checkout ──► Stripe Checkout Session (test mode) ──► subscribes
                                        │
                                        ▼
Stripe ──signed webhook──► POST /webhooks/stripe
                                ├─ verify signature      (forged  ──► 400)
                                ├─ dedupe by event.id     (replay ──► ignored)
                                └─ update tenant plan/status
```

**Layering** (data / logic / HTTP are kept separate on purpose):

| Layer          | Where                  | Job                                          |
|----------------|-------------------------|-----------------------------------------------|
| HTTP           | `src/routes/*.js`       | Parse the request, set the status code        |
| Business logic | `src/services/*.js`     | Idempotency, quota math, cost math, Stripe     |
| Data           | `src/db.js`             | The only file that runs SQL                   |
| Config         | `src/config/pricing.js` | Plan limits + token pricing, pinned by tests  |

Because routes never write SQL directly and services never touch `req`/`res`,
swapping SQLite for Postgres later means editing `db.js` alone.

## Tech stack (100% free, no credit card)

- **Node.js + Express** - the HTTP server
- **SQLite** (via `better-sqlite3`) - zero-setup database, one file on disk
- **Stripe (test mode)** - subscriptions and webhooks, test cards only
- **Jest + Supertest** - the automated test suite

## Getting started

### 1. Install

```bash
npm install
```

### 2. Configure environment variables

```bash
cp .env.example .env
```

For local development without Stripe you can leave the Stripe placeholder
values as-is - `/generate` and `/usage` work with no Stripe setup at all.
To try the full Stripe flow, follow "Setting up Stripe test mode" below.

### 3. Seed demo data

```bash
npm run seed
```

This prints three tenant IDs to your terminal - a Free tenant, a tenant
pre-loaded to 990/1000 API calls (for testing the quota boundary), and a
Pro tenant. Copy one into your requests as the `X-Tenant-Id` header.

### 4. Run the server

```bash
npm start
```

The server listens on `http://localhost:3000`. Check it's alive:

```bash
curl http://localhost:3000/health
```

### 5. Run the automated tests

```bash
npm test
```

28 tests, all offline (no real network calls, including for the Stripe
webhook tests - Stripe's SDK can sign and verify test payloads locally).

## Trying it yourself (no Stripe needed)

Record a billable API call:

```bash
curl -X POST http://localhost:3000/generate \
  -H "X-Tenant-Id: <your-tenant-id>" \
  -H "Idempotency-Key: my-first-call" \
  -H "Content-Type: application/json" \
  -d '{"type": "api_call"}'
```

Retry it with the *same* `Idempotency-Key` - you'll get back the exact same
event, and no new usage is recorded:

```bash
curl -X POST http://localhost:3000/generate \
  -H "X-Tenant-Id: <your-tenant-id>" \
  -H "Idempotency-Key: my-first-call" \
  -H "Content-Type: application/json" \
  -d '{"type": "api_call"}'
```

Record simulated AI token usage (no AI model call needed - you're metering
numbers, not calling a model):

```bash
curl -X POST http://localhost:3000/generate \
  -H "X-Tenant-Id: <your-tenant-id>" \
  -H "Idempotency-Key: ai-request-1" \
  -H "Content-Type: application/json" \
  -d '{"type": "ai_tokens", "input_tokens": 10000, "cached_input_tokens": 5000, "output_tokens": 2000, "reasoning_tokens": 500}'
```

Check usage and cost:

```bash
curl http://localhost:3000/usage -H "X-Tenant-Id: <your-tenant-id>"
```

## Setting up Stripe test mode (optional, for the full demo)

1. Create a free [Stripe account](https://dashboard.stripe.com/register) -
   no credit card needed, you never leave test mode.
2. Copy your **test** secret key from
   [dashboard.stripe.com/test/apikeys](https://dashboard.stripe.com/test/apikeys)
   into `.env` as `STRIPE_SECRET_KEY`.
3. In the dashboard, create a Product called "Pro" with a recurring monthly
   Price. Copy the Price ID (`price_...`) into `.env` as `STRIPE_PRICE_ID_PRO`.
4. Install the [Stripe CLI](https://stripe.com/docs/stripe-cli) and run:
   ```bash
   stripe login
   stripe listen --forward-to localhost:3000/webhooks/stripe
   ```
   The CLI prints a webhook signing secret (`whsec_...`) - put that in `.env`
   as `STRIPE_WEBHOOK_SECRET`, then restart `npm start`.
5. Start a checkout:
   ```bash
   curl -X POST http://localhost:3000/checkout -H "X-Tenant-Id: <your-tenant-id>"
   ```
   Open the returned `checkout_url` in a browser and pay with the test card
   `4242 4242 4242 4242`, any future expiry, any CVC.
6. Watch the `stripe listen` terminal - it will forward the
   `checkout.session.completed` event to your server, and
   `GET /usage` for that tenant will now show the Pro plan's limits.

You can also replay events without going through the browser at all:

```bash
stripe trigger checkout.session.completed
```

## API reference

| Method | Path              | Headers                          | What it does |
|--------|-------------------|-----------------------------------|---------------|
| GET    | `/health`         | -                                  | Liveness check |
| POST   | `/generate`       | `X-Tenant-Id`, `Idempotency-Key`   | Records one billable usage event, idempotently |
| GET    | `/usage`          | `X-Tenant-Id`                      | This month's usage, limits, and cost |
| POST   | `/checkout`       | `X-Tenant-Id`                      | Starts a Stripe test-mode Checkout Session |
| POST   | `/webhooks/stripe`| `stripe-signature`                 | Receives verified, deduplicated Stripe events |

`POST /generate` body shape:

```json
{ "type": "api_call" }
```
or
```json
{
  "type": "ai_tokens",
  "input_tokens": 10000,
  "cached_input_tokens": 5000,
  "output_tokens": 2000,
  "reasoning_tokens": 500
}
```

## Plans

| Plan | API calls / month | AI tokens / month | Price |
|------|--------------------|---------------------|-------|
| Free | 1,000              | 100,000              | $0    |
| Pro  | 100,000            | 10,000,000           | $29/month |

## AI token pricing rules (the genuinely tricky part)

Modeled on real providers like OpenAI/Gemini pricing tiers:

- Input tokens: **$2.00** per 1,000,000 tokens
- Cached input tokens: **$1.00** per 1,000,000 tokens (cheaper - reused context)
- Output tokens: **$8.00** per 1,000,000 tokens
- Reasoning ("thinking") tokens: billed **at the output rate**, not free,
  not a separate bucket

All four categories count toward the monthly token *quota*, but each is
priced independently for *cost* - they are never summed first and priced
once. See `src/config/pricing.js` and the pinned tests in
`tests/cost.test.js`.

## Project structure

```
src/
  app.js                  Express app wiring (layering lives here)
  server.js               Boots the HTTP server
  db.js                   SQLite connection + schema (the only file with SQL)
  config/pricing.js       Plan quotas + AI token pricing rules
  services/
    meterService.js       Idempotent usage recording
    quotaService.js       Rollups + the quota boundary check
    stripeService.js       Checkout sessions + webhook verification/dedup
  routes/
    generate.js            POST /generate
    usage.js                GET /usage
    checkout.js             POST /checkout
    webhooks.js              POST /webhooks/stripe
  middleware/
    tenant.js               X-Tenant-Id lookup ("auth")
    errorHandler.js          404 + 500 handling
scripts/
  seed.js                  Creates demo tenants
tests/
  metering.test.js         Idempotency tests (Probe 1)
  quota.test.js             Quota boundary tests (Probe 2)
  cost.test.js               Pinned AI-token pricing tests (Probe 5)
  webhooks.test.js            Signature verification + dedup tests (Probe 3/4)
```

## Honest limitations

- **Auth is intentionally simple.** Tenants are identified by an
  `X-Tenant-Id` header, not an API key or JWT. This keeps the project
  focused on metering/billing correctness (the point of this capstone)
  rather than an auth system. A real production system would authenticate
  with signed API keys.
- **Single currency, USD only.**
- **No invoicing, proration, or overage billing** in the core - these are
  the stretch goals described in the capstone brief.
- **Quota "current month" is always the calendar month (UTC)** - there's no
  support for custom billing-cycle start dates.
- **SQLite, not Postgres** - chosen for a true zero-setup `npm install`
  experience. The data-access layer is isolated in `db.js` specifically so
  swapping databases later doesn't touch business logic.

## License

MIT - see `LICENSE`.
