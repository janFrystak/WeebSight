const archiver = require('archiver');
const {
  BASE_URL,
  DELAY_MS,
  IMAGE_DELAY_MS,
  delay,
  sanitizeFilename,
  padNumber,
  getImageExtension,
  getChapterImages,
  downloadImage,
} = require('./scraper');

/**
 * Streams a ZIP of the selected chapters directly into the HTTP response.
 *
 * ZIP layout:
 *   SeriesTitle/
 *     metadata.json
 *     Chapter 0001 - Title/
 *       metadata.json
 *       001.jpg
 *       002.jpg
 *       ...
 */
async function streamSeriesDownload(res, seriesId, chapters, seriesTitle) {
  const safeTitle = sanitizeFilename(seriesTitle || seriesId);
  const seriesUrl = `${BASE_URL}/series/${seriesId}`;

  res.setHeader('Content-Type', 'application/zip');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${safeTitle.replace(/"/g, "'")}.zip"`
  );
  res.setHeader('Transfer-Encoding', 'chunked');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  const archive = archiver('zip', {
    store: true, // no compression — JPEG/WebP/PNG don't compress further
    forceLocalTime: true,
  });

  archive.on('error', (err) => {
    console.error('[archiver] error:', err.message);
    if (!res.writableEnded) res.end();
  });

  archive.pipe(res);

  // Series-level metadata
  const seriesMeta = {
    id: seriesId,
    title: seriesTitle,
    downloadedAt: new Date().toISOString(),
    totalChaptersDownloaded: chapters.length,
    source: seriesUrl,
  };
  archive.append(JSON.stringify(seriesMeta, null, 2), {
    name: `${safeTitle}/metadata.json`,
  });

  // Download each chapter sequentially
  for (const chapter of chapters) {
    const chapterDirName = `Chapter ${padNumber(chapter.number)} - ${sanitizeFilename(chapter.title)}`;
    const chapterPath = `${safeTitle}/${chapterDirName}`;

    console.log(`[download] chapter ${chapter.number} (${chapter.id})`);

    let images = [];
    try {
      images = await getChapterImages(chapter.id, seriesUrl);
    } catch (err) {
      console.error(`[download] failed to get images for chapter ${chapter.id}: ${err.message}`);
      archive.append(
        `Could not retrieve chapter images.\nError: ${err.message}\nURL: ${BASE_URL}/chapters/${chapter.id}`,
        { name: `${chapterPath}/ERROR.txt` }
      );
      await delay(DELAY_MS);
      continue;
    }

    if (images.length === 0) {
      archive.append(
        `No images found for this chapter.\nThis may mean the scraper selectors need updating.\nChapter URL: ${BASE_URL}/chapters/${chapter.id}`,
        { name: `${chapterPath}/NO_IMAGES.txt` }
      );
      await delay(DELAY_MS);
      continue;
    }

    // Chapter metadata
    const chapterMeta = {
      id: chapter.id,
      number: chapter.number,
      title: chapter.title,
      pageCount: images.length,
      downloadedAt: new Date().toISOString(),
      source: `${BASE_URL}/chapters/${chapter.id}`,
    };
    archive.append(JSON.stringify(chapterMeta, null, 2), {
      name: `${chapterPath}/metadata.json`,
    });

    // Download each page
    for (let i = 0; i < images.length; i++) {
      const imgUrl = images[i];
      const ext = getImageExtension(imgUrl);
      const filename = `${padNumber(i + 1, 3)}.${ext}`;

      try {
        const buf = await downloadImage(imgUrl, `${BASE_URL}/chapters/${chapter.id}`);
        archive.append(buf, { name: `${chapterPath}/${filename}` });
      } catch (err) {
        console.error(`[download] page ${i + 1} failed: ${err.message}`);
        // Leave a stub so page numbering is preserved
        archive.append(`Failed to download: ${imgUrl}\nError: ${err.message}`, {
          name: `${chapterPath}/${filename}.error.txt`,
        });
      }

      if (i < images.length - 1) await delay(IMAGE_DELAY_MS);
    }

    await delay(DELAY_MS);
  }

  await archive.finalize();
}

module.exports = { streamSeriesDownload };
