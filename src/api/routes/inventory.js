/**
 * /api/inventory — live new-car inventory off the dealer site (DealerOn), served
 * from the in-memory cache. Read-only list/stats/match + a manual refresh.
 */

const { Router } = require('express');
const { getInventory, refresh } = require('../../integrations/inventoryCache');
const { matchVehicles } = require('../../lib/inventoryMatch');

const router = Router();

// GET /api/inventory — filterable list
router.get('/', async (req, res) => {
  try {
    const { vehicles, totalCount, fetchedAt } = await getInventory();
    let list = vehicles.slice();
    const { model, body, color, maxPrice, inStock, q, limit } = req.query;
    const low = (s) => String(s ?? '').toLowerCase();
    if (model)    list = list.filter(v => low(v.model).includes(low(model)));
    if (body)     list = list.filter(v => low(v.body_style) === low(body));
    if (color)    list = list.filter(v => `${low(v.ext_color_generic)} ${low(v.ext_color)}`.includes(low(color)));
    if (maxPrice) list = list.filter(v => v.price && v.price <= Number(maxPrice));
    if (inStock === 'true') list = list.filter(v => v.in_stock);
    if (q) { const s = low(q); list = list.filter(v => low(`${v.display_name} ${v.ext_color} ${v.stock_number} ${v.vin}`).includes(s)); }
    const lim = Math.min(500, Math.max(1, parseInt(limit || '200', 10)));
    res.json({ vehicles: list.slice(0, lim), count: list.length, totalCount, fetchedAt });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/inventory/stats — counts by model + freshness
router.get('/stats', async (req, res) => {
  try {
    const { vehicles, totalCount, fetchedAt, error } = await getInventory();
    const byModel = {}; let inStock = 0, inTransit = 0;
    for (const v of vehicles) {
      byModel[v.model] = (byModel[v.model] || 0) + 1;
      if (v.in_stock) inStock++;
      if (v.in_transit) inTransit++;
    }
    res.json({ total: vehicles.length, totalCount, inStock, inTransit, byModel, fetchedAt, error });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/inventory/match?q=...  — rank inventory against a free-text interest
router.get('/match', async (req, res) => {
  try {
    const q = req.query.q || '';
    const { vehicles } = await getInventory();
    const limit = Math.min(20, Math.max(1, parseInt(req.query.limit || '6', 10)));
    res.json({ query: String(q), matches: matchVehicles(vehicles, String(q), { limit }) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/inventory/refresh — force a re-pull from the dealer site
router.post('/refresh', async (req, res) => {
  try {
    const c = await refresh();
    res.json({ ok: true, count: c.vehicles.length, totalCount: c.totalCount, fetchedAt: c.fetchedAt });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

module.exports = router;
