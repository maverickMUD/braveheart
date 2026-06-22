/**
 * VIP sender notifications.
 * After each Gmail ingestion, checks for emails from configured VIP senders
 * and fires a push notification via ntfy.sh.
 *
 * Setup (one-time):
 *   1. Install the free "ntfy" app on your phone (iOS or Android)
 *   2. Subscribe to your topic (set NTFY_TOPIC in .env — make it unique, e.g. "wallace-mazda-pat-9821")
 *   3. Add VIP_SENDERS to .env as a comma-separated list of names or email fragments
 *
 * That's it. No account, no API key.
 */

const https = require('https');
const { supabase } = require('../db/supabase');

// Comma-separated name or email fragments to watch (case-insensitive partial match)
// e.g. "bill wallace,lee smith,rusty wallace,maritza soto,betsy argraves"
const VIP_SENDERS = (process.env.VIP_SENDERS ?? '')
  .split(',')
  .map(s => s.trim().toLowerCase())
  .filter(Boolean);

const NTFY_TOPIC = (process.env.NTFY_TOPIC ?? '').trim();

// Track IDs already notified this session to avoid duplicates on rapid re-runs
const notifiedIds = new Set();

// Only notify for emails that arrived after this module loaded
// (prevents a server restart from re-notifying old emails)
let lastCheckedAt = new Date().toISOString();

function matchesVIP(email) {
  const name = (email.from_name ?? '').toLowerCase();
  const addr = (email.from_address ?? '').toLowerCase();
  return VIP_SENDERS.some(vip => name.includes(vip) || addr.includes(vip));
}

async function sendPush(email) {
  if (!NTFY_TOPIC) return;

  const title = email.from_name
    ? `📧 ${email.from_name}`
    : `📧 ${email.from_address}`;
  const message = email.subject || '(no subject)';

  return new Promise((resolve) => {
    const body = Buffer.from(message);
    const req = https.request(
      {
        hostname: 'ntfy.sh',
        port: 443,
        path: `/${NTFY_TOPIC}`,
        method: 'POST',
        headers: {
          'Title': title,
          'Priority': 'high',
          'Tags': 'email',
          'Content-Type': 'text/plain',
          'Content-Length': body.length,
        },
      },
      (res) => {
        res.resume(); // drain response
        resolve();
      }
    );
    req.on('error', (err) => {
      console.error('[VIP] Push failed:', err.message);
      resolve();
    });
    req.write(body);
    req.end();
  });
}

async function checkForVIPEmails() {
  if (!VIP_SENDERS.length) return;
  if (!NTFY_TOPIC) {
    // Warn once — if topic is missing, notifications are silently skipped
    return;
  }

  const since = lastCheckedAt;
  lastCheckedAt = new Date().toISOString(); // advance window

  const { data: emails, error } = await supabase
    .from('emails')
    .select('id, from_name, from_address, subject, received_at, source')
    .gt('received_at', since)
    .order('received_at', { ascending: false })
    .limit(50);

  if (error || !emails?.length) return;

  const vipHits = emails.filter(e => !notifiedIds.has(e.id) && matchesVIP(e));

  for (const email of vipHits) {
    notifiedIds.add(email.id);
    console.log(`[VIP] 🔔 ${email.from_name || email.from_address} — "${email.subject}"`);
    await sendPush(email);
  }
}

module.exports = { checkForVIPEmails };
