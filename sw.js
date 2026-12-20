const CACHE = 'pocket-print-v10';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'printer.js', 'vendor/qrcode.js', 'vendor/capacitor.js', 'vendor/bluetooth-le.js', 'native-ble.js', 'templates/index.json', 'templates/note.svg', 'templates/todo.svg', 'templates/link-label.svg', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())
));
// Network first, so updates show up; fall back to cache when offline.
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    fetch(e.request).then(r => { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return r; })
      .catch(() => caches.match(e.request))
  );
});
