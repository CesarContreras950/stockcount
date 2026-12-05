// Dashboard numbers, low-stock alerts, and CSV import/export.
const express = require('express');
const { parse } = require('csv-parse/sync');
const { stringify } = require('csv-stringify/sync');
const { HttpError } = require('../lib/errors');
const { readItemFields, createItem } = require('./items');
const { varianceReport } = require('./counts');

const LOW_STOCK_SQL = `
  SELECT i.id, i.sku, i.name, i.unit, i.reorder_point, COALESCE(SUM(s.quantity), 0) AS on_hand
  FROM items i LEFT JOIN stock_levels s ON s.item_id = i.id
  WHERE i.account_id = ? AND i.archived = 0
  GROUP BY i.id HAVING on_hand <= i.reorder_point
  ORDER BY (on_hand - i.reorder_point), i.name`;

function sendCsv(res, filename, rows, columns) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(stringify(rows, { header: true, columns }));
}

module.exports = function reportRoutes(db, stock) {
  const router = express.Router();

  router.get('/dashboard', (req, res) => {
    const acct = req.user.account_id;
    const totals = db.prepare(`
      SELECT COUNT(DISTINCT i.id) AS item_count,
             COALESCE(SUM(s.quantity), 0) AS total_units,
             COALESCE(SUM(s.quantity * i.unit_cost), 0) AS stock_value
      FROM items i LEFT JOIN stock_levels s ON s.item_id = i.id
      WHERE i.account_id = ? AND i.archived = 0`).get(acct);
    const lowStock = db.prepare(LOW_STOCK_SQL).all(acct);
    const openCounts = db.prepare("SELECT COUNT(*) AS n FROM cycle_counts WHERE account_id = ? AND status IN ('open','submitted')").get(acct).n;

    // Accuracy of the last 12 approved counts, oldest first, for the chart.
    const accuracy = db.prepare(`
      SELECT c.id, c.name, c.approved_at,
             ROUND(100.0 * SUM(CASE WHEN cl.counted_qty = cl.expected_qty THEN 1 ELSE 0 END) / COUNT(cl.id), 1) AS accuracy_pct,
             SUM(ABS(cl.counted_qty - cl.expected_qty) * i.unit_cost) AS abs_variance_value
      FROM cycle_counts c
      JOIN cycle_count_lines cl ON cl.count_id = c.id
      JOIN items i ON i.id = cl.item_id
      WHERE c.account_id = ? AND c.status = 'approved'
      GROUP BY c.id ORDER BY c.approved_at DESC, c.id DESC LIMIT 12`).all(acct).reverse();

    const recent = db.prepare(`
      SELECT m.type, m.qty_change, m.created_at, i.name AS item, l.name AS location
      FROM movements m JOIN items i ON i.id = m.item_id JOIN locations l ON l.id = m.location_id
      WHERE m.account_id = ? ORDER BY m.id DESC LIMIT 10`).all(acct);

    res.json({
      itemCount: totals.item_count,
      totalUnits: totals.total_units,
      stockValue: Math.round(totals.stock_value * 100) / 100,
      lowStockCount: lowStock.length,
      lowStock: lowStock.slice(0, 10),
      openCounts,
      accuracy,
      recent,
    });
  });

  router.get('/alerts/low-stock', (req, res) => {
    res.json(db.prepare(LOW_STOCK_SQL).all(req.user.account_id));
  });

  // ---------- CSV export ----------
  router.get('/export/items.csv', (req, res) => {
    const rows = db.prepare(`
      SELECT i.sku, i.name, i.unit, i.unit_cost, i.reorder_point, l.name AS location, s.quantity
      FROM items i
      LEFT JOIN stock_levels s ON s.item_id = i.id
      LEFT JOIN locations l ON l.id = s.location_id
      WHERE i.account_id = ? AND i.archived = 0 ORDER BY i.sku, l.name`).all(req.user.account_id);
    sendCsv(res, 'stock.csv', rows, ['sku', 'name', 'unit', 'unit_cost', 'reorder_point', 'location', 'quantity']);
  });

  router.get('/export/counts/:id.csv', (req, res) => {
    const count = db.prepare('SELECT id FROM cycle_counts WHERE id = ? AND account_id = ?').get(req.params.id, req.user.account_id);
    if (!count) throw new HttpError(404, 'Count not found');
    const { lines } = varianceReport(db, count.id);
    sendCsv(res, `count-${count.id}-variance.csv`, lines,
      ['sku', 'name', 'location', 'expected_qty', 'counted_qty', 'variance', 'unit_cost', 'variance_value']);
  });

  // ---------- CSV import ----------
  // Send the raw CSV text as the request body (Content-Type: text/csv).
  // Columns: sku,name,unit,unit_cost,reorder_point,location,quantity
  // New SKUs are created, existing ones updated. If location+quantity are given,
  // the stock in that location is adjusted to exactly that quantity (and logged).
  router.post('/import/items', express.text({ type: ['text/csv', 'text/plain'], limit: '2mb' }), (req, res) => {
    if (typeof req.body !== 'string' || !req.body.trim()) throw new HttpError(400, 'Send the CSV file as text/csv');
    let records;
    try {
      records = parse(req.body, { columns: (h) => h.map((c) => c.trim().toLowerCase()), skip_empty_lines: true, trim: true, bom: true });
    } catch (e) {
      throw new HttpError(400, `Could not read CSV: ${e.message}`);
    }
    if (records.length > 5000) throw new HttpError(400, 'Import at most 5000 rows at a time');

    const acct = req.user.account_id;
    const findItem = db.prepare('SELECT id FROM items WHERE account_id = ? AND sku = ?');
    const findLoc = db.prepare('SELECT id FROM locations WHERE account_id = ? AND name = ?');
    const addLoc = db.prepare('INSERT INTO locations (account_id, name) VALUES (?, ?)');
    const result = { created: 0, updated: 0, stockSet: 0, errors: [] };

    // One transaction per row: a bad row is reported and skipped, good rows still go in.
    const importRow = db.transaction((r) => {
      const fields = readItemFields({ sku: r.sku, name: r.name, unit: r.unit || undefined, unitCost: r.unit_cost, reorderPoint: r.reorder_point });
      let outcome;
      let stockSet = false;
      let itemId = findItem.get(acct, fields.sku)?.id;
      if (itemId) {
        const keys = Object.keys(fields);
        db.prepare(`UPDATE items SET ${keys.map((k) => `${k} = @${k}`).join(', ')}, archived = 0 WHERE id = @id`).run({ ...fields, id: itemId });
        outcome = 'updated';
      } else {
        itemId = createItem(db, acct, fields);
        outcome = 'created';
      }
      if (r.quantity !== undefined && r.quantity !== '') {
        const qty = Number(r.quantity);
        if (!Number.isInteger(qty) || qty < 0) throw new HttpError(400, 'quantity must be a whole number >= 0');
        const locName = r.location || 'Main';
        const locationId = findLoc.get(acct, locName)?.id ?? addLoc.run(acct, locName).lastInsertRowid;
        const diff = qty - stock.getLevel(itemId, locationId);
        if (diff !== 0) {
          stock.applyChange({ accountId: acct, userId: req.user.id, itemId, locationId, type: 'adjust', qtyChange: diff, note: 'CSV import' });
        }
        stockSet = true;
      }
      return { outcome, stockSet };
    });

    records.forEach((r, i) => {
      try {
        // Only count a row once its transaction has committed.
        const { outcome, stockSet } = importRow(r);
        result[outcome]++;
        if (stockSet) result.stockSet++;
      } catch (e) { result.errors.push({ row: i + 2, message: e.message }); } // +2: header row and 1-based
    });
    res.json(result);
  });

  return router;
};
