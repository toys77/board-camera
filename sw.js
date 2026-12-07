'use strict';

const scope = self.registration.scope;
const prefix = 'board-camera:' + scope + ':';
const cacheName = prefix + 'v0.2';
const assets = ['index.html', 'app.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png']
  .map(path => new URL(path, scope).href);

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache =>
    cache.addAll(assets.map(url => new Request(url, { cache: 'reload' })))));
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(prefix) && key !== cacheName)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  url.search = '';
  const isHome = url.href === scope || url.href === assets[0];
  if (!isHome && !assets.includes(url.href)) return;
  const key = isHome ? assets[0] : url.href;
  event.respondWith(caches.open(cacheName).then(async cache =>
    (await cache.match(key)) ?? fetch(request)));
});
