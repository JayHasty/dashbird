/**
 * Answers a TikTok share on the phone, without waiting for the server page.
 * Android still opens Library; this document only closes that screen.
 *
 * The shared link is saved on the phone first. The upload to /library/share?bg=1
 * carries the share-only token stored by the Library page. If the upload is
 * rejected or the network fails, the link stays on the phone and is sent again
 * the next time Library opens or another share arrives.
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

  event.respondWith(
    new Response(CLOSE_HTML, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
  );
  event.waitUntil(saveAndUpload(bodyPromise, contentType));
});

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

/**
 * @param {ArrayBuffer} body
 * @param {string} contentType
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
    await uploadShare(body, contentType, await readToken());
    return;
  }
  await flushPendingShares();
}

/**
 * @returns {Promise<'done' | 'retry'>}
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
    if (res.status === 400) return 'done';
    return 'retry';
  } catch {
    return 'retry';
  }
}

let flushing = false;

async function flushPendingShares() {
  if (flushing) return;
  flushing = true;
  try {
    const db = await openDb();
    const rows = await request(db, 'pending', 'readonly', (store) => store.getAll());
    const token = await readToken();
    for (const row of Array.isArray(rows) ? rows : []) {
      const result = await uploadShare(row.body, row.contentType, token);
      if (result === 'retry') break;
      await request(db, 'pending', 'readwrite', (store) => store.delete(row.id));
    }
    db.close();
  } catch {
    // Keep whatever is stored and try again later.
  } finally {
    flushing = false;
  }
}
