/**
 * /api/cta — General-Manager-level CTA authoring.
 *
 * POST /api/cta/draft  authors a personalized GM CTA from a customer's context
 * (their inbound email or CRM lead) + live inventory, and returns it for the
 * one-click review modal. It does NOT send (the human sends from Gmail).
 *
 * The dashboard already holds the email/lead/prospect record client-side, so it
 * passes the context straight in — no DB read required here.
 *
 * Body: { to, to_name, message?, stated_interest?, current_vehicle?, source?, spanish? }
 */

const { Router } = require('express');
const { generateGmCta } = require('../../ai/gmCta');

const router = Router();

router.post('/draft', async (req, res) => {
  try {
    const ctx = req.body || {};
    if (!ctx.to && !ctx.to_name && !ctx.message && !ctx.stated_interest && !ctx.current_vehicle) {
      return res.status(400).json({ error: 'Need a customer (name/email) and some context — a message, stated interest, or current vehicle.' });
    }
    const draft = await generateGmCta(ctx);
    res.json(draft);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
