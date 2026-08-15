/**
 * errorHandler.js
 * ---------------
 * Catches anything that slips through a route without being handled,
 * and turns it into a clean JSON 4xx/5xx instead of a raw stack trace
 * or a crashed server. "Validation at the boundary" applies to errors
 * too: the caller always gets a predictable response shape.
 */
function notFoundHandler(req, res) {
  res.status(404).json({ error: 'not_found', message: `No route: ${req.method} ${req.path}` });
}

function errorHandler(err, req, res, next) { // eslint-disable-line no-unused-vars
  console.error('Unhandled error:', err);
  const status = err.statusCode || 500;
  res.status(status).json({
    error: 'internal_error',
    message: status === 500 ? 'Something went wrong.' : err.message
  });
}

module.exports = { notFoundHandler, errorHandler };
