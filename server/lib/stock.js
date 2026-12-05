// Stock service: the ONLY place that changes stock_levels.
// Every change writes a row to the movements ledger in the same transaction,
// so the current quantity always equals the sum of its movements.
const { HttpError } = require('./errors');

function createStockService(db) {
  const getLevel = db.prepare('SELECT quantity FROM stock_levels WHERE item_id = ? AND location_id = ?');
  const upsertLevel = db.prepare(`
    INSERT INTO stock_levels (item_id, location_id, quantity) VALUES (?, ?, ?)
    ON CONFLICT (item_id, location_id) DO UPDATE SET quantity = quantity + excluded.quantity`);
  const insertMovement = db.prepare(`
    INSERT INTO movements (account_id, item_id, location_id, type, qty_change, note, count_id, user_id)
    VALUES (@accountId, @itemId, @locationId, @type, @qtyChange, @note, @countId, @userId)`);
  const itemInAccount = db.prepare('SELECT id FROM items WHERE id = ? AND account_id = ?');
  const locationInAccount = db.prepare('SELECT id FROM locations WHERE id = ? AND account_id = ?');

  // Make sure the item and location belong to this shop (stops one shop touching another's data).
  function checkOwnership(accountId, itemId, locationId) {
    if (!itemInAccount.get(itemId, accountId)) throw new HttpError(404, 'Item not found');
    if (!locationInAccount.get(locationId, accountId)) throw new HttpError(404, 'Location not found');
  }

  // Apply one signed change (+ adds stock, - removes it). Not wrapped in a transaction here,
  // so callers can group several changes in one transaction (e.g. a transfer).
  function applyChange({ accountId, itemId, locationId, type, qtyChange, note = null, countId = null, userId = null, allowNegative = false }) {
    checkOwnership(accountId, itemId, locationId);
    const current = getLevel.get(itemId, locationId)?.quantity ?? 0;
    if (!allowNegative && current + qtyChange < 0) {
      throw new HttpError(400, `Not enough stock: ${current} on hand, tried to remove ${-qtyChange}`);
    }
    upsertLevel.run(itemId, locationId, qtyChange);
    insertMovement.run({ accountId, itemId, locationId, type, qtyChange, note, countId, userId });
    return current + qtyChange;
  }

  // receive = +qty, sell = -qty, adjust = signed qty (to fix mistakes, damage, etc.)
  const record = db.transaction(({ accountId, userId, itemId, locationId, type, quantity, note }) => {
    let qtyChange;
    if (type === 'receive') qtyChange = Math.abs(quantity);
    else if (type === 'sell') qtyChange = -Math.abs(quantity);
    else if (type === 'adjust') qtyChange = quantity;
    else throw new HttpError(400, 'type must be receive, sell or adjust');
    if (qtyChange === 0) throw new HttpError(400, 'quantity cannot be 0');
    return applyChange({ accountId, userId, itemId, locationId, type, qtyChange, note });
  });

  // A transfer is two movements that must both succeed or both fail: db.transaction guarantees that.
  const transfer = db.transaction(({ accountId, userId, itemId, fromLocationId, toLocationId, quantity, note }) => {
    if (fromLocationId === toLocationId) throw new HttpError(400, 'Pick two different locations');
    if (quantity <= 0) throw new HttpError(400, 'quantity must be positive');
    const from = applyChange({ accountId, userId, itemId, locationId: fromLocationId, type: 'transfer_out', qtyChange: -quantity, note });
    const to = applyChange({ accountId, userId, itemId, locationId: toLocationId, type: 'transfer_in', qtyChange: quantity, note });
    return { from, to };
  });

  return { applyChange, record, transfer, getLevel: (i, l) => getLevel.get(i, l)?.quantity ?? 0 };
}

module.exports = { createStockService };
