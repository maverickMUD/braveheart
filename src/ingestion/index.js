const { fetchRecentEmails } = require('./gmail');
const { fetchRecentLeadsAndTexts } = require('./vinsolutions');

async function runIngestion() {
  const startedAt = Date.now();
  console.log('[Ingestion] Starting full ingestion run...');

  const [gmailResult, vinResult] = await Promise.allSettled([
    fetchRecentEmails(),
    fetchRecentLeadsAndTexts(),
  ]);

  const stats = {
    gmail: gmailResult.status === 'fulfilled'
      ? gmailResult.value
      : { error: gmailResult.reason?.message },
    vinsolutions: vinResult.status === 'fulfilled'
      ? vinResult.value
      : { error: vinResult.reason?.message },
    durationMs: Date.now() - startedAt,
  };

  if (gmailResult.status === 'rejected') {
    console.error('[Ingestion] Gmail pipeline failed:', gmailResult.reason?.message);
  }
  if (vinResult.status === 'rejected') {
    console.error('[Ingestion] VinSolutions pipeline failed:', vinResult.reason?.message);
  }

  console.log('[Ingestion] Complete:', JSON.stringify(stats, null, 2));
  return stats;
}

module.exports = { runIngestion };
