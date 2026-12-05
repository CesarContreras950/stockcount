// Small helpers shared by every page.

// Calls our JSON API. Throws an Error with the server's message when the response isn't OK.
async function api(path, { method = 'GET', body, raw } = {}) {
  const opts = { method, headers: {} };
  if (raw !== undefined) {           // raw text body (used for CSV import)
    opts.headers['Content-Type'] = 'text/csv';
    opts.body = raw;
  } else if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch('/api' + path, opts);
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.startsWith('/auth/')) {
    location.href = '/'; // session expired: back to the login page
  }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// Escapes text before putting it into HTML. ALWAYS use this for data from the server,
// otherwise an item named "<script>…" could run code in the page (an XSS attack).
function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function toast(message, isError = false) {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.className = 'show' + (isError ? ' error' : '');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (el.className = ''), 3000);
}

// Reads a <form> into a plain object: { fieldName: value }.
const formData = (form) => Object.fromEntries(new FormData(form).entries());

const money = (n) => Number(n || 0).toLocaleString(undefined, { style: 'currency', currency: 'USD' });
const num = (n) => Number(n || 0).toLocaleString();
const signed = (n) => (n > 0 ? '+' : '') + num(n);
