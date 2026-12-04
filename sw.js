// Network first, cache as a fallback: you always get the latest version when
// online, and a reload still works when the signal at the court is poor.
const CACHE = 'padel-planner-v4';
const ASSETS = [
  './',
  'index.html',
  'css/app.css',
  'manifest.webmanifest',
  'icons/icon.svg',
  'icons/icon-180.png',
  'icons/icon-192.png',
  'js/app.js',
  'js/config.js',
  'js/sync/account.js',
  'js/sync/api.js',
  'js/sync/outbox.js',
  'js/ui/account.js',
  'js/ui/watch.js',
  'js/store.js',
  'js/engine/analyze.js',
  'js/engine/fairness.js',
  'js/engine/history.js',
  'js/engine/ratings.js',
  'js/engine/recommend.js',
  'js/engine/replan.js',
  'js/engine/rng.js',
  'js/engine/rotation.js',
  'js/engine/rotation-table.js',
  'js/engine/schedule.js',
  'js/engine/scoring.js',
  'js/engine/timing.js',
  'js/ui/form.js',
  'js/ui/history.js',
  'js/ui/plan.js',
  'js/ui/play.js',
  'js/ui/rounds.js',
  'js/ui/setup.js',
  'js/ui/share.js',
  'js/ui/util.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request, { ignoreSearch: true }).then((hit) => hit || caches.match('index.html'))),
  );
});
