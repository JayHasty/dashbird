/**
 * Answers a TikTok share on the phone, without waiting for the server page.
 * Android still opens Library; this document only closes that screen.
 * The real save goes to /library/share?bg=1, which this worker does not intercept.
 */
const CLOSE_HTML = `<!DOCTYPE html>
<meta charset="utf-8">
<title>Library</title>
<script>
  window.open('', '_self');
  window.close();
  history.back();
</script>`;

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'POST' || url.pathname !== '/library/share') return;
  if (url.searchParams.has('bg')) return;

  event.respondWith(
    new Response(CLOSE_HTML, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
  );
  event.waitUntil(forwardShare(event.request));
});

/**
 * @param {Request} request
 */
async function forwardShare(request) {
  const headers = new Headers();
  const type = request.headers.get('content-type');
  if (type) headers.set('content-type', type);
  await fetch('/library/share?bg=1', {
    method: 'POST',
    headers,
    body: await request.clone().arrayBuffer(),
    credentials: 'include',
  });
}
