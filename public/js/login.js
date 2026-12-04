// Login / sign-up page logic.
const loginPanel = document.getElementById('login-panel');
const signupPanel = document.getElementById('signup-panel');

document.getElementById('show-signup').onclick = (e) => { e.preventDefault(); loginPanel.hidden = true; signupPanel.hidden = false; };
document.getElementById('show-login').onclick = (e) => { e.preventDefault(); signupPanel.hidden = true; loginPanel.hidden = false; };

async function submit(form, path) {
  try {
    await api(path, { method: 'POST', body: formData(form) });
    location.href = '/app.html';
  } catch (err) {
    toast(err.message, true);
  }
}

document.getElementById('login-form').onsubmit = (e) => { e.preventDefault(); submit(e.target, '/auth/login'); };
document.getElementById('signup-form').onsubmit = (e) => { e.preventDefault(); submit(e.target, '/auth/signup'); };

// Already logged in? Skip straight to the app.
api('/auth/me').then(() => (location.href = '/app.html')).catch(() => {});
