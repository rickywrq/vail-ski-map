(() => {
  "use strict";

  const APP_VERSION = "4.0.3";
  const FT = 3.28084;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function mtDateStr(d = new Date()) {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Denver", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  }
  function mtHoursMinutes(d = new Date()) {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Denver", hour12: false, hour: "2-digit", minute: "2-digit" }).formatToParts(d);
    const h = Number(parts.find((p) => p.type === "hour")?.value || 0) % 24;
    const m = Number(parts.find((p) => p.type === "minute")?.value || 0);
    return { h, m, mins: h * 60 + m, label: `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}` };
  }

  // ---------------------------------------------------------------- storage
  const store = {
    get(key, fallback) {
      try {
        const v = localStorage.getItem("skimap:" + key);
        return v == null ? fallback : JSON.parse(v);
      } catch { return fallback; }
    },
    set(key, value) {
      try { localStorage.setItem("skimap:" + key, JSON.stringify(value)); } catch { /* quota */ }
    }
  };

  const BASEMAPS = {
    "esri-topo": {
      label: "Esri 现代地形",
      cache: "skimap-tiles-esri-topo",
      url: (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/${z}/${y}/${x}`,
      tileUrl: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}",
      lightOpacity: 0.72, darkOpacity: 0.56, darkBright: 0.55, kbPerTile: 13
    },
    usgs: {
      label: "USGS 地形图",
      cache: "skimap-tiles-usgs",
      url: (z, x, y) => `https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/${z}/${y}/${x}`,
      tileUrl: "https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}",
      lightOpacity: 0.58, darkOpacity: 0.52, darkBright: 0.55, kbPerTile: 19
    },
    satellite: {
      label: "Esri 卫星航拍",
      cache: "skimap-tiles-satellite",
      url: (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`,
      tileUrl: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
      lightOpacity: 0.88, darkOpacity: 0.78, darkBright: 0.85, kbPerTile: 18
    }
  };
  const DEM_CACHE = "skimap-tiles-dem";
  const DEM_TILE_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png";
  const DEM_MIN_Z = 11;
  const DEM_MAX_Z = 13;
  // Base elevation floor (m) subtracted in MapLibre custom DEM unpack so 3D exaggeration amplifies
  // skiable mountain relief (vertical drop ~1075-1280 m) instead of lifting the 2400 m plateau into the sky.
  const DEM_BASE_M = 2150;
  const TERRAIN_EXAG_OPTIONS = [1, 1.5, 2, 2.5];
  const ALL_DIFFS = ["green", "blue", "black", "double-black"];
  const storedSettings = store.get("settings", {});
  const settings = Object.assign(
    { theme: "auto", units: "imperial", tempUnit: "c", showPois: true, wakeLock: false, autoSwitch: true, topo: false, basemap: null, tileQuality: "hd", packAtByMap: {}, arrows: false, slope: false, slopeRange: [18, 24, 30], showSkied: true, lastLiftAlert: true, lastLiftTime: "15:00", routeRank: 2, diffFilter: [...ALL_DIFFS], cleanMode: false, gloveMode: false, terrainExag: 1.5, eleRelief: false },
    storedSettings
  );
  if (settings.tempUnit !== "c" && settings.tempUnit !== "f") settings.tempUnit = "c";
  if (!settings.basemap) settings.basemap = settings.topo ? "usgs" : "none";
  if (settings.basemap !== "none" && !BASEMAPS[settings.basemap]) settings.basemap = "esri-topo";
  if (settings.tileQuality !== "std" && settings.tileQuality !== "hd") settings.tileQuality = "hd";
  settings.terrainExag = TERRAIN_EXAG_OPTIONS.includes(Number(settings.terrainExag)) ? Number(settings.terrainExag) : 1.5;
  if (!settings.packAtByMap || typeof settings.packAtByMap !== "object") settings.packAtByMap = {};
  if (!Array.isArray(settings.diffFilter)) settings.diffFilter = [...ALL_DIFFS];
  settings.diffFilter = ALL_DIFFS.filter((k) => settings.diffFilter.includes(k));
  function normalizeSlopeRange(raw) {
    const arr = Array.isArray(raw) && raw.length === 3 ? raw.map((v) => Math.round(Number(v))) : [18, 24, 30];
    const t1 = Math.max(6, Math.min(38, Number.isFinite(arr[0]) ? arr[0] : 18));
    const t2 = Math.max(t1 + 2, Math.min(42, Number.isFinite(arr[1]) ? arr[1] : t1 + 6));
    const t3 = Math.max(t2 + 2, Math.min(45, Number.isFinite(arr[2]) ? arr[2] : t2 + 6));
    return [t1, t2, t3];
  }
  settings.slopeRange = normalizeSlopeRange(settings.slopeRange);
  const saveSettings = () => store.set("settings", settings);

  function loadSkiedToday() {
    const today = mtDateStr();
    const saved = store.get("skied", null);
    if (saved && saved.date === today && Array.isArray(saved.keys)) return new Set(saved.keys);
    return new Set();
  }

  const emptyTrack = () => ({ segments: [], startedAt: null, activeMs: 0, stats: { dist: 0, vert: 0, maxSpd: 0, runs: 0, top: null }, run: { ref: null, down: 0, up: 0 } });

  const state = {
    resorts: [],
    resortById: {},
    resortId: store.get("resort", "vail"),
    meta: null,
    byFid: new Map(),
    runsByKey: new Map(),
    routerGraphs: {},
    activeRoute: null,
    skiedToday: loadSkiedToday(),
    lastRunCandidate: null,
    runs: [],
    lifts: [],
    pois: [],
    steep: [],
    searchIndex: [],
    watchId: null,
    follow: false,
    pos: null,
    altEma: null,
    compass: false,
    headingUp: false,
    heading: null,
    filter: "all",
    marker: null,
    coneEl: null,
    pins: store.get("pins", []),
    target: store.get("target", null),
    track: store.get("track", null) || emptyTrack(),
    recording: false,
    recStart: 0,
    lastPersist: 0,
    wakeLock: null,
    selected: null,
    nearbyTab: "lifts",
    suppressClick: false,
    outsideWarned: false,
    pendingPin: null,
    lastHeadingEase: 0,
    terrain3d: false
  };

  let map = null;
  let mapReady = false;

  // ---------------------------------------------------------------- formatting
  const imperial = () => settings.units === "imperial";
  const fmtAlt = (m) => (m == null || Number.isNaN(m) ? "--" : imperial() ? `${Math.round(m * FT).toLocaleString()} ft` : `${Math.round(m).toLocaleString()} m`);
  const fmtAltSecondary = (m) => (m == null ? "--" : imperial() ? `${Math.round(m).toLocaleString()} m` : `${Math.round(m * FT).toLocaleString()} ft`);
  const fmtDelta = (m) => {
    const v = imperial() ? Math.round(m * FT) : Math.round(m);
    return `${v > 0 ? "+" : ""}${v.toLocaleString()} ${imperial() ? "ft" : "m"}`;
  };
  const fmtDist = (m) => {
    if (m == null) return "--";
    if (imperial()) {
      const ft = m * FT;
      return ft < 1000 ? `${Math.round(ft)} ft` : `${(m / 1609.344).toFixed(2)} mi`;
    }
    return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(2)} km`;
  };
  const fmtSpeed = (mps) => (mps == null ? "--" : imperial() ? `${(mps * 2.23694).toFixed(1)} mph` : `${(mps * 3.6).toFixed(1)} km/h`);
  const fmtDuration = (ms) => {
    const m = Math.floor(ms / 60000);
    return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${m % 60}m`;
  };
  const DIRS_CN = ["北", "东北", "东", "东南", "南", "西南", "西", "西北"];
  const DIRS_EN = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  const ARROWS = ["↑", "↗", "→", "↘", "↓", "↙", "←", "↖"];
  const dirIndex = (deg) => Math.round((((deg % 360) + 360) % 360) / 45) % 8;

  const DIFF = {
    novice: { label: "● 绿道 Novice", cls: "green", sym: "●" },
    easy: { label: "● 绿道 Easy", cls: "green", sym: "●" },
    intermediate: { label: "■ 蓝道", cls: "blue", sym: "■" },
    advanced: { label: "◆ 黑道", cls: "black", sym: "◆" },
    expert: { label: "◆◆ 双黑", cls: "double-black", sym: "◆◆" },
    unknown: { label: "雪道", cls: "", sym: "" }
  };
  const DIFF_GROUP_ORDER = ["green", "blue", "black", "double-black"];
  const DIFF_GROUP_META = {
    green: { cls: "green", label: "● 绿道", sym: "●" },
    blue: { cls: "blue", label: "■ 蓝道", sym: "■" },
    black: { cls: "black", label: "◆ 黑道", sym: "◆" },
    "double-black": { cls: "double-black", label: "◆◆ 双黑", sym: "◆◆" }
  };
  function diffGroupKey(raw) {
    if (raw === "novice" || raw === "easy") return "green";
    if (raw === "intermediate") return "blue";
    if (raw === "advanced") return "black";
    if (raw === "expert") return "double-black";
    return null;
  }
  const AERIALWAY = {
    gondola: "Gondola 缆车厢", chair_lift: "Chairlift 吊椅", mixed_lift: "Chondola 混合", platter: "Platter 拖牵",
    "t-bar": "T-bar 拖牵", j_bar: "J-bar 拖牵", drag_lift: "拖牵", magic_carpet: "魔毯", cable_car: "Cable car", rope_tow: "拖绳"
  };
  const POI_CAT = {
    peak: "山峰", lodge: "餐厅 / 休息", toilets: "洗手间", parking: "停车场", patrol: "巡逻站 Patrol",
    aed: "AED 除颤器", viewpoint: "观景 / 信息", lift_station: "缆车站"
  };
  const POI_COLORS = {
    peak: "#57534e",
    lodge: "#ea580c",
    toilets: "#0284c7",
    parking: "#6d28d9",
    patrol: "#ffffff",
    aed: "#ffffff",
    viewpoint: "#0d9488",
    lift_station: "#dc2626"
  };
  const PIN_TYPES = {
    meet: { label: "集合点", emoji: "🚩", color: "#db2777" },
    parking: { label: "停车", emoji: "🚗", color: "#4338ca" },
    food: { label: "午餐", emoji: "🍔", color: "#b45309" },
    custom: { label: "标记", emoji: "⭐", color: "#0f766e" }
  };

  // ---------------------------------------------------------------- geo helpers
  const toRad = (d) => (d * Math.PI) / 180;
  function haversine(lng1, lat1, lng2, lat2) {
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * 6371000 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }
  function bearing(lng1, lat1, lng2, lat2) {
    const y = Math.sin(toRad(lng2 - lng1)) * Math.cos(toRad(lat2));
    const x = Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) - Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(toRad(lng2 - lng1));
    return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  }
  function lineLength(coords) {
    let d = 0;
    for (let i = 1; i < coords.length; i++) d += haversine(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]);
    return d;
  }
  function pointInRing(lng, lat, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function distToLine(lng, lat, coords) {
    const kx = Math.cos(toRad(lat)) * 111320;
    const ky = 110540;
    let best = Infinity;
    for (let i = 0; i < coords.length - 1; i++) {
      const ax = (coords[i][0] - lng) * kx, ay = (coords[i][1] - lat) * ky;
      const bx = (coords[i + 1][0] - lng) * kx, by = (coords[i + 1][1] - lat) * ky;
      const dx = bx - ax, dy = by - ay;
      const len2 = dx * dx + dy * dy;
      const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
      const d = Math.hypot(ax + t * dx, ay + t * dy);
      if (d < best) best = d;
    }
    return best;
  }
  function geomCoords(g) {
    if (g.type === "Point") return [g.coordinates];
    if (g.type === "LineString") return g.coordinates;
    if (g.type === "Polygon") return g.coordinates[0];
    return [];
  }
  function bboxOf(coords) {
    let w = 180, s = 90, e = -180, n = -90;
    for (const [x, y] of coords) { if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; }
    return [w, s, e, n];
  }
  function featureAnchor(f) {
    // Lifts: bottom station (OSM aerialways run bottom -> top). Runs: top/entry (pistes are drawn downhill).
    const c = geomCoords(f.geometry);
    if (f.geometry.type === "Point") return c[0];
    if (f.geometry.type === "Polygon") {
      const b = bboxOf(c);
      return [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
    }
    return c[0];
  }
  const inBbox = (lng, lat, b, pad = 0) => lng >= b[0] - pad && lng <= b[2] + pad && lat >= b[1] - pad && lat <= b[3] + pad;
  function toDMS(deg, pos, neg) {
    const d = Math.abs(deg);
    const D = Math.floor(d);
    const M = Math.floor((d - D) * 60);
    const S = ((d - D - M / 60) * 3600).toFixed(1);
    return `${D}°${M}'${S}"${deg >= 0 ? pos : neg}`;
  }

  // Sunrise / sunset (SunCalc algorithm)
  function sunTimes(date, lat, lng) {
    const rad = Math.PI / 180, dayMs = 86400000, J1970 = 2440588, J2000 = 2451545;
    const d = date.valueOf() / dayMs - 0.5 + J1970 - J2000;
    const lw = rad * -lng, phi = rad * lat;
    const n = Math.round(d - 0.0009 - lw / (2 * Math.PI));
    const ds = 0.0009 + lw / (2 * Math.PI) + n;
    const M = rad * (357.5291 + 0.98560028 * ds);
    const C = rad * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
    const L = M + C + rad * 102.9372 + Math.PI;
    const dec = Math.asin(Math.sin(L) * Math.sin(rad * 23.4397));
    const Jtransit = J2000 + ds + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L);
    const w = Math.acos((Math.sin(rad * -0.833) - Math.sin(phi) * Math.sin(dec)) / (Math.cos(phi) * Math.cos(dec)));
    const a = 0.0009 + (w + lw) / (2 * Math.PI) + n;
    const Jset = J2000 + a + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L);
    const Jrise = Jtransit - (Jset - Jtransit);
    const fromJ = (j) => new Date((j + 0.5 - J1970) * dayMs);
    return { sunrise: fromJ(Jrise), sunset: fromJ(Jset) };
  }

  // Solar altitude & azimuth (degrees clockwise from North) for offline sun/aspect guidance
  function sunPosition(date, lat, lng) {
    const rad = Math.PI / 180, dayMs = 86400000, J1970 = 2440588, J2000 = 2451545;
    const d = date.valueOf() / dayMs - 0.5 + J1970 - J2000;
    const lw = rad * -lng, phi = rad * lat, e = rad * 23.4397;
    const M = rad * (357.5291 + 0.98560028 * d);
    const C = rad * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
    const L = M + C + rad * 102.9372 + Math.PI;
    const dec = Math.asin(Math.sin(e) * Math.sin(L));
    const ra = Math.atan2(Math.sin(L) * Math.cos(e), Math.cos(L));
    const H = rad * (280.16 + 360.9856235 * d) - lw - ra;
    const alt = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H));
    const azFromSouth = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi));
    return { altitudeDeg: (alt * 180) / Math.PI, azimuthDeg: ((azFromSouth * 180) / Math.PI + 180 + 360) % 360 };
  }

  // ---------------------------------------------------------------- UI helpers
  let toastTimer = null;
  function toast(msg, ms = 2600) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add("hidden"), ms);
  }

  function currentResort() { return state.resortById[state.resortId]; }

  function resortAt(lng, lat) {
    return state.resorts.find((r) => inBbox(lng, lat, r.bbox, 0.005)) || null;
  }

  function originPoint() {
    if (state.pos && Date.now() - state.pos.t < 120000) return { lng: state.pos.lng, lat: state.pos.lat, label: "我的位置" };
    const c = map.getCenter();
    return { lng: c.lng, lat: c.lat, label: "地图中心（开启 GPS 后按你的位置排序）" };
  }

  // ---------------------------------------------------------------- theme
  const mqDark = window.matchMedia("(prefers-color-scheme: dark)");
  const resolvedTheme = () => (settings.theme === "auto" ? (mqDark.matches ? "dark" : "light") : settings.theme);

  const PAL = {
    light: {
      bg: "#edf2f7", casing: "#ffffff", halo: "#ffffff", easy: "#16a34a", inter: "#2563eb", adv: "#111827", exp: "#991b1b",
      expDash: "#111827", unk: "#64748b", lift: "#dc2626", liftCasing: "#ffffff", liftText: "#b91c1c", poiText: "#0f2744",
      lEasy: "#14532d", lInter: "#1e3a8a", lAdv: "#0f172a", lExp: "#7f1d1d", lUnk: "#334155",
      area: 0.3, topoOpacity: 0.5, topoBright: 1, track: "#e11d48", target: "#f59e0b", pinText: "#0f172a"
    },
    dark: {
      bg: "#0b1220", casing: "#020617", halo: "#020617", easy: "#22c55e", inter: "#3b82f6", adv: "#e2e8f0", exp: "#f87171",
      expDash: "#0b1220", unk: "#94a3b8", lift: "#f87171", liftCasing: "#020617", liftText: "#fca5a5", poiText: "#e2e8f0",
      lEasy: "#86efac", lInter: "#93c5fd", lAdv: "#f8fafc", lExp: "#fca5a5", lUnk: "#cbd5e1",
      area: 0.16, topoOpacity: 0.55, topoBright: 0.5, track: "#fb7185", target: "#fbbf24", pinText: "#f8fafc"
    }
  };
  const diffExpr = (e, i, a, x, u) => ["match", ["get", "difficulty"], ["novice", "easy"], e, "intermediate", i, "advanced", a, "expert", x, u];

  // ---- in-line direction triangles (stay strictly inside the run/lift line width so they never overlap adjacent runs)
  const runTriExpr = (t) =>
    t === "dark"
      ? ["case", ["==", ["get", "difficulty"], "advanced"], "tri-dark", "tri-white"]
      : "tri-white";

  function makeCanvas(w, h, draw) {
    const pr = 2;
    const c = document.createElement("canvas");
    c.width = w * pr;
    c.height = h * pr;
    const g = c.getContext("2d");
    g.scale(pr, pr);
    draw(g, w, h);
    return { image: g.getImageData(0, 0, c.width, c.height), pixelRatio: pr };
  }

  function addImg(id, w, h, draw) {
    if (map.hasImage(id)) return;
    const { image, pixelRatio } = makeCanvas(w, h, draw);
    map.addImage(id, image, { pixelRatio });
  }

  function drawRoundedRect(g, x, y, w, h, r) {
    g.beginPath();
    g.moveTo(x + r, y);
    g.arcTo(x + w, y, x + w, y + h, r);
    g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r);
    g.arcTo(x, y, x + w, y, r);
    g.closePath();
  }

  function drawForkKnife(g, cx, cy, s, color) {
    g.strokeStyle = color;
    g.fillStyle = color;
    g.lineCap = "round";
    g.lineWidth = 1.5 * s;
    // Fork (left)
    const fx = cx - 3 * s;
    g.beginPath();
    g.moveTo(fx, cy - 4.5 * s); g.lineTo(fx, cy + 5 * s);
    g.moveTo(fx - 1.8 * s, cy - 4.5 * s); g.lineTo(fx - 1.8 * s, cy - 1 * s);
    g.moveTo(fx + 1.8 * s, cy - 4.5 * s); g.lineTo(fx + 1.8 * s, cy - 1 * s);
    g.moveTo(fx - 1.8 * s, cy - 1 * s); g.lineTo(fx + 1.8 * s, cy - 1 * s);
    g.stroke();
    // Knife (right)
    const kx = cx + 3.2 * s;
    g.beginPath();
    g.moveTo(kx, cy - 4.8 * s); g.lineTo(kx, cy + 5 * s);
    g.stroke();
    g.beginPath();
    g.moveTo(kx, cy - 4.8 * s);
    g.quadraticCurveTo(kx + 2.4 * s, cy - 2 * s, kx, cy + 0.6 * s);
    g.closePath();
    g.fill();
  }

  function addMapImages() {
    // 1. Compact in-line direction triangles (10x8 logical px; triangle height 5px fits inside line width)
    const drawTri = (fill, stroke) => (g) => {
      g.beginPath();
      g.moveTo(2.1, 1.5);
      g.lineTo(8.1, 4.0);
      g.lineTo(2.1, 6.5);
      g.closePath();
      if (stroke) {
        g.strokeStyle = stroke;
        g.lineWidth = 1.3;
        g.lineJoin = "round";
        g.stroke();
      }
      g.fillStyle = fill;
      g.fill();
    };
    addImg("tri-white", 10, 8, drawTri("#ffffff", null));
    addImg("tri-dark", 10, 8, drawTri("#0b1220", null));
    addImg("tri-lift-light", 10, 8, drawTri("#ffffff", "#dc2626"));
    addImg("tri-lift-dark", 10, 8, drawTri("#ffffff", "#ef4444"));

    // 2. Zoomed-in POI & Lift Base badges (24x24 logical px)
    const circleBadge = (bg, border, drawGlyph) => (g) => {
      g.beginPath();
      g.arc(12, 12, 9.8, 0, Math.PI * 2);
      g.fillStyle = bg;
      g.fill();
      g.lineWidth = 2.0;
      g.strokeStyle = border;
      g.stroke();
      drawGlyph(g);
    };
    const squareBadge = (bg, border, drawGlyph) => (g) => {
      drawRoundedRect(g, 2.4, 2.4, 19.2, 19.2, 5.2);
      g.fillStyle = bg;
      g.fill();
      g.lineWidth = 2.0;
      g.strokeStyle = border;
      g.stroke();
      drawGlyph(g);
    };

    // Lodge / Restaurant: warm orange circle + white fork & knife
    addImg("poi-lodge", 24, 24, circleBadge(POI_COLORS.lodge, "#ffffff", (g) => drawForkKnife(g, 12, 12.2, 1.0, "#ffffff")));

    // Toilets: sky-cyan rounded square + crisp white WC
    addImg("poi-toilets", 24, 24, squareBadge(POI_COLORS.toilets, "#ffffff", (g) => {
      g.fillStyle = "#ffffff";
      g.font = "800 9.5px -apple-system, BlinkMacSystemFont, sans-serif";
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText("WC", 12, 12.6);
    }));

    // Parking: deep violet rounded square + bold white P
    addImg("poi-parking", 24, 24, squareBadge(POI_COLORS.parking, "#ffffff", (g) => {
      g.fillStyle = "#ffffff";
      g.font = "900 12.5px -apple-system, BlinkMacSystemFont, sans-serif";
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText("P", 12.3, 12.7);
    }));

    // Peak: warm stone circle + crisp white mountain peak
    addImg("poi-peak", 24, 24, circleBadge(POI_COLORS.peak, "#ffffff", (g) => {
      g.fillStyle = "#ffffff";
      g.beginPath();
      g.moveTo(5.5, 16.5);
      g.lineTo(11.4, 6.8);
      g.lineTo(14.5, 12.2);
      g.lineTo(16.2, 10.2);
      g.lineTo(18.8, 16.5);
      g.closePath();
      g.fill();
    }));

    // Viewpoint / Info: teal circle + white eye/view icon
    addImg("poi-viewpoint", 24, 24, circleBadge(POI_COLORS.viewpoint, "#ffffff", (g) => {
      g.strokeStyle = "#ffffff";
      g.lineWidth = 1.7;
      g.beginPath();
      g.moveTo(5.8, 12);
      g.quadraticCurveTo(12, 6.4, 18.2, 12);
      g.quadraticCurveTo(12, 17.6, 5.8, 12);
      g.stroke();
      g.fillStyle = "#ffffff";
      g.beginPath();
      g.arc(12, 12, 2.4, 0, Math.PI * 2);
      g.fill();
    }));

    // Ski Patrol: white circle + red ring + bold red medical cross (distinct from red lift base!)
    addImg("poi-patrol", 24, 24, circleBadge("#ffffff", "#dc2626", (g) => {
      g.fillStyle = "#dc2626";
      g.fillRect(10.1, 6.4, 3.8, 11.2);
      g.fillRect(6.4, 10.1, 11.2, 3.8);
    }));

    // AED: white circle + red ring + red heart with white lightning bolt
    addImg("poi-aed", 24, 24, circleBadge("#ffffff", "#dc2626", (g) => {
      g.fillStyle = "#dc2626";
      g.beginPath();
      g.moveTo(12, 17.5);
      g.bezierCurveTo(6.2, 13.6, 6.2, 8.2, 9.5, 8.2);
      g.bezierCurveTo(11, 8.2, 11.8, 9.2, 12, 10.1);
      g.bezierCurveTo(12.2, 9.2, 13, 8.2, 14.5, 8.2);
      g.bezierCurveTo(17.8, 8.2, 17.8, 13.6, 12, 17.5);
      g.fill();
      g.fillStyle = "#ffffff";
      g.fillRect(11.1, 10.3, 1.8, 4.4);
      g.fillRect(9.8, 11.6, 4.4, 1.8);
    }));

    // Lift Base: crimson rounded square + white gondola cabin suspended from diagonal cable
    const drawLiftBadge = (bg) => squareBadge(bg, "#ffffff", (g) => {
      g.strokeStyle = "#ffffff";
      g.lineWidth = 1.6;
      g.lineCap = "round";
      // Cable & hanger
      g.beginPath();
      g.moveTo(6, 7.6); g.lineTo(18, 5.6);
      g.moveTo(12, 6.6); g.lineTo(12, 9.8);
      g.stroke();
      // Cabin body
      drawRoundedRect(g, 7.2, 9.8, 9.6, 7.6, 2.2);
      g.fillStyle = "#ffffff";
      g.fill();
      // Window cutout
      g.fillStyle = bg;
      g.fillRect(8.6, 11.1, 3.0, 2.7);
      g.fillRect(12.4, 11.1, 3.0, 2.7);
    });
    addImg("poi-lift-light", 24, 24, drawLiftBadge("#dc2626"));
    addImg("poi-lift-dark", 24, 24, drawLiftBadge("#ef4444"));

    // 3. User Teardrop Pins (28x36 logical px, anchored at bottom tip — unmistakable vs circular/square OSM POIs)
    const drawPin = (bg, drawGlyph) => (g) => {
      // Soft ground shadow
      g.fillStyle = "rgba(15, 23, 42, 0.25)";
      g.beginPath();
      g.ellipse(14, 33.8, 5.5, 2.0, 0, 0, Math.PI * 2);
      g.fill();
      // Teardrop body
      g.beginPath();
      g.moveTo(14, 33.2);
      g.bezierCurveTo(14, 33.2, 3.4, 21.0, 3.4, 13.0);
      g.arc(14, 13.0, 10.6, Math.PI, 0, false);
      g.bezierCurveTo(24.6, 21.0, 14, 33.2, 14, 33.2);
      g.closePath();
      g.fillStyle = bg;
      g.fill();
      g.lineWidth = 2.2;
      g.strokeStyle = "#ffffff";
      g.stroke();
      drawGlyph(g);
    };

    // Meet pin (magenta + flag)
    addImg("pin-meet", 28, 36, drawPin(PIN_TYPES.meet.color, (g) => {
      g.strokeStyle = "#ffffff";
      g.fillStyle = "#ffffff";
      g.lineWidth = 1.8;
      g.lineCap = "round";
      g.beginPath();
      g.moveTo(10.5, 18.2); g.lineTo(10.5, 7.8);
      g.stroke();
      g.beginPath();
      g.moveTo(10.5, 8.2); g.lineTo(19.2, 10.6); g.lineTo(10.5, 13.4);
      g.closePath();
      g.fill();
    }));

    // Parking pin (indigo + bold P)
    addImg("pin-parking", 28, 36, drawPin(PIN_TYPES.parking.color, (g) => {
      g.fillStyle = "#ffffff";
      g.font = "900 13px -apple-system, BlinkMacSystemFont, sans-serif";
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText("P", 14.3, 13.5);
    }));

    // Food pin (bronze-gold + fork & knife)
    addImg("pin-food", 28, 36, drawPin(PIN_TYPES.food.color, (g) => drawForkKnife(g, 14, 13.2, 0.95, "#ffffff")));

    // Custom pin (emerald-teal + 5-point star)
    addImg("pin-custom", 28, 36, drawPin(PIN_TYPES.custom.color, (g) => {
      g.fillStyle = "#ffffff";
      g.beginPath();
      for (let i = 0; i < 10; i++) {
        const a = (i * Math.PI) / 5 - Math.PI / 2;
        const r = i % 2 === 0 ? 5.6 : 2.5;
        const x = 14 + Math.cos(a) * r;
        const y = 13.2 + Math.sin(a) * r;
        i === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
      }
      g.closePath();
      g.fill();
    }));
  }

  function diffFilterExpr(selected = settings.diffFilter) {
    const arr = Array.isArray(selected) ? selected : ALL_DIFFS;
    if (arr.length === ALL_DIFFS.length) return null;
    if (arr.length === 0) return ["==", ["get", "difficulty"], "__none__"];
    const allowed = [];
    if (arr.includes("green")) allowed.push("novice", "easy");
    if (arr.includes("blue")) allowed.push("intermediate");
    if (arr.includes("black")) allowed.push("advanced");
    if (arr.includes("double-black")) allowed.push("expert");
    return ["in", ["get", "difficulty"], ["literal", allowed]];
  }

  function allowedDifficultiesSet() {
    const allowed = new Set();
    if (settings.diffFilter.includes("green")) { allowed.add("novice"); allowed.add("easy"); }
    if (settings.diffFilter.includes("blue")) allowed.add("intermediate");
    if (settings.diffFilter.includes("black")) allowed.add("advanced");
    if (settings.diffFilter.includes("double-black")) allowed.add("expert");
    if (settings.diffFilter.length === ALL_DIFFS.length) allowed.add("unknown");
    return allowed;
  }

  function updateSteepLabels(b1) {
    const src = map?.getSource("steepLabels");
    if (!src) return;
    if (!settings.slope || !state.steep.length) {
      src.setData({ type: "FeatureCollection", features: [] });
      return;
    }
    const allowed = allowedDifficultiesSet();
    const candidates = [];
    for (const f of state.steep) {
      const deg = f.properties?.deg;
      const diff = f.properties?.difficulty || "unknown";
      if (deg == null || deg < b1 || !allowed.has(diff)) continue;
      const coords = f.geometry?.coordinates;
      if (!coords || coords.length < 2) continue;
      const mid = coords[Math.floor(coords.length / 2)];
      const prev = coords[Math.max(0, Math.floor(coords.length / 2) - 1)];
      const lng = coords.length === 2 ? (prev[0] + mid[0]) / 2 : mid[0];
      const lat = coords.length === 2 ? (prev[1] + mid[1]) / 2 : mid[1];
      candidates.push({ deg, diff, lng, lat });
    }
    // Steepest pitches first; collapse adjacent 2-deg sub-segments within 95 m into one peak label
    candidates.sort((a, b) => b.deg - a.deg);
    const picked = [];
    const r2 = 95 * 95;
    for (const c of candidates) {
      const kx = Math.cos(toRad(c.lat)) * 111320;
      const ky = 110540;
      let tooClose = false;
      for (const p of picked) {
        if (p.diff !== c.diff) continue;
        const dx = (c.lng - p.lng) * kx;
        const dy = (c.lat - p.lat) * ky;
        if (dx * dx + dy * dy < r2) { tooClose = true; break; }
      }
      if (!tooClose) picked.push(c);
    }
    src.setData({
      type: "FeatureCollection",
      features: picked.map((p) => ({
        type: "Feature",
        properties: { deg: p.deg, difficulty: p.diff },
        geometry: { type: "Point", coordinates: [p.lng, p.lat] }
      }))
    });
  }

  function applySlopeStyle() {
    if (!mapReady) return;
    const [t1, t2, t3] = normalizeSlopeRange(settings.slopeRange);
    const t = resolvedTheme();
    const d = diffFilterExpr();

    // 2-deg even bins: subtract 1 so odd thresholds like 15/25/35 align cleanly with straddling bins
    const b1 = t1 - 1;
    const b2 = Math.max(b1 + 1, t2 - 1);
    const b3 = Math.max(b2 + 1, t3 - 1);

    const steepCond = [">=", ["get", "deg"], b1];
    map.setFilter("steep-halo", d ? ["all", d, steepCond] : steepCond);
    map.setPaintProperty("steep-halo", "line-color", ["step", ["get", "deg"], "#facc15", b2, "#f97316", b3, "#dc2626"]);

    updateSteepLabels(b1);
    map.setPaintProperty("slope-labels", "text-color", t === "dark"
      ? ["step", ["get", "deg"], "#fde047", b2, "#fb923c", b3, "#f87171"]
      : ["step", ["get", "deg"], "#b45309", b2, "#c2410c", b3, "#b91c1c"]);
  }

  function applyOverlayToggles() {
    if (!mapReady) return;
    const vis = (on) => (on ? "visible" : "none");
    map.setLayoutProperty("run-arrows", "visibility", vis(settings.arrows));
    map.setLayoutProperty("lift-arrows", "visibility", vis(settings.arrows));
    map.setLayoutProperty("steep-halo", "visibility", vis(settings.slope));
    map.setLayoutProperty("slope-labels", "visibility", vis(settings.slope));
    if (map.getLayer("skied-glow")) map.setLayoutProperty("skied-glow", "visibility", vis(settings.showSkied));
    const [t1, t2, t3] = settings.slopeRange;
    $("leg-t1").textContent = `${t1}°`;
    $("leg-t2").textContent = `${t2}°`;
    $("leg-t3").textContent = `${t3}°`;
    $("slope-legend").classList.toggle("hidden", !settings.slope);
    applySlopeStyle();
  }

  $("slope-legend").addEventListener("click", () => {
    openSettingsDialog();
    $("slope-config").scrollIntoView({ behavior: "smooth", block: "center" });
  });
  $("ele-legend").addEventListener("click", () => {
    openSettingsDialog();
    $("set-relief").scrollIntoView({ behavior: "smooth", block: "center" });
  });

  function applyTheme() {
    const t = resolvedTheme();
    document.documentElement.dataset.theme = t;
    $("meta-theme-color").content = t === "dark" ? "#0b1220" : "#0f2744";
    if (!mapReady) return;
    const p = PAL[t];
    const set = (id, prop, val) => { if (map.getLayer(id)) map.setPaintProperty(id, prop, val); };
    set("bg", "background-color", p.bg);
    applyBasemapPaint();
    applyEleReliefPaint();
    set("runs-area", "fill-color", diffExpr(p.easy, p.inter, p.adv, p.exp, p.unk));
    set("runs-area", "fill-opacity", p.area);
    set("runs-casing", "line-color", p.casing);
    set("runs-line", "line-color", diffExpr(p.easy, p.inter, p.adv, p.exp, p.unk));
    set("runs-expert-dash", "line-color", p.expDash);
    set("lifts-casing", "line-color", p.liftCasing);
    set("lifts-line", "line-color", p.lift);
    set("lift-base-dot", "circle-color", p.lift);
    set("lift-base-dot", "circle-stroke-color", p.liftCasing);
    set("runs-labels", "text-color", diffExpr(p.lEasy, p.lInter, p.lAdv, p.lExp, p.lUnk));
    set("runs-labels", "text-halo-color", p.halo);
    set("lifts-labels", "text-color", p.liftText);
    set("lifts-labels", "text-halo-color", p.halo);
    set("pois-labels", "text-color", p.poiText);
    set("pois-labels", "text-halo-color", p.halo);
    set("pois-dot", "circle-stroke-color", ["match", ["get", "category"], ["patrol", "aed"], "#dc2626", p.casing]);
    set("pins-labels", "text-color", p.pinText);
    set("pins-labels", "text-halo-color", p.halo);
    set("track-line", "line-color", p.track);
    set("target-line", "line-color", p.target);
    set("slope-labels", "text-halo-color", p.halo);
    applySlopeStyle();
    if (map.getLayer("run-arrows")) {
      map.setLayoutProperty("run-arrows", "icon-image", runTriExpr(t));
      map.setLayoutProperty("lift-arrows", "icon-image", `tri-lift-${t}`);
    }
    if (map.getLayer("lift-base-icon")) {
      map.setLayoutProperty("lift-base-icon", "icon-image", `poi-lift-${t}`);
    }
  }
  mqDark.addEventListener("change", () => { if (settings.theme === "auto") applyTheme(); });

  // ---------------------------------------------------------------- map style
  function buildStyle() {
    const p = PAL.light;
    const glyphs = new URL("./vendor/glyphs/", location.href).href + "{fontstack}/{range}.pbf";
    const empty = () => ({ type: "geojson", data: { type: "FeatureCollection", features: [] } });
    const lineOnly = ["==", ["geometry-type"], "LineString"];
    return {
      version: 8,
      glyphs,
      sources: {
        runs: empty(), lifts: empty(), liftBases: empty(), pois: empty(), pins: empty(), steep: empty(), steepLabels: empty(),
        skied: empty(), routeRuns: empty(), routeLifts: empty(),
        track: empty(), target: empty(), accuracy: empty(), highlight: empty(), profileScrub: empty()
      },
      layers: [
        { id: "bg", type: "background", paint: { "background-color": p.bg } },
        { id: "runs-area", type: "fill", source: "runs", filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": diffExpr(p.easy, p.inter, p.adv, p.exp, p.unk), "fill-opacity": p.area } },
        { id: "accuracy-fill", type: "fill", source: "accuracy", paint: { "fill-color": "#2563eb", "fill-opacity": 0.13 } },
        { id: "accuracy-line", type: "line", source: "accuracy", paint: { "line-color": "#2563eb", "line-width": 1.2, "line-opacity": 0.45 } },
        { id: "runs-casing", type: "line", source: "runs", filter: lineOnly, layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": p.casing, "line-width": ["interpolate", ["linear"], ["zoom"], 11, 3.0, 13.5, 6.4, 15, 8.8, 17, 11.4], "line-opacity": 0.9 } },
        // Skied today emerald glow under run lines
        { id: "skied-glow", type: "line", source: "skied", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#10b981", "line-width": ["interpolate", ["linear"], ["zoom"], 11, 6, 15, 15, 17, 21], "line-opacity": 0.48 } },
        // Steep pitches: translucent halo under the run line (thresholds dynamically applied via applySlopeStyle)
        { id: "steep-halo", type: "line", source: "steep", layout: { "line-join": "round", "line-cap": "round", visibility: "none" }, paint: { "line-color": ["step", ["get", "deg"], "#facc15", 23, "#f97316", 29, "#dc2626"], "line-width": ["interpolate", ["linear"], ["zoom"], 11, 5, 15, 16, 17, 23], "line-opacity": 0.58 } },
        { id: "runs-line", type: "line", source: "runs", filter: lineOnly, layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": diffExpr(p.easy, p.inter, p.adv, p.exp, p.unk), "line-width": ["interpolate", ["linear"], ["zoom"], 11, 1.8, 13.5, 4.2, 15, 6.0, 17, 8.2] } },
        { id: "runs-expert-dash", type: "line", source: "runs", filter: ["all", lineOnly, ["==", ["get", "difficulty"], "expert"]], paint: { "line-color": p.expDash, "line-width": ["interpolate", ["linear"], ["zoom"], 11, 1.8, 13.5, 4.2, 15, 6.0, 17, 8.2], "line-dasharray": [2.2, 2.2] } },
        // Compact downhill triangles embedded strictly inside the run line width
        { id: "run-arrows", type: "symbol", source: "runs", minzoom: 13.2, filter: lineOnly, layout: { visibility: "none", "symbol-placement": "line", "symbol-spacing": ["interpolate", ["linear"], ["zoom"], 13.2, 55, 16, 95], "icon-image": runTriExpr("light"), "icon-size": ["interpolate", ["linear"], ["zoom"], 13.2, 0.52, 15, 0.78, 17, 1.05], "icon-rotation-alignment": "map", "icon-allow-overlap": true, "icon-ignore-placement": true } },
        { id: "highlight", type: "line", source: "highlight", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#f59e0b", "line-width": 10, "line-opacity": 0.78 } },
        { id: "track-line", type: "line", source: "track", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": p.track, "line-width": 3.5, "line-opacity": 0.9 } },
        { id: "lifts-casing", type: "line", source: "lifts", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": p.liftCasing, "line-width": ["interpolate", ["linear"], ["zoom"], 11, 3.8, 13.5, 6.4, 15, 8.4, 17, 10.4] } },
        { id: "lifts-line", type: "line", source: "lifts", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": p.lift, "line-width": ["interpolate", ["linear"], ["zoom"], 11, 2.2, 13.5, 4.2, 15, 5.6, 17, 7.2], "line-dasharray": [4, 1.5] } },
        { id: "lift-arrows", type: "symbol", source: "lifts", minzoom: 13, layout: { visibility: "none", "symbol-placement": "line", "symbol-spacing": ["interpolate", ["linear"], ["zoom"], 13, 75, 16, 110], "icon-image": "tri-lift-light", "icon-size": ["interpolate", ["linear"], ["zoom"], 13, 0.52, 15, 0.76, 17, 0.96], "icon-rotation-alignment": "map", "icon-allow-overlap": true, "icon-ignore-placement": true } },
        // Planned offline ski route (drawn above lifts so both cyan ski legs and purple lift legs stand out cleanly)
        { id: "route-runs-casing", type: "line", source: "routeRuns", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#ffffff", "line-width": 10.5, "line-opacity": 0.92 } },
        { id: "route-runs", type: "line", source: "routeRuns", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#06b6d4", "line-width": 6.2 } },
        { id: "route-lifts-casing", type: "line", source: "routeLifts", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#ffffff", "line-width": 9.5, "line-opacity": 0.9 } },
        { id: "route-lifts", type: "line", source: "routeLifts", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#9333ea", "line-width": 5.4, "line-dasharray": [3, 1.5] } },
        { id: "target-line", type: "line", source: "target", paint: { "line-color": p.target, "line-width": 3, "line-dasharray": [1.5, 1.5] } },
        // Lift bottom stations: compact dot when zoomed out, gondola icon badge when zoomed in (>= 13.8)
        { id: "lift-base-dot", type: "circle", source: "liftBases", minzoom: 12.2, maxzoom: 13.8, paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 12.2, 3.2, 13.8, 4.8], "circle-color": p.lift, "circle-stroke-color": p.liftCasing, "circle-stroke-width": 1.8 } },
        { id: "runs-labels", type: "symbol", source: "runs", minzoom: 13, filter: ["all", lineOnly, ["!=", ["get", "name"], ""]], layout: { "symbol-placement": "line", "text-field": ["get", "name"], "text-font": ["Noto Sans Regular"], "text-size": ["interpolate", ["linear"], ["zoom"], 13, 10.5, 16, 13], "text-max-angle": 35, "symbol-spacing": 240 }, paint: { "text-color": diffExpr(p.lEasy, p.lInter, p.lAdv, p.lExp, p.lUnk), "text-halo-color": p.halo, "text-halo-width": 2 } },
        { id: "slope-labels", type: "symbol", source: "steepLabels", minzoom: 14.0, layout: { visibility: "none", "text-field": ["concat", ["to-string", ["get", "deg"]], "°"], "text-font": ["Noto Sans Bold"], "text-size": ["interpolate", ["linear"], ["zoom"], 14, 10.5, 16, 12], "text-offset": [0, -0.85], "text-anchor": "bottom", "symbol-sort-key": ["-", 0, ["get", "deg"]], "text-padding": 14 }, paint: { "text-color": ["step", ["get", "deg"], "#b45309", 23, "#c2410c", 29, "#b91c1c"], "text-halo-color": p.halo, "text-halo-width": 2.2 } },
        { id: "lifts-labels", type: "symbol", source: "lifts", minzoom: 12, filter: ["!=", ["get", "label"], ""], layout: { "symbol-placement": "line", "text-field": ["get", "label"], "text-font": ["Noto Sans Bold"], "text-size": ["interpolate", ["linear"], ["zoom"], 12, 11, 15, 13.5], "symbol-spacing": 260 }, paint: { "text-color": p.liftText, "text-halo-color": p.halo, "text-halo-width": 2.2 } },
        // POIs & Lift Bases: distinct non-conflicting dots (z12.4-13.8), then crisp category icon badges (z >= 13.8, never culled by labels)
        { id: "pois-dot", type: "circle", source: "pois", minzoom: 12.4, maxzoom: 13.8, filter: ["!=", ["get", "category"], "lift_station"], paint: { "circle-radius": ["match", ["get", "category"], ["patrol", "aed"], 4.6, "peak", 4.4, 3.6], "circle-color": ["match", ["get", "category"], "peak", POI_COLORS.peak, "lodge", POI_COLORS.lodge, "patrol", POI_COLORS.patrol, "aed", POI_COLORS.aed, "toilets", POI_COLORS.toilets, "parking", POI_COLORS.parking, POI_COLORS.viewpoint], "circle-stroke-color": ["match", ["get", "category"], ["patrol", "aed"], "#dc2626", p.casing], "circle-stroke-width": ["match", ["get", "category"], ["patrol", "aed"], 2.3, 1.6] } },
        { id: "pois-icon", type: "symbol", source: "pois", minzoom: 13.8, filter: ["!=", ["get", "category"], "lift_station"], layout: { "symbol-sort-key": ["match", ["get", "category"], "patrol", 6, "aed", 6, "peak", 5, "toilets", 4, "parking", 3, "viewpoint", 2, 1], "icon-image": ["match", ["get", "category"], "peak", "poi-peak", "lodge", "poi-lodge", "patrol", "poi-patrol", "aed", "poi-aed", "toilets", "poi-toilets", "parking", "poi-parking", "poi-viewpoint"], "icon-size": ["interpolate", ["linear"], ["zoom"], 13.8, 0.7, 15.5, 0.92, 17, 1.06], "icon-allow-overlap": true, "icon-ignore-placement": true }, paint: {} },
        { id: "lift-base-icon", type: "symbol", source: "liftBases", minzoom: 13.8, layout: { "icon-image": "poi-lift-light", "icon-size": ["interpolate", ["linear"], ["zoom"], 13.8, 0.76, 16, 1.0], "icon-allow-overlap": true, "icon-ignore-placement": true } },
        { id: "pois-labels", type: "symbol", source: "pois", minzoom: 14.0, filter: ["all", ["!=", ["get", "name"], ""], ["!=", ["get", "category"], "lift_station"]], layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Bold"], "text-size": 11.2, "text-offset": [0, 1.35], "text-anchor": "top", "text-optional": true }, paint: { "text-color": p.poiText, "text-halo-color": p.halo, "text-halo-width": 2 } },
        // User pins: teardrop map pins with icons (always visible, never culled)
        { id: "pins-icon", type: "symbol", source: "pins", layout: { "icon-image": ["match", ["get", "type"], "meet", "pin-meet", "parking", "pin-parking", "food", "pin-food", "pin-custom"], "icon-anchor": "bottom", "icon-size": ["interpolate", ["linear"], ["zoom"], 11, 0.85, 15, 1.05], "icon-allow-overlap": true, "icon-ignore-placement": true } },
        { id: "pins-labels", type: "symbol", source: "pins", layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Bold"], "text-size": 12.5, "text-offset": [0, 0.35], "text-anchor": "top", "text-allow-overlap": true, "text-ignore-placement": true }, paint: { "text-color": p.pinText, "text-halo-color": p.halo, "text-halo-width": 2.4 } },
        // AllTrails-style live scrub dot along the selected run when dragging on its elevation profile
        { id: "profile-scrub-halo", type: "circle", source: "profileScrub", paint: { "circle-radius": 14, "circle-color": "#2563eb", "circle-opacity": 0.25 } },
        { id: "profile-scrub-dot", type: "circle", source: "profileScrub", paint: { "circle-radius": 6.5, "circle-color": ["coalesce", ["get", "color"], "#2563eb"], "circle-stroke-color": "#ffffff", "circle-stroke-width": 2.6 } }
      ]
    };
  }

  function updatePoiLabelField() {
    if (!mapReady) return;
    const key = imperial() ? "ele_ft" : "ele_m";
    const unit = imperial() ? " ft" : " m";
    map.setLayoutProperty("pois-labels", "text-field", [
      "case",
      ["all", ["==", ["get", "category"], "peak"], ["!=", ["get", key], null]],
      ["concat", ["get", "name"], " ", ["to-string", ["get", key]], unit],
      ["get", "name"]
    ]);
  }

  function applyPoiVisibility() {
    if (!mapReady) return;
    const v = settings.showPois ? "visible" : "none";
    ["pois-dot", "pois-icon", "pois-labels"].forEach((id) => {
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", v);
    });
  }

  let mountedBasemapKey = "";
  function applyBasemapPaint() {
    if (!mapReady || !map.getLayer("basemap-layer")) return;
    const bm = BASEMAPS[settings.basemap];
    if (!bm) return;
    const dark = resolvedTheme() === "dark";
    map.setPaintProperty("basemap-layer", "raster-opacity", dark ? bm.darkOpacity : bm.lightOpacity);
    map.setPaintProperty("basemap-layer", "raster-brightness-max", dark ? bm.darkBright : 1);
  }

  function applyBasemap() {
    if (!mapReady) return;
    const id = settings.basemap;
    const maxzoom = settings.tileQuality === "hd" ? 16 : 15;
    const key = id === "none" ? "none" : `${id}:${maxzoom}`;
    if (key === mountedBasemapKey) {
      applyBasemapPaint();
      return;
    }
    mountedBasemapKey = key;
    if (map.getLayer("basemap-layer")) map.removeLayer("basemap-layer");
    if (map.getSource("basemap-src")) map.removeSource("basemap-src");
    const bm = BASEMAPS[id];
    if (!bm) {
      applyEleReliefPaint();
      return;
    }
    map.addSource("basemap-src", { type: "raster", tiles: [bm.tileUrl], tileSize: 256, maxzoom });
    const beforeId = map.getLayer("ele-color-relief") ? "ele-color-relief" : map.getLayer("ele-hillshade") ? "ele-hillshade" : "runs-area";
    map.addLayer({ id: "basemap-layer", type: "raster", source: "basemap-src" }, beforeId);
    applyBasemapPaint();
    applyEleReliefPaint();
  }

  // Hypsometric elevation tinting + Swiss Igor hillshade (uses cached Terrarium DEM tiles; zero clash with green/blue/black/red trails)
  function eleReliefColorExpr(dark) {
    return dark
      ? ["interpolate", ["linear"], ["elevation"], 2150, "#090e1a", 2480, "#152036", 2780, "#24344d", 3050, "#394c68", 3300, "#556987", 3550, "#788ca8"]
      : ["interpolate", ["linear"], ["elevation"], 2150, "#556782", 2480, "#7d91ab", 2780, "#b3aba0", 3050, "#ded3be", 3300, "#f1f5f9", 3550, "#ffffff"];
  }

  function updateEleLegend() {
    const el = $("ele-legend");
    if (!el) return;
    el.classList.toggle("hidden", !settings.eleRelief);
    $("ele-leg-lo").textContent = imperial() ? "7.2k" : "2.2k";
    $("ele-leg-hi").textContent = imperial() ? "11.6k ft" : "3.5k m";
  }

  function applyEleReliefPaint() {
    if (!mapReady) return;
    const dark = resolvedTheme() === "dark";
    if (map.getLayer("ele-color-relief")) {
      const op = settings.basemap === "none" ? 0.88 : settings.basemap === "satellite" ? 0.36 : dark ? 0.62 : 0.56;
      map.setPaintProperty("ele-color-relief", "color-relief-color", eleReliefColorExpr(dark));
      map.setPaintProperty("ele-color-relief", "color-relief-opacity", op);
    }
    if (map.getLayer("ele-hillshade")) {
      map.setPaintProperty("ele-hillshade", "hillshade-exaggeration", dark ? 0.52 : 0.44);
      map.setPaintProperty("ele-hillshade", "hillshade-shadow-color", dark ? "#020617" : "#0f172a");
      map.setPaintProperty("ele-hillshade", "hillshade-highlight-color", dark ? "#94a3b8" : "#ffffff");
    }
  }

  function applyEleRelief() {
    updateEleLegend();
    if (!mapReady) return;
    if (settings.eleRelief) {
      if (!map.getSource("relief-dem")) {
        map.addSource("relief-dem", {
          type: "raster-dem",
          tiles: [DEM_TILE_URL],
          tileSize: 256,
          encoding: "terrarium",
          maxzoom: DEM_MAX_Z
        });
      }
      const dark = resolvedTheme() === "dark";
      const op = settings.basemap === "none" ? 0.88 : settings.basemap === "satellite" ? 0.36 : dark ? 0.62 : 0.56;
      if (!map.getLayer("ele-color-relief")) {
        map.addLayer({
          id: "ele-color-relief",
          type: "color-relief",
          source: "relief-dem",
          paint: {
            "color-relief-color": eleReliefColorExpr(dark),
            "color-relief-opacity": op
          }
        }, "runs-area");
      }
      if (!map.getLayer("ele-hillshade")) {
        map.addLayer({
          id: "ele-hillshade",
          type: "hillshade",
          source: "relief-dem",
          paint: {
            "hillshade-method": "igor",
            "hillshade-illumination-direction": 315,
            "hillshade-illumination-anchor": "map",
            "hillshade-exaggeration": dark ? 0.52 : 0.44,
            "hillshade-shadow-color": dark ? "#020617" : "#0f172a",
            "hillshade-highlight-color": dark ? "#94a3b8" : "#ffffff"
          }
        }, "runs-area");
      }
      applyEleReliefPaint();
    } else {
      try { if (map.getLayer("ele-hillshade")) map.removeLayer("ele-hillshade"); } catch { /* ignore */ }
      try { if (map.getLayer("ele-color-relief")) map.removeLayer("ele-color-relief"); } catch { /* ignore */ }
      try { if (map.getSource("relief-dem")) map.removeSource("relief-dem"); } catch { /* ignore */ }
    }
  }

  function syncTerrain3dUI() {
    const on = Boolean(state.terrain3d);
    const btn = $("terrain-3d-btn");
    if (btn) {
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-pressed", String(on));
    }
    const cb = $("set-terrain3d");
    if (cb) cb.checked = on;
  }

  let terrainBusy = false;
  let terrainApplied = false;
  let terrainCleanup = null;
  let syncingElev = false;

  function cancelTerrainPending() {
    if (terrainCleanup) {
      terrainCleanup();
      terrainCleanup = null;
    }
  }

  function ensureTerrainSource() {
    if (!map.getSource("terrain-dem")) {
      // Custom Terrarium unpack shifting 0 m to DEM_BASE_M (valley floor): preserves 100% of cached Terrarium tiles
      // while making exaggeration scale mountain vertical drop instead of the 2,400 m Colorado plateau.
      map.addSource("terrain-dem", {
        type: "raster-dem",
        tiles: [DEM_TILE_URL],
        tileSize: 256,
        encoding: "custom",
        redFactor: 256,
        greenFactor: 1,
        blueFactor: 1 / 256,
        baseShift: 32768 + DEM_BASE_M,
        maxzoom: DEM_MAX_Z
      });
    }
  }

  function getTerrainElev(pt) {
    if (!mapReady || !pt) return null;
    const ev = map.queryTerrainElevation?.(pt);
    return typeof ev === "number" && Number.isFinite(ev) && ev > 5 ? ev : null;
  }

  function sync3dCenterElevation() {
    if (!mapReady || !state.terrain3d || terrainBusy || syncingElev || !map.getTerrain()) return false;
    // MapLibre v5.24.1 easeTo()/flyTo()/fitBounds() leave _elevationFreeze=true when freezeElevation is unset.
    if (!map.isMoving()) map._elevationFreeze = false;
    const ev = getTerrainElev(map.getCenter());
    if (ev == null) return false;
    const cur = map.getCenterElevation?.() || 0;
    if (Math.abs(cur - ev) > 30) {
      syncingElev = true;
      try {
        map.setCenterElevation?.(ev);
        map.triggerRepaint();
      } finally {
        syncingElev = false;
      }
      return true;
    }
    return false;
  }

  function finishTerrainStep(appliedState) {
    cancelTerrainPending();
    terrainApplied = appliedState;
    terrainBusy = false;
    // Reconcile if user toggled again while this transition was in flight (always in a clean macrotask)
    if (Boolean(state.terrain3d) !== terrainApplied) {
      setTimeout(() => applyTerrain3d(true), 30);
    }
  }

  function safeCenter(c, fallback) {
    if (c && Number.isFinite(c.lng) && Number.isFinite(c.lat)) return c;
    if (fallback && Number.isFinite(fallback.lng) && Number.isFinite(fallback.lat)) return fallback;
    const rc = currentResort()?.center || [-106.527, 39.6];
    return { lng: rc[0], lat: rc[1] };
  }

  function clearTerrainCleanly(keepCenter, keepZoom, keepBearing) {
    if (!mapReady) return;
    const r = currentResort();
    const c = safeCenter(keepCenter, map.getCenter());
    const z = Number.isFinite(keepZoom) ? keepZoom : map.getZoom();
    const b = Number.isFinite(keepBearing) ? keepBearing : map.getBearing();
    map._elevationFreeze = false;
    try { if (map.getTerrain()) map.setTerrain(null); } catch { /* ignore */ }
    // Free DEM GPU textures so iOS Safari stays well under its WebGL memory cap in 2D
    try { if (map.getSource("terrain-dem")) map.removeSource("terrain-dem"); } catch { /* ignore */ }
    map.touchPitch.disable();
    map.setMaxZoom(18);
    if (r) map.setMaxBounds(resortMaxBounds(r));
    map.jumpTo({ center: c, zoom: z, bearing: b, pitch: 0, elevation: 0 });
    map.setMaxPitch(0);
    map.triggerRepaint();
  }

  // Called if user grabs/drags/pinches the map mid-transition: yield immediately without snapping camera back
  function interruptTerrainByUser() {
    if (!terrainBusy) return;
    cancelTerrainPending();
    terrainBusy = false;
    map._elevationFreeze = false;
    if (state.terrain3d) {
      if (map.getTerrain()) {
        terrainApplied = true;
        map.setMaxZoom(14.6);
      } else {
        // User grabbed the map before setTerrain even mounted: abort cleanly back to 2D
        state.terrain3d = false;
        terrainApplied = false;
        syncTerrain3dUI();
        setTimeout(() => {
          if (!state.terrain3d && mapReady) clearTerrainCleanly(map.getCenter(), map.getZoom(), map.getBearing());
        }, 0);
      }
    } else {
      // User interrupted 3D->2D flatten: safely tear down terrain outside MapLibre's event stack at current pos
      setTimeout(() => {
        if (state.terrain3d || !mapReady) return;
        clearTerrainCleanly(map.getCenter(), map.getZoom(), map.getBearing());
        terrainApplied = false;
      }, 0);
    }
  }

  function applyTerrain3d(animatePitch = true) {
    syncTerrain3dUI();
    if (!mapReady) return;
    const want = Boolean(state.terrain3d);

    // Never tear down / recreate MapLibre WebGL terrain mid-transition: let the current step finish,
    // then finishTerrainStep() automatically reconciles to the latest state.terrain3d.
    if (terrainBusy) return;
    if (want === terrainApplied) return;

    terrainBusy = true;
    const anchor = safeCenter(map.getCenter());
    const anchorZoom = Number.isFinite(map.getZoom()) ? map.getZoom() : 13;
    const anchorBearing = Number.isFinite(map.getBearing()) ? map.getBearing() : 0;
    const r = currentResort();

    if (want) {
      ensureTerrainSource();
      // Relax maxBounds while pitched so 3D tilt at overview zoom never hits the bounds clamp wall
      if (r) map.setMaxBounds(resortMaxBounds(r));
      map.setMaxPitch(52);
      map.touchPitch.enable();

      // Defer setTerrain to a clean macrotask (never synchronously inside a DOM/render callback)
      const startTimer = setTimeout(() => {
        if (!mapReady) { terrainBusy = false; return; }
        if (!state.terrain3d) {
          clearTerrainCleanly(map.getCenter(), map.getZoom(), map.getBearing());
          finishTerrainStep(false);
          return;
        }
        if (!map.getTerrain()) {
          // Clear MapLibre v5.24.1 leaked _elevationFreeze so DEM arrival clamps elevation on the exact same frame (no 2nd-toggle jump)
          map._elevationFreeze = false;
          try { map.setTerrain({ source: "terrain-dem", exaggeration: settings.terrainExag }); } catch { /* ignore */ }
        }
        map.triggerRepaint();
        if (!animatePitch || map.getPitch() >= 38) {
          map.setMaxZoom(14.6);
          finishTerrainStep(true);
          sync3dCenterElevation();
          return;
        }
        let tilted = false;
        let waitTimer = null;
        let safetyTimer = null;
        const doTilt = () => {
          if (tilted) return;
          tilted = true;
          clearTimeout(waitTimer);
          map.off("sourcedata", onData);
          if (!state.terrain3d) {
            finishTerrainStep(true);
            return;
          }
          // Keep current bearing (no dizzying 180° spin) and tilt cleanly in place at safe mountain altitude
          const targetZoom = Math.min(anchorZoom, 13.8);
          const ev = getTerrainElev(anchor);
          map._elevationFreeze = false;
          // Lock elevation at pitch=0 before easeTo so MapLibre's cloned transform starts at true terrain elevation (zero jump)
          if (ev != null && Math.abs((map.getCenterElevation?.() || 0) - ev) > 1) {
            map.setCenterElevation?.(ev);
          }
          const onTiltEnd = () => {
            clearTimeout(safetyTimer);
            setTimeout(() => {
              if (state.terrain3d && mapReady) {
                map._elevationFreeze = false;
                map.setMaxZoom(14.6);
              }
              finishTerrainStep(true);
              sync3dCenterElevation();
            }, 0);
          };
          map.once("moveend", onTiltEnd);
          safetyTimer = setTimeout(onTiltEnd, 800);
          terrainCleanup = () => {
            clearTimeout(safetyTimer);
            map.off("moveend", onTiltEnd);
          };
          // freezeElevation:true prevents MapLibre's easeTo from overwriting transform.elevation with 0 and triggers _finalizeElevation() on end
          map.easeTo({ center: anchor, zoom: targetZoom, bearing: anchorBearing, pitch: 42, freezeElevation: true, duration: 480 });
        };
        const onData = (e) => {
          if (e.sourceId === "terrain-dem" && getTerrainElev(anchor) != null) setTimeout(doTilt, 16);
        };
        terrainCleanup = () => {
          tilted = true;
          clearTimeout(waitTimer);
          clearTimeout(safetyTimer);
          map.off("sourcedata", onData);
        };
        if (getTerrainElev(anchor) != null) {
          setTimeout(doTilt, 16);
        } else {
          map.on("sourcedata", onData);
          waitTimer = setTimeout(doTilt, 900);
        }
      }, 0);
      terrainCleanup = () => clearTimeout(startTimer);
    } else {
      const teardown2d = () => {
        setTimeout(() => {
          if (!mapReady) { terrainBusy = false; return; }
          clearTerrainCleanly(map.getCenter(), map.getZoom(), map.getBearing());
          finishTerrainStep(false);
        }, 0);
      };
      if (map.getPitch() > 1) {
        let safetyTimer = null;
        const onFlatEnd = () => {
          clearTimeout(safetyTimer);
          teardown2d();
        };
        map.once("moveend", onFlatEnd);
        safetyTimer = setTimeout(onFlatEnd, 600);
        terrainCleanup = () => {
          clearTimeout(safetyTimer);
          map.off("moveend", onFlatEnd);
        };
        map.easeTo({ center: anchor, zoom: anchorZoom, bearing: anchorBearing, pitch: 0, freezeElevation: true, duration: 320 });
      } else {
        teardown2d();
      }
    }
  }

  // ---------------------------------------------------------------- data
  async function loadData(init) {
    const getJson = (url, opts) => fetch(url, opts).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    state.meta = await getJson("./data/meta.json", init);

    const runs = [], lifts = [], pois = [], steep = [];
    await Promise.all(state.resorts.map(async (r) => {
      const [rr, ll, pp, ss] = await Promise.all([
        getJson(`./data/${r.id}_runs.geojson`, init),
        getJson(`./data/${r.id}_lifts.geojson`, init),
        getJson(`./data/${r.id}_pois.geojson`, init),
        getJson(`./data/${r.id}_steep.geojson`, init)
      ]);
      if (rr) runs.push(...rr.features);
      if (ll) lifts.push(...ll.features);
      if (pp) pois.push(...pp.features);
      if (ss) steep.push(...ss.features);
    }));

    state.byFid.clear();
    state.runsByKey.clear();
    state.routerGraphs = {};
    for (const k of Object.keys(resortBoundsCache)) delete resortBoundsCache[k];
    for (const f of [...runs, ...lifts, ...pois]) {
      f.bbox = bboxOf(geomCoords(f.geometry));
      state.byFid.set(f.properties.fid, f);
    }
    for (const f of runs) {
      const n = (f.properties.name || "").trim();
      if (n && f.geometry.type === "LineString") {
        const key = `${f.properties.resort}:${n.toLowerCase()}`;
        let arr = state.runsByKey.get(key);
        if (!arr) { arr = []; state.runsByKey.set(key, arr); }
        arr.push(f);
      }
    }
    for (const f of lifts) {
      const n = f.properties.name || "";
      f.properties.label = n.replace(/ Express Lift$/i, " Express").replace(/ Lift$/i, "");
    }
    state.runs = runs;
    state.lifts = lifts;
    state.pois = pois;
    state.steep = steep;

    const fc = (features) => ({ type: "FeatureCollection", features });
    // Strip bbox before handing to MapLibre (it expects GeoJSON bbox order, ours is fine but keep payload lean)
    const clean = (arr) => arr.map((f) => ({ type: "Feature", properties: f.properties, geometry: f.geometry }));
    map.getSource("runs").setData(fc(clean(runs)));
    map.getSource("lifts").setData(fc(clean(lifts)));
    map.getSource("pois").setData(fc(clean(pois)));
    map.getSource("steep").setData(fc(steep));
    map.getSource("liftBases").setData(fc(lifts.map((f) => ({
      type: "Feature",
      properties: { fid: f.properties.fid, name: f.properties.label, resort: f.properties.resort },
      geometry: { type: "Point", coordinates: f.geometry.coordinates[0] }
    }))));

    buildSearchIndex();
    updateResortStats();
    updateSkiedLayer();
    applySlopeStyle();
  }

  function runKey(f) {
    const n = (f?.properties?.name || "").trim();
    return n ? `${f.properties.resort}:${n.toLowerCase()}` : null;
  }

  function getRunGroup(f) {
    const k = runKey(f);
    if (k && state.runsByKey.has(k)) return state.runsByKey.get(k);
    return [f];
  }

  function groupAnchor(f, kind) {
    if (kind === "run") {
      const segs = getRunGroup(f);
      let topSeg = segs[0];
      for (const s of segs) {
        if ((s.properties.ele_top ?? -Infinity) > (topSeg.properties.ele_top ?? -Infinity)) topSeg = s;
      }
      return featureAnchor(topSeg);
    }
    return featureAnchor(f);
  }

  function featureElevation(f, kind) {
    if (!f?.properties) return null;
    const p = f.properties;
    if (kind === "pin") return p.ele ?? null;
    if (kind === "lift") return p.ele_bottom ?? p.ele_top ?? p.ele_m ?? null;
    if (kind === "run") {
      const segs = getRunGroup(f);
      let top = -Infinity;
      for (const s of segs) {
        if (s.properties?.ele_top != null && s.properties.ele_top > top) top = s.properties.ele_top;
      }
      if (top > -Infinity) return top;
      return p.ele_top ?? p.ele_bottom ?? p.ele_m ?? null;
    }
    return p.ele_m ?? null;
  }

  function groupBbox(segs) {
    let w = 180, s = 90, e = -180, n = -90;
    for (const f of segs) {
      const b = f.bbox || bboxOf(geomCoords(f.geometry));
      if (b[0] < w) w = b[0]; if (b[1] < s) s = b[1]; if (b[2] > e) e = b[2]; if (b[3] > n) n = b[3];
    }
    return [w, s, e, n];
  }

  function buildSearchIndex() {
    const seen = new Set();
    const idx = [];
    const add = (f, kind, sub, cls) => {
      const name = (f.properties.name || "").trim();
      if (!name) return;
      const key = `${f.properties.resort}:${kind}:${name.toLowerCase()}`;
      if (seen.has(key)) return;
      seen.add(key);
      idx.push({ name, kind, sub, cls, fid: f.properties.fid, resort: f.properties.resort });
    };
    for (const f of state.lifts) add(f, "lift", "🚡 " + (AERIALWAY[f.properties.aerialway] || "Lift").split(" ")[0], "lift");
    for (const f of state.runs) {
      const segs = getRunGroup(f);
      const groups = DIFF_GROUP_ORDER.filter((g) => segs.some((s) => diffGroupKey(s.properties?.difficulty) === g));
      if (groups.length > 1) {
        const syms = groups.map((g) => DIFF_GROUP_META[g].sym).join("/");
        const hardest = DIFF_GROUP_META[groups[groups.length - 1]];
        add(f, "run", `${syms} 混合`, hardest.cls);
      } else {
        const d = DIFF[f.properties.difficulty] || DIFF.unknown;
        add(f, "run", d.label.replace(/ (Novice|Easy)$/, ""), d.cls || "unknown");
      }
    }
    for (const f of state.pois) add(f, "poi", POI_CAT[f.properties.category] || f.properties.category, `cat-${f.properties.category}`);
    state.searchIndex = idx.sort((a, b) => a.name.localeCompare(b.name));
  }

  function updateResortStats() {
    const rid = state.resortId;
    const count = (arr) => arr.filter((f) => f.properties.resort === rid).length;
    $("stat-runs").textContent = count(state.runs);
    $("stat-lifts").textContent = count(state.lifts);
    $("stat-pois").textContent = count(state.pois);
    const m = state.meta && state.meta.resorts && state.meta.resorts[rid];
    $("data-updated").textContent = m
      ? `${currentResort().fullName} 雪道数据更新于 ${new Date(m.updated).toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" })}（OpenStreetMap）`
      : "雪道数据来自 OpenStreetMap";
  }

  // ---------------------------------------------------------------- resorts
  function renderResortSelect() {
    const sel = $("resort-select");
    sel.innerHTML = state.resorts.map((r) => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join("");
    sel.value = state.resortId;
    sel.addEventListener("change", () => switchResort(sel.value));
  }

  function renderZoneChips() {
    const r = currentResort();
    $("zone-chips").innerHTML = r.zones.map((z, i) => `<button class="chip zone" type="button" data-zone="${i}">${esc(z.name)}</button>`).join("");
  }

  $("zone-chips").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-zone]");
    if (!btn) return;
    const z = currentResort().zones[Number(btn.dataset.zone)];
    state.follow = false;
    updateGpsButton();
    flyToZone(z);
  });

  function resortMaxBounds(r) {
    const [w, s, e, n] = r.bbox;
    const dx = state.terrain3d ? 0.16 : 0.07;
    const dy = state.terrain3d ? 0.14 : 0.05;
    return [[w - dx, s - dy], [e + dx, n + dy]];
  }

  function switchResort(id, { fly = true, silent = false, center = null } = {}) {
    const r = state.resortById[id];
    if (!r) return;
    const changed = id !== state.resortId;
    state.resortId = id;
    store.set("resort", id);
    $("resort-select").value = id;
    if (changed && state.activeRoute && state.activeRoute.resortId !== id) clearSkiRoute();
    renderZoneChips();
    updateResortStats();
    updateSun();
    loadWeather(id, false);
    if (!mapReady) return;
    syncHudOffset();
    applyMapPadding(false);
    map.setMaxBounds(null);
    const done = () => map.setMaxBounds(resortMaxBounds(r));
    if (!center && state.runs.length) {
      const bounds = resortContentBounds(id);
      if (fly && changed) {
        map.once("moveend", done);
        map.fitBounds(bounds, { padding: 8, bearing: 0, duration: 900 });
      } else {
        map.fitBounds(bounds, { padding: 8, bearing: 0, duration: 0 });
        done();
      }
    } else {
      const cam = { center: center || r.center, zoom: center ? Math.max(map.getZoom(), 14.5) : r.zoom, bearing: 0 };
      if (fly && changed) {
        map.once("moveend", done);
        map.flyTo({ ...cam, duration: 1400 });
      } else {
        map.jumpTo(cam);
        done();
      }
    }
    if (changed && !silent) toast(`已切换到 ${r.fullName}`);
  }

  function updateSun() {
    const r = currentResort();
    if (!r) return;
    const now = new Date();
    const { sunrise, sunset } = sunTimes(now, r.center[1], r.center[0]);
    const f = (d) => d.toLocaleTimeString("en-US", { timeZone: r.timezone, hour: "numeric", minute: "2-digit" });
    const mt = mtHoursMinutes(now);
    $("sun-info").textContent = `🏔 雪场时间 ${mt.label} MT · ☀️ 日出 ${f(sunrise)} · 日落 ${f(sunset)}`;
    const link = $("status-link");
    if (link && r.statusUrl) {
      link.href = r.statusUrl;
      link.textContent = `🟢 ${r.name} 官方实时雪道/缆车状态 ↗`;
    }
  }

  function checkLastLiftReminder() {
    const banner = $("lastlift-banner");
    if (!settings.lastLiftAlert) { banner.classList.add("hidden"); return; }
    const today = mtDateStr();
    if (store.get("lastLiftDismissed", "") === today) { banner.classList.add("hidden"); return; }
    const mt = mtHoursMinutes();
    const [th, tm] = (settings.lastLiftTime || "15:00").split(":").map(Number);
    const targetMins = (th || 15) * 60 + (tm || 0);
    if (mt.mins >= targetMins - 15 && mt.mins <= 16 * 60 + 15) {
      const r = currentResort();
      $("lastlift-text").textContent = `⏰ 雪场 ${mt.label} MT · ${r ? r.lastLiftNote : "注意末班缆车收车时间"}`;
      banner.classList.remove("hidden");
    } else {
      banner.classList.add("hidden");
    }
  }
  $("lastlift-dismiss").addEventListener("click", () => {
    $("lastlift-banner").classList.add("hidden");
    store.set("lastLiftDismissed", mtDateStr());
  });
  $("lastlift-home").addEventListener("click", () => {
    const r = currentResort();
    if (!r || !r.zones.length) return;
    const baseZone = r.zones[0]; // Vail Village or BC Village
    const fromPt = freshPosInCurrentResort() ? [state.pos.lng, state.pos.lat] : [map.getCenter().lng, map.getCenter().lat];
    planSkiRoute({
      fromPt,
      fromLabel: freshPosInCurrentResort() ? "我的位置" : "当前视野",
      toPt: baseZone.center,
      toLabel: baseZone.name,
      resortId: r.id,
      maxRank: settings.routeRank || 2
    });
  });

  // ---------------------------------------------------------------- skied today
  function saveSkiedToday() {
    store.set("skied", { date: mtDateStr(), keys: [...state.skiedToday] });
  }
  function updateSkiedLayer() {
    if (!mapReady) return;
    const feats = [];
    for (const k of state.skiedToday) {
      const segs = state.runsByKey.get(k);
      if (segs) {
        for (const f of segs) feats.push({ type: "Feature", properties: { difficulty: f.properties.difficulty || "unknown" }, geometry: f.geometry });
      }
    }
    map.getSource("skied").setData({ type: "FeatureCollection", features: feats });
    map.setLayoutProperty("skied-glow", "visibility", settings.showSkied ? "visible" : "none");
    renderSkiedList();
  }
  function markRunSkied(f, toggle = false) {
    const k = runKey(f);
    if (!k) return false;
    if (toggle && state.skiedToday.has(k)) {
      state.skiedToday.delete(k);
      saveSkiedToday();
      updateSkiedLayer();
      return false;
    }
    if (!state.skiedToday.has(k)) {
      state.skiedToday.add(k);
      saveSkiedToday();
      updateSkiedLayer();
    }
    return true;
  }
  function renderSkiedList() {
    const elCount = $("skied-count");
    const elChips = $("skied-chips");
    if (!elCount || !elChips) return;
    const keys = [...state.skiedToday];
    elCount.textContent = `今日已滑 ${keys.length} 条雪道`;
    if (!keys.length) {
      elChips.innerHTML = `<span class="hint" style="margin:0;">开启 GPS 滑行会自动记录，也可点击任意雪道手动标记。</span>`;
      return;
    }
    elChips.innerHTML = keys.map((k) => {
      const segs = state.runsByKey.get(k);
      const first = segs && segs[0];
      if (!first) return "";
      const groups = DIFF_GROUP_ORDER.filter((g) => segs.some((s) => diffGroupKey(s.properties?.difficulty) === g));
      const sym = groups.length > 1
        ? groups.map((g) => DIFF_GROUP_META[g].sym).join("/")
        : (DIFF[first.properties.difficulty] || DIFF.unknown).sym;
      return `<button type="button" class="skied-chip" data-skied-fid="${esc(first.properties.fid)}">${sym} ${esc(first.properties.name)}</button>`;
    }).join("");
  }
  $("skied-chips").addEventListener("click", (e) => {
    const b = e.target.closest("[data-skied-fid]");
    if (!b) return;
    $("nearby-dialog").close();
    focusFeature(b.dataset.skiedFid, "run");
  });
  $("skied-clear").addEventListener("click", () => {
    if (!state.skiedToday.size) return;
    if (!confirm("清空今日已滑雪道记录？")) return;
    state.skiedToday.clear();
    saveSkiedToday();
    updateSkiedLayer();
    if (state.selected?.kind === "run") showFeature(state.selected.f, "run");
  });

  // ---------------------------------------------------------------- feature card
  function describeFeature(f, kind) {
    const p = f.properties || {};
    const out = { badgeCls: "", badge: "", badges: [], title: "", parts: [] };
    if (kind === "run") {
      const segs = getRunGroup(f);
      const d = DIFF[p.difficulty] || DIFF.unknown;
      out.badgeCls = d.cls;
      out.badge = d.label;
      out.title = p.name || "未命名雪道";

      // Aggregate all difficulty components across every segment of this named run
      const lenByGroup = new Map();
      for (const s of segs) {
        const g = diffGroupKey(s.properties?.difficulty);
        if (!g) continue;
        const slen = s.properties?.len_m ?? (s.geometry?.type === "LineString" ? lineLength(s.geometry.coordinates) : 0);
        lenByGroup.set(g, (lenByGroup.get(g) || 0) + slen);
      }
      const presentGroups = DIFF_GROUP_ORDER.filter((g) => lenByGroup.has(g));
      if (presentGroups.length > 1) {
        out.badges = presentGroups.map((g) => DIFF_GROUP_META[g]);
        const compStr = presentGroups.map((g) => `${DIFF_GROUP_META[g].label} ${fmtDist(lenByGroup.get(g))}`).join(" + ");
        out.parts.push(`混合难度：${compStr}`);
      } else {
        out.badges = [{ cls: d.cls, label: d.label }];
      }

      if (segs.length > 1) {
        let totalLen = 0, top = -Infinity, bot = Infinity, maxDeg = 0;
        for (const s of segs) {
          const sp = s.properties;
          totalLen += sp.len_m ?? (s.geometry.type === "LineString" ? lineLength(s.geometry.coordinates) : 0);
          if (sp.ele_top != null && sp.ele_top > top) top = sp.ele_top;
          if (sp.ele_bottom != null && sp.ele_bottom < bot) bot = sp.ele_bottom;
          if (sp.max_deg != null && sp.max_deg > maxDeg) maxDeg = sp.max_deg;
        }
        out.parts.push(`全长 ${fmtDist(totalLen)}（共 ${segs.length} 段）`);
        if (top > -Infinity && bot < Infinity) {
          const drop = Math.max(0, top - bot);
          out.parts.push(`总落差 ${fmtAlt(drop)}`);
          if (totalLen > 0) out.parts.push(`均坡 ${Math.round((Math.atan2(drop, totalLen) * 180) / Math.PI)}°`);
          if (maxDeg > 0) out.parts.push(`最陡 ${Math.round(maxDeg)}°${maxDeg >= settings.slopeRange[2] ? " ⚠️" : ""}`);
          out.parts.push(`${fmtAlt(top)} → ${fmtAlt(bot)}`);
        }
      } else {
        if (f.geometry.type === "LineString") out.parts.push(`长度 ${fmtDist(p.len_m ?? lineLength(f.geometry.coordinates))}`);
        if (p.drop_m != null) out.parts.push(`落差 ${fmtAlt(p.drop_m)}`);
        if (p.avg_deg != null) out.parts.push(`平均坡度 ${Math.round(p.avg_deg)}°`);
        if (p.max_deg != null) out.parts.push(`最陡 ${Math.round(p.max_deg)}°${p.max_deg >= settings.slopeRange[2] ? " ⚠️" : ""}`);
        if (p.ele_top != null) out.parts.push(`${fmtAlt(p.ele_top)} → ${fmtAlt(p.ele_bottom)}`);
      }
      if (p.grooming) out.parts.push(`压雪 ${p.grooming}`);
      if (p.gladed === "yes") out.parts.push("树林道 Glades");
      if (p.piste_type && p.piste_type !== "downhill") out.parts.push(p.piste_type);
    } else if (kind === "lift") {
      out.badgeCls = "lift";
      out.badge = "🚡 LIFT";
      out.badges = [{ cls: "lift", label: "🚡 LIFT" }];
      out.title = p.name || "未命名缆车";
      out.parts.push(AERIALWAY[p.aerialway] || p.aerialway);
      const len = lineLength(f.geometry.coordinates);
      out.parts.push(`长度 ${fmtDist(len)}`);
      if (p.rise_m != null) out.parts.push(`爬升 ${fmtAlt(p.rise_m)}（${fmtAlt(p.ele_bottom)} → ${fmtAlt(p.ele_top)}）`);
      if (p.occupancy) out.parts.push(`${p.occupancy} 人座`);
      if (p.bubble === "yes") out.parts.push("防风罩");
      if (p.heating === "yes") out.parts.push("座椅加热");
      if (p.duration) out.parts.push(`约 ${p.duration} 分钟`);
    } else if (kind === "pin") {
      const t = PIN_TYPES[p.type] || PIN_TYPES.custom;
      out.badgeCls = `pin-${p.type || "custom"}`;
      out.badge = `${t.emoji} ${t.label}`;
      out.badges = [{ cls: out.badgeCls, label: out.badge }];
      out.title = p.name;
      if (p.created) out.parts.push(`添加于 ${new Date(p.created).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}`);
      if (p.ele != null) out.parts.push(`海拔 ${fmtAlt(p.ele)}`);
    } else {
      out.badgeCls = `cat-${p.category || "viewpoint"}`;
      out.badge = POI_CAT[p.category] || p.category;
      out.badges = [{ cls: out.badgeCls, label: out.badge }];
      out.title = p.name || POI_CAT[p.category] || "地标";
      if (p.ele_m != null) out.parts.push(`海拔 ${fmtAlt(p.ele_m)}`);
    }
    return out;
  }

  function showFeature(f, kind) {
    state.selected = { f, kind };
    const d = describeFeature(f, kind);
    const badgesEl = $("feature-badges");
    badgesEl.innerHTML = d.badges.map((b) => `<span class="diff-pill ${esc(b.cls)}">${esc(b.label)}</span>`).join("");
    $("feature-title").textContent = d.title;

    const anchor = groupAnchor(f, kind);
    if (state.pos && anchor) {
      const dist = haversine(state.pos.lng, state.pos.lat, anchor[0], anchor[1]);
      const b = bearing(state.pos.lng, state.pos.lat, anchor[0], anchor[1]);
      const where = kind === "lift" ? "下站" : kind === "run" ? "入口" : "";
      d.parts.push(`距${where} ${fmtDist(dist)} ${ARROWS[dirIndex(b)]}${DIRS_CN[dirIndex(b)]}`);
    }
    if (f.properties.resort && f.properties.resort !== state.resortId) {
      d.parts.push(`位于 ${state.resortById[f.properties.resort]?.name}`);
    }
    $("feature-meta").textContent = d.parts.join(" · ");
    renderRunProfile(kind === "run" ? f : null);

    $("feature-goto").textContent = kind === "lift" ? "🧭 直线去下站" : kind === "run" ? "🧭 直线去入口" : "🧭 直线";
    $("feature-pin").textContent = kind === "pin" ? "📤 分享" : "📍 标记";
    $("feature-extra").classList.toggle("hidden", kind !== "pin");
    const rk = kind === "run" ? runKey(f) : null;
    const skBtn = $("feature-skied");
    skBtn.classList.toggle("hidden", !rk);
    if (rk) {
      const done = state.skiedToday.has(rk);
      skBtn.classList.toggle("skied-on", done);
      skBtn.textContent = done ? "✓ 今日已滑" : "✓ 标记已滑";
    }
    $("feature-card").classList.remove("hidden");
    document.documentElement.dataset.feature = "on";

    let hl = [];
    if (kind === "run") {
      hl = getRunGroup(f).filter((s) => s.geometry.type === "LineString").map((s) => ({ type: "Feature", properties: {}, geometry: s.geometry }));
    } else if (f.geometry.type === "LineString") {
      hl = [{ type: "Feature", properties: {}, geometry: f.geometry }];
    }
    map.getSource("highlight").setData({ type: "FeatureCollection", features: hl });
  }

  let activeProfile = null;

  function setProfileScrubPoint(lngLat, color) {
    if (!mapReady || !map.getSource("profileScrub")) return;
    if (!lngLat) {
      map.getSource("profileScrub").setData({ type: "FeatureCollection", features: [] });
      return;
    }
    map.getSource("profileScrub").setData({
      type: "FeatureCollection",
      features: [{ type: "Feature", properties: { color: color || "#2563eb" }, geometry: { type: "Point", coordinates: lngLat } }]
    });
  }

  function buildCoordLookup(segs) {
    const pieces = [];
    let offset = 0;
    for (const s of segs) {
      const coords = s.geometry?.type === "LineString" ? s.geometry.coordinates : null;
      if (!coords || coords.length < 2) continue;
      const cum = [0];
      for (let i = 1; i < coords.length; i++) {
        cum.push(cum[i - 1] + haversine(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]));
      }
      const geomLen = cum[cum.length - 1] || 1;
      const segLen = s.properties.len_m || geomLen;
      pieces.push({ start: offset, end: offset + segLen, segLen, coords, cum, geomLen });
      offset += segLen;
    }
    return (dist) => {
      if (!pieces.length) return null;
      const target = Math.max(0, Math.min(offset, dist));
      const p = pieces.find((x) => target <= x.end) || pieces[pieces.length - 1];
      const frac = p.segLen > 0 ? Math.max(0, Math.min(1, (target - p.start) / p.segLen)) : 0;
      const gDist = frac * p.geomLen;
      let i = 1;
      while (i < p.cum.length - 1 && p.cum[i] < gDist) i++;
      const d0 = p.cum[i - 1], d1 = p.cum[i];
      const t = d1 > d0 ? (gDist - d0) / (d1 - d0) : 0;
      const a = p.coords[i - 1], b = p.coords[i];
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    };
  }

  function scrubProfileTo(clientX) {
    const prof = activeProfile;
    if (!prof) return;
    const svg = $("feature-profile")?.querySelector("svg");
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    if (!rect.width) return;
    const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const d = frac * prof.totalLen;

    // Interpolate elevation & slope along prof.pts
    const pts = prof.pts;
    let i = 1;
    while (i < pts.length - 1 && pts[i].d < d) i++;
    const a = pts[i - 1], b = pts[i];
    const t = b.d > a.d ? (d - a.d) / (b.d - a.d) : 0;
    const ele = a.ele + (b.ele - a.ele) * t;
    const deg = t < 0.5 ? a.deg : b.deg;
    const diff = t < 0.5 ? a.diff : b.diff;
    const color = prof.slopeColor(deg, diff);
    const dSym = (DIFF[diff] || DIFF.unknown).sym;

    const x = prof.xOf(d).toFixed(1);
    const y = prof.yOf(ele).toFixed(1);
    const lineEl = $("prof-scrub-line");
    const dotEl = $("prof-scrub-dot");
    if (lineEl) {
      lineEl.setAttribute("x1", x);
      lineEl.setAttribute("x2", x);
      lineEl.classList.remove("hidden");
    }
    if (dotEl) {
      dotEl.setAttribute("cx", x);
      dotEl.setAttribute("cy", y);
      dotEl.setAttribute("fill", color);
      dotEl.classList.remove("hidden");
    }
    const readout = $("prof-center-label");
    if (readout) {
      readout.className = "prof-scrub-tag";
      readout.textContent = `📍 ${fmtDist(d)} · ${fmtAlt(ele)} · ${dSym ? dSym + " " : ""}${Math.round(deg)}°`;
    }
    const lngLat = prof.coordAt(d);
    if (lngLat) {
      setProfileScrubPoint(lngLat, color);
      if (mapReady && !map.getBounds().contains(lngLat)) {
        map.easeTo({ center: lngLat, duration: 180 });
      }
    }
  }

  (() => {
    const box = $("feature-profile");
    if (!box) return;
    let dragging = false;
    box.addEventListener("pointerdown", (e) => {
      if (!activeProfile) return;
      dragging = true;
      box.setPointerCapture?.(e.pointerId);
      scrubProfileTo(e.clientX);
    });
    box.addEventListener("pointermove", (e) => {
      if (!dragging || !activeProfile) return;
      scrubProfileTo(e.clientX);
    });
    const end = () => { dragging = false; };
    box.addEventListener("pointerup", end);
    box.addEventListener("pointercancel", end);
    // Prevent iOS Safari/PWA page scroll or map pan while scrubbing the elevation chart
    box.addEventListener("touchstart", (e) => {
      if (!activeProfile || e.touches.length !== 1) return;
      e.stopPropagation();
      scrubProfileTo(e.touches[0].clientX);
    }, { passive: true });
    box.addEventListener("touchmove", (e) => {
      if (!activeProfile || e.touches.length !== 1) return;
      e.preventDefault();
      e.stopPropagation();
      scrubProfileTo(e.touches[0].clientX);
    }, { passive: false });
  })();

  function renderRunProfile(f) {
    const box = $("feature-profile");
    activeProfile = null;
    setProfileScrubPoint(null);
    if (!box) return;
    if (!f) { box.classList.add("hidden"); box.innerHTML = ""; return; }
    const segs = getRunGroup(f).filter((s) => Array.isArray(s.properties?.prof) && s.properties.prof.length >= 2);
    if (!segs.length) { box.classList.add("hidden"); box.innerHTML = ""; return; }

    // Order multi-segment runs top -> bottom by ele_top so the stitched profile flows downhill
    segs.sort((a, b) => (b.properties.ele_top ?? -Infinity) - (a.properties.ele_top ?? -Infinity));
    const pts = [];
    let totalLen = 0;
    for (const s of segs) {
      const sp = s.properties;
      const segLen = sp.len_m || 100;
      const arr = sp.prof;
      for (let i = 0; i < arr.length; i++) {
        const d = totalLen + (segLen * i) / (arr.length - 1);
        if (pts.length && Math.abs(d - pts[pts.length - 1].d) < 5) continue;
        pts.push({ d, ele: arr[i][0], deg: arr[i][1], diff: sp.difficulty || "unknown" });
      }
      totalLen += segLen;
    }
    if (pts.length < 2) { box.classList.add("hidden"); box.innerHTML = ""; return; }

    const minE = Math.min(...pts.map((p) => p.ele));
    const maxE = Math.max(...pts.map((p) => p.ele));
    const spanE = Math.max(15, maxE - minE);
    const W = 320, H = 62, padT = 9, padB = 6, padX = 5;
    const xOf = (d) => padX + (d / Math.max(1, totalLen)) * (W - padX * 2);
    const yOf = (e) => padT + (1 - (e - minE) / spanE) * (H - padT - padB);

    const [t1, t2, t3] = normalizeSlopeRange(settings.slopeRange);
    const pal = PAL[resolvedTheme()];
    const diffColorOf = (df) => (df === "novice" || df === "easy" ? pal.easy : df === "intermediate" ? pal.inter : df === "advanced" ? pal.adv : df === "expert" ? pal.exp : pal.unk);
    const baseColor = diffColorOf(f.properties.difficulty);
    const slopeColor = (deg, df) => (deg >= t3 ? "#dc2626" : deg >= t2 ? "#f97316" : deg >= t1 ? "#eab308" : diffColorOf(df || f.properties.difficulty));

    let peak = pts[0];
    for (const p of pts) if (p.deg > peak.deg) peak = p;

    const polyPts = pts.map((p) => `${xOf(p.d).toFixed(1)},${yOf(p.ele).toFixed(1)}`).join(" ");
    const areaPath = `M ${xOf(pts[0].d).toFixed(1)} ${H} L ${polyPts.split(" ").join(" L ")} L ${xOf(pts[pts.length - 1].d).toFixed(1)} ${H} Z`;
    const lines = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const segDeg = Math.max(a.deg, b.deg);
      lines.push(`<line x1="${xOf(a.d).toFixed(1)}" y1="${yOf(a.ele).toFixed(1)}" x2="${xOf(b.d).toFixed(1)}" y2="${yOf(b.ele).toFixed(1)}" stroke="${slopeColor(segDeg, a.diff)}" stroke-width="3" stroke-linecap="round"/>`);
    }
    const px = xOf(peak.d).toFixed(1);
    const py = yOf(peak.ele).toFixed(1);
    const peakPct = Math.round((peak.d / Math.max(1, totalLen)) * 100);
    const peakWhere = peakPct <= 25 ? "前段" : peakPct >= 75 ? "后段" : "中段";

    box.innerHTML = `
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
        <path d="${areaPath}" fill="${baseColor}" fill-opacity="0.13"/>
        ${lines.join("")}
        <circle cx="${px}" cy="${py}" r="3.6" fill="${slopeColor(peak.deg, peak.diff)}" stroke="#fff" stroke-width="1.5"/>
        <line id="prof-scrub-line" class="hidden" x1="0" y1="2" x2="0" y2="${H}" stroke="#2563eb" stroke-width="1.5" stroke-dasharray="3,2"/>
        <circle id="prof-scrub-dot" class="hidden" cx="0" cy="0" r="5" fill="#2563eb" stroke="#fff" stroke-width="2"/>
      </svg>
      <div class="prof-meta-row">
        <span>入口 ${fmtAlt(pts[0].ele)}</span>
        <span id="prof-center-label" class="prof-peak-tag">最陡 ${peak.deg}°（${peakWhere}）· 拖动看位置</span>
        <span>出口 ${fmtAlt(pts[pts.length - 1].ele)}</span>
      </div>`;
    box.classList.remove("hidden");
    activeProfile = { pts, totalLen, xOf, yOf, slopeColor, coordAt: buildCoordLookup(segs) };
  }

  function hideFeature() {
    state.selected = null;
    activeProfile = null;
    setProfileScrubPoint(null);
    document.documentElement.dataset.feature = "off";
    $("feature-card").classList.add("hidden");
    const box = $("feature-profile");
    if (box) { box.classList.add("hidden"); box.innerHTML = ""; }
    if (mapReady) map.getSource("highlight").setData({ type: "FeatureCollection", features: [] });
  }

  $("feature-close").addEventListener("click", hideFeature);
  $("feature-route").addEventListener("click", () => {
    if (!state.selected) return;
    const { f, kind } = state.selected;
    const a = groupAnchor(f, kind);
    const d = describeFeature(f, kind);
    const rid = f.properties.resort || resortAt(a[0], a[1])?.id || state.resortId;
    const r = state.resortById[rid] || currentResort();
    const gpsOk = state.pos && Date.now() - state.pos.t < 120000 && resortAt(state.pos.lng, state.pos.lat)?.id === rid;
    const fromPt = gpsOk ? [state.pos.lng, state.pos.lat] : [map.getCenter().lng, map.getCenter().lat];
    const useBase = !gpsOk && !inBbox(fromPt[0], fromPt[1], r.bbox);
    planSkiRoute({
      fromPt: useBase ? r.zones[0].center : fromPt,
      fromLabel: gpsOk ? "我的位置" : useBase ? r.zones[0].name : "当前视野",
      toPt: a,
      toLabel: d.title,
      resortId: rid,
      maxRank: settings.routeRank || 2
    });
  });
  $("feature-skied").addEventListener("click", () => {
    if (!state.selected || state.selected.kind !== "run") return;
    const nowOn = markRunSkied(state.selected.f, true);
    showFeature(state.selected.f, "run");
    toast(nowOn ? `✅ 已标记今日滑过：${state.selected.f.properties.name}` : "已取消今日已滑标记");
  });
  $("feature-goto").addEventListener("click", () => {
    if (!state.selected) return;
    const { f, kind } = state.selected;
    const a = groupAnchor(f, kind);
    const d = describeFeature(f, kind);
    const ele = featureElevation(f, kind);
    setTarget({ name: d.title, lng: a[0], lat: a[1], ele, note: kind === "lift" ? "下站" : kind === "run" ? "入口" : "" });
  });
  $("feature-pin").addEventListener("click", () => {
    if (!state.selected) return;
    const { f, kind } = state.selected;
    if (kind === "pin") {
      const pin = state.pins.find((p) => p.id === f.properties.pid);
      if (pin) sharePin(pin);
      return;
    }
    const a = groupAnchor(f, kind);
    const title = describeFeature(f, kind).title;
    openPinDialog({ lng: a[0], lat: a[1], source: title, name: title, ele: featureElevation(f, kind) });
  });
  $("feature-extra").addEventListener("click", () => {
    if (state.selected?.kind === "pin") {
      deletePin(state.selected.f.properties.pid);
      hideFeature();
    }
  });

  // ---------------------------------------------------------------- multi-select difficulty filter
  function syncFilterUI() {
    const sel = settings.diffFilter;
    const allOn = sel.length === ALL_DIFFS.length;
    const btn = $("filter-btn");
    btn.classList.toggle("filtered", !allOn);
    const syms = {
      green: '<span class="sym-green">●</span>',
      blue: '<span class="sym-blue">■</span>',
      black: '<span class="sym-black">◆</span>',
      "double-black": '<span class="sym-dblack">◆◆</span>'
    };
    $("filter-btn-label").innerHTML = allOn
      ? "难度"
      : sel.length === 0
        ? "已隐藏"
        : sel.map((k) => syms[k]).join(" ");

    document.querySelectorAll('#filter-menu input[type="checkbox"]').forEach((cb) => {
      cb.checked = sel.includes(cb.value);
    });
    const key = sel.join(",");
    document.querySelectorAll(".fpreset[data-fpreset]").forEach((b) => {
      const target = b.dataset.fpreset === "all" ? ALL_DIFFS.join(",") : b.dataset.fpreset === "gb" ? "green,blue" : "black,double-black";
      b.classList.toggle("active", key === target);
    });
  }

  function closeFilterMenu() {
    $("filter-menu").classList.add("hidden");
    $("filter-btn").setAttribute("aria-expanded", "false");
  }

  function applyFilter(nextList) {
    if (Array.isArray(nextList)) {
      settings.diffFilter = ALL_DIFFS.filter((k) => nextList.includes(k));
      saveSettings();
    }
    syncFilterUI();
    if (!mapReady) return;
    const line = ["==", ["geometry-type"], "LineString"];
    const poly = ["==", ["geometry-type"], "Polygon"];
    const d = diffFilterExpr();
    const lf = d ? ["all", line, d] : line;
    map.setFilter("runs-casing", lf);
    map.setFilter("runs-line", lf);
    map.setFilter("runs-area", d ? ["all", poly, d] : poly);
    map.setFilter("runs-labels", ["all", lf, ["!=", ["get", "name"], ""]]);
    const showExpert = settings.diffFilter.includes("double-black");
    map.setFilter("runs-expert-dash", ["all", line, ["==", ["get", "difficulty"], showExpert ? "expert" : "__none__"]]);
    map.setFilter("run-arrows", lf);
    if (map.getLayer("skied-glow")) map.setFilter("skied-glow", d || null);
    applySlopeStyle();
  }

  $("filter-btn").addEventListener("click", (e) => {
    e.stopPropagation();
    const menu = $("filter-menu");
    const open = menu.classList.toggle("hidden") === false;
    $("filter-btn").setAttribute("aria-expanded", String(open));
    if (open) $("search-results").classList.add("hidden");
  });
  document.querySelectorAll('#filter-menu input[type="checkbox"]').forEach((cb) => {
    cb.addEventListener("change", () => {
      const checked = [...document.querySelectorAll('#filter-menu input[type="checkbox"]:checked')].map((i) => i.value);
      applyFilter(checked);
    });
  });
  document.querySelectorAll(".fpreset[data-fpreset]").forEach((b) => {
    b.addEventListener("click", () => {
      const p = b.dataset.fpreset;
      applyFilter(p === "all" ? ALL_DIFFS : p === "gb" ? ["green", "blue"] : ["black", "double-black"]);
    });
  });
  document.addEventListener("click", (e) => {
    const menu = $("filter-menu");
    if (!menu.classList.contains("hidden") && !menu.contains(e.target) && !e.target.closest("#filter-btn")) {
      closeFilterMenu();
    }
  });

  // ---------------------------------------------------------------- search
  function renderSearch(q) {
    const term = q.trim().toLowerCase();
    $("search-clear").classList.toggle("hidden", !term);
    const list = $("search-results");
    if (!term) { list.classList.add("hidden"); list.innerHTML = ""; return; }
    const cur = state.resortId;
    const matches = state.searchIndex
      .filter((it) => it.name.toLowerCase().includes(term))
      .sort((a, b) => (a.resort === cur ? 0 : 1) - (b.resort === cur ? 0 : 1) || (a.name.toLowerCase().startsWith(term) ? 0 : 1) - (b.name.toLowerCase().startsWith(term) ? 0 : 1))
      .slice(0, 20);
    if (!matches.length) {
      list.innerHTML = `<li><span class="search-item-sub">没有找到 “${esc(q)}”</span></li>`;
    } else {
      list.innerHTML = matches.map((m, i) => {
        const other = m.resort !== cur ? `<span class="search-item-resort">${esc(state.resortById[m.resort]?.name || "")}</span>` : "";
        return `<li data-i="${i}" role="option"><span class="search-item-name">${esc(m.name)}</span><span class="search-item-tags">${other}<span class="diff-pill ${esc(m.cls)}">${esc(m.sub)}</span></span></li>`;
      }).join("");
    }
    list.classList.remove("hidden");
    list.onclick = (e) => {
      const li = e.target.closest("li[data-i]");
      if (!li) return;
      const m = matches[Number(li.dataset.i)];
      list.classList.add("hidden");
      $("search-input").blur();
      focusFeature(m.fid, m.kind);
    };
  }

  function focusFeature(fid, kind) {
    const f = state.byFid.get(fid);
    if (!f) return;
    const a = groupAnchor(f, kind);
    state.follow = false;
    updateGpsButton();
    if (f.properties.resort !== state.resortId) {
      switchResort(f.properties.resort, { fly: false, silent: true, center: a });
    }
    if (kind === "run" && f.geometry.type === "LineString") {
      const b = groupBbox(getRunGroup(f));
      map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: { top: 20, bottom: 130, left: 20, right: 20 }, maxZoom: 16, duration: 700 });
    } else if (f.geometry.type === "LineString" && kind !== "lift") {
      const b = f.bbox;
      map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: { top: 20, bottom: 130, left: 20, right: 20 }, maxZoom: 16, duration: 700 });
    } else {
      map.flyTo({ center: a, zoom: Math.max(map.getZoom(), 15), duration: 700 });
    }
    showFeature(f, kind);
  }

  $("search-input").addEventListener("input", (e) => renderSearch(e.target.value));
  $("search-clear").addEventListener("click", () => { $("search-input").value = ""; renderSearch(""); });

  // ---------------------------------------------------------------- GPS
  function circlePolygon(lng, lat, r, steps = 48) {
    const coords = [];
    const dLat = r / 110540;
    const dLng = r / (111320 * Math.cos(toRad(lat)));
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * 2 * Math.PI;
      coords.push([lng + dLng * Math.cos(a), lat + dLat * Math.sin(a)]);
    }
    return { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [coords] } }] };
  }

  function ensureMarker(lng, lat) {
    if (!state.marker) {
      const el = document.createElement("div");
      el.className = "gps-marker-root";
      el.innerHTML = '<div class="gps-pulse"></div><div class="gps-cone"></div><div class="gps-dot"></div>';
      state.coneEl = el.querySelector(".gps-cone");
      state.marker = new maplibregl.Marker({ element: el, anchor: "center" }).setLngLat([lng, lat]).addTo(map);
    } else {
      state.marker.setLngLat([lng, lat]);
    }
  }

  // Google-Maps-style location button:
  //   off ──tap──▶ follow (north up) ──tap──▶ heading (map rotates with you) ──tap──▶ follow (north up) ...
  //   dragging the map ▶ free ("回到我"); tapping returns to whichever follow mode you were in.
  //   long-press ▶ stop GPS + compass entirely (battery saver).
  const GPS_ICONS = {
    off: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3" fill="currentColor"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M12 6a6 6 0 1 0 0 12 6 6 0 0 0 0-12z" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    heading: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5l7 18-7-4-7 4z" fill="currentColor"/></svg>'
  };
  const GPS_LABELS = { off: "定位", free: "回到我", follow: "正北", heading: "朝向" };

  function gpsMode() {
    if (state.watchId === null) return "off";
    if (!state.follow) return "free";
    return state.headingUp ? "heading" : "follow";
  }

  function updateGpsButton() {
    const btn = $("gps-btn");
    const mode = gpsMode();
    if (btn.dataset.mode === mode) return;
    btn.dataset.mode = mode;
    btn.classList.toggle("active", mode === "follow" || mode === "heading");
    btn.classList.toggle("free", mode === "free");
    btn.innerHTML = `${mode === "heading" ? GPS_ICONS.heading : GPS_ICONS.off}<span>${GPS_LABELS[mode]}</span>`;
    btn.setAttribute("aria-label", { off: "开启定位", free: "回到当前位置", follow: "跟随中（正北朝上），点击切换为方向跟随", heading: "方向跟随中，点击切换为正北朝上" }[mode]);
  }

  let gpsPausedForBg = false;
  let compassPausedForBg = false;
  let lastAccDraw = null;
  let lastWherePos = null;

  function startGps() {
    if (state.watchId !== null) return;
    if (!("geolocation" in navigator)) { toast("此设备不支持定位"); return; }
    gpsPausedForBg = false;
    $("val-acc").textContent = "搜星中...";
    $("val-gps-state").textContent = "高精度 GPS";
    state.watchId = navigator.geolocation.watchPosition(onPosition, onGpsError, { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
    updateGpsButton();
  }

  function stopGps() {
    if (state.watchId !== null) navigator.geolocation.clearWatch(state.watchId);
    state.watchId = null;
    gpsPausedForBg = false;
    compassPausedForBg = false;
    lastAccDraw = null;
    lastWherePos = null;
    state.follow = false;
    state.headingUp = false;
    stopCompass();
    $("val-gps-state").textContent = "GPS 已关闭";
    updateGpsButton();
  }

  let gpsLongPressed = false;
  $("gps-btn").addEventListener("click", async () => {
    if (gpsLongPressed) { gpsLongPressed = false; return; }
    const mode = gpsMode();
    if (mode === "off") {
      state.follow = true;
      state.headingUp = false;
      startGps();
      // Android/desktop need no permission prompt, so start the heading cone straight away
      if (typeof window.DeviceOrientationEvent?.requestPermission !== "function") ensureCompass();
    } else if (mode === "free") {
      state.follow = true;
      if (state.pos) centerOnPos(true);
    } else if (mode === "follow") {
      const ok = await ensureCompass();
      state.headingUp = true;
      if (!ok) toast("未开启指南针：滑行移动时会按行进方向旋转地图");
      const inPos = freshPosInCurrentResort();
      if (state.heading != null) map.easeTo({ bearing: state.heading, center: inPos ? lookAheadCenter(inPos, map.getZoom()) : undefined, duration: 400 });
    } else {
      state.headingUp = false;
      const inPos = freshPosInCurrentResort();
      map.easeTo({ bearing: 0, center: inPos ? lookAheadCenter(inPos, map.getZoom()) : undefined, duration: 400 });
    }
    updateGpsButton();
  });

  // long-press = turn location off
  (() => {
    const btn = $("gps-btn");
    let t = null;
    const cancel = () => { clearTimeout(t); t = null; };
    btn.addEventListener("pointerdown", () => {
      cancel();
      gpsLongPressed = false; // a long-press release may or may not emit a click; never let it swallow a later tap
      t = setTimeout(() => {
        t = null;
        if (state.watchId === null) return;
        gpsLongPressed = true;
        if (state.recording) { toast("正在记录滑行，GPS 保持开启"); return; }
        navigator.vibrate?.(25);
        stopGps();
        map.easeTo({ bearing: 0, duration: 300 });
        toast("📴 已关闭定位和指南针（点一下重新开启）");
      }, 700);
    });
    ["pointerup", "pointerleave", "pointercancel"].forEach((ev) => btn.addEventListener(ev, cancel));
    btn.addEventListener("contextmenu", (e) => e.preventDefault());
  })();

  function centerOnPos(fly) {
    const p = state.pos;
    if (!p) return;
    const r = resortAt(p.lng, p.lat);
    if (!r) {
      state.follow = false;
      updateGpsButton();
      if (fly || !state.outsideWarned) toast(`你当前不在雪场范围内 (${p.lat.toFixed(3)}, ${p.lng.toFixed(3)})`);
      state.outsideWarned = true;
      return;
    }
    if (r.id !== state.resortId) {
      switchResort(r.id, { fly: false, silent: true, center: [p.lng, p.lat] });
    }
    const zoom = fly ? Math.max(map.getZoom(), 14.8) : map.getZoom();
    const targetCenter = lookAheadCenter(p, zoom);
    const opts = { center: targetCenter };
    if (fly) opts.zoom = zoom;
    if (state.headingUp && state.heading != null) opts.bearing = state.heading;
    if (!fly) {
      // Stationary deadzone: avoid launching 500ms 60fps WebGL easeTo animations every second on GPS jitter
      const cur = map.getCenter();
      const distM = haversine(cur.lng, cur.lat, targetCenter[0], targetCenter[1]);
      const bearingDiff = opts.bearing != null ? Math.abs(((opts.bearing - map.getBearing() + 540) % 360) - 180) : 0;
      if (distM < 3 && bearingDiff < 3) return;
    }
    fly ? map.flyTo({ ...opts, duration: 700 }) : map.easeTo({ ...opts, duration: 500 });
  }

  // ---------------------------------------------------------------- quick zoom
  const QUICK_ZOOM = { mid: 14.2, close: 16.2 };
  const LOOK_AHEAD_MIN_ZOOM = 15.5;

  // At close zoom with a known heading, shift the view centre forward so you see what's ahead
  // (forks, upcoming turns) rather than what's behind you.
  function lookAheadCenter(p, zoom) {
    if (state.heading == null || zoom < LOOK_AHEAD_MIN_ZOOM) return [p.lng, p.lat];
    const metersPerPx = (78271.517 * Math.cos(toRad(p.lat))) / 2 ** zoom;
    const pad = map.getPadding();
    const visibleH = map.getContainer().clientHeight - pad.top - pad.bottom;
    const d = metersPerPx * visibleH * 0.25;
    const b = toRad(state.heading);
    return [p.lng + (d * Math.sin(b)) / (111320 * Math.cos(toRad(p.lat))), p.lat + (d * Math.cos(b)) / 110540];
  }

  let userMovedMap = false;
  let lastViewportH = 0;
  let lastAppH = 0;
  let lastHudBottom = 0;

  // iOS standalone PWA (black-translucent + viewport-fit=cover) has a WebKit bug where
  // 100% / 100vh / position:fixed stops short by env(safe-area-inset-top) (~47–62px).
  // Pin --app-h monotonically to the physical screen height (only changing on orientation change)
  // so it fills edge-to-edge without ever oscillating on resize events.
  function syncAppHeight() {
    const isIphone = /iPhone|iPod/.test(navigator.userAgent);
    if (!isIphone || !isStandalonePwa()) {
      if (lastAppH) {
        lastAppH = 0;
        document.documentElement.style.removeProperty("--app-h");
      }
      return;
    }
    const isPortrait = window.matchMedia("(orientation: portrait)").matches;
    const screenH = isPortrait
      ? Math.max(window.screen.height || 0, window.screen.width || 0)
      : Math.min(window.screen.height || 0, window.screen.width || 0);
    if (screenH > 0 && screenH !== lastAppH) {
      lastAppH = screenH;
      document.documentElement.style.setProperty("--app-h", `${screenH}px`);
    }
  }

  function syncHudOffset() {
    if (settings.cleanMode) return;
    const chipRow = $("chip-row");
    if (!chipRow) return;
    const rect = chipRow.getBoundingClientRect();
    const next = Math.ceil(rect.bottom + 10);
    if (rect.height > 0 && rect.bottom > 0 && next !== lastHudBottom) {
      lastHudBottom = next;
      document.documentElement.style.setProperty("--hud-bottom", `${next}px`);
    }
  }

  let lastBottomPad = 126;

  // Visible map area = screen minus the persistent overlays (search + chips on top, telemetry/guide at the bottom,
  // zoom buttons on the left, action buttons on the right). Transient things (search dropdown, banners,
  // the feature card) are deliberately ignored so the map doesn't jump around while you use them.
  function hudPadding() {
    const container = map?.getContainer();
    const h = container?.clientHeight || window.innerHeight;
    const w = container?.clientWidth || window.innerWidth;
    if (settings.cleanMode) {
      const top = ($("clean-exit-btn").getBoundingClientRect().bottom || 48) + 8;
      const guide = $("guide-bar");
      const bottom = !guide.classList.contains("hidden") ? h - guide.getBoundingClientRect().top + 10 : (settings.gloveMode ? 88 : 74);
      return { top: Math.min(top, h * 0.2), bottom: Math.min(bottom, h * 0.35), left: 16, right: settings.gloveMode ? 84 : 70 };
    }
    const top = $("chip-row").getBoundingClientRect().bottom + 10;
    const guide = $("guide-bar");
    const bottomEl = guide.classList.contains("hidden") ? document.querySelector(".telemetry-bar") : guide;
    const bottomRect = bottomEl.getBoundingClientRect();
    let bottom = lastBottomPad;
    if (bottomRect.height > 0) {
      bottom = h - bottomRect.top + 10;
      lastBottomPad = bottom;
    }
    const left = document.querySelector(".zoom-group").getBoundingClientRect().right + 6;
    const right = w - document.querySelector(".map-controls").getBoundingClientRect().left + 6;
    return {
      top: Math.max(0, Math.min(top, h * 0.35)),
      bottom: Math.max(0, Math.min(bottom, h * 0.4)),
      left: Math.max(0, Math.min(left, 92)),
      right: Math.max(0, Math.min(right, 92))
    };
  }

  let lastPadKey = "";
  function applyMapPadding(animate = true) {
    if (!mapReady) return;
    const pad = hudPadding();
    const key = JSON.stringify(pad);
    if (key === lastPadKey) return;
    lastPadKey = key;
    animate ? map.easeTo({ padding: pad, duration: 250 }) : map.setPadding(pad);
  }

  function syncViewport(refitIfUntouched = false) {
    if (window.scrollX || window.scrollY) window.scrollTo(0, 0);
    syncAppHeight();
    syncHudOffset();
    if (!map) return;
    map.resize();
    if (!mapReady) return;
    applyMapPadding(false);
    const h = map.getContainer().clientHeight || window.innerHeight;
    const heightChanged = lastViewportH > 0 && Math.abs(h - lastViewportH) > 16;
    lastViewportH = h;
    if (refitIfUntouched && heightChanged && !userMovedMap && !state.target && !state.follow && state.runs.length) {
      map.fitBounds(resortContentBounds(state.resortId), { padding: 8, bearing: 0, duration: 0 });
    }
  }

  // Fit a zone so its intended extent (designed as full-screen centre+zoom) fits inside the visible area.
  function flyToZone(z) {
    userMovedMap = true;
    const el = map.getContainer();
    const mpp = (78271.517 * Math.cos(toRad(z.center[1]))) / 2 ** z.zoom;
    const halfW = (el.clientWidth / 2) * mpp, halfH = (el.clientHeight / 2) * mpp;
    const dLng = halfW / (111320 * Math.cos(toRad(z.center[1]))), dLat = halfH / 110540;
    map.fitBounds([[z.center[0] - dLng, z.center[1] - dLat], [z.center[0] + dLng, z.center[1] + dLat]], {
      padding: 16, bearing: map.getBearing(), duration: 800
    });
  }

  const resortBoundsCache = {};
  function resortContentBounds(rid) {
    if (resortBoundsCache[rid]) return resortBoundsCache[rid];
    let w = 180, s = 90, e = -180, n = -90;
    for (const f of [...state.runs, ...state.lifts]) {
      if (f.properties.resort !== rid) continue;
      const b = f.bbox;
      if (b[0] < w) w = b[0]; if (b[1] < s) s = b[1]; if (b[2] > e) e = b[2]; if (b[3] > n) n = b[3];
    }
    if (w > e) { const r = state.resortById[rid]; [w, s, e, n] = r.bbox; }
    return (resortBoundsCache[rid] = [[w, s], [e, n]]);
  }

  function freshPosInCurrentResort() {
    const p = state.pos;
    if (!p || Date.now() - p.t > 120000) return null;
    const r = resortAt(p.lng, p.lat);
    return r && r.id === state.resortId ? p : null;
  }

  function quickZoom(level) {
    userMovedMap = true;
    if (level === "overview") {
      state.follow = false;
      updateGpsButton();
      map.fitBounds(resortContentBounds(state.resortId), { padding: 8, bearing: map.getBearing(), duration: 700 });
      return;
    }
    if (level === "close" && state.terrain3d) {
      // Ultra-close 200 ft fork view works best in flat 2D (3D caps at z=14.6 to stay above mountain peaks)
      cancelTerrainPending();
      state.terrain3d = false;
      syncTerrain3dUI();
      clearTerrainCleanly(map.getCenter(), map.getZoom(), map.getBearing());
      terrainApplied = false;
      terrainBusy = false;
    }
    const zoom = QUICK_ZOOM[level];
    const p = freshPosInCurrentResort();
    if (p) {
      state.follow = true;
      updateGpsButton();
      map.easeTo({ center: lookAheadCenter(p, zoom), zoom, duration: 650 });
    } else {
      map.easeTo({ zoom, duration: 550 });
      if (level === "close" && state.watchId === null) toast("开启 GPS 后，近景会跟随你并显示前方路线");
    }
  }

  function updateZoomButtons() {
    const z = map.getZoom();
    const level = z >= 15.4 ? "close" : z >= 13.5 ? "mid" : "overview";
    document.querySelectorAll(".zoom-group [data-zoom]").forEach((b) => b.classList.toggle("active", b.dataset.zoom === level));
  }

  document.querySelectorAll(".zoom-group [data-zoom]").forEach((b) => b.addEventListener("click", () => quickZoom(b.dataset.zoom)));

  function onPosition(position) {
    const c = position.coords;
    const p = {
      lng: c.longitude, lat: c.latitude, acc: c.accuracy,
      alt: typeof c.altitude === "number" ? c.altitude : null,
      altAcc: c.altitudeAccuracy, speed: typeof c.speed === "number" && c.speed >= 0 ? c.speed : null,
      heading: typeof c.heading === "number" && !Number.isNaN(c.heading) ? c.heading : null,
      t: position.timestamp || Date.now()
    };
    if (p.alt != null) state.altEma = state.altEma == null ? p.alt : state.altEma * 0.6 + p.alt * 0.4;
    p.altSmooth = state.altEma;
    state.pos = p;

    ensureMarker(p.lng, p.lat);
    const accR = Math.min(p.acc, 300);
    if (!lastAccDraw || haversine(lastAccDraw.lng, lastAccDraw.lat, p.lng, p.lat) >= 3 || Math.abs(accR - lastAccDraw.acc) >= 2) {
      lastAccDraw = { lng: p.lng, lat: p.lat, acc: accR };
      map.getSource("accuracy").setData(circlePolygon(p.lng, p.lat, accR, 32));
    }

    $("val-alt").textContent = fmtAlt(p.alt);
    $("val-alt-sub").textContent = p.alt == null ? "等待海拔" : fmtAltSecondary(p.alt);
    $("val-acc").textContent = `±${Math.round(p.acc)} m`;
    const r = resortAt(p.lng, p.lat);
    $("val-gps-state").textContent = r ? `在 ${r.name}` : "不在雪场内";
    $("val-speed").textContent = p.speed != null ? fmtSpeed(p.speed) : "--";

    if (!state.compass && p.heading != null && (p.speed || 0) > 0.8) {
      state.heading = p.heading;
      updateHeadingUI();
    }

    if (r && r.id !== state.resortId && settings.autoSwitch) {
      switchResort(r.id, { fly: false, silent: true, center: [p.lng, p.lat] });
      toast(`📍 检测到你在 ${r.fullName}，已自动切换`);
    }

    if (state.follow) centerOnPos(false);
    updateWhere();
    updateGuide();
    if (state.recording) addTrackPoint(p);
    if ($("sos-dialog").open) fillSos();
  }

  function onGpsError(err) {
    $("val-acc").textContent = "定位失败";
    $("val-gps-state").textContent = err.code === 1 ? "请允许定位权限" : err.code === 2 ? "暂无卫星信号" : "定位超时，重试中";
    if (err.code === 1) {
      state.follow = false;
      stopGps();
      toast("定位权限被拒绝：设置 → 隐私与安全性 → 定位服务 → Safari 网站");
    }
  }

  // Which run / lift am I on?
  function locateOnMountain(lng, lat) {
    let best = null;
    const pad = 0.0015;
    const check = (f, kind, limit) => {
      if (!inBbox(lng, lat, f.bbox, pad)) return;
      let d;
      if (f.geometry.type === "Polygon") d = pointInRing(lng, lat, f.geometry.coordinates[0]) ? 0 : distToLine(lng, lat, f.geometry.coordinates[0]);
      else d = distToLine(lng, lat, f.geometry.coordinates);
      if (d <= limit && (!best || d < best.d || (best.kind === "run" && !best.f.properties.name && f.properties.name && d < best.d + 10))) best = { f, kind, d };
    };
    for (const f of state.lifts) check(f, "lift", 25);
    for (const f of state.runs) check(f, "run", 40);
    return best;
  }

  function nearestLiftBase(lng, lat) {
    let best = null;
    for (const f of state.lifts) {
      if (!f.properties.name || f.properties.aerialway === "magic_carpet") continue;
      const [x, y] = f.geometry.coordinates[0];
      const d = haversine(lng, lat, x, y);
      if (!best || d < best.d) best = { f, d };
    }
    return best;
  }

  function updateWhere(force = false) {
    const p = state.pos;
    if (!p) return;
    if (!force && lastWherePos && haversine(lastWherePos.lng, lastWherePos.lat, p.lng, p.lat) < 3) return;
    lastWherePos = { lng: p.lng, lat: p.lat };
    const hit = locateOnMountain(p.lng, p.lat);
    let text, textEn;
    if (hit && hit.kind === "lift") {
      const lname = hit.f.properties.name || "";
      text = `🚡 ${lname || "缆车"}`;
      textEn = `Lift: ${lname || "Ski Lift"}`;
    } else if (hit) {
      const d = DIFF[hit.f.properties.difficulty] || DIFF.unknown;
      const rname = hit.f.properties.name || "";
      const diffEnMap = { novice: "Green", easy: "Green", intermediate: "Blue", advanced: "Black", expert: "Double Black" };
      const diffEn = diffEnMap[hit.f.properties.difficulty] || "";
      text = `⛷ ${rname || "未命名雪道"} ${d.sym}${hit.f.properties.max_deg != null ? ` · 最陡 ${Math.round(hit.f.properties.max_deg)}°` : ""}`;
      textEn = `Run: ${rname || "Unnamed trail"}${diffEn ? ` (${diffEn})` : ""}`;
      // Auto-record named run as skied today after 2 consecutive hits or while skiing > 1.5 m/s
      const rk = runKey(hit.f);
      if (rk) {
        if ((p.speed || 0) >= 1.5 || state.lastRunCandidate === rk) markRunSkied(hit.f, false);
        state.lastRunCandidate = rk;
      }
    } else {
      state.lastRunCandidate = null;
      const lb = nearestLiftBase(p.lng, p.lat);
      text = lb && lb.d < 5000 ? `最近缆车：${lb.f.properties.label} · ${fmtDist(lb.d)}` : "📍 不在雪道上";
      textEn = lb && lb.d < 5000
        ? `Near lift: ${lb.f.properties.label} (${Math.round(lb.d * FT).toLocaleString()} ft / ${Math.round(lb.d)} m)`
        : "Off-trail / outside ski area";
    }
    state.whereText = text;
    state.whereEn = textEn;
    $("where-text").textContent = text;
    updateCleanWhere();
  }

  function updateCleanWhere() {
    const el = $("clean-where");
    if (!el) return;
    if (!settings.cleanMode || !state.pos) {
      el.classList.add("hidden");
      return;
    }
    const alt = state.pos.alt != null ? ` · ${fmtAlt(state.pos.alt)}` : "";
    el.textContent = `${state.whereText || "📍 已定位"}${alt}`;
    el.classList.remove("hidden");
  }

  // ---------------------------------------------------------------- compass / heading
  // The magnetometer itself costs almost nothing; what costs battery is redrawing the map 60×/s.
  // So sensor events are filtered (only react to ≥2° changes, ≤10 Hz) and the map only rotates in heading mode.
  let lastHeadingUI = 0;
  function updateHeadingUI() {
    const h = state.heading;
    if (h == null) return;
    const n = ((h % 360) + 360) % 360;
    $("val-heading").textContent = `${Math.round(n)}° ${DIRS_EN[dirIndex(n)]}`;
    if (state.coneEl) {
      state.coneEl.classList.add("visible");
      state.coneEl.style.transform = `rotate(${n - map.getBearing()}deg)`;
    }
    if (state.headingUp && state.follow && Date.now() - state.lastHeadingEase > 250) {
      const diff = Math.abs(((n - map.getBearing() + 540) % 360) - 180);
      if (diff > 3) {
        state.lastHeadingEase = Date.now();
        const inPos = freshPosInCurrentResort();
        map.easeTo({ bearing: n, duration: 240, center: inPos ? lookAheadCenter(inPos, map.getZoom()) : undefined });
      }
    }
    updateGuide();
  }

  function onOrientation(e) {
    let h = null;
    if (typeof e.webkitCompassHeading === "number") h = e.webkitCompassHeading;
    else if (typeof e.alpha === "number") h = 360 - e.alpha;
    if (h == null) return;
    // compensate for landscape screen orientation
    const so = (screen.orientation && screen.orientation.angle) || window.orientation || 0;
    const next = (h + so + 360) % 360;
    const now = Date.now();
    const delta = state.heading == null ? 360 : Math.abs(((next - state.heading + 540) % 360) - 180);
    if (delta < 2 || now - lastHeadingUI < 100) return;
    lastHeadingUI = now;
    state.heading = next;
    updateHeadingUI();
  }

  const orientationEvent = "ondeviceorientationabsolute" in window && typeof window.DeviceOrientationEvent?.requestPermission !== "function" ? "deviceorientationabsolute" : "deviceorientation";

  async function ensureCompass() {
    if (state.compass) return true;
    if (typeof window.DeviceOrientationEvent?.requestPermission === "function") {
      try {
        if ((await DeviceOrientationEvent.requestPermission()) !== "granted") return false;
      } catch { return false; }
    }
    if (!("DeviceOrientationEvent" in window)) return false;
    window.addEventListener(orientationEvent, onOrientation, true);
    state.compass = true;
    return true;
  }

  function stopCompass() {
    if (!state.compass) return;
    window.removeEventListener(orientationEvent, onOrientation, true);
    state.compass = false;
    state.heading = null;
    state.coneEl?.classList.remove("visible");
    $("val-heading").textContent = "--°";
  }

  // The compass rose (shown whenever the map is rotated): tap = north up, like Google Maps.
  $("reset-north-btn").addEventListener("click", () => {
    state.headingUp = false;
    updateGpsButton();
    const opts = { bearing: 0, duration: 400 };
    if (!state.terrain3d) opts.pitch = 0;
    map.easeTo(opts);
  });

  // ---------------------------------------------------------------- navigation target
  function setTarget(t) {
    state.target = t;
    store.set("target", t);
    hideFeature();
    if (state.watchId === null) startGps();
    updateGuide();
    toast(`🧭 开始导航：${t.name}`);
  }

  function clearTarget() {
    state.target = null;
    store.set("target", null);
    updateGuide();
  }
  $("guide-close").addEventListener("click", clearTarget);

  let lastTargetLineKey = "";
  function updateGuide() {
    const t = state.target;
    const bar = $("guide-bar");
    if (!t) {
      bar.classList.add("hidden");
      if (mapReady && lastTargetLineKey) {
        lastTargetLineKey = "";
        map.getSource("target").setData({ type: "FeatureCollection", features: [] });
      }
      return;
    }
    bar.classList.remove("hidden");
    $("guide-title").textContent = `前往 ${t.name}${t.note ? " · " + t.note : ""}`;
    const p = state.pos;
    if (!p) {
      $("guide-sub").textContent = "等待 GPS 定位...";
      $("guide-arrow").style.transform = "rotate(-90deg)";
      return;
    }
    const d = haversine(p.lng, p.lat, t.lng, t.lat);
    const b = bearing(p.lng, p.lat, t.lng, t.lat);
    const useHeading = state.heading != null && (state.compass || (p.speed || 0) > 0.8);
    const rel = useHeading ? b - state.heading : b - map.getBearing();
    $("guide-arrow").style.transform = `rotate(${rel - 90}deg)`;
    const parts = [d < 25 ? "✅ 已到达附近" : fmtDist(d), `${ARROWS[dirIndex(b)]} ${DIRS_CN[dirIndex(b)]} ${Math.round(b)}°`];
    if (t.ele != null && p.alt != null) parts.push(`高差 ${fmtDelta(t.ele - p.alt)}`);
    if (!useHeading) parts.push("箭头相对地图");
    $("guide-sub").textContent = parts.join(" · ");
    // Only re-upload GeoJSON line when GPS or target coords actually change (never on 10Hz compass rotation)
    const key = `${p.lng.toFixed(5)},${p.lat.toFixed(5)}:${t.lng.toFixed(5)},${t.lat.toFixed(5)}`;
    if (mapReady && key !== lastTargetLineKey) {
      lastTargetLineKey = key;
      map.getSource("target").setData({
        type: "FeatureCollection",
        features: [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: [[p.lng, p.lat], [t.lng, t.lat]] } }]
      });
    }
  }

  // ---------------------------------------------------------------- pins
  function pinsFC() {
    return {
      type: "FeatureCollection",
      features: state.pins.map((p) => ({
        type: "Feature",
        properties: { pid: p.id, name: p.name, type: p.type, created: p.created, ele: p.ele ?? null },
        geometry: { type: "Point", coordinates: [p.lng, p.lat] }
      }))
    };
  }
  function savePins() {
    store.set("pins", state.pins);
    if (mapReady) map.getSource("pins").setData(pinsFC());
  }
  function addPin({ lng, lat, name, type, ele }) {
    const pin = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), lng, lat, name, type, ele: ele ?? null, created: Date.now() };
    state.pins.push(pin);
    savePins();
    return pin;
  }
  function deletePin(id) {
    const pin = state.pins.find((p) => p.id === id);
    if (!pin) return;
    state.pins = state.pins.filter((p) => p.id !== id);
    savePins();
    if (state.target && state.target.pinId === id) clearTarget();
    toast(`已删除：${pin.name}`);
  }
  function pinUrl(pin) {
    return `${location.origin}${location.pathname}#pin=${pin.lat.toFixed(6)},${pin.lng.toFixed(6)},${pin.type},${encodeURIComponent(pin.name)}`;
  }
  async function sharePin(pin) {
    const url = pinUrl(pin);
    const text = `${(PIN_TYPES[pin.type] || PIN_TYPES.custom).emoji} ${pin.name}\n${pin.lat.toFixed(5)}, ${pin.lng.toFixed(5)}\nApple 地图：https://maps.apple.com/?ll=${pin.lat},${pin.lng}&q=${encodeURIComponent(pin.name)}`;
    if (navigator.share) {
      try { await navigator.share({ title: pin.name, text, url }); return; } catch (e) { if (e.name === "AbortError") return; }
    }
    try { await navigator.clipboard.writeText(`${text}\n${url}`); toast("链接已复制，发给朋友打开即可看到这个标记"); } catch { prompt("复制这个链接：", url); }
  }
  function startTargetForPin(pin) {
    setTarget({ name: pin.name, lng: pin.lng, lat: pin.lat, ele: pin.ele, pinId: pin.id });
  }

  function openPinDialog(opts = {}) {
    let { lng, lat, source, name, ele } = opts;
    if (lng == null) {
      if (state.pos && Date.now() - state.pos.t < 120000) {
        ({ lng, lat } = state.pos);
        ele = state.pos.alt;
        source = `我的位置（±${Math.round(state.pos.acc)} m）`;
      } else {
        const c = map.getCenter();
        lng = c.lng; lat = c.lat;
        source = "地图中心（未开启 GPS）";
      }
    }
    state.pendingPin = { lng, lat, ele: ele ?? null };
    $("pin-source").textContent = `位置：${source || "所选位置"} · ${lat.toFixed(5)}, ${lng.toFixed(5)}`;
    $("pin-name").value = name || "";
    const form = $("pin-form");
    form.ptype.value = opts.type || (name ? "custom" : "meet");
    $("pin-dialog").showModal();
  }

  $("pin-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const pp = state.pendingPin;
    if (!pp) return;
    const type = $("pin-form").ptype.value || "meet";
    const t = PIN_TYPES[type];
    const name = $("pin-name").value.trim() || `${t.label} ${new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`;
    const pin = addPin({ ...pp, name, type });
    $("pin-dialog").close();
    state.pendingPin = null;
    if ($("pin-navigate").checked) startTargetForPin(pin); else toast(`${t.emoji} 已保存：${name}`);
  });

  // long-press to add pin
  let lpTimer = null, lpPoint = null;
  function cancelLongPress() { clearTimeout(lpTimer); lpTimer = null; }

  // ---------------------------------------------------------------- offline difficulty-aware ski router
  const RANK_NAMES = { 1: "仅绿道", 2: "绿+蓝(避黑)", 3: "含黑道", 4: "全部" };

  function getGraph(rid) {
    if (!state.routerGraphs[rid] && window.SkiRouter) {
      const rRuns = state.runs.filter((f) => f.properties.resort === rid);
      const rLifts = state.lifts.filter((f) => f.properties.resort === rid);
      state.routerGraphs[rid] = window.SkiRouter.buildGraph(rRuns, rLifts);
    }
    return state.routerGraphs[rid];
  }

  function clearSkiRoute() {
    state.activeRoute = null;
    $("route-bar").classList.add("hidden");
    if (mapReady) {
      map.getSource("routeRuns").setData({ type: "FeatureCollection", features: [] });
      map.getSource("routeLifts").setData({ type: "FeatureCollection", features: [] });
    }
  }

  function formatRouteSummary(r, req) {
    if (!r.steps.length && req?.fromPt && req?.toPt) {
      return `已在目标附近（直线约 ${fmtDist(haversine(req.fromPt[0], req.fromPt[1], req.toPt[0], req.toPt[1]))}）`;
    }
    const maxDiffText = ["", "仅绿道", "最高蓝道", "含黑道", "含双黑"][r.maxRankUsed] || "";
    return `滑行 ${fmtDist(r.totalSkiM)} · ${r.liftCount} 趟缆车${maxDiffText ? " · " + maxDiffText : ""}`;
  }

  function planSkiRoute(req) {
    const rid = req.resortId || state.resortId;
    const maxRank = Number(req.maxRank) || settings.routeRank || 2;
    settings.routeRank = maxRank;
    saveSettings();

    if (rid !== state.resortId) switchResort(rid, { fly: false, silent: true });
    const graph = getGraph(rid);
    if (!graph) { toast("雪道数据尚未加载完成"); return; }

    hideFeature();
    const res = window.SkiRouter.findRoute(graph, req.fromPt, req.toPt, maxRank);
    state.activeRoute = { ...req, resortId: rid, maxRank, res };

    $("route-bar").classList.remove("hidden");
    $("route-title").textContent = `${req.fromLabel} → ${req.toLabel}`;
    document.querySelectorAll(".route-diffs .rdiff").forEach((b) => {
      b.classList.toggle("active", Number(b.dataset.rank) === maxRank);
    });

    if (!res.ok) {
      map.getSource("routeRuns").setData({ type: "FeatureCollection", features: [] });
      map.getSource("routeLifts").setData({ type: "FeatureCollection", features: [] });
      if (res.fallbackRank) {
        $("route-summary").textContent = `「${RANK_NAMES[maxRank]}」无法到达 · 切换「${RANK_NAMES[res.fallbackRank]}」可通行`;
        $("route-steps").innerHTML = `<button type="button" class="rstep lift" data-upgrade-rank="${res.fallbackRank}">点击切换为「${RANK_NAMES[res.fallbackRank]}」重新规划</button>`;
      } else {
        $("route-summary").textContent = "两点间未找到连通的雪道/缆车路线";
        $("route-steps").innerHTML = `<span class="hint" style="margin:0;">请尝试将起点或终点靠近雪道/缆车站。</span>`;
      }
      return;
    }

    map.getSource("routeRuns").setData({ type: "FeatureCollection", features: res.runFeatures });
    map.getSource("routeLifts").setData({ type: "FeatureCollection", features: res.liftFeatures });

    $("route-summary").textContent = formatRouteSummary(res, req);

    const clsFor = (st) => st.kind === "lift" ? "lift" : (DIFF[st.difficulty]?.cls || "blue");
    $("route-steps").innerHTML = res.steps.length
      ? res.steps.map((st, idx) => {
          const icon = st.kind === "lift" ? "🚡" : (DIFF[st.difficulty]?.sym || "⛷");
          const sep = idx > 0 ? `<span class="rstep-arrow">→</span>` : "";
          return `${sep}<span class="rstep ${clsFor(st)}">${icon} ${esc(st.name)}</span>`;
        }).join("")
      : `<span class="hint" style="margin:0;">距离很近，步行或滑行即可直接到达。</span>`;

    // Fit map to planned route
    const allCoords = [
      ...res.runFeatures.flatMap((f) => f.geometry.coordinates),
      ...res.liftFeatures.flatMap((f) => f.geometry.coordinates)
    ];
    if (allCoords.length >= 2) {
      const b = bboxOf(allCoords);
      state.follow = false;
      updateGpsButton();
      map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: { top: 24, bottom: 165, left: 24, right: 24 }, maxZoom: 15.5, duration: 750 });
    }
  }

  $("route-close").addEventListener("click", clearSkiRoute);
  document.querySelectorAll(".route-diffs .rdiff").forEach((b) => {
    b.addEventListener("click", () => {
      if (!state.activeRoute) return;
      planSkiRoute({ ...state.activeRoute, maxRank: Number(b.dataset.rank) });
    });
  });
  $("route-steps").addEventListener("click", (e) => {
    const up = e.target.closest("[data-upgrade-rank]");
    if (up && state.activeRoute) planSkiRoute({ ...state.activeRoute, maxRank: Number(up.dataset.upgradeRank) });
  });

  function renderRoutePanel() {
    const r = currentResort();
    const gpsOk = freshPosInCurrentResort();
    const opts = [];
    if (gpsOk) opts.push({ val: "gps", label: "📍 我的当前位置 (GPS)" });
    opts.push({ val: "center", label: "🎯 当前地图中心" });
    r.zones.forEach((z, i) => opts.push({ val: `zone:${i}`, label: `🏔 ${z.name}` }));
    state.pins.forEach((pin) => {
      const pr = resortAt(pin.lng, pin.lat);
      if (!pr || pr.id === r.id) opts.push({ val: `pin:${pin.id}`, label: `${(PIN_TYPES[pin.type] || PIN_TYPES.custom).emoji} ${pin.name}` });
    });

    const fromSel = $("route-from");
    const toSel = $("route-to");
    const prevFrom = fromSel.value;
    const prevTo = toSel.value;
    fromSel.innerHTML = opts.map((o) => `<option value="${esc(o.val)}">${esc(o.label)}</option>`).join("");
    toSel.innerHTML = opts.filter((o) => o.val !== "gps").map((o) => `<option value="${esc(o.val)}">${esc(o.label)}</option>`).join("");
    if (prevFrom && [...fromSel.options].some((o) => o.value === prevFrom)) fromSel.value = prevFrom;
    else fromSel.value = gpsOk ? "gps" : "zone:0";
    if (prevTo && [...toSel.options].some((o) => o.value === prevTo)) toSel.value = prevTo;
    else toSel.value = r.zones.length > 1 ? `zone:${r.zones.length - 1}` : "zone:0";

    document.querySelectorAll('#route-rank-group input').forEach((inp) => {
      inp.checked = Number(inp.value) === (settings.routeRank || 2);
    });
  }

  function resolveRoutePoint(val) {
    const r = currentResort();
    if (val === "gps" && freshPosInCurrentResort()) return { pt: [state.pos.lng, state.pos.lat], label: "我的位置" };
    if (val === "center") { const c = map.getCenter(); return { pt: [c.lng, c.lat], label: "地图中心" }; }
    if (val.startsWith("zone:")) {
      const z = r.zones[Number(val.slice(5))];
      if (z) return { pt: z.center, label: z.name };
    }
    if (val.startsWith("pin:")) {
      const p = state.pins.find((x) => x.id === val.slice(4));
      if (p) return { pt: [p.lng, p.lat], label: p.name };
    }
    return { pt: r.zones[0].center, label: r.zones[0].name };
  }

  $("route-calc-btn").addEventListener("click", () => {
    const a = resolveRoutePoint($("route-from").value);
    const b = resolveRoutePoint($("route-to").value);
    const checked = document.querySelector('#route-rank-group input:checked');
    const maxRank = checked ? Number(checked.value) : 2;
    $("nearby-dialog").close();
    planSkiRoute({ fromPt: a.pt, fromLabel: a.label, toPt: b.pt, toLabel: b.label, resortId: state.resortId, maxRank });
  });
  $("route-clear-btn").addEventListener("click", () => { clearSkiRoute(); $("nearby-dialog").close(); toast("已清除路线"); });

  // ---------------------------------------------------------------- alpine weather & solar aspect
  const WMO = {
    0: ["☀️", "晴朗"], 1: ["🌤️", "晴间少云"], 2: ["⛅", "多云"], 3: ["☁️", "阴天"],
    45: ["🌫️", "山雾"], 48: ["🌫️", "冻雾"],
    51: ["🌦️", "小毛雨"], 53: ["🌦️", "毛毛雨"], 55: ["🌧️", "中毛雨"],
    61: ["🌧️", "小雨"], 63: ["🌧️", "中雨"], 65: ["🌧️", "大雨"],
    66: ["🧊", "冻雨"], 67: ["🧊", "强冻雨"],
    71: ["🌨️", "小雪"], 73: ["❄️", "中雪"], 75: ["❄️", "大雪"], 77: ["🌨️", "雪粒"],
    80: ["🌦️", "阵雨"], 81: ["🌧️", "中阵雨"], 82: ["⛈️", "强阵雨"],
    85: ["🌨️", "阵雪"], 86: ["❄️", "强阵雪"],
    95: ["⛈️", "雷暴"], 96: ["⛈️", "雷暴冰雹"], 99: ["⛈️", "强雷暴"]
  };
  const fmtTemp = (c) => (c == null || Number.isNaN(c) ? "--" : settings.tempUnit === "f" ? `${Math.round((c * 9) / 5 + 32)}°F` : `${Math.round(c)}°C`);
  const fmtWind = (kmh) => (kmh == null || Number.isNaN(kmh) ? "--" : imperial() ? `${Math.round(kmh * 0.621371)} mph` : `${Math.round(kmh)} km/h`);
  const fmtSnow = (cm) => {
    if (cm == null || Number.isNaN(cm)) return "--";
    if (imperial()) {
      const inch = cm / 2.54;
      return inch < 0.05 ? '0"' : `${inch < 1 ? inch.toFixed(1) : Math.round(inch)}"`;
    }
    return cm < 0.1 ? "0 cm" : `${cm < 3 ? cm.toFixed(1) : Math.round(cm)} cm`;
  };

  function renderSolarAspectCard(r) {
    const now = new Date();
    const pos = sunPosition(now, r.center[1], r.center[0]);
    const mt = mtHoursMinutes(now);
    const { sunrise, sunset } = sunTimes(now, r.center[1], r.center[0]);
    const f = (d) => d.toLocaleTimeString("en-US", { timeZone: r.timezone, hour: "numeric", minute: "2-digit" });
    const titleEl = $("wx-sun-title");
    const descEl = $("wx-sun-desc");
    if (!titleEl || !descEl) return;

    const az = pos.azimuthDeg;
    const alt = pos.altitudeDeg;
    const dirCn = DIRS_CN[dirIndex(az)];
    titleEl.textContent = `☀️ 太阳朝向与雪质参考（${mt.label} MT · 离线可用）`;
    if (alt <= 0) {
      descEl.textContent = `当前已日落（日出 ${f(sunrise)} · 日落 ${f(sunset)}）。夜间气温低、雪面易重新结硬，明早首滑优先选压雪道，等日出后再进陡坡或朝南碗状地形。`;
      return;
    }
    let tip;
    if (az < 145) {
      tip = `上午太阳在${dirCn}（仰角 ${Math.round(alt)}°）：朝东/东南坡率先晒软；${r.id === "vail" ? "Vail 主山朝北道仍较硬冷，Back Bowls 朝南碗开始回暖" : "Beaver Creek 主体朝北雪质偏冷硬，适合滑压雪快道"}。`;
    } else if (az < 215) {
      tip = `正午太阳在${dirCn}（仰角 ${Math.round(alt)}°）：全天光照最强，朝南坡（${r.id === "vail" ? "Back Bowls" : "Rose Bowl / 外围向阳面"}）雪质最软；若气温偏高，下午北坡更容易保持干爽粉雪。`;
    } else {
      tip = `下午太阳偏${dirCn}（仰角 ${Math.round(alt)}°）：朝西/西南坡仍有直射阳光，背阴东坡与树林阴影区降温变硬加快，且光线变平（flat light），注意视野和末班缆车时间。`;
    }
    descEl.textContent = `${tip}（今日日落 ${f(sunset)}）`;
  }

  function updateWeatherFab(payload) {
    const iconEl = $("weather-fab-icon");
    const tempEl = $("weather-fab-temp");
    if (!iconEl || !tempEl) return;
    if (!payload || !payload.summit) {
      iconEl.textContent = "❄️";
      tempEl.textContent = "天气";
      return;
    }
    const sw = WMO[payload.summit.code] || ["⛅", "多云"];
    iconEl.textContent = sw[0];
    tempEl.textContent = fmtTemp(payload.summit.temp);
  }

  function renderWeatherData(r, payload) {
    $("wx-resort-title").textContent = `${r.fullName}`;
    const uBtn = $("wx-unit-btn");
    if (uBtn) uBtn.textContent = settings.tempUnit === "f" ? "°F" : "°C";
    updateWeatherFab(payload);
    renderSolarAspectCard(r);
    const wp = r.weather;
    if (wp) {
      $("wx-summit-name").textContent = `${wp.summit.name} · ${fmtAlt(wp.summit.ele_m)}`;
      $("wx-base-name").textContent = `${wp.base.name} · ${fmtAlt(wp.base.ele_m)}`;
    }
    const alertEl = $("wx-alert");
    if (!payload) {
      $("wx-updated").textContent = navigator.onLine ? "点击右侧「刷新」拉取山顶/山脚实况" : "当前离线且尚无天气缓存（连网刷新一次即可离线查看）";
      alertEl.classList.add("hidden");
      $("wx-summit-icon").textContent = "❄️";
      $("wx-base-icon").textContent = "⛅";
      ["wx-summit-temp", "wx-base-temp", "wx-snow-24", "wx-snow-48", "wx-freeze"].forEach((id) => ($(id).textContent = "--"));
      $("wx-summit-meta").textContent = "等待刷新";
      $("wx-base-meta").textContent = "等待刷新";
      $("wx-daily").innerHTML = "";
      return;
    }

    const agoMin = Math.max(0, Math.round((Date.now() - payload.fetchedAt) / 60000));
    const when = new Date(payload.fetchedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
    $("wx-updated").textContent = `更新于 ${when}（${agoMin < 1 ? "刚刚" : agoMin < 60 ? `${agoMin} 分钟前` : `${Math.round(agoMin / 60)} 小时前`}）${navigator.onLine ? "" : " · 离线缓存"}`;

    const s = payload.summit;
    const b = payload.base;
    const sw = WMO[s.code] || ["⛅", "多云"];
    const bw = WMO[b.code] || ["⛅", "多云"];
    $("wx-summit-icon").textContent = sw[0];
    $("wx-summit-temp").textContent = fmtTemp(s.temp);
    $("wx-summit-meta").textContent = `${sw[1]} · 体感 ${fmtTemp(s.feels)} · 风 ${fmtWind(s.wind)} / 阵风 ${fmtWind(s.gust)}`;

    $("wx-base-icon").textContent = bw[0];
    $("wx-base-temp").textContent = fmtTemp(b.temp);
    $("wx-base-meta").textContent = `${bw[1]} · 体感 ${fmtTemp(b.feels)} · 风 ${fmtWind(b.wind)} / 阵风 ${fmtWind(b.gust)}`;

    $("wx-snow-24").textContent = fmtSnow(payload.snow24);
    $("wx-snow-48").textContent = fmtSnow(payload.snow48);
    $("wx-freeze").textContent = payload.freezeM != null ? fmtAlt(payload.freezeM) : "--";

    const alerts = [];
    if (s.gust >= 56) alerts.push(`💨 山顶阵风 ${fmtWind(s.gust)}：高海拔缆车（山顶/碗区）存在防风停运或减速风险`);
    if (payload.snow24 >= 15) alerts.push(`❄️ 粉雪日提醒：过去 24h 累计新雪 ${fmtSnow(payload.snow24)}`);
    if (s.feels != null && s.feels <= -18) alerts.push(`🥶 山顶严寒：体感 ${fmtTemp(s.feels)}，注意护脸与电池保暖`);
    if (alerts.length) {
      alertEl.textContent = alerts.join(" · ");
      alertEl.classList.remove("hidden");
    } else {
      alertEl.classList.add("hidden");
    }

    const dayNames = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
    $("wx-daily").innerHTML = (payload.daily || []).map((d, i) => {
      const w = WMO[d.code] || ["⛅", "多云"];
      const dt = new Date(`${d.date}T12:00:00`);
      const label = i === 0 ? "今天" : i === 1 ? "明天" : `${d.date.slice(5)} ${dayNames[dt.getDay()]}`;
      const snowNote = d.snow >= 0.5 ? `新雪 ${fmtSnow(d.snow)}` : w[1];
      const gustNote = d.gust >= 50 ? ` · 阵风 ${fmtWind(d.gust)}` : "";
      return `<div class="wx-day-row"><span class="wx-day-name">${esc(label)}</span><span>${w[0]}</span><span class="wx-day-snow">${esc(snowNote + gustNote)}</span><span class="wx-day-temps">${fmtTemp(d.min)} / ${fmtTemp(d.max)}</span></div>`;
    }).join("");
  }

  const weatherLoadingSet = new Set();
  function syncWxRefreshBtn() {
    const btn = $("wx-refresh-btn");
    if (!btn) return;
    const busy = weatherLoadingSet.has(state.resortId);
    btn.disabled = busy;
    btn.textContent = busy ? "刷新中..." : "🔄 刷新";
  }
  async function loadWeather(resortId = state.resortId, force = false) {
    const r = state.resortById[resortId];
    if (!r || !r.weather) return;
    const cacheKey = `weather:${resortId}`;
    const cached = store.get(cacheKey, null);
    if (state.resortId === resortId) {
      renderWeatherData(r, cached);
      syncWxRefreshBtn();
    }
    const fresh = cached && Date.now() - cached.fetchedAt < 25 * 60 * 1000;
    if ((!force && fresh) || !navigator.onLine || weatherLoadingSet.has(resortId)) {
      if (force && !navigator.onLine) toast("当前离线，已显示上次缓存的雪场天气");
      return;
    }
    weatherLoadingSet.add(resortId);
    syncWxRefreshBtn();
    try {
      const sPt = r.weather.summit.coords;
      const bPt = r.weather.base.coords;
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${sPt[1]},${bPt[1]}&longitude=${sPt[0]},${bPt[0]}&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m,wind_gusts_10m,snowfall&hourly=snowfall,freezing_level_height&daily=weather_code,temperature_2m_max,temperature_2m_min,snowfall_sum,wind_gusts_10m_max&past_days=2&forecast_days=4&timezone=America%2FDenver`;
      const resp = await fetch(url, { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const arr = await resp.json();
      const sd = Array.isArray(arr) ? arr[0] : arr;
      const bd = Array.isArray(arr) ? arr[1] || arr[0] : arr;

      // Sum past 24h & 48h hourly snowfall up to current local hour
      const times = sd.hourly?.time || [];
      const snows = sd.hourly?.snowfall || [];
      const freezes = sd.hourly?.freezing_level_height || [];
      const curTime = sd.current?.time || "";
      let curIdx = times.findIndex((t) => t === curTime.slice(0, 13) + ":00");
      if (curIdx < 0) curIdx = Math.min(times.length - 1, 48);
      const sumRange = (hrs) => {
        let tot = 0;
        for (let i = Math.max(0, curIdx - hrs + 1); i <= curIdx; i++) tot += Number(snows[i] || 0);
        return tot;
      };
      const freezeM = freezes[curIdx] != null ? Number(freezes[curIdx]) : null;

      // Keep today + next 3 days from daily (skip past_days=2)
      const dTimes = sd.daily?.time || [];
      const todayStr = mtDateStr();
      let startD = dTimes.findIndex((t) => t >= todayStr);
      if (startD < 0) startD = Math.max(0, dTimes.length - 4);
      const daily = [];
      for (let i = startD; i < Math.min(dTimes.length, startD + 4); i++) {
        daily.push({
          date: dTimes[i],
          code: sd.daily.weather_code?.[i],
          max: sd.daily.temperature_2m_max?.[i],
          min: sd.daily.temperature_2m_min?.[i],
          snow: Number(sd.daily.snowfall_sum?.[i] || 0),
          gust: Number(sd.daily.wind_gusts_10m_max?.[i] || 0)
        });
      }

      const payload = {
        fetchedAt: Date.now(),
        snow24: sumRange(24),
        snow48: sumRange(48),
        freezeM,
        summit: {
          temp: sd.current?.temperature_2m,
          feels: sd.current?.apparent_temperature,
          code: sd.current?.weather_code,
          wind: sd.current?.wind_speed_10m,
          gust: sd.current?.wind_gusts_10m
        },
        base: {
          temp: bd.current?.temperature_2m,
          feels: bd.current?.apparent_temperature,
          code: bd.current?.weather_code,
          wind: bd.current?.wind_speed_10m,
          gust: bd.current?.wind_gusts_10m
        },
        daily
      };
      store.set(cacheKey, payload);
      if (state.resortId === resortId) renderWeatherData(r, payload);
      if (force) toast(`❄️ ${r.name} 天气已刷新并缓存离线`);
    } catch {
      if (force) toast("天气刷新失败，请稍后重试");
    } finally {
      weatherLoadingSet.delete(resortId);
      syncWxRefreshBtn();
    }
  }

  $("wx-unit-btn").addEventListener("click", () => {
    settings.tempUnit = settings.tempUnit === "f" ? "c" : "f";
    saveSettings();
    renderWeatherData(currentResort(), store.get(`weather:${state.resortId}`, null));
  });
  $("wx-refresh-btn").addEventListener("click", () => loadWeather(state.resortId, true));
  $("weather-fab").addEventListener("click", () => {
    state.nearbyTab = "weather";
    renderNearby();
    $("nearby-dialog").showModal();
  });
  $("open-weather-btn").addEventListener("click", () => {
    $("info-dialog").close();
    state.nearbyTab = "weather";
    renderNearby();
    $("nearby-dialog").showModal();
  });

  // ---------------------------------------------------------------- nearby sheet
  function renderNearby() {
    const tab = state.nearbyTab;
    document.querySelectorAll("#nearby-dialog .tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
    const list = $("nearby-list");
    const trackPanel = $("track-panel");
    const routePanel = $("route-panel");
    const weatherPanel = $("weather-panel");
    const o = originPoint();
    const rid = state.resortId;
    $("nearby-origin").textContent = `${currentResort().name} · 距离从：${o.label}`;
    const isList = tab === "lifts" || tab === "food" || tab === "pins";
    $("nearby-origin").classList.toggle("hidden", !isList);
    trackPanel.classList.toggle("hidden", tab !== "track");
    routePanel.classList.toggle("hidden", tab !== "route");
    weatherPanel.classList.toggle("hidden", tab !== "weather");
    list.classList.toggle("hidden", !isList);
    if (tab === "track") { renderTrackStats(); renderSkiedList(); return; }
    if (tab === "route") { renderRoutePanel(); return; }
    if (tab === "weather") { loadWeather(rid, false); return; }

    const distRow = (lng, lat) => {
      const d = haversine(o.lng, o.lat, lng, lat);
      const b = bearing(o.lng, o.lat, lng, lat);
      return { d, html: `<span class="item-dist">${fmtDist(d)}<small>${ARROWS[dirIndex(b)]} ${DIRS_CN[dirIndex(b)]}</small></span>` };
    };

    let rows = [];
    if (tab === "lifts") {
      rows = state.lifts.filter((f) => f.properties.resort === rid && f.properties.name).map((f) => {
        const [x, y] = f.geometry.coordinates[0];
        const dr = distRow(x, y);
        const p = f.properties;
        const sub = [AERIALWAY[p.aerialway] || p.aerialway, p.occupancy ? `${p.occupancy} 人` : "", "下站"].filter(Boolean).join(" · ");
        return { d: dr.d, html: `<li><div class="item-main" data-act="focus" data-fid="${esc(p.fid)}" data-kind="lift"><span class="item-name">🚡 ${esc(p.name)}</span><span class="item-sub">${esc(sub)}</span></div>${dr.html}<div class="item-actions"><button type="button" data-act="route" data-fid="${esc(p.fid)}" data-kind="lift" aria-label="规划路线">🗺</button><button type="button" data-act="go" data-fid="${esc(p.fid)}" data-kind="lift" aria-label="直线导航">🧭</button></div></li>` };
      });
    } else if (tab === "food") {
      const icon = { lodge: "🍽", toilets: "🚻", parking: "🅿️", patrol: "⛑", aed: "❤️", peak: "🏔", viewpoint: "👀" };
      rows = state.pois.filter((f) => f.properties.resort === rid && f.properties.category !== "lift_station").map((f) => {
        const p = f.properties;
        const [x, y] = f.geometry.coordinates;
        const dr = distRow(x, y);
        const name = p.name || POI_CAT[p.category];
        return { d: dr.d, html: `<li><div class="item-main" data-act="focus" data-fid="${esc(p.fid)}" data-kind="poi"><span class="item-name">${icon[p.category] || "📍"} ${esc(name)}</span><span class="item-sub">${esc(POI_CAT[p.category] || p.category)}${p.ele_m != null ? " · " + fmtAlt(p.ele_m) : ""}</span></div>${dr.html}<div class="item-actions"><button type="button" data-act="route" data-fid="${esc(p.fid)}" data-kind="poi" aria-label="规划路线">🗺</button><button type="button" data-act="go" data-fid="${esc(p.fid)}" data-kind="poi" aria-label="直线导航">🧭</button></div></li>` };
      });
    } else if (tab === "pins") {
      rows = state.pins.map((pin) => {
        const t = PIN_TYPES[pin.type] || PIN_TYPES.custom;
        const dr = distRow(pin.lng, pin.lat);
        const when = new Date(pin.created).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
        const pr = resortAt(pin.lng, pin.lat);
        const other = pr && pr.id !== rid ? ` · ${pr.name}` : "";
        return { d: dr.d, html: `<li><div class="item-main" data-act="focus-pin" data-pid="${esc(pin.id)}"><span class="item-name">${t.emoji} ${esc(pin.name)}</span><span class="item-sub">${t.label} · ${when}${esc(other)}</span></div>${dr.html}<div class="item-actions"><button type="button" data-act="go-pin" data-pid="${esc(pin.id)}" aria-label="导航">🧭</button><button type="button" data-act="share-pin" data-pid="${esc(pin.id)}" aria-label="分享">📤</button><button type="button" data-act="del-pin" data-pid="${esc(pin.id)}" aria-label="删除">🗑</button></div></li>` };
      });
    }
    rows.sort((a, b) => a.d - b.d);
    let html = rows.slice(0, 40).map((r) => r.html).join("");
    if (tab === "pins") {
      html = `<li><div class="item-main" data-act="new-pin"><span class="item-name">＋ 在当前位置添加标记</span><span class="item-sub">集合点、停车位、午餐地点...（也可以在地图上长按）</span></div></li>` + (html || "");
      if (!state.pins.length) html += `<li class="empty">还没有标记。停好车后先标一个 🚗，和朋友约好地点就标一个 🚩。</li>`;
    }
    list.innerHTML = html || `<li class="empty">暂无数据</li>`;
  }

  $("nearby-list").addEventListener("click", (e) => {
    const el = e.target.closest("[data-act]");
    if (!el) return;
    const act = el.dataset.act;
    const dlg = $("nearby-dialog");
    if (act === "focus") { dlg.close(); focusFeature(el.dataset.fid, el.dataset.kind); }
    else if (act === "route") {
      const f = state.byFid.get(el.dataset.fid);
      if (!f) return;
      const a = groupAnchor(f, el.dataset.kind);
      const r = currentResort();
      const fromPt = freshPosInCurrentResort() ? [state.pos.lng, state.pos.lat] : [map.getCenter().lng, map.getCenter().lat];
      dlg.close();
      planSkiRoute({
        fromPt: inBbox(fromPt[0], fromPt[1], r.bbox) ? fromPt : r.zones[0].center,
        fromLabel: freshPosInCurrentResort() ? "我的位置" : "当前视野",
        toPt: a,
        toLabel: f.properties.name || POI_CAT[f.properties.category] || "目标",
        resortId: r.id,
        maxRank: settings.routeRank || 2
      });
    }
    else if (act === "go") {
      const f = state.byFid.get(el.dataset.fid);
      if (!f) return;
      const kind = el.dataset.kind;
      const a = groupAnchor(f, kind);
      dlg.close();
      setTarget({ name: f.properties.name || POI_CAT[f.properties.category], lng: a[0], lat: a[1], ele: featureElevation(f, kind), note: kind === "lift" ? "下站" : kind === "run" ? "入口" : "" });
    } else if (act === "new-pin") { dlg.close(); openPinDialog(); }
    else {
      const pin = state.pins.find((p) => p.id === el.dataset.pid);
      if (!pin) return;
      if (act === "focus-pin") {
        dlg.close();
        const r = resortAt(pin.lng, pin.lat);
        if (r && r.id !== state.resortId) switchResort(r.id, { fly: false, silent: true, center: [pin.lng, pin.lat] });
        map.flyTo({ center: [pin.lng, pin.lat], zoom: Math.max(map.getZoom(), 15.5), duration: 700 });
        showFeature(pinsFC().features.find((f) => f.properties.pid === pin.id), "pin");
      } else if (act === "go-pin") { dlg.close(); startTargetForPin(pin); }
      else if (act === "share-pin") sharePin(pin);
      else if (act === "del-pin") { if (confirm(`删除标记 “${pin.name}”？`)) { deletePin(pin.id); renderNearby(); } }
    }
  });

  document.querySelectorAll("#nearby-dialog .tab").forEach((b) => b.addEventListener("click", () => { state.nearbyTab = b.dataset.tab; renderNearby(); }));
  $("nearby-btn").addEventListener("click", () => {
    if (state.recording) state.nearbyTab = "track";
    else if (state.nearbyTab === "weather") state.nearbyTab = "lifts";
    renderNearby();
    $("nearby-dialog").showModal();
  });

  // ---------------------------------------------------------------- track recording
  function currentSegment() {
    const segs = state.track.segments;
    return segs[segs.length - 1];
  }

  function startRecording() {
    const tr = state.track;
    if (!tr.startedAt) tr.startedAt = Date.now();
    tr.segments.push([]);
    tr.run = { ref: null, down: 0, up: 0 };
    state.recording = true;
    state.recStart = Date.now();
    state.follow = true;
    startGps();
    updateWakeLock();
    updateTrackUI();
    persistTrack(true);
    toast("⏺ 开始记录滑行（保持 App 在前台）");
  }

  function stopRecording() {
    const tr = state.track;
    tr.activeMs += Date.now() - state.recStart;
    if (tr.run.down >= 60) { tr.stats.runs += 1; tr.run.down = 0; }
    state.recording = false;
    updateTrackSource();
    updateWakeLock();
    updateTrackUI();
    persistTrack(true);
    toast("⏹ 记录已暂停");
  }

  function addTrackPoint(p) {
    if (p.acc > 35) return;
    const tr = state.track;
    const seg = currentSegment();
    if (!seg) return;
    const last = seg[seg.length - 1];
    const alt = p.altSmooth;
    if (last) {
      const d = haversine(last[0], last[1], p.lng, p.lat);
      const dt = (p.t - last[3]) / 1000;
      if (d < 4 && dt < 15) return;
      if (dt > 0 && d / dt > 45) return; // GPS glitch (>160 km/h)
      tr.stats.dist += d;
    }
    if (alt != null) {
      const run = tr.run;
      if (run.ref == null) run.ref = alt;
      const delta = alt - run.ref;
      if (delta <= -4) {
        tr.stats.vert += -delta;
        run.down += -delta;
        run.up = 0;
        run.ref = alt;
      } else if (delta >= 4) {
        run.up += delta;
        run.ref = alt;
        if (run.up >= 40 && run.down >= 60) { tr.stats.runs += 1; run.down = 0; }
      }
      tr.stats.top = tr.stats.top == null ? alt : Math.max(tr.stats.top, alt);
    }
    if (p.speed != null && p.acc < 20 && p.speed < 40) tr.stats.maxSpd = Math.max(tr.stats.maxSpd, p.speed);
    seg.push([+p.lng.toFixed(6), +p.lat.toFixed(6), alt != null ? +alt.toFixed(1) : null, p.t, p.speed != null ? +p.speed.toFixed(2) : null]);
    scheduleTrackSourceUpdate();
    updateTrackUI();
    persistTrack(false);
  }

  function persistTrack(force) {
    if (force || Date.now() - state.lastPersist > 30000) {
      state.lastPersist = Date.now();
      store.set("track", state.track);
    }
  }

  let lastTrackDraw = 0;
  let trackDrawTimer = null;
  function updateTrackSource() {
    if (trackDrawTimer) { clearTimeout(trackDrawTimer); trackDrawTimer = null; }
    if (!mapReady) return;
    lastTrackDraw = Date.now();
    const feats = state.track.segments.filter((s) => s.length > 1).map((s) => ({
      type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: s.map((pt) => [pt[0], pt[1]]) }
    }));
    map.getSource("track").setData({ type: "FeatureCollection", features: feats });
  }
  function scheduleTrackSourceUpdate() {
    if (!mapReady || document.hidden) return;
    const elapsed = Date.now() - lastTrackDraw;
    if (elapsed >= 3500) {
      updateTrackSource();
    } else if (!trackDrawTimer) {
      trackDrawTimer = setTimeout(updateTrackSource, 3500 - elapsed);
    }
  }

  function trackDuration() {
    return state.track.activeMs + (state.recording ? Date.now() - state.recStart : 0);
  }

  function renderTrackStats() {
    const s = state.track.stats;
    $("ts-dist").textContent = fmtDist(s.dist);
    $("ts-vert").textContent = fmtAlt(s.vert);
    $("ts-max").textContent = fmtSpeed(s.maxSpd);
    $("ts-runs").textContent = s.runs + (state.track.run.down >= 60 ? 1 : 0);
    $("ts-time").textContent = fmtDuration(trackDuration());
    $("ts-top").textContent = fmtAlt(s.top);
    $("track-toggle").textContent = state.recording ? "⏹ 暂停记录" : state.track.startedAt ? "⏺ 继续记录" : "⏺ 开始记录";
  }

  function updateTrackUI() {
    const btn = $("nearby-btn");
    if (btn) btn.classList.toggle("recording", state.recording);
    const lbl = $("more-label");
    if (lbl) lbl.textContent = state.recording ? "记录中" : "更多";
    const mini = $("track-mini");
    if (state.recording) {
      mini.classList.remove("hidden");
      mini.textContent = `⏺ ${fmtDist(state.track.stats.dist)} · ↓${fmtAlt(state.track.stats.vert)}`;
    } else mini.classList.add("hidden");
    if ($("nearby-dialog").open && state.nearbyTab === "track") renderTrackStats();
  }

  $("track-mini").addEventListener("click", () => { state.nearbyTab = "track"; renderNearby(); $("nearby-dialog").showModal(); });
  $("track-toggle").addEventListener("click", () => { state.recording ? stopRecording() : startRecording(); renderTrackStats(); });
  $("track-clear").addEventListener("click", () => {
    if (!confirm("清空全部滑行记录？")) return;
    if (state.recording) stopRecording();
    state.track = emptyTrack();
    persistTrack(true);
    updateTrackSource();
    updateTrackUI();
    renderTrackStats();
  });
  const exportTrack = () => {
    const segs = state.track.segments.filter((s) => s.length > 1);
    if (!segs.length) { toast("还没有轨迹可导出"); return; }
    const name = `Ski ${new Date(state.track.startedAt || Date.now()).toLocaleDateString("en-CA")}`;
    const body = segs.map((s) => `<trkseg>\n${s.map((pt) => `<trkpt lat="${pt[1]}" lon="${pt[0]}">${pt[2] != null ? `<ele>${pt[2]}</ele>` : ""}<time>${new Date(pt[3]).toISOString()}</time></trkpt>`).join("\n")}\n</trkseg>`).join("\n");
    const gpx = `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Ski Map PWA" xmlns="http://www.topografix.com/GPX/1/1">\n<trk><name>${esc(name)}</name>\n${body}\n</trk>\n</gpx>\n`;
    exportFile(`${name.replace(/\s+/g, "-")}.gpx`, "application/gpx+xml", gpx);
  };
  $("track-export").addEventListener("click", exportTrack);
  $("export-track-btn").addEventListener("click", exportTrack);

  setInterval(() => { if (state.recording && !document.hidden) updateTrackUI(); }, 30000);

  // ---------------------------------------------------------------- wake lock & background power save
  async function updateWakeLock() {
    const want = settings.wakeLock || state.recording;
    if (!("wakeLock" in navigator)) return;
    if (want && !state.wakeLock && document.visibilityState === "visible") {
      try {
        state.wakeLock = await navigator.wakeLock.request("screen");
        state.wakeLock.addEventListener("release", () => { state.wakeLock = null; });
      } catch { /* not allowed */ }
    } else if (!want && state.wakeLock) {
      state.wakeLock.release().catch(() => {});
      state.wakeLock = null;
    }
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      if (gpsPausedForBg) {
        gpsPausedForBg = false;
        startGps();
      }
      if (compassPausedForBg) {
        compassPausedForBg = false;
        if (!state.compass && "DeviceOrientationEvent" in window) {
          window.addEventListener(orientationEvent, onOrientation, true);
          state.compass = true;
        }
      }
      if (state.recording) updateTrackSource();
      updateWakeLock();
      updateSun();
      syncViewport();
      setTimeout(() => syncViewport(), 150);
      setTimeout(() => syncViewport(), 450);
    } else {
      persistTrack(true);
      // Pause sensors & non-recording GPS while screen is locked/backgrounded to save mountain battery
      if (state.compass) {
        window.removeEventListener(orientationEvent, onOrientation, true);
        state.compass = false;
        compassPausedForBg = true;
      }
      if (state.watchId !== null && !state.recording) {
        navigator.geolocation.clearWatch(state.watchId);
        state.watchId = null;
        gpsPausedForBg = true;
      }
    }
  });
  window.addEventListener("pagehide", () => persistTrack(true));

  // ---------------------------------------------------------------- SOS (Bilingual CN/EN for Ski Patrol & 911)
  function fillSos() {
    const p = state.pos;
    const r = (p && resortAt(p.lng, p.lat)) || currentResort();
    if (r && r.patrolPhone) {
      const digits = r.patrolPhone.replace(/\D/g, "");
      $("sos-patrol").href = `tel:${digits}`;
      $("sos-patrol").textContent = `⛑ 呼叫 / Call ${r.patrolLabel} (${r.patrolPhone})`;
      const redBox = r.id === "vail" ? "1111" : "6911";
      $("sos-note").innerHTML =
        `<p>向 <strong>${esc(r.patrolLabel)}</strong> 或 911 报告上面的<strong>雪道名 + 坐标</strong>（雪场红色急救电话亭直拨 <code>${redBox}</code>）。无信号时 911 仍可能漫游接通，iPhone 14+ 支持卫星求救。</p>` +
        `<p class="sos-note-en">Report the <strong>trail name &amp; GPS coordinates</strong> above to <strong>${esc(r.patrolLabel)}</strong> or 911 (red resort emergency phones: dial <code>${redBox}</code>). 911 may roam without signal; iPhone 14+ supports Emergency SOS via satellite.</p>`;
    }
    if (!p) {
      $("sos-coords").textContent = "正在定位 / Locating...";
      ["sos-dms", "sos-alt", "sos-near", "sos-acc"].forEach((id) => ($(id).textContent = "--"));
      return;
    }
    $("sos-coords").textContent = `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`;
    $("sos-dms").textContent = `${toDMS(p.lat, "N", "S")} ${toDMS(p.lng, "E", "W")}`;
    $("sos-alt").textContent = p.alt != null ? `${Math.round(p.alt * FT).toLocaleString()} ft / ${Math.round(p.alt)} m` : "--";
    const locParts = [r ? r.name : "", state.whereEn || state.whereText || "--"].filter(Boolean);
    const cnExtra = state.whereText && state.whereEn && state.whereText !== state.whereEn ? ` (${state.whereText})` : "";
    $("sos-near").textContent = `${locParts.join(" · ")}${cnExtra}`;
    const mtTime = new Date(p.t).toLocaleTimeString("en-US", { timeZone: "America/Denver", hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
    $("sos-acc").textContent = `±${Math.round(p.acc)} m · ${mtTime} MT`;
  }
  function sosText() {
    const p = state.pos;
    if (!p) return "正在定位，请稍候 / Acquiring GPS location, please wait...";
    const r = resortAt(p.lng, p.lat);
    const dms = `${toDMS(p.lat, "N", "S")} ${toDMS(p.lng, "E", "W")}`;
    const elev = p.alt != null ? `${Math.round(p.alt * FT).toLocaleString()} ft / ${Math.round(p.alt)} m` : "--";
    const mtTime = new Date(p.t).toLocaleTimeString("en-US", { timeZone: "America/Denver", hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const resortLine = r ? r.fullName : "Outside Resort / 雪场外";
    const locEn = state.whereEn || "Unknown";
    const locCn = state.whereText || "--";
    return [
      "🆘 SOS 紧急求助 / EMERGENCY SOS — I NEED HELP",
      `雪场 / Resort: ${resortLine}`,
      `位置 / Location: ${locEn} (${locCn})`,
      `坐标 / GPS: ${p.lat.toFixed(5)}, ${p.lng.toFixed(5)} (±${Math.round(p.acc)} m)`,
      `度分秒 / DMS: ${dms}`,
      `海拔 / Elevation: ${elev}`,
      `时间 / Time: ${mtTime} MT`,
      `地图 / Map: https://maps.apple.com/?ll=${p.lat.toFixed(5)},${p.lng.toFixed(5)}&q=SOS`
    ].join("\n");
  }
  $("sos-btn").addEventListener("click", () => { startGps(); fillSos(); $("sos-dialog").showModal(); });
  $("sos-copy").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(sosText()); toast("已复制双语求助信息 / Bilingual SOS copied"); } catch { prompt("复制以下内容 / Copy below:", sosText()); }
  });
  $("sos-share").addEventListener("click", async () => {
    if (navigator.share) { try { await navigator.share({ title: "🆘 SOS 紧急求助 / Emergency SOS", text: sosText() }); } catch { /* cancelled */ } }
    else { try { await navigator.clipboard.writeText(sosText()); toast("已复制双语求助信息 / Bilingual SOS copied"); } catch { /* */ } }
  });

  // ---------------------------------------------------------------- export
  async function exportFile(filename, mime, content) {
    const file = new File([content], filename, { type: mime });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: filename }); return; } catch (e) { if (e.name === "AbortError") return; }
    }
    const url = URL.createObjectURL(file);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  $("export-pins-btn").addEventListener("click", () => {
    if (!state.pins.length) { toast("还没有标记"); return; }
    const wpts = state.pins.map((p) => `<wpt lat="${p.lat}" lon="${p.lng}">${p.ele != null ? `<ele>${p.ele.toFixed(1)}</ele>` : ""}<time>${new Date(p.created).toISOString()}</time><name>${esc(p.name)}</name><type>${esc((PIN_TYPES[p.type] || PIN_TYPES.custom).label)}</type></wpt>`).join("\n");
    exportFile("ski-map-pins.gpx", "application/gpx+xml", `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Ski Map PWA" xmlns="http://www.topografix.com/GPX/1/1">\n${wpts}\n</gpx>\n`);
  });

  $("export-data-btn").addEventListener("click", () => {
    const rid = state.resortId;
    const pick = (arr) => arr.filter((f) => f.properties.resort === rid).map((f) => ({ type: "Feature", properties: f.properties, geometry: f.geometry }));
    const fc = { type: "FeatureCollection", features: [...pick(state.runs), ...pick(state.lifts), ...pick(state.pois)] };
    exportFile(`${rid}-ski-map.geojson`, "application/geo+json", JSON.stringify(fc));
  });

  // ---------------------------------------------------------------- settings dialog
  function syncSlopeRangeUI() {
    const [t1, t2, t3] = settings.slopeRange;
    $("slope-t1").value = t1;
    $("slope-t2").value = t2;
    $("slope-t3").value = t3;
    $("slope-config").classList.toggle("dimmed", !settings.slope);
    const key = `${t1},${t2},${t3}`;
    document.querySelectorAll(".preset-btn[data-slope-preset]").forEach((b) => {
      b.classList.toggle("active", b.dataset.slopePreset === key);
    });
  }

  function updateSlopeRange(nextRange, enableSlope = false) {
    settings.slopeRange = normalizeSlopeRange(nextRange);
    if (enableSlope && !settings.slope) {
      settings.slope = true;
      $("set-slope").checked = true;
    }
    saveSettings();
    syncSlopeRangeUI();
    applyOverlayToggles();
    if (state.selected?.kind === "run") showFeature(state.selected.f, "run");
  }

  function syncModeCardsUI() {
    const cb = $("mode-clean-btn");
    const gb = $("mode-glove-btn");
    if (cb) { cb.classList.toggle("on", !!settings.cleanMode); cb.setAttribute("aria-pressed", String(!!settings.cleanMode)); }
    if (gb) { gb.classList.toggle("on", !!settings.gloveMode); gb.setAttribute("aria-pressed", String(!!settings.gloveMode)); }
    syncFullscreenUI();
  }

  function applyModes() {
    document.documentElement.dataset.clean = settings.cleanMode ? "on" : "off";
    document.documentElement.dataset.glove = settings.gloveMode ? "on" : "off";
    $("clean-exit-btn").classList.toggle("hidden", !settings.cleanMode);
    if (settings.cleanMode) {
      closeFilterMenu();
      $("search-results").classList.add("hidden");
    }
    syncModeCardsUI();
    updateCleanWhere();
    requestAnimationFrame(() => {
      syncHudOffset();
      if (map) map.resize();
      applyMapPadding(true);
    });
  }

  function isStandalonePwa() {
    return Boolean(window.navigator.standalone || window.matchMedia("(display-mode: standalone)").matches);
  }
  function getFullscreenEl() {
    return document.fullscreenElement || document.webkitFullscreenElement || null;
  }
  function canRequestFullscreen() {
    const el = document.documentElement;
    return Boolean(
      (document.fullscreenEnabled || document.webkitFullscreenEnabled) &&
      (el.requestFullscreen || el.webkitRequestFullscreen)
    );
  }
  function syncFullscreenUI() {
    const btn = $("mode-full-btn");
    if (!btn) return;
    const standalone = isStandalonePwa();
    const active = Boolean(getFullscreenEl()) || standalone;
    btn.classList.toggle("on", active);
    btn.setAttribute("aria-pressed", String(active));
    if (standalone) {
      $("mode-full-title").textContent = "已全屏";
      $("mode-full-sub").textContent = "主屏幕全屏中";
    } else if (getFullscreenEl()) {
      $("mode-full-title").textContent = "退出全屏";
      $("mode-full-sub").textContent = "点击还原窗口";
    } else if (!canRequestFullscreen()) {
      $("mode-full-title").textContent = "全屏模式";
      $("mode-full-sub").textContent = "点看主屏引导";
    } else {
      $("mode-full-title").textContent = "全屏模式";
      $("mode-full-sub").textContent = "铺满整块屏幕";
    }
  }

  $("mode-full-btn").addEventListener("click", async () => {
    if (isStandalonePwa()) {
      toast("✅ 当前已从主屏幕全屏打开（搭配「清爽模式」可获得最大视野）", 3200);
      return;
    }
    if (!canRequestFullscreen()) {
      $("info-dialog").close();
      $("install-banner").classList.remove("hidden");
      toast("iPhone Safari 不支持网页全屏：点底部「分享 → 添加到主屏幕」再打开即真全屏", 4500);
      return;
    }
    try {
      if (getFullscreenEl()) {
        await (document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen());
      } else {
        const el = document.documentElement;
        await (el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen());
        $("info-dialog").close();
      }
    } catch {
      toast("当前浏览器限制全屏，建议添加到主屏幕打开", 3200);
    } finally {
      syncFullscreenUI();
    }
  });
  ["fullscreenchange", "webkitfullscreenchange"].forEach((ev) => {
    document.addEventListener(ev, () => {
      syncFullscreenUI();
      requestAnimationFrame(() => syncViewport());
    });
  });

  $("mode-clean-btn").addEventListener("click", () => {
    settings.cleanMode = !settings.cleanMode;
    saveSettings();
    applyModes();
    if (settings.cleanMode) {
      $("info-dialog").close();
      toast("👁 已进入清爽模式 · 点左上角可随时恢复");
    }
  });
  $("clean-exit-btn").addEventListener("click", () => {
    settings.cleanMode = false;
    saveSettings();
    applyModes();
  });
  $("mode-glove-btn").addEventListener("click", () => {
    settings.gloveMode = !settings.gloveMode;
    saveSettings();
    applyModes();
    toast(settings.gloveMode ? "🧤 手套模式已开启：按钮与点击区域已放大" : "已恢复标准按钮尺寸");
  });

  function syncSettingsUI() {
    syncModeCardsUI();
    document.querySelectorAll('#theme-seg input').forEach((i) => (i.checked = i.value === settings.theme));
    document.querySelectorAll('#units-seg input').forEach((i) => (i.checked = i.value === settings.units));
    document.querySelectorAll('#basemap-seg input').forEach((i) => (i.checked = i.value === settings.basemap));
    document.querySelectorAll('#quality-seg input').forEach((i) => (i.checked = i.value === settings.tileQuality));
    $("set-terrain3d").checked = Boolean(state.terrain3d);
    document.querySelectorAll('#exag-seg input').forEach((i) => (i.checked = Number(i.value) === settings.terrainExag));
    $("set-relief").checked = Boolean(settings.eleRelief);
    $("set-pois").checked = settings.showPois;
    $("set-arrows").checked = settings.arrows;
    $("set-slope").checked = settings.slope;
    $("set-skied").checked = settings.showSkied;
    $("set-lastlift").checked = settings.lastLiftAlert;
    $("set-lastlift-time").value = settings.lastLiftTime || "15:00";
    $("set-wakelock").checked = settings.wakeLock;
    $("set-autoswitch").checked = settings.autoSwitch;
    syncSlopeRangeUI();
    $("app-version").textContent = `v${APP_VERSION}`;
  }

  document.querySelectorAll('#theme-seg input').forEach((i) => i.addEventListener("change", () => { settings.theme = i.value; saveSettings(); applyTheme(); }));
  document.querySelectorAll('#units-seg input').forEach((i) => i.addEventListener("change", () => {
    settings.units = i.value;
    saveSettings();
    mountScaleControl();
    updatePoiLabelField();
    refreshUnitsUI();
  }));
  function toggleTerrain3d(nextVal) {
    state.terrain3d = typeof nextVal === "boolean" ? nextVal : !state.terrain3d;
    applyTerrain3d(true);
    toast(state.terrain3d ? "⛰️ 已开启 3D 地形视角（双指可上下倾斜）" : "已切回平面 2D 视角");
  }
  $("terrain-3d-btn").addEventListener("click", () => toggleTerrain3d());
  $("set-terrain3d").addEventListener("change", (e) => toggleTerrain3d(e.target.checked));
  document.querySelectorAll('#exag-seg input').forEach((i) => i.addEventListener("change", () => {
    const v = Number(i.value);
    settings.terrainExag = TERRAIN_EXAG_OPTIONS.includes(v) ? v : 1.5;
    saveSettings();
    if (state.terrain3d && mapReady && map.getSource("terrain-dem")) {
      map._elevationFreeze = false;
      try { map.setTerrain({ source: "terrain-dem", exaggeration: settings.terrainExag }); } catch { /* ignore */ }
      map.triggerRepaint();
      setTimeout(sync3dCenterElevation, 16);
    }
    toast(`⛰️ 3D 相对起伏倍率已设为 ${settings.terrainExag.toFixed(1)}×`);
  }));
  $("set-relief").addEventListener("change", (e) => {
    settings.eleRelief = e.target.checked;
    saveSettings();
    applyEleRelief();
    toast(settings.eleRelief ? "🎨 已开启高度分层设色 + 山体阴影（谷底深蓝灰 → 山顶雪白）" : "已关闭高度分层设色");
  });
  $("set-pois").addEventListener("change", (e) => { settings.showPois = e.target.checked; saveSettings(); applyPoiVisibility(); });
  $("set-arrows").addEventListener("change", (e) => {
    settings.arrows = e.target.checked;
    saveSettings();
    applyOverlayToggles();
    if (settings.arrows && mapReady && map.getZoom() < 13.5) toast("放大到「区域」级别即可看到雪道内方向小三角");
  });
  $("set-slope").addEventListener("change", (e) => {
    settings.slope = e.target.checked;
    saveSettings();
    syncSlopeRangeUI();
    applyOverlayToggles();
    if (settings.slope) {
      const [t1, t2, t3] = settings.slopeRange;
      toast(`坡度高亮已开启：黄 ≥${t1}° · 橙 ≥${t2}° · 红 ≥${t3}°`);
    }
  });
  document.querySelectorAll(".preset-btn[data-slope-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const vals = btn.dataset.slopePreset.split(",").map(Number);
      updateSlopeRange(vals, true);
      toast(`已切换坡度区间：黄 ≥${settings.slopeRange[0]}° · 橙 ≥${settings.slopeRange[1]}° · 红 ≥${settings.slopeRange[2]}°`);
    });
  });
  ["slope-t1", "slope-t2", "slope-t3"].forEach((id) => {
    $(id).addEventListener("change", () => {
      updateSlopeRange([$("slope-t1").value, $("slope-t2").value, $("slope-t3").value], true);
    });
  });
  $("set-wakelock").addEventListener("change", (e) => {
    settings.wakeLock = e.target.checked;
    saveSettings();
    if (settings.wakeLock && !("wakeLock" in navigator)) toast("当前 iOS 版本不支持屏幕常亮（需 iOS 16.4+）");
    updateWakeLock();
  });
  $("set-skied").addEventListener("change", (e) => {
    settings.showSkied = e.target.checked;
    saveSettings();
    updateSkiedLayer();
  });
  $("set-lastlift").addEventListener("change", (e) => {
    settings.lastLiftAlert = e.target.checked;
    saveSettings();
    checkLastLiftReminder();
  });
  $("set-lastlift-time").addEventListener("change", (e) => {
    settings.lastLiftTime = e.target.value;
    saveSettings();
    store.set("lastLiftDismissed", "");
    checkLastLiftReminder();
  });
  $("status-link").addEventListener("click", (e) => {
    if (!navigator.onLine) {
      e.preventDefault();
      toast("当前离线：连接信号或 Wi-Fi 后可查看官方实时雪道开放状态");
    }
  });
  $("set-autoswitch").addEventListener("change", (e) => { settings.autoSwitch = e.target.checked; saveSettings(); });

  function refreshUnitsUI() {
    if (state.pos) {
      $("val-alt").textContent = fmtAlt(state.pos.alt);
      $("val-alt-sub").textContent = fmtAltSecondary(state.pos.alt);
      $("val-speed").textContent = state.pos.speed != null ? fmtSpeed(state.pos.speed) : "--";
    }
    updateWhere(true);
    updateGuide();
    updateTrackUI();
    updateEleLegend();
    if (state.activeRoute?.res?.ok) $("route-summary").textContent = formatRouteSummary(state.activeRoute.res, state.activeRoute);
    if (state.selected) showFeature(state.selected.f, state.selected.kind);
    if ($("nearby-dialog").open && state.nearbyTab === "weather") renderWeatherData(currentResort(), store.get(`weather:${state.resortId}`, null));
  }

  function openSettingsDialog() {
    syncSettingsUI();
    updateResortStats();
    updateSun();
    updatePackInfo();
    $("info-dialog").showModal();
    // Refresh cache counts asynchronously in background so tapping Gear opens in 0 ms even with 2,000+ cached tiles
    updateCacheStats();
  }

  $("offline-btn").addEventListener("click", openSettingsDialog);

  // generic dialog close + light dismiss
  document.querySelectorAll("dialog").forEach((dlg) => {
    dlg.addEventListener("click", (e) => {
      if (e.target === dlg) dlg.close();
      if (e.target.closest("[data-close]")) dlg.close();
    });
  });

  // ---------------------------------------------------------------- data update / topo cache
  $("check-update-btn").addEventListener("click", async () => {
    if (!navigator.onLine) { toast("当前离线，连上网络后再检查"); return; }
    const btn = $("check-update-btn");
    btn.disabled = true;
    btn.textContent = "检查中...";
    try {
      const before = JSON.stringify(state.meta);
      await loadData({ cache: "no-store" });
      toast(JSON.stringify(state.meta) !== before ? "✅ 雪道数据已更新到最新" : "✅ 已经是最新数据");
      updateCacheStats();
    } catch {
      toast("检查失败，请稍后重试");
    } finally {
      btn.disabled = false;
      btn.textContent = "只检查雪道数据更新";
    }
  });

  document.querySelectorAll('#basemap-seg input').forEach((i) => i.addEventListener("change", () => {
    settings.basemap = i.value;
    settings.topo = i.value !== "none";
    saveSettings();
    applyBasemap();
    updatePackInfo();
    updateCacheStats();
  }));
  document.querySelectorAll('#quality-seg input').forEach((i) => i.addEventListener("change", () => {
    settings.tileQuality = i.value;
    saveSettings();
    applyBasemap();
    updatePackInfo();
    updateCacheStats();
  }));

  const lng2x = (lng, z) => Math.floor(((lng + 180) / 360) * 2 ** z);
  const lat2y = (lat, z) => Math.floor(((1 - Math.log(Math.tan(toRad(lat)) + 1 / Math.cos(toRad(lat))) / Math.PI) / 2) * 2 ** z);

  function allDemTileUrls() {
    const set = new Set();
    for (const r of state.resorts) {
      const [w, s, e, n] = r.bbox;
      for (let z = DEM_MIN_Z; z <= DEM_MAX_Z; z++) {
        for (let x = lng2x(w, z); x <= lng2x(e, z); x++) {
          for (let y = lat2y(n, z); y <= lat2y(s, z); y++) {
            set.add(DEM_TILE_URL.replace("{z}", z).replace("{x}", x).replace("{y}", y));
          }
        }
      }
    }
    return [...set];
  }

  let demRunning = false;
  async function downloadDemPack() {
    if (demRunning) return;
    if (!navigator.onLine) { toast("当前离线，连上 Wi-Fi 后再缓存 3D 地形"); return; }
    if (!("caches" in window)) { toast("当前环境不支持离线缓存"); return; }
    demRunning = true;
    const btn = $("dem-cache-btn");
    btn.disabled = true;
    try {
      const urls = allDemTileUrls();
      const cache = await caches.open(DEM_CACHE);
      const todo = [];
      for (const u of urls) if (!(await cache.match(u))) todo.push(u);
      if (!todo.length) {
        toast(`✅ 3D 地形包已全部缓存（${urls.length} 张，飞行模式可用）`, 3200);
      } else {
        let done = 0, failed = 0;
        const total = todo.length;
        btn.textContent = `缓存 3D 0/${total}...`;
        const worker = async () => {
          while (todo.length) {
            const url = todo.shift();
            const resp = await fetchTileWithRetry(url, 2);
            if (resp) {
              try { if (!(await cache.match(url))) await cache.put(url, resp); } catch { if (!(await cache.match(url))) failed++; }
            } else failed++;
            done++;
            btn.textContent = `缓存 3D ${done}/${total}...`;
          }
        };
        await Promise.all(Array.from({ length: 4 }, () => worker()));
        toast(failed ? `⚠️ 3D 地形已缓存 ${urls.length - failed}/${urls.length} 张` : `✅ 3D 地形已全部离线就绪（${urls.length} 张）`, 3500);
      }
    } catch {
      toast("❌ 3D 地形缓存失败，请稍后重试");
    } finally {
      demRunning = false;
      btn.disabled = false;
      btn.textContent = "⛰️ 缓存 3D 地形 (~5 MB)";
      updateCacheStats();
    }
  }
  $("dem-cache-btn").addEventListener("click", downloadDemPack);

  // One-tap offline pack: app shell + latest trail data + selected basemap tiles (std z11-15 or hd z11-16)
  const TOPO_MIN_Z = 11;
  function activeDownloadBasemapId() {
    return settings.basemap !== "none" && BASEMAPS[settings.basemap] ? settings.basemap : "esri-topo";
  }
  function activeMaxZoom() {
    return settings.tileQuality === "hd" ? 16 : 15;
  }
  function allTileUrls(bmId = activeDownloadBasemapId(), maxZ = activeMaxZoom()) {
    const bm = BASEMAPS[bmId] || BASEMAPS["esri-topo"];
    const set = new Set();
    for (const r of state.resorts) {
      const [w, s, e, n] = r.bbox;
      for (let z = TOPO_MIN_Z; z <= maxZ; z++) {
        for (let x = lng2x(w, z); x <= lng2x(e, z); x++) {
          for (let y = lat2y(n, z); y <= lat2y(s, z); y++) {
            set.add(bm.url(z, x, y));
          }
        }
      }
    }
    return [...set];
  }

  let packRunning = false;
  let packCancelled = false;
  async function fetchTileWithRetry(url, retries = 2, shouldCancel = null) {
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (shouldCancel?.()) return null;
      const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 12000) : null;
      try {
        const resp = await fetch(url, { mode: "cors", referrerPolicy: "no-referrer", signal: ctrl?.signal });
        if (resp.ok) return resp;
      } catch { /* retry */ } finally {
        if (timer) clearTimeout(timer);
      }
      if (attempt < retries) await new Promise((res) => setTimeout(res, 250 * (attempt + 1)));
    }
    return null;
  }

  async function downloadOfflinePack() {
    if (packRunning) {
      packCancelled = true;
      return;
    }
    if (!navigator.onLine) { toast("需要联网（建议在酒店 Wi-Fi 下操作）"); return; }
    if (!("caches" in window)) { toast("当前环境不支持离线缓存"); return; }

    const bmId = activeDownloadBasemapId();
    const bm = BASEMAPS[bmId];
    const maxZ = activeMaxZoom();
    const qLabel = maxZ === 16 ? "高清 z16" : "标准 z15";

    packRunning = true;
    packCancelled = false;
    const settingsBtn = $("topo-cache-btn");
    const bannerBtn = $("pack-start");
    if (bannerBtn) bannerBtn.disabled = true;
    if (settingsBtn) settingsBtn.textContent = "⏹ 取消下载（点击可中断）";
    $("pack-cancel").classList.remove("hidden");

    const progress = (txt) => {
      $("topo-progress").textContent = txt;
      $("pack-text").textContent = txt;
      const pct = txt.match(/\d+%/)?.[0];
      if (pct) $("offline-label").textContent = pct;
    };
    $("pack-banner").classList.remove("hidden");

    let finalNote = "";
    try {
      // 1) app shell + latest trail data for all resorts
      progress("正在更新雪道数据... 0%");
      const appFiles = ["./", "./index.html", "./styles.css", "./router.js", "./app.js", "./resorts.json", "./manifest.json", "./vendor/maplibre-gl.js", "./vendor/maplibre-gl.css",
        "./vendor/glyphs/Noto%20Sans%20Regular/0-255.pbf", "./vendor/glyphs/Noto%20Sans%20Bold/0-255.pbf", "./icons/apple-touch-icon.png"];
      await Promise.all(appFiles.map((u) => fetch(u).catch(() => null)));
      await loadData({ cache: "no-store" });
      if (packCancelled) return;

      // 2) Selected basemap tiles for every resort (safe against SW concurrent cache.put on iOS standalone PWA)
      const cache = await caches.open(bm.cache);
      const urls = allTileUrls(bmId, maxZ);
      const todo = [];
      for (const url of urls) if (!(await cache.match(url))) todo.push(url);
      const total = todo.length;
      const already = urls.length - total;
      let done = 0, failed = 0;

      if (total === 0) {
        settings.packAt = Date.now();
        settings.packAtByMap[`${bmId}:${maxZ}`] = settings.packAt;
        finalNote = `✅ ${bm.label}（${qLabel}）全部 ${urls.length} 张已就绪，无需重复下载`;
        progress(finalNote);
        toast(finalNote, 3200);
      } else {
        progress(`下载 ${bm.label} 0% · 0/${total}`);
        const worker = async () => {
          while (todo.length && !packCancelled) {
            const url = todo.shift();
            const resp = await fetchTileWithRetry(url, 2, () => packCancelled);
            if (packCancelled) break;
            if (resp) {
              try {
                if (!(await cache.match(url))) await cache.put(url, resp);
              } catch {
                if (!(await cache.match(url))) failed++;
              }
            } else {
              failed++;
            }
            done++;
            progress(`下载 ${bm.label} ${Math.round((done / total) * 100)}% · ${done}/${total}${failed ? ` · 失败 ${failed}` : ""}`);
          }
        };
        const concurrency = maxZ === 16 ? 6 : 4;
        await Promise.all(Array.from({ length: concurrency }, () => worker()));

        const names = state.resorts.map((r) => r.name).join(" + ");
        if (packCancelled) {
          finalNote = `已暂停下载（${bm.label} 已缓存 ${already + done - failed}/${urls.length} 张，下次会接着下）`;
          progress(finalNote);
          toast("已暂停下载，已缓存的瓦片已保留");
        } else if (failed) {
          finalNote = `⚠️ ${bm.label} 已下载 ${already + done - failed}/${urls.length} 张，${failed} 张失败，再点一次只补下载缺的部分`;
          progress(finalNote);
          toast(finalNote, 4000);
        } else {
          settings.packAt = Date.now();
          settings.packAtByMap[`${bmId}:${maxZ}`] = settings.packAt;
          finalNote = `✅ ${names} · ${bm.label}（${qLabel}）已全部离线就绪 (${urls.length} 张)`;
          progress(finalNote);
          toast(`✅ ${bm.label} 全部离线可用，可以开飞行模式测试了`, 4000);
          setTimeout(() => $("pack-banner").classList.add("hidden"), 3500);
        }
      }
      if (!packCancelled && settings.basemap === "none") {
        settings.basemap = bmId;
        settings.topo = true;
      }
      saveSettings();
      syncSettingsUI();
      applyBasemap();
    } catch (err) {
      finalNote = `❌ 下载出错：${err?.message || "网络或存储受限，请稍后重试"}`;
      progress(finalNote);
      toast(finalNote, 4500);
    } finally {
      packRunning = false;
      $("pack-cancel").classList.add("hidden");
      if (bannerBtn) bannerBtn.disabled = false;
      updatePackInfo();
      if (finalNote) $("topo-progress").textContent = finalNote;
      updateCacheStats();
    }
  }

  $("pack-cancel").addEventListener("click", () => {
    if (packRunning) packCancelled = true;
  });

  function updatePackInfo() {
    const bmId = activeDownloadBasemapId();
    const bm = BASEMAPS[bmId];
    const maxZ = activeMaxZoom();
    const n = allTileUrls(bmId, maxZ).length;
    const estMb = Math.max(1, Math.round((n * bm.kbPerTile) / 1024));
    const qLabel = maxZ === 16 ? "高清 z16" : "标准 z15";
    const ts = settings.packAtByMap?.[`${bmId}:${maxZ}`];
    const when = ts ? `上次完整下载：${new Date(ts).toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" })}` : "尚未下载此档位";
    if (!packRunning) {
      $("topo-cache-btn").textContent = `⬇️ 下载 ${bm.label}（${qLabel} · 约 ${estMb} MB）`;
      $("topo-progress").textContent = `包含 Vail + Beaver Creek 双雪场雪道数据 + ${bm.label}（${n} 张瓦片）。${when}`;
    }
  }

  $("topo-cache-btn").addEventListener("click", downloadOfflinePack);
  $("pack-start").addEventListener("click", downloadOfflinePack);
  $("pack-dismiss").addEventListener("click", () => { $("pack-banner").classList.add("hidden"); store.set("packDismissed", Date.now()); });

  function maybeOfferPack() {
    const dismissed = store.get("packDismissed", 0);
    if (!settings.packAt && navigator.onLine && Date.now() - dismissed > 3 * 86400000) {
      const bmId = activeDownloadBasemapId();
      const bm = BASEMAPS[bmId];
      const maxZ = activeMaxZoom();
      const n = allTileUrls(bmId, maxZ).length;
      const estMb = Math.max(1, Math.round((n * bm.kbPerTile) / 1024));
      $("pack-text").textContent = `📦 一键下载 ${bm.label}${maxZ === 16 ? "高清" : ""}离线地图（约 ${estMb} MB）`;
      $("pack-banner").classList.remove("hidden");
    }
  }

  // ---------------------------------------------------------------- service worker
  let cacheStatsPending = null;
  async function updateCacheStats() {
    if (!("caches" in window)) return;
    if (cacheStatsPending) return cacheStatsPending;
    cacheStatsPending = (async () => {
      try {
        let shell = 0, totalTiles = 0, activeTiles = 0, demTiles = 0;
        const bmId = activeDownloadBasemapId();
        const bm = BASEMAPS[bmId];
        const names = await caches.keys();
        const counts = await Promise.all(names.map(async (name) => {
          const c = await caches.open(name);
          return [name, (await c.keys()).length];
        }));
        for (const [name, n] of counts) {
          if (name.includes("tiles")) {
            totalTiles += n;
            if (name === bm.cache) activeTiles = n;
            if (name === DEM_CACHE) demTiles = n;
          } else {
            shell += n;
          }
        }
        $("stat-cache").textContent = shell + totalTiles;
        const demBtn = $("dem-cache-btn");
        if (demBtn && !demRunning) {
          const demNeed = allDemTileUrls().length;
          demBtn.textContent = demTiles >= demNeed && demNeed > 0
            ? `⛰️ 3D 地形已离线 ✅ (${demTiles}/${demNeed})`
            : demTiles > 0
              ? `⛰️ 缓存 3D 地形 (${demTiles}/${demNeed})`
              : "⛰️ 缓存 3D 地形 (~5 MB)";
        }
        const offline = !navigator.onLine;
        const pill = $("offline-status");
        const need = allTileUrls(bmId, activeMaxZoom()).length;
        const tileNote = activeTiles >= need && need > 0
          ? `${bm.label} ✅ (${activeTiles}/${need} 张)`
          : activeTiles > 0
            ? `${bm.label} 已缓存 ${activeTiles}/${need} 张`
            : `${bm.label} 未下载（可点下方一键下载）`;
        if (shell >= 15) {
          pill.classList.toggle("ready", !offline);
          pill.classList.toggle("offline", offline);
          $("offline-label").textContent = offline ? "离线运行" : "离线就绪";
          $("dialog-sw-status").textContent = offline
            ? `📴 离线运行中 · 矢量雪道/App ✅ (${shell} 文件) · ${tileNote}`
            : `✅ 矢量雪道/App 已离线 (${shell} 文件) · ${tileNote}`;
        } else {
          $("offline-label").textContent = "缓存中";
        }
      } catch { /* ignore */ } finally {
        cacheStatsPending = null;
      }
    })();
    return cacheStatsPending;
  }

  async function registerSW() {
    if (!("serviceWorker" in navigator)) {
      $("offline-label").textContent = "无离线";
      $("dialog-sw-status").textContent = "当前浏览器不支持 Service Worker，请用 Safari 通过 HTTPS 打开。";
      return;
    }
    try {
      const reg = await navigator.serviceWorker.register("./sw.js");
      const showUpdate = (w) => {
        $("update-banner").classList.remove("hidden");
        $("update-apply").onclick = () => w.postMessage({ type: "SKIP_WAITING" });
      };
      if (reg.waiting && navigator.serviceWorker.controller) showUpdate(reg.waiting);
      reg.addEventListener("updatefound", () => {
        const w = reg.installing;
        w?.addEventListener("statechange", () => {
          if (w.state === "installed") navigator.serviceWorker.controller ? showUpdate(w) : updateCacheStats();
        });
      });
      let reloading = false;
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (reloading) return;
        reloading = true;
        location.reload();
      });
      await navigator.serviceWorker.ready;
      setTimeout(updateCacheStats, 800);
      setTimeout(maybeOfferPack, 1500);
      setInterval(() => { if (navigator.onLine && !document.hidden) reg.update().catch(() => {}); }, 30 * 60 * 1000);
    } catch (err) {
      console.warn("SW registration failed", err);
      $("offline-label").textContent = "需 HTTPS";
    }
  }
  window.addEventListener("online", updateCacheStats);
  window.addEventListener("offline", updateCacheStats);

  $("refresh-cache-btn").addEventListener("click", async () => {
    if (!navigator.onLine) { toast("离线状态下请勿清空缓存！"); return; }
    if (!confirm("清空所有缓存并重新下载？（标记和轨迹不会丢失）")) return;
    for (const k of await caches.keys()) await caches.delete(k);
    for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
    location.reload();
  });

  // ---------------------------------------------------------------- install hint & deep links
  function maybeShowInstallHint() {
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const standalone = navigator.standalone || matchMedia("(display-mode: standalone)").matches;
    if (ios && !standalone && !store.get("installDismissed", false)) $("install-banner").classList.remove("hidden");
    $("install-dismiss").addEventListener("click", () => { $("install-banner").classList.add("hidden"); store.set("installDismissed", true); });
  }

  function dismissWelcome() {
    store.set("welcomeDismissed", true);
    const dlg = $("welcome-dialog");
    if (dlg?.open) dlg.close();
  }

  function maybeShowWelcome() {
    if (store.get("welcomeDismissed", false)) return;
    if (document.querySelector("dialog[open]")) return;
    const dlg = $("welcome-dialog");
    if (!dlg || dlg.open) return;
    const packBtn = $("welcome-pack-btn");
    const setBtn = $("welcome-settings-btn");
    const bmId = activeDownloadBasemapId();
    const bm = BASEMAPS[bmId];
    const maxZ = activeMaxZoom();
    const hasCurrentPack = Boolean(settings.packAtByMap?.[`${bmId}:${maxZ}`]);
    const showPack = !hasCurrentPack && navigator.onLine;
    if (packBtn) {
      packBtn.classList.toggle("hidden", !showPack);
      if (showPack) {
        const n = allTileUrls(bmId, maxZ).length;
        const estMb = Math.max(1, Math.round((n * bm.kbPerTile) / 1024));
        packBtn.textContent = `⬇️ 一键下载${maxZ === 16 ? "高清" : ""}离线地图（约 ${estMb} MB）`;
      }
    }
    if (setBtn) {
      setBtn.classList.toggle("primary-btn", !showPack);
      setBtn.classList.toggle("secondary-btn", showPack);
    }
    dlg.showModal();
  }

  $("welcome-dialog").addEventListener("close", () => store.set("welcomeDismissed", true));
  $("welcome-ok-btn").addEventListener("click", dismissWelcome);
  $("welcome-pack-btn").addEventListener("click", () => {
    dismissWelcome();
    downloadOfflinePack();
  });
  $("welcome-settings-btn").addEventListener("click", () => {
    dismissWelcome();
    openSettingsDialog();
  });

  function handleHash() {
    if (location.hash.length <= 1) return false;
    let moved = false;
    const params = new URLSearchParams(location.hash.slice(1));
    const pin = params.get("pin");
    const resort = params.get("resort");
    if (resort && state.resortById[resort]) switchResort(resort, { fly: false, silent: true });
    if (pin) {
      const [lat, lng, type, ...rest] = pin.split(",");
      const name = rest.join(",").trim() || "共享标记";
      const la = parseFloat(lat), ln = parseFloat(lng);
      if (Number.isFinite(la) && Number.isFinite(ln)) {
        const exists = state.pins.find((p) => Math.abs(p.lat - la) < 1e-6 && Math.abs(p.lng - ln) < 1e-6);
        if (exists || confirm(`添加朋友分享的标记 “${name}”？`)) {
          const p = exists || addPin({ lng: ln, lat: la, name, type: PIN_TYPES[type] ? type : "meet" });
          const r = resortAt(ln, la);
          if (r) switchResort(r.id, { fly: false, silent: true, center: [ln, la] });
          map.jumpTo({ center: [ln, la], zoom: 15.5 });
          startTargetForPin(p);
          moved = true;
        }
      }
    }
    history.replaceState(null, "", location.pathname + location.search);
    return moved;
  }

  // ---------------------------------------------------------------- map setup
  let scaleControl = null;

  function mountScaleControl() {
    if (!map) return;
    if (scaleControl) map.removeControl(scaleControl);
    scaleControl = new maplibregl.ScaleControl({ maxWidth: 100, unit: imperial() ? "imperial" : "metric" });
    map.addControl(scaleControl, "bottom-left");
    const slot = $("scale-slot");
    if (slot && scaleControl._container) {
      slot.innerHTML = "";
      slot.appendChild(scaleControl._container);
    }
  }

  function setupMap() {
    const r = currentResort();
    map = new maplibregl.Map({
      container: "map",
      style: buildStyle(),
      center: r.center,
      zoom: r.zoom,
      minZoom: 10.5,
      maxZoom: 18,
      maxBounds: resortMaxBounds(r),
      pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
      attributionControl: false,
      dragRotate: true,
      pitchWithRotate: false,
      maxPitch: 0,
      localIdeographFontFamily: "'PingFang SC', 'Hiragino Sans GB', 'Noto Sans CJK SC', sans-serif"
    });
    map.touchZoomRotate.enableRotation();
    map.touchPitch.disable(); // flat 2D only, never tilt into 3D
    mountScaleControl();

    const canvas = map.getCanvas();
    canvas.addEventListener("webglcontextlost", (e) => {
      e.preventDefault();
      if (state.terrain3d) {
        cancelTerrainPending();
        state.terrain3d = false;
        terrainBusy = false;
        terrainApplied = false;
        syncTerrain3dUI();
        try { if (map.getTerrain()) map.setTerrain(null); } catch { /* ignore */ }
        try { if (map.getSource("terrain-dem")) map.removeSource("terrain-dem"); } catch { /* ignore */ }
      }
    });
    canvas.addEventListener("webglcontextrestored", () => {
      if (!mapReady) return;
      addMapImages();
      map.touchPitch.disable();
      map.setMaxPitch(state.terrain3d ? 52 : 0);
      map.setMaxZoom(state.terrain3d ? 14.6 : 18);
      map.triggerRepaint();
      toast("地图渲染已自动恢复");
    });

    map.on("moveend", sync3dCenterElevation);
    map.on("idle", sync3dCenterElevation);

    map.on("dragstart", () => {
      userMovedMap = true;
      interruptTerrainByUser();
      cancelLongPress();
      if (state.follow) { state.follow = false; updateGpsButton(); }
    });
    // A manual two-finger rotate while in heading mode drops back to plain follow (Google Maps behaviour)
    map.on("rotatestart", (e) => {
      if (e.originalEvent) { userMovedMap = true; interruptTerrainByUser(); }
      if (e.originalEvent && state.headingUp) { state.headingUp = false; updateGpsButton(); }
    });
    map.on("zoomstart", (e) => {
      if (e.originalEvent) { userMovedMap = true; interruptTerrainByUser(); }
    });
    map.on("zoomend", updateZoomButtons);
    map.on("rotate", () => {
      $("reset-north-btn").classList.toggle("hidden", Math.abs(map.getBearing()) < 3);
      $("reset-north-btn").querySelector(".north-needle").style.transform = `rotate(${-map.getBearing()}deg)`;
      if (state.coneEl && state.heading != null) state.coneEl.style.transform = `rotate(${state.heading - map.getBearing()}deg)`;
      if (state.target) updateGuide();
    });

    map.on("click", (e) => {
      if (state.suppressClick) { state.suppressClick = false; return; }
      $("search-results").classList.add("hidden");
      closeFilterMenu();
      const padPx = settings.gloveMode ? 20 : 10;
      const box = [[e.point.x - padPx, e.point.y - padPx], [e.point.x + padPx, e.point.y + padPx]];
      const order = ["pins-icon", "pois-icon", "pois-dot", "lift-base-icon", "lift-base-dot", "lifts-line", "runs-line", "runs-area"];
      const layers = order.filter((id) => map.getLayer(id) && (map.getLayoutProperty(id, "visibility") || "visible") === "visible");
      const hits = map.queryRenderedFeatures(box, { layers });
      if (!hits.length) { hideFeature(); return; }
      hits.sort((a, b) => order.indexOf(a.layer.id) - order.indexOf(b.layer.id));
      const top = hits[0];
      if (top.layer.id === "pins-icon") {
        const f = pinsFC().features.find((x) => x.properties.pid === top.properties.pid);
        if (f) showFeature(f, "pin");
        return;
      }
      const f = state.byFid.get(top.properties.fid);
      if (!f) return;
      const kind = top.layer.id.startsWith("lift") ? "lift" : top.layer.id.startsWith("pois") ? "poi" : "run";
      showFeature(f, kind);
    });

    // long-press (touch) and right-click (desktop) to drop a pin
    map.on("touchstart", (e) => {
      if (e.originalEvent.touches.length !== 1) { cancelLongPress(); return; }
      lpPoint = e.point;
      const ll = e.lngLat;
      cancelLongPress();
      lpTimer = setTimeout(() => {
        lpTimer = null;
        state.suppressClick = true;
        navigator.vibrate?.(25);
        openPinDialog({ lng: ll.lng, lat: ll.lat, source: "长按位置" });
      }, 600);
    });
    map.on("touchmove", (e) => {
      if (lpTimer && lpPoint && Math.hypot(e.point.x - lpPoint.x, e.point.y - lpPoint.y) > 10) cancelLongPress();
    });
    map.on("touchend", cancelLongPress);
    map.on("touchcancel", cancelLongPress);
    map.on("zoomstart", cancelLongPress);
    map.on("contextmenu", (e) => openPinDialog({ lng: e.lngLat.lng, lat: e.lngLat.lat, source: "右键位置" }));

    map.on("load", async () => {
      mapReady = true;
      addMapImages();
      map.on("styleimagemissing", (e) => {
        if (/^(tri-|poi-|pin-)/.test(String(e.id))) addMapImages();
      });
      applyTheme();
      applyFilter();
      applyOverlayToggles();
      applyBasemap();
      applyEleRelief();
      syncTerrain3dUI();
      applyPoiVisibility();
      updatePoiLabelField();
      updateZoomButtons();
      syncViewport();
      if ("ResizeObserver" in window) {
        const ro = new ResizeObserver(() => {
          syncHudOffset();
          applyMapPadding(true);
        });
        [$("chip-row"), $("guide-bar"), document.querySelector(".telemetry-bar")].forEach((el) => ro.observe(el));
      }
      window.addEventListener("resize", () => syncViewport(true));
      window.visualViewport?.addEventListener("resize", () => syncViewport(true));
      window.addEventListener("pageshow", () => {
        syncViewport(true);
        setTimeout(() => syncViewport(true), 200);
      });
      window.addEventListener("orientationchange", () => setTimeout(() => syncViewport(), 250));
      document.addEventListener("focusout", () => setTimeout(() => {
        if (window.scrollX || window.scrollY) window.scrollTo(0, 0);
        syncAppHeight();
        const ch = map?.getContainer()?.clientHeight || 0;
        if (ch && lastViewportH && Math.abs(ch - lastViewportH) > 4) syncViewport();
      }, 150));
      window.addEventListener("scroll", () => {
        const f = document.activeElement;
        if (!(f && /^(INPUT|TEXTAREA|SELECT)$/.test(f.tagName)) && (window.scrollX || window.scrollY)) {
          window.scrollTo(0, 0);
        }
      }, { passive: true });
      map.getSource("pins").setData(pinsFC());
      updateTrackSource();
      await loadData();
      const hashMoved = handleHash();
      syncViewport();
      if (!hashMoved && !state.target && !state.follow && state.runs.length) {
        map.fitBounds(resortContentBounds(state.resortId), { padding: 8, bearing: 0, duration: 0 });
      }
      setTimeout(() => syncViewport(true), 180);
      setTimeout(() => syncViewport(true), 550);
      updateGuide();
      if (state.target) startGps();
      loadWeather(state.resortId, false);
      registerSW();
      if (!hashMoved) setTimeout(maybeShowWelcome, 650);
    });
  }

  // ---------------------------------------------------------------- boot
  async function boot() {
    syncAppHeight();
    applyTheme();
    applyModes();
    let cfg;
    try {
      cfg = await fetch("./resorts.json").then((r) => r.json());
    } catch {
      toast("无法加载雪场配置，请联网后重试");
      return;
    }
    state.resorts = cfg.resorts;
    state.resortById = Object.fromEntries(cfg.resorts.map((r) => [r.id, r]));
    if (!state.resortById[state.resortId]) state.resortId = cfg.resorts[0].id;
    renderResortSelect();
    renderZoneChips();
    updateSun();
    checkLastLiftReminder();
    setInterval(() => { if (!document.hidden) { updateSun(); checkLastLiftReminder(); } }, 60000);
    syncSettingsUI();
    syncFilterUI();
    updateTrackUI();
    updateGpsButton();
    maybeShowInstallHint();
    setupMap();
  }

  // Block iOS Safari webpage pinch-zoom & Ctrl+wheel page zoom so gestures only zoom the map
  ["gesturestart", "gesturechange", "gestureend"].forEach((ev) => {
    document.addEventListener(ev, (e) => e.preventDefault(), { passive: false });
  });
  document.addEventListener("touchmove", (e) => {
    if (e.touches.length > 1 && !e.target.closest("#map")) e.preventDefault();
  }, { passive: false });
  document.addEventListener("wheel", (e) => {
    if (e.ctrlKey && !e.target.closest("#map")) e.preventDefault();
  }, { passive: false });

  boot();
})();
