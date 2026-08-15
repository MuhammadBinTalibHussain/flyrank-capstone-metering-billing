/**
 * routes/usage.js
 * ----------------
 * GET /usage - rolls up this month's usage_events into a simple summary:
 * used, limit, remaining, and cost, per usage type. This is the "read
 * path" of the architecture - it never writes anything.
 */
const express = require('express');
const { requireTenant } = require('../middleware/tenant');
const { getUsageSummary } = require('../services/quotaService');

const router = express.Router();

router.get('/usage', requireTenant, (req, res) => {
  const summary = getUsageSummary(req.tenant.id, req.tenant.plan_id);
  res.status(200).json({
    tenant_id: req.tenant.id,
    tenant_name: req.tenant.name,
    ...summary
  });
});

module.exports = router;
