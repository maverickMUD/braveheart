/**
 * backfill-html-bodies.js
 *
 * Re-extracts body_text for emails where body_text is NULL but raw_json
 * has an HTML body. Runs once to fix existing HTML-only emails
 * (Motosnap/VinSolutions leads, AutoTrader wallet leads, etc.)
 *
 * Run: node scripts/backfill-html-bodies.js
 */

require('dotenv').config();
const { supabase } = require('../src/db/supabase');

// Inline the updated stripHtml + extractBody so we don't depend on server state
function stripHtml(html) {
  return html
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<\/?(p|div|h[1-6]|br|tr|li|section|article|header|footer|blockquote)[^>]*>/gi, '\n')
    .replace(/<\/?td[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#\d+;/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractBody(payload) {
  if (!payload) return null;
  if (payload.mimeType === 'text/plain' && payload.body?.data) {
    return Buffer.from(payload.body.data, 'base64').toString('utf-8');
  }
  if (payload.parts) {
    for (const part of payload.parts) {
      const text = extractBody(part);
      if (text) return text;
    }
  }
  if (payload.mimeType === 'text/html' && payload.body?.data) {
    const html = Buffer.from(payload.body.data, 'base64').toString('utf-8');
    return stripHtml(html);
  }
  return null;
}

async function run() {
  console.log('Fetching emails with null body_text...');

  // Get all emails with no body_text but with raw_json
  const { data: emails, error } = await supabase
    .from('emails')
    .select('id, from_address, subject, raw_json')
    .is('body_text', null)
    .not('raw_json', 'is', null)
    .limit(500);

  if (error) { console.error('Error:', error.message); return; }

  console.log(`Found ${emails?.length ?? 0} emails with null body_text`);
  if (!emails?.length) { console.log('Nothing to backfill.'); return; }

  let updated = 0;
  let skipped = 0;

  for (const email of emails) {
    const body = extractBody(email.raw_json?.payload);
    if (!body || body.trim().length < 10) {
      skipped++;
      continue;
    }

    const { error: updateErr } = await supabase
      .from('emails')
      .update({ body_text: body })
      .eq('id', email.id);

    if (updateErr) {
      console.error(`  ✗ Failed to update ${email.id}:`, updateErr.message);
    } else {
      updated++;
      console.log(`  ✓ Updated: ${email.from_address?.slice(0, 35)} | ${email.subject?.slice(0, 50)}`);
    }
  }

  console.log(`\nDone. Updated: ${updated}, Skipped (no extractable body): ${skipped}`);
}

run().catch(console.error);
