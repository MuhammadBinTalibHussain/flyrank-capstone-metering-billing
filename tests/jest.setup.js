/**
 * tests/jest.setup.js
 * ---------------------
 * Runs before every test file. Ensures we're always in 'test' mode
 * (in-memory database, see src/db.js) and that fake-but-valid Stripe
 * test credentials exist so webhook signature tests work completely
 * offline - no network call to Stripe is ever made in the test suite.
 */
process.env.NODE_ENV = 'test';
process.env.STRIPE_SECRET_KEY =
  process.env.STRIPE_SECRET_KEY || 'sk_test_fake_key_for_local_tests';
process.env.STRIPE_WEBHOOK_SECRET =
  process.env.STRIPE_WEBHOOK_SECRET || 'whsec_fake_secret_for_local_tests';
process.env.STRIPE_PRICE_ID_PRO =
  process.env.STRIPE_PRICE_ID_PRO || 'price_fake_for_local_tests';
