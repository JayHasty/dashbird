/**
 * Video Library routes.
 *
 * Auth tier: all of these sit behind the cloud trusted-device gate like every other route
 * (nothing here is exempt). LAN has no auth, as elsewhere.
 *
 * Routes that spend Anthropic credits (one model run + up to a few web searches per video):
 *   POST /library/share, POST /api/video-library/items, POST /api/video-library/items/:id/recheck
 * They are bounded by VIDEO_LIBRARY_DAILY_LIMIT and are idempotent per TikTok post.
 * GET …/media/:id fetches that post's video file from TikTok the first time, then serves the
 * copy on disk. It does not spend model credits.
 * Routes that change stored data: the three above, POST …/decision, DELETE …/items/:id,
 * POST /projects, POST …/projects, DELETE …/projects/:projectId.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import express, { Router } from 'express';
import { buildLibraryShareSetCookie, issueLibraryShareToken } from '../lib/library-share-token.js';

/**
 * Remember the share-only credential in a cookie that lasts 365 days.
 * @param {import('express').Response} res
 */
function rememberLibraryShareCookie(res) {
  const cookie = buildLibraryShareSetCookie();
  if (cookie) res.append('Set-Cookie', cookie);
}
import { streamLibraryVideo } from '../lib/video-library-media.js';
import { ensurePhotoPost, photoFile } from '../lib/video-library-photos.js';
import { acceptSharedLink, requeueItem, videoLibraryStatus } from '../lib/video-library-pipeline.js';
import { TiktokError } from '../lib/video-library-tiktok.js';
import {
  VIDEO_LIBRARY_COVERS_DIR,
  addItemProject,
  createProject,
  deleteItem,
  getItem,
  listFolders,
  listItems,
  listProjects,
  listTopics,
  removeItemProject,
  updateItem,
} from '../lib/video-library-store.js';

const router = Router();
router.use(express.json({ limit: '16kb' }));

const LIST_GROUPS = {
  kept: ['kept'],
  rejected: ['rejected'],
  pending: ['queued', 'processing', 'error'],
};

/**
 * @param {unknown} raw
 */
function parseId(raw) {
  const s = String(raw ?? '');
  if (!/^\d{1,12}$/.test(s)) return null;
  const n = Number(s);
  return n > 0 ? n : null;
}

router.get('/status', (_req, res) => {
  res.json(videoLibraryStatus());
});

/**
 * Share-only token for the installed Library app. This route stays behind the
 * login gate, so only a signed-in Library page can receive a token.
 */
router.get('/share-token', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  rememberLibraryShareCookie(res);
  res.json({ token: issueLibraryShareToken() });
});

router.get('/topics', (req, res) => {
  const folder = String(req.query.folder || '').trim();
  res.json({ topics: listTopics({ folder }), folders: listFolders() });
});

router.get('/projects', (_req, res) => {
  res.json({ projects: listProjects() });
});

/** Create a project. The same name returns the project that already exists. */
router.post('/projects', (req, res) => {
  const project = createProject(req.body?.name);
  if (!project) {
    res.status(400).json({ error: 'bad_name' });
    return;
  }
  res.status(project.created ? 201 : 200).json({ project: { id: project.id, name: project.name } });
});

/**
 * Parse repeated or comma-separated `topic`/`topics` query values.
 * @param {unknown} raw
 * @returns {string[]}
 */
function parseTopicQuery(raw) {
  if (Array.isArray(raw)) {
    return raw.flatMap((v) => String(v || '').split(',')).map((s) => s.trim()).filter(Boolean);
  }
  const s = String(raw || '').trim();
  if (!s) return [];
  return s.split(',').map((part) => part.trim()).filter(Boolean);
}

router.get('/items', (req, res) => {
  const group = String(req.query.status || 'kept');
  const statuses = LIST_GROUPS[/** @type {keyof typeof LIST_GROUPS} */ (group)];
  if (!statuses) {
    res.status(400).json({ error: 'bad_status' });
    return;
  }
  const topics = [...parseTopicQuery(req.query.topics), ...parseTopicQuery(req.query.topic)];
  const result = listItems({
    statuses,
    folder: String(req.query.folder || ''),
    topics,
    projectId: Number(req.query.project) || 0,
    q: String(req.query.q || '').slice(0, 200),
    limit: Number(req.query.limit) || 60,
    offset: Number(req.query.offset) || 0,
  });
  res.json(result);
});

router.get('/items/:id', (req, res) => {
  const id = parseId(req.params.id);
  let item = id ? getItem(id, { full: req.query.full === '1' }) : null;
  if (!item) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  // A second share of a post already in the library: answer with the original.
  if (item.status === 'duplicate' && item.duplicateOf) {
    const original = getItem(Number(item.duplicateOf), { full: req.query.full === '1' });
    if (original) item = { ...original, alreadyInLibrary: true };
  }
  res.json({ item });
});

/** Add a link by hand (the paste box on the Library page). Spends credits. */
router.post('/items', (req, res) => {
  const result = acceptSharedLink(String(req.body?.url || '').slice(0, 2000));
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  const projectId = parseId(req.body?.projectId);
  if (projectId) addItemProject(result.item.id, projectId);
  const item = projectId ? getItem(result.item.id) : result.item;
  res.status(result.existing ? 200 : 201).json({ item, existing: result.existing });
});

/** Put a video in a project. Pass projectId, or name to create the project and file it. */
router.post('/items/:id/projects', (req, res) => {
  const id = parseId(req.params.id);
  const item = id ? getItem(id) : null;
  if (!id || !item) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  let projectId = parseId(req.body?.projectId);
  if (!projectId && req.body?.name != null) {
    const project = createProject(req.body.name);
    if (!project) {
      res.status(400).json({ error: 'bad_name' });
      return;
    }
    projectId = project.id;
  }
  if (!projectId || !addItemProject(id, projectId)) {
    res.status(400).json({ error: 'bad_project' });
    return;
  }
  res.json({ item: getItem(id) });
});

router.delete('/items/:id/projects/:projectId', (req, res) => {
  const id = parseId(req.params.id);
  const projectId = parseId(req.params.projectId);
  const item = id ? getItem(id) : null;
  if (!id || !projectId || !item) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  removeItemProject(id, projectId);
  res.json({ item: getItem(id) });
});

/** Jay overrules the model either way. */
router.post('/items/:id/decision', (req, res) => {
  const id = parseId(req.params.id);
  const item = id ? getItem(id) : null;
  if (!id || !item) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  const decision = String(req.body?.decision || '');
  if (decision !== 'keep' && decision !== 'reject') {
    res.status(400).json({ error: 'bad_decision' });
    return;
  }
  if (item.status !== 'kept' && item.status !== 'rejected') {
    res.status(409).json({ error: 'not_judged_yet' });
    return;
  }
  updateItem(id, {
    status: decision === 'keep' ? 'kept' : 'rejected',
    decided_by: 'you',
    user_note: String(req.body?.note || '').replace(/\s+/g, ' ').trim().slice(0, 300),
  });
  res.json({ item: getItem(id) });
});

/** Read the post again and ask the model again. Spends credits. */
router.post('/items/:id/recheck', (req, res) => {
  const id = parseId(req.params.id);
  const item = id ? getItem(id) : null;
  if (!id || !item) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  if (item.status === 'processing') {
    res.status(409).json({ error: 'already_checking' });
    return;
  }
  requeueItem(id);
  res.json({ item: getItem(id) });
});

router.delete('/items/:id', (req, res) => {
  const id = parseId(req.params.id);
  if (!id || !deleteItem(id)) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  res.json({ ok: true });
});

/** First play downloads the file from TikTok; later plays read the copy on disk. */
router.get('/media/:id', async (req, res) => {
  const id = parseId(req.params.id);
  const item = id ? getItem(id) : null;
  if (!item || item.status !== 'kept' || item.media === 'photo' || !item.videoId) {
    res.status(404).end();
    return;
  }
  try {
    await streamLibraryVideo(item, res);
  } catch (e) {
    if (res.headersSent) {
      if (!res.destroyed) res.destroy();
      return;
    }
    const message = e instanceof TiktokError ? e.message : "This video didn't load.";
    console.warn('[video-library] playback:', id, e instanceof TiktokError ? e.code : '', String(message).slice(0, 160));
    res.status(502).json({ error: e instanceof TiktokError ? e.code : 'unavailable', message });
  }
});

/**
 * Slides of a TikTok photo album or article. The first request saves the slides.
 */
router.get('/photos/:id', async (req, res) => {
  const id = parseId(req.params.id);
  const item = id ? getItem(id) : null;
  if (!item || item.media !== 'photo' || !item.videoId || (item.status !== 'kept' && item.status !== 'rejected')) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  try {
    const ready = await ensurePhotoPost(item);
    const count = Number(ready?.photoCount) || 0;
    const slides = [];
    for (let i = 0; i < count; i += 1) {
      if (existsSync(photoFile(String(item.videoId), i))) {
        slides.push(`/api/video-library/photos/${item.id}/${i + 1}`);
      }
    }
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({
      count: slides.length,
      slides,
      title: ready?.photoTitle || '',
      kind: ready?.photoKind || 'album',
      description: ready?.description || '',
    });
  } catch (e) {
    const message = e instanceof TiktokError ? e.message : "The photos for this post didn't load.";
    res.status(502).json({ error: e instanceof TiktokError ? e.code : 'unavailable', message });
  }
});

router.get('/photos/:id/:index', (req, res) => {
  const id = parseId(req.params.id);
  const index = Number(req.params.index);
  const item = id ? getItem(id) : null;
  const videoId = String(item?.videoId || '');
  if (
    !item ||
    item.media !== 'photo' ||
    !/^\d{8,25}$/.test(videoId) ||
    !Number.isInteger(index) ||
    index < 1 ||
    index > 35
  ) {
    res.status(404).end();
    return;
  }
  const file = photoFile(videoId, index - 1);
  if (!existsSync(file)) {
    res.status(404).end();
    return;
  }
  res.setHeader('Cache-Control', 'private, max-age=604800');
  res.type('image/jpeg').sendFile(file);
});

router.get('/cover/:id', (req, res) => {
  const id = parseId(req.params.id);
  const item = id ? getItem(id) : null;
  const videoId = String(item?.videoId || '');
  // The file name is the post's numeric id and nothing else.
  if (!item?.hasCover || !/^\d{8,25}$/.test(videoId)) {
    res.status(404).end();
    return;
  }
  const file = path.join(VIDEO_LIBRARY_COVERS_DIR, `${videoId}.jpg`);
  if (!existsSync(file)) {
    res.status(404).end();
    return;
  }
  res.setHeader('Cache-Control', 'private, max-age=604800');
  res.type('image/jpeg').sendFile(file);
});

export default router;

/**
 * Android opens Library on top of TikTok to deliver a share. Close that screen at once.
 * Relaunching TikTok from here kept this page up for seconds, so this only closes.
 * @param {import('express').Response} res
 * @param {{ heading: string, body: string, leave?: boolean }} copy
 */
function sendShareToast(res, copy) {
  const leave = copy.leave
    ? `<script>
        if ('serviceWorker' in navigator) navigator.serviceWorker.register('/library/sw.js');
        window.open('', '_self');
        window.close();
        history.back();
      </script>`
    : '';
  res
    .status(200)
    .type('html')
    .send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="#0a1018">
  <title>Library</title>
  ${leave}
  <style>
    body { margin: 0; min-height: 100dvh; display: flex; align-items: center; justify-content: center;
      background: #0a1018; color: #c5d0dc; font: 17px/1.45 system-ui, sans-serif; padding: 1.5rem; }
    h1 { margin: 0; font-size: 1.2rem; font-weight: 650; }
    p { margin: 0.4rem 0 0; color: rgba(230, 238, 255, 0.75); }
  </style>
</head>
<body>
  <main>
    <h1>${copy.heading}</h1>
    <p>${copy.body}</p>
  </main>
</body>
</html>`);
}

/**
 * Web Share Target endpoint. The installed "Library" app on the phone POSTs the shared text here
 * (application/x-www-form-urlencoded: title, text, url). The row is queued before this responds,
 * and the response is a toast so Jay can switch back to TikTok while the check runs.
 */
export const videoLibraryShareRouter = Router();
videoLibraryShareRouter.use(express.urlencoded({ extended: false, limit: '16kb' }));

videoLibraryShareRouter.post('/', (req, res) => {
  // This handler runs only after the login gate accepted the request.
  rememberLibraryShareCookie(res);
  const b = req.body || {};
  const result = acceptSharedLink(
    String(b.url || '').slice(0, 2000),
    String(b.text || '').slice(0, 4000),
    String(b.title || '').slice(0, 500),
  );
  if (req.query.bg === '1') {
    res.status(result.ok ? 204 : 400).end();
    return;
  }
  if (!result.ok) {
    sendShareToast(res, {
      heading: "That didn't save",
      body:
        result.error === 'not_a_post'
          ? "That wasn't a TikTok video. Share a video from the TikTok app."
          : "That share didn't include a TikTok link.",
    });
    return;
  }
  sendShareToast(res, {
    heading: 'Checking this video',
    body: '',
    leave: true,
  });
});

// Opening the share URL directly (or a browser that sends GET) just lands on the page.
videoLibraryShareRouter.get('/', (_req, res) => {
  res.redirect(303, '/library/');
});
