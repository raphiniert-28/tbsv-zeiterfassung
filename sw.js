/* Service Worker: macht die App installierbar und startet sie auch bei schlechtem Netz.
   Die Daten selbst kommen immer live vom Google-Server.
   Die Versionsnummer steht in version.js – nur dort ändern. */
importScripts('version.js');
const VERSION = 'tbsv-' + self.TBSV_VERSION;
const FILES = ['./', 'index.html', 'styles.css', 'app.js', 'xlsx-lite.js', 'config.js', 'version.js', 'logo.png',
  'icon-192.png', 'icon-512.png', 'apple-touch-icon.png', 'manifest.webmanifest'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// Netzwerk zuerst (immer aktuellste Version), bei fehlendem Netz aus dem Zwischenspeicher
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith(
    // no-cache: immer beim Server nachfragen, ob es eine neuere Version gibt (sonst bis zu 10 Min. alte Dateien)
    fetch(e.request, { cache: 'no-cache' }).then((res) => {
      const copy = res.clone();
      caches.open(VERSION).then((c) => c.put(e.request, copy));
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('index.html')))
  );
});
