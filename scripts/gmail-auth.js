/**
 * Gmail OAuth2 setup — run once to get your refresh token.
 *
 * Step 1 — get the consent URL:
 *   node scripts/gmail-auth.js
 *
 * Step 2 — exchange the code for a refresh token:
 *   node scripts/gmail-auth.js PASTE_CODE_HERE
 */

require('dotenv').config();
const { google } = require('googleapis');

const { GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REDIRECT_URI } = process.env;

if (!GMAIL_CLIENT_ID || !GMAIL_CLIENT_SECRET || !GMAIL_REDIRECT_URI) {
  console.error('Missing GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, or GMAIL_REDIRECT_URI in .env');
  process.exit(1);
}

const SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',  // read/ingest emails
  'https://www.googleapis.com/auth/gmail.compose',   // create drafts (required for drafts.create)
  'https://www.googleapis.com/auth/gmail.send',      // retained for human-approved sending
];

const client = new google.auth.OAuth2(GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REDIRECT_URI);

const code = process.argv[2];

if (!code) {
  // Step 1: print the consent URL
  const url = client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',   // force refresh_token to be issued every time
    scope: SCOPES,
  });

  console.log('\n─── Gmail OAuth Setup ───────────────────────────────────');
  console.log('Open this URL in your browser and sign in as patrickharrington@wallaceautogroup.net:\n');
  console.log(url);
  console.log('\nAfter approving, copy the `code=` value from the redirect URL.');
  console.log('Then run:  node scripts/gmail-auth.js PASTE_CODE_HERE\n');
} else {
  // Step 2: exchange code for tokens
  client.getToken(code).then(({ tokens }) => {
    if (!tokens.refresh_token) {
      console.error('\nNo refresh_token returned. This usually means the account already granted access.');
      console.error('Go to https://myaccount.google.com/permissions, revoke access to this app, then re-run Step 1.\n');
      process.exit(1);
    }

    console.log('\n─── Success ─────────────────────────────────────────────');
    console.log('Add this to your .env file:\n');
    console.log(`GMAIL_REFRESH_TOKEN=${tokens.refresh_token}`);
    console.log('\n─────────────────────────────────────────────────────────\n');
  }).catch(err => {
    console.error('\nFailed to exchange code:', err.message);
    console.error('The code may have expired (they last ~60 seconds). Re-run Step 1 and try again.\n');
    process.exit(1);
  });
}
