// Sign up, log in, log out, and "who am I".
const express = require('express');
const { HttpError, requireString } = require('../lib/errors');
const { hashPassword, checkPassword, createSession, setSessionCookie, COOKIE_NAME } = require('../lib/auth');

module.exports = function authRoutes(db) {
  const router = express.Router();

  // Sign up creates a shop (account) and its first user in one transaction.
  const signup = db.transaction(({ shopName, name, email, password }) => {
    const account = db.prepare('INSERT INTO accounts (name) VALUES (?)').run(shopName);
    const user = db.prepare('INSERT INTO users (account_id, email, name, password_hash) VALUES (?, ?, ?, ?)')
      .run(account.lastInsertRowid, email, name, hashPassword(password));
    // Give every new shop a starting location so they can add stock right away.
    db.prepare('INSERT INTO locations (account_id, name) VALUES (?, ?)').run(account.lastInsertRowid, 'Main');
    return user.lastInsertRowid;
  });

  router.post('/signup', (req, res) => {
    const shopName = requireString(req.body.shopName, 'shopName', { max: 100 });
    const name = requireString(req.body.name, 'name', { max: 100 });
    const email = requireString(req.body.email, 'email', { max: 200 }).toLowerCase();
    const password = requireString(req.body.password, 'password', { max: 200 });
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, 'Enter a valid email');
    if (password.length < 8) throw new HttpError(400, 'Password must be at least 8 characters');
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) throw new HttpError(409, 'That email is already registered');

    const userId = signup({ shopName, name, email, password });
    setSessionCookie(res, createSession(db, userId));
    res.status(201).json({ ok: true });
  });

  router.post('/login', (req, res) => {
    const email = requireString(req.body.email, 'email').toLowerCase();
    const password = requireString(req.body.password, 'password');
    const user = db.prepare('SELECT id, password_hash FROM users WHERE email = ?').get(email);
    // Same message for "no such user" and "wrong password" so attackers can't probe which emails exist.
    if (!user || !checkPassword(password, user.password_hash)) throw new HttpError(401, 'Wrong email or password');
    setSessionCookie(res, createSession(db, user.id));
    res.json({ ok: true });
  });

  router.post('/logout', (req, res) => {
    if (req.sessionToken) db.prepare('DELETE FROM sessions WHERE token = ?').run(req.sessionToken);
    res.clearCookie(COOKIE_NAME);
    res.json({ ok: true });
  });

  router.get('/me', (req, res) => {
    if (!req.user) throw new HttpError(401, 'Not logged in');
    res.json(req.user);
  });

  return router;
};
