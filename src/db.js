/**
 * db.js
 * -----
 * Single place where we open the database and define the schema.
 *
 * We use SQLite (via better-sqlite3) instead of Docker Postgres so this
 * project runs on ANY machine with zero setup - no Docker required.
 * The brief explicitly allows this ("PostgreSQL via Docker (or SQLite)").
 * Because we only touch the database through this file, swapping to
 * Postgres later would only mean changing this one module.
 */
const path = require('path');
const Database = require('better-sqlite3');

// Tests use an in-memory database (fast + isolated). The real app uses
// a file on disk so data survives a restart.
const DB_PATH =
  process.env.DATABASE_PATH || path.join(__dirname, '..', 'data', 'billing.db');

let db;

function getDb() {
  if (db) return db;

  if (process.env.NODE_ENV === 'test') {
    db = new Database(':memory:');
  } else {
    const fs = require('fs');
    const dir = path.dirname(DB_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    db = new Database(DB_PATH);
  }

  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  runMigrations(db);
  return db;
}

function runMigrations(database) {
  database.exec(`
    -- Every tenant is one customer organization. Everything else in the
    -- system is scoped to a tenant_id so tenants never see each other's data.
    CREATE TABLE IF NOT EXISTS tenants (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      plan_id TEXT NOT NULL DEFAULT 'free',
      stripe_customer_id TEXT UNIQUE,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Mirrors Stripe subscription state. Payment truth lives at Stripe;
    -- this table is only ever updated by verified webhook events.
    CREATE TABLE IF NOT EXISTS subscriptions (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id),
      plan_id TEXT NOT NULL,
      stripe_subscription_id TEXT UNIQUE,
      status TEXT NOT NULL DEFAULT 'active',
      current_period_start TEXT,
      current_period_end TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- One row per billable action. idempotency_key is UNIQUE per tenant -
    -- this single constraint is what makes double-counting impossible.
    CREATE TABLE IF NOT EXISTS usage_events (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id),
      type TEXT NOT NULL CHECK (type IN ('api_call', 'ai_tokens')),
      quantity INTEGER NOT NULL,      -- api calls: always 1. ai_tokens: total tokens
      cost_micros INTEGER NOT NULL DEFAULT 0, -- exact cost, integer micro-dollars
      idempotency_key TEXT NOT NULL,
      metadata TEXT,                  -- JSON string: raw token breakdown etc.
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (tenant_id, idempotency_key)
    );

    CREATE INDEX IF NOT EXISTS idx_usage_events_tenant_type_time
      ON usage_events (tenant_id, type, created_at);

    -- Every Stripe event we have successfully processed. Checking this
    -- table before acting is what makes webhook handling idempotent -
    -- a replayed event is recognized and ignored.
    CREATE TABLE IF NOT EXISTS processed_webhook_events (
      stripe_event_id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      processed_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

function resetDb() {
  // Only used by tests, to get a clean slate between test files.
  if (db) {
    db.close();
    db = null;
  }
  return getDb();
}

module.exports = { getDb, resetDb };
