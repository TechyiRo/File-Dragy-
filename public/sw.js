/* FileDragy Service Worker — Network-first shell caching, never caches signaling or API */
const CACHE_NAME = 'filedragy-shell-v14';
const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/about.html',
  '/manifest.json',
  '/css/styles.css',
  '/js/about-anim.js',
  '/images/app-pairing.jpg',
  '/images/app-edge-drag.jpg',
  '/images/app-hyper-transfer.jpg',
  '/images/app-ecosystem.jpg',
  '/js/app.js',
  '/js/webrtc.js',
  '/js/signaling.js',
  '/js/nearby.js',
  '/js/celebrations.js',
  '/js/edge-transfer.js',
  '/js/intro.js',
  '/js/utils.js',
  '/vendor/qrcode.js',
  '/vendor/jsQR.js',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).catch(() => {})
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
  const url = new URL(event.request.url);
  // Never intercept API, WebSocket, or cross-origin requests
  if (
    event.request.method !== 'GET' ||
    url.origin !== self.location.origin ||
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/ws')
  ) {
    return;
  }

  // Network-first so Android app always receives fresh updates immediately
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res.ok) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(event.request))
  );
});
