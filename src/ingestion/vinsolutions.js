const axios = require('axios');
const { supabase } = require('../db/supabase');
const { chunk, retry, pMap } = require('./lib/utils');
const { startRun, finishRun } = require('./lib/runLogger');

// Switch between sandbox and production via VINSOLUTIONS_ENV=sandbox|production
const VINSOLUTIONS_BASE_URL = process.env.VINSOLUTIONS_ENV === 'production'
  ? 'https://api.vinsolutions.com'
  : 'https://api.sandbox.vinsolutions.com';
const UPSERT_BATCH_SIZE = 100;
const PAGE_SIZE = 200;
const FETCH_CONCURRENCY = 5;
const DEFAULT_LOOKBACK_DAYS = 7;

function buildClient() {
  return axios.create({
    baseURL: VINSOLUTIONS_BASE_URL,
    headers: {
      'x-api-key': process.env.VINSOLUTIONS_API_KEY,
      'Content-Type': 'application/json',
    },
    timeout: 15000,
  });
}

function defaultSince() {
  return new Date(Date.now() - DEFAULT_LOOKBACK_DAYS * 86400 * 1000).toISOString();
}

// Priority: MAX(received_at) in emails by source → last successful ingestion_runs.finished_at → DEFAULT_LOOKBACK_DAYS
async function getLastSyncDate(source) {
  const { data: emailRow } = await supabase
    .from('emails')
    .select('received_at')
    .eq('source', source)
    .order('received_at', { ascending: false })
    .limit(1)
    .single();

  if (emailRow?.received_at) return emailRow.received_at;

  const { data: runRow } = await supabase
    .from('ingestion_runs')
    .select('finished_at')
    .eq('source', source)
    .eq('status', 'success')
    .order('finished_at', { ascending: false })
    .limit(1)
    .single();

  return runRow?.finished_at ?? defaultSince();
}

// ─── Leads ───────────────────────────────────────────────────────────────────

function mapLeadToEmail(lead) {
  const customerName = [lead.firstName, lead.lastName].filter(Boolean).join(' ') || null;
  return {
    gmail_id: null,
    from_address: lead.emailAddress ?? null,
    from_name: customerName,
    subject: `Lead: ${customerName ?? 'Unknown'} — ${lead.vehicleOfInterest ?? 'No Vehicle'}`,
    body_text: lead.comments ?? null,
    received_at: lead.createdDate ? new Date(lead.createdDate).toISOString() : null,
    source: 'vinsolutions_lead',
    raw_json: lead,
  };
}

function mapLeadRecord(emailId, lead) {
  return {
    email_id: emailId,
    vinsolutions_lead_id: String(lead.leadId ?? lead.id),
    customer_name: [lead.firstName, lead.lastName].filter(Boolean).join(' ') || null,
    customer_email: lead.emailAddress ?? null,
    customer_phone: lead.phoneNumber ?? null,
    vehicle_interest: lead.vehicleOfInterest ?? null,
    lead_source: lead.leadSource ?? null,
    status: 'new',
  };
}

async function fetchAllLeadPages(client, since) {
  const dealerId = process.env.VINSOLUTIONS_DEALER_ID;
  const allLeads = [];
  let page = 1;

  do {
    const res = await retry(
      () => client.get('/leads', {
        params: {
          dealerId,
          startDate: since.split('T')[0],
          endDate: new Date().toISOString().split('T')[0],
          pageSize: PAGE_SIZE,
          page,
        },
      }),
      { label: `vinsolutions.leads page ${page}` }
    );

    const leads = res.data?.leads ?? res.data ?? [];
    if (!Array.isArray(leads) || leads.length === 0) break;

    allLeads.push(...leads);
    console.log(`[VinSolutions] Leads page ${page}: ${leads.length} records (total: ${allLeads.length})`);
    if (leads.length < PAGE_SIZE) break;
    page++;
  } while (true);

  return allLeads;
}

async function ingestLeads(client, since) {
  const runId = await startRun('vinsolutions_lead');

  try {
    const leads = await fetchAllLeadPages(client, since);

    if (leads.length === 0) {
      await finishRun(runId, { status: 'success', records_fetched: 0, records_new: 0, records_existing: 0 });
      return { fetched: 0, inserted: 0, errors: 0 };
    }

    const { results: emailRows, errors: emailErrors } = await pMap(
      leads,
      async (lead) => {
        const { data, error } = await supabase
          .from('emails')
          .insert(mapLeadToEmail(lead))
          .select('id')
          .single();
        if (error) throw new Error(error.message);
        return { id: data.id, lead };
      },
      { concurrency: FETCH_CONCURRENCY }
    );

    const leadRecords = emailRows.map(({ id, lead }) => mapLeadRecord(id, lead));
    let inserted = 0;
    let existing = 0;

    for (const batch of chunk(leadRecords, UPSERT_BATCH_SIZE)) {
      const { data, error } = await supabase
        .from('leads')
        .upsert(batch, { onConflict: 'vinsolutions_lead_id', ignoreDuplicates: true })
        .select('id');

      if (error) {
        console.error('[VinSolutions] Leads batch upsert error:', error.message);
      } else {
        inserted += data?.length ?? 0;
        existing += batch.length - (data?.length ?? 0);
      }
    }

    const errors = emailErrors.length;
    const status = errors > 0 && inserted === 0 ? 'failed' : errors > 0 ? 'partial' : 'success';
    await finishRun(runId, { status, records_fetched: leads.length, records_new: inserted, records_existing: existing });

    console.log(`[VinSolutions] Leads — fetched: ${leads.length}, new: ${inserted}, existing: ${existing}, errors: ${errors}`);
    return { fetched: leads.length, inserted, existing, errors };

  } catch (err) {
    await finishRun(runId, { status: 'failed', error_message: err.message });
    throw err;
  }
}

// ─── Texts / Conversations ───────────────────────────────────────────────────

function mapTextToEmail(msg) {
  const direction = msg.direction === 'inbound' ? 'customer' : 'dealer';
  const customerName = msg.customerName ?? msg.contactName ?? null;

  return {
    gmail_id: null,
    from_address: msg.customerPhone ?? msg.fromNumber ?? null,
    from_name: direction === 'inbound' ? customerName : 'Wallace Mazda',
    subject: `Text ${direction}: ${customerName ?? 'Unknown'} — ${msg.conversationId ?? ''}`,
    body_text: msg.body ?? msg.message ?? null,
    received_at: msg.sentAt ?? msg.createdDate
      ? new Date(msg.sentAt ?? msg.createdDate).toISOString()
      : null,
    source: 'vinsolutions_text',
    raw_json: msg,
  };
}

async function fetchAllTextPages(client, since) {
  const dealerId = process.env.VINSOLUTIONS_DEALER_ID;
  const allMessages = [];
  let page = 1;

  do {
    const res = await retry(
      () => client.get('/conversations/messages', {
        params: {
          dealerId,
          startDate: since.split('T')[0],
          endDate: new Date().toISOString().split('T')[0],
          pageSize: PAGE_SIZE,
          page,
        },
      }),
      { label: `vinsolutions.texts page ${page}` }
    );

    const messages = res.data?.messages ?? res.data ?? [];
    if (!Array.isArray(messages) || messages.length === 0) break;

    allMessages.push(...messages);
    console.log(`[VinSolutions] Texts page ${page}: ${messages.length} records (total: ${allMessages.length})`);
    if (messages.length < PAGE_SIZE) break;
    page++;
  } while (true);

  return allMessages;
}

async function ingestTexts(client, since) {
  const runId = await startRun('vinsolutions_text');

  try {
    const messages = await fetchAllTextPages(client, since);

    if (messages.length === 0) {
      await finishRun(runId, { status: 'success', records_fetched: 0, records_new: 0, records_existing: 0 });
      return { fetched: 0, inserted: 0, errors: 0 };
    }

    const records = messages.map(mapTextToEmail);
    let inserted = 0;
    let errors = 0;

    for (const batch of chunk(records, UPSERT_BATCH_SIZE)) {
      const { error } = await supabase.from('emails').insert(batch);
      if (error) {
        console.error('[VinSolutions] Texts batch insert error:', error.message);
        errors++;
      } else {
        inserted += batch.length;
      }
    }

    const status = errors > 0 && inserted === 0 ? 'failed' : errors > 0 ? 'partial' : 'success';
    await finishRun(runId, { status, records_fetched: messages.length, records_new: inserted, records_existing: 0 });

    console.log(`[VinSolutions] Texts — fetched: ${messages.length}, inserted: ${inserted}, errors: ${errors}`);
    return { fetched: messages.length, inserted, errors };

  } catch (err) {
    await finishRun(runId, { status: 'failed', error_message: err.message });
    throw err;
  }
}

// ─── Exports ─────────────────────────────────────────────────────────────────

async function fetchRecentLeads() {
  if (!process.env.VINSOLUTIONS_API_KEY) {
    console.log('[VinSolutions] No API key — skipping leads ingestion.');
    return { fetched: 0, inserted: 0, errors: 0 };
  }
  const since = await getLastSyncDate('vinsolutions_lead');
  return ingestLeads(buildClient(), since);
}

async function fetchRecentTexts() {
  if (!process.env.VINSOLUTIONS_API_KEY) {
    console.log('[VinSolutions] No API key — skipping texts ingestion.');
    return { fetched: 0, inserted: 0, errors: 0 };
  }
  const since = await getLastSyncDate('vinsolutions_text');
  return ingestTexts(buildClient(), since);
}

async function fetchRecentLeadsAndTexts() {
  const [leadsResult, textsResult] = await Promise.allSettled([
    fetchRecentLeads(),
    fetchRecentTexts(),
  ]);

  return {
    leads: leadsResult.status === 'fulfilled' ? leadsResult.value : { error: leadsResult.reason?.message },
    texts: textsResult.status === 'fulfilled' ? textsResult.value : { error: textsResult.reason?.message },
  };
}

module.exports = { fetchRecentLeads, fetchRecentTexts, fetchRecentLeadsAndTexts };
