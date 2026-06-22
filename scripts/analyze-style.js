/**
 * Analyzes Patrick's sent emails to build a personal writing style profile.
 * The profile is saved to src/ai/style-profile.json and auto-loaded by the drafter.
 *
 * Run once (or re-run any time to refresh the profile):
 *   node scripts/analyze-style.js
 */

require('dotenv').config();
const { google } = require('googleapis');
const Anthropic = require('@anthropic-ai/sdk');
const fs = require('fs');
const path = require('path');

const SAMPLE_SIZE = 100;   // Number of sent emails to analyze
const MIN_BODY_LENGTH = 80; // Skip very short/automated replies

function getOAuthClient() {
  const client = new google.auth.OAuth2(
    process.env.GMAIL_CLIENT_ID,
    process.env.GMAIL_CLIENT_SECRET,
    process.env.GMAIL_REDIRECT_URI
  );
  client.setCredentials({ refresh_token: process.env.GMAIL_REFRESH_TOKEN });
  return client;
}

function extractBody(payload) {
  if (!payload) return null;
  if (payload.mimeType === 'text/plain' && payload.body?.data) {
    return Buffer.from(payload.body.data, 'base64').toString('utf-8');
  }
  if (payload.parts) {
    for (const part of payload.parts) {
      const text = extractBody(part);
      if (text) return text;
    }
  }
  return null;
}

function parseHeader(headers, name) {
  return headers.find(h => h.name.toLowerCase() === name.toLowerCase())?.value ?? '';
}

async function fetchSentEmails() {
  const auth = getOAuthClient();
  const gmail = google.gmail({ version: 'v1', auth });

  console.log(`[StyleAnalyzer] Fetching up to ${SAMPLE_SIZE} sent emails...`);

  const listRes = await gmail.users.messages.list({
    userId: 'me',
    maxResults: SAMPLE_SIZE,
    q: 'in:sent -from:no-reply -from:noreply',
  });

  const messages = listRes.data.messages ?? [];
  console.log(`[StyleAnalyzer] Found ${messages.length} sent messages. Fetching content...`);

  const emails = [];
  for (const { id } of messages) {
    try {
      const msgRes = await gmail.users.messages.get({ userId: 'me', id, format: 'full' });
      const msg = msgRes.data;
      const headers = msg.payload?.headers ?? [];
      const body = extractBody(msg.payload);

      if (!body || body.trim().length < MIN_BODY_LENGTH) continue;

      // Skip forwarded / quoted-only emails
      const cleanBody = body
        .split('\n')
        .filter(line => !line.startsWith('>') && !line.startsWith('On ') )
        .join('\n')
        .trim();

      if (cleanBody.length < MIN_BODY_LENGTH) continue;

      emails.push({
        to: parseHeader(headers, 'To'),
        subject: parseHeader(headers, 'Subject'),
        body: cleanBody.slice(0, 1500), // cap per email to control token usage
      });
    } catch {
      // skip failed fetches silently
    }
  }

  console.log(`[StyleAnalyzer] Using ${emails.length} emails for style analysis.`);
  return emails;
}

async function analyzeStyle(emails) {
  const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const model = process.env.ANTHROPIC_MODEL_SMART || 'claude-sonnet-4-5';

  const emailBlock = emails
    .map((e, i) => `--- Email ${i + 1} ---\nTo: ${e.to}\nSubject: ${e.subject}\n\n${e.body}`)
    .join('\n\n');

  const prompt = `Below are ${emails.length} emails written by Patrick Harrington, General Manager at Wallace Mazda in Stuart, Florida.

Analyze his personal writing style in detail. Extract specific, concrete patterns — not generic advice. The goal is to allow an AI to ghost-write emails that are indistinguishable from his own.

Focus on:
1. GREETING STYLE — How does he open emails? (e.g. "Hi [first name]," / "Hey," / "Good morning,")
2. SIGN-OFF STYLE — How does he close? Exact phrases and signature format
3. SENTENCE STRUCTURE — Short and punchy vs. longer flowing sentences? Mix?
4. TONE — Level of formality, warmth, directness. Any humor or personality?
5. VOCABULARY — Specific words or phrases he favors or avoids
6. HOW HE HANDLES REQUESTS — How does he ask for things, follow up, push for next steps?
7. HOW HE HANDLES BAD NEWS — Complaints, disputes, unhappy customers
8. LENGTH PREFERENCE — How long are his typical emails?
9. UNIQUE QUIRKS — Anything distinctive that makes his writing recognizable
10. WHAT TO AVOID — Things that would sound "off" or unlike him

Then produce a concise STYLE GUIDE in JSON format:

{
  "greeting_style": "...",
  "signoff_style": "...",
  "tone": "...",
  "sentence_style": "...",
  "vocabulary_notes": "...",
  "request_style": "...",
  "conflict_style": "...",
  "typical_length": "...",
  "quirks": "...",
  "avoid": "...",
  "example_phrases": ["...", "...", "..."],
  "sample_opening": "...",
  "sample_closing": "..."
}

EMAILS TO ANALYZE:
${emailBlock}`;

  console.log(`[StyleAnalyzer] Sending ${emails.length} emails to Claude ${model} for style analysis...`);

  const response = await anthropic.messages.create({
    model,
    max_tokens: 2048,
    messages: [{ role: 'user', content: prompt }],
  });

  const raw = response.content[0]?.text ?? '';

  // Extract JSON block
  const jsonMatch = raw.match(/\{[\s\S]*\}/);
  if (!jsonMatch) throw new Error('Could not extract JSON from Claude response:\n' + raw);

  return JSON.parse(jsonMatch[0]);
}

async function main() {
  const emails = await fetchSentEmails();

  if (emails.length < 5) {
    console.error('[StyleAnalyzer] Not enough sent emails found to analyze. Need at least 5.');
    process.exit(1);
  }

  const profile = await analyzeStyle(emails);

  const outputPath = path.join(__dirname, '..', 'src', 'ai', 'style-profile.json');
  fs.writeFileSync(outputPath, JSON.stringify(profile, null, 2));

  console.log('\n[StyleAnalyzer] Style profile saved to src/ai/style-profile.json\n');
  console.log('═══ Writing Style Profile ═══════════════════════════════');
  console.log(`Tone:           ${profile.tone}`);
  console.log(`Greeting:       ${profile.greeting_style}`);
  console.log(`Sign-off:       ${profile.signoff_style}`);
  console.log(`Sentence style: ${profile.sentence_style}`);
  console.log(`Typical length: ${profile.typical_length}`);
  console.log(`Quirks:         ${profile.quirks}`);
  console.log('Sample opening: ' + profile.sample_opening);
  console.log('Sample closing: ' + profile.sample_closing);
  console.log('═════════════════════════════════════════════════════════\n');
  console.log('The drafter will now use this profile for all future reply drafts.');
}

main().catch(err => {
  console.error('[StyleAnalyzer] Failed:', err.message);
  process.exit(1);
});
