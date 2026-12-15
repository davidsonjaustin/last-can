// Last Can service worker.
// Online: fetch the latest files (network first), refreshing the offline copy.
// Offline or very slow network: serve the saved copy, so the app still opens with no signal.
// Written defensively for iOS Safari: every path ends in a real Response, navigations are
// fetched by URL (Safari can reject re-used navigation requests), and redirected
// responses are rebuilt before being handed to the page.
const VERSION = 'lastcan-v10';
const FILES = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png'
];
const NETWORK_TIMEOUT_MS = 3500;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION)
      .then((cache) => Promise.all(FILES.map((u) =>
        fetch(new Request(u, { cache: 'reload' })).then((res) => res.ok ? Promise.resolve(clean(res)).then((r) => cache.put(u, r)) : null).catch(() => null)
      )))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'skipWaiting') self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Safari refuses a redirected response for a page load; copy it into a plain one.
function clean(res) {
  if (!res.redirected) return res;
  return res.blob().then((body) => new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers }));
}

function fromCache(req) {
  return caches.match(req, { ignoreSearch: true })
    .then((hit) => hit || (req.mode === 'navigate'
      ? caches.match('./index.html').then((h) => h || caches.match('./'))
      : undefined))
    .catch(() => undefined);
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const nav = req.mode === 'navigate';
  // Fetch by URL, never by re-using the page's own request object.
  const fresh = () => fetch(new Request(req.url, { cache: 'no-cache', credentials: 'same-origin' }));

  event.respondWith(new Promise((resolve) => {
    let done = false;
    const finish = (res) => { if (!done && res) { done = true; resolve(res); } };
    const timer = setTimeout(() => fromCache(req).then(finish), NETWORK_TIMEOUT_MS);
    fresh().then((res) => {
      clearTimeout(timer);
      if (res.ok && res.type === 'basic') {
        const copy = res.clone();
        caches.open(VERSION).then((c) => c.put(req.url.split('#')[0], copy)).catch(() => {});
      }
      return Promise.resolve(nav ? clean(res) : res).then(finish);
    }).catch(() => {
      clearTimeout(timer);
      // Offline: saved copy, or as a last resort let the browser try on its own.
      fromCache(req).then((hit) => finish(hit || fetch(req).catch(() => Response.error())));
    });
  }).then((r) => r, () => fetch(req)));
});
