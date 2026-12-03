/* Ski Map service worker
 * - App shell: versioned, cache-first (bump VERSION to ship an update; the page shows a "refresh" banner)
 * - Ski data (data/*.json): stale-while-revalidate, network-first when the page asks with cache:"no-store"
 * - Topo tiles: cache-first, persisted across versions
 */
const VERSION = "4.0.2";
const SHELL_CACHE = `skimap-shell-${VERSION}`;
const DATA_CACHE = "skimap-data";
const TILE_CACHES = [
  "skimap-tiles-usgs",
  "skimap-tiles-esri-topo",
  "skimap-tiles-satellite",
  "skimap-tiles-dem"
];
const RESORTS = ["vail", "beavercreek"];

const SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./router.js",
  "./app.js",
  "./manifest.json",
  "./resorts.json",
  "./vendor/maplibre-gl.js",
  "./vendor/maplibre-gl.css",
  "./vendor/glyphs/Noto%20Sans%20Regular/0-255.pbf",
  "./vendor/glyphs/Noto%20Sans%20Bold/0-255.pbf",
  "./icons/apple-touch-icon.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png"
];
const DATA = ["./data/meta.json", ...RESORTS.flatMap((r) => ["runs", "lifts", "pois", "steep"].map((k) => `./data/${r}_${k}.geojson`))];

const reload = (url) => new Request(url, { cache: "reload" });

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const shell = await caches.open(SHELL_CACHE);
    await shell.addAll(SHELL.map(reload));
    const data = await caches.open(DATA_CACHE);
    await Promise.all(DATA.map(async (url) => {
      try {
        const resp = await fetch(reload(url));
        if (resp.ok) await data.put(url, resp);
      } catch { /* keep previous copy */ }
    }));
    // First install (or upgrade from the legacy v1 app, which has no update banner) activates immediately;
    // later updates wait for the user to tap "refresh".
    if (!self.registration.active || (await caches.has("vail-ski-pwa-v1"))) self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keep = new Set([SHELL_CACHE, DATA_CACHE, ...TILE_CACHES]);
    for (const key of await caches.keys()) if (!keep.has(key)) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});

const emptyPbf = () => new Response(new Uint8Array(0), { status: 200, headers: { "Content-Type": "application/x-protobuf" } });

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // Raster basemap & 3D DEM tiles (USGS Topo, Esri World Topo, Esri World Imagery, AWS Terrarium DEM): cache-first
  let tileCacheName = null;
  if (url.hostname.endsWith("nationalmap.gov")) tileCacheName = "skimap-tiles-usgs";
  else if (url.hostname.endsWith("arcgisonline.com") && url.pathname.includes("/World_Topo_Map/")) tileCacheName = "skimap-tiles-esri-topo";
  else if (url.hostname.endsWith("arcgisonline.com") && url.pathname.includes("/World_Imagery/")) tileCacheName = "skimap-tiles-satellite";
  else if (url.hostname === "s3.amazonaws.com" && url.pathname.startsWith("/elevation-tiles-prod/terrarium/")) tileCacheName = "skimap-tiles-dem";

  if (tileCacheName) {
    event.respondWith((async () => {
      const cache = await caches.open(tileCacheName);
      const hit = await cache.match(req.url);
      if (hit) return hit;
      try {
        const resp = await fetch(req);
        if (resp.ok) {
          try { await cache.put(req.url, resp.clone()); } catch { /* ignore concurrent put */ }
        }
        return resp;
      } catch {
        return new Response("", { status: 504 });
      }
    })());
    return;
  }

  if (url.origin !== self.location.origin) return;

  // Navigation -> cached shell
  if (req.mode === "navigate") {
    event.respondWith((async () => (await caches.match("./index.html", { ignoreSearch: true })) || fetch(req))());
    return;
  }

  // Ski data: SWR (or network-first when explicitly requested)
  if (url.pathname.includes("/data/") || url.pathname.endsWith("/resorts.json")) {
    event.respondWith((async () => {
      const cache = await caches.open(url.pathname.endsWith("/resorts.json") ? SHELL_CACHE : DATA_CACHE);
      const key = url.pathname.endsWith("/resorts.json") ? "./resorts.json" : "." + url.pathname.slice(url.pathname.indexOf("/data/"));
      const cached = await cache.match(key, { ignoreSearch: true });
      const network = fetch(req.url, { cache: "no-store" }).then(async (resp) => {
        if (resp.ok) {
          try { await cache.put(key, resp.clone()); } catch { /* ignore concurrent put */ }
        }
        return resp;
      });
      if (req.cache === "no-store" || req.cache === "reload" || !cached) {
        try { return await network; } catch { return cached || new Response("{}", { status: 503 }); }
      }
      event.waitUntil(network.catch(() => {}));
      return cached;
    })());
    return;
  }

  // Glyph ranges outside the bundled Latin set -> empty PBF so labels still render
  if (url.pathname.endsWith(".pbf")) {
    event.respondWith((async () => {
      const hit = await caches.match(req, { ignoreSearch: true });
      if (hit) return hit;
      try {
        const resp = await fetch(req);
        return resp.ok ? resp : emptyPbf();
      } catch { return emptyPbf(); }
    })());
    return;
  }

  // Everything else same-origin: cache-first
  event.respondWith((async () => {
    const hit = await caches.match(req, { ignoreSearch: true });
    if (hit) return hit;
    try {
      const resp = await fetch(req);
      if (resp.ok) {
        try { await (await caches.open(SHELL_CACHE)).put(req, resp.clone()); } catch { /* ignore concurrent put */ }
      }
      return resp;
    } catch {
      return new Response("Offline", { status: 503 });
    }
  })());
});
