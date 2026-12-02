const CACHE_VERSION = "vail-ski-pwa-v1";
const TILE_CACHE = "vail-ski-tiles-v1";

const PRECACHE_ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./manifest.json",
  "./vendor/maplibre-gl.js",
  "./vendor/maplibre-gl.css",
  "./vendor/glyphs/Noto%20Sans%20Regular/0-255.pbf",
  "./vendor/glyphs/Noto%20Sans%20Bold/0-255.pbf",
  "./data/vail_runs.geojson",
  "./data/vail_lifts.geojson",
  "./data/vail_pois.geojson",
  "./icons/apple-touch-icon.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_VERSION)
      .then((cache) => cache.addAll(PRECACHE_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== CACHE_VERSION && k !== TILE_CACHE)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);

  // Cache-first for optional online topo basemap tiles when user browses on Wi-Fi
  if (url.hostname.includes("opentopomap.org") || url.hostname.includes("tile.openstreetmap.org")) {
    event.respondWith(
      caches.open(TILE_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        try {
          const resp = await fetch(request);
          if (resp && (resp.ok || resp.type === "opaque")) {
            cache.put(request, resp.clone());
          }
          return resp;
        } catch {
          return new Response("", { status: 204 });
        }
      })
    );
    return;
  }

  // Only intercept same-origin requests
  if (url.origin !== self.location.origin) return;

  // Navigation requests fall back to cached index.html
  if (request.mode === "navigate") {
    event.respondWith(
      caches.match("./index.html").then((cached) => cached || fetch(request))
    );
    return;
  }

  // Cache-first for all app shell, MapLibre, glyphs, and GeoJSON data
  event.respondWith(
    caches.match(request).then(async (cached) => {
      if (cached) return cached;
      try {
        const resp = await fetch(request);
        if (resp && resp.ok) {
          const cache = await caches.open(CACHE_VERSION);
          cache.put(request, resp.clone());
        }
        return resp;
      } catch {
        // Return an empty PBF for any uncached non-ASCII glyph range offline
        if (url.pathname.endsWith(".pbf")) {
          return new Response(new Uint8Array(0), {
            status: 200,
            headers: { "Content-Type": "application/x-protobuf" }
          });
        }
        return new Response("Offline", { status: 503 });
      }
    })
  );
});
