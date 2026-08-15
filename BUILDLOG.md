# BUILDLOG.md

Honest log of where AI (Claude) helped build this project, where it was
wrong or needed correction, and what I changed. The brief is clear: "The AI
wrote it" is not an acceptable answer at the demo — so this file records the
actual reasoning, not just a note that AI was used.

## What AI helped with

- **Overall project scaffolding** — folder layout (`routes` / `services` /
  `middleware` / `config`), matching the layered architecture the brief
  asks for.
- **The idempotency design in `meterService.js`** — the two-layer defense
  (check-before-insert, plus a `UNIQUE` database constraint as a backstop
  for race conditions) was AI-suggested. I made sure to understand *why*
  a single check-before-insert isn't airtight on its own: two requests
  with the same key could both pass the `SELECT` check before either
  finishes its `INSERT`, if they arrive close enough together. The
  database constraint is what actually closes that gap.
- **The AI token pricing math in `config/pricing.js`** — the integer
  micro-dollar representation was AI-suggested, based on the brief's own
  warning ("store money as integers, never floats"). I traced through the
  arithmetic by hand for the pinned test case (10,000 input + 5,000 cached
  + 2,000 output + 500 reasoning tokens) before trusting the test, to make
  sure the reasoning-tokens-bill-as-output rule was actually being applied
  and not silently skipped.
- **Stripe webhook signature verification and event-replay deduplication**
  in `stripeService.js` and `routes/webhooks.js` — I was not previously
  aware that `stripe.webhooks.generateTestHeaderString()` lets you build a
  validly-signed test payload completely offline; AI pointed this out,
  which is what made it possible to write real, runnable webhook tests
  without a live Stripe account.
- **Test suite structure** (`tests/*.test.js`) — AI wrote the first draft
  of each test file.

## Where AI was wrong, or I had to correct it

- The first draft of the AI-token validation logic in
  `routes/generate.js` had a bug: it tried to check
  `if (tokenBreakdown === null)` right after building `tokenBreakdown` as
  an object literal — an object literal can never be `null`, so that check
  could never fire, and bad input (like a negative token count) would have
  silently slipped through instead of returning a 400. I rewrote it to
  build the parsed values first, check each one individually with
  `Number.isInteger(val) || val < 0`, and only construct `tokenBreakdown`
  once validation passed.
- The first draft of the quota boundary rule used `>=` instead of `>` when
  comparing projected usage to the limit, which would have rejected the
  request that lands *exactly* on the limit — contradicting the brief's
  own wording ("At exactly 1,000?"). I changed the comparison to
  `projected > limit` and added the explicit "999th / 1000th / 1001st
  call" tests in `quota.test.js` specifically to pin this behavior down
  so it can't regress silently.
- Initial webhook `applyStripeEvent()` logic didn't handle the case where
  a `customer.subscription.updated` event arrives for a status like
  `past_due` — it would have force-set the tenant to the Pro plan
  regardless of subscription health. I added the status check so the plan
  is only set to Pro when Stripe reports `active` or `trialing`.

## What I did not use AI for

- Manually running every acceptance probe (§12 of the brief) against a
  live local server and pasting the real output into `EVIDENCE.md` — this
  was done by hand, not generated, so the evidence reflects what the code
  actually does.
- Deciding the final scope cuts (no invoicing/proration in core, simulated
  AI tokens instead of real model calls) — these were my calls, based on
  the brief's own "Realistic scope" section (§7).
