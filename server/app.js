// Builds the Express app. Kept separate from index.js so tests can create
// an app with an in-memory database without opening a network port.
const path = require('path');
const express = require('express');
const { openDb } = require('./db');
const { loadUser, requireAuth } = require('./lib/auth');
const { createStockService } = require('./lib/stock');
const authRoutes = require('./routes/auth');
const locationRoutes = require('./routes/locations');
const { itemRoutes } = require('./routes/items');
const movementRoutes = require('./routes/movements');
const { countRoutes } = require('./routes/counts');
const reportRoutes = require('./routes/reports');

function createApp({ db = openDb() } = {}) {
  const app = express();
  const stock = createStockService(db);

  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));
  app.use(loadUser(db));

  // Basic security headers (a tiny version of what the "helmet" package does).
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });

  // ---------- API ----------
  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.use('/api/auth', authRoutes(db));
  // Everything below needs a logged-in user.
  app.use('/api', requireAuth);
  app.use('/api/locations', locationRoutes(db));
  app.use('/api/items', itemRoutes(db));
  app.use('/api/movements', movementRoutes(db, stock));
  app.use('/api/counts', countRoutes(db, stock));
  app.use('/api', reportRoutes(db, stock));
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

  // ---------- Front end ----------
  app.use('/vendor/chart.js', express.static(path.join(__dirname, '..', 'node_modules', 'chart.js', 'dist')));
  app.use(express.static(path.join(__dirname, '..', 'public')));

  // Error handler: Express 5 forwards thrown errors (even from async code) here.
  app.use((err, _req, res, _next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Something went wrong' : err.message });
  });

  app.locals.db = db;
  return app;
}

module.exports = { createApp };
