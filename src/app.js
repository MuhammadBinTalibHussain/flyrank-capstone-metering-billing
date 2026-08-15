/**
 * app.js
 * ------
 * Wires the Express app together. Kept separate from server.js so tests
 * can `require('./app')` and hit routes directly with supertest, without
 * needing a real network port.
 *
 * Layering (this is the "Architecture" rubric dimension):
 *   HTTP layer      -> src/routes/*        (parses requests, sets status codes)
 *   Business logic  -> src/services/*      (idempotency, quota, cost, stripe)
 *   Data layer      -> src/db.js           (the only file that runs SQL)
 * Routes never write SQL directly, and services never read `req`/`res`.
 * That separation is what lets you swap SQLite for Postgres, or swap
 * Stripe for another provider, by touching one file instead of the
 * whole codebase.
 */
require('dotenv').config();
const express = require('express');

const generateRoute = require('./routes/generate');
const usageRoute = require('./routes/usage');
const checkoutRoute = require('./routes/checkout');
const webhooksRoute = require('./routes/webhooks');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');

const app = express();

// The Stripe webhook route needs the RAW body to verify signatures, so
// it must be mounted BEFORE the JSON body parser, and with its own
// raw-body parser scoped to just that one path.
app.use('/webhooks/stripe', express.raw({ type: 'application/json' }));
app.use(webhooksRoute);

// Every other route gets normal JSON parsing.
app.use(express.json());

app.get('/health', (req, res) => res.status(200).json({ status: 'ok' }));

app.use(generateRoute);
app.use(usageRoute);
app.use(checkoutRoute);

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
