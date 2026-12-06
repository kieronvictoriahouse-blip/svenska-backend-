/* Service worker de l'assistant d'achat (portée /inkop) : la page et ses
   fichiers statiques restent disponibles sans réseau. Les appels /api ne
   sont JAMAIS mis en cache ici (jeton, saisies) : la page garde elle-même
   la dernière liste et la file d'envoi dans le téléphone. */
const CACHE = 'inkop-v1';

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(['/inkop', '/inkop.webmanifest'])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('inkop-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  // Fichiers statiques versionnés : cache d'abord.
  if (url.pathname.startsWith('/_next/static/')) {
    e.respondWith(caches.match(e.request).then((r) => r || fetch(e.request).then((res) => {
      if (res.ok) { const copie = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copie)); }
      return res;
    })));
    return;
  }
  // La page : réseau d'abord, copie hors connexion sinon (sans le fragment #t=…, jamais envoyé au serveur).
  if (e.request.mode === 'navigate' && url.pathname.startsWith('/inkop')) {
    e.respondWith(fetch(e.request).then((res) => {
      if (res.ok) { const copie = res.clone(); caches.open(CACHE).then((c) => c.put('/inkop', copie)); }
      return res;
    }).catch(() => caches.match('/inkop')));
  }
});
