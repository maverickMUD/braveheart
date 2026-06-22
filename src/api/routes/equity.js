/**
 * Equity / Mastermind API routes  (mounted at /api/equity)
 *
 *  GET  /api/equity                 — ranked prospects (filters: tier, segment, list, orphan, expiring, search)
 *  GET  /api/equity/stats           — tier/segment counts, $ expiring buckets, orphan count
 *  GET  /api/equity/worklist        — today's actionable list (NOW + due + expiring + orphans)
 *  POST /api/equity/import          — { csv, preview }  import a Mastermind CSV (loyalty or incentive)
 *  POST /api/equity/:id/assign      — { salesperson } claim an orphan / reassign
 *  POST /api/equity/:id/draft       — generate an AI outreach draft (returns subject/body)
 *  POST /api/equity/:id/touch       — { channel, outcome, notes } log a touch + advance cadence
 *  POST /api/equity/:id/consent     — { sms_consent, email_consent, do_not_contact } compliance
 *  POST /api/equity/:id/status      — { status } new|working|appointment|sold|lost|expired
 *  POST /api/equity/rescore         — recompute scores/tiers for all prospects (daily / post-import)
 */

'use strict';

const { Router } = require('express');
const { supabase } = require('../../db/supabase');
const { importMastermind } = require('../../ingestion/mastermind');
const { scoreProspect } = require('../../ai/equityScore');
const { generateEquityDraft } = require('../../ai/equityDrafter');
const cadence = require('../../ingestion/cadence');
const compliance = require('../../lib/compliance');

const router = Router();

const SEGMENT_META = {
  incentive_expiring: { label: 'Incentive Expiring', icon: '⏳' },
  payment_down:       { label: 'Payment Down',       icon: '📉' },
  upgrade_cx5_cx50:   { label: 'CX-5 → CX-50',        icon: '⬆️' },
  loyalty_rebuy:      { label: 'Loyalty Re-up',       icon: '🔁' },
  incentive_upgrade:  { label: 'Incentive Upgrade',   icon: '🎁' },
  equity_upgrade:     { label: 'Equity Upgrade',      icon: '💲' },
};
const TIER_ORDER = { NOW: 0, HOT: 1, WARM: 2, NURTURE: 3 };

/** Recompute live derived fields for display (keeps urgency fresh as dates pass). */
function enrich(p, now) {
  const s = scoreProspect(p, now);
  return {
    ...p,
    priority_score: s.priority_score,
    priority_tier:  s.priority_tier,
    segment:        s.segment,
    payment_delta:  s.payment_delta,
    days_to_expiration: s.days_to_expiration,
    days_to_lease_end:  s.days_to_lease_end,
    is_due:      cadence.isDue(p, now),
    is_stalled:  cadence.isStalled(p, now),
    next_channel: cadence.currentStep(p)?.channel ?? null,
    text_block:  compliance.textBlockReason(p, now),
    can_email:   compliance.canEmail(p),
    can_call:    compliance.canCall(p),
    segment_meta: SEGMENT_META[s.segment] ?? null,
  };
}

// ─── List ───────────────────────────────────────────────────────────────────────

router.get('/', async (req, res) => {
  try {
    const { tier, segment, list, orphan, expiring, search, status, limit = 1000 } = req.query;
    let q = supabase.from('equity_prospects').select('*').limit(Math.min(Number(limit), 2000));
    if (list)   q = q.eq('list_type', list);
    if (status) q = q.eq('status', status);
    if (segment) q = q.eq('segment', segment);
    if (orphan === 'true') q = q.eq('is_orphan', true);

    const { data, error } = await q;
    if (error) return res.status(500).json({ error: error.message });

    const now = new Date();
    let rows = (data ?? []).map(p => enrich(p, now));

    if (tier)     rows = rows.filter(r => r.priority_tier === tier);
    if (expiring) {
      const within = Number(expiring);
      rows = rows.filter(r => r.days_to_expiration != null && r.days_to_expiration >= 0 && r.days_to_expiration <= within);
    }
    if (search) {
      const s = String(search).toLowerCase();
      rows = rows.filter(r =>
        (r.full_name ?? '').toLowerCase().includes(s) ||
        (r.current_model ?? '').toLowerCase().includes(s) ||
        (r.target_model ?? '').toLowerCase().includes(s) ||
        (r.email ?? '').toLowerCase().includes(s) ||
        (r.redemption_code ?? '').toLowerCase().includes(s));
    }

    rows.sort((a, b) =>
      (TIER_ORDER[a.priority_tier] - TIER_ORDER[b.priority_tier]) ||
      (b.priority_score - a.priority_score));

    res.json({ prospects: rows, total: rows.length, segmentMeta: SEGMENT_META });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Stats ────────────────────────────────────────────────────────────────────────

router.get('/stats', async (req, res) => {
  try {
    const { data, error } = await supabase.from('equity_prospects').select('*');
    if (error) return res.status(500).json({ error: error.message });

    const now = new Date();
    const byTier = { NOW: 0, HOT: 0, WARM: 0, NURTURE: 0 };
    const bySegment = {};
    let orphans = 0, dueNow = 0, stalled = 0;
    let expiring7 = 0, expiring7Dollars = 0, expiring30Dollars = 0, incentiveTotal = 0;

    for (const p of (data ?? [])) {
      const e = enrich(p, now);
      byTier[e.priority_tier] = (byTier[e.priority_tier] ?? 0) + 1;
      bySegment[e.segment] = (bySegment[e.segment] ?? 0) + 1;
      if (e.is_orphan) orphans++;
      if (e.is_due) dueNow++;
      if (e.is_stalled) stalled++;
      if (p.incentive_amount) {
        incentiveTotal += Number(p.incentive_amount);
        if (e.days_to_expiration != null && e.days_to_expiration >= 0) {
          if (e.days_to_expiration <= 7)  { expiring7++; expiring7Dollars += Number(p.incentive_amount); }
          if (e.days_to_expiration <= 30) { expiring30Dollars += Number(p.incentive_amount); }
        }
      }
    }

    res.json({
      total: data?.length ?? 0,
      byTier, bySegment, orphans, dueNow, stalled,
      expiring7, expiring7Dollars, expiring30Dollars, incentiveTotal,
      segmentMeta: SEGMENT_META,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Worklist (today) ──────────────────────────────────────────────────────────────

router.get('/worklist', async (req, res) => {
  try {
    const { data, error } = await supabase.from('equity_prospects').select('*');
    if (error) return res.status(500).json({ error: error.message });

    const now = new Date();
    const rows = (data ?? [])
      .map(p => enrich(p, now))
      .filter(r => !['sold', 'lost', 'expired'].includes(r.status) && !r.do_not_contact);

    const sortByScore = (a, b) => b.priority_score - a.priority_score;
    const expiringSoon = rows.filter(r => r.days_to_expiration != null && r.days_to_expiration >= 0 && r.days_to_expiration <= 8).sort(sortByScore);
    const orphans      = rows.filter(r => r.is_orphan).sort(sortByScore);
    const dueTouches   = rows.filter(r => r.is_due).sort(sortByScore);
    const stalled      = rows.filter(r => r.is_stalled).sort(sortByScore);

    res.json({
      generatedAt: now.toISOString(),
      expiringSoon: { count: expiringSoon.length, dollars: expiringSoon.reduce((s, r) => s + Number(r.incentive_amount || 0), 0), prospects: expiringSoon },
      orphans:      { count: orphans.length, prospects: orphans.slice(0, 200) },
      dueTouches:   { count: dueTouches.length, prospects: dueTouches.slice(0, 200) },
      stalled:      { count: stalled.length, prospects: stalled.slice(0, 200) },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Import ──────────────────────────────────────────────────────────────────────

router.post('/import', async (req, res) => {
  try {
    const { csv, preview = false, sourceFile = null } = req.body ?? {};
    if (!csv || typeof csv !== 'string') return res.status(400).json({ error: 'Missing csv field.' });
    const result = await importMastermind(csv, { preview, sourceFile });
    if (result.error && !result.count) return res.status(400).json(result);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Per-prospect actions ──────────────────────────────────────────────────────────

async function getProspect(id) {
  const { data } = await supabase.from('equity_prospects').select('*').eq('id', id).maybeSingle();
  return data;
}

router.post('/:id/assign', async (req, res) => {
  const { salesperson } = req.body ?? {};
  if (!salesperson) return res.status(400).json({ error: 'salesperson required' });
  const { error } = await supabase
    .from('equity_prospects')
    .update({ assigned_to: salesperson, is_orphan: false, updated_at: new Date().toISOString() })
    .eq('id', req.params.id);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ ok: true });
});

router.post('/:id/draft', async (req, res) => {
  try {
    const p = await getProspect(req.params.id);
    if (!p) return res.status(404).json({ error: 'Prospect not found' });
    if (!p.email) return res.status(400).json({ error: 'No email on file — call or mail this customer.' });
    if (!compliance.canEmail(p)) return res.status(400).json({ error: 'Email suppressed (opt-out / do-not-contact).' });
    const draft = await generateEquityDraft({ ...p, ...scoreProspect(p, new Date()) });
    res.json(draft);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/:id/touch', async (req, res) => {
  try {
    const { channel, outcome = null, notes = null } = req.body ?? {};
    if (!['call', 'text', 'email', 'mail'].includes(channel)) return res.status(400).json({ error: 'invalid channel' });
    const p = await getProspect(req.params.id);
    if (!p) return res.status(404).json({ error: 'Prospect not found' });

    // Compliance: block a text touch that isn't legal/consented right now
    if (channel === 'text') {
      const reason = compliance.textBlockReason(p, new Date());
      if (reason) return res.status(400).json({ error: `Text blocked: ${reason}` });
    }

    await supabase.from('outreach_touches').insert({
      prospect_id: p.id, channel, step: p.cadence_step ?? 0, status: 'completed', outcome, notes, created_by: 'user',
    });

    const adv = cadence.advanceCadence(p, new Date());
    let newStatus = p.status;
    if (outcome === 'appointment') newStatus = 'appointment';
    else if (outcome === 'opt_out') newStatus = p.status;
    else if (['new'].includes(p.status)) newStatus = 'working';

    const update = { ...adv, status: newStatus, updated_at: new Date().toISOString() };
    if (outcome === 'opt_out') { update.do_not_contact = true; }

    const { error } = await supabase.from('equity_prospects').update(update).eq('id', p.id);
    if (error) return res.status(500).json({ error: error.message });
    res.json({ ok: true, cadence_step: adv.cadence_step, next_touch_at: adv.next_touch_at, status: newStatus });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/:id/consent', async (req, res) => {
  const { sms_consent, email_consent, do_not_contact } = req.body ?? {};
  const update = { updated_at: new Date().toISOString() };
  if (sms_consent     !== undefined) update.sms_consent     = !!sms_consent;
  if (email_consent   !== undefined) update.email_consent   = !!email_consent;
  if (do_not_contact  !== undefined) update.do_not_contact  = !!do_not_contact;
  const { error } = await supabase.from('equity_prospects').update(update).eq('id', req.params.id);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ ok: true });
});

router.post('/:id/status', async (req, res) => {
  const { status } = req.body ?? {};
  if (!['new', 'working', 'appointment', 'sold', 'lost', 'expired'].includes(status)) {
    return res.status(400).json({ error: 'invalid status' });
  }
  const { error } = await supabase
    .from('equity_prospects')
    .update({ status, updated_at: new Date().toISOString() })
    .eq('id', req.params.id);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ ok: true });
});

// ─── Rescore (daily / post-import) ─────────────────────────────────────────────────

router.post('/rescore', async (req, res) => {
  try {
    const { data, error } = await supabase.from('equity_prospects').select('*');
    if (error) return res.status(500).json({ error: error.message });
    const now = new Date();
    let updated = 0;
    for (const p of (data ?? [])) {
      const s = scoreProspect(p, now);
      const { error: e } = await supabase.from('equity_prospects')
        .update({ priority_score: s.priority_score, priority_tier: s.priority_tier, segment: s.segment, payment_delta: s.payment_delta, updated_at: now.toISOString() })
        .eq('id', p.id);
      if (!e) updated++;
    }
    res.json({ ok: true, updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
