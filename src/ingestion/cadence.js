/**
 * cadence.js — multi-touch follow-up sequence for equity/incentive prospects.
 *
 * Research-backed default (see plan §2): ~6 calls + 5 emails + 2 texts over ~15
 * days, front-loaded, with a Day-4 "don't quit early" stall flag (Foureyes: most
 * qualified auto buyers transact within 3–4 days, yet dealers stop following up).
 *
 * The schedule is anchored to the prospect's enrolment date (created_at). Logging
 * a touch advances cadence_step and recomputes next_touch_at. Pure functions —
 * the API route persists the returned fields.
 */

'use strict';

const DAY_MS = 86_400_000;

// (day offset from enrolment, channel)
const CADENCE = [
  { day: 0,  channel: 'call'  },
  { day: 0,  channel: 'text'  },
  { day: 1,  channel: 'email' },
  { day: 3,  channel: 'call'  },
  { day: 4,  channel: 'email' },
  { day: 6,  channel: 'call'  },
  { day: 6,  channel: 'text'  },
  { day: 8,  channel: 'email' },
  { day: 10, channel: 'call'  },
  { day: 11, channel: 'email' },
  { day: 13, channel: 'call'  },
  { day: 15, channel: 'email' },
  { day: 15, channel: 'call'  },
];

const STALL_DAYS = 4;   // Day-4 cliff
const ACTIVE_STATUSES = ['new', 'working', 'appointment'];

/** The cadence entry the prospect is currently waiting on (or null when complete). */
function currentStep(prospect) {
  const step = prospect.cadence_step ?? 0;
  return CADENCE[step] ?? null;
}

/** Advance one step after a touch is logged. Returns fields to persist. */
function advanceCadence(prospect, now = new Date()) {
  const nextStepIdx = (prospect.cadence_step ?? 0) + 1;
  const baseline = prospect.created_at ? new Date(prospect.created_at) : now;

  if (nextStepIdx >= CADENCE.length) {
    return { cadence_step: nextStepIdx, next_touch_at: null, last_touch_at: now.toISOString() };
  }

  const offsetDays = CADENCE[nextStepIdx].day;
  let nextAt = new Date(baseline.getTime() + offsetDays * DAY_MS);
  if (nextAt < now) nextAt = now;   // don't schedule in the past if reps are behind

  return {
    cadence_step: nextStepIdx,
    next_touch_at: nextAt.toISOString(),
    last_touch_at: now.toISOString(),
  };
}

/** True when this prospect has a touch due now. */
function isDue(prospect, now = new Date()) {
  if (!ACTIVE_STATUSES.includes(prospect.status ?? 'new')) return false;
  if (prospect.do_not_contact) return false;
  if (!prospect.next_touch_at) return false;
  return new Date(prospect.next_touch_at) <= now;
}

/** Day-4 cliff: worked at least once, active, but gone quiet for STALL_DAYS+. */
function isStalled(prospect, now = new Date()) {
  if (!ACTIVE_STATUSES.includes(prospect.status ?? 'new')) return false;
  if (!prospect.last_touch_at) return false;
  if ((prospect.cadence_step ?? 0) >= CADENCE.length) return false; // sequence finished, not stalled
  const since = (now.getTime() - new Date(prospect.last_touch_at).getTime()) / DAY_MS;
  return since >= STALL_DAYS;
}

/** Enrolment defaults for a freshly imported prospect. */
function enrol(now = new Date()) {
  return { cadence_step: 0, next_touch_at: now.toISOString(), last_touch_at: null, status: 'new' };
}

module.exports = { CADENCE, STALL_DAYS, currentStep, advanceCadence, isDue, isStalled, enrol };
