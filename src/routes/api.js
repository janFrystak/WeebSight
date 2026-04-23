const express = require('express');
const crypto = require('crypto');
const { getSeriesInfo, fetchHtml, BASE_URL } = require('../scraper');
const { streamSeriesDownload } = require('../downloader');

const router = express.Router();

const MAX_CHAPTERS = parseInt(process.env.MAX_CHAPTERS_PER_DOWNLOAD || '50', 10);

// ─── In-memory token store for streaming downloads ────────────────────────────
// Tokens expire after 10 minutes. No server-side file storage needed.
const downloadTokens = new Map();

function pruneTokens() {
  const now = Date.now();
  for (const [k, v] of downloadTokens) {
    if (now - v.createdAt > 10 * 60 * 1000) downloadTokens.delete(k);
  }
}

// ─── GET /api/series/:id ──────────────────────────────────────────────────────
router.get('/series/:id', async (req, res) => {
  try {
    const info = await getSeriesInfo(req.params.id);
    res.json(info);
  } catch (err) {
    console.error('[api] series fetch error:', err.message);
    const status = err.response?.status;
    if (status === 404) return res.status(404).json({ error: 'Series not found on WeebCentral.' });
    if (status === 403)
      return res
        .status(502)
        .json({ error: 'WeebCentral blocked the request. Try again in a moment.' });
    res.status(500).json({ error: err.message || 'Failed to fetch series.' });
  }
});

// ─── POST /api/download/prepare ───────────────────────────────────────────────
// Validates the request and returns a short-lived token.
// The frontend then navigates to /api/download/:token to trigger the real download.
router.post('/download/prepare', (req, res) => {
  const { seriesId, chapters, seriesTitle } = req.body;

  if (!seriesId || typeof seriesId !== 'string') {
    return res.status(400).json({ error: 'seriesId is required.' });
  }
  if (!Array.isArray(chapters) || chapters.length === 0) {
    return res.status(400).json({ error: 'Select at least one chapter.' });
  }
  if (chapters.length > MAX_CHAPTERS) {
    return res.status(400).json({
      error: `Max ${MAX_CHAPTERS} chapters per download. Split into smaller batches.`,
    });
  }

  // Validate chapter shape
  for (const ch of chapters) {
    if (!ch.id || typeof ch.id !== 'string') {
      return res.status(400).json({ error: 'Each chapter must have a string id.' });
    }
  }

  pruneTokens();
  const token = crypto.randomUUID();
  downloadTokens.set(token, {
    seriesId,
    chapters,
    seriesTitle: String(seriesTitle || seriesId).slice(0, 300),
    createdAt: Date.now(),
  });

  res.json({ token });
});

// ─── GET /api/download/:token ─────────────────────────────────────────────────
// Streams the ZIP directly to the browser. No server-side storage of files.
router.get('/download/:token', async (req, res) => {
  const data = downloadTokens.get(req.params.token);
  if (!data) {
    return res.status(404).json({ error: 'Download token not found or expired (10 min limit).' });
  }
  downloadTokens.delete(req.params.token); // single-use

  try {
    await streamSeriesDownload(res, data.seriesId, data.chapters, data.seriesTitle);
  } catch (err) {
    console.error('[api] download stream error:', err.message);
    if (!res.headersSent) {
      res.status(500).json({ error: err.message || 'Download failed.' });
    }
  }
});

// ─── GET /api/debug/series/:id (dev only) ─────────────────────────────────────
// Dumps the raw HTML from WeebCentral — useful for identifying correct selectors
// when the scraper isn't extracting the right data.
if (process.env.NODE_ENV !== 'production') {
  router.get('/debug/series/:id', async (req, res) => {
    try {
      const html = await fetchHtml(`${BASE_URL}/series/${req.params.id}`);
      res.setHeader('Content-Type', 'text/html');
      res.send(html);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.get('/debug/chapter/:id', async (req, res) => {
    try {
      const html = await fetchHtml(`${BASE_URL}/chapters/${req.params.id}`);
      res.setHeader('Content-Type', 'text/html');
      res.send(html);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });
}

module.exports = router;
