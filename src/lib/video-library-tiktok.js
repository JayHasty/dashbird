/**
 * Video Library — read one TikTok post over plain HTTPS (no yt-dlp, no browser, no login).
 *
 * TikTok's public post page embeds the post as JSON in a rehydration <script>. From it we take
 * the description, creator, post date, on-screen text and the auto-caption track (WebVTT), which
 * together are what the judge reads. The same JSON names a play URL; Watch downloads that file
 * once and replays it from disk.
 *
 * Every outbound request is pinned to a TikTok hostname allowlist and to public addresses, hop by
 * hop, because the first URL comes from a share sheet and later ones come from TikTok's own JSON.
 */
import { assertPublicHttpUrl } from './public-http-url.js';

const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** Hosts a shared TikTok link may point at. */
const PAGE_HOSTS = new Set(['tiktok.com', 'www.tiktok.com', 'm.tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com']);
const SHORT_LINK_HOSTS = new Set(['vm.tiktok.com', 'vt.tiktok.com']);

/** Registrable domains TikTok serves captions, covers and photo-post images from. */
const MEDIA_DOMAINS = [
  'tiktok.com',
  'tiktokcdn.com',
  'tiktokcdn-us.com',
  'tiktokcdn-eu.com',
  'tiktokv.com',
  'tiktokv.us',
  'tiktokv.eu',
  'ttwstatic.com',
  'byteimg.com',
  'ibyteimg.com',
  'muscdn.com',
];

const MAX_PAGE_BYTES = 6 * 1024 * 1024;
const MAX_CAPTION_BYTES = 1024 * 1024;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_VIDEO_BYTES = 80 * 1024 * 1024;
const MAX_TRANSCRIPT_CHARS = 14_000;
const PLAY_TARGET_BITRATE = 1_000_000;

export class TiktokError extends Error {
  /**
   * @param {string} code machine code, e.g. 'unavailable'
   * @param {string} message sentence that is safe to show Jay
   * @param {{ retryable?: boolean }} [opts]
   */
  constructor(code, message, opts = {}) {
    super(message);
    this.name = 'TiktokError';
    this.code = code;
    this.retryable = Boolean(opts.retryable);
  }
}

/**
 * @param {string} hostname
 */
function isPageHost(hostname) {
  return PAGE_HOSTS.has(String(hostname || '').toLowerCase());
}

/**
 * @param {string} hostname
 */
function isMediaHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return MEDIA_DOMAINS.some((d) => h === d || h.endsWith(`.${d}`));
}

/**
 * First TikTok link in whatever a share sheet handed over. Android puts the link in `text`
 * (often after a sentence), so scan every field rather than trusting `url`.
 * @param {...unknown} parts
 * @returns {string | null}
 */
export function findTiktokUrl(...parts) {
  for (const part of parts) {
    const text = String(part ?? '');
    if (!text) continue;
    const matches = text.match(/https?:\/\/[^\s<>"'`]+/gi) || [];
    for (const raw of matches) {
      const cleaned = raw.replace(/[),.;!?\]]+$/, '');
      try {
        const u = new URL(cleaned);
        if (isPageHost(u.hostname)) return u.toString();
      } catch {
        // not a URL — keep scanning
      }
    }
  }
  // A link pasted by hand often has no scheme ("vm.tiktok.com/ZP8abc/").
  for (const part of parts) {
    const bare = String(part ?? '').match(/(?:^|\s)((?:(?:www|m|vm|vt)\.)?tiktok\.com\/[^\s<>"'`]+)/i);
    if (!bare) continue;
    try {
      const u = new URL(`https://${bare[1].replace(/[),.;!?\]]+$/, '')}`);
      if (isPageHost(u.hostname)) return u.toString();
    } catch {
      // keep scanning
    }
  }
  return null;
}

/**
 * @param {string} urlString
 * @returns {{ kind: 'post', videoId: string, handle: string, media: 'video' | 'photo' } | { kind: 'short' } | null}
 */
export function parseTiktokUrl(urlString) {
  let u;
  try {
    u = new URL(String(urlString || '').trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (!isPageHost(u.hostname)) return null;
  const host = u.hostname.toLowerCase();
  const p = u.pathname;

  const post = p.match(/^\/@([A-Za-z0-9._-]{0,64})\/(video|photo)\/(\d{8,25})(?:\/|$)/);
  if (post) {
    return { kind: 'post', handle: post[1], media: post[2] === 'photo' ? 'photo' : 'video', videoId: post[3] };
  }
  const bare = p.match(/^\/(?:v|share\/video|embed(?:\/v2)?|player\/v1)\/(\d{8,25})(?:\.html)?(?:\/|$)/);
  if (bare) return { kind: 'post', handle: '', media: 'video', videoId: bare[1] };

  if (SHORT_LINK_HOSTS.has(host) && /^\/[A-Za-z0-9_-]{4,40}\/?$/.test(p)) return { kind: 'short' };
  if (/^\/t\/[A-Za-z0-9_-]{4,40}\/?$/.test(p)) return { kind: 'short' };
  return null;
}

/**
 * @param {{ videoId: string, handle?: string, media?: string }} post
 */
export function canonicalTiktokUrl(post) {
  const handle = String(post.handle || '').replace(/[^A-Za-z0-9._-]/g, '');
  const media = post.media === 'photo' ? 'photo' : 'video';
  return `https://www.tiktok.com/@${handle}/${media}/${post.videoId}`;
}

/**
 * @param {Response} res
 * @param {number} maxBytes
 */
async function readCapped(res, maxBytes) {
  const declared = Number(res.headers.get('content-length') || 0);
  if (declared > maxBytes) throw new TiktokError('too_large', 'TikTok sent more data than expected.');
  if (!res.body) return Buffer.alloc(0);
  const chunks = [];
  let total = 0;
  for await (const chunk of res.body) {
    total += chunk.length;
    if (total > maxBytes) throw new TiktokError('too_large', 'TikTok sent more data than expected.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * Session cookies from the post page. Image and caption fetches only send them back to
 * tiktok.com. A video file often lives on a TikTok CDN, so playback sends them to any host
 * already on the media allowlist — still TikTok, still checked hop by hop.
 * @param {string} hostname
 * @param {string | undefined} cookies
 * @param {'media' | undefined} scope
 */
function cookiesForHost(hostname, cookies, scope) {
  if (!cookies) return '';
  const host = String(hostname || '').toLowerCase();
  if (scope === 'media' && isMediaHost(host)) return cookies;
  if (/(^|\.)tiktok\.com$/i.test(host)) return cookies;
  return '';
}

/**
 * GET with manual redirects; every hop must stay on the allowlist and on a public address.
 * The body is left unread so a video can stream.
 * @param {string} startUrl
 * @param {{ allow: 'page' | 'media', cookies?: string, cookieScope?: 'media', accept?: string, timeoutMs?: number, signal?: AbortSignal }} opts
 */
async function guardedOpen(startUrl, opts) {
  const hostOk = opts.allow === 'page' ? isPageHost : isMediaHost;
  let current = startUrl;
  /** @type {string[]} */
  const setCookies = [];
  const timeout = AbortSignal.timeout(opts.timeoutMs || 20_000);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  for (let hop = 0; hop < 6; hop += 1) {
    let u;
    try {
      u = new URL(current);
    } catch {
      throw new TiktokError('bad_url', "That link isn't a valid web address.");
    }
    if (u.protocol !== 'https:') u.protocol = 'https:';
    if (!hostOk(u.hostname)) {
      throw new TiktokError('off_site', "That link led somewhere that isn't TikTok, so it was left alone.");
    }
    let safeUrl;
    try {
      safeUrl = await assertPublicHttpUrl(u.toString());
    } catch {
      throw new TiktokError('off_site', "That link doesn't resolve to a public TikTok address.");
    }

    /** @type {Record<string, string>} */
    const headers = {
      'User-Agent': USER_AGENT,
      'Accept-Language': 'en-US,en;q=0.9',
      Accept: opts.accept || 'text/html,application/xhtml+xml,*/*;q=0.8',
    };
    if (opts.allow === 'media') headers.Referer = 'https://www.tiktok.com/';
    const cookie = cookiesForHost(u.hostname, opts.cookies, opts.cookieScope);
    if (cookie) headers.Cookie = cookie;

    let res;
    try {
      res = await fetch(safeUrl, { headers, redirect: 'manual', signal });
    } catch (e) {
      throw new TiktokError('unreachable', `Couldn't reach TikTok (${String(e?.name || 'network error')}).`, {
        retryable: true,
      });
    }
    for (const c of res.headers.getSetCookie?.() || []) setCookies.push(c);

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      await res.body?.cancel().catch(() => {});
      if (!loc) throw new TiktokError('bad_redirect', 'TikTok redirected without saying where.', { retryable: true });
      current = new URL(loc, safeUrl).toString();
      continue;
    }
    return {
      finalUrl: safeUrl,
      status: res.status,
      response: res,
      setCookies,
      contentType: String(res.headers.get('content-type') || ''),
    };
  }
  throw new TiktokError('too_many_redirects', 'TikTok kept redirecting that link.', { retryable: true });
}

/**
 * @param {string} startUrl
 * @param {{ allow: 'page' | 'media', maxBytes: number, cookies?: string, cookieScope?: 'media', accept?: string, timeoutMs?: number }} opts
 * @returns {Promise<{ finalUrl: string, status: number, body: Buffer, setCookies: string[], contentType: string }>}
 */
async function guardedGet(startUrl, opts) {
  const opened = await guardedOpen(startUrl, opts);
  const body = await readCapped(opened.response, opts.maxBytes);
  return {
    finalUrl: opened.finalUrl,
    status: opened.status,
    body,
    setCookies: opened.setCookies,
    contentType: opened.contentType,
  };
}

/**
 * Follow a share link (tiktok.com/t/…, vm.tiktok.com/…) to the post it points at.
 * @param {string} urlString
 * @returns {Promise<{ videoId: string, handle: string, media: 'video' | 'photo', canonicalUrl: string }>}
 */
export async function resolveTiktokUrl(urlString) {
  const parsed = parseTiktokUrl(urlString);
  if (!parsed) throw new TiktokError('not_a_post', "That TikTok link isn't a video or photo post.");
  if (parsed.kind === 'post') {
    return { ...parsed, canonicalUrl: canonicalTiktokUrl(parsed) };
  }
  // Short link: walk the redirects ourselves and stop at the first hop that names a post.
  let current = urlString;
  for (let hop = 0; hop < 6; hop += 1) {
    let u;
    try {
      u = new URL(current);
    } catch {
      break;
    }
    if (!isPageHost(u.hostname)) {
      throw new TiktokError('off_site', "That link led somewhere that isn't TikTok, so it was left alone.");
    }
    const here = parseTiktokUrl(u.toString());
    if (here?.kind === 'post') return { ...here, canonicalUrl: canonicalTiktokUrl(here) };
    let safeUrl;
    try {
      safeUrl = await assertPublicHttpUrl(u.toString());
    } catch {
      throw new TiktokError('off_site', "That link doesn't resolve to a public TikTok address.");
    }
    let res;
    try {
      res = await fetch(safeUrl, {
        headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'en-US,en;q=0.9' },
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      throw new TiktokError('unreachable', `Couldn't reach TikTok (${String(e?.name || 'network error')}).`, {
        retryable: true,
      });
    }
    await res.body?.cancel().catch(() => {});
    const loc = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (!loc) break;
    current = new URL(loc, safeUrl).toString();
  }
  throw new TiktokError(
    'not_a_post',
    "That share link didn't lead to a video. It may have expired or the post was removed.",
  );
}

/**
 * @param {string} html
 * @returns {any}
 */
function parseRehydration(html) {
  const m = html.match(/<script[^>]*\bid="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch {
    return null;
  }
}

/**
 * @param {unknown} v
 * @param {number} max
 */
function clean(v, max) {
  return String(v ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim()
    .slice(0, max);
}

/**
 * @param {unknown} v
 */
function num(v) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

/**
 * @typedef {{
 *   videoId: string,
 *   handle: string,
 *   creatorName: string,
 *   verified: boolean,
 *   postedAt: string | null,
 *   durationS: number | null,
 *   description: string,
 *   hashtags: string[],
 *   onscreenText: string[],
 *   isAd: boolean,
 *   isAiGenerated: boolean,
 *   media: 'video' | 'photo',
 *   photoTitle: string,
 *   stats: { plays: number | null, likes: number | null, comments: number | null, shares: number | null, saves: number | null },
 *   music: string,
 *   language: string,
 *   coverUrl: string,
 *   imageUrls: string[],
 *   captionTracks: { lang: string, translated: boolean, url: string }[],
 *   canonicalUrl: string,
 * }} TiktokPost
 */

/**
 * @param {any} item itemStruct from the page JSON
 * @returns {TiktokPost}
 */
export function normalizeItemStruct(item) {
  const video = item?.video || {};
  const author = item?.author || {};
  const stats = item?.statsV2 || item?.stats || {};
  const created = Number(item?.createTime);

  const contentsDesc = Array.isArray(item?.contents)
    ? item.contents.map((/** @type {any} */ c) => clean(c?.desc, 4000)).filter(Boolean).join('\n')
    : '';
  const description = (contentsDesc.length > clean(item?.desc, 4000).length ? contentsDesc : clean(item?.desc, 4000)).slice(
    0,
    4000,
  );

  const hashtags = [];
  for (const t of Array.isArray(item?.textExtra) ? item.textExtra : []) {
    const name = clean(t?.hashtagName, 60).toLowerCase();
    if (name && !hashtags.includes(name)) hashtags.push(name);
  }

  const onscreenText = [];
  for (const s of Array.isArray(item?.stickersOnItem) ? item.stickersOnItem : []) {
    for (const line of Array.isArray(s?.stickerText) ? s.stickerText : []) {
      const text = clean(line, 400);
      if (text && !onscreenText.includes(text)) onscreenText.push(text);
    }
  }

  // Two lists describe the same caption files; `subtitleInfos` is the fuller one. TikTok's own
  // "Source" field says MT even for the spoken language, so "translated" is worked out from the
  // language the video was spoken in instead.
  const spokenLang = clean(video?.claInfo?.originalLanguageInfo?.language, 20).toLowerCase();
  /** @type {{ lang: string, translated: boolean, url: string }[]} */
  const captionTracks = [];
  const addTrack = (/** @type {unknown} */ rawUrl, /** @type {unknown} */ rawLang, /** @type {unknown} */ rawFormat) => {
    const url = String(rawUrl || '').trim();
    const format = String(rawFormat || '').toLowerCase();
    if (!url || (format && format !== 'webvtt')) return;
    const lang = clean(rawLang, 20).toLowerCase();
    if (captionTracks.some((t) => t.lang === lang)) return;
    captionTracks.push({ lang, translated: Boolean(spokenLang && lang && lang !== spokenLang), url });
  };
  for (const s of Array.isArray(video?.subtitleInfos) ? video.subtitleInfos : []) {
    addTrack(s?.Url, s?.LanguageCodeName, s?.Format);
  }
  for (const s of Array.isArray(video?.claInfo?.captionInfos) ? video.claInfo.captionInfos : []) {
    addTrack(s?.url || s?.urlList?.[0], s?.language, s?.captionFormat);
  }

  const imageUrls = [];
  for (const img of Array.isArray(item?.imagePost?.images) ? item.imagePost.images : []) {
    const url = String(img?.imageURL?.urlList?.[0] || '').trim();
    if (url) imageUrls.push(url);
  }
  const media = imageUrls.length ? 'photo' : 'video';

  const handle = clean(author?.uniqueId, 64);
  const videoId = clean(item?.id, 25);
  return {
    videoId,
    handle,
    creatorName: clean(author?.nickname, 120),
    verified: Boolean(author?.verified),
    postedAt: Number.isFinite(created) && created > 0 ? new Date(created * 1000).toISOString() : null,
    durationS: num(video?.duration),
    description,
    hashtags: hashtags.slice(0, 30),
    onscreenText: onscreenText.slice(0, 40),
    isAd: Boolean(item?.isAd),
    isAiGenerated: Boolean(item?.IsAigc || item?.aigcLabelType),
    media,
    photoTitle: clean(item?.imagePost?.title, 300),
    stats: {
      plays: num(stats?.playCount),
      likes: num(stats?.diggCount),
      comments: num(stats?.commentCount),
      shares: num(stats?.shareCount),
      saves: num(stats?.collectCount),
    },
    music: item?.music?.original ? '' : clean(item?.music?.title, 120),
    language: clean(item?.textLanguage, 12),
    coverUrl: String(video?.cover || video?.originCover || item?.imagePost?.cover?.imageURL?.urlList?.[0] || '').trim(),
    imageUrls: imageUrls.slice(0, 35),
    captionTracks,
    canonicalUrl: canonicalTiktokUrl({ videoId, handle, media }),
  };
}

/**
 * @param {unknown} raw
 */
function coerceMediaUrl(raw) {
  const url = String(raw || '')
    .trim()
    .replace(/\\u002F/g, '/')
    .replace(/&amp;/g, '&');
  if (url.startsWith('//')) return `https:${url}`;
  if (url.startsWith('http://')) return `https://${url.slice('http://'.length)}`;
  if (!url.startsWith('https://')) return '';
  return url;
}

/**
 * @param {unknown} codec
 */
function isHevc(codec) {
  const c = String(codec || '').toLowerCase();
  return c.includes('h265') || c.includes('hevc') || c.includes('bytevc');
}

/**
 * Playable file URLs for one post, best first. HEVC is used only when the post has nothing
 * a normal browser can decode. The direct play URL and the watermarked download URL are
 * fallbacks after the bitrate list.
 * @param {any} video itemStruct.video
 * @returns {string[]}
 */
export function pickPlayUrls(video) {
  /** @type {{ url: string, bitrate: number, hevc: boolean, rank: number }[]} */
  const found = [];
  const add = (/** @type {unknown} */ raw, /** @type {unknown} */ bitrate, /** @type {unknown} */ codec, /** @type {number} */ rank) => {
    const url = coerceMediaUrl(raw);
    if (!url || found.some((row) => row.url === url)) return;
    found.push({ url, bitrate: Number(bitrate) || 0, hevc: isHevc(codec), rank });
  };
  for (const row of Array.isArray(video?.bitrateInfo) ? video.bitrateInfo : []) {
    const addr = row?.PlayAddr || row?.playAddr || {};
    const list = addr.UrlList || addr.urlList || [];
    add(list[0], row?.Bitrate ?? row?.bitrate, row?.CodecType || row?.codecType, 0);
  }
  const struct = video?.PlayAddrStruct || video?.playAddrStruct || {};
  const structList = struct.UrlList || struct.urlList || [];
  add(structList[0], 0, '', 1);
  add(video?.playAddr, 0, '', 1);
  add(video?.downloadAddr, 0, '', 2);

  const h264 = found.filter((row) => !row.hevc);
  const pool = (h264.length ? h264 : found).slice();
  pool.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    const da = a.bitrate ? Math.abs(a.bitrate - PLAY_TARGET_BITRATE) : 5_000_000;
    const db = b.bitrate ? Math.abs(b.bitrate - PLAY_TARGET_BITRATE) : 5_000_000;
    return da - db;
  });
  return pool.slice(0, 3).map((row) => row.url);
}

/**
 * Fetch a post page and pull the post out of it.
 * @param {{ videoId: string, handle?: string }} ref
 * @returns {Promise<{ post: TiktokPost, cookies: string, playUrls: string[] }>}
 */
export async function fetchTiktokPost(ref) {
  // Always ask for the /video/ form: the /photo/ page for a slideshow comes back without the
  // post JSON, while /video/<same id> includes it (with the slides under imagePost).
  const pageUrl = canonicalTiktokUrl({ videoId: ref.videoId, handle: ref.handle, media: 'video' });
  const res = await guardedGet(pageUrl, { allow: 'page', maxBytes: MAX_PAGE_BYTES });
  if (res.status === 404) {
    throw new TiktokError('unavailable', 'TikTok says this post no longer exists.');
  }
  if (res.status === 429 || res.status === 403 || res.status >= 500) {
    throw new TiktokError('blocked', `TikTok refused the request (HTTP ${res.status}). It may be rate-limiting this server.`, {
      retryable: true,
    });
  }
  const html = res.body.toString('utf8');
  const data = parseRehydration(html);
  const detail = data?.__DEFAULT_SCOPE__?.['webapp.video-detail'];
  if (!detail) {
    throw new TiktokError(
      'blocked',
      "TikTok didn't return the post's details (it may be showing this server a login or captcha wall).",
      { retryable: true },
    );
  }
  const item = detail?.itemInfo?.itemStruct;
  const statusCode = Number(detail?.statusCode ?? 0);
  if (!item?.id) {
    if (statusCode === 10204 || statusCode === 10202) {
      throw new TiktokError('unavailable', 'TikTok says this post was removed.');
    }
    if (statusCode === 10216 || statusCode === 10222 || statusCode === 10231) {
      throw new TiktokError('unavailable', 'This post is private or restricted, so it can only be read when logged in.');
    }
    throw new TiktokError('unavailable', `TikTok wouldn't show this post (status ${statusCode || 'unknown'}).`);
  }
  const cookies = res.setCookies
    .map((c) => c.split(';')[0])
    .filter(Boolean)
    .join('; ');
  return { post: normalizeItemStruct(item), cookies, playUrls: pickPlayUrls(item?.video) };
}

/**
 * Open a TikTok video URL. The body is left unread so the caller can stream it to disk
 * and to the browser together. Caller must read or cancel `response.body`.
 * @param {string} url
 * @param {string} [cookies]
 * @param {AbortSignal} [signal]
 */
export async function openTiktokMedia(url, cookies = '', signal) {
  const opened = await guardedOpen(url, {
    allow: 'media',
    cookies,
    cookieScope: 'media',
    accept: '*/*',
    timeoutMs: 180_000,
    signal,
  });
  const declared = Number(opened.response.headers.get('content-length') || 0);
  const type = opened.contentType.toLowerCase();
  const badStatus = opened.status !== 200 && opened.status !== 206;
  const badType = type.includes('text/html') || type.includes('application/json');
  if (badStatus || badType || declared > MAX_VIDEO_BYTES) {
    await opened.response.body?.cancel().catch(() => {});
    throw new TiktokError('unavailable', "TikTok didn't send the video.", { retryable: true });
  }
  return opened.response;
}

/**
 * WebVTT → plain sentences. Auto-captions repeat lines across rolling cues, so drop repeats.
 * @param {string} vtt
 */
export function vttToText(vtt) {
  const out = [];
  let last = '';
  for (const rawLine of String(vtt || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^WEBVTT\b/i.test(line) || /^(NOTE|STYLE|REGION)\b/.test(line)) continue;
    if (line.includes('-->')) continue;
    if (/^\d+$/.test(line)) continue;
    const text = line.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
    if (!text || text === last) continue;
    out.push(text);
    last = text;
  }
  return out.join(' ').replace(/\s+([,.!?])/g, '$1').trim();
}

/**
 * Pick the caption track to read: English as spoken, else an English translation, else whatever
 * language it was spoken in.
 * @param {{ lang: string, translated: boolean, url: string }[]} tracks
 */
export function pickCaptionTrack(tracks) {
  if (!tracks?.length) return null;
  const score = (/** @type {{ lang: string, translated: boolean }} */ t) => {
    const en = t.lang.startsWith('en');
    if (en && !t.translated) return 4;
    if (en) return 3;
    if (!t.translated) return 2;
    return 1;
  };
  return [...tracks].sort((a, b) => score(b) - score(a))[0];
}

/**
 * @param {TiktokPost} post
 * @param {string} [cookies]
 * @returns {Promise<{ text: string, lang: string, source: 'captions' | 'translated' } | null>}
 */
export async function fetchTranscript(post, cookies = '') {
  const track = pickCaptionTrack(post.captionTracks);
  if (!track) return null;
  const res = await guardedGet(track.url, {
    allow: 'media',
    maxBytes: MAX_CAPTION_BYTES,
    cookies,
    accept: 'text/vtt,text/plain,*/*',
  });
  if (res.status !== 200) return null;
  const text = vttToText(res.body.toString('utf8')).slice(0, MAX_TRANSCRIPT_CHARS);
  if (text.length < 20) return null;
  return { text, lang: track.lang, source: track.translated ? 'translated' : 'captions' };
}

/**
 * Cover or photo-post image bytes from TikTok's CDN.
 * @param {string} url
 * @param {string} [cookies]
 * @returns {Promise<Buffer | null>}
 */
export async function fetchTiktokImage(url, cookies = '') {
  if (!url) return null;
  const res = await guardedGet(url, {
    allow: 'media',
    maxBytes: MAX_IMAGE_BYTES,
    cookies,
    accept: 'image/avif,image/webp,image/jpeg,image/*,*/*;q=0.8',
  });
  if (res.status !== 200 || !res.body.length) return null;
  return res.body;
}
