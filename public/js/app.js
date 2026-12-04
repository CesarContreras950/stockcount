// StockCount single-page app.
// The URL hash (#/items, #/counts/3, ...) decides which "view" function draws the page.
// Each view fetches data from the API, builds HTML, and wires up event handlers.

const view = document.getElementById('view');
let chart; // the dashboard Chart.js instance, destroyed before redrawing

const TYPE_LABELS = {
  receive: 'Received', sell: 'Sold', adjust: 'Adjusted', transfer_in: 'Transfer in', transfer_out: 'Transfer out', count: 'Cycle count',
};

// ---------- Router ----------
const routes = [
  [/^#\/dashboard$/, dashboardView],
  [/^#\/items$/, itemsView],
  [/^#\/items\/(\d+)$/, itemDetailView],
  [/^#\/locations$/, locationsView],
  [/^#\/counts$/, countsView],
  [/^#\/counts\/(\d+)$/, countDetailView],
  [/^#\/activity$/, activityView],
  [/^#\/import$/, importView],
];

async function router() {
  const hash = location.hash || '#/dashboard';
  for (const [pattern, fn] of routes) {
    const match = hash.match(pattern);
    if (!match) continue;
    // Highlight the current section in the sidebar.
    const section = hash.split('/')[1];
    document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === section));
    try {
      await fn(...match.slice(1));
    } catch (err) {
      view.innerHTML = `<div class="panel"><p class="neg">${esc(err.message)}</p></div>`;
    }
    refreshLowBadge();
    return;
  }
  location.hash = '#/dashboard';
}

async function refreshLowBadge() {
  const low = await api('/alerts/low-stock').catch(() => []);
  const badge = document.getElementById('low-badge');
  badge.hidden = low.length === 0;
  badge.textContent = low.length;
}

// Runs an API action, shows a toast, then redraws the current view.
async function act(promise, successMessage) {
  try {
    await promise;
    if (successMessage) toast(successMessage);
    await router();
  } catch (err) {
    toast(err.message, true);
  }
}

const locationOptions = (locations, selected) =>
  locations.map((l) => `<option value="${l.id}" ${l.id === selected ? 'selected' : ''}>${esc(l.name)}</option>`).join('');

// ---------- Dashboard ----------
async function dashboardView() {
  const d = await api('/dashboard');
  view.innerHTML = `
    <h1>Dashboard</h1>
    <div class="stats">
      <div class="stat"><div class="label">Stock value</div><div class="value">${money(d.stockValue)}</div></div>
      <div class="stat"><div class="label">Active items</div><div class="value">${num(d.itemCount)}</div></div>
      <div class="stat"><div class="label">Units on hand</div><div class="value">${num(d.totalUnits)}</div></div>
      <div class="stat"><div class="label">Low stock</div><div class="value ${d.lowStockCount ? 'neg' : ''}">${num(d.lowStockCount)}</div></div>
      <div class="stat"><div class="label">Counts in progress</div><div class="value">${num(d.openCounts)}</div></div>
    </div>
    <div class="grid-2">
      <div class="panel">
        <h2>Count accuracy</h2>
        ${d.accuracy.length ? '<canvas id="accuracy-chart" height="220"></canvas>' : '<p class="empty">Approve your first cycle count to see accuracy over time.</p>'}
      </div>
      <div class="panel">
        <h2>Low stock</h2>
        ${d.lowStock.length ? `<table>
          <tr><th>Item</th><th class="num">On hand</th><th class="num">Reorder at</th></tr>
          ${d.lowStock.map((i) => `<tr><td><a href="#/items/${i.id}">${esc(i.name)}</a> <span class="muted">${esc(i.sku)}</span></td>
            <td class="num neg">${num(i.on_hand)}</td><td class="num">${num(i.reorder_point)}</td></tr>`).join('')}
        </table>` : '<p class="empty">Nothing is running low. 🎉</p>'}
      </div>
    </div>
    <div class="panel">
      <h2>Recent activity</h2>
      ${movementTable(d.recent)}
    </div>`;

  if (d.accuracy.length) {
    if (chart) chart.destroy();
    chart = new Chart(document.getElementById('accuracy-chart'), {
      type: 'line',
      data: {
        labels: d.accuracy.map((c) => c.name),
        datasets: [{ label: 'Accuracy %', data: d.accuracy.map((c) => c.accuracy_pct), borderColor: '#2f6fed', backgroundColor: 'rgba(47,111,237,.12)', fill: true, tension: .3 }],
      },
      options: { scales: { y: { min: 0, max: 100, ticks: { callback: (v) => v + '%' } } }, plugins: { legend: { display: false } } },
    });
  }
}

function movementTable(rows) {
  if (!rows.length) return '<p class="empty">No stock movements yet.</p>';
  return `<table>
    <tr><th>When</th><th>Item</th><th>Location</th><th>Type</th><th class="num">Change</th></tr>
    ${rows.map((m) => `<tr>
      <td class="muted">${esc(m.created_at)}</td><td>${esc(m.item)}</td><td>${esc(m.location)}</td>
      <td>${TYPE_LABELS[m.type] || esc(m.type)}${m.note ? ` <span class="muted">· ${esc(m.note)}</span>` : ''}</td>
      <td class="num ${m.qty_change < 0 ? 'neg' : 'pos'}">${signed(m.qty_change)}</td></tr>`).join('')}
  </table>`;
}

// ---------- Items ----------
async function itemsView() {
  const q = itemsView.q || '';
  const lowOnly = itemsView.low || false;
  const items = await api(`/items?q=${encodeURIComponent(q)}${lowOnly ? '&low=1' : ''}`);
  view.innerHTML = `
    <h1>Items</h1>
    <div class="panel">
      <h2>Add an item</h2>
      <form class="inline" id="add-item">
        <label>SKU <input name="sku" required maxlength="64"></label>
        <label>Name <input name="name" required maxlength="200"></label>
        <label>Unit <input name="unit" value="each" maxlength="20" style="width:6rem"></label>
        <label>Unit cost ($) <input name="unitCost" type="number" min="0" step="0.01" value="0" style="width:7rem"></label>
        <label>Reorder at <input name="reorderPoint" type="number" min="0" value="0" style="width:6rem"></label>
        <button>Add item</button>
      </form>
    </div>
    <div class="panel">
      <div class="toolbar">
        <form class="inline" id="search">
          <input name="q" placeholder="Search SKU or name" value="${esc(q)}">
          <label style="flex-direction:row;align-items:center;gap:.35rem"><input type="checkbox" name="low" ${lowOnly ? 'checked' : ''}> Low stock only</label>
          <button class="secondary">Search</button>
        </form>
        <span class="muted">${items.length} item(s)</span>
      </div>
      ${items.length ? `<table>
        <tr><th>SKU</th><th>Name</th><th class="num">On hand</th><th class="num">Reorder at</th><th class="num">Unit cost</th><th class="num">Value</th><th></th></tr>
        ${items.map((i) => `<tr>
          <td>${esc(i.sku)}</td><td><a href="#/items/${i.id}">${esc(i.name)}</a></td>
          <td class="num">${num(i.on_hand)} <span class="muted">${esc(i.unit)}</span></td><td class="num">${num(i.reorder_point)}</td>
          <td class="num">${money(i.unit_cost)}</td><td class="num">${money(i.stock_value)}</td>
          <td>${i.is_low ? '<span class="pill low">Low</span>' : ''}</td></tr>`).join('')}
      </table>` : '<p class="empty">No items yet. Add one above or import a CSV.</p>'}
    </div>`;

  document.getElementById('add-item').onsubmit = (e) => {
    e.preventDefault();
    act(api('/items', { method: 'POST', body: formData(e.target) }), 'Item added');
  };
  document.getElementById('search').onsubmit = (e) => {
    e.preventDefault();
    itemsView.q = e.target.q.value;
    itemsView.low = e.target.low.checked;
    router();
  };
}

async function itemDetailView(id) {
  const [item, locations] = await Promise.all([api(`/items/${id}`), api('/locations')]);
  view.innerHTML = `
    <p><a href="#/items">← All items</a></p>
    <h1>${esc(item.name)} <span class="muted">${esc(item.sku)}</span> ${item.is_low ? '<span class="pill low">Low stock</span>' : ''}</h1>
    <div class="stats">
      <div class="stat"><div class="label">On hand</div><div class="value">${num(item.on_hand)} <small class="muted">${esc(item.unit)}</small></div></div>
      <div class="stat"><div class="label">Stock value</div><div class="value">${money(item.stock_value)}</div></div>
      <div class="stat"><div class="label">Reorder at</div><div class="value">${num(item.reorder_point)}</div></div>
    </div>
    <div class="grid-2">
      <div class="panel">
        <h2>Record a movement</h2>
        <form class="inline" id="move">
          <label>Type <select name="type"><option value="receive">Receive</option><option value="sell">Sell</option><option value="adjust">Adjust (+/-)</option></select></label>
          <label>Location <select name="locationId">${locationOptions(locations)}</select></label>
          <label>Quantity <input name="quantity" type="number" required class="qty"></label>
          <label>Note <input name="note" maxlength="500"></label>
          <button>Save</button>
        </form>
        <h2 style="margin-top:1.25rem">Transfer</h2>
        <form class="inline" id="transfer">
          <label>From <select name="fromLocationId">${locationOptions(locations)}</select></label>
          <label>To <select name="toLocationId">${locationOptions(locations, locations[1]?.id)}</select></label>
          <label>Quantity <input name="quantity" type="number" min="1" required class="qty"></label>
          <button>Transfer</button>
        </form>
      </div>
      <div class="panel">
        <h2>Stock by location</h2>
        <table>${item.locations.map((l) => `<tr><td>${esc(l.name)}</td><td class="num">${num(l.quantity)}</td></tr>`).join('')}</table>
      </div>
    </div>
    <div class="panel">
      <h2>Edit item</h2>
      <form class="inline" id="edit">
        <label>SKU <input name="sku" value="${esc(item.sku)}" required></label>
        <label>Name <input name="name" value="${esc(item.name)}" required></label>
        <label>Unit <input name="unit" value="${esc(item.unit)}" style="width:6rem"></label>
        <label>Unit cost ($) <input name="unitCost" type="number" min="0" step="0.01" value="${item.unit_cost}" style="width:7rem"></label>
        <label>Reorder at <input name="reorderPoint" type="number" min="0" value="${item.reorder_point}" style="width:6rem"></label>
        <button>Save changes</button>
        <button type="button" class="secondary" id="archive">${item.archived ? 'Restore' : 'Archive'}</button>
      </form>
    </div>
    <div class="panel">
      <h2>History</h2>
      ${movementTable(item.movements.map((m) => ({ ...m, item: item.name })))}
    </div>`;

  document.getElementById('move').onsubmit = (e) => {
    e.preventDefault();
    act(api('/movements', { method: 'POST', body: { ...formData(e.target), itemId: Number(id) } }), 'Saved');
  };
  document.getElementById('transfer').onsubmit = (e) => {
    e.preventDefault();
    act(api('/movements/transfer', { method: 'POST', body: { ...formData(e.target), itemId: Number(id) } }), 'Transferred');
  };
  document.getElementById('edit').onsubmit = (e) => {
    e.preventDefault();
    act(api(`/items/${id}`, { method: 'PATCH', body: formData(e.target) }), 'Item updated');
  };
  document.getElementById('archive').onclick = () =>
    act(api(`/items/${id}`, { method: 'PATCH', body: { archived: !item.archived } }), item.archived ? 'Item restored' : 'Item archived');
}

// ---------- Locations ----------
async function locationsView() {
  const locations = await api('/locations');
  view.innerHTML = `
    <h1>Locations</h1>
    <div class="panel">
      <form class="inline" id="add-loc">
        <label>New location <input name="name" required maxlength="100" placeholder="e.g. Back room, Shelf A3"></label>
        <button>Add</button>
      </form>
    </div>
    <div class="panel">
      <table>
        <tr><th>Name</th><th class="num">Items stocked</th><th class="num">Units</th><th></th></tr>
        ${locations.map((l) => `<tr>
          <td>${esc(l.name)}</td><td class="num">${num(l.item_count)}</td><td class="num">${num(l.total_units)}</td>
          <td class="num"><button class="secondary" data-rename="${l.id}">Rename</button> <button class="secondary" data-delete="${l.id}">Delete</button></td></tr>`).join('')}
      </table>
    </div>`;

  document.getElementById('add-loc').onsubmit = (e) => {
    e.preventDefault();
    act(api('/locations', { method: 'POST', body: formData(e.target) }), 'Location added');
  };
  view.querySelectorAll('[data-rename]').forEach((b) => (b.onclick = () => {
    const name = prompt('New name for this location:');
    if (name) act(api(`/locations/${b.dataset.rename}`, { method: 'PATCH', body: { name } }), 'Renamed');
  }));
  view.querySelectorAll('[data-delete]').forEach((b) => (b.onclick = () => {
    if (confirm('Delete this location?')) act(api(`/locations/${b.dataset.delete}`, { method: 'DELETE' }), 'Deleted');
  }));
}

// ---------- Cycle counts ----------
async function countsView() {
  const [counts, locations] = await Promise.all([api('/counts'), api('/locations')]);
  const today = new Date().toISOString().slice(0, 10);
  view.innerHTML = `
    <h1>Cycle counts</h1>
    <div class="panel">
      <h2>Start a count</h2>
      <p class="muted">Count one location, or a random sample of items, instead of shutting down for a full stocktake.</p>
      <form class="inline" id="start">
        <label>Name <input name="name" required value="Count ${today}"></label>
        <label>Location <select name="locationId"><option value="">All locations</option>${locationOptions(locations)}</select></label>
        <label>Random sample (items) <input name="sampleSize" type="number" min="1" placeholder="all" class="qty"></label>
        <button>Start count</button>
      </form>
    </div>
    <div class="panel">
      ${counts.length ? `<table>
        <tr><th>Count</th><th>Location</th><th>Status</th><th class="num">Progress</th><th class="num">Accuracy</th><th>Started</th></tr>
        ${counts.map((c) => `<tr>
          <td><a href="#/counts/${c.id}">${esc(c.name)}</a></td><td>${esc(c.location_name || 'All')}</td>
          <td><span class="pill ${c.status}">${c.status}</span></td>
          <td class="num">${c.counted_lines}/${c.total_lines}</td>
          <td class="num">${c.counted_lines ? Math.round((100 * c.accurate_lines) / c.counted_lines) + '%' : '-'}</td>
          <td class="muted">${esc(c.created_at)}</td></tr>`).join('')}
      </table>` : '<p class="empty">No counts yet.</p>'}
    </div>`;

  document.getElementById('start').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const { id } = await api('/counts', { method: 'POST', body: formData(e.target) });
      location.hash = `#/counts/${id}`;
    } catch (err) { toast(err.message, true); }
  };
}

async function countDetailView(id) {
  const c = await api(`/counts/${id}`);
  const s = c.summary;
  const editable = c.status === 'open';
  view.innerHTML = `
    <p><a href="#/counts">← All counts</a></p>
    <div class="toolbar">
      <h1 style="margin:0">${esc(c.name)} <span class="pill ${c.status}">${c.status}</span></h1>
      <div>
        ${editable ? '<button id="submit">Submit for review</button>' : ''}
        ${c.status === 'submitted' ? '<button id="approve">Approve and adjust stock</button> <button class="secondary" id="reopen">Reopen</button>' : ''}
        ${['open', 'submitted'].includes(c.status) ? '<button class="secondary" id="cancel">Cancel</button>' : ''}
        <a class="btn secondary" href="/api/export/counts/${c.id}.csv">Export CSV</a>
      </div>
    </div>
    <p class="muted">${esc(c.location_name || 'All locations')} · started ${esc(c.created_at)} by ${esc(c.created_by_name || 'unknown')}${c.approved_at ? ` · approved ${esc(c.approved_at)}` : ''}</p>
    <div class="stats">
      <div class="stat"><div class="label">Counted</div><div class="value">${s.countedLines}/${s.totalLines}</div></div>
      <div class="stat"><div class="label">Accuracy</div><div class="value">${s.accuracyPct ?? '-'}${s.accuracyPct !== null ? '%' : ''}</div></div>
      <div class="stat"><div class="label">Net variance</div><div class="value ${s.netVarianceUnits < 0 ? 'neg' : ''}">${signed(s.netVarianceUnits)} units</div></div>
      <div class="stat"><div class="label">Net value</div><div class="value ${s.netVarianceValue < 0 ? 'neg' : ''}">${money(s.netVarianceValue)}</div></div>
      <div class="stat"><div class="label">Total $ off (abs)</div><div class="value">${money(s.absVarianceValue)}</div></div>
    </div>
    <div class="panel">
      ${editable ? '<p class="muted">Type what you physically count. Each box saves when you leave it. The expected column is hidden on purpose, so you count what is really there.</p>' : ''}
      <table>
        <tr><th>SKU</th><th>Item</th><th>Location</th>${editable ? '' : '<th class="num">Expected</th>'}<th class="num">Counted</th>${editable ? '' : '<th class="num">Variance</th><th class="num">Value</th>'}</tr>
        ${c.lines.map((l) => `<tr>
          <td>${esc(l.sku)}</td><td>${esc(l.name)}</td><td>${esc(l.location)}</td>
          ${editable
            ? `<td class="num"><input class="qty" type="number" min="0" data-line="${l.id}" value="${l.counted_qty ?? ''}"></td>`
            : `<td class="num">${num(l.expected_qty)}</td><td class="num">${l.counted_qty ?? '-'}</td>
               <td class="num ${l.variance < 0 ? 'neg' : l.variance > 0 ? 'pos' : ''}">${l.variance === null ? '-' : signed(l.variance)}</td>
               <td class="num">${l.variance_value === null ? '-' : money(l.variance_value)}</td>`}
        </tr>`).join('')}
      </table>
    </div>`;

  // Blind counting: while the count is open, counters don't see the expected quantity.
  view.querySelectorAll('[data-line]').forEach((input) => (input.onchange = async () => {
    try {
      await api(`/counts/${id}/lines/${input.dataset.line}`, { method: 'PUT', body: { countedQty: input.value } });
      input.style.borderColor = 'var(--good)';
    } catch (err) { toast(err.message, true); input.style.borderColor = 'var(--bad)'; }
  }));
  const on = (elId, fn) => { const el = document.getElementById(elId); if (el) el.onclick = fn; };
  on('submit', () => act(api(`/counts/${id}/submit`, { method: 'POST' }), 'Submitted. Review the variances below.'));
  on('reopen', () => act(api(`/counts/${id}/reopen`, { method: 'POST' }), 'Reopened for recounting'));
  on('approve', () => {
    if (confirm('Approve this count? Stock will be adjusted to match what was counted.')) {
      act(api(`/counts/${id}/approve`, { method: 'POST' }).then((r) => toast(`Approved. ${r.adjustedLines} line(s) adjusted.`)));
    }
  });
  on('cancel', () => { if (confirm('Cancel this count?')) act(api(`/counts/${id}/cancel`, { method: 'POST' }), 'Count cancelled'); });
}

// ---------- Activity ----------
async function activityView() {
  const rows = await api('/movements?limit=200');
  view.innerHTML = `<h1>Activity</h1><div class="panel">${movementTable(rows)}</div>`;
}

// ---------- Import / export ----------
async function importView() {
  view.innerHTML = `
    <h1>Import / Export</h1>
    <div class="panel">
      <h2>Import items from CSV</h2>
      <p class="muted">Columns: <code>sku,name,unit,unit_cost,reorder_point,location,quantity</code>. Only <code>sku</code> and <code>name</code> are required.
      Existing SKUs are updated. If you fill in <code>quantity</code>, stock in that location is set to exactly that number, and the change is logged.</p>
      <form class="inline" id="import">
        <input type="file" name="file" accept=".csv,text/csv" required>
        <button>Import</button>
      </form>
      <div id="import-result"></div>
    </div>
    <div class="panel">
      <h2>Export</h2>
      <a class="btn secondary" href="/api/export/items.csv">Download stock CSV</a>
      <p class="muted">Variance reports can be exported from each cycle count's page.</p>
    </div>`;

  document.getElementById('import').onsubmit = async (e) => {
    e.preventDefault();
    const file = e.target.file.files[0];
    try {
      const r = await api('/import/items', { method: 'POST', raw: await file.text() });
      document.getElementById('import-result').innerHTML = `
        <p class="pos">Created ${r.created}, updated ${r.updated}, stock set for ${r.stockSet} row(s).</p>
        ${r.errors.length ? `<p class="neg">${r.errors.length} row(s) skipped:</p><ul>${r.errors.map((x) => `<li>Row ${x.row}: ${esc(x.message)}</li>`).join('')}</ul>` : ''}`;
      refreshLowBadge();
    } catch (err) { toast(err.message, true); }
  };
}

// ---------- Start up ----------
document.getElementById('logout').onclick = async (e) => {
  e.preventDefault();
  await api('/auth/logout', { method: 'POST' });
  location.href = '/';
};

api('/auth/me').then((me) => {
  document.getElementById('who').textContent = `${me.name} · ${me.account_name}`;
  window.addEventListener('hashchange', router);
  router();
}).catch(() => (location.href = '/'));
