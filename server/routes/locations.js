// CRUD for storage locations (e.g. "Back room", "Shelf A3").
const express = require('express');
const { HttpError, requireString } = require('../lib/errors');

module.exports = function locationRoutes(db) {
  const router = express.Router();

  router.get('/', (req, res) => {
    res.json(db.prepare(`
      SELECT l.id, l.name,
             COALESCE(SUM(s.quantity), 0) AS total_units,
             COUNT(CASE WHEN s.quantity <> 0 THEN 1 END) AS item_count
      FROM locations l LEFT JOIN stock_levels s ON s.location_id = l.id
      WHERE l.account_id = ? GROUP BY l.id ORDER BY l.name`).all(req.user.account_id));
  });

  router.post('/', (req, res) => {
    const name = requireString(req.body.name, 'name', { max: 100 });
    try {
      const r = db.prepare('INSERT INTO locations (account_id, name) VALUES (?, ?)').run(req.user.account_id, name);
      res.status(201).json({ id: r.lastInsertRowid, name });
    } catch (e) {
      if (String(e.code).startsWith('SQLITE_CONSTRAINT')) throw new HttpError(409, 'A location with that name already exists');
      throw e;
    }
  });

  router.patch('/:id', (req, res) => {
    const name = requireString(req.body.name, 'name', { max: 100 });
    const r = db.prepare('UPDATE locations SET name = ? WHERE id = ? AND account_id = ?').run(name, req.params.id, req.user.account_id);
    if (!r.changes) throw new HttpError(404, 'Location not found');
    res.json({ id: Number(req.params.id), name });
  });

  router.delete('/:id', (req, res) => {
    const held = db.prepare('SELECT COALESCE(SUM(ABS(quantity)),0) AS n FROM stock_levels WHERE location_id = ?').get(req.params.id).n;
    if (held > 0) throw new HttpError(400, 'Move or remove the stock in this location before deleting it');
    const r = db.prepare('DELETE FROM locations WHERE id = ? AND account_id = ?').run(req.params.id, req.user.account_id);
    if (!r.changes) throw new HttpError(404, 'Location not found');
    res.json({ ok: true });
  });

  return router;
};
