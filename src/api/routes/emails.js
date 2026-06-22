const { Router } = require('express');
const { supabase } = require('../../db/supabase');

const router = Router();

// GET /api/emails
// Query params: priority (HOT|HIGH|MED|LOW), source, limit (default 50), offset
router.get('/', async (req, res) => {
  const { priority, source, limit = 2000, offset = 0 } = req.query;

  // Query from `emails` (not `rankings`) so we can order by emails.received_at
  // at the database level. PostgREST's `foreignTable` order only sorts
  // *within* parent rows, so the previous query-from-rankings version couldn't
  // actually surface newest emails first when ranked_at order didn't match.
  // Inner-join rankings keeps the same effective filter (only ranked emails).
  let query = supabase
    .from('emails')
    .select(`
      id, from_address, from_name, subject, received_at, source, body_text, read_at,
      rankings!inner (
        id, importance_score, urgency_score, is_sales_lead, priority_label,
        ai_summary, suggested_action, market_context, ranked_at
      )
    `)
    .order('received_at', { ascending: false })
    .range(Number(offset), Number(offset) + Number(limit) - 1);

  if (priority) query = query.eq('rankings.priority_label', priority.toUpperCase());
  if (source)   query = query.eq('source', source);

  const { data, error } = await query;
  if (error) return res.status(500).json({ error: error.message });

  // Shape: flatten rankings into a `ranking` field to preserve API contract.
  // Supabase returns rankings as an array for the foreign-table relation;
  // take the first (each email has exactly one ranking via the inner join).
  const results = (data ?? [])
    .map(e => {
      const ranking = Array.isArray(e.rankings) ? e.rankings[0] : e.rankings;
      const { rankings, ...rest } = e;
      return { ...rest, ranking };
    });

  // Annotate which emails have a pending action (draft or service-recovery flag)
  if (results.length > 0) {
    const emailIds = results.map(e => e.id);
    const { data: pendingActions } = await supabase
      .from('actions')
      .select('email_id, action_type, action_payload')
      .in('email_id', emailIds)
      .in('action_type', ['reply_draft', 'flag'])
      .eq('status', 'pending');

    const draftedSet  = new Set();
    const recoverySet = new Set();
    for (const a of (pendingActions ?? [])) {
      if (a.action_type === 'reply_draft') draftedSet.add(a.email_id);
      if (a.action_type === 'flag' && a.action_payload?.flag_type === 'service_recovery') recoverySet.add(a.email_id);
    }
    results.forEach(e => {
      e.has_pending_draft    = draftedSet.has(e.id);
      e.has_service_recovery = recoverySet.has(e.id);
    });
  }

  res.json(results);
});

// GET /api/emails/summary — counts by priority label + unread
router.get('/summary', async (req, res) => {
  const [{ data: rankings, error }, { data: unreadData }] = await Promise.all([
    supabase.from('rankings').select('priority_label, is_sales_lead'),
    supabase.from('emails').select('id').is('read_at', null),
  ]);

  if (error) return res.status(500).json({ error: error.message });

  const summary = { HOT: 0, HIGH: 0, MED: 0, LOW: 0, total: 0, sales_leads: 0, unread: 0 };
  for (const row of rankings ?? []) {
    summary[row.priority_label] = (summary[row.priority_label] ?? 0) + 1;
    summary.total++;
    if (row.is_sales_lead) summary.sales_leads++;
  }
  summary.unread = (unreadData ?? []).length;

  res.json(summary);
});

// POST /api/emails/mark-all-read — mark every email as read
router.post('/mark-all-read', async (req, res) => {
  const { error } = await supabase
    .from('emails')
    .update({ read_at: new Date().toISOString() })
    .is('read_at', null);

  if (error) return res.status(500).json({ error: error.message });
  res.json({ ok: true });
});

// GET /api/emails/:id — single email with ranking and actions
router.get('/:id', async (req, res) => {
  const { data: email, error: emailErr } = await supabase
    .from('emails')
    .select('*')
    .eq('id', req.params.id)
    .single();

  if (emailErr) return res.status(404).json({ error: 'Email not found' });

  const [{ data: ranking }, { data: actions }] = await Promise.all([
    supabase.from('rankings').select('*').eq('email_id', req.params.id).single(),
    supabase.from('actions').select('*').eq('email_id', req.params.id).order('created_at', { ascending: false }),
  ]);

  res.json({ ...email, ranking: ranking ?? null, actions: actions ?? [] });
});

// POST /api/emails/:id/read — mark single email as read
router.post('/:id/read', async (req, res) => {
  const { error } = await supabase
    .from('emails')
    .update({ read_at: new Date().toISOString() })
    .eq('id', req.params.id)
    .is('read_at', null); // no-op if already read

  if (error) return res.status(500).json({ error: error.message });
  res.json({ ok: true });
});

module.exports = router;
