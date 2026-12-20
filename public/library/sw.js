/**
 * Answers a TikTok share on the phone.
 * Android still opens Library; a share that reached the server closes that screen.
 * A share that did not reach the server stays on screen and says so.
 *
 * The shared link is saved on the phone first. The upload to /library/share?bg=1
 * carries the share-only token stored by the Library page or fetched here while
 * Chrome still has its login. The server also keeps that token in a cookie for
 * 365 days. If the upload is rejected or the network fails, the link stays on
 * the phone and is sent again the next time Library opens or another share arrives.
 */
const CLOSE_HTML = `<!DOCTYPE html>
<meta charset="utf-8">
<title>Library</title>
<script>
  window.open('', '_self');
  window.close();
  history.back();
</script>`;

const DB_NAME = 'dashbird-library-share';
const DB_VERSION = 1;
const SHARE_TOKEN_HEADER = 'X-Dashbird-Share-Token';
const UPLOAD_WAIT_MS = 8000;
const REFRESH_WITHIN_MS = 30 * 24 * 60 * 60 * 1000;

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(Promise.all([self.clients.claim(), flushPendingShares()]));
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'flush-library-shares') {
    event.waitUntil(flushPendingShares());
  }
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'POST' || url.pathname !== '/library/share') return;
  if (url.searchParams.has('bg')) return;

  const bodyPromise = event.request.clone().arrayBuffer();
  const contentType = event.request.headers.get('content-type') || 'application/x-www-form-urlencoded';

  event.respondWith(answerShare(bodyPromise, contentType));
});

/**
 * @param {string} heading
 * @param {string} body
 */
function failureHtml(heading, body) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="#0a1018">
  <title>Library</title>
  <style>
    body { margin: 0; min-height: 100dvh; display: flex; align-items: center; justify-content: center;
      background: #0a1018; color: #c5d0dc; font: 17px/1.45 system-ui, sans-serif; padding: 1.5rem; }
    h1 { margin: 0; font-size: 1.2rem; font-weight: 650; color: #ffb4a8; }
    p { margin: 0.5rem 0 0; color: rgba(230, 238, 255, 0.82); }
    a { display: inline-block; margin-top: 1rem; color: #9ec5ff; }
  </style>
</head>
<body>
  <main>
    <h1>${heading}</h1>
    <p>${body}</p>
    <a href="/library/">Open Library</a>
  </main>
</body>
</html>`;
}

/**
 * @param {string} html
 */
function htmlResponse(html) {
  return new Response(html, {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

/**
 * @param {Promise<ArrayBuffer>} bodyPromise
 * @param {string} contentType
 */
async function answerShare(bodyPromise, contentType) {
  const upload = saveAndUpload(bodyPromise, contentType);
  const outcome = await Promise.race([
    upload,
    new Promise((resolve) => setTimeout(() => resolve({ status: 'timeout' }), UPLOAD_WAIT_MS)),
  ]);
  if (outcome.status === 'done') return htmlResponse(CLOSE_HTML);
  if (outcome.status === 'invalid') {
    return htmlResponse(
      failureHtml(
        "This share didn't reach the Library",
        "That share didn't include a TikTok video link.",
      ),
    );
  }
  if (outcome.status === 'unauthorized') {
    return htmlResponse(
      failureHtml(
        "This TikTok didn't reach the Library",
        'The Library rejected the login for this share. The share is saved on this phone and will be sent again. Open Library in Chrome and sign in, then share it again if it is still missing.',
      ),
    );
  }
  return htmlResponse(
    failureHtml(
      "This TikTok hasn't reached the Library yet",
      'The upload did not finish. The share is saved on this phone and will be sent again the next time Library opens or you share another video.',
    ),
  );
}

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('pending')) {
        db.createObjectStore('pending', { keyPath: 'id', autoIncrement: true });
      }
      if (!db.objectStoreNames.contains('settings')) {
        db.createObjectStore('settings', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * @param {IDBDatabase} db
 * @param {string} store
 * @param {IDBTransactionMode} mode
 * @param {(store: IDBObjectStore) => IDBRequest} run
 */
function request(db, store, mode, run) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = run(tx.objectStore(store));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function readToken() {
  try {
    const db = await openDb();
    const row = await request(db, 'settings', 'readonly', (store) => store.get('token'));
    db.close();
    return row && typeof row.value === 'string' ? row.value : '';
  } catch {
    return '';
  }
}

/** @param {string} token */
async function writeToken(token) {
  const db = await openDb();
  await request(db, 'settings', 'readwrite', (store) => store.put({ key: 'token', value: token }));
  db.close();
}

/** @param {string} token */
function tokenExpiresSoon(token) {
  const exp = Number(String(token).split('.')[1]);
  if (!Number.isFinite(exp)) return true;
  return exp * 1000 - Date.now() < REFRESH_WITHIN_MS;
}

/**
 * Keep a 365-day share token in this browser. While Chrome still sends its
 * login, this request can obtain the token even if the Library page was only
 * opened in another browser.
 */
async function ensureToken() {
  const stored = await readToken();
  if (stored && !tokenExpiresSoon(stored)) return stored;
  try {
    const res = await fetch('/api/video-library/share-token', {
      credentials: 'include',
      cache: 'no-store',
    });
    if (res.ok) {
      const data = await res.json();
      const token = String(data?.token || '');
      if (token) {
        await writeToken(token);
        return token;
      }
    }
  } catch {
    // Keep the stored token, if there is one.
  }
  return stored;
}

/**
 * @param {Promise<ArrayBuffer>} bodyPromise
 * @param {string} contentType
 * @returns {Promise<{ status: 'done' | 'invalid' | 'unauthorized' | 'retry' }>}
 */
async function saveAndUpload(bodyPromise, contentType) {
  const body = await bodyPromise;
  let id = null;
  try {
    const db = await openDb();
    id = await request(db, 'pending', 'readwrite', (store) =>
      store.add({ body, contentType, createdAt: Date.now() }),
    );
    db.close();
  } catch {
    id = null;
  }
  if (id == null) {
    const result = await uploadShare(body, contentType, await ensureToken());
    return { status: result === 'done' ? 'done' : result };
  }
  return flushPendingShares();
}

/**
 * @returns {Promise<'done' | 'invalid' | 'unauthorized' | 'retry'>}
 */
async function uploadShare(body, contentType, token) {
  const headers = new Headers({ 'content-type': contentType || 'application/x-www-form-urlencoded' });
  if (token) headers.set(SHARE_TOKEN_HEADER, token);
  try {
    const res = await fetch('/library/share?bg=1', {
      method: 'POST',
      headers,
      body,
      credentials: 'include',
    });
    if (res.ok) return 'done';
    // A share that contains no TikTok link will never succeed on retry.
    if (res.status === 400) return 'invalid';
    if (res.status === 401 || res.status === 403) return 'unauthorized';
    return 'retry';
  } catch {
    return 'retry';
  }
}

let flushing = false;

/**
 * @returns {Promise<{ status: 'done' | 'invalid' | 'unauthorized' | 'retry' }>}
 */
async function flushPendingShares() {
  if (flushing) {
    // Another flush is sending the queue. Wait for it so this share's answer reflects the result.
    for (let i = 0; i < 80 && flushing; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  if (flushing) return { status: 'retry' };
  flushing = true;
  /** @type {'done' | 'invalid' | 'unauthorized' | 'retry'} */
  let status = 'done';
  try {
    const db = await openDb();
    const rows = await request(db, 'pending', 'readonly', (store) => store.getAll());
    const token = await ensureToken();
    for (const row of Array.isArray(rows) ? rows : []) {
      const result = await uploadShare(row.body, row.contentType, token);
      if (result === 'retry' || result === 'unauthorized') {
        status = result;
        break;
      }
      if (result === 'invalid' && row === rows[rows.length - 1]) status = 'invalid';
      await request(db, 'pending', 'readwrite', (store) => store.delete(row.id));
    }
    db.close();
  } catch {
    status = 'retry';
  } finally {
    flushing = false;
  }
  return { status };
}
