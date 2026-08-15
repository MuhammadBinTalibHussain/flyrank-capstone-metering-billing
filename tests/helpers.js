/**
 * tests/helpers.js
 * -----------------
 * Small shared helpers so each test file doesn't repeat tenant-creation
 * boilerplate. Every test gets a completely fresh, empty in-memory
 * database (see resetDb()) so tests can never leak state into each other.
 */
process.env.NODE_ENV = 'test';
// Fake but well-formed Stripe test credentials, only used to construct
// and verify signatures locally - no network call is made, so these
// never need to be real.
process.env.STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || 'sk_test_fake_key_for_local_tests';
process.env.STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || 'whsec_fake_secret_for_local_tests';
process.env.STRIPE_PRICE_ID_PRO = process.env.STRIPE_PRICE_ID_PRO || 'price_fake_for_local_tests';

const { v4: uuidv4 } = require('uuid');
const { resetDb } = require('../src/db');

function freshDb() {
  return resetDb();
}

function createTenant({ planId = 'free', name = 'Test Tenant', email } = {}) {
  const db = require('../src/db').getDb();
  const id = uuidv4();
  const tenantEmail = email || `${id}@example.com`;
  db.prepare(`INSERT INTO tenants (id, name, email, plan_id) VALUES (?, ?, ?, ?)`).run(
    id,
    name,
    tenantEmail,
    planId
  );
  return db.prepare(`SELECT * FROM tenants WHERE id = ?`).get(id);
}

module.exports = { freshDb, createTenant };
