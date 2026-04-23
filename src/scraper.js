const axios = require('axios');
const cheerio = require('cheerio');

const BASE_URL = 'https://weebcentral.com';
const DELAY_MS = parseInt(process.env.REQUEST_DELAY_MS || '800', 10);
const IMAGE_DELAY_MS = parseInt(process.env.IMAGE_DELAY_MS || '300', 10);

// Mimics a real Chrome browser to avoid 403 blocks
const http = axios.create({
  timeout: 30000,
  decompress: true,
  maxRedirects: 5,
  headers: {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
    Accept:
      'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    'Accept-Encoding': 'gzip, deflate, br',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'none',
    'Sec-Fetch-User': '?1',
    'Upgrade-Insecure-Requests': '1',
    Connection: 'keep-alive',
  },
});

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchHtml(url, referer) {
  const config = {};
  if (referer) {
    config.headers = {
      Referer: referer,
      'Sec-Fetch-Site': 'same-origin',
    };
  }
  const { data } = await http.get(url, config);
  return data;
}

// ─── Utilities ────────────────────────────────────────────────────────────────

function sanitizeFilename(name) {
  return String(name)
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

function padNumber(num, size = 4) {
  return String(Math.round(num)).padStart(size, '0');
}

function getImageExtension(url) {
  const clean = url.split('?')[0].split('#')[0];
  const match = clean.match(/\.([a-zA-Z0-9]{2,5})$/);
  return match ? match[1].toLowerCase() : 'jpg';
}

// ─── Series scraping ──────────────────────────────────────────────────────────

async function getSeriesInfo(seriesId) {
  const url = `${BASE_URL}/series/${seriesId}`;
  const html = await fetchHtml(url);
  const $ = cheerio.load(html);

  // Title: try progressively broader selectors
  const title = (
    $('h1').not('nav h1').first().text() ||
    $('[class*="title"]').not('nav *').first().text() ||
    $('title').text().split(/[-|]/)[0]
  ).trim();

  // Cover image
  const cover =
    $('img[class*="cover"]').first().attr('src') ||
    $('img[class*="poster"]').first().attr('src') ||
    $('section img, aside img, [class*="series-image"] img').first().attr('src') ||
    $('figure img').first().attr('src') ||
    null;

  // Description / synopsis
  const description = (
    $('[class*="description"] p, [class*="synopsis"] p, [class*="summary"] p').first().text() ||
    $('[class*="description"], [class*="synopsis"], [class*="summary"]').first().text()
  ).trim();

  // Author
  const author = (
    $('[class*="author"] a, [class*="author"] span').first().text() ||
    $('[class*="author"]').first().text()
  ).trim();

  // Status
  const status = ($('[class*="status"]').first().text() || '').trim();

  // Genres / tags
  const genreSet = new Set();
  $('[class*="genre"] a, [class*="tag"] a, [class*="genre"] span').each((_, el) => {
    const t = $(el).text().trim();
    if (t) genreSet.add(t);
  });

  // Chapter list – primary: links containing /chapters/ in href
  const chapMap = new Map();

  function collectChapters($ctx) {
    $ctx('a[href*="/chapters/"]').each((_, el) => {
      const href = $ctx(el).attr('href') || '';
      const m = href.match(/\/chapters\/([^/?#]+)/);
      if (!m) return;
      const id = m[1];
      if (chapMap.has(id)) return;
      const text = $ctx(el).text().trim();
      const numMatch = text.match(/(\d+(?:\.\d+)?)/);
      chapMap.set(id, {
        id,
        number: numMatch ? parseFloat(numMatch[1]) : 0,
        title: text || `Chapter ${id}`,
        url: href.startsWith('http') ? href : `${BASE_URL}${href}`,
      });
    });
  }

  collectChapters($);

  // Secondary: try /full-chapter-list sub-path (common on manga sites when list is truncated)
  if (chapMap.size === 0) {
    try {
      const listHtml = await fetchHtml(`${url}/full-chapter-list`, url);
      const $2 = cheerio.load(listHtml);
      collectChapters($2);
    } catch {
      // not available on this site, ignore
    }
  }

  const chapters = Array.from(chapMap.values()).sort((a, b) => a.number - b.number);

  return {
    id: seriesId,
    title: title || `Series ${seriesId}`,
    cover: cover || null,
    description: description || '',
    author: author || '',
    status: status || '',
    genres: Array.from(genreSet),
    chapters,
    url,
  };
}

// ─── Chapter image scraping ───────────────────────────────────────────────────

async function getChapterImages(chapterId, seriesUrl) {
  const url = `${BASE_URL}/chapters/${chapterId}`;
  const html = await fetchHtml(url, seriesUrl || BASE_URL);

  // Pattern 1: ts_reader.run({...}) — used by WordPress WP-Manga / MangaLib themes
  const tsMatch = html.match(/ts_reader\.run\s*\(\s*(\{[\s\S]*?\})\s*\)/);
  if (tsMatch) {
    try {
      const data = JSON.parse(tsMatch[1]);
      const source = (data.sources || [])[0];
      if (source?.images?.length) {
        const base = source.source ? source.source.replace(/\/?$/, '/') : '';
        return source.images.map((img) => (img.startsWith('http') ? img : base + img));
      }
    } catch {}
  }

  // Pattern 2: named JS array / object containing image URLs
  const varPatterns = [
    /(?:window\.)?(?:chapImages|pageImages|imgList|chapterImages|imageList|imgUrls)\s*=\s*(\[[\s\S]*?\])\s*[;,]/,
    /var\s+(?:images|imgs|pages|pageList|imgArray)\s*=\s*(\[[\s\S]*?\])\s*[;,]/,
    /"images"\s*:\s*(\[[\s\S]*?"\])/,
    /"pages"\s*:\s*(\[[\s\S]*?"\])/,
  ];
  for (const pat of varPatterns) {
    const m = html.match(pat);
    if (!m) continue;
    try {
      const arr = JSON.parse(m[1]);
      const urls = arr
        .map((x) => (typeof x === 'string' ? x : x?.url || x?.src || x?.image || x?.path))
        .filter(Boolean);
      if (urls.length) return urls;
    } catch {}
  }

  // Pattern 3: window.__NEXT_DATA__ (Next.js SSR)
  const nextMatch = html.match(/window\.__NEXT_DATA__\s*=\s*(\{[\s\S]*?\})\s*<\/script>/);
  if (nextMatch) {
    try {
      const data = JSON.parse(nextMatch[1]);
      const pp = data?.props?.pageProps;
      const candidates = [pp?.images, pp?.pages, pp?.chapter?.images, pp?.chapter?.pages];
      for (const c of candidates) {
        if (Array.isArray(c) && c.length) {
          return c.map((i) => (typeof i === 'string' ? i : i?.url || i?.src)).filter(Boolean);
        }
      }
    } catch {}
  }

  // Pattern 4: <script type="application/json"> embedded data
  const $ = cheerio.load(html);
  let found = [];
  $('script[type="application/json"]').each((_, el) => {
    if (found.length) return;
    try {
      const data = JSON.parse($(el).html() || '{}');
      for (const key of ['images', 'pages', 'imgs']) {
        if (Array.isArray(data[key]) && data[key].length) {
          found = data[key].map((i) => (typeof i === 'string' ? i : i?.url)).filter(Boolean);
          return;
        }
      }
    } catch {}
  });
  if (found.length) return found;

  // Pattern 5: img tags with CDN-like src (last resort)
  const directSrcs = $('img[src]')
    .map((_, el) => $(el).attr('src'))
    .get()
    .filter(
      (src) =>
        src &&
        !src.includes('logo') &&
        !src.includes('icon') &&
        !src.includes('avatar') &&
        (src.includes('cdn') ||
          src.includes('/manga') ||
          src.includes('/chapter') ||
          src.match(/\.(jpg|jpeg|png|webp)/i))
    );
  if (directSrcs.length) return directSrcs;

  // Pattern 6: data-src (lazy-loaded)
  const lazySrcs = $('img[data-src]')
    .map((_, el) => $(el).attr('data-src'))
    .get()
    .filter(Boolean);
  return lazySrcs;
}

// ─── Image download ───────────────────────────────────────────────────────────

async function downloadImage(imageUrl, chapterUrl) {
  const { data } = await http.get(imageUrl, {
    responseType: 'arraybuffer',
    timeout: 20000,
    headers: {
      Referer: chapterUrl || BASE_URL,
      Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
      'Sec-Fetch-Dest': 'image',
      'Sec-Fetch-Mode': 'no-cors',
      'Sec-Fetch-Site': 'cross-site',
    },
  });
  return Buffer.from(data);
}

module.exports = {
  BASE_URL,
  DELAY_MS,
  IMAGE_DELAY_MS,
  delay,
  sanitizeFilename,
  padNumber,
  getImageExtension,
  getSeriesInfo,
  getChapterImages,
  downloadImage,
  fetchHtml,
};
