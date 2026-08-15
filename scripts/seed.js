/**
 * scripts/seed.js
 * ----------------
 * Creates demo tenants so you can try the API immediately without
 * building your own signup flow first. Run with: npm run seed
 *
 * Prints the tenant IDs at the end - copy them into your curl commands
 * or Postman/Insomnia requests as the X-Tenant-Id header.
 */
require('dotenv').config();
const { v4: uuidv4 } = require('uuid');
const { getDb } = require('../src/db');

const db = getDb();

function upsertTenant({ id, name, email, planId }) {
  const existing = db.prepare(`SELECT * FROM tenants WHERE email = ?`).get(email);
  if (existing) {
    console.log(`Tenant already exists: ${existing.name} (${existing.id})`);
    return existing;
  }
  db.prepare(
    `INSERT INTO tenants (id, name, email, plan_id) VALUES (?, ?, ?, ?)`
  ).run(id, name, email, planId);
  console.log(`Created tenant: ${name} (${id}) on the "${planId}" plan`);
  return db.prepare(`SELECT * FROM tenants WHERE id = ?`).get(id);
}

console.log('Seeding demo tenants...\n');

const freeTenant = upsertTenant({
  id: uuidv4(),
  name: 'Acme Free Co',
  email: 'acme-free@example.com',
  planId: 'free'
});

const nearLimitTenant = upsertTenant({
  id: uuidv4(),
  name: 'Acme Near-Limit Co',
  email: 'acme-nearlimit@example.com',
  planId: 'free'
});

// Pre-fill this tenant to 990/1000 API calls so it's easy to demo the
// quota boundary (see brief §13 "seed a tenant near its quota").
const existingUsage = db
  .prepare(`SELECT COUNT(*) as n FROM usage_events WHERE tenant_id = ? AND type = 'api_call'`)
  .get(nearLimitTenant.id).n;

if (existingUsage < 990) {
  const insert = db.prepare(
    `INSERT INTO usage_events (id, tenant_id, type, quantity, cost_micros, idempotency_key, created_at)
     VALUES (?, ?, 'api_call', 1, 0, ?, ?)`
  );
  const insertMany = db.transaction((count) => {
    for (let i = existingUsage; i < 990; i++) {
      insert.run(uuidv4(), nearLimitTenant.id, `seed-call-${i}`, new Date().toISOString());
    }
  });
  insertMany(990);
  console.log(`  -> pre-filled to 990/1000 API calls for boundary testing`);
}

const proTenant = upsertTenant({
  id: uuidv4(),
  name: 'Acme Pro Co',
  email: 'acme-pro@example.com',
  planId: 'pro'
});

console.log('\nDone. Use these as your X-Tenant-Id header:\n');
console.log(`  Free tenant:            ${freeTenant.id}`);
console.log(`  Near-quota tenant:      ${nearLimitTenant.id}  (990/1000 API calls used)`);
console.log(`  Pro tenant:             ${proTenant.id}`);
