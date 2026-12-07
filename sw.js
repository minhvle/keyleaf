const scope = self.registration.scope;
const cachePrefix = 'keyleaf:' + scope + ':';
const cacheName = cachePrefix + 'v2';
const shell = [
  './index.html', './style.css', './app.js', './manifest.webmanifest',
  './document-import.mjs', './zip-reader.mjs', './vendor/pdf.min.mjs',
  './vendor/pdf.worker.min.mjs', './vendor/pdf-assets.zip',
  './icons/icon-192.png', './icons/icon-512.png', './icons/maskable-512.png'
].map(path => new URL(path, scope).href);
const home = shell[0];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(shell)));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(cachePrefix) && key !== cacheName).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET' || !request.url.startsWith(scope)) return;
  const key = request.mode === 'navigate' ? home : request.url;
  if (!shell.includes(key)) return;
  // A single version of the entire shell stays together during updates.
  event.respondWith(caches.open(cacheName).then(async cache => {
    const cached = await cache.match(key);
    return cached || fetch(request);
  }));
});
