/* ── Helpers ─────────────────────────────────────────────────────────────── */
const qs = (sel) => document.querySelector(sel);

function esc(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showLoading(text) {
  qs('#loading-text').textContent = text || 'Loading…';
  qs('#loading-overlay').classList.remove('hidden');
}
function hideLoading() {
  qs('#loading-overlay').classList.add('hidden');
}

function showError(msg) {
  const el = qs('#lookup-error');
  el.textContent = msg;
  el.classList.remove('hidden');
}
function hideError() {
  qs('#lookup-error').classList.add('hidden');
}

/* ── Series ID extraction ────────────────────────────────────────────────── */
function extractSeriesId(raw) {
  const trimmed = raw.trim();
  // Full URL: pull out the path segment after /series/
  const urlMatch = trimmed.match(/weebcentral\.com\/series\/([^/?#\s]+)/i);
  if (urlMatch) return urlMatch[1];
  // Just the identifier (no slashes, no spaces)
  if (!/[\s/]/.test(trimmed)) return trimmed;
  return trimmed;
}

/* ── State ───────────────────────────────────────────────────────────────── */
let currentSeries = null;

/* ── Render series info ──────────────────────────────────────────────────── */
function renderSeries(series) {
  const cover = qs('#series-cover');
  if (series.cover) {
    cover.src = series.cover;
    cover.style.display = '';
  } else {
    cover.style.display = 'none';
  }

  qs('#series-title').textContent = series.title;

  const meta = qs('#series-meta');
  const badges = [];
  if (series.author) badges.push(`<span class="meta-badge author">${esc(series.author)}</span>`);
  if (series.status) badges.push(`<span class="meta-badge">${esc(series.status)}</span>`);
  (series.genres || []).slice(0, 6).forEach((g) => {
    badges.push(`<span class="meta-badge">${esc(g)}</span>`);
  });
  meta.innerHTML = badges.join('');

  qs('#series-desc').textContent = series.description || '';
}

/* ── Render chapter list ─────────────────────────────────────────────────── */
function renderChapters(chapters) {
  const list = qs('#chapters-list');
  qs('#chapter-count').textContent = chapters.length;

  if (!chapters.length) {
    list.innerHTML = '<p class="no-chapters">No chapters found. The scraper may need selector updates for this series.</p>';
    updateSelectedCount();
    return;
  }

  const fragment = document.createDocumentFragment();

  chapters.forEach((ch) => {
    const row = document.createElement('div');
    row.className = 'chapter-item';
    row.dataset.id = ch.id;
    row.setAttribute('role', 'listitem');

    const cbId = `cb-${CSS.escape(ch.id)}`;
    row.innerHTML = `
      <input type="checkbox" id="${cbId}" data-id="${esc(ch.id)}" />
      <span class="ch-num">Ch.&nbsp;${esc(String(ch.number))}</span>
      <label class="ch-label" for="${cbId}" title="${esc(ch.title)}">${esc(ch.title)}</label>
    `;

    row.addEventListener('click', (e) => {
      if (e.target.tagName === 'LABEL') return; // label already toggles checkbox
      if (e.target.tagName !== 'INPUT') {
        const cb = row.querySelector('input');
        cb.checked = !cb.checked;
      }
      syncRowState(row);
      updateSelectedCount();
    });

    row.querySelector('input').addEventListener('change', () => {
      syncRowState(row);
      updateSelectedCount();
    });

    fragment.appendChild(row);
  });

  list.innerHTML = '';
  list.appendChild(fragment);
  updateSelectedCount();
}

function syncRowState(row) {
  const checked = row.querySelector('input').checked;
  row.classList.toggle('checked', checked);
}

function updateSelectedCount() {
  const count = document.querySelectorAll('#chapters-list input:checked').length;
  qs('#selected-count').textContent = `${count} selected`;
  qs('#download-btn').disabled = count === 0;
}

function getSelectedChapters() {
  const result = [];
  document.querySelectorAll('#chapters-list input:checked').forEach((cb) => {
    const ch = currentSeries.chapters.find((c) => c.id === cb.dataset.id);
    if (ch) result.push(ch);
  });
  return result.sort((a, b) => a.number - b.number);
}

/* ── Lookup ──────────────────────────────────────────────────────────────── */
async function handleLookup() {
  const raw = qs('#series-input').value;
  if (!raw.trim()) return;

  const id = extractSeriesId(raw);
  hideError();
  showLoading('Fetching series info…');

  try {
    const res = await fetch(`/api/series/${encodeURIComponent(id)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

    currentSeries = data;
    renderSeries(data);
    renderChapters(data.chapters);

    qs('#series-section').classList.remove('hidden');
    qs('#series-section').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) {
    showError(`Error: ${err.message}`);
  } finally {
    hideLoading();
  }
}

/* ── Download ────────────────────────────────────────────────────────────── */
async function handleDownload() {
  if (!currentSeries) return;
  const chapters = getSelectedChapters();
  if (!chapters.length) return;

  const btn = qs('#download-btn');
  const status = qs('#download-status');

  btn.disabled = true;
  status.textContent = `Preparing ${chapters.length} chapter(s) — requesting download token…`;

  try {
    // Step 1: register the download job, get a single-use token
    const prepRes = await fetch('/api/download/prepare', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        seriesId: currentSeries.id,
        chapters,
        seriesTitle: currentSeries.title,
      }),
    });
    const prepData = await prepRes.json();
    if (!prepRes.ok) throw new Error(prepData.error || `HTTP ${prepRes.status}`);

    // Step 2: trigger the browser download via a hidden anchor
    // The server streams the ZIP directly — no RAM buffering in the browser.
    const { token } = prepData;
    status.textContent = `Downloading… check your browser's download bar. Large downloads take time.`;

    const a = document.createElement('a');
    a.href = `/api/download/${token}`;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();

    // Give the user some feedback after a short pause
    setTimeout(() => {
      status.textContent = `Download started for ${chapters.length} chapter(s). Hang tight!`;
    }, 1500);
  } catch (err) {
    status.textContent = `Error: ${err.message}`;
  } finally {
    // Re-enable after a moment so the user can't spam-click
    setTimeout(() => {
      btn.disabled = chapters.length === 0;
    }, 3000);
  }
}

/* ── Chapter filter ──────────────────────────────────────────────────────── */
qs('#chapter-filter').addEventListener('input', (e) => {
  const q = e.target.value.toLowerCase();
  document.querySelectorAll('#chapters-list .chapter-item').forEach((row) => {
    const text = row.textContent.toLowerCase();
    row.style.display = text.includes(q) ? '' : 'none';
  });
});

/* ── Select / Deselect all (respects filter) ─────────────────────────────── */
qs('#select-all-btn').addEventListener('click', () => {
  document
    .querySelectorAll('#chapters-list .chapter-item:not([style*="display: none"]) input')
    .forEach((cb) => {
      cb.checked = true;
      syncRowState(cb.closest('.chapter-item'));
    });
  updateSelectedCount();
});

qs('#deselect-all-btn').addEventListener('click', () => {
  document.querySelectorAll('#chapters-list input').forEach((cb) => {
    cb.checked = false;
    syncRowState(cb.closest('.chapter-item'));
  });
  updateSelectedCount();
});

/* ── Event listeners ─────────────────────────────────────────────────────── */
qs('#lookup-btn').addEventListener('click', handleLookup);
qs('#series-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') handleLookup();
});
qs('#download-btn').addEventListener('click', handleDownload);
