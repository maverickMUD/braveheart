const { Router } = require('express');
const { supabase } = require('../../db/supabase');

const router = Router();

// GET /api/runs/recent — last 20 ingestion runs
router.get('/recent', async (req, res) => {
  const { data, error } = await supabase
    .from('ingestion_runs')
    .select('*')
    .order('started_at', { ascending: false })
    .limit(20);

  if (error) return res.status(500).json({ error: error.message });
  res.json(data ?? []);
});

// GET /api/runs/stats — summary across all runs
router.get('/stats', async (req, res) => {
  const { data, error } = await supabase
    .from('ingestion_runs')
    .select('source, status, records_new, records_fetched, duration_ms')
    .order('started_at', { ascending: false })
    .limit(100);

  if (error) return res.status(500).json({ error: error.message });

  const stats = {};
  for (const run of data ?? []) {
    if (!stats[run.source]) stats[run.source] = { total_runs: 0, success: 0, failed: 0, total_records: 0 };
    stats[run.source].total_runs++;
    if (run.status === 'success') stats[run.source].success++;
    if (run.status === 'failed') stats[run.source].failed++;
    stats[run.source].total_records += run.records_new ?? 0;
  }

  res.json(stats);
});

module.exports = router;
