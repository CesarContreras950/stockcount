# 📦 StockCount

**Lightweight inventory and cycle-count app for small shops and warehouses.**

StockCount lets a small business track what is on its shelves, catch shrinkage and mistakes with
**cycle counts** (counting a small slice of stock often instead of one big stocktake a year), and get
warned before an item runs out.

Built with Node.js, Express 5, SQLite (better-sqlite3), and vanilla HTML/CSS/JavaScript, with Chart.js for charts.

---

## Features

| Feature | What it does |
| --- | --- |
| **Shop accounts** | Sign up creates a shop and an owner login. Every query is scoped to the shop, so shops never see each other's data. |
| **Items and locations** | SKU, name, unit, unit cost, reorder point. Stock is tracked per location ("Front shelf", "Back room"). |
| **Stock movements ledger** | Receive, sell, adjust, and transfer. Every change is written to a `movements` table, so the on-hand number can always be explained. |
| **Cycle counts** | Count one location or a random sample of N items. Counting is *blind* (counters don't see the expected number). Submit, review the variance report, then approve to correct stock. |
| **Variance report** | Expected vs counted, variance in units and dollars, accuracy %, and CSV export. |
| **Low-stock alerts** | Items at or below their reorder point show on the dashboard and as a badge in the menu. |
| **CSV import/export** | Bulk-load or update items and stock levels. Export stock and count reports. |
| **Dashboard** | Stock value, units, low-stock count, counts in progress, an accuracy-over-time chart, and recent activity. |

## Quick start

```bash
git clone https://github.com/CesarContreras950/stockcount.git
cd stockcount
npm install
npm run seed     # optional: creates a demo shop
npm start        # http://localhost:3000
```

Demo login (after `npm run seed`): **demo@stockcount.test** / **demo1234**

| Command | What it does |
| --- | --- |
| `npm start` | Start the server on port 3000 (`PORT=4000 npm start` to change it) |
| `npm run dev` | Start with auto-restart when you edit a file |
| `npm test` | Run the API tests (uses an in-memory database) |
| `npm run seed` | Create or reset the demo shop |

Environment variables: `PORT` (default 3000), `DB_PATH` (default `data/stockcount.db`), `NODE_ENV=production` (sends the login cookie only over HTTPS).

## Project structure

```
stockcount/
├── server/
│   ├── index.js            # starts the HTTP server
│   ├── app.js              # builds the Express app (routes, static files, error handler)
│   ├── db.js               # opens SQLite and creates the tables
│   ├── lib/
│   │   ├── auth.js         # password hashing, sessions, login middleware
│   │   ├── errors.js       # HttpError + input validation helpers
│   │   └── stock.js        # the ONLY code that changes stock (writes the ledger)
│   └── routes/
│       ├── auth.js         # /api/auth/*
│       ├── items.js        # /api/items
│       ├── locations.js    # /api/locations
│       ├── movements.js    # /api/movements
│       ├── counts.js       # /api/counts (cycle counts + variance report)
│       └── reports.js      # /api/dashboard, alerts, CSV import/export
├── public/                 # front end (served as static files)
│   ├── index.html          # login / sign-up page
│   ├── app.html            # the app shell
│   ├── css/app.css
│   └── js/
│       ├── api.js          # fetch wrapper, HTML escaping, formatting helpers
│       ├── login.js
│       └── app.js          # hash router + one function per screen
├── scripts/seed.js         # demo data
├── test/api.test.js        # API tests (node:test + supertest)
├── docs/
│   ├── WALKTHROUGH.md      # step-by-step explanation of how the code works
│   └── sample-items.csv    # example import file
└── data/                   # SQLite database lives here (git-ignored)
```

## Database

```
accounts ─┬─< users ─< sessions
          ├─< locations ─┐
          ├─< items ─────┼─< stock_levels   (item × location → quantity)
          ├─< movements  ┘                   (ledger of every change)
          └─< cycle_counts ─< cycle_count_lines (expected snapshot + counted)
```

The key rule: **`stock_levels` is only changed by `server/lib/stock.js`, and always together with a
`movements` row in the same transaction.** That keeps on-hand quantities and history in sync (a test checks this).

## API reference

All endpoints return JSON and, except `/api/auth/*` and `/api/health`, need a logged-in session cookie.

| Method | Path | Body / query | Notes |
| --- | --- | --- | --- |
| POST | `/api/auth/signup` | `shopName, name, email, password` | Creates shop + user, logs in |
| POST | `/api/auth/login` | `email, password` | |
| POST | `/api/auth/logout` | | |
| GET | `/api/auth/me` | | Current user and shop |
| GET/POST | `/api/locations` | `name` | |
| PATCH/DELETE | `/api/locations/:id` | `name` | Delete only when empty |
| GET | `/api/items` | `?q=&low=1&archived=1` | Includes `on_hand`, `stock_value`, `is_low` |
| POST | `/api/items` | `sku, name, unit?, unitCost?, reorderPoint?` | |
| GET/PATCH | `/api/items/:id` | any item field, `archived` | GET includes per-location stock and history |
| POST | `/api/movements` | `itemId, locationId, type (receive/sell/adjust), quantity, note?` | |
| POST | `/api/movements/transfer` | `itemId, fromLocationId, toLocationId, quantity` | Atomic |
| GET | `/api/movements` | `?limit=50` | Recent activity |
| GET/POST | `/api/counts` | `name, locationId?, sampleSize?` | Start a count |
| GET | `/api/counts/:id` | | Lines + variance summary |
| PUT | `/api/counts/:id/lines/:lineId` | `countedQty` | Only while open |
| POST | `/api/counts/:id/submit` \| `reopen` \| `approve` \| `cancel` | | Status changes |
| GET | `/api/dashboard` | | |
| GET | `/api/alerts/low-stock` | | |
| GET | `/api/export/items.csv`, `/api/export/counts/:id.csv` | | CSV downloads |
| POST | `/api/import/items` | raw CSV, `Content-Type: text/csv` | Returns `{created, updated, stockSet, errors}` |

## Security notes

- Passwords are hashed with bcrypt. Login errors don't reveal whether an email exists.
- Sessions use a random 256-bit token in an `httpOnly`, `SameSite=Strict` cookie (blocks CSRF and JS access).
- Every query filters by the user's `account_id`, and tests check one shop can't read or change another's data.
- All SQL uses prepared statements (`?` / `@name` placeholders), so no SQL injection.
- The front end escapes all server data with `esc()` before inserting HTML (prevents XSS).

## Roadmap

- [ ] Stripe subscriptions (free tier, then paid per location)
- [ ] Multiple users per shop with roles (owner, counter)
- [ ] Barcode scanning on phones for counts
- [ ] Email or SMS low-stock alerts
- [ ] Suggested counts (ABC analysis: count high-value items more often)
- [ ] Postgres option and Docker deploy
- [ ] Rate limiting on login

## License

All rights reserved © Cesar Contreras.
