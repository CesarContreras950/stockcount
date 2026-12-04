// Entry point: `npm start` runs this file.
const { createApp } = require('./app');

const PORT = Number(process.env.PORT) || 3000;
const app = createApp();

// Remove expired login sessions once an hour.
setInterval(() => app.locals.db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now()), 60 * 60 * 1000).unref();

app.listen(PORT, () => console.log(`StockCount running at http://localhost:${PORT}`));
