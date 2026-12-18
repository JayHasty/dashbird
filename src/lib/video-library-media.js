/**
 * Watch feed — stream one TikTok video to the browser and keep a copy on disk.
 * Play URLs expire, so the first play fetches the file and later plays read
 * data/video-library/media/<videoId>.mp4.
 */
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { once } from 'node:events';
import path from 'node:path';
import { fixHostOwnership } from './fix-host-ownership.js';
import { VIDEO_LIBRARY_MEDIA_DIR } from './video-library-store.js';
import { TiktokError, fetchTiktokPost, openTiktokMedia } from './video-library-tiktok.js';

const MAX_VIDEO_BYTES = 80 * 1024 * 1024;

/** @type {Map<string, Promise<void>>} */
const inflight = new Map();

/**
 * @param {Buffer} buf
 */
function looksLikeVideo(buf) {
  const n = Math.min(buf.length, 64);
  if (n < 12) return false;
  const head = buf.subarray(0, n).toString('latin1');
  if (head.includes('ftyp') || head.includes('moov') || head.includes('mdat')) return true;
  return buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
}

/**
 * @param {string} file
 */
async function fileReady(file) {
  try {
    const info = await stat(file);
    return info.size > 4096;
  } catch {
    return false;
  }
}

/**
 * @param {import('express').Response} res
 * @param {string} file
 */
function sendCached(res, file) {
  return new Promise((resolve, reject) => {
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.type('video/mp4');
    res.sendFile(file, (err) => {
      if (err && !res.headersSent) reject(err);
      else resolve();
    });
  });
}

/**
 * @param {Buffer} buf
 * @param {import('fs').WriteStream} out
 * @param {import('express').Response} res
 * @param {{ gone: boolean }} client
 */
async function writeBoth(buf, out, res, client) {
  if (!out.write(buf)) await once(out, 'drain');
  if (client.gone || res.destroyed) return;
  try {
    if (!res.write(buf)) await Promise.race([once(res, 'drain'), once(res, 'close')]);
  } catch {
    client.gone = true;
  }
}

/**
 * @param {string} url
 * @param {string} cookies
 * @param {string} file
 * @param {import('express').Response} res
 */
async function pipeOne(url, cookies, file, res) {
  const response = await openTiktokMedia(url, cookies);
  const body = response.body;
  if (!body) throw new TiktokError('unavailable', "TikTok didn't send the video.", { retryable: true });

  const reader = body.getReader();
  /** @type {Buffer[]} */
  const head = [];
  let total = 0;
  while (total < 32) {
    const { done, value } = await reader.read();
    if (done) break;
    const buf = Buffer.from(value);
    head.push(buf);
    total += buf.length;
    if (total > MAX_VIDEO_BYTES) {
      await reader.cancel().catch(() => {});
      throw new TiktokError('too_large', 'That video is too large to keep.');
    }
  }
  const sniffed = Buffer.concat(head);
  if (!looksLikeVideo(sniffed)) {
    await reader.cancel().catch(() => {});
    throw new TiktokError('unavailable', "TikTok didn't send a video file.", { retryable: true });
  }

  await mkdir(VIDEO_LIBRARY_MEDIA_DIR, { recursive: true });
  const part = `${file}.part`;
  const out = createWriteStream(part);
  out.on('error', () => {});
  const client = { gone: false };
  const onClose = () => {
    if (!res.writableEnded) client.gone = true;
  };
  res.on('close', onClose);

  try {
    if (!client.gone && !res.destroyed) {
      res.status(200);
      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('Cache-Control', 'private, no-transform');
    }
    await writeBoth(sniffed, out, res, client);
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const buf = Buffer.from(value);
      total += buf.length;
      if (total > MAX_VIDEO_BYTES) {
        await reader.cancel().catch(() => {});
        throw new TiktokError('too_large', 'That video is too large to keep.');
      }
      await writeBoth(buf, out, res, client);
    }
    out.end();
    await once(out, 'finish');
    await rename(part, file);
    await fixHostOwnership([VIDEO_LIBRARY_MEDIA_DIR, file]);
    if (!client.gone && !res.writableEnded && !res.destroyed) res.end();
  } catch (e) {
    out.destroy();
    await reader.cancel().catch(() => {});
    await rm(part, { force: true }).catch(() => {});
    if (res.headersSent && !res.destroyed) res.destroy();
    throw e;
  } finally {
    res.off('close', onClose);
  }
}

/**
 * @param {{ videoId: string, creatorHandle?: string }} item
 * @param {string} file
 * @param {import('express').Response} res
 */
async function pipeFresh(item, file, res) {
  const { playUrls, cookies } = await fetchTiktokPost({
    videoId: String(item.videoId),
    handle: String(item.creatorHandle || ''),
  });
  const urls = Array.isArray(playUrls) ? playUrls : [];
  if (!urls.length) throw new TiktokError('unavailable', "TikTok didn't include a video file for this post.");

  /** @type {Error | null} */
  let last = null;
  for (const url of urls) {
    try {
      await pipeOne(url, cookies || '', file, res);
      return;
    } catch (e) {
      last = e instanceof Error ? e : new Error(String(e));
      await rm(`${file}.part`, { force: true }).catch(() => {});
      if (res.headersSent) throw last;
    }
  }
  throw last || new TiktokError('unavailable', "This video didn't load.", { retryable: true });
}

/**
 * Send the video for a library row. The first request saves the file while streaming it;
 * a second request for the same post waits, then sends the file.
 * @param {{ videoId?: string, creatorHandle?: string }} item
 * @param {import('express').Response} res
 */
export async function streamLibraryVideo(item, res) {
  const videoId = String(item?.videoId || '');
  if (!/^\d{8,25}$/.test(videoId)) throw new TiktokError('unavailable', 'This post has no video file.');
  const file = path.join(VIDEO_LIBRARY_MEDIA_DIR, `${videoId}.mp4`);
  if (await fileReady(file)) {
    await sendCached(res, file);
    return;
  }

  const existing = inflight.get(videoId);
  if (existing) {
    await existing;
    if (!(await fileReady(file))) {
      throw new TiktokError('unavailable', "This video didn't load.", { retryable: true });
    }
    await sendCached(res, file);
    return;
  }

  /** @type {(value?: void) => void} */
  let resolveGate = () => {};
  /** @type {(err: Error) => void} */
  let rejectGate = () => {};
  const gate = new Promise((resolve, reject) => {
    resolveGate = resolve;
    rejectGate = reject;
  });
  gate.catch(() => {});
  inflight.set(videoId, gate);
  try {
    await pipeFresh(item, file, res);
    resolveGate();
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e));
    rejectGate(err);
    throw err;
  } finally {
    inflight.delete(videoId);
  }
}
