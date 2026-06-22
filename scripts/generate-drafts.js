/**
 * Backfill draft replies for all draftable ranked emails.
 *
 * Draftable = any email with a real human sender (not no-reply, Medallia, etc.)
 * Internal @wallaceautogroup.net emails get short military-brief drafts.
 * External emails get the full professional customer-facing draft.
 *
 * Run:
 *   node scripts/generate-drafts.js
 */
require('dotenv').config();
const { supabase } = require('../src/db/supabase');
const { generateDraft } = require('../src/ai/drafter');

function isDraftable(addr = '') {
  const a = addr.toLowerCase();
  if (a.startsWith('no-reply') || a.startsWith('noreply') || a.startsWith('donotreply')) return false;
  if (a.includes('medallia') || a.includes('dealersocket') || a.includes('vinsolutions')) return false;
  if (!a.includes('@')) return false;
  return true;
}

function isInternal(addr = '') {
  return addr.toLowerCase().includes('@wallaceautogroup.net');
}

async function main() {
  // Fetch ALL rankings (no priority filter)
  const { data: rankings, error } = await supabase
    .from('rankings')
    .select(`
      email_id,
      priority_label,
      is_sales_lead,
      importance_score,
      urgency_score,
      ai_summary,
      suggested_action,
      market_context,
      emails ( id, from_address, from_name, subject, body_text, received_at, source )
    `)
    .order('importance_score', { ascending: false });

  if (error) { console.error('Failed to fetch rankings:', error.message); process.exit(1); }

  // Get email IDs that already have a non-dismissed draft
  const { data: existing } = await supabase
    .from('actions')
    .select('email_id')
    .eq('action_type', 'reply_draft')
    .neq('status', 'dismissed');

  const draftedIds = new Set((existing ?? []).map(d => d.email_id));

  const all       = (rankings ?? []).filter(r => r.emails);
  const drafted   = all.filter(r => draftedIds.has(r.email_id));
  const automated = all.filter(r => !draftedIds.has(r.email_id) && !isDraftable(r.emails.from_address));
  const eligible  = all.filter(r => !draftedIds.has(r.email_id) && isDraftable(r.emails.from_address));

  const internalCount = eligible.filter(r => isInternal(r.emails.from_address)).length;
  const externalCount = eligible.length - internalCount;

  console.log(`\nTotal ranked emails:     ${all.length}`);
  console.log(`Already drafted:         ${drafted.length}`);
  console.log(`Automated (skipped):     ${automated.length}`);
  console.log(`Eligible for drafts:     ${eligible.length} (${externalCount} external, ${internalCount} internal)\n`);

  if (eligible.length === 0) {
    console.log('Nothing to draft. All emails already have drafts or are automated senders.');
    return;
  }

  let success = 0;
  let failed = 0;

  for (const r of eligible) {
    try {
      const result = await generateDraft(r.emails, r);
      if (result) {
        success++;
        const tag = isInternal(r.emails.from_address) ? '[int]' : '[ext]';
        console.log(`✓ ${tag} ${r.priority_label.padEnd(4)} | ${r.emails.subject?.slice(0, 65) ?? '(no subject)'}`);
      }
    } catch (err) {
      failed++;
      console.error(`✗ ${r.emails.subject?.slice(0, 40)} — ${err.message}`);
    }
  }

  console.log(`\nDone — drafted: ${success}, failed: ${failed}`);
}

main().catch(console.error);
