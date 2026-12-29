/* ==========================================================================
   Service Worker for HSK 1 3.0 iOS PWA
   - Caches app shell, local dictionaries, and HanziWriter stroke JSON data
     so the app runs 100% offline on iPhone.
   - Never intercepts /api/* or GitHub API requests.
   ========================================================================== */

const CACHE_NAME = 'hsk-pwa-v5';
const SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './css/styles.css',
  './js/vendor/pinyin-pro.min.js',
  './js/vendor/hanzi-writer.min.js',
  './js/engine.js',
  './js/app.js',
  './data/dict_vi.json',
  './data/radicals.json',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return Promise.allSettled(SHELL_ASSETS.map((url) => cache.add(url)));
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Never cache local Python API, GitHub API, or Google Translate API
  if (
    url.pathname.startsWith('/api/') ||
    url.hostname === 'api.github.com' ||
    url.hostname === 'translate.googleapis.com'
  ) {
    return;
  }

  // Cache-first for CDN libraries & HanziWriter stroke JSON (so characters work offline on iPhone!)
  if (url.hostname === 'cdn.jsdelivr.net' || url.hostname.endsWith('gstatic.com') || url.hostname === 'fonts.googleapis.com') {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req)
          .then((resp) => {
            if (resp && (resp.ok || resp.type === 'opaque')) {
              const copy = resp.clone();
              caches.open(CACHE_NAME).then((c) => c.put(req, copy));
            }
            return resp;
          })
          .catch(() => cached || Response.error());
      })
    );
    return;
  }

  // Network-first with cache fallback for same-origin app shell (keeps app fresh when online, works 100% offline)
  if (url.origin === self.location.origin) {
    event.respondWith(
      fetch(req)
        .then((resp) => {
          if (resp && resp.ok) {
            const copy = resp.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy));
          }
          return resp;
        })
        .catch(() => caches.match(req).then((cached) => cached || caches.match('./index.html')))
    );
  }
});
