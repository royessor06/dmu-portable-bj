/* Service Worker — DMU Portable Bénin
 * RÈGLE STRICTE : aucune donnée médicale, aucune route /api/*, aucun document
 * et aucune requête authentifiée (Authorization) ne doit être mise en cache.
 */
const SHELL_CACHE = 'dmu-static-shell-v1';
const STATIC_ASSETS = ['/', '/index.html'];

function isNeverCacheable(request) {
  if (request.method !== 'GET') return true;
  if (request.headers.has('authorization')) return true;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return true;
  }

  // Only cache same-origin static shell/assets
  if (url.origin !== self.location.origin) return true;

  // Never cache API, medical records, OTP, QR signing, documents, FHIR, or auth endpoints
  const p = url.pathname.toLowerCase();
  if (
    p.startsWith('/api/') ||
    p === '/api' ||
    p.includes('/documents') ||
    p.includes('/download') ||
    p.includes('/fhir') ||
    p.includes('/patients') ||
    p.includes('/consultations') ||
    p.includes('/lab') ||
    p.includes('/otp') ||
    p.includes('/audit') ||
    p.includes('/invitations')
  ) {
    return true;
  }

  return false;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(STATIC_ASSETS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== SHELL_CACHE).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const {request} = event;

  // Always bypass cache for medical data, API routes, authenticated calls, and non-GET requests
  if (isNeverCacheable(request)) {
    return;
  }

  const url = new URL(request.url);
  const isStaticAsset =
    request.mode === 'navigate' ||
    url.pathname === '/' ||
    url.pathname === '/index.html' ||
    url.pathname.startsWith('/assets/') ||
    url.pathname.startsWith('/src/assets/images/') ||
    /\.(?:js|mjs|css|png|jpg|jpeg|svg|webp|woff2?|ico)$/i.test(url.pathname);

  if (!isStaticAsset) {
    return;
  }

  // Network-first for navigation HTML (never serves stale auth gates), cache-first for immutable assets
  if (request.mode === 'navigate' || url.pathname === '/' || url.pathname === '/index.html') {
    event.respondWith(
      fetch(request)
        .then((resp) => {
          if (resp && resp.status === 200 && resp.type === 'basic') {
            const copy = resp.clone();
            caches.open(SHELL_CACHE).then((cache) => cache.put('/index.html', copy));
          }
          return resp;
        })
        .catch(() => caches.match('/index.html')),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((resp) => {
        if (resp && resp.status === 200 && resp.type === 'basic') {
          const copy = resp.clone();
          caches.open(SHELL_CACHE).then((cache) => cache.put(request, copy));
        }
        return resp;
      });
    }),
  );
});
