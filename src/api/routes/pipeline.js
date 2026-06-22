/**
 * Pipeline API routes
 *
 * GET  /api/pipeline              — all active leads, sorted by priority
 * GET  /api/pipeline/stats        — counts by stage + salesperson breakdown
 * POST /api/pipeline/sync         — trigger an immediate API sync (requires API key)
 * POST /api/pipeline/import       — import leads from a VinSolutions CSV export
 */

'use strict';

const { Router } = require('express');
const { supabase } = require('../../db/supabase');
const { syncPipeline } = require('../../ingestion/pipeline');

const router = Router();

// Stages shown in the pipeline (not closed)
const ACTIVE_STAGES = ['new', 'contacted', 'working', 'appointment'];

// Stage display metadata — order drives sort priority
const STAGE_META = {
  appointment: { label: 'Appointment',  icon: '📅', color: 'green',  priority: 1 },
  working:     { label: 'Working',      icon: '🔥', color: 'yellow', priority: 2 },
  contacted:   { label: 'Contacted',    icon: '💬', color: 'blue',   priority: 3 },
  new:         { label: 'New',          icon: '🆕', color: 'gray',   priority: 4 },
  closed_won:  { label: 'Closed — Won', icon: '✅', color: 'green',  priority: 5 },
  closed_lost: { label: 'Closed — Lost',icon: '❌', color: 'red',    priority: 6 },
};

// GET /api/pipeline
router.get('/', async (req, res) => {
  try {
    const showClosed = req.query.closed === 'true';
    const salesperson = req.query.salesperson ?? null;
    const limit = Math.min(parseInt(req.query.limit ?? '500', 10), 1000);

    let query = supabase
      .from('leads')
      .select(`
        id,
        vinsolutions_lead_id,
        customer_name,
        customer_email,
        customer_phone,
        vehicle_interest,
        lead_source,
        salesperson,
        pipeline_stage,
        vin_status,
        last_activity_at,
        created_at,
        updated_at,
        email_id
      `)
      .order('last_activity_at', { ascending: false, nullsFirst: false })
      .limit(limit);

    if (!showClosed) {
      query = query.in('pipeline_stage', ACTIVE_STAGES);
    }

    if (salesperson) {
      query = query.ilike('salesperson', `%${salesperson}%`);
    }

    const { data: leads, error } = await query;
    if (error) return res.status(500).json({ error: error.message });

    // Enrich with stage metadata and compute days-in-pipeline
    const now = Date.now();
    const enriched = (leads ?? []).map(lead => {
      const stage = lead.pipeline_stage ?? 'new';
      const meta  = STAGE_META[stage] ?? STAGE_META.new;
      const createdMs = lead.created_at ? new Date(lead.created_at).getTime() : now;
      const lastActMs = lead.last_activity_at ? new Date(lead.last_activity_at).getTime() : createdMs;
      const daysInPipeline = Math.floor((now - createdMs) / 86400000);
      const daysSinceActivity = Math.floor((now - lastActMs) / 86400000);

      return {
        ...lead,
        stageMeta: meta,
        daysInPipeline,
        daysSinceActivity,
        // Priority score for sorting: stage priority × recency bonus
        sortScore: meta.priority * 1000 - daysSinceActivity,
      };
    });

    // Sort: appointment first, then working, then contacted, then new
    // Within each stage: most recently active first
    enriched.sort((a, b) => {
      const stageDiff = (STAGE_META[a.pipeline_stage]?.priority ?? 9) - (STAGE_META[b.pipeline_stage]?.priority ?? 9);
      if (stageDiff !== 0) return stageDiff;
      return b.daysSinceActivity - a.daysSinceActivity === 0
        ? new Date(b.created_at) - new Date(a.created_at)
        : a.daysSinceActivity - b.daysSinceActivity;
    });

    res.json({
      leads: enriched,
      total: enriched.length,
      stages: STAGE_META,
      activeStages: ACTIVE_STAGES,
    });

  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/pipeline/stats
router.get('/stats', async (req, res) => {
  try {
    const { data: leads, error } = await supabase
      .from('leads')
      .select('pipeline_stage, salesperson, created_at, last_activity_at')
      .not('pipeline_stage', 'is', null);

    if (error) return res.status(500).json({ error: error.message });

    const now = Date.now();
    const byStage = {};
    const bySalesperson = {};

    for (const l of (leads ?? [])) {
      const stage = l.pipeline_stage ?? 'new';
      byStage[stage] = (byStage[stage] ?? 0) + 1;

      if (l.salesperson) {
        if (!bySalesperson[l.salesperson]) bySalesperson[l.salesperson] = { total: 0, byStage: {} };
        bySalesperson[l.salesperson].total++;
        bySalesperson[l.salesperson].byStage[stage] = (bySalesperson[l.salesperson].byStage[stage] ?? 0) + 1;
      }
    }

    const activeCount = ACTIVE_STAGES.reduce((sum, s) => sum + (byStage[s] ?? 0), 0);

    res.json({
      totalActive: activeCount,
      totalAll: leads?.length ?? 0,
      byStage,
      bySalesperson,
      stageMeta: STAGE_META,
    });

  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/pipeline/draft — generate a draft email for a specific lead (manual, no gates)
router.post('/draft', async (req, res) => {
  try {
    const { leadId, name, email, vehicle } = req.body;
    if (!email) return res.status(400).json({ error: 'Lead has no email address.' });

    const Anthropic = require('@anthropic-ai/sdk');
    const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

    const model = process.env.ANTHROPIC_MODEL_SMART || 'claude-sonnet-4-5';
    const firstName = (name ?? '').split(' ')[0] || 'there';

    const systemPrompt = `You are drafting a short, warm follow-up email on behalf of Patrick Harrington, General Manager at Wallace Mazda in Stuart, Florida.

Tone: professional but relaxed — not pushy, not corporate. Short sentences. Action-first.
Length: 3-5 sentences max.
Sign-off (always exactly this):
--
Patrick Harrington
General Manager
Wallace Mazda
772.288.1999 - Office

RULES:
- Never promise a specific price or financing rate
- Never mention inventory counts
- No competitor names
- End with one clear, easy next step (call, text, or visit)

OUTPUT: Valid JSON only, no markdown:
{"subject": "...", "body": "..."}`;

    const userPrompt = `Write a follow-up email to a lead:
Name: ${name ?? 'Customer'}
Email: ${email}
Vehicle interest: ${vehicle || 'a Mazda'}

The email should:
- Open with their first name (${firstName})
- Reference the vehicle they were interested in
- Check in to see if they still have questions or want to come in
- Keep it human and brief — no fluff`;

    const response = await anthropic.messages.create({
      model,
      max_tokens: 600,
      system: [{ type: 'text', text: systemPrompt, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: userPrompt }],
    });

    const raw = response.content[0]?.text ?? '';
    let draft;
    try {
      draft = JSON.parse(raw.replace(/```json|```/g, '').trim());
    } catch {
      return res.status(500).json({ error: 'Failed to parse AI response.', raw: raw.slice(0, 300) });
    }

    res.json({ subject: draft.subject, body: draft.body });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/pipeline/sync — trigger immediate sync (requires VinSolutions API key)
router.post('/sync', async (req, res) => {
  try {
    const result = await syncPipeline();
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── CSV Import ───────────────────────────────────────────────────────────────

/**
 * POST /api/pipeline/import
 * Body: { csv: "<raw csv text>", preview: true|false }
 *
 * Accepts the raw text of a VinSolutions lead export CSV.
 * Handles Excel BOM, quoted fields, and all common VinSolutions column name variants.
 * With preview:true returns parsed rows without writing to DB (for the confirm step).
 * With preview:false upserts everything into the leads table.
 */
router.post('/import', async (req, res) => {
  try {
    const { csv, preview = false } = req.body;
    if (!csv || typeof csv !== 'string') {
      return res.status(400).json({ error: 'Missing csv field in request body.' });
    }

    const parsed = parseVinCSV(csv);
    if (parsed.length === 0) {
      return res.status(400).json({ error: 'No rows found in CSV — check the file format.' });
    }

    if (preview) {
      return res.json({
        preview: true,
        count: parsed.length,
        sample: parsed.slice(0, 5),
        columns: Object.keys(parsed[0] ?? {}),
      });
    }

    // Full import — write directly to leads table (no emails dependency for CSV)
    const { normalisePipelineStage } = require('../../ingestion/pipeline');
    let inserted   = 0;
    let updated    = 0;
    let skipped    = 0;
    let firstError = null;

    for (const row of parsed) {
      const pipelineStage = normalisePipelineStage(row.vin_status);
      const leadId = row.vinsolutions_lead_id
        || `csv-${new Date(row.created_at || Date.now()).getTime()}-${row.customer_name?.replace(/\s+/g,'').slice(0,8) ?? Math.random().toString(36).slice(2)}`;

      const leadRecord = {
        email_id:             null,   // CSV imports don't need an emails record
        vinsolutions_lead_id: leadId,
        customer_name:        row.customer_name  ?? null,
        customer_email:       row.customer_email ?? null,
        customer_phone:       row.customer_phone ?? null,
        vehicle_interest:     row.vehicle_interest ?? null,
        lead_source:          row.lead_source    ?? null,
        salesperson:          row.salesperson    ?? null,
        vin_status:           row.vin_status     ?? null,
        pipeline_stage:       pipelineStage,
        last_activity_at:     row.last_activity_at ?? null,
        status:               ['closed_won','closed_lost'].includes(pipelineStage) ? 'closed' : 'working',
        updated_at:           new Date().toISOString(),
      };

      // Detect if this lead already exists (to count insert vs update)
      const isNew = !row.vinsolutions_lead_id;   // generated IDs are always new

      const { error: upsertErr } = await supabase
        .from('leads')
        .upsert(leadRecord, { onConflict: 'vinsolutions_lead_id', ignoreDuplicates: false });

      if (upsertErr) {
        if (!firstError) firstError = upsertErr.message;
        console.error(`[Pipeline Import] row skipped (${row.customer_name}):`, upsertErr.message);
        skipped++;
      } else {
        isNew ? inserted++ : updated++;
      }
    }

    res.json({
      ok: inserted + updated > 0,
      total: parsed.length,
      inserted,
      updated,
      skipped,
      error: firstError ?? undefined,   // surface the actual DB error if everything skipped
    });

  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── CSV Parser ───────────────────────────────────────────────────────────────

/**
 * Parses a VinSolutions CSV export into normalized lead objects.
 * Handles: Excel BOM, Windows line endings, quoted fields with commas/newlines,
 * and all common VinSolutions column name variants.
 */
function parseVinCSV(raw) {
  // Strip UTF-8 BOM (Excel habit)
  const text = raw.replace(/^﻿/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();

  const rows = splitCSVRows(text);
  if (rows.length < 2) return [];

  const headers = parseCSVLine(rows[0]).map(h => h.trim());

  // Column alias map — keys are normalized field names, values are possible CSV header variants
  // IMPORTANT: vehicle_year/make/model MUST come before vehicle_interest so that a bare
  // "Model" column is captured as a split field and combined, not swallowed as vehicle_interest.
  // IMPORTANT: customer_email_alt / customer_phone_day / customer_phone_eve are fallback fields
  // used below when primary email or phone is empty.
  const ALIASES = {
    vinsolutions_lead_id: ['lead id', 'leadid', 'id', 'customer id', 'customerid', 'lead #', 'lead#', 'record id'],
    customer_name:        ['full name', 'fullname', 'customer name', 'customername', 'name', 'contact name'],
    first_name:           ['first name', 'firstname', 'first'],
    last_name:            ['last name', 'lastname', 'last'],
    customer_email:       ['email', 'email address', 'emailaddress', 'e-mail', 'e mail'],
    customer_email_alt:   ['alt email', 'alternate email', 'email 2', 'secondary email', 'email2'],
    // Cell phone is the preferred contact number — listed first so it wins when multiple phone cols exist
    customer_phone:       ['cell phone', 'cellphone', 'mobile', 'mobile phone', 'primary phone', 'phone', 'phone number', 'phonenumber'],
    customer_phone_day:   ['daytime phone', 'day phone', 'work phone', 'business phone', 'office phone'],
    customer_phone_eve:   ['evening phone', 'home phone', 'night phone'],
    // Vehicle split fields — listed BEFORE vehicle_interest so "Year", "Make", "Model"
    // columns are treated as parts to combine, not matched as a generic vehicle string.
    vehicle_year:         ['year', 'model year', 'yr', 'vehicle year'],
    vehicle_make:         ['make', 'brand', 'vehicle make'],
    vehicle_model:        ['model', 'trim', 'vehicle model'],
    // Catch-all for pre-combined vehicle strings (no 'model' here — handled above)
    vehicle_interest:     ['vehicle of interest', 'vehicleofinterest', 'vehicle', 'year make model',
                           'interest', 'vehicle interest', 'stock #', 'stock #/vin', 'stock'],
    lead_source:          ['lead source', 'leadsource', 'source', 'channel', 'lead type', 'leadtype', 'type'],
    vin_status:           ['status', 'lead status', 'leadstatus', 'stage', 'opportunity status', 'crm status', 'customer status'],
    salesperson:          ['salesperson', 'sales person', 'assigned to', 'assignedto', 'sales rep',
                           'sales consultant', 'rep', 'user', 'bdc rep', 'internet manager', 'owner'],
    created_at:           ['created date', 'createddate', 'date created', 'datecreated', 'lead date',
                           'received date', 'date', 'entry date', 'submission date', 'open date'],
    last_activity_at:     ['last activity', 'last activity date', 'lastactivity', 'last modified',
                           'lastmodified', 'modified date', 'updated date', 'last updated', 'last contact',
                           'last contact date', 'last touch'],
    comments:             ['comments', 'notes', 'note', 'comment', 'customer comment', 'message',
                           'customer message', 'description', 'summary'],
  };

  // Build header→fieldName lookup (case-insensitive).
  // vehicle_year/make/model are stored in vehicleParts (by col index) and combined later;
  // everything else goes into colMap (col index → field name).
  const colMap = {};
  const vehicleParts = { year: null, make: null, model: null };   // col index for each part

  headers.forEach((h, i) => {
    const hLow = h.toLowerCase().trim();

    // Find which field this header maps to (ALIASES order matters — vehicle_year/make/model
    // come before vehicle_interest so exact matches like "Model" are captured as split fields)
    const match = Object.entries(ALIASES).find(([, aliases]) =>
      aliases.some(a => a === hLow)
    );
    const field = match?.[0];

    if (field === 'vehicle_year')  { vehicleParts.year  = i; return; }
    if (field === 'vehicle_make')  { vehicleParts.make  = i; return; }
    if (field === 'vehicle_model') { vehicleParts.model = i; return; }

    if (field) {
      // Only map the first column that claims a given field (e.g. Email wins over Alt Email
      // for customer_email if Email appears first; Alt Email → customer_email_alt)
      if (!Object.values(colMap).includes(field)) {
        colMap[i] = field;
      }
      return;
    }

    // Fuzzy fallback: partial-match (e.g. "Lead Source Name" contains "lead source")
    for (const [f, aliases] of Object.entries(ALIASES)) {
      if (['vehicle_year','vehicle_make','vehicle_model'].includes(f)) continue;
      if (aliases.some(a => hLow.includes(a))) {
        if (!Object.values(colMap).includes(f)) colMap[i] = f;
        break;
      }
    }
  });

  const results = [];
  for (let i = 1; i < rows.length; i++) {
    const cells = parseCSVLine(rows[i]);
    if (cells.every(c => !c.trim())) continue;

    const obj = {};
    Object.entries(colMap).forEach(([idx, field]) => {
      obj[field] = cells[idx]?.trim() || null;
    });

    // Synthesise customer_name from first + last if full name not present
    if (!obj.customer_name && (obj.first_name || obj.last_name)) {
      obj.customer_name = [obj.first_name, obj.last_name].filter(Boolean).join(' ');
    }

    // Combine Year + Make + Model into vehicle_interest if not already captured
    if (!obj.vehicle_interest) {
      const yr  = vehicleParts.year  != null ? cells[vehicleParts.year]?.trim()  : null;
      const mk  = vehicleParts.make  != null ? cells[vehicleParts.make]?.trim()  : null;
      const mdl = vehicleParts.model != null ? cells[vehicleParts.model]?.trim() : null;
      const combined = [yr, mk, mdl].filter(Boolean).join(' ');
      if (combined) obj.vehicle_interest = combined;
    }

    // Email fallback: use Alt Email if primary Email column is empty
    if (!obj.customer_email && obj.customer_email_alt) {
      obj.customer_email = obj.customer_email_alt;
    }
    delete obj.customer_email_alt;

    // Phone fallback: Cell Phone preferred; fall back to Daytime then Evening
    if (!obj.customer_phone && obj.customer_phone_day) {
      obj.customer_phone = obj.customer_phone_day;
    }
    if (!obj.customer_phone && obj.customer_phone_eve) {
      obj.customer_phone = obj.customer_phone_eve;
    }
    delete obj.customer_phone_day;
    delete obj.customer_phone_eve;

    // Normalise dates
    obj.created_at       = normaliseDate(obj.created_at);
    obj.last_activity_at = normaliseDate(obj.last_activity_at);

    // Skip rows with no identifiable customer
    if (!obj.customer_name && !obj.customer_email && !obj.customer_phone) continue;

    results.push(obj);
  }

  return results;
}

/** Split CSV into rows, respecting quoted multi-line fields */
function splitCSVRows(text) {
  const rows = [];
  let cur = '';
  let inQuote = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (inQuote && text[i + 1] === '"') { cur += '"'; i++; }
      else inQuote = !inQuote;
    } else if (ch === '\n' && !inQuote) {
      rows.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) rows.push(cur);
  return rows;
}

/** Parse a single CSV line into cells, respecting quoted fields */
function parseCSVLine(line) {
  const cells = [];
  let cur = '';
  let inQuote = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuote && line[i + 1] === '"') { cur += '"'; i++; }
      else inQuote = !inQuote;
    } else if (ch === ',' && !inQuote) {
      cells.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur);
  return cells;
}

/** Try to parse common date formats into ISO string, return null if unparseable */
function normaliseDate(str) {
  if (!str || str.trim() === '') return null;
  const d = new Date(str.trim());
  if (!isNaN(d.getTime())) return d.toISOString();
  // Try M/D/YYYY (common in US Excel exports)
  const mdy = str.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (mdy) {
    const d2 = new Date(`${mdy[3]}-${mdy[1].padStart(2,'0')}-${mdy[2].padStart(2,'0')}`);
    if (!isNaN(d2.getTime())) return d2.toISOString();
  }
  return null;
}

module.exports = router;
