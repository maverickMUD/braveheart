const Anthropic = require('@anthropic-ai/sdk');
const { supabase } = require('../db/supabase');
const { SYSTEM_PROMPT, buildUserPrompt } = require('./prompt');
const { selectModel } = require('./modelSelector');
const { retry } = require('../ingestion/lib/utils');

const MAX_TOKENS = 512;

// Single client instance — reused across all calls so the prompt cache stays warm
const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// ─── Circuit breaker ──────────────────────────────────────────────────────────
// Flipped to true the moment we detect a non-recoverable billing/auth error.
// All subsequent ranking calls bail immediately without touching the API.
// Cleared on server restart.
let _circuitOpen = false;

/**
 * Returns true for errors that retrying will NEVER fix:
 *   400 — bad request / credit balance too low
 *   401 — invalid API key
 *   403 — forbidden / key lacks permission
 */
function isNonRetryable(err) {
  const status = err.status ?? err.statusCode ?? err.response?.status;
  if (status === 400 || status === 401 || status === 403) return true;
  if (/credit balance|insufficient.?quota|billing|invalid.?api.?key/i.test(err.message ?? '')) return true;
  return false;
}

function parseRanking(text) {
  try {
    const cleaned = text.replace(/```json|```/g, '').trim();
    return JSON.parse(cleaned);
  } catch {
    return null;
  }
}

async function callClaude(email, model) {
  // Circuit breaker — stop immediately if we already know the API is unusable
  if (_circuitOpen) {
    throw new Error('AI ranking suspended — Anthropic credit balance too low. Add credits at console.anthropic.com/billing then restart the server.');
  }

  try {
    const response = await retry(
      () => anthropic.messages.create({
        model,
        max_tokens: MAX_TOKENS,
        system: [
          {
            type: 'text',
            text: SYSTEM_PROMPT,
            cache_control: { type: 'ephemeral' }, // Cached per model — saves ~90% on repeat calls
          },
        ],
        messages: [
          { role: 'user', content: buildUserPrompt(email) },
        ],
      }),
      {
        attempts: 3,
        baseDelay: 1000,
        label: `claude.rank(${email.id})`,
        // Don't retry billing/auth errors — they won't be fixed by waiting
        shouldRetry: (err) => !isNonRetryable(err),
      }
    );

    return response.content[0]?.text ?? null;

  } catch (err) {
    if (isNonRetryable(err)) {
      _circuitOpen = true;
      console.error('');
      console.error('[Ranker] ⛔ ─────────────────────────────────────────────────────────');
      console.error('[Ranker] ⛔  AI RANKING SUSPENDED — Anthropic credit balance too low.');
      console.error('[Ranker] ⛔  Top up credits → https://console.anthropic.com/billing');
      console.error('[Ranker] ⛔  Then restart the server to resume ranking.');
      console.error('[Ranker] ⛔ ─────────────────────────────────────────────────────────');
      console.error('');
    }
    throw err;
  }
}

async function rankEmail(email) {
  const { model, tier, trigger } = selectModel(email);

  if (tier !== 'fast') {
    console.log(`[Ranker] ↑ ${tier.toUpperCase()} model selected for "${email.subject?.slice(0, 50)}" (signal: "${trigger}")`);
  }

  const raw = await callClaude(email, model);
  if (!raw) throw new Error('Empty response from Claude');

  const ranking = parseRanking(raw);
  if (!ranking) throw new Error(`Failed to parse Claude response: ${raw.slice(0, 200)}`);

  const record = {
    email_id: email.id,
    importance_score: ranking.importance_score,
    urgency_score: ranking.urgency_score,
    is_sales_lead: ranking.is_sales_lead,
    priority_label: ranking.priority_label,
    ai_summary: ranking.ai_summary,
    suggested_action: ranking.suggested_action,
    market_context: ranking.market_context ?? null,
    ranked_at: new Date().toISOString(),
    // Store which model ranked this for auditability
    _model_tier: tier,
  };

  const { error } = await supabase
    .from('rankings')
    .insert({
      email_id: record.email_id,
      importance_score: record.importance_score,
      urgency_score: record.urgency_score,
      is_sales_lead: record.is_sales_lead,
      priority_label: record.priority_label,
      ai_summary: record.ai_summary,
      suggested_action: record.suggested_action,
      market_context: record.market_context,
      ranked_at: record.ranked_at,
    });

  if (error) throw new Error(`Supabase insert failed: ${error.message}`);

  return record;
}

module.exports = { rankEmail };
