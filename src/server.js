/**
 * server.js
 * ---------
 * The only job of this file is to start listening. All the actual
 * logic lives in app.js and below, so this file stays tiny forever.
 */
const app = require('./app');

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log(`Usage Metering & Billing Engine listening on http://localhost:${PORT}`);
  console.log(`Try:  curl http://localhost:${PORT}/health`);
});
