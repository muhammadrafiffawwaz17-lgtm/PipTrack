const APP_VERSION = "3.6.0";
const CACHE_NAME = "piptrack-cache-v" + APP_VERSION;

const CORE_ASSETS = [
  "./",
  "./index.html?v=3.6.0",
  "./app.js?v=3.6.0",
  "./auth-config.js?v=3.6.0",
  "./manifest.json?v=3.6.0",
  "./icon-192.png?v=3.6.0",
  "./icon-512.png?v=3.6.0",
  "./apple-touch-icon.png?v=3.6.0"
];

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_ASSETS).catch(() => {}))
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((oldK) => caches.delete(oldK))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(req, { cache: "no-store" })
      .then((networkRes) => {
        if (networkRes && networkRes.status === 200) {
          const copy = networkRes.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return networkRes;
      })
      .catch(() => caches.match(req))
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});