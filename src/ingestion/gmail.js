const { google } = require('googleapis');
const { supabase } = require('../db/supabase');
const { chunk, retry, pMap } = require('./lib/utils');
const { startRun, finishRun } = require('./lib/runLogger');

const SOURCE = 'gmail';
const FETCH_CONCURRENCY = 10; // Gmail quota: 250 units/sec; messages.get = 5 units → safe at 10 parallel
const UPSERT_BATCH_SIZE = 100;
const PAGE_SIZE = 500;
const DEFAULT_LOOKBACK_DAYS = 30;

function getOAuthClient() {
  const client = new google.auth.OAuth2(
    process.env.GMAIL_CLIENT_ID,
    process.env.GMAIL_CLIENT_SECRET,
    process.env.GMAIL_REDIRECT_URI
  );
  client.setCredentials({ refresh_token: process.env.GMAIL_REFRESH_TOKEN });
  return client;
}

function parseHeader(headers, name) {
  return headers.find(h => h.name.toLowerCase() === name.toLowerCase())?.value ?? null;
}

function parseFromHeader(raw) {
  if (!raw) return { name: null, address: null };
  const match = raw.match(/^(.*?)\s*<(.+?)>$/);
  if (match) return { name: match[1].trim(), address: match[2].trim() };
  return { name: null, address: raw.trim() };
}

/**
 * Strip HTML to plain text — used as fallback for HTML-only emails
 * (VinSolutions/Motosnap lead notifications, AutoTrader wallet leads, etc.)
 */
function stripHtml(html) {
  return html
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    // Block elements → newline
    .replace(/<\/?(p|div|h[1-6]|br|tr|li|section|article|header|footer|blockquote)[^>]*>/gi, '\n')
    // Table cells → space separator so "Name: | John" becomes "Name:  John"
    .replace(/<\/?td[^>]*>/gi, ' ')
    // Strip remaining tags
    .replace(/<[^>]+>/g, '')
    // Decode common HTML entities
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#\d+;/g, ' ')
    // Normalize whitespace
    .replace(/[ \t]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractBody(payload) {
  if (!payload) return null;
  // Prefer plain text
  if (payload.mimeType === 'text/plain' && payload.body?.data) {
    return Buffer.from(payload.body.data, 'base64').toString('utf-8');
  }
  // Recurse into multipart containers — plain text found in parts takes priority
  if (payload.parts) {
    for (const part of payload.parts) {
      const text = extractBody(part);
      if (text) return text;
    }
  }
  // Fallback: HTML-only email — strip tags to get readable plain text
  if (payload.mimeType === 'text/html' && payload.body?.data) {
    const html = Buffer.from(payload.body.data, 'base64').toString('utf-8');
    return stripHtml(html);
  }
  return null;
}

function messageToRecord(msg) {
  const headers = msg.payload?.headers ?? [];
  const fromRaw = parseHeader(headers, 'From');
  const { name: fromName, address: fromAddress } = parseFromHeader(fromRaw);
  const dateHeader = parseHeader(headers, 'Date');

  return {
    gmail_id: msg.id,
    from_address: fromAddress,
    from_name: fromName,
    subject: parseHeader(headers, 'Subject'),
    body_text: extractBody(msg.payload),
    received_at: dateHeader ? new Date(dateHeader).toISOString() : null,
    source: SOURCE,
    raw_json: msg,
  };
}

// Returns unix seconds to use as the Gmail `after:` filter.
// Priority: MAX(received_at) from emails → last successful run finished_at → DEFAULT_LOOKBACK_DAYS
async function getLastSyncTimestamp() {
  const { data: emailRow } = await supabase
    .from('emails')
    .select('received_at')
    .eq('source', SOURCE)
    .order('received_at', { ascending: false })
    .limit(1)
    .single();

  if (emailRow?.received_at) {
    return Math.floor(new Date(emailRow.received_at).getTime() / 1000);
  }

  const { data: runRow } = await supabase
    .from('ingestion_runs')
    .select('finished_at')
    .eq('source', SOURCE)
    .eq('status', 'success')
    .order('finished_at', { ascending: false })
    .limit(1)
    .single();

  if (runRow?.finished_at) {
    return Math.floor(new Date(runRow.finished_at).getTime() / 1000);
  }

  return Math.floor((Date.now() - DEFAULT_LOOKBACK_DAYS * 86400 * 1000) / 1000);
}

async function listAllIds(gmail, query) {
  const ids = [];
  let pageToken;

  do {
    const res = await retry(
      () => gmail.users.messages.list({ userId: 'me', maxResults: PAGE_SIZE, q: query, pageToken }),
      { label: 'gmail.list' }
    );
    const messages = res.data.messages ?? [];
    ids.push(...messages.map(m => m.id));
    pageToken = res.data.nextPageToken;
    console.log(`[Gmail] Listed ${ids.length} IDs so far...`);
  } while (pageToken);

  return ids;
}

async function fetchMessage(gmail, id) {
  const res = await retry(
    () => gmail.users.messages.get({ userId: 'me', id, format: 'full' }),
    { label: `gmail.get(${id})` }
  );
  return res.data;
}

async function batchUpsert(records) {
  let inserted = 0;
  let existing = 0;

  for (const batch of chunk(records, UPSERT_BATCH_SIZE)) {
    const { data, error } = await supabase
      .from('emails')
      .upsert(batch, { onConflict: 'gmail_id', ignoreDuplicates: true })
      .select('id');

    if (error) {
      console.error('[Gmail] Batch upsert error:', error.message);
    } else {
      inserted += data?.length ?? 0;
      existing += batch.length - (data?.length ?? 0);
    }
  }

  return { inserted, existing };
}

async function fetchRecentEmails({ maxResults } = {}) {
  const runId = await startRun(SOURCE);

  try {
    const auth = getOAuthClient();
    const gmail = google.gmail({ version: 'v1', auth });

    const since = await getLastSyncTimestamp();
    const query = `in:inbox after:${since}`;
    console.log(`[Gmail] Query: "${query}"`);

    let ids = await listAllIds(gmail, query);
    if (maxResults) ids = ids.slice(0, maxResults);

    if (ids.length === 0) {
      console.log('[Gmail] No new messages.');
      await finishRun(runId, { status: 'success', records_fetched: 0, records_new: 0, records_existing: 0 });
      return { fetched: 0, inserted: 0, errors: 0 };
    }

    console.log(`[Gmail] Fetching ${ids.length} messages (concurrency: ${FETCH_CONCURRENCY})...`);
    const { results: messages, errors } = await pMap(
      ids,
      id => fetchMessage(gmail, id),
      { concurrency: FETCH_CONCURRENCY }
    );

    const records = messages.map(messageToRecord);
    const { inserted, existing } = await batchUpsert(records);

    const status = errors.length > 0 && inserted === 0 ? 'failed' : errors.length > 0 ? 'partial' : 'success';
    await finishRun(runId, {
      status,
      records_fetched: messages.length,
      records_new: inserted,
      records_existing: existing,
    });

    console.log(`[Gmail] Done — fetched: ${messages.length}, new: ${inserted}, existing: ${existing}, errors: ${errors.length}`);
    return { fetched: messages.length, inserted, existing, errors: errors.length };

  } catch (err) {
    await finishRun(runId, { status: 'failed', error_message: err.message });
    throw err;
  }
}

module.exports = { fetchRecentEmails };
