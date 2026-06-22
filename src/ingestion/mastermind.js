/**
 * mastermind.js — Automotive Mastermind CSV ingestion
 *
 * Handles BOTH Mastermind export layouts and unifies them into `equity_prospects`:
 *   1. Loyalty / equity list  — has BPS, Current + Replacement vehicle, payments,
 *      Contract End Date, Showroom Link.  (e.g. ST04182_Mastermind-Loyalty-data)
 *   2. Private Incentives list — has a title/total preamble, Sold By, Private
 *      Incentive Model/Amount, Start/Expiration date, Redemption Code.
 *
 * Features:
 *   • Auto-detects which layout a file is.
 *   • Robust CSV parse (BOM, quoted fields, embedded commas/newlines, CRLF).
 *   • Dedupe + MERGE: a customer on both lists becomes one row (list_type 'both'),
 *     keeping the loyalty signals (BPS/equity) AND the incentive (code/amount).
 *   • Scores + segments + initialises cadence on import (via ai/equityScore).
 *
 * Public API:
 *   detectListType(csv)            → 'loyalty' | 'incentive' | null
 *   parseMastermindCSV(csv)        → { listType, rows: [unifiedProspect] }
 *   importMastermind(csv, opts)    → { listType, count, inserted, updated, merged, skipped }
 */

'use strict';

const { supabase } = require('../db/supabase');
const { scoreProspect } = require('../ai/equityScore');

// ─── CSV primitives ───────────────────────────────────────────────────────────

function splitCSVRows(text) {
  const rows = [];
  let cur = '', inQuote = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (inQuote && text[i + 1] === '"') { cur += '"'; i++; }
      else inQuote = !inQuote;
    } else if (ch === '\n' && !inQuote) {
      rows.push(cur); cur = '';
    } else if (ch === '\r') {
      /* drop CR */
    } else cur += ch;
  }
  if (cur.length) rows.push(cur);
  return rows;
}

function parseCSVLine(line) {
  const cells = [];
  let cur = '', inQuote = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuote && line[i + 1] === '"') { cur += '"'; i++; }
      else inQuote = !inQuote;
    } else if (ch === ',' && !inQuote) {
      cells.push(cur); cur = '';
    } else cur += ch;
  }
  cells.push(cur);
  return cells;
}

// ─── Field helpers ──────────────────────────────────────────────────────────────

const clean   = (s) => (s == null ? '' : String(s).trim());
const num      = (s) => {
  const n = Number(clean(s).replace(/[$,]/g, ''));
  return Number.isFinite(n) && clean(s) !== '' ? n : null;
};
const intOrNull = (s) => {
  const n = parseInt(clean(s), 10);
  return Number.isFinite(n) ? n : null;
};
const digits   = (s) => clean(s).replace(/\D/g, '');
const phone    = (s) => { const d = digits(s); return d.length >= 10 ? clean(s) : null; };

/** M/D/YYYY (or already-ISO) → 'YYYY-MM-DD' (date only), else null. */
function parseDate(s) {
  const v = clean(s);
  if (!v) return null;
  const mdy = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (mdy) return `${mdy[3]}-${mdy[1].padStart(2, '0')}-${mdy[2].padStart(2, '0')}`;
  const d = new Date(v);
  return isNaN(d.getTime()) ? null : d.toISOString().split('T')[0];
}

/** Build the normalized dedupe key: lastname|firstname|(email or mobile or home). */
function dedupeKey(p) {
  const id = (p.email || p.phone_mobile || p.phone_home || '').toLowerCase().replace(/\s/g, '');
  return [clean(p.last_name).toLowerCase(), clean(p.first_name).toLowerCase(), id]
    .filter(Boolean).join('|');
}

// Spanish-outreach heuristic — the more-Hispanic sub-markets of the Treasure Coast.
const SPANISH_CITIES = ['port st lucie', 'port saint lucie', 'fort pierce', 'ft pierce', 'okeechobee'];
function spanishCandidate(city) {
  return SPANISH_CITIES.includes(clean(city).toLowerCase());
}

// ─── Layout detection ───────────────────────────────────────────────────────────

function headerRowIndex(rows) {
  return rows.findIndex(r => /^first name$/i.test(clean(parseCSVLine(r)[0])));
}

function detectListType(csv) {
  const text = csv.replace(/^﻿/, '');
  const rows = splitCSVRows(text);
  const hi = headerRowIndex(rows);
  if (hi === -1) return null;
  const headers = parseCSVLine(rows[hi]).map(h => clean(h).toLowerCase());
  if (headers.includes('bps') || headers.some(h => h.startsWith('replacement vehicle'))) return 'loyalty';
  if (headers.includes('redemption code') || headers.some(h => h.startsWith('private incentive'))) return 'incentive';
  return null;
}

// ─── Row mappers ────────────────────────────────────────────────────────────────

function mapLoyaltyRow(get, raw) {
  const current_payment     = num(get('current monthly payment'));
  const replacement_payment = num(get('replacement vehicle monthly'));
  const assignee            = clean(get('assignee'));
  const p = {
    list_type: 'loyalty',
    first_name: clean(get('first name')),
    last_name:  clean(get('last name')),
    email:      clean(get('email address')) || null,
    phone_home: phone(get('home phone')),
    phone_mobile: phone(get('mobile phone')),
    city:  clean(get('city')) || null,
    state: clean(get('state')) || null,
    zip:   clean(get('zip code')) || null,
    mastermind_assignee: assignee || null,
    current_year:  intOrNull(get('current vehicle year')),
    current_make:  clean(get('current vehicle make')) || null,
    current_model: clean(get('current vehicle model')) || null,
    current_trim:  clean(get('current vehicle trim')) || null,
    current_vin:   clean(get('current vehicle vin')) || null,
    current_payment,
    target_year:  intOrNull(get('replacement vehicle year')),
    target_make:  clean(get('replacement vehicle make')) || null,
    target_model: clean(get('replacement vehicle model')) || null,
    target_trim:  clean(get('replacement vehicle trim')) || null,
    target_vin:   clean(get('replacement vehicle vin')) || null,
    replacement_payment,
    bps:        intOrNull(get('bps')),
    deal_type:  clean(get('deal type')) || null,
    deal_status: clean(get('deal status')) || null,
    contract_end_date: parseDate(get('contract end date')),
    incentive_amount: num(get('private incentive dollars')),
    showroom_link: clean(get('showroom link')) || null,
    raw_json: raw,
  };
  p.payment_delta = (current_payment != null && replacement_payment != null)
    ? Number((replacement_payment - current_payment).toFixed(2)) : null;
  return p;
}

function mapIncentiveRow(get, raw) {
  const assignee = clean(get('assignee'));
  const p = {
    list_type: 'incentive',
    first_name: clean(get('first name')),
    last_name:  clean(get('last name')),
    email:      clean(get('e-mail')) || clean(get('email')) || null,
    phone_home: phone(get('phone - home')),
    phone_mobile: phone(get('phone - mobile')),
    mastermind_assignee: assignee || null,
    sold_by: clean(get('sold by')) || null,
    current_year:  intOrNull(get('current model year')),
    current_model: clean(get('current model')) || null,
    current_trim:  clean(get('current trim')) || null,
    current_vin:   clean(get('vin')) || null,
    current_make:  'Mazda',
    target_year:  intOrNull(get('private incentive model year')),
    target_model: clean(get('private incentive model')) || null,
    target_make:  'Mazda',
    deal_type:  clean(get('deal type')) || null,
    incentive_amount: num(get('private incentive amount')),
    incentive_start_date: parseDate(get('start date')),
    incentive_expiration: parseDate(get('expiration date')),
    redemption_code: clean(get('redemption code')) || null,
    raw_json: raw,
  };
  return p;
}

// ─── Parse ──────────────────────────────────────────────────────────────────────

function parseMastermindCSV(csv) {
  const text = csv.replace(/^﻿/, '');
  const listType = detectListType(text);
  if (!listType) return { listType: null, rows: [] };

  const allRows = splitCSVRows(text);
  const hi = headerRowIndex(allRows);
  const headers = parseCSVLine(allRows[hi]).map(h => clean(h).toLowerCase());

  const rows = [];
  for (let i = hi + 1; i < allRows.length; i++) {
    const cells = parseCSVLine(allRows[i]);
    if (cells.every(c => !clean(c))) continue;                 // blank line
    if (/^total$/i.test(clean(cells.find(c => clean(c)) ?? ''))) continue; // trailing total row
    const obj = {};
    headers.forEach((h, idx) => { obj[h] = cells[idx]; });
    const raw = {};
    headers.forEach((h, idx) => { if (h) raw[h] = clean(cells[idx]); });
    const get = (name) => obj[name];

    const p = listType === 'loyalty' ? mapLoyaltyRow(get, raw) : mapIncentiveRow(get, raw);
    if (!clean(p.first_name) && !clean(p.last_name) && !p.email && !p.phone_mobile && !p.phone_home) continue;

    p.full_name = [p.first_name, p.last_name].filter(Boolean).join(' ') || null;
    p.is_orphan = /orphan/i.test(p.mastermind_assignee ?? '');
    p.spanish_candidate = spanishCandidate(p.city);
    p.dedupe_key = dedupeKey(p);
    rows.push(p);
  }

  return { listType, rows };
}

// ─── Merge (loyalty + incentive into one prospect) ───────────────────────────────

const COALESCE_FIELDS = [
  'email', 'phone_home', 'phone_mobile', 'city', 'state', 'zip',
  'current_year', 'current_make', 'current_model', 'current_trim', 'current_vin', 'current_payment',
  'target_year', 'target_make', 'target_model', 'target_trim', 'target_vin', 'replacement_payment', 'payment_delta',
  'bps', 'deal_type', 'deal_status', 'contract_end_date',
  'incentive_amount', 'incentive_start_date', 'incentive_expiration', 'redemption_code',
  'showroom_link', 'sold_by', 'mastermind_assignee', 'full_name', 'first_name', 'last_name',
];

/** Merge an incoming parsed row into an existing DB row, preferring existing non-null. */
function mergeInto(existing, incoming) {
  const out = { ...existing };
  for (const f of COALESCE_FIELDS) {
    if (out[f] == null || out[f] === '') out[f] = incoming[f] ?? out[f];
  }
  // list_type widens to 'both' when the two lists meet
  if (existing.list_type && incoming.list_type && existing.list_type !== incoming.list_type) {
    out.list_type = 'both';
  }
  // is_orphan: stays orphan only if BOTH say orphan / unassigned (any real assignee wins)
  out.is_orphan = !!(existing.is_orphan && incoming.is_orphan);
  out.spanish_candidate = existing.spanish_candidate || incoming.spanish_candidate;
  return out;
}

// ─── Import (preview or commit) ──────────────────────────────────────────────────

async function importMastermind(csv, { preview = false, sourceFile = null } = {}) {
  const { listType, rows } = parseMastermindCSV(csv);
  if (!listType) return { listType: null, error: 'Unrecognized file — not a Mastermind loyalty or incentive export.', count: 0 };
  if (rows.length === 0) return { listType, count: 0, error: 'No prospect rows found.' };

  if (preview) {
    return {
      listType,
      preview: true,
      count: rows.length,
      orphans: rows.filter(r => r.is_orphan).length,
      withIncentive: rows.filter(r => r.incentive_amount).length,
      sample: rows.slice(0, 5).map(r => ({
        full_name: r.full_name,
        current: [r.current_year, r.current_model].filter(Boolean).join(' '),
        target:  [r.target_year, r.target_model].filter(Boolean).join(' '),
        bps: r.bps,
        incentive: r.incentive_amount ? `$${r.incentive_amount}` : null,
        expires: r.incentive_expiration,
        assignee: r.mastermind_assignee,
      })),
    };
  }

  const now = new Date();
  let inserted = 0, updated = 0, merged = 0, skipped = 0;
  let firstError = null;

  for (const incoming of rows) {
    if (sourceFile) incoming.source_file = sourceFile;

    // Look up existing by dedupe_key
    const { data: existing } = await supabase
      .from('equity_prospects')
      .select('*')
      .eq('dedupe_key', incoming.dedupe_key)
      .maybeSingle();

    let record;
    let isMerge = false;
    if (existing) {
      record = mergeInto(existing, incoming);
      isMerge = existing.list_type !== record.list_type; // crossed lists
    } else {
      record = { ...incoming, status: 'new', cadence_step: 0, next_touch_at: now.toISOString() };
    }

    // (Re)score + segment + tier
    const scored = scoreProspect(record, now);
    record.priority_score = scored.priority_score;
    record.priority_tier  = scored.priority_tier;
    record.segment        = scored.segment;
    record.payment_delta  = scored.payment_delta ?? record.payment_delta ?? null;
    record.updated_at     = now.toISOString();

    const { error } = await supabase
      .from('equity_prospects')
      .upsert(record, { onConflict: 'dedupe_key', ignoreDuplicates: false });

    if (error) {
      if (!firstError) firstError = error.message;
      console.error(`[Mastermind] upsert failed for ${incoming.full_name}:`, error.message);
      skipped++;
    } else if (existing) {
      updated++;
      if (isMerge) merged++;
    } else {
      inserted++;
    }
  }

  console.log(`[Mastermind] ${listType} import — ${rows.length} parsed, ${inserted} new, ${updated} updated (${merged} cross-list merges), ${skipped} skipped`);
  return { listType, count: rows.length, inserted, updated, merged, skipped, error: firstError ?? undefined };
}

module.exports = { detectListType, parseMastermindCSV, importMastermind, dedupeKey };
