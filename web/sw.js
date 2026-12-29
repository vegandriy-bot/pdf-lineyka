// Работа без интернета: все файлы приложения сохраняются на устройстве при первом открытии.
// VERSION подставляется при сборке сайта, чтобы новая версия заменяла старую.
const VERSION = '__VERSION__';
const CACHE = 'pdf-ruler-' + VERSION;
const FILES = [
  './', 'index.html', 'pdf.min.js', 'pdf.worker.min.js', 'dwg.js',
  'libredwg/libredwg-web.js', 'libredwg/libredwg-wrap.js', 'libredwg/libredwg-web.wasm',
  'manifest.webmanifest', 'icons/apple-touch-icon.png', 'icons/icon-192.png', 'icons/icon-512.png'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('pdf-ruler-') && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then(hit => hit || fetch(e.request).then(r => {
      if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
      return r;
    }))
  );
});
