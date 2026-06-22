/**
 * inventoryCache.js — in-memory cache over the DealerOn inventory feed.
 *
 * The whole new-car lot is only ~200 vehicles and fetches in ~3s, so we keep one
 * shared snapshot in process and refresh it on a TTL (and on demand). This lets the
 * inventory API and the GM CTA author read inventory instantly without hammering the
 * dealer site, and with NO database dependency (Supabase persistence is additive).
 *
 * On a refresh error we serve the last good snapshot rather than throwing.
 */

'use strict';

const { fetchAllInventory } = require('./inventory');

const TTL_MS = Math.max(1, parseInt(process.env.INVENTORY_CACHE_TTL_MINUTES || '30', 10)) * 60_000;

let cache = { vehicles: [], totalCount: 0, fetchedAt: 0, error: null };
let inflight = null;

async function refresh() {
  if (inflight) return inflight;
  inflight = (async () => {
    const r = await fetchAllInventory();
    cache = { vehicles: r.vehicles, totalCount: r.totalCount, fetchedAt: Date.now(), error: null };
    console.log(`[Inventory] Refreshed: ${r.vehicles.length}/${r.totalCount} vehicles (${r.pagesFetched} pages).`);
    return cache;
  })().catch(err => {
    cache.error = err.message;
    console.error('[Inventory] Refresh failed:', err.message);
    if (!cache.vehicles.length) throw err; // nothing to serve — propagate
    return cache;                          // serve stale snapshot
  }).finally(() => { inflight = null; });
  return inflight;
}

/** Get the current snapshot, refreshing if empty/stale (or forced). */
async function getInventory({ force = false } = {}) {
  const stale = Date.now() - cache.fetchedAt > TTL_MS;
  if (force || !cache.vehicles.length || stale) {
    try { await refresh(); } catch { /* getInventory still returns whatever we have */ }
  }
  return cache;
}

/** Synchronous peek — never triggers a fetch. */
function peek() { return cache; }

module.exports = { getInventory, refresh, peek, TTL_MS };
