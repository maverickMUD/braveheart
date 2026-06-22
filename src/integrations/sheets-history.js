/**
 * sheets-history.js — 12-month WAG sales data aggregation
 *
 * Searches Google Drive for all monthly files matching each WAG document type,
 * extracts Mazda-specific metrics from each, and returns a 12-month dataset
 * suitable for trend charts.
 *
 * File naming conventions detected:
 *   "MAY 2026 WAG SOLD LOG"
 *   "May 2026 WAG Up report"
 *   "WAG Sales Report 2026"  (yearly file — read monthly tabs)
 *   "Ordering Form Mazda"    (may be same file or monthly copies)
 */

'use strict';

const { searchFiles } = require('./drive');
const {
  resolveSheetName,
  readSheetTab,
  extractMazdaFromUpReport,
  extractMazdaFromSalesGross,
} = require('./sheets');

// ─── Month parsing ─────────────────────────────────────────────────────────────

const MONTH_MAP = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

const MONTH_NAMES = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
                         'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Extract month + year from a Drive file name.
 * Handles: "MAY 2026 WAG SOLD LOG", "May 2026 WAG Up report", "Apr 26 ...", etc.
 * Returns { month: 1-12, year: 2026, label: "May 2026", sortKey: "2026-05" } or null.
 */
function parseMonthFromName(name) {
  const match = name.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*[\s\-_]+(\d{2,4})\b/i)
             ?? name.match(/\b(\d{1,2})[\s\-_\/](\d{2,4})\b/);
  if (!match) return null;

  let month, year;

  if (/[a-z]/i.test(match[1])) {
    month = MONTH_MAP[match[1].slice(0, 3).toLowerCase()];
    year  = parseInt(match[2]);
  } else {
    month = parseInt(match[1]);
    year  = parseInt(match[2]);
  }

  if (!month || month < 1 || month > 12) return null;
  if (year < 100) year += 2000;
  if (year < 2020 || year > 2030) return null;

  return {
    month,
    year,
    label:   `${MONTH_NAMES[month]} ${year}`,
    sortKey: `${year}-${String(month).padStart(2, '0')}`,
  };
}

// ─── Per-sheet history fetchers ────────────────────────────────────────────────

/**
 * Fetch 12 months of WAG Sold Log data.
 * Each monthly file has one row per deal → row count = units sold.
 * Also attempts to sum front/back/total gross columns.
 */
async function fetchSoldLogHistory() {
  // Try multiple search terms to catch naming variants
  const [a, b] = await Promise.all([
    searchFiles('WAG SOLD LOG'),
    searchFiles('SOLD LOG'),
  ]);
  const seen = new Set();
  const files = [...a, ...b].filter(f => {
    if (seen.has(f.id)) return false;
    seen.add(f.id);
    return true;
  });
  console.log(`[Sheets History] Found ${files.length} SOLD LOG files:`, files.map(f => f.name));
  const byMonth = {};

  await Promise.allSettled(files.map(async file => {
    const period = parseMonthFromName(file.name);
    if (!period) return;

    try {
      const { sheetName } = await resolveSheetName(file.id, null);
      const { headers, rows } = await readSheetTab(file.id, sheetName, 2000);

      // Filter out completely empty rows
      const dealRows = rows.filter(r =>
        Object.values(r).some(v => v != null && v !== '')
      );

      // Try to find gross columns (flexible matching)
      const findCol = (...patterns) =>
        headers.find(h => patterns.some(p => new RegExp(p, 'i').test(h)));

      const frontGrossCol  = findCol('front.?gross', 'f/g', 'front');
      const backGrossCol   = findCol('back.?gross',  'b/g', 'back',  'finance');
      const totalGrossCol  = findCol('total.?gross', 't/g', '^gross$');
      const saleTypeCol    = findCol('type', 'new.?used', 'n.?u');

      const sum = (col) => col
        ? dealRows.reduce((s, r) => s + (Number(String(r[col] ?? '').replace(/[$,]/g, '')) || 0), 0)
        : null;

      const countByType = (keyword) => saleTypeCol
        ? dealRows.filter(r => new RegExp(keyword, 'i').test(String(r[saleTypeCol] ?? ''))).length
        : null;

      byMonth[period.sortKey] = {
        period,
        fileId:      file.id,
        fileName:    file.name,
        unitsSold:   dealRows.length,
        newUnits:    countByType('^n'),
        usedUnits:   countByType('^u'),
        frontGross:  sum(frontGrossCol),
        backGross:   sum(backGrossCol),
        totalGross:  sum(totalGrossCol) ?? (sum(frontGrossCol) != null && sum(backGrossCol) != null
                       ? sum(frontGrossCol) + sum(backGrossCol) : null),
        headers,
      };
    } catch (err) {
      byMonth[period.sortKey] = { period, fileId: file.id, fileName: file.name, error: err.message };
    }
  }));

  return byMonth;
}

/**
 * Fetch 12 months of WAG Up Report data.
 * Each monthly file has the group dealer matrix → extract Mazda column.
 */
async function fetchUpReportHistory() {
  const [a, b] = await Promise.all([
    searchFiles('WAG Up report'),
    searchFiles('WAG Up Report'),
  ]);
  const seen = new Set();
  const files = [...a, ...b].filter(f => {
    if (seen.has(f.id)) return false;
    seen.add(f.id);
    return true;
  });
  console.log(`[Sheets History] Found ${files.length} Up Report files:`, files.map(f => f.name));
  const byMonth = {};

  await Promise.allSettled(files.map(async file => {
    const period = parseMonthFromName(file.name);
    if (!period) return;

    try {
      // The "up report" tab may vary by month — scan all tabs to find the one with "Mazda"
      const { allNames } = await resolveSheetName(file.id, null);

      let mazdaMetrics = null;

      for (const tabName of allNames) {
        const { rawValues } = await readSheetTab(file.id, tabName, 50);
        const metrics = extractMazdaFromUpReport(rawValues);
        if (metrics?.total?.sold != null) {
          mazdaMetrics = metrics;
          break;
        }
      }

      byMonth[period.sortKey] = {
        period,
        fileId:   file.id,
        fileName: file.name,
        mazdaMetrics,
        unitsSold:    mazdaMetrics?.total?.sold ?? null,
        newUnits:     mazdaMetrics?.new?.sold   ?? null,
        usedUnits:    mazdaMetrics?.used?.sold  ?? null,
        closingPct:   mazdaMetrics?.total?.closing ?? null,
        pace:         mazdaMetrics?.total?.pace    ?? null,
      };
    } catch (err) {
      byMonth[period.sortKey] = { period, fileId: file.id, fileName: file.name, error: err.message };
    }
  }));

  return byMonth;
}

/**
 * Fetch 12 months of WAG Sales Report gross data.
 * Searches for yearly reports and monthly tab variants.
 */
async function fetchSalesReportHistory() {
  const files = await searchFiles('WAG Sales Report');
  console.log(`[Sheets History] Found ${files.length} Sales Report files:`, files.map(f => f.name));
  const byMonth = {};

  await Promise.allSettled(files.map(async file => {
    try {
      // Check all tabs — tabs may be named by month (e.g., "May 2026", "April 2026")
      const { allNames, docTitle } = await resolveSheetName(file.id, null);

      for (const tabName of allNames) {
        const period = parseMonthFromName(tabName)
                    ?? parseMonthFromName(file.name)  // fall back to file name
                    ?? parseMonthFromName(docTitle);
        if (!period) continue;

        try {
          const { rawValues } = await readSheetTab(file.id, tabName, 50);
          const mazdaData = extractMazdaFromSalesGross(rawValues);
          if (!mazdaData?.mazda) continue;

          byMonth[period.sortKey] = {
            period,
            fileId:   file.id,
            tabName,
            fileName: file.name,
            pvr:      Number(mazdaData.mazda['PVR']             ?? 0) || null,
            newPvr:   Number(mazdaData.mazda['N/C PVR']         ?? 0) || null,
            usedPvr:  Number(mazdaData.mazda['U/C PVR']         ?? 0) || null,
            gross:    Number(mazdaData.mazda['Gross w Penders'] ?? mazdaData.mazda['New Gross'] ?? 0) || null,
            pace:     Number(mazdaData.mazda['Pace']            ?? 0) || null,
          };
        } catch (_) { /* skip bad tabs */ }
      }
    } catch (err) {
      const period = parseMonthFromName(file.name);
      if (period) byMonth[period.sortKey] = { period, fileId: file.id, fileName: file.name, error: err.message };
    }
  }));

  return byMonth;
}

// ─── Main aggregator ──────────────────────────────────────────────────────────

/**
 * Fetch 12 months of aggregated WAG/Mazda data from Drive.
 *
 * Returns an array of monthly objects sorted oldest → newest, each with:
 *   { period, soldLog, upReport, salesReport }
 *
 * Each entry may have an `error` field if the file couldn't be read.
 */
async function fetchWAGHistory(monthsBack = 12) {
  // Run all three searches in parallel
  const [soldLog, upReport, salesReport] = await Promise.allSettled([
    fetchSoldLogHistory(),
    fetchUpReportHistory(),
    fetchSalesReportHistory(),
  ]);

  const sl = soldLog.status  === 'fulfilled' ? soldLog.value  : {};
  const ur = upReport.status === 'fulfilled' ? upReport.value : {};
  const sr = salesReport.status === 'fulfilled' ? salesReport.value : {};

  // Collect all month keys across all sources
  const allKeys = [...new Set([...Object.keys(sl), ...Object.keys(ur), ...Object.keys(sr)])];
  allKeys.sort();

  const months = allKeys.slice(-monthsBack).map(key => {
    const period = sl[key]?.period ?? ur[key]?.period ?? sr[key]?.period ?? { sortKey: key, label: key };
    return {
      key,
      period,
      soldLog:     sl[key] ?? null,
      upReport:    ur[key] ?? null,
      salesReport: sr[key] ?? null,
      // Denormalised best-available metrics for charting
      unitsSold: sl[key]?.unitsSold  ?? ur[key]?.unitsSold  ?? null,
      newUnits:  sl[key]?.newUnits   ?? ur[key]?.newUnits   ?? null,
      usedUnits: sl[key]?.usedUnits  ?? ur[key]?.usedUnits  ?? null,
      pvr:       sr[key]?.pvr        ?? null,
      gross:     sr[key]?.gross      ?? null,
      closingPct: ur[key]?.closingPct ?? null,
    };
  });

  return months;
}

module.exports = { fetchWAGHistory, parseMonthFromName };
