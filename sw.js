/* Service Worker: App-Dateien offline verfügbar machen. Die Verbindung zwischen den Handys läuft nicht darüber. */
const CACHE = 'dartvision-v2';
const SHELL = ['./', 'index.html', 'style.css', 'engine.js', 'app.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Vermittlungsserver und alles andere Fremde nicht anfassen, außer den Script-Bibliotheken.
  const isLib = /cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com/.test(url.host);
  if (url.origin !== location.origin && !isLib) return;
  // Netzwerk zuerst (neue Version gewinnt), sonst Cache.
  e.respondWith(
    fetch(req).then((res) => {
      if (res && (res.ok || res.type === 'opaque')) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req).then((hit) => hit || caches.match('index.html')))
  );
});
