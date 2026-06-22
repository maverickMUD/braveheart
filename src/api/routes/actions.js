const { Router } = require('express');
const { supabase } = require('../../db/supabase');
const { applyAction } = require('../../ai/actions');

const router = Router();

// GET /api/actions/pending
router.get('/pending', async (req, res) => {
  const { data, error } = await supabase
    .from('actions')
    .select(`
      *,
      emails ( id, from_name, from_address, subject, received_at )
    `)
    .eq('status', 'pending')
    .order('created_at', { ascending: false });

  if (error) return res.status(500).json({ error: error.message });
  res.json(data ?? []);
});

// POST /api/actions/:id/approve — human-approved: execute the action
router.post('/:id/approve', async (req, res) => {
  const { data: action, error } = await supabase
    .from('actions')
    .select('*')
    .eq('id', req.params.id)
    .single();

  if (error || !action) return res.status(404).json({ error: 'Action not found' });
  if (action.status !== 'pending') {
    return res.status(400).json({ error: `Action is already ${action.status}` });
  }

  try {
    const result = await applyAction(action);
    res.json({ success: true, result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/actions/:id/dismiss
router.post('/:id/dismiss', async (req, res) => {
  const { error } = await supabase
    .from('actions')
    .update({ status: 'dismissed' })
    .eq('id', req.params.id);

  if (error) return res.status(500).json({ error: error.message });
  res.json({ success: true });
});

module.exports = router;
