/**
 * sheets.js — Google Sheets integration
 *
 * WAG spreadsheets:
 *   1. WAG Up Report        — group-wide customer traffic matrix (group performance pivot)
 *   2. WAG Sold Log         — individual deal records (one row per deal)
 *   3. WAG Sales Report     — two tabs:
 *        • salesReportGross   (first tab)  — dealer PVR / gross financial summary
 *        • salesReport        (gid=16831848) — weekly deal tracker vs monthly objectives
 *   4. Ordering Form Mazda  — inventory/ordering by Mazda model
 *
 * Extracts Mazda-specific metrics for each sheet automatically.
 */

'use strict';

const { google } = require('googleapis');

function getOAuthClient() {
  const client = new google.auth.OAuth2(
    process.env.GMAIL_CLIENT_ID,
    process.env.GMAIL_CLIENT_SECRET,
    process.env.GMAIL_REDIRECT_URI
  );
  client.setCredentials({ refresh_token: process.env.GMAIL_REFRESH_TOKEN });
  return client;
}

function getSheets() {
  return google.sheets({ version: 'v4', auth: getOAuthClient() });
}

// ─── WAG Sheet Registry ───────────────────────────────────────────────────────

const SALES_REPORT_ID = process.env.SHEET_SALES_REPORT_ID ?? '1ux3ZygDIMO7W8tLepEjVDrPk_QSF5omU2LHuLdAIsa4';

const WAG_SHEETS = [
  {
    key:   'upReport',
    id:    process.env.SHEET_UP_REPORT_ID ?? '1z1aqot9XE1IglvVXGNCrd119ePAy06c-jtecD2mRnUU',
    gid:   1511666940,
    label: 'WAG Up Report',
    icon:  '📋',
    desc:  'Group-wide traffic & sales by dealership',
  },
  {
    key:   'soldLog',
    id:    process.env.SHEET_SOLD_LOG_ID  ?? '1Qhrmf0YdnCqFbSqNgkL8ySXQsF3YxkqdLEqDElbp3kY',
    gid:   null,
    label: 'WAG Sold Log',
    icon:  '🤝',
    desc:  'Individual deal records for the month',
  },
  {
    key:   'salesReportGross',
    id:    SALES_REPORT_ID,
    gid:   null,           // first tab = financial/PVR summary
    label: 'Sales Report — Gross',
    icon:  '💰',
    desc:  'Dealer PVR, gross profit, and pender summary',
  },
  {
    key:   'salesReport',
    id:    SALES_REPORT_ID,
    gid:   16831848,       // weekly deal tracker tab
    label: 'Sales Report — Weekly',
    icon:  '📅',
    desc:  'Daily deal tracker vs monthly objectives',
  },
  {
    key:   'orderForm',
    id:    process.env.SHEET_ORDER_FORM_ID ?? '1CqU-2RDoDRj0DbxutD-FKM0-1uMRxOIusHo6mIgZddg',
    gid:   null,
    label: 'Ordering Form Mazda',
    icon:  '🚗',
    desc:  'Mazda inventory status and ordering needs by model',
  },
];

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function resolveSheetName(spreadsheetId, gid) {
  const sheets = getSheets();
  const meta = await sheets.spreadsheets.get({
    spreadsheetId,
    fields: 'properties.title,sheets.properties',
  });

  const allSheets = meta.data.sheets ?? [];
  const docTitle  = meta.data.properties?.title ?? '';
  const allNames  = allSheets.map(s => s.properties.title);

  if (gid == null) {
    return { docTitle, sheetName: allNames[0] ?? 'Sheet1', allNames };
  }

  const match = allSheets.find(s => s.properties.sheetId === gid);
  return {
    docTitle,
    sheetName: match?.properties.title ?? allNames[0] ?? 'Sheet1',
    allNames,
  };
}

async function readSheetTab(spreadsheetId, sheetName, maxRows = 2000) {
  const sheets = getSheets();

  const res = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `'${sheetName}'`,
    valueRenderOption: 'UNFORMATTED_VALUE',
    dateTimeRenderOption: 'FORMATTED_STRING',
  });

  const values = res.data.values ?? [];
  if (values.length === 0) return { headers: [], rows: [], rawValues: [] };

  // rawValues = ALL rows including the header row (row 0)
  const rawValues = values.slice(0, maxRows + 1);

  const headers = rawValues[0].map(h => String(h ?? '').trim());
  const dataRows = rawValues.slice(1);

  const rows = dataRows.map(row => {
    const obj = {};
    headers.forEach((h, i) => {
      obj[h] = row[i] != null ? row[i] : null;
    });
    return obj;
  });

  return { headers, rows, rawValues };
}

// ─── Mazda Extractors ─────────────────────────────────────────────────────────

/**
 * WAG Up Report — group performance pivot table.
 * Finds the "Mazda" column and extracts New/Used/Total metrics.
 */
function extractMazdaFromUpReport(rawValues) {
  if (!rawValues?.length) return null;

  // Find the dealer-header row that contains "Mazda"
  let mazdaColIdx = -1;
  let headerRowIdx = -1;

  for (let r = 0; r < Math.min(rawValues.length, 20); r++) {
    const row = rawValues[r];
    const idx = row.findIndex(c => /^mazda$/i.test(String(c ?? '').trim()));
    if (idx !== -1) {
      mazdaColIdx = idx;
      headerRowIdx = r;
      break;
    }
  }

  if (mazdaColIdx === -1) return null;

  // Grab all dealer names for group context
  const dealerRow   = rawValues[headerRowIdx];
  const totalColIdx = dealerRow.findIndex(c => /^total$/i.test(String(c ?? '').trim()));

  // Determine label area boundary.
  // The dealer header row has empty cells for the label columns, then dealer names.
  // firstDealerColIdx = index of first non-empty cell = where dealer data starts.
  // We only scan columns BEFORE this index for metric/section labels in data rows.
  const firstDealerColIdx = dealerRow.findIndex(c => c != null && String(c ?? '').trim() !== '');
  const labelBoundary = firstDealerColIdx > 0 ? firstDealerColIdx : Math.min(mazdaColIdx, 4);

  const data = {
    internetUps: null, phoneUps: null,
    new:   { ups: null, sold: null, closing: null, pace: null, prevYear: null, prevYearPct: null },
    used:  { ups: null, sold: null, closing: null, pace: null, prevYear: null, prevYearPct: null },
    total: { ups: null, sold: null, closing: null, pace: null, prevYear: null, prevYearPct: null },
    sellingDays: null, daysPassed: null,
    group: { newSold: null, usedSold: null, totalSold: null, totalPace: null },
    mazdaColIdx, headerRowIdx,
  };

  let section = null;

  for (let r = headerRowIdx + 1; r < rawValues.length; r++) {
    const row       = rawValues[r];
    const mazdaVal  = row[mazdaColIdx];
    const groupVal  = totalColIdx !== -1 ? row[totalColIdx] : null;

    // Labels: only scan the label-area columns (before dealer data starts)
    const leftCells = row.slice(0, labelBoundary).map(c => String(c ?? '').trim());

    // Section detection (handles merged-cell cases where section label + metric label are on same row)
    const sectionWord = leftCells.find(c => /^(new|used|total)$/i.test(c) || /^used\s/i.test(c));
    if (sectionWord) {
      section = /^new$/i.test(sectionWord)  ? 'new'
              : /^used/i.test(sectionWord)   ? 'used'
              : /^total$/i.test(sectionWord) ? 'total'
              : section;
    }

    // Metric = rightmost non-empty label
    const metric = [...leftCells].reverse().find(c => c !== '') ?? '';
    const m = metric.toLowerCase().trim();

    if (/internet.?ups/i.test(m))      data.internetUps = mazdaVal;
    else if (/phone.?ups/i.test(m))    data.phoneUps    = mazdaVal;
    else if (m === 'ups'     && section) data[section].ups     = mazdaVal;
    else if (m === 'sold'    && section) {
      data[section].sold = mazdaVal;
      if (section === 'new'   && groupVal != null) data.group.newSold   = groupVal;
      if (section === 'used'  && groupVal != null) data.group.usedSold  = groupVal;
      if (section === 'total' && groupVal != null) data.group.totalSold = groupVal;
    }
    else if (m === 'closing' && section) data[section].closing = mazdaVal;
    else if (m === 'pace'    && section) {
      data[section].pace = mazdaVal;
      if (section === 'total' && groupVal != null) data.group.totalPace = groupVal;
    }
    else if (/prev.?year/i.test(m) && section) {
      // PrevYear cells often contain two values: units and % on same row in adjacent cells
      data[section].prevYear = mazdaVal;
      const nextVal = row[mazdaColIdx + 1];
      if (nextVal != null) data[section].prevYearPct = nextVal;
    }
    else if (/selling.?days/i.test(m))  data.sellingDays = mazdaVal;
    else if (/days.?passed/i.test(m))   data.daysPassed  = mazdaVal;
  }

  return data;
}

/**
 * WAG Sales Report — financial/gross tab.
 * Structure: Row 1 = column headers (starting col B), rows 2–14 = one dealer per row.
 * Finds the "Mazda" row and returns a flat object of { header: value }.
 */
function extractMazdaFromSalesGross(rawValues) {
  if (!rawValues?.length) return null;

  // Header row: find the row that has recognizable column labels (N/C PVR, Pace, Gross…)
  let headerRowIdx = rawValues.findIndex(row =>
    row.some(c => /n\/c.?pvr|new.?gross|used.?gross/i.test(String(c ?? '')))
  );
  if (headerRowIdx === -1) headerRowIdx = 0;

  const headerRow = rawValues[headerRowIdx];

  // Find Mazda row (case-insensitive)
  const mazdaRow = rawValues.find(row =>
    /^mazda$/i.test(String(row[0] ?? '').trim())
  );
  if (!mazdaRow) return null;

  const result = {};
  headerRow.forEach((h, i) => {
    const key = String(h ?? '').trim();
    if (key && i > 0) result[key] = mazdaRow[i] ?? null;
  });

  // Pull group averages row
  const avgRow = rawValues.find(row =>
    /avg/i.test(String(row[0] ?? ''))
  );
  const groupAvg = {};
  if (avgRow) {
    headerRow.forEach((h, i) => {
      const key = String(h ?? '').trim();
      if (key && i > 0) groupAvg[key] = avgRow[i] ?? null;
    });
  }

  return { mazda: result, groupAvg };
}

/**
 * WAG Sales Report — weekly tracker tab.
 * Structure: dealer rows with New/Used/Total columns, Objectives, and % of objective.
 * Finds Mazda row and extracts current week totals.
 */
function extractMazdaFromWeeklyTracker(rawValues) {
  if (!rawValues?.length) return null;

  // Find the summary section — look for rows with New, Used, Total, Objectives headers
  let summaryHeaderIdx = -1;
  for (let r = 0; r < rawValues.length; r++) {
    const row = rawValues[r];
    if (row.some(c => String(c ?? '').trim() === 'New') &&
        row.some(c => String(c ?? '').trim() === 'Used') &&
        row.some(c => String(c ?? '').trim() === 'Total')) {
      summaryHeaderIdx = r;
      break;
    }
  }
  if (summaryHeaderIdx === -1) return null;

  const headers = rawValues[summaryHeaderIdx].map(c => String(c ?? '').trim());
  const newColIdx  = headers.indexOf('New');
  const usedColIdx = headers.indexOf('Used');
  const totColIdx  = headers.indexOf('Total');
  const objColIdx  = headers.findIndex(h => /obj/i.test(h));
  const pctColIdx  = headers.findIndex((h, i) => /%/.test(h) && i > totColIdx);

  // Find Mazda row (after the header)
  let mazdaRow = null;
  let totalRow = null;
  for (let r = summaryHeaderIdx + 1; r < rawValues.length; r++) {
    const row = rawValues[r];
    const label = String(row.find(c => c != null && c !== '') ?? '').trim();
    if (/^mazda$/i.test(label)) mazdaRow = row;
    if (/^total$/i.test(label)) totalRow = row;
  }

  const extract = (row) => row ? {
    new:        row[newColIdx]  ?? null,
    used:       row[usedColIdx] ?? null,
    total:      row[totColIdx]  ?? null,
    objective:  objColIdx !== -1 ? row[objColIdx]  : null,
    pctOfObj:   pctColIdx !== -1 ? row[pctColIdx]  : null,
  } : null;

  return {
    mazda: extract(mazdaRow),
    groupTotal: extract(totalRow),
  };
}

/**
 * Ordering Form Mazda — inventory/ordering by model.
 * Extracts: inventory, available, to-order, and allocation rows.
 */
function extractInventoryStatus(rawValues) {
  if (!rawValues?.length) return null;

  // Find the model header row (contains "CX-50")
  let modelRowIdx = -1;
  let valueStartCol = -1;

  for (let r = 0; r < rawValues.length; r++) {
    const row = rawValues[r];
    const idx = row.findIndex(c => String(c ?? '').trim() === 'CX-50');
    if (idx !== -1) {
      modelRowIdx  = r;
      valueStartCol = idx;
      break;
    }
  }

  if (modelRowIdx === -1) return null;

  const modelRow = rawValues[modelRowIdx];
  // Models: everything from the CX-50 column onward that isn't empty
  const models = [];
  for (let c = valueStartCol; c < modelRow.length; c++) {
    const name = String(modelRow[c] ?? '').trim();
    if (name) models.push({ name, col: c });
  }

  const totalModel = models.find(m => /^total$/i.test(m.name));

  // Helpers
  const findRow = (label) => rawValues.find(row => {
    const lbl = String(row[0] ?? '').trim() || String(row[1] ?? '').trim();
    return lbl.toLowerCase().includes(label.toLowerCase());
  });

  const extractByModel = (row) => {
    if (!row) return null;
    const vals = {};
    models.forEach(m => { vals[m.name] = row[m.col] ?? null; });
    return vals;
  };

  const toOrderRow    = findRow('to order');
  const inventoryRow  = findRow('inventory');
  const availableRow  = findRow('available');
  const allocationRow = findRow('allocation');

  const toOrder    = extractByModel(toOrderRow);
  const inventory  = extractByModel(inventoryRow);
  const available  = extractByModel(availableRow);
  const allocation = extractByModel(allocationRow);

  // Total units needed (sum of negative TO ORDER values → means deficit)
  const rawTotalNeeded = toOrder
    ? Object.entries(toOrder)
        .filter(([k]) => !/total/i.test(k))
        .reduce((s, [, v]) => {
          const n = Number(v);
          return s + (n < 0 ? Math.abs(n) : 0);
        }, 0)
    : 0;
  const totalNeeded = Math.round(rawTotalNeeded);

  // Allocation total
  const allocationTotal = Math.round(Number(totalModel ? (allocation?.[totalModel.name] ?? 0) : 0));

  // Zero inventory check
  const isZeroInventory = !available ||
    Object.entries(available)
      .filter(([k]) => !/total/i.test(k))
      .every(([, v]) => !v || Number(v) === 0);

  // Build per-model shortfall summary (only models with deficit) — round to integers
  const shortfalls = toOrder
    ? Object.entries(toOrder)
        .filter(([k, v]) => !/total/i.test(k) && Number(v) < 0)
        .map(([model, need]) => ({ model, need: Math.round(Math.abs(Number(need))) }))
        .filter(s => s.need > 0)
        .sort((a, b) => b.need - a.need)
    : [];

  return {
    models:          models.map(m => m.name),
    toOrder,
    inventory,
    available,
    allocation,
    totalNeeded,
    allocationTotal,
    isZeroInventory,
    shortfalls,
  };
}

// ─── Public API ───────────────────────────────────────────────────────────────

async function readWAGSheet(key) {
  const def = WAG_SHEETS.find(s => s.key === key);
  if (!def) throw new Error(`Unknown WAG sheet key: ${key}`);

  const { docTitle, sheetName, allNames } = await resolveSheetName(def.id, def.gid);
  const { headers, rows, rawValues } = await readSheetTab(def.id, sheetName);

  // Extract Mazda-specific metrics based on sheet type
  let mazdaMetrics = null;
  try {
    if      (key === 'upReport')        mazdaMetrics = extractMazdaFromUpReport(rawValues);
    else if (key === 'salesReportGross') mazdaMetrics = extractMazdaFromSalesGross(rawValues);
    else if (key === 'salesReport')     mazdaMetrics = extractMazdaFromWeeklyTracker(rawValues);
    else if (key === 'orderForm')       mazdaMetrics = extractInventoryStatus(rawValues);
  } catch (e) {
    mazdaMetrics = { extractionError: e.message };
  }

  return {
    key, label: def.label, icon: def.icon, desc: def.desc, id: def.id,
    docTitle, sheetName, allNames,
    headers, rows, rowCount: rows.length,
    mazdaMetrics,
  };
}

async function fetchAllWAGSheets() {
  const results = await Promise.allSettled(WAG_SHEETS.map(def => readWAGSheet(def.key)));

  return WAG_SHEETS.map((def, i) => {
    const r = results[i];
    if (r.status === 'fulfilled') return r.value;
    return {
      key:          def.key,
      label:        def.label,
      icon:         def.icon,
      desc:         def.desc,
      id:           def.id,
      error:        r.reason?.message ?? 'Unknown error',
      headers:      [],
      rows:         [],
      rowCount:     0,
      mazdaMetrics: null,
    };
  });
}

async function readSheet(spreadsheetId, gid = null, maxRows = 2000) {
  const { docTitle, sheetName, allNames } = await resolveSheetName(spreadsheetId, gid);
  const { headers, rows } = await readSheetTab(spreadsheetId, sheetName, maxRows);
  return { spreadsheetId, docTitle, sheetName, allNames, headers, rows, rowCount: rows.length };
}

module.exports = {
  WAG_SHEETS,
  readWAGSheet,
  fetchAllWAGSheets,
  readSheet,
  // exported for use by sheets-history.js
  resolveSheetName,
  readSheetTab,
  extractMazdaFromUpReport,
  extractMazdaFromSalesGross,
  extractMazdaFromWeeklyTracker,
  extractInventoryStatus,
};
