// API tests. Run with `npm test`.
// Each test file gets a fresh in-memory database, so tests never touch your real data.
const { test, describe, before } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { createApp } = require('../server/app');
const { openDb } = require('../server/db');

const app = createApp({ db: openDb(':memory:') });

// supertest "agents" keep cookies between requests, like a browser does.
async function newShop(email, shopName = 'Test Shop') {
  const agent = request.agent(app);
  await agent.post('/api/auth/signup').send({ shopName, name: 'Owner', email, password: 'password123' }).expect(201);
  return agent;
}

describe('auth', () => {
  test('signup logs you in and /me returns the user', async () => {
    const agent = await newShop('a@example.com');
    const me = await agent.get('/api/auth/me').expect(200);
    assert.equal(me.body.email, 'a@example.com');
    assert.equal(me.body.account_name, 'Test Shop');
  });

  test('rejects short passwords and duplicate emails', async () => {
    await request(app).post('/api/auth/signup').send({ shopName: 'X', name: 'X', email: 'b@example.com', password: 'short' }).expect(400);
    await newShop('dup@example.com');
    await request(app).post('/api/auth/signup').send({ shopName: 'X', name: 'X', email: 'DUP@example.com', password: 'password123' }).expect(409);
  });

  test('login, logout, and protected routes', async () => {
    await newShop('c@example.com');
    const agent = request.agent(app);
    await agent.get('/api/items').expect(401);
    await agent.post('/api/auth/login').send({ email: 'c@example.com', password: 'wrongpass' }).expect(401);
    await agent.post('/api/auth/login').send({ email: 'c@example.com', password: 'password123' }).expect(200);
    await agent.get('/api/items').expect(200);
    await agent.post('/api/auth/logout').expect(200);
    await agent.get('/api/items').expect(401);
  });
});

describe('inventory', () => {
  let shop, mainId, backId, itemId;

  before(async () => {
    shop = await newShop('inv@example.com');
    const locs = await shop.get('/api/locations').expect(200);
    mainId = locs.body.find((l) => l.name === 'Main').id;
    backId = (await shop.post('/api/locations').send({ name: 'Back room' }).expect(201)).body.id;
    itemId = (await shop.post('/api/items').send({ sku: 'MUG-01', name: 'Coffee mug', unitCost: 2.5, reorderPoint: 5 }).expect(201)).body.id;
  });

  test('duplicate SKU is rejected', async () => {
    await shop.post('/api/items').send({ sku: 'MUG-01', name: 'Other' }).expect(409);
  });

  test('receive, sell, and block selling more than on hand', async () => {
    let r = await shop.post('/api/movements').send({ itemId, locationId: mainId, type: 'receive', quantity: 20 }).expect(201);
    assert.equal(r.body.onHand, 20);
    r = await shop.post('/api/movements').send({ itemId, locationId: mainId, type: 'sell', quantity: 3 }).expect(201);
    assert.equal(r.body.onHand, 17);
    await shop.post('/api/movements').send({ itemId, locationId: mainId, type: 'sell', quantity: 100 }).expect(400);
  });

  test('transfer moves stock between locations atomically', async () => {
    const r = await shop.post('/api/movements/transfer').send({ itemId, fromLocationId: mainId, toLocationId: backId, quantity: 7 }).expect(201);
    assert.deepEqual(r.body, { from: 10, to: 7 });
    await shop.post('/api/movements/transfer').send({ itemId, fromLocationId: backId, toLocationId: mainId, quantity: 999 }).expect(400);
    const item = (await shop.get(`/api/items/${itemId}`).expect(200)).body;
    assert.equal(item.on_hand, 17);
    assert.equal(item.stock_value, 42.5);
  });

  test('on-hand always equals the sum of the movement ledger', async () => {
    const item = (await shop.get(`/api/items/${itemId}`).expect(200)).body;
    const ledgerSum = item.movements.reduce((s, m) => s + m.qty_change, 0);
    assert.equal(ledgerSum, item.on_hand);
  });

  test('another shop cannot see or touch this shop\'s data', async () => {
    const other = await newShop('other@example.com', 'Other Shop');
    await other.get(`/api/items/${itemId}`).expect(404);
    await other.post('/api/movements').send({ itemId, locationId: mainId, type: 'receive', quantity: 1 }).expect(404);
    assert.equal((await other.get('/api/items').expect(200)).body.length, 0);
  });

  test('low-stock alert appears at or below the reorder point', async () => {
    await shop.post('/api/movements').send({ itemId, locationId: backId, type: 'sell', quantity: 7 }).expect(201);
    await shop.post('/api/movements').send({ itemId, locationId: mainId, type: 'sell', quantity: 5 }).expect(201); // 5 left = reorder point
    const alerts = (await shop.get('/api/alerts/low-stock').expect(200)).body;
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].sku, 'MUG-01');
    const dash = (await shop.get('/api/dashboard').expect(200)).body;
    assert.equal(dash.lowStockCount, 1);
  });
});

describe('cycle counts', () => {
  let shop, mainId, pen, pad;

  before(async () => {
    shop = await newShop('count@example.com');
    mainId = (await shop.get('/api/locations')).body[0].id;
    pen = (await shop.post('/api/items').send({ sku: 'PEN', name: 'Pen', unitCost: 1 })).body.id;
    pad = (await shop.post('/api/items').send({ sku: 'PAD', name: 'Notepad', unitCost: 4 })).body.id;
    await shop.post('/api/movements').send({ itemId: pen, locationId: mainId, type: 'receive', quantity: 50 });
    await shop.post('/api/movements').send({ itemId: pad, locationId: mainId, type: 'receive', quantity: 10 });
  });

  test('full flow: start, count, submit, approve, and stock is corrected', async () => {
    const { id } = (await shop.post('/api/counts').send({ name: 'Weekly', locationId: mainId }).expect(201)).body;
    let count = (await shop.get(`/api/counts/${id}`).expect(200)).body;
    assert.equal(count.status, 'open');
    assert.equal(count.lines.length, 2);

    // Can't submit until every line is counted.
    await shop.post(`/api/counts/${id}/submit`).expect(400);

    const penLine = count.lines.find((l) => l.sku === 'PEN');
    const padLine = count.lines.find((l) => l.sku === 'PAD');
    await shop.put(`/api/counts/${id}/lines/${penLine.id}`).send({ countedQty: 46 }).expect(200); // 4 missing
    await shop.put(`/api/counts/${id}/lines/${padLine.id}`).send({ countedQty: 10 }).expect(200); // exact

    count = (await shop.get(`/api/counts/${id}`)).body;
    assert.equal(count.summary.accuracyPct, 50);
    assert.equal(count.summary.netVarianceUnits, -4);
    assert.equal(count.summary.netVarianceValue, -4);

    // A sale happens after the snapshot but before approval.
    await shop.post('/api/movements').send({ itemId: pen, locationId: mainId, type: 'sell', quantity: 2 });

    await shop.post(`/api/counts/${id}/approve`).expect(400); // must submit first
    await shop.post(`/api/counts/${id}/submit`).expect(200);
    await shop.put(`/api/counts/${id}/lines/${penLine.id}`).send({ countedQty: 1 }).expect(400); // locked
    const approved = (await shop.post(`/api/counts/${id}/approve`).expect(200)).body;
    assert.equal(approved.adjustedLines, 1);

    // 50 - 2 (sale) - 4 (variance) = 44. The sale was not wiped out by the count.
    const penItem = (await shop.get(`/api/items/${pen}`)).body;
    assert.equal(penItem.on_hand, 44);
    assert.equal(penItem.movements[0].type, 'count');

    const dash = (await shop.get('/api/dashboard')).body;
    assert.equal(dash.accuracy.length, 1);
    assert.equal(dash.accuracy[0].accuracy_pct, 50);
  });

  test('random sample count only includes N items', async () => {
    const { id } = (await shop.post('/api/counts').send({ name: 'Spot check', sampleSize: 1 }).expect(201)).body;
    const count = (await shop.get(`/api/counts/${id}`)).body;
    assert.equal(count.lines.length, 1);
    await shop.post(`/api/counts/${id}/cancel`).expect(200);
    await shop.post(`/api/counts/${id}/cancel`).expect(400);
  });

  test('variance CSV export', async () => {
    const list = (await shop.get('/api/counts')).body;
    const approved = list.find((c) => c.status === 'approved');
    const res = await shop.get(`/api/export/counts/${approved.id}.csv`).expect(200);
    assert.match(res.headers['content-type'], /text\/csv/);
    assert.match(res.text, /^sku,name,location,expected_qty,counted_qty,variance/);
    assert.match(res.text, /PEN,Pen,Main,50,46,-4,1,-4/);
  });
});

describe('CSV import', () => {
  test('creates, updates, sets stock, and reports bad rows', async () => {
    const shop = await newShop('csv@example.com');
    const csv = [
      'sku,name,unit,unit_cost,reorder_point,location,quantity',
      'TEE-S,T-shirt S,each,6,10,Shelf A,25',
      'TEE-M,T-shirt M,each,6,10,Shelf A,3',
      ',Missing SKU,each,1,1,,',
      'TEE-L,T-shirt L,each,6,10,Shelf A,-5',
    ].join('\n');
    const r = (await shop.post('/api/import/items').set('Content-Type', 'text/csv').send(csv).expect(200)).body;
    assert.equal(r.created, 2);
    assert.equal(r.stockSet, 2);
    assert.equal(r.errors.length, 2);
    assert.equal(r.errors[0].row, 4);

    // Re-import updates instead of duplicating, and sets stock to the new quantity.
    const r2 = (await shop.post('/api/import/items').set('Content-Type', 'text/csv')
      .send('sku,name,location,quantity\nTEE-S,T-shirt Small,Shelf A,20').expect(200)).body;
    assert.equal(r2.updated, 1);
    const items = (await shop.get('/api/items')).body;
    assert.equal(items.length, 2);
    const small = items.find((i) => i.sku === 'TEE-S');
    assert.equal(small.name, 'T-shirt Small');
    assert.equal(small.on_hand, 20);

    const exp = await shop.get('/api/export/items.csv').expect(200);
    assert.match(exp.text, /TEE-S,T-shirt Small,each,6,10,Shelf A,20/);
  });
});
