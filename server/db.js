// Database setup: opens SQLite and creates every table the app needs.
// better-sqlite3 is synchronous, which keeps route code simple (no await on queries)
// and is fast for a single-server app.
const path = require('path');
const Database = require('better-sqlite3');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS accounts (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY,
  account_id    INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token       TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS locations (
  id          INTEGER PRIMARY KEY,
  account_id  INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  UNIQUE (account_id, name)
);

CREATE TABLE IF NOT EXISTS items (
  id             INTEGER PRIMARY KEY,
  account_id     INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  sku            TEXT NOT NULL,
  name           TEXT NOT NULL,
  unit           TEXT NOT NULL DEFAULT 'each',
  unit_cost      REAL NOT NULL DEFAULT 0,
  reorder_point  INTEGER NOT NULL DEFAULT 0,
  archived       INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (account_id, sku)
);

-- Current quantity of each item in each location.
CREATE TABLE IF NOT EXISTS stock_levels (
  item_id      INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  location_id  INTEGER NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  quantity     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (item_id, location_id)
);

-- Ledger: every stock change is recorded here, so stock_levels can always be explained.
CREATE TABLE IF NOT EXISTS movements (
  id           INTEGER PRIMARY KEY,
  account_id   INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  item_id      INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  location_id  INTEGER NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  type         TEXT NOT NULL CHECK (type IN ('receive','sell','adjust','transfer_in','transfer_out','count')),
  qty_change   INTEGER NOT NULL,
  note         TEXT,
  count_id     INTEGER REFERENCES cycle_counts(id) ON DELETE SET NULL,
  user_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_movements_item ON movements(item_id, created_at);

CREATE TABLE IF NOT EXISTS cycle_counts (
  id           INTEGER PRIMARY KEY,
  account_id   INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  location_id  INTEGER REFERENCES locations(id) ON DELETE SET NULL,
  status       TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','submitted','approved','cancelled')),
  created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  approved_at  TEXT
);

-- One line per item+location being counted. expected_qty is a snapshot taken when the count starts.
CREATE TABLE IF NOT EXISTS cycle_count_lines (
  id            INTEGER PRIMARY KEY,
  count_id      INTEGER NOT NULL REFERENCES cycle_counts(id) ON DELETE CASCADE,
  item_id       INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  location_id   INTEGER NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  expected_qty  INTEGER NOT NULL,
  counted_qty   INTEGER,
  UNIQUE (count_id, item_id, location_id)
);
`;

function openDb(file = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'stockcount.db')) {
  const db = new Database(file);
  db.pragma('journal_mode = WAL'); // better concurrency for reads while writing
  db.pragma('foreign_keys = ON');  // SQLite leaves FK checks off unless asked
  db.exec(SCHEMA);
  return db;
}

module.exports = { openDb };
