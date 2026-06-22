/**
 * compliance.js — outreach guardrails (TCPA / CAN-SPAM).
 *
 * This platform never auto-sends (see ai/actions.js), but the cadence engine and
 * dashboard still must not *surface a text as actionable* when it would be illegal
 * or unconsented. These helpers centralise that logic.
 *
 * Key rules encoded:
 *   • TCPA quiet hours: no marketing texts before 8:00 AM or after 9:00 PM in the
 *     recipient's local time. The Treasure Coast is all Eastern, so we default to
 *     America/New_York (override per-prospect later if you expand out of state).
 *   • SMS requires express consent — sms_consent defaults FALSE until recorded.
 *   • do_not_contact / STOP suppresses everything.
 *   • Email to existing customers is allowed (CAN-SPAM) but honours email_consent.
 *
 * NOTE: TCPA consent law is actively unsettled (2026). Treat sms_consent=true as
 * "we have documented express written consent." When in doubt, leave it false.
 */

'use strict';

const DEFAULT_TZ = process.env.OUTREACH_TIMEZONE || 'America/New_York';
const QUIET_START_HOUR = 8;   // inclusive — texts allowed from 8:00 local
const QUIET_END_HOUR   = 21;  // exclusive — no texts at/after 21:00 local

/** Current hour (0–23) in the given IANA timezone, no external deps. */
function localHour(now = new Date(), tz = DEFAULT_TZ) {
  const h = new Intl.DateTimeFormat('en-US', {
    hour: 'numeric', hour12: false, timeZone: tz,
  }).format(now);
  // '24' can appear for midnight in some environments — normalise to 0
  const n = parseInt(h, 10);
  return n === 24 ? 0 : n;
}

function isWithinQuietHours(now = new Date(), tz = DEFAULT_TZ) {
  const h = localHour(now, tz);
  return h < QUIET_START_HOUR || h >= QUIET_END_HOUR;
}

function canEmail(p) {
  return !p.do_not_contact && p.email_consent !== false && !!p.email;
}

function canCall(p) {
  return !p.do_not_contact && !!(p.phone_mobile || p.phone_home);
}

/** Texting needs express consent AND a mobile AND not in quiet hours right now. */
function canTextNow(p, now = new Date(), tz = DEFAULT_TZ) {
  return !p.do_not_contact && p.sms_consent === true && !!p.phone_mobile && !isWithinQuietHours(now, tz);
}

/** Why a text isn't actionable (for UI hints). null = textable now. */
function textBlockReason(p, now = new Date(), tz = DEFAULT_TZ) {
  if (p.do_not_contact)            return 'do_not_contact';
  if (!p.phone_mobile)            return 'no_mobile';
  if (p.sms_consent !== true)     return 'no_consent';
  if (isWithinQuietHours(now, tz)) return 'quiet_hours';
  return null;
}

/** Detect an inbound STOP/opt-out keyword. */
function isOptOut(text) {
  return /\b(stop|unsubscribe|optout|opt-out|quit|cancel|end)\b/i.test(String(text ?? ''));
}

module.exports = {
  DEFAULT_TZ,
  localHour,
  isWithinQuietHours,
  canEmail,
  canCall,
  canTextNow,
  textBlockReason,
  isOptOut,
};
