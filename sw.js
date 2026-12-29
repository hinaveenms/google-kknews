/* KK News Daily — Instant-Load Service Worker (Cache-First + Stale-While-Revalidate) */
const CACHE_NAME = 'kknews-v1';
const CORE_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './articles.js',
  './app.js',
  './data/articles.json',
  './assets/images/tech-ai.jpg',
  './assets/images/finance-city.jpg',
  './assets/images/science-space.jpg',
  './assets/images/health-run.jpg',
  './assets/images/culture-arch.jpg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Stale-while-revalidate for instant response + background freshness
  event.respondWith(
    caches.match(req).then((cached) => {
      const networkFetch = fetch(req)
        .then((res) => {
          if (res && res.status === 200) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, clone));
          }
          return res;
        })
        .catch(() => cached);
      return cached || networkFetch;
    })
  );
});
