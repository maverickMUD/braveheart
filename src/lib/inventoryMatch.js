/**
 * inventoryMatch.js — pure logic to match a customer's interest to live inventory.
 *
 * No I/O. Two pieces:
 *   parseInterest(text)              → { models, bodies, colors, priceMax, year }
 *   matchVehicles(vehicles, interest)→ scored, sorted [{ ...vehicle, _score, _why }]
 *
 * Used by the inventory API (/match) and the GM CTA drafter, so the CTA references a
 * REAL in-stock vehicle (or the closest few) instead of inventing one.
 */

'use strict';

// Mazda model lexicon — alias patterns → canonical model substring used in inventory.
// Trailing `s?\b` so plurals match too ("CX-90s", "Miatas"). Order = most specific
// first (CX-50 before CX-5); the digit boundary keeps CX-5 from matching "CX-50".
const MODEL_ALIASES = [
  { canon: 'CX-90', re: /\bcx[\s-]?90s?\b/i },
  { canon: 'CX-70', re: /\bcx[\s-]?70s?\b/i },
  { canon: 'CX-50', re: /\bcx[\s-]?50s?\b/i },
  { canon: 'CX-5',  re: /\bcx[\s-]?5s?\b/i },
  { canon: 'CX-30', re: /\bcx[\s-]?30s?\b/i },
  { canon: 'Mazda3 Hatchback', re: /\bmazda\s?3\b.*\b(hatch|hatchback|hb)\b|\b(hatch|hatchback)\b.*\bmazda\s?3\b/i },
  { canon: 'Mazda3 Sedan', re: /\bmazda\s?3s?\b|\bm3\b/i },
  { canon: 'MX-5 Miata RF', re: /\b(mx[\s-]?5|miata)s?\b.*\brf\b|\brf\b.*\bmiatas?\b/i },
  { canon: 'MX-5 Miata', re: /\b(mx[\s-]?5|miatas?)\b/i },
];

const BODY_KEYWORDS = [
  { body: 'SUV', re: /\b(suv|crossover|cuv)\b/i },
  { body: 'Sedan', re: /\b(sedan|car)\b/i },
  { body: 'Hatchback', re: /\b(hatch|hatchback)\b/i },
  { body: 'Convertible', re: /\b(convertible|roadster|drop[\s-]?top)\b/i },
];

const COLOR_KEYWORDS = ['red','blue','black','white','gray','grey','silver','green','brown','beige','gold','copper','maroon'];

// Powertrain cues → the model-name token they map to in inventory. PHEV first.
const POWERTRAIN = [
  { key: 'Plug-In Hybrid', re: /\b(phev|plug[\s-]?in|plugin)\b/i },
  { key: 'Hybrid',         re: /\bhybrid\b/i },
];

// Only read a number as a price when a real money cue is attached ($, k, or an
// "under/around/budget…" word). This keeps model numbers like "CX-90" out of price.
function parsePrice(t) {
  const cands = [];
  const push = (raw) => {
    if (raw == null) return;
    const s = String(raw).toLowerCase().replace(/[,\s$]/g, '');
    let n = /k$/.test(s) ? Math.round(parseFloat(s) * 1000) : parseInt(s, 10);
    if (!Number.isFinite(n)) return;
    if (n < 1000) n *= 1000;
    cands.push(n);
  };
  for (const m of t.matchAll(/\$\s?(\d[\d,]*\.?\d*\s?k?)/gi)) push(m[1]);
  for (const m of t.matchAll(/(?:under|below|around|about|up\s?to|upto|max(?:imum)?|budget|less than|no more than|<)\s*\$?\s?(\d[\d,]*\s?k?)/gi)) push(m[1]);
  for (const m of t.matchAll(/\b(\d{2,3}\s?k)\b/gi)) push(m[1]);
  return cands.filter(n => n >= 10000 && n <= 200000);
}

function parseInterest(text) {
  const t = String(text ?? '').toLowerCase();
  const out = { models: [], bodies: [], colors: [], powertrain: [], priceMax: null, year: null };
  if (!t.trim()) return out;

  // models — first matching alias wins per family (ordered most-specific first)
  for (const { canon, re } of MODEL_ALIASES) {
    if (re.test(t) && !out.models.includes(canon)) {
      // don't add the generic "Mazda3 Sedan" if a Hatchback already matched, etc.
      const fam = canon.split(' ')[0];
      if (!out.models.some(m => m.split(' ')[0] === fam)) out.models.push(canon);
    }
  }
  for (const { body, re } of BODY_KEYWORDS) if (re.test(t) && !out.bodies.includes(body)) out.bodies.push(body);
  for (const c of COLOR_KEYWORDS) if (new RegExp(`\\b${c}\\b`, 'i').test(t)) out.colors.push(c === 'grey' ? 'gray' : c);

  // powertrain — PHEV before plain Hybrid so "plug-in" doesn't double-match
  for (const { key, re } of POWERTRAIN) {
    if (re.test(t) && !out.powertrain.length) out.powertrain.push(key);
  }

  const prices = parsePrice(t);
  if (prices.length) out.priceMax = Math.max(...prices);
  const yearMatch = t.match(/\b(20\d{2})\b/);
  if (yearMatch) out.year = Number(yearMatch[1]);

  return out;
}

/** Score one vehicle against a parsed interest. Returns { score, why[] }. */
function scoreVehicle(v, interest) {
  let score = 0;
  const why = [];
  const model = String(v.model ?? '');
  const fam = model.split(' ')[0];

  if (interest.models?.length) {
    const exact = interest.models.includes(model);
    const family = interest.models.some(m => m.split(' ')[0] === fam);
    if (exact)       { score += 100; why.push(`model ${model}`); }
    else if (family) { score += 70;  why.push(`${fam} family`); }
  }
  if (interest.bodies?.length && v.body_style && interest.bodies.includes(v.body_style)) {
    score += 30; why.push(`${v.body_style}`);
  }
  if (interest.colors?.length) {
    const vc = `${v.ext_color_generic ?? ''} ${v.ext_color ?? ''}`.toLowerCase();
    const hit = interest.colors.find(c => vc.includes(c));
    if (hit) { score += 20; why.push(`${hit}`); }
  }
  if (interest.powertrain?.length) {
    const ml = model.toLowerCase();
    for (const p of interest.powertrain) {
      if (p === 'Plug-In Hybrid' && /plug-in/i.test(ml)) { score += 45; why.push('plug-in hybrid'); }
      else if (p === 'Hybrid' && /hybrid/i.test(ml))     { score += 40; why.push('hybrid'); }
    }
  }
  if (interest.priceMax && v.price) {
    if (v.price <= interest.priceMax) { score += 25; why.push(`within budget`); }
    else { score -= Math.min(30, Math.round((v.price - interest.priceMax) / 1000)); }
  }
  if (interest.year && v.year === interest.year) { score += 15; why.push(`${v.year}`); }

  // Prefer something the customer can actually drive today.
  if (v.in_stock) score += 10;
  else if (v.in_transit) score += 3;

  return { score, why };
}

/**
 * Rank inventory against an interest (string or pre-parsed object).
 * Returns top `limit` vehicles with _score/_why, best first. When the interest is
 * empty, returns [] (caller decides whether to fall back to featured stock).
 */
function matchVehicles(vehicles, interest, { limit = 5, minScore = 30 } = {}) {
  const parsed = typeof interest === 'string' ? parseInterest(interest) : (interest ?? {});
  const hasSignal = (parsed.models?.length || parsed.bodies?.length || parsed.colors?.length ||
                     parsed.powertrain?.length || parsed.priceMax || parsed.year);
  if (!hasSignal) return [];

  return (vehicles ?? [])
    .map(v => { const { score, why } = scoreVehicle(v, parsed); return { ...v, _score: score, _why: why }; })
    .filter(v => v._score >= minScore)
    .sort((a, b) => b._score - a._score || (a.price ?? 1e9) - (b.price ?? 1e9))
    .slice(0, limit);
}

module.exports = { parseInterest, matchVehicles, scoreVehicle, MODEL_ALIASES };
