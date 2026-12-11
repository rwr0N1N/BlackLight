// Service worker: app shell em cache, catálogo "rede primeiro", imagens da loja em cache.
// Só corre em contexto seguro (HTTPS ou localhost).
const VERSION = 'blacklight-0.7.1-r16';
const SHELL = [
  './', 'index.html', 'manifest.webmanifest', 'css/base.css', 'css/desktop.css', 'css/mobile.css',
  'js/app.js', 'js/api.js', 'js/state.js', 'js/util.js', 'js/icons.js', 'js/catalog.js', 'js/components.js',
  'js/views/home.js', 'js/views/store.js', 'js/views/app.js', 'js/views/installed.js', 'js/views/screen.js',
  'js/views/files.js', 'js/views/logs.js', 'js/views/terminal.js', 'js/capture.js', 'vendor/xterm.js', 'vendor/xterm.css', 'vendor/xterm-addon-fit.js', 'js/views/device.js', 'js/views/esp.js', 'js/views/pair.js', 'js/keys.js', 'js/extensions.js', 'js/bugreport.js', 'js/views/chat.js', 'js/vkeyboard.js', 'js/upscale.js', 'js/i18n.js', 'js/audio.js', 'icons/icon-192.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== 'cpz-img').map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/ws') return;
  if (/\.(png|jpe?g|webp)$/i.test(url.pathname) && url.origin !== location.origin) {
    e.respondWith(caches.open('cpz-img').then(async (c) => {
      const hit = await c.match(e.request);
      if (hit) return hit;
      const r = await fetch(e.request);
      if (r.ok || r.type === 'opaque') c.put(e.request, r.clone());
      return r;
    }));
    return;
  }
  if (url.origin === location.origin) {
    e.respondWith(fetch(e.request).then((r) => {
      const copy = r.clone();
      caches.open(VERSION).then((c) => c.put(e.request, copy));
      return r;
    }).catch(() => caches.match(e.request)));
  }
});
