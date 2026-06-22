/**
 * google-auth.js — Combined Gmail + Google Drive OAuth2 setup
 *
 * Run once to get a refresh token with both Gmail and Drive scopes.
 *
 * Step 1 — get the consent URL:
 *   node scripts/google-auth.js
 *
 * Step 2 — exchange the code for a refresh token:
 *   node scripts/google-auth.js PASTE_CODE_HERE
 *
 * Then update GMAIL_REFRESH_TOKEN in .env with the new value.
 * (The same token covers both Gmail and Drive.)
 */

require('dotenv').config();
const { google } = require('googleapis');

const { GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REDIRECT_URI } = process.env;

if (!GMAIL_CLIENT_ID || !GMAIL_CLIENT_SECRET || !GMAIL_REDIRECT_URI) {
  console.error('Missing GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, or GMAIL_REDIRECT_URI in .env');
  process.exit(1);
}

const SCOPES = [
  // Gmail
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/gmail.send',
  // Google Drive
  'https://www.googleapis.com/auth/drive',              // full access (read + write)
];

const client = new google.auth.OAuth2(GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REDIRECT_URI);

const code = process.argv[2];

if (!code) {
  const url = client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    scope: SCOPES,
  });

  console.log('\n─── Google (Gmail + Drive) OAuth Setup ───────────────────────────────────');
  console.log('Open this URL in your browser and sign in as patrickharrington@wallaceautogroup.net:\n');
  console.log(url);
  console.log('\nAfter approving, copy the `code=` value from the redirect URL.');
  console.log('Then run:  node scripts/google-auth.js PASTE_CODE_HERE\n');
} else {
  client.getToken(code).then(({ tokens }) => {
    if (!tokens.refresh_token) {
      console.error('\nNo refresh_token returned.');
      console.error('Go to https://myaccount.google.com/permissions, revoke this app, then re-run Step 1.\n');
      process.exit(1);
    }

    console.log('\n─── Success ─────────────────────────────────────────────────────────────────');
    console.log('Update your .env file — replace GMAIL_REFRESH_TOKEN with this value:\n');
    console.log(`GMAIL_REFRESH_TOKEN=${tokens.refresh_token}`);
    console.log('\nThis single token covers Gmail (read, compose, send) + Google Drive (full).');
    console.log('─────────────────────────────────────────────────────────────────────────────\n');
  }).catch(err => {
    console.error('\nFailed to exchange code:', err.message);
    console.error('The code may have expired (they last ~60 seconds). Re-run Step 1.\n');
    process.exit(1);
  });
}
