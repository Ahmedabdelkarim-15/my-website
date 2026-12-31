/* ======================================================
   market.com — Service Worker (تشغيل سريع + كاش آمن)
   ====================================================== */
const CACHE_VERSION = 'market-v3';
const RUNTIME_CACHE = 'market-runtime-v3';
const MAX_RUNTIME_ENTRIES = 60;

const APP_SHELL = [
  '/',
  '/index.html',
  '/order-success.html',
  '/profile.html',
  '/css/styles.css',
  '/css/profile.css',
  '/css/ltr.css',
  '/js/products.js',
  '/js/i18n.js',
  '/js/app.js',
  '/js/profile.js',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png'
];

async function trimCache(cacheName, maxEntries) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  if (keys.length > maxEntries) {
    const excess = keys.slice(0, keys.length - maxEntries);
    await Promise.all(excess.map((k) => cache.delete(k)));
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => Promise.allSettled(APP_SHELL.map((url) => cache.add(url))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k !== CACHE_VERSION && k !== RUNTIME_CACHE).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  /* لا تخزّن أبداً طلبات الـ API أو لوحة تحكم التاجر */
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/admin')) return;

  /* الصفحات: الشبكة أولاً، وتخزين الردود الناجحة فقط */
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE_VERSION).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => caches.match(req).then((cached) => cached || caches.match('/index.html')))
    );
    return;
  }

  /* ملفات JS/CSS: الشبكة أولاً لمنع بقاء كود قديم بعد النشر */
  if (/\.(js|css)$/i.test(url.pathname) && url.origin === self.location.origin) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_VERSION).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => caches.match(req))
    );
    return;
  }

  /* الصور والأيقونات: الكاش أولاً مع حد أقصى لحجم الكاش */
  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((res) => {
        if (res && res.ok && (url.origin === self.location.origin || res.type === 'cors')) {
          const copy = res.clone();
          caches.open(RUNTIME_CACHE)
            .then((c) => c.put(req, copy))
            .then(() => trimCache(RUNTIME_CACHE, MAX_RUNTIME_ENTRIES));
        }
        return res;
      });
    })
  );
});