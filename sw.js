/* =====================================================================
   FinControl v2 — service worker
   - Guarda la app (HTML, CSS, JS, íconos) para que abra sin internet.
   - Las tipografías de Google se guardan la primera vez que se usan.
   - Las llamadas a Supabase NUNCA se guardan: siempre van a la red
     (los datos offline los maneja IndexedDB en store.js).
   Al publicar una versión nueva, cambia VERSION para que los teléfonos
   descarguen los archivos nuevos.
   ===================================================================== */
const VERSION = 'fincontrol-v2.2.0';
const SHELL = [
  './',
  'index.html',
  'css/styles.css',
  'js/app.js',
  'js/store.js',
  'js/calc.js',
  'js/analytics.js',
  'js/config.js',
  'js/vendor/supabase-2.117.3.js',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
];
const FONTS = 'fincontrol-fonts';

self.addEventListener('install', (e) => {
  // cache: 'reload' evita guardar copias viejas que el navegador aún tenga en memoria.
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== VERSION && k !== FONTS).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

// La página pide activar la versión nueva cuando el usuario toca "Actualizar".
self.addEventListener('message', (e) => { if (e.data === 'skipWaiting') self.skipWaiting(); });

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;

  // Tipografías: primero caché, si no, red (y se guarda).
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    e.respondWith(caches.open(FONTS).then(async (c) => {
      const hit = await c.match(e.request);
      if (hit) return hit;
      try {
        const res = await fetch(e.request);
        if (res.ok || res.type === 'opaque') c.put(e.request, res.clone());
        return res;
      } catch { return new Response('', { status: 504 }); }
    }));
    return;
  }

  // Solo archivos propios de la app; Supabase y otros dominios pasan directo.
  if (url.origin !== self.location.origin) return;

  // Navegación: la app siempre abre, con o sin red.
  if (e.request.mode === 'navigate') {
    e.respondWith(caches.match('index.html').then((hit) => hit || fetch(e.request)));
    return;
  }
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request)));
});
