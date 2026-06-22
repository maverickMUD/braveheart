const cron = require('node-cron');
const { fetchRecentEmails } = require('./gmail');
const { fetchRecentLeads, fetchRecentTexts } = require('./vinsolutions');
const { syncPipeline } = require('./pipeline');
const { runRanking } = require('../ai');
const { checkForVIPEmails } = require('../notifications/vip');
const { pollWatchedFolder } = require('../integrations/drive');
const { supabase } = require('../db/supabase');
const { scoreProspect } = require('../ai/equityScore');
const { refresh: refreshInventory } = require('../integrations/inventoryCache');

const gmailMinutes    = parseInt(process.env.INGESTION_GMAIL_INTERVAL_MINUTES    ?? '2',  10);
const vinLeadsMinutes = parseInt(process.env.INGESTION_VIN_LEADS_INTERVAL_MINUTES ?? '5',  10);
const vinTextsMinutes = parseInt(process.env.INGESTION_VIN_TEXTS_INTERVAL_MINUTES ?? '2',  10);
const pipelineMinutes = parseInt(process.env.PIPELINE_SYNC_INTERVAL_MINUTES       ?? '15', 10);
const rankMinutes     = parseInt(process.env.RANKING_INTERVAL_MINUTES             ?? '5',  10);
const driveMinutes    = parseInt(process.env.DRIVE_WATCH_INTERVAL_MINUTES         ?? '5',  10);
// Rescore on an hours cadence (minutes field maxes at 59, so a 6h job must use the hours field).
const equityRescoreHours = Math.min(23, Math.max(1, parseInt(process.env.EQUITY_RESCORE_INTERVAL_HOURS ?? '6', 10)));
const inventoryMinutes   = Math.max(5, parseInt(process.env.INVENTORY_REFRESH_INTERVAL_MINUTES ?? '60', 10));

// Recompute equity/incentive priority as expiration deadlines approach. The API
// recomputes live on read too — this keeps the stored score/tier fresh for any
// background consumer and flips just-expired offers down in priority.
async function rescoreEquityProspects() {
  const { data, error } = await supabase.from('equity_prospects').select('*');
  if (error) { console.error('[Equity] rescore fetch failed:', error.message); return; }
  if (!data?.length) return;
  const now = new Date();
  let updated = 0;
  for (const p of data) {
    const s = scoreProspect(p, now);
    const { error: e } = await supabase.from('equity_prospects')
      .update({ priority_score: s.priority_score, priority_tier: s.priority_tier, segment: s.segment, payment_delta: s.payment_delta })
      .eq('id', p.id);
    if (!e) updated++;
  }
  console.log(`[Equity] Rescored ${updated}/${data.length} prospects.`);
}

function makeJob(label, fn) {
  return async () => {
    try {
      await fn();
    } catch (err) {
      console.error(`[Scheduler] ${label} job failed:`, err.message);
    }
  };
}

let tasks = [];

function start() {
  tasks = [
    cron.schedule(`*/${gmailMinutes} * * * *`,    makeJob('Gmail ingestion', async () => {
      await fetchRecentEmails();
      await checkForVIPEmails();
    })),
    cron.schedule(`*/${vinLeadsMinutes} * * * *`,  makeJob('VinSolutions leads',    fetchRecentLeads)),
    cron.schedule(`*/${vinTextsMinutes} * * * *`,  makeJob('VinSolutions texts',    fetchRecentTexts)),
    cron.schedule(`*/${pipelineMinutes} * * * *`,  makeJob('Pipeline sync',         syncPipeline)),
    cron.schedule(`*/${rankMinutes} * * * *`,      makeJob('AI ranker',             () => runRanking({ limit: 100, draft: false }))),
    cron.schedule(`0 */${equityRescoreHours} * * *`, makeJob('Equity rescore',    rescoreEquityProspects)),
    cron.schedule(`*/${inventoryMinutes} * * * *`, makeJob('Inventory refresh', refreshInventory)),
  ];

  // Warm the inventory cache once on boot so CTAs/inventory are ready immediately.
  makeJob('Inventory warm-up', refreshInventory)();

  // Drive folder watcher — only if a folder ID is configured
  if (process.env.DRIVE_WATCHED_FOLDER_ID) {
    tasks.push(cron.schedule(`*/${driveMinutes} * * * *`, makeJob('Drive watcher', async () => {
      const newFiles = await pollWatchedFolder(process.env.DRIVE_WATCHED_FOLDER_ID);
      if (newFiles.length > 0) {
        console.log(`[Drive] ${newFiles.length} new/modified file(s) detected:`, newFiles.map(f => f.name).join(', '));
      }
    })));
  }

  console.log('[Scheduler] Started:');
  console.log(`  Gmail ingestion      → every ${gmailMinutes}m`);
  console.log(`  VinSolutions leads   → every ${vinLeadsMinutes}m`);
  console.log(`  VinSolutions texts   → every ${vinTextsMinutes}m`);
  console.log(`  Pipeline sync        → every ${pipelineMinutes}m (${process.env.PIPELINE_LOOKBACK_DAYS ?? 90}d window)`);
  console.log(`  AI ranker            → every ${rankMinutes}m`);
  console.log(`  Equity rescore       → every ${equityRescoreHours}h`);
  console.log(`  Inventory refresh    → every ${inventoryMinutes}m (dealer site)`);
  if (process.env.DRIVE_WATCHED_FOLDER_ID) {
    console.log(`  Drive folder watcher → every ${driveMinutes}m`);
  }
}

function stop() {
  tasks.forEach(t => t.stop());
  tasks = [];
  console.log('[Scheduler] All jobs stopped.');
}

module.exports = { start, stop };
