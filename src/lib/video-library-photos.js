/**
 * TikTok photo albums and articles.
 *
 * A photo post has its slides under imagePost.images. TikTok lets the viewer swipe
 * sideways through those slides. A photo post that has a title shows that title as
 * a headline above the caption, which is how TikTok presents an article-style post.
 *
 * Slide image links expire, so each slide is saved under
 * data/video-library/photos/<videoId>/<index>.jpg.
 */
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { fixHostOwnership } from './fix-host-ownership.js';
import {
  VIDEO_LIBRARY_PHOTOS_DIR,
  getItem,
  listItems,
  updateItem,
} from './video-library-store.js';
import { TiktokError, fetchTiktokImage, fetchTiktokPost } from './video-library-tiktok.js';

const MAX_PHOTOS = 35;

/** @type {Map<string, Promise<void>>} */
const inflight = new Map();

/**
 * @param {string} videoId
 * @param {number} index zero-based
 */
export function photoFile(videoId, index) {
  return path.join(VIDEO_LIBRARY_PHOTOS_DIR, videoId, `${index + 1}.jpg`);
}

/**
 * @param {string} videoId
 * @param {number} count
 */
function savedCount(videoId, count) {
  if (!count) return 0;
  let n = 0;
  for (let i = 0; i < count; i += 1) {
    if (existsSync(photoFile(videoId, i))) n += 1;
  }
  return n;
}

/**
 * Download every slide of a photo post and remember its title and slide count.
 * @param {{ id: number, videoId?: string, creatorHandle?: string, media?: string }} item
 */
export async function ensurePhotoPost(item) {
  const videoId = String(item.videoId || '');
  if (!/^\d{8,25}$/.test(videoId)) {
    throw new TiktokError('unavailable', 'This post has no photos.');
  }
  const current = getItem(item.id);
  const known = Number(current?.photoCount) || 0;
  if (known > 0 && savedCount(videoId, known) === known) return current;

  const running = inflight.get(videoId);
  if (running) {
    await running;
    return getItem(item.id);
  }

  const task = (async () => {
    const { post, cookies } = await fetchTiktokPost({
      videoId,
      handle: String(item.creatorHandle || current?.creatorHandle || ''),
    });
    const urls = post.imageUrls.slice(0, MAX_PHOTOS);
    if (!urls.length) throw new TiktokError('unavailable', "TikTok didn't include photos for this post.");
    const dir = path.join(VIDEO_LIBRARY_PHOTOS_DIR, videoId);
    await mkdir(dir, { recursive: true });
    let saved = 0;
    for (let i = 0; i < urls.length; i += 1) {
      const file = photoFile(videoId, i);
      if (existsSync(file)) {
        saved += 1;
        continue;
      }
      try {
        const buf = await fetchTiktokImage(urls[i], cookies);
        if (!buf) continue;
        const jpeg = await sharp(buf, { failOn: 'none' })
          .rotate()
          .resize({ width: 1440, height: 2560, fit: 'inside', withoutEnlargement: true })
          .jpeg({ quality: 86, mozjpeg: true })
          .toBuffer();
        await writeFile(file, jpeg);
        saved += 1;
      } catch (e) {
        console.warn('[video-library] photo slide skipped:', videoId, i + 1, String(e?.message || e).slice(0, 120));
      }
    }
    await fixHostOwnership([VIDEO_LIBRARY_PHOTOS_DIR, dir]);
    if (!saved) throw new TiktokError('unavailable', "The photos for this post didn't load.", { retryable: true });
    updateItem(item.id, {
      media: 'photo',
      photo_title: post.photoTitle,
      photo_count: saved === urls.length ? urls.length : saved,
      description: post.description,
    });
  })();

  inflight.set(videoId, task);
  try {
    await task;
  } finally {
    inflight.delete(videoId);
  }
  return getItem(item.id);
}

/**
 * Fill in slides and titles for photo posts saved before slides were kept.
 * This reads TikTok again and does not run the model.
 */
export async function backfillPhotoPosts() {
  const groups = [
    listItems({ statuses: ['kept'], limit: 500 }),
    listItems({ statuses: ['rejected'], limit: 500 }),
  ];
  for (const group of groups) {
    for (const item of group.items || []) {
      if (item.media !== 'photo' || !item.videoId) continue;
      if (Number(item.photoCount) > 0) continue;
      try {
        await ensurePhotoPost(item);
      } catch (e) {
        console.warn('[video-library] photo backfill skipped:', item.id, String(e?.message || e).slice(0, 140));
      }
    }
  }
}
