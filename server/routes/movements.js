// Record stock changes: receive, sell, adjust, transfer.
const express = require('express');
const { requireInt, requireString } = require('../lib/errors');

module.exports = function movementRoutes(db, stock) {
  const router = express.Router();

  router.post('/', (req, res) => {
    const onHand = stock.record({
      accountId: req.user.account_id,
      userId: req.user.id,
      itemId: requireInt(req.body.itemId, 'itemId'),
      locationId: requireInt(req.body.locationId, 'locationId'),
      type: requireString(req.body.type, 'type'),
      quantity: requireInt(req.body.quantity, 'quantity', { min: -1e9, max: 1e9 }),
      note: req.body.note ? String(req.body.note).slice(0, 500) : null,
    });
    res.status(201).json({ onHand });
  });

  router.post('/transfer', (req, res) => {
    const result = stock.transfer({
      accountId: req.user.account_id,
      userId: req.user.id,
      itemId: requireInt(req.body.itemId, 'itemId'),
      fromLocationId: requireInt(req.body.fromLocationId, 'fromLocationId'),
      toLocationId: requireInt(req.body.toLocationId, 'toLocationId'),
      quantity: requireInt(req.body.quantity, 'quantity', { min: 1, max: 1e9 }),
      note: req.body.note ? String(req.body.note).slice(0, 500) : null,
    });
    res.status(201).json(result);
  });

  // Recent activity across the shop (newest first).
  router.get('/', (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 50, 500);
    res.json(db.prepare(`
      SELECT m.id, m.type, m.qty_change, m.note, m.created_at,
             i.sku, i.name AS item, l.name AS location, u.name AS user
      FROM movements m
      JOIN items i ON i.id = m.item_id
      JOIN locations l ON l.id = m.location_id
      LEFT JOIN users u ON u.id = m.user_id
      WHERE m.account_id = ? ORDER BY m.id DESC LIMIT ?`).all(req.user.account_id, limit));
  });

  return router;
};
