// Items (products / SKUs) with their stock per location.
const express = require('express');
const { HttpError, requireString, optionalNumber } = require('../lib/errors');

// Shared SELECT that adds on-hand totals, value, and a low-stock flag to each item.
const ITEM_SELECT = `
  SELECT i.id, i.sku, i.name, i.unit, i.unit_cost, i.reorder_point, i.archived,
         COALESCE(SUM(s.quantity), 0) AS on_hand,
         COALESCE(SUM(s.quantity), 0) * i.unit_cost AS stock_value,
         (COALESCE(SUM(s.quantity), 0) <= i.reorder_point) AS is_low
  FROM items i LEFT JOIN stock_levels s ON s.item_id = i.id`;

function readItemFields(body, { partial = false } = {}) {
  const out = {};
  if (!partial || body.sku !== undefined) out.sku = requireString(body.sku, 'sku', { max: 64 });
  if (!partial || body.name !== undefined) out.name = requireString(body.name, 'name', { max: 200 });
  if (body.unit !== undefined) out.unit = requireString(body.unit, 'unit', { max: 20 });
  const cost = optionalNumber(body.unitCost, 'unitCost');
  if (cost !== undefined) out.unit_cost = cost;
  const rp = optionalNumber(body.reorderPoint, 'reorderPoint');
  if (rp !== undefined) out.reorder_point = Math.floor(rp);
  return out;
}

function createItem(db, accountId, fields) {
  try {
    return db.prepare(`INSERT INTO items (account_id, sku, name, unit, unit_cost, reorder_point)
      VALUES (@account_id, @sku, @name, @unit, @unit_cost, @reorder_point)`)
      .run({ unit: 'each', unit_cost: 0, reorder_point: 0, ...fields, account_id: accountId }).lastInsertRowid;
  } catch (e) {
    if (String(e.code).startsWith('SQLITE_CONSTRAINT')) throw new HttpError(409, `SKU ${fields.sku} already exists`);
    throw e;
  }
}

function itemRoutes(db) {
  const router = express.Router();

  // GET /api/items?q=search&low=1&archived=1
  router.get('/', (req, res) => {
    const where = ['i.account_id = @account'];
    const params = { account: req.user.account_id };
    if (!req.query.archived) where.push('i.archived = 0');
    if (req.query.q) { where.push('(i.sku LIKE @q OR i.name LIKE @q)'); params.q = `%${req.query.q}%`; }
    const having = req.query.low ? 'HAVING is_low = 1' : '';
    res.json(db.prepare(`${ITEM_SELECT} WHERE ${where.join(' AND ')} GROUP BY i.id ${having} ORDER BY i.name`).all(params));
  });

  router.get('/:id', (req, res) => {
    const item = db.prepare(`${ITEM_SELECT} WHERE i.id = ? AND i.account_id = ? GROUP BY i.id`).get(req.params.id, req.user.account_id);
    if (!item) throw new HttpError(404, 'Item not found');
    item.locations = db.prepare(`
      SELECT l.id, l.name, COALESCE(s.quantity, 0) AS quantity
      FROM locations l LEFT JOIN stock_levels s ON s.location_id = l.id AND s.item_id = ?
      WHERE l.account_id = ? ORDER BY l.name`).all(item.id, req.user.account_id);
    item.movements = db.prepare(`
      SELECT m.id, m.type, m.qty_change, m.note, m.created_at, l.name AS location, u.name AS user
      FROM movements m JOIN locations l ON l.id = m.location_id LEFT JOIN users u ON u.id = m.user_id
      WHERE m.item_id = ? ORDER BY m.id DESC LIMIT 50`).all(item.id);
    res.json(item);
  });

  router.post('/', (req, res) => {
    const id = createItem(db, req.user.account_id, readItemFields(req.body));
    res.status(201).json({ id });
  });

  router.patch('/:id', (req, res) => {
    const fields = readItemFields(req.body, { partial: true });
    if (req.body.archived !== undefined) fields.archived = req.body.archived ? 1 : 0;
    const keys = Object.keys(fields);
    if (!keys.length) throw new HttpError(400, 'Nothing to update');
    // Column names come from our own whitelist above, never from user input, so this is safe.
    const sql = `UPDATE items SET ${keys.map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id AND account_id = @account`;
    try {
      const r = db.prepare(sql).run({ ...fields, id: req.params.id, account: req.user.account_id });
      if (!r.changes) throw new HttpError(404, 'Item not found');
    } catch (e) {
      if (String(e.code).startsWith('SQLITE_CONSTRAINT')) throw new HttpError(409, 'That SKU is already used');
      throw e;
    }
    res.json({ ok: true });
  });

  return router;
}

module.exports = { itemRoutes, readItemFields, createItem };
