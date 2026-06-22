const { supabase } = require('../../db/supabase');

async function startRun(source) {
  const { data, error } = await supabase
    .from('ingestion_runs')
    .insert({ source, status: 'running' })
    .select('id')
    .single();

  if (error) {
    console.error(`[runLogger] Failed to start run for ${source}:`, error.message);
    return null;
  }

  return data.id;
}

async function finishRun(runId, {
  status,
  records_fetched = 0,
  records_new = 0,
  records_existing = 0,
  error_message = null,
} = {}) {
  if (!runId) return;

  const { data: run, error: fetchErr } = await supabase
    .from('ingestion_runs')
    .select('started_at')
    .eq('id', runId)
    .single();

  if (fetchErr) {
    console.error('[runLogger] Failed to fetch run for duration calc:', fetchErr.message);
  }

  const finished_at = new Date().toISOString();
  const duration_ms = run?.started_at
    ? Date.now() - new Date(run.started_at).getTime()
    : null;

  const { error } = await supabase
    .from('ingestion_runs')
    .update({ status, finished_at, duration_ms, records_fetched, records_new, records_existing, error_message })
    .eq('id', runId);

  if (error) {
    console.error('[runLogger] Failed to finish run:', error.message);
  }
}

module.exports = { startRun, finishRun };
