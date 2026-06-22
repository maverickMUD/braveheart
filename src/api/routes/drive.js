/**
 * Drive API routes
 *
 * GET  /api/drive/files          — list files (query: folderId, q)
 * GET  /api/drive/files/:id      — read file content
 * GET  /api/drive/files/:id/meta — file metadata
 * POST /api/drive/files          — upload a file
 * GET  /api/drive/search         — search Drive
 */

'use strict';

const { Router } = require('express');
const { listFiles, readFile, uploadFile, searchFiles, getFileMeta } = require('../../integrations/drive');

const router = Router();

// GET /api/drive/files — list files in a folder
router.get('/files', async (req, res) => {
  const { folderId, q, limit = 100 } = req.query;
  try {
    const files = await listFiles({ folderId: folderId || null, query: q || null, pageSize: Number(limit) });
    res.json(files);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/drive/search — search files
router.get('/search', async (req, res) => {
  const { q } = req.query;
  if (!q) return res.status(400).json({ error: 'q is required' });
  try {
    const files = await searchFiles(q);
    res.json(files);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/drive/files/:id/meta — file metadata
router.get('/files/:id/meta', async (req, res) => {
  try {
    const meta = await getFileMeta(req.params.id);
    res.json(meta);
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});

// GET /api/drive/files/:id — read file content
router.get('/files/:id', async (req, res) => {
  try {
    const result = await readFile(req.params.id);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/drive/files — upload a file
router.post('/files', async (req, res) => {
  const { name, content, folderId, mimeType } = req.body;
  if (!name || !content) return res.status(400).json({ error: 'name and content required' });
  try {
    const result = await uploadFile(name, content, { folderId, mimeType });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
