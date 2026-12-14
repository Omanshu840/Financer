/* Finance Tracker service worker (generated at build). Static shell only. */
const BUILD_ID = __BUILD_ID__;
const SHELL = __SHELL__;
const BASE = __BASE__;
const CACHE = `ft-shell-${BUILD_ID}`;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)));
  // Do not skipWaiting automatically: the app asks the user first so an open
  // expense form is never reloaded underneath them.
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('ft-shell-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Never touch cross-origin traffic (Supabase Auth, REST, Functions).
  if (url.origin !== self.location.origin || !url.pathname.startsWith(BASE)) return;

  if (req.mode === 'navigate') {
    event.respondWith(fetch(req).catch(() => caches.match(`${BASE}index.html`)));
    return;
  }
  event.respondWith(caches.match(req).then((hit) => hit || fetch(req)));
});
