/**
 * Sheets API routes
 *
 * GET /api/sheets/wag          — all 4 WAG sheets (parallel fetch)
 * GET /api/sheets/wag/:key     — one WAG sheet by key (upReport | soldLog | salesReport | orderForm)
 * GET /api/sheets/:id          — any spreadsheet by Drive file ID (optional ?gid=)
 */

'use strict';

const { Router } = require('express');
const { fetchAllWAGSheets, readWAGSheet, readSheet } = require('../../integrations/sheets');
const { fetchWAGHistory } = require('../../integrations/sheets-history');

const router = Router();

// GET /api/sheets/wag/history — 12-month aggregated Mazda data from Drive search
router.get('/wag/history', async (req, res) => {
  const months = Math.min(parseInt(req.query.months ?? '12', 10), 24);
  try {
    const data = await fetchWAGHistory(months);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/sheets/wag — fetch all current-month WAG sheets
router.get('/wag', async (req, res) => {
  try {
    const sheets = await fetchAllWAGSheets();
    res.json(sheets);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/sheets/wag/:key — fetch one WAG sheet by key
router.get('/wag/:key', async (req, res) => {
  try {
    const data = await readWAGSheet(req.params.key);
    res.json(data);
  } catch (err) {
    const status = err.message.includes('Unknown WAG sheet key') ? 404 : 500;
    res.status(status).json({ error: err.message });
  }
});

// GET /api/sheets/:id — read any spreadsheet by Drive file ID
router.get('/:id', async (req, res) => {
  const gid = req.query.gid ? Number(req.query.gid) : null;
  try {
    const data = await readSheet(req.params.id, gid);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
