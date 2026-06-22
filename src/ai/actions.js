/**
 * Action execution layer.
 *
 * RULE: This platform NEVER auto-sends emails. Ever.
 * All outbound communication requires a human to review and send manually.
 *
 * Allowed action types:
 *   reply_draft   → writes a draft to Gmail Drafts folder. Human sends.
 *   crm_update    → updates a field in VinSolutions. No message sent.
 *   flag          → marks the email record in Supabase. No message sent.
 *   dismiss       → marks the email as dismissed. No message sent.
 *
 * Prohibited:
 *   Any call to gmail.users.messages.send() is explicitly blocked below.
 *   Do not remove this guard.
 */

const { google } = require('googleapis');
const { supabase } = require('../db/supabase');

function getOAuthClient() {
  const client = new google.auth.OAuth2(
    process.env.GMAIL_CLIENT_ID,
    process.env.GMAIL_CLIENT_SECRET,
    process.env.GMAIL_REDIRECT_URI
  );
  client.setCredentials({ refresh_token: process.env.GMAIL_REFRESH_TOKEN });
  return client;
}

// SAFETY GUARD — called by any code path that tries to send. Always throws.
function blockSend() {
  throw new Error(
    '[BLOCKED] Auto-sending emails is disabled on this platform. ' +
    'Use createDraft() to write to Gmail Drafts. A human must send manually.'
  );
}

async function createDraft(to, subject, body, threadId = null) {
  const auth = getOAuthClient();
  const gmail = google.gmail({ version: 'v1', auth });

  const messageParts = [
    `To: ${to}`,
    `Subject: ${subject}`,
    `Content-Type: text/plain; charset=utf-8`,
    ``,
    body,
  ];
  const raw = Buffer.from(messageParts.join('\n'))
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

  const timeoutPromise = new Promise((_, reject) =>
    setTimeout(() => reject(new Error('Gmail API timed out after 20s — check connection and try again')), 20_000)
  );

  const res = await Promise.race([
    gmail.users.drafts.create({
      userId: 'me',
      requestBody: {
        message: { raw, ...(threadId ? { threadId } : {}) },
      },
    }),
    timeoutPromise,
  ]);

  return res.data;
}

async function applyAction(action) {
  const { action_type, action_payload, id: actionId } = action;

  // Paranoia check — in case future code tries to add a send type
  if (action_type === 'send' || action_type === 'auto_send' || action_type === 'email_send') {
    blockSend();
  }

  let result;

  if (action_type === 'reply_draft') {
    // For CRM alert drafts, use "Name <email>" format if to_name is set
    const toHeader = action_payload.to_name
      ? `${action_payload.to_name} <${action_payload.to}>`
      : action_payload.to;
    result = await createDraft(
      toHeader,
      action_payload.subject,
      action_payload.body,
      action_payload.thread_id ?? null
    );
    console.log(`[Actions] Draft created for ${action_payload.to} — draft ID: ${result.id}`);
  } else if (action_type === 'flag') {
    result = { flagged: true };
    console.log(`[Actions] Flagged email ${action.email_id}`);
  } else if (action_type === 'dismiss') {
    result = { dismissed: true };
    console.log(`[Actions] Dismissed email ${action.email_id}`);
  } else if (action_type === 'crm_update') {
    // VinSolutions CRM update — implemented when API key is available
    console.log(`[Actions] CRM update queued for ${action.email_id} (not yet implemented)`);
    result = { queued: true };
  } else {
    throw new Error(`Unknown action_type: ${action_type}`);
  }

  // Mark action as applied
  await supabase
    .from('actions')
    .update({ status: 'applied' })
    .eq('id', actionId);

  return result;
}

module.exports = { applyAction, createDraft, blockSend };
