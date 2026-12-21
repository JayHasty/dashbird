/**
 * Video Library — intake and the background worker.
 *
 * A share creates a queued row and returns at once; the worker then reads the post from TikTok,
 * asks the judge, and files the row as kept or rejected. One video at a time, with a daily cap on
 * model runs so a burst of shares (or a bug) cannot run up the Anthropic bill.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { fixHostOwnership } from './fix-host-ownership.js';
import {
  estimateJudgeCostUsd,
  judgeVideo,
  videoLibraryJudgeConfigured,
  videoLibraryModel,
} from './video-library-judge.js';
import {
  VIDEO_LIBRARY_COVERS_DIR,
  countsByStatus,
  createItem,
  findItemByVideoId,
  findPendingItemBySourceUrl,
  getItem,
  getItemRow,
  judgeUsageSince,
  listTopics,
  logJudgeRun,
  nextQueuedItem,
  requeueInterruptedItems,
  setItemTopics,
  updateItem,
} from './video-library-store.js';
import { backfillPhotoPosts, ensurePhotoPost } from './video-library-photos.js';
import {
  TiktokError,
  fetchTiktokImage,
  fetchTiktokPost,
  fetchTranscript,
  findTiktokUrl,
  parseTiktokUrl,
  canonicalTiktokUrl,
  resolveTiktokUrl,
} from './video-library-tiktok.js';

const DEFAULT_DAILY_LIMIT = 20;
const MAX_AUTO_ATTEMPTS = 3;
const RETRY_DELAY_MS = 3 * 60 * 1000;
const PUMP_INTERVAL_MS = 5 * 60 * 1000;
const MAX_SLIDES_FOR_MODEL = 6;

let pumping = false;
/** @type {NodeJS.Timeout | null} */
let pumpTimer = null;

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export function videoLibraryDailyLimit(env = process.env) {
  const n = Number(env.VIDEO_LIBRARY_DAILY_LIMIT);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_DAILY_LIMIT;
  return Math.min(Math.round(n), 500);
}

function startOfTodayIso() {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
}

function startOfMonthIso() {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
}

/**
 * What the Library page shows about the checker itself.
 * @param {NodeJS.ProcessEnv} [env]
 */
export function videoLibraryStatus(env = process.env) {
  const today = judgeUsageSince(startOfTodayIso());
  const month = judgeUsageSince(startOfMonthIso());
  return {
    configured: videoLibraryJudgeConfigured(env),
    model: videoLibraryModel(env),
    counts: countsByStatus(),
    today: { checks: today.runs, limit: videoLibraryDailyLimit(env) },
    month: {
      checks: month.runs,
      costUsd: Math.round(month.costUsd * 100) / 100,
      costIsComplete: month.unpricedRuns === 0,
    },
  };
}

/**
 * Accept a share (or a pasted link). Idempotent on the post: sharing something already in the
 * library returns the existing row instead of paying to judge it again.
 * @param {...unknown} sharedParts title / text / url fields from the share sheet
 * @returns {{ ok: true, item: NonNullable<ReturnType<typeof getItem>>, existing: boolean } | { ok: false, error: 'no_link' | 'not_a_post' }}
 */
export function acceptSharedLink(...sharedParts) {
  const url = findTiktokUrl(...sharedParts);
  if (!url) return { ok: false, error: 'no_link' };
  const parsed = parseTiktokUrl(url);
  if (!parsed) return { ok: false, error: 'not_a_post' };

  if (parsed.kind === 'post') {
    const existing = findItemByVideoId(parsed.videoId);
    if (existing) return { ok: true, item: existing, existing: true };
    const item = createItem({ sourceUrl: url, canonicalUrl: canonicalTiktokUrl(parsed), videoId: parsed.videoId });
    kickVideoLibraryWorker();
    return { ok: true, item: /** @type {any} */ (item), existing: false };
  }

  const pending = findPendingItemBySourceUrl(url);
  if (pending) return { ok: true, item: pending, existing: true };
  const item = createItem({ sourceUrl: url });
  kickVideoLibraryWorker();
  return { ok: true, item: /** @type {any} */ (item), existing: false };
}

/**
 * Put a row back in line for a fresh read and a fresh verdict.
 * @param {number} id
 */
export function requeueItem(id) {
  updateItem(id, {
    status: 'queued',
    stage: 'queued',
    error: '',
    error_code: '',
    attempts: 0,
    next_try_at: '',
    duplicate_of: null,
  });
  kickVideoLibraryWorker();
}

/**
 * @param {Buffer} buf
 * @param {number} maxSide
 * @param {number} quality
 */
async function toJpeg(buf, maxSide, quality) {
  return sharp(buf, { failOn: 'none' })
    .rotate()
    .resize({ width: maxSide, height: maxSide, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality, mozjpeg: true })
    .toBuffer();
}

/**
 * TikTok cover links are signed and expire within days, so keep a small copy.
 * @param {string} videoId digits only — checked before it reaches a file path
 * @param {Buffer} buf
 */
async function saveCover(videoId, buf) {
  if (!/^\d{8,25}$/.test(videoId)) return false;
  const jpeg = await toJpeg(buf, 480, 78);
  await mkdir(VIDEO_LIBRARY_COVERS_DIR, { recursive: true });
  const file = path.join(VIDEO_LIBRARY_COVERS_DIR, `${videoId}.jpg`);
  await writeFile(file, jpeg);
  await fixHostOwnership([path.dirname(VIDEO_LIBRARY_COVERS_DIR), VIDEO_LIBRARY_COVERS_DIR, file]);
  return true;
}

/**
 * @param {number} id
 * @param {string} code
 * @param {string} message
 * @param {boolean} retryable
 */
function failItem(id, code, message, retryable) {
  const row = getItemRow(id);
  const attempts = Number(row?.attempts || 0) + 1;
  if (retryable && attempts < MAX_AUTO_ATTEMPTS) {
    updateItem(id, {
      status: 'queued',
      stage: 'retrying',
      error: message,
      error_code: code,
      attempts,
      next_try_at: new Date(Date.now() + RETRY_DELAY_MS * attempts).toISOString(),
    });
    return;
  }
  updateItem(id, { status: 'error', stage: '', error: message, error_code: code, attempts, next_try_at: '' });
}

/**
 * Sentence for Jay when the model call itself failed.
 * @param {{ error: string, detail?: string }} r
 */
function describeJudgeFailure(r) {
  const detail = r.detail ? ` (${r.detail})` : '';
  if (r.error === 'anthropic_not_configured') {
    return 'No model key on this server yet. Add ANTHROPIC_API_KEY to the server .env, then press Check again.';
  }
  if (r.error === 'anthropic_http_401' || r.error === 'anthropic_http_403') {
    return `Anthropic rejected the API key${detail}.`;
  }
  if (r.error === 'anthropic_http_404' || r.error === 'anthropic_http_400') {
    return `Anthropic refused the request${detail}. Check VIDEO_LIBRARY_MODEL.`;
  }
  if (r.error === 'anthropic_http_429') return `Anthropic is rate-limiting this account${detail}.`;
  if (r.error === 'anthropic_unreachable') return `Couldn't reach Anthropic${detail}.`;
  if (r.error === 'no_verdict' || r.error === 'verdict_incomplete' || r.error === 'model_ran_out_of_room') {
    return 'The model finished without giving a usable verdict.';
  }
  return `The model check failed: ${r.error}${detail}.`;
}

/**
 * File a judged video: kept or rejected, with its card, checks and reason.
 * @param {number} id
 * @param {NonNullable<ReturnType<typeof import('./video-library-judge.js').normalizeVerdict>>} v
 * @param {{ model: string, usage: object }} run
 */
export function applyVerdict(id, v, run) {
  setItemTopics(id, v.topics);
  updateItem(id, {
    status: v.verdict === 'keep' ? 'kept' : 'rejected',
    stage: '',
    error: '',
    error_code: '',
    attempts: 0,
    next_try_at: '',
    judged_at: new Date().toISOString(),
    evidence: v.evidence,
    title: v.title,
    summary: v.summary,
    use_when: v.useWhen,
    steps_json: v.steps,
    kind: v.kind,
    domains_json: v.domains,
    shelf: v.shelf,
    named_things_json: v.namedThings,
    checks_json: v.checks,
    reason: v.reason,
    better_alternative: v.betterAlternative,
    sources_json: v.sources,
    model: run.model,
    usage_json: run.usage,
    model_verdict: v.verdict,
    decided_by: 'model',
    user_note: '',
  });
}

/**
 * Read one post and judge it. Never throws; every outcome is written to the row.
 * @param {number} id
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function processItem(id, env = process.env) {
  const row = getItemRow(id);
  if (!row) return;
  updateItem(id, { status: 'processing', stage: 'fetching', error: '', error_code: '' });

  try {
    // 1. Which post is this?
    const resolved = await resolveTiktokUrl(String(row.canonical_url || row.source_url));
    const twin = findItemByVideoId(resolved.videoId);
    if (twin && twin.id !== id) {
      updateItem(id, { status: 'duplicate', stage: '', duplicate_of: twin.id });
      return;
    }
    updateItem(id, { video_id: resolved.videoId, canonical_url: resolved.canonicalUrl, media: resolved.media });

    // 2. Read it.
    const { post, cookies } = await fetchTiktokPost(resolved);
    updateItem(id, {
      canonical_url: post.canonicalUrl,
      creator_handle: post.handle,
      creator_name: post.creatorName,
      posted_at: post.postedAt || '',
      duration_s: post.durationS,
      media: post.media,
      photo_title: post.media === 'photo' ? post.photoTitle : '',
      photo_count: post.media === 'photo' ? post.imageUrls.length : 0,
      description: post.description,
      onscreen_text_json: post.onscreenText,
      hashtags_json: post.hashtags,
      stats_json: post.stats,
      is_ad: post.isAd,
      stage: 'reading',
    });

    /** @type {Buffer | null} */
    let coverBuf = null;
    try {
      coverBuf = await fetchTiktokImage(post.coverUrl || post.imageUrls[0] || '', cookies);
      if (coverBuf && (await saveCover(post.videoId, coverBuf))) updateItem(id, { has_cover: true });
    } catch (e) {
      console.warn('[video-library] cover skipped:', String(e?.message || e).slice(0, 120));
    }

    let transcript = null;
    try {
      transcript = await fetchTranscript(post, cookies);
    } catch (e) {
      console.warn('[video-library] captions skipped:', String(e?.message || e).slice(0, 120));
    }
    updateItem(id, { transcript: transcript?.text || '', transcript_source: transcript?.source || '' });

    // 3. Pictures the model should look at: slides for a slideshow; the cover when nothing was said.
    /** @type {{ mediaType: string, base64: string }[]} */
    const images = [];
    if (post.media === 'photo') {
      try {
        await ensurePhotoPost({ id, videoId: post.videoId, creatorHandle: post.handle, media: 'photo' });
      } catch (e) {
        console.warn('[video-library] photo slides skipped:', id, String(e?.message || e).slice(0, 140));
      }
      for (const url of post.imageUrls.slice(0, MAX_SLIDES_FOR_MODEL)) {
        try {
          const buf = await fetchTiktokImage(url, cookies);
          if (buf) images.push({ mediaType: 'image/jpeg', base64: (await toJpeg(buf, 1100, 72)).toString('base64') });
        } catch {
          // a missing slide just means less evidence
        }
      }
    } else if (!transcript && coverBuf) {
      try {
        images.push({ mediaType: 'image/jpeg', base64: (await toJpeg(coverBuf, 900, 72)).toString('base64') });
      } catch {
        // unreadable cover — judge on text alone
      }
    }

    // 4. Judge it.
    if (!videoLibraryJudgeConfigured(env)) {
      failItem(id, 'anthropic_not_configured', describeJudgeFailure({ error: 'anthropic_not_configured' }), false);
      return;
    }
    updateItem(id, { stage: 'checking' });
    const result = await judgeVideo(env, {
      video: {
        url: post.canonicalUrl,
        handle: post.handle,
        creatorName: post.creatorName,
        verified: post.verified,
        postedAt: post.postedAt,
        durationS: post.durationS,
        media: post.media,
        description: post.description,
        hashtags: post.hashtags,
        onscreenText: post.onscreenText,
        isAd: post.isAd,
        isAiGenerated: post.isAiGenerated,
        photoTitle: post.photoTitle,
        transcript: transcript?.text || '',
        transcriptSource: transcript?.source || '',
        stats: post.stats,
      },
      existingTopics: listTopics().map((t) => t.topic),
      images,
    });

    if (result.usage && (result.usage.inputTokens || result.usage.outputTokens || result.usage.searches)) {
      logJudgeRun({
        itemId: id,
        model: result.model || videoLibraryModel(env),
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        searches: result.usage.searches,
        costUsd: result.usage.costUsd ?? estimateJudgeCostUsd(result.model || '', result.usage),
      });
    }
    if (!result.ok) {
      failItem(id, result.error, describeJudgeFailure(result), Boolean(result.retryable));
      return;
    }

    applyVerdict(id, result.verdict, { model: result.model, usage: result.usage });
  } catch (e) {
    if (e instanceof TiktokError) {
      failItem(id, e.code, e.message, e.retryable);
      return;
    }
    console.warn('[video-library] item failed:', String(e?.message || e).slice(0, 200));
    failItem(id, 'internal', 'Something went wrong while reading this video. Try Check again.', false);
  }
}

/**
 * Work through the queue, one video at a time, until it is empty or today's cap is reached.
 * @param {NodeJS.ProcessEnv} [env]
 */
async function pump(env = process.env) {
  if (pumping) return;
  pumping = true;
  try {
    for (let guard = 0; guard < 200; guard += 1) {
      const next = nextQueuedItem();
      if (!next) break;
      const limit = videoLibraryDailyLimit(env);
      if (videoLibraryJudgeConfigured(env) && judgeUsageSince(startOfTodayIso()).runs >= limit) {
        // Leave the row queued; the timer picks it up after midnight UTC.
        if (String(next.row.stage) !== 'daily_limit') updateItem(next.id, { stage: 'daily_limit' });
        break;
      }
      await processItem(next.id, env);
    }
  } catch (e) {
    console.warn('[video-library] worker:', String(e?.message || e).slice(0, 200));
  } finally {
    pumping = false;
  }
}

/** Nudge the worker; returns immediately. */
export function kickVideoLibraryWorker() {
  void pump();
}

/** Called once after the server starts listening. */
export function startVideoLibraryWorker() {
  try {
    const requeued = requeueInterruptedItems();
    if (requeued) console.log(`[video-library] requeued ${requeued} interrupted check(s)`);
  } catch (e) {
    console.warn('[video-library] startup:', String(e?.message || e).slice(0, 200));
    return;
  }
  if (!pumpTimer) {
    pumpTimer = setInterval(kickVideoLibraryWorker, PUMP_INTERVAL_MS);
    if (typeof pumpTimer.unref === 'function') pumpTimer.unref();
  }
  kickVideoLibraryWorker();
  void backfillPhotoPosts().catch((e) => {
    console.warn('[video-library] photo backfill:', String(e?.message || e).slice(0, 160));
  });
}
