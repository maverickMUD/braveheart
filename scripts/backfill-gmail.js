/**
 * backfill-gmail.js — Pull older Gmail history into the database
 *
 * Run: node scripts/backfill-gmail.js [days]
 *   days = how many days back to fetch (default: 90)
 *
 * Examples:
 *   node scripts/backfill-gmail.js        ← last 90 days
 *   node scripts/backfill-gmail.js 180    ← last 6 months
 *   node scripts/backfill-gmail.js 365    ← last year
 */

require('dotenv').config();
const { fetchRecentEmails } = require('../src/ingestion/gmail');
const { supabase } = require('../src/db/supabase');

const DAYS_BACK = parseInt(process.argv[2] ?? '90', 10);

async function run() {
  console.log(`\n━━━ Gmail Backfill: last ${DAYS_BACK} days ━━━\n`);

  // Temporarily override the sync timestamp so gmail.js fetches from further back
  const since = Math.floor((Date.now() - DAYS_BACK * 86400 * 1000) / 1000);
  const sinceDate = new Date(since * 1000).toISOString().slice(0, 10);
  console.log(`Fetching emails since: ${sinceDate}\n`);

  // Delete the ingestion_runs record so getLastSyncTimestamp falls through to our injected value
  // Actually — override by inserting a dummy oldest email lookup
  // Simpler: just call Gmail API directly with our date
  const { google } = require('googleapis');
  const { chunk, retry, pMap } = require('../src/ingestion/lib/utils');
  const { startRun, finishRun } = require('../src/ingestion/lib/runLogger');

  const client = new google.auth.OAuth2(
    process.env.GMAIL_CLIENT_ID,
    process.env.GMAIL_CLIENT_SECRET,
    process.env.GMAIL_REDIRECT_URI
  );
  client.setCredentials({ refresh_token: process.env.GMAIL_REFRESH_TOKEN });
  const gmail = google.gmail({ version: 'v1', auth: client });

  const query = `in:inbox after:${since}`;
  console.log(`Gmail query: "${query}"`);

  // List all message IDs
  const ids = [];
  let pageToken;
  do {
    const res = await retry(
      () => gmail.users.messages.list({ userId: 'me', maxResults: 500, q: query, pageToken }),
      { label: 'gmail.list' }
    );
    const messages = res.data.messages ?? [];
    ids.push(...messages.map(m => m.id));
    pageToken = res.data.nextPageToken;
    process.stdout.write(`\rFound ${ids.length} message IDs...`);
  } while (pageToken);

  console.log(`\nTotal message IDs found: ${ids.length}`);

  if (ids.length === 0) {
    console.log('No messages found in this date range.');
    return;
  }

  // Check which IDs are already in the DB to avoid re-fetching
  const batchSize = 100;
  const existingIds = new Set();
  for (let i = 0; i < ids.length; i += batchSize) {
    const batch = ids.slice(i, i + batchSize);
    const { data } = await supabase
      .from('emails')
      .select('gmail_id')
      .in('gmail_id', batch);
    (data ?? []).forEach(r => existingIds.add(r.gmail_id));
  }

  const newIds = ids.filter(id => !existingIds.has(id));
  console.log(`Already in DB: ${existingIds.size}  |  New to fetch: ${newIds.length}\n`);

  if (newIds.length === 0) {
    console.log('All messages already in database. Nothing to do.');
    return;
  }

  // HTML stripper (same as gmail.js)
  function stripHtml(html) {
    return html
      .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
      .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<\/?(p|div|h[1-6]|br|tr|li|section|article|header|footer|blockquote)[^>]*>/gi, '\n')
      .replace(/<\/?td[^>]*>/gi, ' ')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
      .replace(/&#\d+;/g, ' ').replace(/[ \t]+/g, ' ').replace(/\n[ \t]+/g, '\n')
      .replace(/\n{3,}/g, '\n\n').trim();
  }

  function extractBody(payload) {
    if (!payload) return null;
    if (payload.mimeType === 'text/plain' && payload.body?.data)
      return Buffer.from(payload.body.data, 'base64').toString('utf-8');
    if (payload.parts) {
      for (const part of payload.parts) { const t = extractBody(part); if (t) return t; }
    }
    if (payload.mimeType === 'text/html' && payload.body?.data)
      return stripHtml(Buffer.from(payload.body.data, 'base64').toString('utf-8'));
    return null;
  }

  function parseFrom(raw) {
    if (!raw) return { name: null, address: null };
    const m = raw.match(/^(.*?)\s*<(.+?)>$/);
    if (m) return { name: m[1].trim(), address: m[2].trim() };
    return { name: null, address: raw.trim() };
  }

  function parseHeader(headers, name) {
    return headers.find(h => h.name.toLowerCase() === name.toLowerCase())?.value ?? null;
  }

  // Fetch and upsert in batches
  const CONCURRENCY = 10;
  let inserted = 0;
  let errors = 0;

  const { results, errors: fetchErrors } = await pMap(
    newIds,
    async (id) => {
      const res = await retry(
        () => gmail.users.messages.get({ userId: 'me', id, format: 'full' }),
        { label: `gmail.get(${id})` }
      );
      return res.data;
    },
    { concurrency: CONCURRENCY }
  );

  console.log(`Fetched ${results.length} messages (${fetchErrors.length} errors)\n`);

  const records = results.map(msg => {
    const headers = msg.payload?.headers ?? [];
    const fromRaw = parseHeader(headers, 'From');
    const { name: fromName, address: fromAddress } = parseFrom(fromRaw);
    const dateHeader = parseHeader(headers, 'Date');
    return {
      gmail_id: msg.id,
      from_address: fromAddress,
      from_name: fromName,
      subject: parseHeader(headers, 'Subject'),
      body_text: extractBody(msg.payload),
      received_at: dateHeader ? new Date(dateHeader).toISOString() : null,
      source: 'gmail',
      raw_json: msg,
    };
  });

  // Upsert in batches
  for (const batch of chunk(records, 100)) {
    const { data, error } = await supabase
      .from('emails')
      .upsert(batch, { onConflict: 'gmail_id', ignoreDuplicates: true })
      .select('id');

    if (error) {
      console.error('Batch upsert error:', error.message);
      errors += batch.length;
    } else {
      inserted += data?.length ?? 0;
      process.stdout.write(`\rInserted: ${inserted} / ${records.length}...`);
    }
  }

  console.log(`\n\n━━━ Done ━━━`);
  console.log(`New emails added to DB: ${inserted}`);
  console.log(`Errors: ${errors}`);
  console.log(`\nRun the ranker next to rank all new emails:`);
  console.log(`  node src/index.js   ← (restart the server, it will auto-rank)`);
}

run().catch(console.error);
