/**
 * equityScore.js — composite prioritisation for Mastermind equity/incentive prospects.
 *
 * Pure, deterministic, no I/O — safe to call at import time and on the daily rescore.
 * Encodes the research-backed levers (see plan):
 *   • Incentive EXPIRATION urgency is the dominant near-term signal (money is leaving).
 *   • BPS (Behavior Prediction Score) — Mastermind's likelihood-to-buy.
 *   • Lease-maturity window (J.D. Power: work 90–120 days out).
 *   • Payment-DOWN bonus — replacement cheaper than current = the easiest close.
 *   • Orphan surfacing — unassigned OEM money should never sit on nobody's desk.
 *
 * scoreProspect(p, now) → { priority_score, priority_tier, segment, payment_delta, days_to_expiration, days_to_lease_end }
 */

'use strict';

const DAY_MS = 86_400_000;

function daysUntil(dateStr, now) {
  if (!dateStr) return null;
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return null;
  return Math.floor((d.getTime() - now.getTime()) / DAY_MS);
}

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

function classifySegment(p, { dExp, paymentDelta }) {
  const cur = norm(p.current_model);
  const tgt = norm(p.target_model);

  if (p.incentive_amount && dExp != null && dExp <= 14 && dExp >= -7) return 'incentive_expiring';
  if (paymentDelta != null && paymentDelta < 0)                       return 'payment_down';
  if (cur === 'cx5' && tgt === 'cx50')                               return 'upgrade_cx5_cx50';
  if (cur && tgt && cur === tgt)                                     return 'loyalty_rebuy';
  if (p.incentive_amount)                                            return 'incentive_upgrade';
  return 'equity_upgrade';
}

function scoreProspect(p, now = new Date()) {
  const dExp = daysUntil(p.incentive_expiration, now);
  const dEnd = daysUntil(p.contract_end_date, now);

  // payment delta (recompute if we have both payments; else trust stored)
  let paymentDelta = p.payment_delta ?? null;
  if (p.current_payment != null && p.replacement_payment != null) {
    paymentDelta = Number((p.replacement_payment - p.current_payment).toFixed(2));
  }

  let score = 0;

  // 1) Incentive expiration urgency (0–45) — ramps inside a 45-day window
  if (p.incentive_amount && dExp != null) {
    if (dExp >= 0) score += Math.max(0, 45 - dExp);
    else if (dExp >= -7) score += 10;            // just-expired grace window
  }

  // 2) Incentive dollars (0–15)
  if (p.incentive_amount) score += Math.min(15, p.incentive_amount / 100);

  // 3) BPS (0–30)
  if (p.bps != null) score += (Math.max(0, Math.min(100, p.bps)) / 100) * 30;

  // 4) Lease-maturity proximity (0–20) inside a 120-day window
  if (dEnd != null && dEnd <= 120 && dEnd >= -15) {
    score += Math.max(0, 20 - (Math.max(0, dEnd) / 120) * 20);
  }

  // 5) Payment-down bonus (0–12) — replacement is cheaper
  if (paymentDelta != null && paymentDelta < 0) {
    score += Math.min(12, Math.abs(paymentDelta) / 5);
  }

  // 6) Orphan surfacing (+8) — unworked, up-for-grabs
  if (p.is_orphan) score += 8;

  // Terminal statuses zero out
  if (['sold', 'lost', 'expired'].includes(p.status)) score = 0;

  score = Math.round(score * 10) / 10;

  // Tier — hard rule: a live incentive expiring within 10 days is always NOW
  let tier;
  const expiringNow = p.incentive_amount && dExp != null && dExp >= 0 && dExp <= 10;
  if (['sold', 'lost', 'expired'].includes(p.status)) tier = 'NURTURE';
  else if (expiringNow || score >= 60) tier = 'NOW';
  else if (score >= 40) tier = 'HOT';
  else if (score >= 22) tier = 'WARM';
  else tier = 'NURTURE';

  return {
    priority_score: score,
    priority_tier: tier,
    segment: classifySegment(p, { dExp, paymentDelta }),
    payment_delta: paymentDelta,
    days_to_expiration: dExp,
    days_to_lease_end: dEnd,
  };
}

module.exports = { scoreProspect, daysUntil };
