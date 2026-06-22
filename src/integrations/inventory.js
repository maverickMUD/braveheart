/**
 * inventory.js — live new-car inventory from the dealer website (DealerOn).
 *
 * Wallace Mazda of Stuart runs on DealerOn. The SRP is a client-rendered "Cosmos"
 * SPA that loads vehicles from a JSON endpoint:
 *
 *   GET /api/vhcliaa/vehicle-pages/cosmos/srp/vehicles/{dealerId}/{pageId}
 *       ?host={host}&PageSize={n}&PageNumber={n}
 *
 * Each result is a DisplayCards[].VehicleCard object. We normalize the cards we
 * care about and page through Paging.PaginationDataModel.TotalPages.
 *
 * Read-only: this only GETs the dealer's own public inventory feed. No write side.
 * Config is env-overridable so the same client works if the page/dealer id rotates.
 */

'use strict';

const axios = require('axios');

const HOST      = process.env.INVENTORY_DEALER_HOST   || 'www.wallacemazdaofstuart.com';
const DEALER_ID = process.env.INVENTORY_DEALER_ID     || '16568';
const PAGE_ID   = process.env.INVENTORY_NEW_PAGE_ID   || '1180884'; // the "New" SRP page
// The Cosmos SRP endpoint pages via `pn` (page size, server caps at 96) + `pt`
// (1-based page number). Its own Paging.TotalPages is computed for size 24, so we
// derive page count from TotalCount / pn ourselves.
const PAGE_SIZE = Math.min(96, Math.max(12, parseInt(process.env.INVENTORY_PAGE_SIZE || '96', 10)));
const MAX_PAGES = Math.max(1, parseInt(process.env.INVENTORY_MAX_PAGES || '25', 10)); // safety cap

const apiBase = () =>
  `https://${HOST}/api/vhcliaa/vehicle-pages/cosmos/srp/vehicles/${DEALER_ID}/${PAGE_ID}`;

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

function num(v) {
  if (v == null || v === '') return null;
  const n = Number(String(v).replace(/[$,]/g, ''));
  return Number.isFinite(n) ? n : null;
}

// "Mazda CX-90" / "Mazda Mazda CX-90" → "CX-90"
function cleanModel(model, make) {
  let m = String(model ?? '').trim();
  const mk = String(make ?? '').trim();
  if (mk) m = m.replace(new RegExp(`^(${mk}\\s+)+`, 'i'), '');
  return m.trim();
}

function imageUrl(card) {
  const src = card?.VehicleImageModel?.VehiclePhotoSrc;
  if (!src) return null;
  if (/^https?:\/\//i.test(src)) return src;
  return `https://${HOST}${src.startsWith('/') ? '' : '/'}${src}`;
}

/** DealerOn VehicleCard → our normalized record. */
function normalizeVehicle(card) {
  if (!card || !card.VehicleVin) return null;
  const make  = card.VehicleMake ?? 'Mazda';
  const model = cleanModel(card.VehicleModel, make);
  const trim  = card.VehicleRuleAdjustedTrim || card.VehicleTrim || null;
  const year  = num(card.VehicleRuleAdjustedYear) ?? num(card.VehicleYear);
  const msrp  = num(card.VehicleMsrp);
  const inet  = num(card.VehicleInternetPrice);

  return {
    vin:            card.VehicleVin,
    stock_number:   card.VehicleStockNumber ?? null,
    condition:      card.VehicleCondition || (card.VehicleType === 'new' ? 'New' : card.VehicleType) || 'New',
    year,
    make,
    model,                                  // cleaned, e.g. "CX-90"
    model_raw:      card.VehicleModel ?? null,
    trim,
    display_name:   [year, make, model, trim].filter(Boolean).join(' '),
    body_style:     card.VehicleBodyStyle || card.VehicleBodyType || null,
    ext_color:      card.ExteriorColorLabel || null,
    ext_color_generic: card.VehicleGenericColor || null,
    int_color:      card.InteriorColorLabel || null,
    msrp,
    internet_price: inet && inet > 0 ? inet : null,
    price:          (inet && inet > 0) ? inet : msrp, // best available; MSRP when internet price is hidden
    mileage:        card.Mileage || null,             // e.g. "5k mi" (new demo units)
    drivetrain:     card.VehicleDriveTrain || null,
    engine:         card.VehicleEngine || null,
    transmission:   card.VehicleTransmission || null,
    fuel_type:      card.VehicleFuelType || null,
    mpg_city:       num(card.VehicleMpgCity),
    mpg_hwy:        num(card.VehicleMpgHwy),
    in_stock:       card.VehicleInStock === true,
    in_transit:     card.VehicleInTransit === true,
    in_production:  card.VehicleInProduction === true,
    photo_count:    num(card.VehiclePhotoCount) ?? 0,
    image_url:      imageUrl(card),
    vdp_url:        card.VehicleDetailUrl || null,
    features:       Array.isArray(card.Features) ? card.Features.slice(0, 30) : [],
    highlights:     Array.isArray(card?.VehicleHighlightsModel?.Highlights) ? card.VehicleHighlightsModel.Highlights : [],
    dealer_name:    card.DealerName || 'Wallace Mazda',
    city:           card.DealerLocatedAtCity || 'Stuart',
    state:          card.DealerLocatedAtState || 'FL',
    inventory_date: card.VehicleTaggingInventoryDate || null,
  };
}

async function fetchInventoryPage(pageNumber = 1, pageSize = PAGE_SIZE) {
  const { data } = await axios.get(apiBase(), {
    params: { host: HOST, pn: pageSize, pt: pageNumber }, // pn = page size, pt = page number
    headers: { 'User-Agent': UA, Accept: 'application/json', Referer: `https://${HOST}/searchnew.aspx` },
    timeout: 20_000,
  });
  const cards = Array.isArray(data?.DisplayCards) ? data.DisplayCards : [];
  const vehicles = cards
    .filter(c => !c.IsAdCard && c.VehicleCard)
    .map(c => normalizeVehicle(c.VehicleCard))
    .filter(Boolean);
  const pg = data?.Paging?.PaginationDataModel ?? {};
  return {
    vehicles,
    pageNumber,
    totalCount: pg.TotalCount ?? vehicles.length,
  };
}

/** Page through the whole new-car SRP and return one de-duped vehicle array. */
async function fetchAllInventory({ pageSize = PAGE_SIZE } = {}) {
  const first = await fetchInventoryPage(1, pageSize);
  const byVin = new Map(first.vehicles.map(v => [v.vin, v]));
  // Derive page count ourselves — the endpoint's TotalPages is fixed to size 24.
  const total = first.totalCount || first.vehicles.length;
  const totalPages = Math.min(Math.ceil(total / pageSize), MAX_PAGES);

  for (let p = 2; p <= totalPages; p++) {
    const page = await fetchInventoryPage(p, pageSize);
    for (const v of page.vehicles) byVin.set(v.vin, v);
  }

  return {
    vehicles: [...byVin.values()],
    totalCount: total,
    pagesFetched: totalPages,
    fetchedAt: new Date().toISOString(),
  };
}

module.exports = {
  fetchInventoryPage,
  fetchAllInventory,
  normalizeVehicle,
  cleanModel,
  config: { HOST, DEALER_ID, PAGE_ID, PAGE_SIZE },
};
