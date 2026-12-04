// A small error type that carries an HTTP status code.
// Routes `throw new HttpError(400, 'message')` and the error handler in app.js turns it into JSON.
class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Helpers for validating request bodies. Each returns a clean value or throws a 400.
function requireString(value, field, { max = 200 } = {}) {
  if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, `${field} is required`);
  const v = value.trim();
  if (v.length > max) throw new HttpError(400, `${field} must be at most ${max} characters`);
  return v;
}

function requireInt(value, field, { min = -Infinity, max = Infinity } = {}) {
  const n = Number(value);
  if (!Number.isInteger(n)) throw new HttpError(400, `${field} must be a whole number`);
  if (n < min || n > max) throw new HttpError(400, `${field} must be between ${min} and ${max}`);
  return n;
}

function optionalNumber(value, field, { min = 0 } = {}) {
  if (value === undefined || value === null || value === '') return undefined;
  const n = Number(value);
  if (!Number.isFinite(n) || n < min) throw new HttpError(400, `${field} must be a number >= ${min}`);
  return n;
}

module.exports = { HttpError, requireString, requireInt, optionalNumber };
