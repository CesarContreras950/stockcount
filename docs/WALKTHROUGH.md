# StockCount code walkthrough

This guide explains, step by step, what each part of the code does and why it is written that way.
Read it with the code open beside it.

---

## Step 1: Run it on your computer

```bash
cd stockcount
npm install        # downloads express, better-sqlite3, bcryptjs, csv-parse, csv-stringify, chart.js
npm run seed       # creates a demo shop "Corner Coffee Co."
npm start
```

Open http://localhost:3000 and log in as `demo@stockcount.test` / `demo1234`.

Try this tour:
1. **Dashboard**: stock value, low-stock list, and the accuracy chart (from 5 demo counts).
2. **Items → House blend beans**: record a *Sell* of 2 from *Front shelf*. Watch on-hand and History change.
3. **Cycle counts → Start count** with Location = *Front shelf*. Type numbers into the boxes, press
   *Submit for review*, look at the variance columns, then *Approve*. Go back to the item and see the
   `Cycle count` line in its history.
4. **Import / Export**: import `docs/sample-items.csv`.

Run the tests any time with `npm test`.

---

## Step 2: How a request travels through the server

`server/index.js` → `createApp()` in `server/app.js`:

```js
app.use(express.json({ limit: '100kb' }));   // 1. turn the JSON body into req.body
app.use(loadUser(db));                       // 2. read the login cookie, set req.user
app.use('/api/auth', authRoutes(db));        // 3. login/signup routes (no login needed)
app.use('/api', requireAuth);                // 4. every route BELOW this line needs a login
app.use('/api/items', itemRoutes(db));       // 5. the feature routes
...
app.use((err, _req, res, _next) => { ... }); // 6. error handler turns errors into JSON
```

Express runs middleware **in order**. Because `requireAuth` sits before the item routes, you can
never reach `/api/items` without being logged in, and you don't have to remember to check in every route.

**Why `createApp()` is separate from `index.js`:** the tests call `createApp({ db: openDb(':memory:') })`
to get an app with a throwaway in-memory database, without starting a real server.

**Errors:** routes simply `throw new HttpError(404, 'Item not found')`. Express 5 catches thrown
errors (even in `async` functions) and sends them to the error handler, which replies
`{ "error": "Item not found" }` with status 404. Unknown errors become a 500 with a generic message,
so internal details never leak to the browser.

---

## Step 3: The database (`server/db.js`)

We use **better-sqlite3**. Unlike the `sqlite3` package in your music player, it is *synchronous*:

```js
// sqlite3 (callbacks)
db.get('SELECT * FROM items WHERE id = ?', [id], (err, row) => { ... });

// better-sqlite3 (returns directly)
const row = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
```

That makes route code shorter, and it is very fast because SQLite runs inside the Node process.

Two pragmas matter:
- `foreign_keys = ON`: SQLite ignores `REFERENCES` unless you turn this on. With it, deleting an
  account automatically deletes (`ON DELETE CASCADE`) its users, items, and so on.
- `journal_mode = WAL`: readers don't block while something is writing.

### Multi-tenancy (one app, many shops)

Every business table has an `account_id`. Every query includes `WHERE account_id = ?` with
`req.user.account_id`. That is how one database safely serves many paying shops. The test
*"another shop cannot see or touch this shop's data"* proves it.

---

## Step 4: Login and sessions (`server/lib/auth.js`)

1. **Sign up** stores `bcrypt.hashSync(password, 10)`, never the real password. bcrypt is slow on
   purpose so stolen hashes are hard to crack.
2. **Log in** creates a random token: `crypto.randomBytes(32).toString('hex')`, saves it in the
   `sessions` table with an expiry date, and sends it as a cookie:

   ```js
   res.cookie('sc_session', token, { httpOnly: true, sameSite: 'strict', secure: isProduction });
   ```
   - `httpOnly`: JavaScript in the page can't read it, so an XSS bug can't steal it.
   - `sameSite: 'strict'`: the browser won't send it from other websites, which blocks CSRF attacks.
3. On every request, `loadUser` looks the token up and sets `req.user`.
4. **Log out** deletes the session row, so the token stops working immediately.

---

## Step 5: The stock ledger (`server/lib/stock.js`)

This is the heart of the app. **Only this file changes stock**, and it always does two things together:

```js
upsertLevel.run(itemId, locationId, qtyChange);          // change the current quantity
insertMovement.run({ ..., type, qtyChange, note });     // write the history line
```

`upsertLevel` uses SQLite's "insert or update":

```sql
INSERT INTO stock_levels (item_id, location_id, quantity) VALUES (?, ?, ?)
ON CONFLICT (item_id, location_id) DO UPDATE SET quantity = quantity + excluded.quantity
```

So the first time an item goes into a location, a row is created; after that it is added to.

### Transactions

```js
const transfer = db.transaction(({ ... }) => {
  applyChange({ ... locationId: from, qtyChange: -quantity });  // take out
  applyChange({ ... locationId: to,   qtyChange: +quantity });  // put in
});
```

`db.transaction(fn)` wraps `fn` so that **if anything throws, every change inside is undone**.
If the "take out" fails because there isn't enough stock, the "put in" never happens, so stock is
never created from nothing.

---

## Step 6: Cycle counts (`server/routes/counts.js`)

A count moves through states: `open → submitted → approved` (or `cancelled`).

**Starting a count** takes a *snapshot*: for each item and location in scope we save
`expected_qty` = what the system says right now.

- `locationId` given: every active item in that location, even ones the system thinks are at 0
  (that's how you find stock that "shouldn't" be there).
- `sampleSize` given: `ORDER BY RANDOM() LIMIT ?` picks N random items. Counting a few random items
  every week is what makes it a *cycle* count.

**Blind counting:** while the count is open, the page hides the expected column so people type what
they really see instead of copying the system number.

**Approving** is the clever part:

```js
// adjustment = counted - expected (snapshot), added to the CURRENT quantity
stock.applyChange({ type: 'count', qtyChange: line.variance, allowNegative: true, ... });
```

Example: snapshot says 50 pens. You count 46 (variance -4). Before approval, 2 pens are sold (now 48).
Approval applies -4, giving **44**. If we had just set stock to 46, the sale would be lost.
The test *"full flow"* checks exactly this case.

**Accuracy %** = lines where counted = expected ÷ counted lines. The dashboard charts it for the last 12 approved counts.

---

## Step 7: CSV import (`server/routes/reports.js`)

The browser reads the file with `await file.text()` and sends the text with `Content-Type: text/csv`.
The server parses it with `csv-parse`:

```js
records = parse(req.body, { columns: (h) => h.map((c) => c.trim().toLowerCase()), skip_empty_lines: true, trim: true, bom: true });
```

- `columns`: use the header row as keys, so each row becomes `{ sku: 'MUG-WHT', name: '...' }`.
- `bom: true`: removes the invisible character Excel puts at the start of CSV files.

Each row runs in **its own transaction**, so one bad row is skipped and reported (`Row 4: sku is required`)
while the good rows are saved. When `quantity` is given, the code computes the difference from the
current stock and records an `adjust` movement, so even imports appear in the history.

---

## Step 8: The front end (`public/js/app.js`)

It is a tiny single-page app with **no framework**:

```js
const routes = [
  [/^#\/items$/, itemsView],
  [/^#\/items\/(\d+)$/, itemDetailView],   // (\d+) captures the id
  ...
];
window.addEventListener('hashchange', router);
```

When the URL hash changes (`#/items/3`), `router()` finds the matching pattern and calls the view
function with the captured id: `itemDetailView('3')`. Each view:
1. fetches data with `api('/items/3')`,
2. builds HTML with template strings,
3. attaches handlers (`form.onsubmit = ...`).

**Always use `esc()` for server data in HTML:**

```js
`<td>${esc(item.name)}</td>`   // ✅ safe
`<td>${item.name}</td>`        // ❌ an item named <img onerror=...> would run code
```

The `act()` helper runs an API call, shows a toast, and redraws the screen, so most buttons are one line.

---

## Step 9: Tests (`test/api.test.js`)

```bash
npm test
```

Uses Node's built-in test runner (`node:test`) and **supertest**, which sends fake HTTP requests to the
app. `request.agent(app)` remembers cookies like a browser, so one agent stays logged in.
There are 13 tests covering auth, shop isolation, movements, transfers, low stock, the full count flow,
sample counts, CSV export, and CSV import.

---

## Step 10: Ideas to practice on next

Each of these is a good, self-contained exercise:

1. **Rate-limit login**: store failed attempts per IP in a `Map` and return 429 after 5 tries in 15 minutes.
2. **Show local times**: the database stores UTC (`datetime('now')`). Convert in the browser with
   `new Date(value + 'Z').toLocaleString()`.
3. **Reorder suggestions**: on the low-stock list, suggest `reorder_point * 2 - on_hand` units to buy.
4. **Stripe billing**: add a `plan` column to `accounts` and use Stripe Checkout + a webhook to set it.
5. **Deploy**: Render or Railway can run `npm start` with a persistent disk for `data/`.
