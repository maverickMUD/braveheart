/**
 * equityDrafter.js — proactive outbound drafts for Mastermind equity/incentive prospects.
 *
 * Unlike ai/drafter.js (which REPLIES to inbound mail), this writes a first-touch
 * OUTBOUND email tailored to the prospect's segment, in Patrick's voice. It returns
 * { subject, body, to, to_name } for the dashboard modal — it does NOT send and does
 * NOT auto-write to Gmail (the human reviews, then uses Open-in-Gmail / Save Draft).
 *
 * Segments → angle:
 *   incentive_expiring  → urgency: private $X offer, expires <date>, redemption code
 *   payment_down        → newer <target> for the same or LOWER payment than current
 *   upgrade_cx5_cx50    → equity upgrade CX-5 → CX-50 (space, standard AWD, hybrid option)
 *   loyalty_rebuy       → loyalty re-up on the model they already love
 *   incentive_upgrade   → private $X toward a step up
 *   equity_upgrade      → general equity / lease-end
 */

'use strict';

const fs = require('fs');
const path = require('path');
const Anthropic = require('@anthropic-ai/sdk');
const { retry } = require('../ingestion/lib/utils');

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
const DRAFT_MODEL = process.env.ANTHROPIC_MODEL_SMART || 'claude-sonnet-4-5';

function loadStyleProfile() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, 'style-profile.json'), 'utf-8'));
  } catch { return null; }
}

function styleSection(profile) {
  if (!profile) return '';
  return `
PATRICK'S WRITING STYLE (match precisely — external/customer voice):
- Tone: ${profile.tone}
- Greeting: ${profile.greeting_style}
- Sign-off: ${profile.signoff_style}
- Sentences: ${profile.sentence_style}
- Avoid: ${profile.avoid}`;
}

const SYSTEM = `You are drafting a SHORT, warm, proactive outreach email on behalf of Patrick Harrington, General Manager at Wallace Mazda in Stuart, Florida (Treasure Coast).

This is OUTBOUND to an existing/past Mazda owner we already know — not a reply. The goal is one clear, low-pressure next step (call, text, or a visit), built around the specific reason for reaching out.

VOICE: professional but relaxed, human, never pushy or corporate. 3–6 short sentences. Action-first. Use their first name once.

HARD RULES:
- You MAY state a named, pre-approved private incentive amount and its expiration date — it is a real OEM offer for this customer.
- You MAY include the personalized Showroom offer link if provided.
- Do NOT promise or imply a specific out-the-door price, final monthly payment, APR, or financing terms.
- Do NOT mention competitor names or inventory counts.
- When referencing a "lower payment," frame it as a possibility to explore together, not a guarantee.

SIGN-OFF (always exactly this, nothing after it):
--
Patrick Harrington
General Manager
Wallace Mazda
772.288.1999 - Office

OUTPUT: valid JSON only, no markdown, no preamble:
{"subject": "...", "body": "full plain-text email body"}`;

const SEGMENT_GUIDANCE = {
  incentive_expiring: (p) =>
    `ANGLE — Expiring private offer (urgency, but friendly). ${p.first_name} has a private Mazda offer of $${fmtAmt(p.incentive_amount)} toward a new ${targetStr(p)}${p.incentive_expiration ? `, and it expires ${prettyDate(p.incentive_expiration)}` : ''}. Lead with the offer and the deadline. ${p.redemption_code ? `Mention they can reference code ${p.redemption_code}.` : ''}`,
  payment_down: (p) =>
    `ANGLE — Newer car, same-or-lower payment. ${p.first_name} currently pays about $${fmtAmt(p.current_payment)}/mo on their ${currentStr(p)}. A new ${targetStr(p)} could likely come in around the same or a lower payment. Frame the lower payment as worth exploring together, not a promise.${p.incentive_amount ? ` They also have a $${fmtAmt(p.incentive_amount)} private offer available.` : ''}`,
  upgrade_cx5_cx50: (p) =>
    `ANGLE — Equity upgrade CX-5 → CX-50. ${p.first_name}'s ${currentStr(p)} is likely worth more than they owe right now — a great moment to step up to the roomier CX-50 (standard AWD, available hybrid) near their current payment.${p.incentive_amount ? ` Plus a $${fmtAmt(p.incentive_amount)} private offer.` : ''}`,
  loyalty_rebuy: (p) =>
    `ANGLE — Loyalty re-up. ${p.first_name} already drives a ${currentStr(p)}. Invite them to step into the newest ${targetStr(p)}.${p.incentive_amount ? ` They have a $${fmtAmt(p.incentive_amount)} private offer to make it easy.` : ''}${p.contract_end_date ? ` Their lease/term is coming due ${prettyDate(p.contract_end_date)}.` : ''}`,
  incentive_upgrade: (p) =>
    `ANGLE — Private offer toward a step up. ${p.first_name} has a $${fmtAmt(p.incentive_amount)} private Mazda offer toward a new ${targetStr(p)}. Invite them in to take advantage.`,
  equity_upgrade: (p) =>
    `ANGLE — Equity / lease-end check-in. Reach out to ${p.first_name} about their ${currentStr(p)} — strong time to look at a new ${targetStr(p)}.${p.incentive_amount ? ` A $${fmtAmt(p.incentive_amount)} private offer is available.` : ''}`,
};

function fmtAmt(n) { return n != null ? Number(n).toLocaleString('en-US', { maximumFractionDigits: 0 }) : ''; }
function prettyDate(d) {
  const dt = new Date(d);
  return isNaN(dt) ? d : dt.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}
function currentStr(p) { return [p.current_year, p.current_make, p.current_model].filter(Boolean).join(' ') || 'current Mazda'; }
function targetStr(p)  { return [p.target_year, p.target_make, p.target_model].filter(Boolean).join(' ') || 'new Mazda'; }

function buildUserPrompt(p) {
  const guidance = (SEGMENT_GUIDANCE[p.segment] || SEGMENT_GUIDANCE.equity_upgrade)(p);
  const lines = [
    guidance,
    '',
    'CUSTOMER FACTS:',
    `- Name: ${p.full_name ?? p.first_name ?? 'Customer'}`,
    `- Current vehicle: ${currentStr(p)}`,
    `- Vehicle of interest: ${targetStr(p)}`,
    p.current_payment != null ? `- Current payment: ~$${fmtAmt(p.current_payment)}/mo` : null,
    p.replacement_payment != null ? `- Estimated replacement payment: ~$${fmtAmt(p.replacement_payment)}/mo` : null,
    p.bps != null ? `- Mastermind buy-likelihood (BPS): ${p.bps}/100 (very high — they are likely in-market)` : null,
    p.incentive_amount != null ? `- Private incentive: $${fmtAmt(p.incentive_amount)}${p.incentive_expiration ? `, expires ${prettyDate(p.incentive_expiration)}` : ''}` : null,
    p.redemption_code ? `- Redemption code: ${p.redemption_code}` : null,
    p.showroom_link ? `- Personalized Showroom link (include it): ${p.showroom_link}` : null,
    p.deal_type ? `- Deal type: ${p.deal_type}` : null,
    '',
    p.spanish_candidate ? 'WRITE THE ENTIRE EMAIL IN SPANISH (natural, warm Latin-American Spanish). Keep the signature block in English exactly as specified.' : 'Write in English.',
  ].filter(Boolean);
  return lines.join('\n');
}

async function generateEquityDraft(prospect) {
  const system = SYSTEM + styleSection(loadStyleProfile());

  const response = await retry(
    () => anthropic.messages.create({
      model: DRAFT_MODEL,
      max_tokens: 900,
      system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: buildUserPrompt(prospect) }],
    }),
    { attempts: 3, baseDelay: 1000, label: `equityDraft(${prospect.id})` }
  );

  const raw = response.content[0]?.text ?? '';
  let draft;
  try {
    draft = JSON.parse(raw.replace(/```json|```/g, '').trim());
  } catch {
    throw new Error(`Failed to parse equity draft JSON: ${raw.slice(0, 200)}`);
  }

  return {
    subject: draft.subject,
    body: draft.body,
    to: prospect.email,
    to_name: prospect.full_name,
    vehicle: targetStr(prospect),
    segment: prospect.segment,
  };
}

module.exports = { generateEquityDraft, buildUserPrompt };
