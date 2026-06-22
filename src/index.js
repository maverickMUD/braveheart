require('dotenv').config();
const express = require('express');
const path = require('path');
const { supabase } = require('./db/supabase');
const apiRouter = require('./api');
const scheduler = require('./ingestion/scheduler');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '10mb' }));   // CSV imports can be several MB
app.use(express.static(path.join(__dirname, '..', 'public')));

// Health
app.get('/health', (req, res) => {
  res.json({ status: 'ok', uptime: process.uptime() });
});

// API
app.use('/api', apiRouter);

// Dashboard — serve index.html for any unmatched route (SPA fallback)
// Note: Express 5 requires '/{*path}' instead of '*'
app.get('/{*path}', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Wallace Mazda Intelligence — running on port ${PORT}`);
  scheduler.start();
});

function shutdown() {
  console.log('\n[Server] Shutting down...');
  scheduler.stop();
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
