// Session-based authentication.
// On login we create a random token, store it in the `sessions` table, and send it
// to the browser in an httpOnly cookie (JavaScript in the page cannot read it).
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { HttpError } = require('./errors');

const COOKIE_NAME = 'sc_session';
const SESSION_DAYS = 14;

function hashPassword(password) {
  return bcrypt.hashSync(password, 10); // 10 salt rounds: slow enough to resist brute force
}

function checkPassword(password, hash) {
  return bcrypt.compareSync(password, hash);
}

function createSession(db, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000;
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, userId, expiresAt);
  return { token, expiresAt };
}

function setSessionCookie(res, { token, expiresAt }) {
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'strict', // the cookie is never sent from other sites, which blocks CSRF
    secure: process.env.NODE_ENV === 'production',
    expires: new Date(expiresAt),
  });
}

// Read the cookie header by hand so we don't need the cookie-parser package.
function readCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

// Middleware: attaches req.user (id, name, email, account_id, account_name) when logged in.
function loadUser(db) {
  const stmt = db.prepare(`
    SELECT u.id, u.name, u.email, u.account_id, a.name AS account_name
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    JOIN accounts a ON a.id = u.account_id
    WHERE s.token = ? AND s.expires_at > ?`);
  return (req, _res, next) => {
    const token = readCookie(req, COOKIE_NAME);
    req.sessionToken = token;
    req.user = token ? stmt.get(token, Date.now()) || null : null;
    next();
  };
}

// Middleware: blocks the request with 401 unless someone is logged in.
function requireAuth(req, _res, next) {
  if (!req.user) return next(new HttpError(401, 'Please log in'));
  next();
}

module.exports = { COOKIE_NAME, hashPassword, checkPassword, createSession, setSessionCookie, loadUser, requireAuth };
