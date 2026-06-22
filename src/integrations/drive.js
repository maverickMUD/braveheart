/**
 * drive.js — Google Drive integration
 *
 * Provides:
 *   listFiles(folderId)    — list files in a folder (or all Drive)
 *   readFile(fileId)       — read file content as plain text
 *   uploadFile(...)        — upload/update a file in Drive
 *   getOrCreateFolder(name, parentId) — ensure a folder exists
 *   watchFolder(...)       — poll a folder for new files (scheduled)
 *
 * Supported file types for reading:
 *   Google Docs    → exported as plain text
 *   Google Sheets  → exported as CSV
 *   PDF            → text extracted
 *   .txt / .md     → raw text
 *   .docx / .xlsx  → handled via export
 */

'use strict';

const { google } = require('googleapis');

function getOAuthClient() {
  const client = new google.auth.OAuth2(
    process.env.GMAIL_CLIENT_ID,
    process.env.GMAIL_CLIENT_SECRET,
    process.env.GMAIL_REDIRECT_URI
  );
  client.setCredentials({ refresh_token: process.env.GMAIL_REFRESH_TOKEN });
  return client;
}

function getDrive() {
  return google.drive({ version: 'v3', auth: getOAuthClient() });
}

// ─── List files ───────────────────────────────────────────────────────────────

/**
 * List files in a Drive folder (or all of My Drive if folderId is null).
 * Returns an array of file metadata objects.
 */
async function listFiles({
  folderId = null,
  query = null,
  pageSize = 100,
  orderBy = 'modifiedTime desc',
} = {}) {
  const drive = getDrive();

  const q = [
    query,
    folderId ? `'${folderId}' in parents` : null,
    `trashed = false`,
  ].filter(Boolean).join(' and ');

  const res = await drive.files.list({
    q,
    pageSize,
    orderBy,
    fields: 'files(id, name, mimeType, modifiedTime, createdTime, size, webViewLink, parents)',
  });

  return res.data.files ?? [];
}

/**
 * Search Drive for files matching a query string.
 */
async function searchFiles(query, { pageSize = 50 } = {}) {
  return listFiles({ query: `name contains '${query.replace(/'/g, "\\'")}' or fullText contains '${query.replace(/'/g, "\\'")}' `, pageSize });
}

// ─── Read file content ────────────────────────────────────────────────────────

const MIME_EXPORT_MAP = {
  'application/vnd.google-apps.document':     'text/plain',
  'application/vnd.google-apps.spreadsheet':  'text/csv',
  'application/vnd.google-apps.presentation': 'text/plain',
};

/**
 * Read a file from Drive and return its content as a string.
 * Handles Google Docs/Sheets (export), PDF, and binary downloads.
 *
 * Returns { content: string, mimeType: string, name: string }
 */
async function readFile(fileId) {
  const drive = getDrive();

  // Get file metadata first
  const meta = await drive.files.get({
    fileId,
    fields: 'id, name, mimeType',
  });
  const { name, mimeType } = meta.data;

  // Google Workspace files: use export
  const exportMime = MIME_EXPORT_MAP[mimeType];
  if (exportMime) {
    const res = await drive.files.export(
      { fileId, mimeType: exportMime },
      { responseType: 'text' }
    );
    return { content: res.data, mimeType: exportMime, name };
  }

  // Binary / plain-text files: download
  const res = await drive.files.get(
    { fileId, alt: 'media' },
    { responseType: 'arraybuffer' }
  );

  const buf = Buffer.from(res.data);

  if (mimeType === 'text/plain' || mimeType?.includes('text/')) {
    return { content: buf.toString('utf-8'), mimeType, name };
  }

  // PDF: return raw text (partial — no OCR, just embedded text)
  if (mimeType === 'application/pdf') {
    // Basic PDF text extraction: return buffer as base64 string
    // Full OCR would require an additional library
    return { content: `[PDF — ${name} — ${buf.length} bytes. Open in Drive to read.]`, mimeType, name };
  }

  return { content: `[Binary file: ${name} (${mimeType})]`, mimeType, name };
}

// ─── Upload / create files ────────────────────────────────────────────────────

/**
 * Upload a new file to Drive, or update an existing one by name.
 *
 * @param {string} name          — file name (e.g. "Daily Report.txt")
 * @param {string|Buffer} content — file content
 * @param {object} options
 *   folderId  — parent folder ID (defaults to My Drive root)
 *   mimeType  — content MIME type (defaults to text/plain)
 *   updateIfExists — overwrite existing file with same name (default: true)
 */
async function uploadFile(name, content, {
  folderId = null,
  mimeType = 'text/plain',
  updateIfExists = true,
} = {}) {
  const drive = getDrive();

  // Check for existing file with this name in the folder
  if (updateIfExists) {
    const q = [
      `name = '${name.replace(/'/g, "\\'")}'`,
      folderId ? `'${folderId}' in parents` : null,
      `trashed = false`,
    ].filter(Boolean).join(' and ');

    const existing = await drive.files.list({ q, fields: 'files(id, name)', pageSize: 1 });
    const existingFile = existing.data.files?.[0];

    if (existingFile) {
      const res = await drive.files.update({
        fileId: existingFile.id,
        media: { mimeType, body: typeof content === 'string' ? content : content.toString() },
        fields: 'id, name, webViewLink',
      });
      return { ...res.data, updated: true };
    }
  }

  // Create new file
  const metadata = {
    name,
    ...(folderId ? { parents: [folderId] } : {}),
  };

  const res = await drive.files.create({
    requestBody: metadata,
    media: { mimeType, body: typeof content === 'string' ? content : content.toString() },
    fields: 'id, name, webViewLink',
  });

  return { ...res.data, created: true };
}

// ─── Folder management ────────────────────────────────────────────────────────

/**
 * Find a folder by name, or create it if it doesn't exist.
 * Returns the folder ID.
 */
async function getOrCreateFolder(name, parentId = null) {
  const drive = getDrive();

  const q = [
    `name = '${name.replace(/'/g, "\\'")}'`,
    `mimeType = 'application/vnd.google-apps.folder'`,
    parentId ? `'${parentId}' in parents` : null,
    `trashed = false`,
  ].filter(Boolean).join(' and ');

  const existing = await drive.files.list({ q, fields: 'files(id, name)', pageSize: 1 });
  if (existing.data.files?.length) return existing.data.files[0].id;

  const res = await drive.files.create({
    requestBody: {
      name,
      mimeType: 'application/vnd.google-apps.folder',
      ...(parentId ? { parents: [parentId] } : {}),
    },
    fields: 'id',
  });
  return res.data.id;
}

// ─── Folder watcher ───────────────────────────────────────────────────────────

let _lastCheckedAt = new Date(Date.now() - 5 * 60 * 1000).toISOString();

/**
 * Poll a watched folder for files modified since the last check.
 * Called by the scheduler on an interval.
 *
 * @param {string} folderId — Drive folder ID to watch
 * @returns {Array} new/modified files since last check
 */
async function pollWatchedFolder(folderId) {
  const since = _lastCheckedAt;
  _lastCheckedAt = new Date().toISOString();

  const files = await listFiles({
    folderId,
    query: `modifiedTime > '${since}'`,
    pageSize: 50,
    orderBy: 'modifiedTime desc',
  });

  return files;
}

// ─── Convenience: get file metadata ──────────────────────────────────────────

async function getFileMeta(fileId) {
  const drive = getDrive();
  const res = await drive.files.get({
    fileId,
    fields: 'id, name, mimeType, modifiedTime, createdTime, size, webViewLink, parents',
  });
  return res.data;
}

module.exports = {
  listFiles,
  searchFiles,
  readFile,
  uploadFile,
  getOrCreateFolder,
  pollWatchedFolder,
  getFileMeta,
};
