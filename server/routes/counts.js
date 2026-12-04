// Cycle counts: count a slice of stock, compare with the system, approve to fix the differences.
//
// Life cycle:  open  --(submit)-->  submitted  --(approve)-->  approved
//                \______________(cancel)_____________/-->  cancelled
const express = require('express');
const { HttpError, requireString, requireInt } = require('../lib/errors');

// Builds the variance report for one count: each line plus a summary.
function varianceReport(db, countId) {
  const lines = db.prepare(`
    SELECT cl.id, cl.item_id, i.sku, i.name, i.unit, i.unit_cost, l.id AS location_id, l.name AS location,
           cl.expected_qty, cl.counted_qty,
           CASE WHEN cl.counted_qty IS NULL THEN NULL ELSE cl.counted_qty - cl.expected_qty END AS variance,
           CASE WHEN cl.counted_qty IS NULL THEN NULL ELSE (cl.counted_qty - cl.expected_qty) * i.unit_cost END AS variance_value
    FROM cycle_count_lines cl
    JOIN items i ON i.id = cl.item_id
    JOIN locations l ON l.id = cl.location_id
    WHERE cl.count_id = ? ORDER BY l.name, i.name`).all(countId);

  const counted = lines.filter((l) => l.counted_qty !== null);
  const accurate = counted.filter((l) => l.variance === 0);
  const summary = {
    totalLines: lines.length,
    countedLines: counted.length,
    accurateLines: accurate.length,
    // Accuracy = share of counted lines where the shelf matched the system exactly.
    accuracyPct: counted.length ? Math.round((accurate.length / counted.length) * 1000) / 10 : null,
    netVarianceUnits: counted.reduce((s, l) => s + l.variance, 0),
    netVarianceValue: round2(counted.reduce((s, l) => s + l.variance_value, 0)),
    absVarianceValue: round2(counted.reduce((s, l) => s + Math.abs(l.variance_value), 0)),
  };
  return { lines, summary };
}

const round2 = (n) => Math.round(n * 100) / 100;

function countRoutes(db, stock) {
  const router = express.Router();

  function loadCount(req) {
    const count = db.prepare(`
      SELECT c.*, l.name AS location_name, u.name AS created_by_name
      FROM cycle_counts c LEFT JOIN locations l ON l.id = c.location_id LEFT JOIN users u ON u.id = c.created_by
      WHERE c.id = ? AND c.account_id = ?`).get(req.params.id, req.user.account_id);
    if (!count) throw new HttpError(404, 'Count not found');
    return count;
  }

  router.get('/', (req, res) => {
    res.json(db.prepare(`
      SELECT c.id, c.name, c.status, c.created_at, c.approved_at, l.name AS location_name,
             COUNT(cl.id) AS total_lines,
             COUNT(cl.counted_qty) AS counted_lines,
             SUM(CASE WHEN cl.counted_qty = cl.expected_qty THEN 1 ELSE 0 END) AS accurate_lines
      FROM cycle_counts c
      LEFT JOIN locations l ON l.id = c.location_id
      LEFT JOIN cycle_count_lines cl ON cl.count_id = c.id
      WHERE c.account_id = ? GROUP BY c.id ORDER BY c.id DESC`).all(req.user.account_id));
  });

  // Start a count. Body: { name, locationId?, sampleSize? }
  //  - locationId: only count that location (every active item, so stock found where the
  //    system expects none also shows up).
  //  - sampleSize: pick N random items instead of all of them (the classic "cycle" in cycle counting).
  const startCount = db.transaction((accountId, userId, { name, locationId, sampleSize }) => {
    if (locationId && !db.prepare('SELECT 1 FROM locations WHERE id = ? AND account_id = ?').get(locationId, accountId)) {
      throw new HttpError(404, 'Location not found');
    }
    const itemSql = `SELECT id FROM items WHERE account_id = ? AND archived = 0 ${sampleSize ? 'ORDER BY RANDOM() LIMIT ?' : ''}`;
    const itemIds = db.prepare(itemSql).all(...(sampleSize ? [accountId, sampleSize] : [accountId])).map((r) => r.id);
    if (!itemIds.length) throw new HttpError(400, 'Add some items before starting a count');

    const countId = db.prepare('INSERT INTO cycle_counts (account_id, name, location_id, created_by) VALUES (?, ?, ?, ?)')
      .run(accountId, name, locationId || null, userId).lastInsertRowid;

    // Snapshot what the system expects right now. json_each turns our id list into rows.
    const lineSql = locationId
      ? `INSERT INTO cycle_count_lines (count_id, item_id, location_id, expected_qty)
         SELECT ?, j.value, ?, COALESCE(s.quantity, 0)
         FROM json_each(?) j LEFT JOIN stock_levels s ON s.item_id = j.value AND s.location_id = ?`
      : `INSERT INTO cycle_count_lines (count_id, item_id, location_id, expected_qty)
         SELECT ?, s.item_id, s.location_id, s.quantity
         FROM stock_levels s WHERE s.item_id IN (SELECT value FROM json_each(?))`;
    const r = locationId
      ? db.prepare(lineSql).run(countId, locationId, JSON.stringify(itemIds), locationId)
      : db.prepare(lineSql).run(countId, JSON.stringify(itemIds));
    if (!r.changes) throw new HttpError(400, 'None of those items have stock recorded yet. Pick a location to count instead.');
    return countId;
  });

  router.post('/', (req, res) => {
    const name = requireString(req.body.name, 'name', { max: 100 });
    const locationId = req.body.locationId ? requireInt(req.body.locationId, 'locationId') : null;
    const sampleSize = req.body.sampleSize ? requireInt(req.body.sampleSize, 'sampleSize', { min: 1, max: 10000 }) : null;
    const id = startCount(req.user.account_id, req.user.id, { name, locationId, sampleSize });
    res.status(201).json({ id });
  });

  router.get('/:id', (req, res) => {
    const count = loadCount(req);
    res.json({ ...count, ...varianceReport(db, count.id) });
  });

  // Save a counted quantity for one line. Only while the count is open.
  router.put('/:id/lines/:lineId', (req, res) => {
    const count = loadCount(req);
    if (count.status !== 'open') throw new HttpError(400, `This count is ${count.status} and can't be edited`);
    const counted = req.body.countedQty === null || req.body.countedQty === ''
      ? null
      : requireInt(req.body.countedQty, 'countedQty', { min: 0, max: 1e9 });
    const r = db.prepare('UPDATE cycle_count_lines SET counted_qty = ? WHERE id = ? AND count_id = ?').run(counted, req.params.lineId, count.id);
    if (!r.changes) throw new HttpError(404, 'Line not found');
    res.json({ ok: true });
  });

  router.post('/:id/submit', (req, res) => {
    const count = loadCount(req);
    if (count.status !== 'open') throw new HttpError(400, `Only open counts can be submitted (this one is ${count.status})`);
    const missing = db.prepare('SELECT COUNT(*) AS n FROM cycle_count_lines WHERE count_id = ? AND counted_qty IS NULL').get(count.id).n;
    if (missing) throw new HttpError(400, `${missing} line(s) still need a counted quantity`);
    db.prepare("UPDATE cycle_counts SET status = 'submitted' WHERE id = ?").run(count.id);
    res.json({ ok: true });
  });

  // Send a submitted count back for recounting.
  router.post('/:id/reopen', (req, res) => {
    const count = loadCount(req);
    if (count.status !== 'submitted') throw new HttpError(400, 'Only submitted counts can be reopened');
    db.prepare("UPDATE cycle_counts SET status = 'open' WHERE id = ?").run(count.id);
    res.json({ ok: true });
  });

  // Approving posts one 'count' movement per line with a variance.
  // The adjustment is counted - expected (the snapshot), applied on top of the CURRENT quantity.
  // That way, sales that happened between snapshot and approval are not wiped out.
  const approve = db.transaction((count, user) => {
    const { lines } = varianceReport(db, count.id);
    let adjusted = 0;
    for (const line of lines) {
      if (!line.variance) continue;
      stock.applyChange({
        accountId: user.account_id, userId: user.id, itemId: line.item_id, locationId: line.location_id,
        type: 'count', qtyChange: line.variance, countId: count.id, note: `Cycle count #${count.id}`, allowNegative: true,
      });
      adjusted++;
    }
    db.prepare("UPDATE cycle_counts SET status = 'approved', approved_at = datetime('now') WHERE id = ?").run(count.id);
    return adjusted;
  });

  router.post('/:id/approve', (req, res) => {
    const count = loadCount(req);
    if (count.status !== 'submitted') throw new HttpError(400, 'Submit the count before approving it');
    res.json({ ok: true, adjustedLines: approve(count, req.user) });
  });

  router.post('/:id/cancel', (req, res) => {
    const count = loadCount(req);
    if (!['open', 'submitted'].includes(count.status)) throw new HttpError(400, `This count is already ${count.status}`);
    db.prepare("UPDATE cycle_counts SET status = 'cancelled' WHERE id = ?").run(count.id);
    res.json({ ok: true });
  });

  return router;
}

module.exports = { countRoutes, varianceReport };
