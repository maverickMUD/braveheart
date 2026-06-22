/**
 * pipeline.js — VinSolutions full pipeline sync
 *
 * Unlike the rolling leads ingestion (last 7 days of new leads),
 * this module fetches ALL leads created in the last PIPELINE_LOOKBACK_DAYS
 * and upserts them with their CURRENT status — so "Working" leads updated
 * yesterday still appear as Working even if they were created 60 days ago.
 *
 * Runs on a slower schedule (every 15 min) since it's a broader sweep.
 */

'use strict';

const axios = require('axios');
const { supabase } = require('../db/supabase');
const { chunk, retry, pMap } = require('./lib/utils');
const { startRun, finishRun } = require('./lib/runLogger');

const VINSOLUTIONS_BASE_URL = process.env.VINSOLUTIONS_ENV === 'production'
  ? 'https://api.vinsolutions.com'
  : 'https://api.sandbox.vinsolutions.com';

const PAGE_SIZE            = 200;
const FETCH_CONCURRENCY    = 3;
const UPSERT_BATCH_SIZE    = 100;
const PIPELINE_LOOKBACK_DAYS = parseInt(process.env.PIPELINE_LOOKBACK_DAYS ?? '90', 10);

// VinSolutions statuses that mean the lead is still active / in pipeline
const ACTIVE_STAGES = new Set([
  'new', 'working', 'contacted', 'attempted contact', 'appointment',
  'appointment set', 'appointment shown', 'demo', 'demo drive',
  'negotiation', 'credit', 'credit app', 'pending', 'follow up', 'active',
]);

// ─── Pipeline stage normalisation ─────────────────────────────────────────────

/**
 * Map a raw VinSolutions status string to a normalized pipeline_stage.
 * Kept broad so we handle CRM-specific naming without code changes.
 */
function normalisePipelineStage(rawStatus) {
  if (!rawStatus) return 'new';
  const s = String(rawStatus).toLowerCase().trim();

  if (/won|sold|delivered|purchased|closed.*won/i.test(s))  return 'closed_won';
  if (/lost|dead|no.*sale|closed.*lost|declined|unsubscribed/i.test(s)) return 'closed_lost';
  if (/appt|appointment|shown|visit/i.test(s))  return 'appointment';
  if (/negotiat|deal|pencil|credit|finance|f&i/i.test(s))  return 'working';
  if (/working|follow.?up|active|demo|test.?drive/i.test(s)) return 'working';
  if (/contact(?:ed)?|reached|spoke|replied/i.test(s)) return 'contacted';
  if (/attempt|tried|left.?message|voicemail|no.?answer/i.test(s)) return 'contacted';
  return 'new';
}

// ─── Field extraction (handles VinSolutions naming variants) ──────────────────

function pickField(obj, ...keys) {
  for (const k of keys) {
    if (obj[k] != null && obj[k] !== '') return obj[k];
  }
  return null;
}

function mapLead(lead) {
  const firstName = pickField(lead, 'firstName', 'FirstName', 'first_name') ?? '';
  const lastName  = pickField(lead, 'lastName',  'LastName',  'last_name')  ?? '';
  const name      = [firstName, lastName].filter(Boolean).join(' ') || null;

  const rawStatus   = pickField(lead, 'status', 'Status', 'leadStatus', 'LeadStatus', 'LeadStatusName');
  const salesperson = pickField(lead, 'salesperson', 'Salesperson', 'salesPerson', 'assignedTo',
                                     'assignedToName', 'AssignedToName', 'SalesPerson');
  const lastActivity = pickField(lead, 'lastActivityDate', 'LastActivityDate', 'lastModifiedDate',
                                       'LastModifiedDate', 'updatedDate', 'modifiedDate', 'lastUpdated');
  const createdDate  = pickField(lead, 'createdDate', 'CreatedDate', 'createDate', 'dateCreated');
  const leadId       = String(pickField(lead, 'leadId', 'LeadId', 'id', 'Id') ?? '');

  return {
    leadId,
    name,
    email:      pickField(lead, 'emailAddress', 'email', 'Email', 'EmailAddress'),
    phone:      pickField(lead, 'phoneNumber', 'phone', 'Phone', 'PhoneNumber', 'cellPhone', 'CellPhone'),
    vehicle:    pickField(lead, 'vehicleOfInterest', 'vehicle', 'VehicleOfInterest', 'vehicle_interest', 'stockNumber'),
    leadSource: pickField(lead, 'leadSource', 'LeadSource', 'source', 'Source'),
    comments:   pickField(lead, 'comments', 'Comments', 'notes', 'Notes', 'comment'),
    rawStatus,
    salesperson,
    lastActivity,
    createdDate,
  };
}

// ─── Fetching ─────────────────────────────────────────────────────────────────

function buildClient() {
  return axios.create({
    baseURL: VINSOLUTIONS_BASE_URL,
    headers: {
      'x-api-key': process.env.VINSOLUTIONS_API_KEY,
      'Content-Type': 'application/json',
    },
    timeout: 20000,
  });
}

function sinceDateString() {
  const d = new Date(Date.now() - PIPELINE_LOOKBACK_DAYS * 86400 * 1000);
  return d.toISOString().split('T')[0];
}

async function fetchAllLeadPages(client) {
  const dealerId = process.env.VINSOLUTIONS_DEALER_ID;
  const startDate = sinceDateString();
  const endDate   = new Date().toISOString().split('T')[0];
  const allLeads  = [];
  let page = 1;

  console.log(`[Pipeline] Fetching leads from ${startDate} → ${endDate} (${PIPELINE_LOOKBACK_DAYS} day window)`);

  do {
    const res = await retry(
      () => client.get('/leads', {
        params: { dealerId, startDate, endDate, pageSize: PAGE_SIZE, page },
      }),
      { label: `pipeline.leads page ${page}` }
    );

    const leads = res.data?.leads ?? res.data ?? [];
    if (!Array.isArray(leads) || leads.length === 0) break;

    allLeads.push(...leads);
    console.log(`[Pipeline] Page ${page}: ${leads.length} records (total so far: ${allLeads.length})`);
    if (leads.length < PAGE_SIZE) break;
    page++;
  } while (true);

  return allLeads;
}

// ─── Upsert ───────────────────────────────────────────────────────────────────

/**
 * Upsert all leads into both `emails` and `leads` tables.
 * On conflict (vinsolutions_lead_id) we UPDATE the status, salesperson, and
 * last_activity_at so the pipeline view always reflects the current CRM state.
 */
async function upsertLeads(leads) {
  let inserted = 0;
  let updated  = 0;
  let errors   = 0;

  const mapped = leads.map(mapLead);

  await pMap(mapped, async (l) => {
    if (!l.leadId) return;

    // First, upsert into emails (needed for FK constraint)
    const emailRow = {
      gmail_id:    null,
      from_address: l.email,
      from_name:   l.name,
      subject:     `Lead: ${l.name ?? 'Unknown'} — ${l.vehicle ?? 'No Vehicle'}`,
      body_text:   l.comments,
      received_at: l.createdDate ? new Date(l.createdDate).toISOString() : null,
      source:      'vinsolutions_lead',
      raw_json:    l,
    };

    // Check if lead already exists in DB
    const { data: existing } = await supabase
      .from('leads')
      .select('id, email_id')
      .eq('vinsolutions_lead_id', l.leadId)
      .single();

    let emailId = existing?.email_id;

    if (!emailId) {
      // New lead — insert email row first
      const { data: newEmail, error: emailErr } = await supabase
        .from('emails')
        .insert(emailRow)
        .select('id')
        .single();

      if (emailErr) {
        // gmail_id unique constraint can conflict on retries — try fetching
        const { data: found } = await supabase
          .from('emails')
          .select('id')
          .eq('source', 'vinsolutions_lead')
          .eq('from_address', l.email ?? '')
          .eq('subject', emailRow.subject)
          .single();
        emailId = found?.id;
        if (!emailId) { errors++; return; }
      } else {
        emailId = newEmail.id;
      }
    } else {
      // Existing lead — update the email body in case status/comments changed
      await supabase
        .from('emails')
        .update({ body_text: l.comments, raw_json: l })
        .eq('id', emailId);
    }

    const pipelineStage = normalisePipelineStage(l.rawStatus);

    const leadRecord = {
      email_id:             emailId,
      vinsolutions_lead_id: l.leadId,
      customer_name:        l.name,
      customer_email:       l.email,
      customer_phone:       l.phone,
      vehicle_interest:     l.vehicle,
      lead_source:          l.leadSource,
      status:               pipelineStage === 'closed_won' ? 'closed'
                          : pipelineStage === 'closed_lost' ? 'closed' : 'working',
      vin_status:           l.rawStatus,
      pipeline_stage:       pipelineStage,
      salesperson:          l.salesperson,
      last_activity_at:     l.lastActivity ? new Date(l.lastActivity).toISOString() : null,
      updated_at:           new Date().toISOString(),
    };

    const { error: upsertErr } = await supabase
      .from('leads')
      .upsert(leadRecord, {
        onConflict: 'vinsolutions_lead_id',
        ignoreDuplicates: false,   // we WANT to update status
      });

    if (upsertErr) {
      console.error(`[Pipeline] Upsert error for lead ${l.leadId}:`, upsertErr.message);
      errors++;
    } else {
      if (existing) updated++; else inserted++;
    }
  }, { concurrency: FETCH_CONCURRENCY });

  return { inserted, updated, errors };
}

// ─── Main export ──────────────────────────────────────────────────────────────

async function syncPipeline() {
  if (!process.env.VINSOLUTIONS_API_KEY) {
    console.log('[Pipeline] No API key — skipping pipeline sync.');
    return { fetched: 0, inserted: 0, updated: 0, errors: 0 };
  }

  const runId = await startRun('vinsolutions_pipeline');
  const t0    = Date.now();

  try {
    const client = buildClient();
    const leads  = await fetchAllLeadPages(client);

    if (leads.length === 0) {
      await finishRun(runId, { status: 'success', records_fetched: 0, records_new: 0, records_existing: 0 });
      return { fetched: 0, inserted: 0, updated: 0, errors: 0 };
    }

    const { inserted, updated, errors } = await upsertLeads(leads);
    const status = errors > 0 && inserted === 0 && updated === 0 ? 'failed'
                 : errors > 0 ? 'partial' : 'success';

    await finishRun(runId, {
      status,
      records_fetched: leads.length,
      records_new: inserted,
      records_existing: updated,
    });

    console.log(`[Pipeline] Sync complete in ${Date.now() - t0}ms — fetched: ${leads.length}, new: ${inserted}, updated: ${updated}, errors: ${errors}`);
    return { fetched: leads.length, inserted, updated, errors };

  } catch (err) {
    await finishRun(runId, { status: 'failed', error_message: err.message });
    console.error('[Pipeline] Sync failed:', err.message);
    throw err;
  }
}

module.exports = { syncPipeline, normalisePipelineStage };
