// Fills the database with a demo shop so you can try the app right away.
// Run: npm run seed   then log in as demo@stockcount.test / demo1234
const { openDb } = require('../server/db');
const { hashPassword } = require('../server/lib/auth');
const { createStockService } = require('../server/lib/stock');

const db = openDb();
const stock = createStockService(db);
const EMAIL = 'demo@stockcount.test';

const old = db.prepare('SELECT account_id FROM users WHERE email = ?').get(EMAIL);
if (old) db.prepare('DELETE FROM accounts WHERE id = ?').run(old.account_id); // cascades to everything

db.transaction(() => {
  const accountId = db.prepare('INSERT INTO accounts (name) VALUES (?)').run('Corner Coffee Co.').lastInsertRowid;
  const userId = db.prepare('INSERT INTO users (account_id, email, name, password_hash) VALUES (?, ?, ?, ?)')
    .run(accountId, EMAIL, 'Demo Owner', hashPassword('demo1234')).lastInsertRowid;
  const loc = (name) => db.prepare('INSERT INTO locations (account_id, name) VALUES (?, ?)').run(accountId, name).lastInsertRowid;
  const front = loc('Front shelf');
  const back = loc('Back room');

  const items = [
    ['BEAN-HOUSE', 'House blend beans 1kg', 'bag', 14.5, 8, 6, 20],
    ['BEAN-DECAF', 'Decaf beans 1kg', 'bag', 16, 4, 2, 3],
    ['MUG-WHT', 'White ceramic mug', 'each', 3.2, 12, 18, 40],
    ['CUP-12', '12oz paper cups (50)', 'sleeve', 4.75, 10, 4, 6],
    ['LID-12', '12oz lids (50)', 'sleeve', 2.1, 10, 9, 25],
    ['SYR-VAN', 'Vanilla syrup', 'bottle', 7.9, 3, 2, 1],
    ['FILTER-V60', 'V60 paper filters', 'pack', 5.5, 5, 7, 12],
  ];
  const ids = items.map(([sku, name, unit, cost, rp, f, b]) => {
    const id = db.prepare('INSERT INTO items (account_id, sku, name, unit, unit_cost, reorder_point) VALUES (?, ?, ?, ?, ?, ?)')
      .run(accountId, sku, name, unit, cost, rp).lastInsertRowid;
    stock.applyChange({ accountId, userId, itemId: id, locationId: front, type: 'receive', qtyChange: f, note: 'Opening stock' });
    stock.applyChange({ accountId, userId, itemId: id, locationId: back, type: 'receive', qtyChange: b, note: 'Opening stock' });
    return id;
  });

  // Five past approved counts so the accuracy chart has a trend to show.
  // Each has 10 lines: the 7 items on the front shelf + 3 in the back room.
  const lines = [...ids.map((id) => [id, front]), ...ids.slice(0, 3).map((id) => [id, back])];
  const pastCounts = [[7, '2026-10-02'], [6, '2026-10-16'], [8, '2026-10-30'], [9, '2026-11-13'], [10, '2026-11-27']];
  for (const [exactLines, date] of pastCounts) {
    const cid = db.prepare(`INSERT INTO cycle_counts (account_id, name, status, created_by, created_at, approved_at)
      VALUES (?, ?, 'approved', ?, ?, ?)`).run(accountId, `Count ${date}`, userId, date, date).lastInsertRowid;
    lines.forEach(([itemId, locationId], k) => {
      db.prepare('INSERT INTO cycle_count_lines (count_id, item_id, location_id, expected_qty, counted_qty) VALUES (?, ?, ?, ?, ?)')
        .run(cid, itemId, locationId, 10, k < exactLines ? 10 : 9); // historical demo data only
    });
  }
})();

console.log(`Demo shop ready. Log in as ${EMAIL} / demo1234`);
