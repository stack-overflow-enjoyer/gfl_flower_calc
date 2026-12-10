// Service worker for the hosted web version: lets the page open offline.
// Network first (always the newest copy when online), falling back to the last copy it saw. Only this site's own files are touched;
// the doll list, shared templates, update check and text recognition library are fetched by the page directly.
const CACHE = 'flowercalc-v1';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(fetch(req, { cache: 'no-store' }).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
    return res;
  }).catch(() => caches.match(req).then(hit => hit || caches.match(req, { ignoreSearch: true }) || caches.match('./'))));
});
