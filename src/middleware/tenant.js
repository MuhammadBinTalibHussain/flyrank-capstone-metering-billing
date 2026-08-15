/**
 * tenant.js
 * ---------
 * Beginner-friendly "auth": the caller identifies which tenant they are
 * with an `X-Tenant-Id` header. (A real production system would use API
 * keys or JWTs - see README "limitations" for that note.) This still
 * teaches the important lesson: NEVER trust a tenant_id from the request
 * body. Every route in this app reads the tenant from this verified,
 * looked-up-in-the-database object, not from user-supplied JSON.
 */
const { getDb } = require('../db');

function requireTenant(req, res, next) {
  const tenantId = req.header('X-Tenant-Id');
  if (!tenantId) {
    return res.status(400).json({
      error: 'missing_tenant_id',
      message: 'Send an X-Tenant-Id header identifying the calling tenant.'
    });
  }

  const db = getDb();
  const tenant = db.prepare(`SELECT * FROM tenants WHERE id = ?`).get(tenantId);
  if (!tenant) {
    return res.status(404).json({
      error: 'tenant_not_found',
      message: `No tenant found with id "${tenantId}". Seed one first (npm run seed).`
    });
  }

  const subscription = db
    .prepare(
      `SELECT * FROM subscriptions WHERE tenant_id = ? ORDER BY updated_at DESC LIMIT 1`
    )
    .get(tenantId);

  req.tenant = tenant;
  req.subscriptionStatus = subscription ? subscription.status : 'active';
  next();
}

module.exports = { requireTenant };
