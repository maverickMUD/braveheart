/**
 * gmCta.js — General-Manager-level outbound CTA, authored from a customer's OWN
 * context (their inbound email or CRM lead) + the dealership's LIVE inventory.
 *
 * Flow: take what the customer told us (their message / vehicle of interest), find the
 * best-matching real, on-the-lot vehicles, and have Claude write a short, personal note
 * in Patrick's voice that names a specific available vehicle, links it, and gives the
 * customer a DIRECT line back to the GM (call/text/reply).
 *
 * Like the rest of the platform this NEVER sends. It returns { subject, body, ... } for
 * the one-click review modal; the human sends from Gmail. (See ai/actions.js blockSend.)
 */

'use strict';

const fs = require('fs');
const path = require('path');
const Anthropic = require('@anthropic-ai/sdk');
const { retry } = require('../ingestion/lib/utils');
const { getInventory } = require('../integrations/inventoryCache');
const { parseInterest, matchVehicles } = require('../lib/inventoryMatch');

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
const DRAFT_MODEL = process.env.ANTHROPIC_MODEL_SMART || 'claude-sonnet-4-5';

// Patrick's direct lines — configurable, with sensible defaults.
const GM_NAME   = process.env.GM_NAME   || 'Patrick Harrington';
const GM_PHONE  = process.env.GM_PHONE  || '772.288.1999';
const GM_CELL   = process.env.GM_CELL   || '';            // optional direct cell / text line
const DEALER    = process.env.GM_DEALER || 'Wallace Mazda';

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

const directLine = GM_CELL
  ? `${GM_PHONE} (Office) · ${GM_CELL} (direct cell/text)`
  : `${GM_PHONE} - Office`;

const SYSTEM = `You are drafting a SHORT, warm, PERSONAL outreach email from ${GM_NAME}, General Manager of ${DEALER} in Stuart, Florida (Treasure Coast). This goes out under the GM's own name — it is a General-Manager-level touch, so it should feel personal and senior, not like a marketing blast.

You are writing to a specific customer using THEIR OWN context (something they emailed us or told us as a lead). Reference what they actually want. If we have a real matching vehicle on the lot, name it specifically (year, model, trim, color) and include its link. Give them a clear, easy, DIRECT way to reach the GM back.

VOICE: professional but relaxed, human, never pushy or corporate. 4–7 short sentences. Use their first name once. Lead with their interest, not with us.

HARD RULES:
- Reference ONLY vehicles from the "MATCHING INVENTORY" block below. Never invent a vehicle, VIN, color, or price.
- You MAY name a vehicle's year/model/trim/color and include its link. You MAY mention MSRP if given, clearly labeled as MSRP.
- Do NOT promise or imply a specific out-the-door price, final monthly payment, APR, discount, or financing terms.
- If there is no matching inventory, do NOT fabricate one — instead offer to find/source the exact vehicle they want and invite them in.
- Do NOT mention competitor names or our total inventory counts.
- Give a direct next step back to the GM: reply to this email (it reaches the GM directly), or call/text the GM line.

SIGN-OFF (use exactly this block, nothing after it):
--
${GM_NAME}
General Manager
${DEALER}
${directLine}

OUTPUT: valid JSON only, no markdown, no preamble:
{"subject": "...", "body": "full plain-text email body"}`;

function firstName(name) {
  const n = String(name ?? '').trim();
  if (!n) return 'there';
  // "Last, First" or "First Last"
  if (n.includes(',')) return n.split(',')[1].trim().split(/\s+/)[0] || 'there';
  return n.split(/\s+/)[0];
}

function vehicleLine(v) {
  const bits = [v.display_name];
  if (v.ext_color) bits.push(v.ext_color);
  if (v.price) bits.push(`MSRP $${Number(v.price).toLocaleString()}`);
  if (v.stock_number) bits.push(`stock ${v.stock_number}`);
  bits.push(v.in_stock ? 'in stock' : v.in_transit ? 'arriving soon' : 'available');
  let line = `- ${bits.join(' · ')}`;
  if (v.vdp_url) line += `\n    link: ${v.vdp_url}`;
  return line;
}

function buildUserPrompt(ctx, matches) {
  const lines = [
    `CUSTOMER: ${ctx.to_name || firstName(ctx.to_name) || 'Customer'} (use first name "${firstName(ctx.to_name)}")`,
    ctx.current_vehicle ? `THEY CURRENTLY DRIVE: ${ctx.current_vehicle}` : null,
    ctx.source ? `SOURCE: ${ctx.source}` : null,
    '',
    'WHAT THE CUSTOMER TOLD US (their own words / context — anchor the email to this):',
    `"""${(ctx.message || ctx.stated_interest || '').toString().slice(0, 1500).trim() || '(no message text — reach out based on their vehicle of interest)'}"""`,
    '',
  ];
  if (matches.length) {
    lines.push('MATCHING INVENTORY (real, on our lot right now — reference one or two, best first):');
    lines.push(...matches.map(vehicleLine));
  } else {
    lines.push('MATCHING INVENTORY: none on the lot right now. Offer to locate/source the exact vehicle they want and invite them in — do NOT invent a vehicle.');
  }
  lines.push('', ctx.spanish ? 'WRITE THE ENTIRE EMAIL IN SPANISH (natural, warm). Keep the signature block in English exactly as specified.' : 'Write in English.');
  return lines.filter(l => l !== null).join('\n');
}

/**
 * Build a GM CTA draft from a customer context.
 * ctx: { to, to_name, message?, stated_interest?, current_vehicle?, source?, spanish? }
 * returns { subject, body, to, to_name, matches: [...], interest }
 */
async function generateGmCta(ctx, { inventory = null } = {}) {
  // Parse interest from what they SAID (not their trade-in).
  const interest = parseInterest([ctx.stated_interest, ctx.message].filter(Boolean).join('. '));
  // If they named a different model than the one they drive, it's an upgrade — don't
  // target the car they already own (which their message often mentions).
  if (ctx.current_vehicle) {
    const cur = parseInterest(ctx.current_vehicle).models;
    if (cur.length && interest.models.length > cur.length) {
      interest.models = interest.models.filter(m => !cur.includes(m));
    }
  }

  const vehicles = inventory ?? (await getInventory()).vehicles;
  const matches = matchVehicles(vehicles, interest, { limit: 6 });

  const system = SYSTEM + styleSection(loadStyleProfile());
  const response = await retry(
    () => anthropic.messages.create({
      model: DRAFT_MODEL,
      max_tokens: 1000,
      system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: buildUserPrompt(ctx, matches) }],
    }),
    { attempts: 3, baseDelay: 1000, label: `gmCta(${ctx.to || 'customer'})` }
  );

  const raw = response.content[0]?.text ?? '';
  let draft;
  try {
    draft = JSON.parse(raw.replace(/```json|```/g, '').trim());
  } catch {
    throw new Error(`Failed to parse GM CTA JSON: ${raw.slice(0, 200)}`);
  }

  return {
    subject: draft.subject,
    body: draft.body,
    to: ctx.to,
    to_name: ctx.to_name,
    interest,
    matches: matches.map(v => ({
      vin: v.vin, display_name: v.display_name, trim: v.trim, ext_color: v.ext_color,
      price: v.price, stock_number: v.stock_number, vdp_url: v.vdp_url,
      in_stock: v.in_stock, in_transit: v.in_transit, score: v._score,
    })),
  };
}

module.exports = { generateGmCta, buildUserPrompt, firstName };
