const { supabase } = require('../db/supabase');
const { rankEmail } = require('./ranker');
const { generateDraftsForAll } = require('./drafter');
const { pMap } = require('../ingestion/lib/utils');

const RANKING_CONCURRENCY = 3;
const DEFAULT_BATCH_SIZE = 50;

async function fetchUnrankedEmails(limit = DEFAULT_BATCH_SIZE) {
  // Uses a SQL function (LEFT JOIN) instead of NOT IN (uuid × N) which blows
  // PostgREST's URL limit once the ranked set grows past ~200 emails.
  const { data: emails, error } = await supabase
    .rpc('get_unranked_emails', { limit_count: limit });

  if (error) throw new Error(`Failed to fetch unranked emails: ${error.message}`);
  return emails ?? [];
}

async function runRanking({ limit = DEFAULT_BATCH_SIZE, draft = true } = {}) {
  const startedAt = Date.now();
  console.log('[Ranker] Fetching unranked emails...');

  const emails = await fetchUnrankedEmails(limit);

  if (emails.length === 0) {
    console.log('[Ranker] All emails already ranked.');
    return { ranked: 0, drafted: 0, errors: 0, durationMs: Date.now() - startedAt };
  }

  console.log(`[Ranker] Ranking ${emails.length} emails (concurrency: ${RANKING_CONCURRENCY})...`);

  const rankedPairs = [];

  const { results, errors } = await pMap(
    emails,
    async (email) => {
      const ranking = await rankEmail(email);
      console.log(`[Ranker] ${ranking.priority_label} | ${String(ranking.importance_score).padStart(3)}/${String(ranking.urgency_score).padStart(3)} | ${email.subject?.slice(0, 60) ?? '(no subject)'}`);
      rankedPairs.push({ email, ranking });
      return ranking;
    },
    { concurrency: RANKING_CONCURRENCY }
  );

  // Auto-generate draft replies for HOT/HIGH sales leads
  let drafted = 0;
  if (draft && rankedPairs.length > 0) {
    const drafts = await generateDraftsForAll(rankedPairs);
    drafted = drafts.length;
  }

  const stats = {
    ranked: results.length,
    drafted,
    errors: errors.length,
    durationMs: Date.now() - startedAt,
  };

  if (errors.length > 0) {
    errors.forEach(e => console.error(`[Ranker] Error on email ${e.item?.id}: ${e.error?.message}`));
  }

  console.log(`[Ranker] Done — ranked: ${stats.ranked}, drafts: ${stats.drafted}, errors: ${stats.errors}, duration: ${stats.durationMs}ms`);
  return stats;
}

module.exports = { runRanking };
