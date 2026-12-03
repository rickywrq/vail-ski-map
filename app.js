(() => {
  "use strict";

  const APP_VERSION = "2.8.1";
  const FT = 3.28084;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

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

  const settings = Object.assign(
    { theme: "auto", units: "imperial", showPois: true, wakeLock: false, autoSwitch: true, topo: false, arrows: false, slope: false, slopeRange: [18, 24, 30] },
    store.get("settings", {})
  );
  function normalizeSlopeRange(raw) {
    const arr = Array.isArray(raw) && raw.length === 3 ? raw.map((v) => Math.round(Number(v))) : [18, 24, 30];
    const t1 = Math.max(6, Math.min(38, Number.isFinite(arr[0]) ? arr[0] : 18));
    const t2 = Math.max(t1 + 2, Math.min(42, Number.isFinite(arr[1]) ? arr[1] : t1 + 6));
    const t3 = Math.max(t2 + 2, Math.min(45, Number.isFinite(arr[2]) ? arr[2] : t2 + 6));
    return [t1, t2, t3];
  }
  settings.slopeRange = normalizeSlopeRange(settings.slopeRange);
  const saveSettings = () => store.set("settings", settings);

  const emptyTrack = () => ({ segments: [], startedAt: null, activeMs: 0, stats: { dist: 0, vert: 0, maxSpd: 0, runs: 0, top: null }, run: { ref: null, down: 0, up: 0 } });

  const state = {
    resorts: [],
    resortById: {},
    resortId: store.get("resort", "vail"),
    meta: null,
    byFid: new Map(),
    runs: [],
    lifts: [],
    pois: [],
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
    lastHeadingEase: 0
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

  function diffFilterExpr(key) {
    return {
      green: ["in", ["get", "difficulty"], ["literal", ["novice", "easy"]]],
      blue: ["==", ["get", "difficulty"], "intermediate"],
      black: ["==", ["get", "difficulty"], "advanced"],
      "double-black": ["==", ["get", "difficulty"], "expert"]
    }[key];
  }

  function applySlopeStyle() {
    if (!mapReady) return;
    const [t1, t2, t3] = normalizeSlopeRange(settings.slopeRange);
    const t = resolvedTheme();
    const p = PAL[t];
    const d = diffFilterExpr(state.filter);
    const line = ["==", ["geometry-type"], "LineString"];
    const lf = d ? ["all", line, d] : line;

    // 2-deg even bins: subtract 1 so odd thresholds like 15/25/35 align cleanly with straddling bins
    const b1 = t1 - 1;
    const b2 = Math.max(b1 + 1, t2 - 1);
    const b3 = Math.max(b2 + 1, t3 - 1);

    const steepCond = [">=", ["get", "deg"], b1];
    map.setFilter("steep-halo", d ? ["all", d, steepCond] : steepCond);
    map.setPaintProperty("steep-halo", "line-color", ["step", ["get", "deg"], "#facc15", b2, "#f97316", b3, "#dc2626"]);

    map.setFilter("slope-labels", ["all", lf, ["has", "max_deg"], [">=", ["get", "max_deg"], Math.max(8, t1)], [">=", ["coalesce", ["get", "len_m"], 0], 120]]);
    map.setPaintProperty("slope-labels", "text-color", t === "dark"
      ? ["step", ["get", "max_deg"], p.lUnk, t1, "#fde047", t2, "#fb923c", t3, "#f87171"]
      : ["step", ["get", "max_deg"], p.lUnk, t1, "#b45309", t2, "#c2410c", t3, "#b91c1c"]);
  }

  function applyOverlayToggles() {
    if (!mapReady) return;
    const vis = (on) => (on ? "visible" : "none");
    map.setLayoutProperty("run-arrows", "visibility", vis(settings.arrows));
    map.setLayoutProperty("lift-arrows", "visibility", vis(settings.arrows));
    map.setLayoutProperty("steep-halo", "visibility", vis(settings.slope));
    map.setLayoutProperty("slope-labels", "visibility", vis(settings.slope));
    applySlopeStyle();
  }

  function applyTheme() {
    const t = resolvedTheme();
    document.documentElement.dataset.theme = t;
    $("meta-theme-color").content = t === "dark" ? "#0b1220" : "#0f2744";
    if (!mapReady) return;
    const p = PAL[t];
    const set = (id, prop, val) => { if (map.getLayer(id)) map.setPaintProperty(id, prop, val); };
    set("bg", "background-color", p.bg);
    set("topo", "raster-opacity", p.topoOpacity);
    set("topo", "raster-brightness-max", p.topoBright);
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
        topo: { type: "raster", tiles: ["https://a.tile.opentopomap.org/{z}/{x}/{y}.png"], tileSize: 256, maxzoom: 15 },
        runs: empty(), lifts: empty(), liftBases: empty(), pois: empty(), pins: empty(), steep: empty(),
        track: empty(), target: empty(), accuracy: empty(), highlight: empty()
      },
      layers: [
        { id: "bg", type: "background", paint: { "background-color": p.bg } },
        { id: "topo", type: "raster", source: "topo", layout: { visibility: "none" }, paint: { "raster-opacity": p.topoOpacity } },
        { id: "runs-area", type: "fill", source: "runs", filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": diffExpr(p.easy, p.inter, p.adv, p.exp, p.unk), "fill-opacity": p.area } },
        { id: "accuracy-fill", type: "fill", source: "accuracy", paint: { "fill-color": "#2563eb", "fill-opacity": 0.13 } },
        { id: "accuracy-line", type: "line", source: "accuracy", paint: { "line-color": "#2563eb", "line-width": 1.2, "line-opacity": 0.45 } },
        { id: "runs-casing", type: "line", source: "runs", filter: lineOnly, layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": p.casing, "line-width": ["interpolate", ["linear"], ["zoom"], 11, 3.0, 13.5, 6.4, 15, 8.8, 17, 11.4], "line-opacity": 0.9 } },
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
        { id: "target-line", type: "line", source: "target", paint: { "line-color": p.target, "line-width": 3, "line-dasharray": [1.5, 1.5] } },
        // Lift bottom stations: compact dot when zoomed out, gondola icon badge when zoomed in (>= 13.8)
        { id: "lift-base-dot", type: "circle", source: "liftBases", minzoom: 12.2, maxzoom: 13.8, paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 12.2, 3.2, 13.8, 4.8], "circle-color": p.lift, "circle-stroke-color": p.liftCasing, "circle-stroke-width": 1.8 } },
        { id: "runs-labels", type: "symbol", source: "runs", minzoom: 13, filter: ["all", lineOnly, ["!=", ["get", "name"], ""]], layout: { "symbol-placement": "line", "text-field": ["get", "name"], "text-font": ["Noto Sans Regular"], "text-size": ["interpolate", ["linear"], ["zoom"], 13, 10.5, 16, 13], "text-max-angle": 35, "symbol-spacing": 240 }, paint: { "text-color": diffExpr(p.lEasy, p.lInter, p.lAdv, p.lExp, p.lUnk), "text-halo-color": p.halo, "text-halo-width": 2 } },
        { id: "slope-labels", type: "symbol", source: "runs", minzoom: 13.8, filter: ["all", lineOnly, ["has", "max_deg"], [">=", ["get", "max_deg"], 12], [">=", ["coalesce", ["get", "len_m"], 0], 120]], layout: { visibility: "none", "symbol-placement": "line-center", "text-field": ["concat", ["to-string", ["round", ["get", "max_deg"]]], "°"], "text-font": ["Noto Sans Bold"], "text-size": ["interpolate", ["linear"], ["zoom"], 14, 10.5, 16, 12.5], "text-offset": [0, 1.15], "text-keep-upright": true }, paint: { "text-color": ["step", ["get", "max_deg"], p.lUnk, 25, "#b45309", 30, "#c2410c", 35, "#b91c1c"], "text-halo-color": p.halo, "text-halo-width": 2 } },
        { id: "lifts-labels", type: "symbol", source: "lifts", minzoom: 12, filter: ["!=", ["get", "label"], ""], layout: { "symbol-placement": "line", "text-field": ["get", "label"], "text-font": ["Noto Sans Bold"], "text-size": ["interpolate", ["linear"], ["zoom"], 12, 11, 15, 13.5], "symbol-spacing": 260 }, paint: { "text-color": p.liftText, "text-halo-color": p.halo, "text-halo-width": 2.2 } },
        // POIs & Lift Bases: distinct non-conflicting dots (z12.4-13.8), then crisp category icon badges (z >= 13.8, never culled by labels)
        { id: "pois-dot", type: "circle", source: "pois", minzoom: 12.4, maxzoom: 13.8, filter: ["!=", ["get", "category"], "lift_station"], paint: { "circle-radius": ["match", ["get", "category"], ["patrol", "aed"], 4.6, "peak", 4.4, 3.6], "circle-color": ["match", ["get", "category"], "peak", POI_COLORS.peak, "lodge", POI_COLORS.lodge, "patrol", POI_COLORS.patrol, "aed", POI_COLORS.aed, "toilets", POI_COLORS.toilets, "parking", POI_COLORS.parking, POI_COLORS.viewpoint], "circle-stroke-color": ["match", ["get", "category"], ["patrol", "aed"], "#dc2626", p.casing], "circle-stroke-width": ["match", ["get", "category"], ["patrol", "aed"], 2.3, 1.6] } },
        { id: "pois-icon", type: "symbol", source: "pois", minzoom: 13.8, filter: ["!=", ["get", "category"], "lift_station"], layout: { "symbol-sort-key": ["match", ["get", "category"], "patrol", 6, "aed", 6, "peak", 5, "toilets", 4, "parking", 3, "viewpoint", 2, 1], "icon-image": ["match", ["get", "category"], "peak", "poi-peak", "lodge", "poi-lodge", "patrol", "poi-patrol", "aed", "poi-aed", "toilets", "poi-toilets", "parking", "poi-parking", "poi-viewpoint"], "icon-size": ["interpolate", ["linear"], ["zoom"], 13.8, 0.7, 15.5, 0.92, 17, 1.06], "icon-allow-overlap": true, "icon-ignore-placement": true }, paint: {} },
        { id: "lift-base-icon", type: "symbol", source: "liftBases", minzoom: 13.8, layout: { "icon-image": "poi-lift-light", "icon-size": ["interpolate", ["linear"], ["zoom"], 13.8, 0.76, 16, 1.0], "icon-allow-overlap": true, "icon-ignore-placement": true } },
        { id: "pois-labels", type: "symbol", source: "pois", minzoom: 14.0, filter: ["all", ["!=", ["get", "name"], ""], ["!=", ["get", "category"], "lift_station"]], layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Bold"], "text-size": 11.2, "text-offset": [0, 1.35], "text-anchor": "top", "text-optional": true }, paint: { "text-color": p.poiText, "text-halo-color": p.halo, "text-halo-width": 2 } },
        // User pins: teardrop map pins with icons (always visible, never culled)
        { id: "pins-icon", type: "symbol", source: "pins", layout: { "icon-image": ["match", ["get", "type"], "meet", "pin-meet", "parking", "pin-parking", "food", "pin-food", "pin-custom"], "icon-anchor": "bottom", "icon-size": ["interpolate", ["linear"], ["zoom"], 11, 0.85, 15, 1.05], "icon-allow-overlap": true, "icon-ignore-placement": true } },
        { id: "pins-labels", type: "symbol", source: "pins", layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Bold"], "text-size": 12.5, "text-offset": [0, 0.35], "text-anchor": "top", "text-allow-overlap": true, "text-ignore-placement": true }, paint: { "text-color": p.pinText, "text-halo-color": p.halo, "text-halo-width": 2.4 } }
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

  function applyTopo() {
    if (mapReady) map.setLayoutProperty("topo", "visibility", settings.topo ? "visible" : "none");
    $("topo-toggle-btn").textContent = settings.topo ? "隐藏等高线底图" : "显示等高线底图";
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
    for (const f of [...runs, ...lifts, ...pois]) {
      f.bbox = bboxOf(geomCoords(f.geometry));
      state.byFid.set(f.properties.fid, f);
    }
    for (const f of lifts) {
      const n = f.properties.name || "";
      f.properties.label = n.replace(/ Express Lift$/i, " Express").replace(/ Lift$/i, "");
    }
    state.runs = runs;
    state.lifts = lifts;
    state.pois = pois;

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
      const d = DIFF[f.properties.difficulty] || DIFF.unknown;
      add(f, "run", d.label.replace(/ (Novice|Easy)$/, ""), d.cls || "unknown");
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
    return [[w - 0.07, s - 0.05], [e + 0.07, n + 0.05]];
  }

  function switchResort(id, { fly = true, silent = false, center = null } = {}) {
    const r = state.resortById[id];
    if (!r) return;
    const changed = id !== state.resortId;
    state.resortId = id;
    store.set("resort", id);
    $("resort-select").value = id;
    renderZoneChips();
    updateResortStats();
    updateSun();
    if (!mapReady) return;
    map.setMaxBounds(null);
    const cam = { center: center || r.center, zoom: center ? Math.max(map.getZoom(), 14.5) : r.zoom, bearing: 0 };
    const done = () => map.setMaxBounds(resortMaxBounds(r));
    if (fly && changed) {
      map.once("moveend", done);
      map.flyTo({ ...cam, duration: 1400 });
    } else {
      map.jumpTo(cam);
      done();
    }
    if (changed && !silent) toast(`已切换到 ${r.fullName}`);
  }

  function updateSun() {
    const r = currentResort();
    if (!r) return;
    const { sunrise, sunset } = sunTimes(new Date(), r.center[1], r.center[0]);
    const f = (d) => d.toLocaleTimeString("en-US", { timeZone: r.timezone, hour: "numeric", minute: "2-digit" });
    $("sun-info").textContent = `☀️ 今日 ${r.name}：日出 ${f(sunrise)} · 日落 ${f(sunset)}（Mountain Time）`;
  }

  // ---------------------------------------------------------------- feature card
  function describeFeature(f, kind) {
    const p = f.properties || {};
    const out = { badgeCls: "", badge: "", title: "", parts: [] };
    if (kind === "run") {
      const d = DIFF[p.difficulty] || DIFF.unknown;
      out.badgeCls = d.cls;
      out.badge = d.label;
      out.title = p.name || "未命名雪道";
      if (f.geometry.type === "LineString") out.parts.push(`长度 ${fmtDist(p.len_m ?? lineLength(f.geometry.coordinates))}`);
      if (p.drop_m != null) out.parts.push(`落差 ${fmtAlt(p.drop_m)}`);
      if (p.avg_deg != null) out.parts.push(`平均坡度 ${Math.round(p.avg_deg)}°`);
      if (p.max_deg != null) out.parts.push(`最陡 ${Math.round(p.max_deg)}°${p.max_deg >= settings.slopeRange[2] ? " ⚠️" : ""}`);
      if (p.ele_top != null) out.parts.push(`${fmtAlt(p.ele_top)} → ${fmtAlt(p.ele_bottom)}`);
      if (p.grooming) out.parts.push(`压雪 ${p.grooming}`);
      if (p.gladed === "yes") out.parts.push("树林道 Glades");
      if (p.piste_type && p.piste_type !== "downhill") out.parts.push(p.piste_type);
    } else if (kind === "lift") {
      out.badgeCls = "lift";
      out.badge = "🚡 LIFT";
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
      out.title = p.name;
      if (p.created) out.parts.push(`添加于 ${new Date(p.created).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}`);
      if (p.ele != null) out.parts.push(`海拔 ${fmtAlt(p.ele)}`);
    } else {
      out.badgeCls = `cat-${p.category || "viewpoint"}`;
      out.badge = POI_CAT[p.category] || p.category;
      out.title = p.name || POI_CAT[p.category] || "地标";
      if (p.ele_m != null) out.parts.push(`海拔 ${fmtAlt(p.ele_m)}`);
    }
    return out;
  }

  function showFeature(f, kind) {
    state.selected = { f, kind };
    const d = describeFeature(f, kind);
    const badge = $("feature-badge");
    badge.className = `diff-pill ${d.badgeCls}`;
    badge.textContent = d.badge;
    $("feature-title").textContent = d.title;

    const anchor = featureAnchor(f);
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

    $("feature-goto").textContent = kind === "lift" ? "🧭 去缆车下站" : kind === "run" ? "🧭 去雪道入口" : "🧭 导航过去";
    $("feature-pin").textContent = kind === "pin" ? "📤 分享" : "📍 标记此处";
    $("feature-extra").classList.toggle("hidden", kind !== "pin");
    $("feature-card").classList.remove("hidden");

    const hl = f.geometry.type === "LineString" ? [{ type: "Feature", properties: {}, geometry: f.geometry }] : [];
    map.getSource("highlight").setData({ type: "FeatureCollection", features: hl });
  }

  function hideFeature() {
    state.selected = null;
    $("feature-card").classList.add("hidden");
    if (mapReady) map.getSource("highlight").setData({ type: "FeatureCollection", features: [] });
  }

  $("feature-close").addEventListener("click", hideFeature);
  $("feature-goto").addEventListener("click", () => {
    if (!state.selected) return;
    const { f, kind } = state.selected;
    const a = featureAnchor(f);
    const d = describeFeature(f, kind);
    const ele = kind === "pin" ? f.properties.ele : f.properties.ele_m ?? null;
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
    const a = featureAnchor(f);
    openPinDialog({ lng: a[0], lat: a[1], source: describeFeature(f, kind).title, name: describeFeature(f, kind).title, ele: f.properties.ele_m ?? null });
  });
  $("feature-extra").addEventListener("click", () => {
    if (state.selected?.kind === "pin") {
      deletePin(state.selected.f.properties.pid);
      hideFeature();
    }
  });

  // ---------------------------------------------------------------- filter
  function applyFilter(key) {
    state.filter = key;
    const line = ["==", ["geometry-type"], "LineString"];
    const poly = ["==", ["geometry-type"], "Polygon"];
    const d = diffFilterExpr(key);
    const lf = d ? ["all", line, d] : line;
    map.setFilter("runs-casing", lf);
    map.setFilter("runs-line", lf);
    map.setFilter("runs-area", d ? ["all", poly, d] : poly);
    map.setFilter("runs-labels", ["all", lf, ["!=", ["get", "name"], ""]]);
    map.setFilter("runs-expert-dash", ["all", line, ["==", ["get", "difficulty"], key === "all" || key === "double-black" ? "expert" : "__none__"]]);
    map.setFilter("run-arrows", lf);
    applySlopeStyle();
  }
  document.querySelectorAll(".chip[data-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".chip[data-filter]").forEach((b) => b.classList.toggle("active", b === btn));
      applyFilter(btn.dataset.filter);
    });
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
    const a = featureAnchor(f);
    state.follow = false;
    updateGpsButton();
    if (f.properties.resort !== state.resortId) {
      switchResort(f.properties.resort, { fly: false, silent: true, center: a });
    }
    if (f.geometry.type === "LineString" && kind !== "lift") {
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

  function startGps() {
    if (state.watchId !== null) return;
    if (!("geolocation" in navigator)) { toast("此设备不支持定位"); return; }
    $("val-acc").textContent = "搜星中...";
    $("val-gps-state").textContent = "高精度 GPS";
    state.watchId = navigator.geolocation.watchPosition(onPosition, onGpsError, { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
    updateGpsButton();
  }

  function stopGps() {
    if (state.watchId !== null) navigator.geolocation.clearWatch(state.watchId);
    state.watchId = null;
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
      if (state.heading != null) map.easeTo({ bearing: state.heading, center: state.pos ? lookAheadCenter(state.pos, map.getZoom()) : undefined, duration: 400 });
    } else {
      state.headingUp = false;
      map.easeTo({ bearing: 0, center: state.pos ? lookAheadCenter(state.pos, map.getZoom()) : undefined, duration: 400 });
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
    const opts = { center: lookAheadCenter(p, zoom) };
    if (fly) opts.zoom = zoom;
    if (state.headingUp && state.heading != null) opts.bearing = state.heading;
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

  // Visible map area = screen minus the persistent overlays (search + chips on top, telemetry/guide at the bottom,
  // zoom buttons on the left, action buttons on the right). Transient things (search dropdown, banners,
  // the feature card) are deliberately ignored so the map doesn't jump around while you use them.
  function hudPadding() {
    const h = window.innerHeight;
    const top = $("chip-row").getBoundingClientRect().bottom + 10;
    const guide = $("guide-bar");
    const bottomEl = guide.classList.contains("hidden") ? document.querySelector(".telemetry-bar") : guide;
    const bottom = h - bottomEl.getBoundingClientRect().top + 10;
    const left = document.querySelector(".zoom-group").getBoundingClientRect().right + 6;
    const right = window.innerWidth - document.querySelector(".map-controls").getBoundingClientRect().left + 6;
    return { top: Math.min(top, h * 0.35), bottom: Math.min(bottom, h * 0.4), left: Math.min(left, 80), right: Math.min(right, 80) };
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

  // Fit a zone so its intended extent (designed as full-screen centre+zoom) fits inside the visible area.
  function flyToZone(z) {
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
    if (level === "overview") {
      state.follow = false;
      updateGpsButton();
      map.fitBounds(resortContentBounds(state.resortId), { padding: 8, bearing: map.getBearing(), duration: 700 });
      return;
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
    map.getSource("accuracy").setData(circlePolygon(p.lng, p.lat, Math.min(p.acc, 300)));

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

  function updateWhere() {
    const p = state.pos;
    if (!p) return;
    const hit = locateOnMountain(p.lng, p.lat);
    let text;
    if (hit && hit.kind === "lift") {
      text = `🚡 ${hit.f.properties.name || "缆车"}`;
    } else if (hit) {
      const d = DIFF[hit.f.properties.difficulty] || DIFF.unknown;
      text = `⛷ ${hit.f.properties.name || "未命名雪道"} ${d.sym}${hit.f.properties.max_deg != null ? ` · 最陡 ${Math.round(hit.f.properties.max_deg)}°` : ""}`;
    } else {
      const lb = nearestLiftBase(p.lng, p.lat);
      text = lb && lb.d < 5000 ? `最近缆车：${lb.f.properties.label} · ${fmtDist(lb.d)}` : "📍 不在雪道上";
    }
    state.whereText = text;
    $("where-text").textContent = text;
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
        map.easeTo({ bearing: n, duration: 240, center: state.pos ? lookAheadCenter(state.pos, map.getZoom()) : undefined });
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
    map.easeTo({ bearing: 0, pitch: 0, duration: 400 });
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

  function updateGuide() {
    const t = state.target;
    const bar = $("guide-bar");
    if (!t) {
      bar.classList.add("hidden");
      if (mapReady) map.getSource("target").setData({ type: "FeatureCollection", features: [] });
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
    map.getSource("target").setData({
      type: "FeatureCollection",
      features: [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: [[p.lng, p.lat], [t.lng, t.lat]] } }]
    });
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

  $("pin-btn").addEventListener("click", () => openPinDialog());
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

  // ---------------------------------------------------------------- nearby sheet
  function renderNearby() {
    const tab = state.nearbyTab;
    document.querySelectorAll("#nearby-dialog .tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
    const list = $("nearby-list");
    const trackPanel = $("track-panel");
    const o = originPoint();
    $("nearby-origin").textContent = `距离从：${o.label}`;
    $("nearby-origin").classList.toggle("hidden", tab === "track");
    trackPanel.classList.toggle("hidden", tab !== "track");
    list.classList.toggle("hidden", tab === "track");
    if (tab === "track") { renderTrackStats(); return; }

    const distRow = (lng, lat) => {
      const d = haversine(o.lng, o.lat, lng, lat);
      const b = bearing(o.lng, o.lat, lng, lat);
      return { d, html: `<span class="item-dist">${fmtDist(d)}<small>${ARROWS[dirIndex(b)]} ${DIRS_CN[dirIndex(b)]}</small></span>` };
    };

    let rows = [];
    if (tab === "lifts") {
      rows = state.lifts.filter((f) => f.properties.name).map((f) => {
        const [x, y] = f.geometry.coordinates[0];
        const dr = distRow(x, y);
        const p = f.properties;
        const sub = [AERIALWAY[p.aerialway] || p.aerialway, p.occupancy ? `${p.occupancy} 人` : "", "下站"].filter(Boolean).join(" · ");
        return { d: dr.d, html: `<li><div class="item-main" data-act="focus" data-fid="${esc(p.fid)}" data-kind="lift"><span class="item-name">🚡 ${esc(p.name)}</span><span class="item-sub">${esc(sub)}</span></div>${dr.html}<div class="item-actions"><button type="button" data-act="go" data-fid="${esc(p.fid)}" data-kind="lift" aria-label="导航">🧭</button></div></li>` };
      });
    } else if (tab === "food") {
      const icon = { lodge: "🍽", toilets: "🚻", parking: "🅿️", patrol: "⛑", aed: "❤️", peak: "🏔", viewpoint: "👀" };
      rows = state.pois.filter((f) => f.properties.category !== "lift_station").map((f) => {
        const p = f.properties;
        const [x, y] = f.geometry.coordinates;
        const dr = distRow(x, y);
        const name = p.name || POI_CAT[p.category];
        return { d: dr.d, html: `<li><div class="item-main" data-act="focus" data-fid="${esc(p.fid)}" data-kind="poi"><span class="item-name">${icon[p.category] || "📍"} ${esc(name)}</span><span class="item-sub">${esc(POI_CAT[p.category] || p.category)}${p.ele_m != null ? " · " + fmtAlt(p.ele_m) : ""}</span></div>${dr.html}<div class="item-actions"><button type="button" data-act="go" data-fid="${esc(p.fid)}" data-kind="poi" aria-label="导航">🧭</button></div></li>` };
      });
    } else if (tab === "pins") {
      rows = state.pins.map((pin) => {
        const t = PIN_TYPES[pin.type] || PIN_TYPES.custom;
        const dr = distRow(pin.lng, pin.lat);
        const when = new Date(pin.created).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
        return { d: dr.d, html: `<li><div class="item-main" data-act="focus-pin" data-pid="${esc(pin.id)}"><span class="item-name">${t.emoji} ${esc(pin.name)}</span><span class="item-sub">${t.label} · ${when}</span></div>${dr.html}<div class="item-actions"><button type="button" data-act="go-pin" data-pid="${esc(pin.id)}" aria-label="导航">🧭</button><button type="button" data-act="share-pin" data-pid="${esc(pin.id)}" aria-label="分享">📤</button><button type="button" data-act="del-pin" data-pid="${esc(pin.id)}" aria-label="删除">🗑</button></div></li>` };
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
    else if (act === "go") {
      const f = state.byFid.get(el.dataset.fid);
      if (!f) return;
      const a = featureAnchor(f);
      dlg.close();
      setTarget({ name: f.properties.name || POI_CAT[f.properties.category], lng: a[0], lat: a[1], ele: f.properties.ele_m ?? null, note: el.dataset.kind === "lift" ? "下站" : "" });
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
  $("nearby-btn").addEventListener("click", () => { renderNearby(); $("nearby-dialog").showModal(); });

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
    updateTrackSource();
    updateTrackUI();
    persistTrack(false);
  }

  function persistTrack(force) {
    if (force || Date.now() - state.lastPersist > 15000) {
      state.lastPersist = Date.now();
      store.set("track", state.track);
    }
  }

  function updateTrackSource() {
    if (!mapReady) return;
    const feats = state.track.segments.filter((s) => s.length > 1).map((s) => ({
      type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: s.map((pt) => [pt[0], pt[1]]) }
    }));
    map.getSource("track").setData({ type: "FeatureCollection", features: feats });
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
    const btn = $("track-btn");
    btn.classList.toggle("recording", state.recording);
    $("track-label").textContent = state.recording ? "记录中" : "记录";
    const mini = $("track-mini");
    if (state.recording) {
      mini.classList.remove("hidden");
      mini.textContent = `⏺ ${fmtDist(state.track.stats.dist)} · ↓${fmtAlt(state.track.stats.vert)}`;
    } else mini.classList.add("hidden");
    if ($("nearby-dialog").open && state.nearbyTab === "track") renderTrackStats();
  }

  $("track-btn").addEventListener("click", () => { state.nearbyTab = "track"; renderNearby(); $("nearby-dialog").showModal(); });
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

  setInterval(() => { if (state.recording) updateTrackUI(); }, 30000);

  // ---------------------------------------------------------------- wake lock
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
      updateWakeLock();
      updateSun();
    } else {
      persistTrack(true);
    }
  });

  // ---------------------------------------------------------------- SOS
  function fillSos() {
    const p = state.pos;
    if (!p) {
      $("sos-coords").textContent = "正在定位...";
      ["sos-dms", "sos-alt", "sos-near", "sos-acc"].forEach((id) => ($(id).textContent = "--"));
      return;
    }
    $("sos-coords").textContent = `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`;
    $("sos-dms").textContent = `${toDMS(p.lat, "N", "S")} ${toDMS(p.lng, "E", "W")}`;
    $("sos-alt").textContent = p.alt != null ? `${Math.round(p.alt * FT).toLocaleString()} ft / ${Math.round(p.alt)} m` : "--";
    const r = resortAt(p.lng, p.lat);
    $("sos-near").textContent = `${r ? r.name + " · " : ""}${state.whereText || "--"}`;
    $("sos-acc").textContent = `±${Math.round(p.acc)} m · ${new Date(p.t).toLocaleTimeString("zh-CN")}`;
  }
  function sosText() {
    const p = state.pos;
    if (!p) return "正在定位，请稍候";
    const r = resortAt(p.lng, p.lat);
    return `SOS 我需要帮助\n位置: ${r ? r.fullName + " - " : ""}${state.whereText || ""}\n坐标: ${p.lat.toFixed(5)}, ${p.lng.toFixed(5)} (±${Math.round(p.acc)} m)\n海拔: ${p.alt != null ? Math.round(p.alt * FT) + " ft" : "--"}\nApple 地图: https://maps.apple.com/?ll=${p.lat},${p.lng}&q=SOS`;
  }
  $("sos-btn").addEventListener("click", () => { startGps(); fillSos(); $("sos-dialog").showModal(); });
  $("sos-copy").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(sosText()); toast("已复制位置信息"); } catch { prompt("复制以下内容：", sosText()); }
  });
  $("sos-share").addEventListener("click", async () => {
    if (navigator.share) { try { await navigator.share({ title: "SOS 位置", text: sosText() }); } catch { /* cancelled */ } }
    else { try { await navigator.clipboard.writeText(sosText()); toast("已复制位置信息"); } catch { /* */ } }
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

  function syncSettingsUI() {
    document.querySelectorAll('#theme-seg input').forEach((i) => (i.checked = i.value === settings.theme));
    document.querySelectorAll('#units-seg input').forEach((i) => (i.checked = i.value === settings.units));
    $("set-pois").checked = settings.showPois;
    $("set-arrows").checked = settings.arrows;
    $("set-slope").checked = settings.slope;
    $("set-wakelock").checked = settings.wakeLock;
    $("set-autoswitch").checked = settings.autoSwitch;
    syncSlopeRangeUI();
    $("app-version").textContent = `v${APP_VERSION}`;
  }

  document.querySelectorAll('#theme-seg input').forEach((i) => i.addEventListener("change", () => { settings.theme = i.value; saveSettings(); applyTheme(); }));
  document.querySelectorAll('#units-seg input').forEach((i) => i.addEventListener("change", () => {
    settings.units = i.value;
    saveSettings();
    map.removeControl(scaleControl);
    scaleControl = new maplibregl.ScaleControl({ maxWidth: 100, unit: imperial() ? "imperial" : "metric" });
    map.addControl(scaleControl, "bottom-left");
    updatePoiLabelField();
    refreshUnitsUI();
  }));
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
  $("set-autoswitch").addEventListener("change", (e) => { settings.autoSwitch = e.target.checked; saveSettings(); });

  function refreshUnitsUI() {
    if (state.pos) {
      $("val-alt").textContent = fmtAlt(state.pos.alt);
      $("val-alt-sub").textContent = fmtAltSecondary(state.pos.alt);
      $("val-speed").textContent = state.pos.speed != null ? fmtSpeed(state.pos.speed) : "--";
    }
    updateWhere();
    updateGuide();
    updateTrackUI();
    if (state.selected) showFeature(state.selected.f, state.selected.kind);
  }

  $("offline-btn").addEventListener("click", async () => {
    syncSettingsUI();
    updateResortStats();
    updateSun();
    updatePackInfo();
    await updateCacheStats();
    $("info-dialog").showModal();
  });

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

  $("topo-toggle-btn").addEventListener("click", () => { settings.topo = !settings.topo; saveSettings(); applyTopo(); });

  const lng2x = (lng, z) => Math.floor(((lng + 180) / 360) * 2 ** z);
  const lat2y = (lat, z) => Math.floor(((1 - Math.log(Math.tan(toRad(lat)) + 1 / Math.cos(toRad(lat))) / Math.PI) / 2) * 2 ** z);

  // One-tap offline pack: app shell + latest trail data + contour tiles for EVERY resort (z11–15).
  // The topo source has maxzoom 15, so MapLibre over-zooms the cached z15 tiles when you zoom in further.
  const TOPO_MIN_Z = 11, TOPO_MAX_Z = 15;
  function allTileUrls() {
    const set = new Set();
    for (const r of state.resorts) {
      const [w, s, e, n] = r.bbox;
      for (let z = TOPO_MIN_Z; z <= TOPO_MAX_Z; z++) {
        for (let x = lng2x(w, z); x <= lng2x(e, z); x++) {
          for (let y = lat2y(n, z); y <= lat2y(s, z); y++) set.add(`https://a.tile.opentopomap.org/${z}/${x}/${y}.png`);
        }
      }
    }
    return [...set];
  }

  let packRunning = false;
  async function downloadOfflinePack() {
    if (packRunning) return;
    if (!navigator.onLine) { toast("需要联网（建议在酒店 Wi-Fi 下操作）"); return; }
    packRunning = true;
    const btns = [$("topo-cache-btn"), $("pack-start")];
    btns.forEach((b) => b && (b.disabled = true));
    const progress = (txt) => {
      $("topo-progress").textContent = txt;
      $("pack-text").textContent = txt;
      $("offline-label").textContent = txt.match(/\d+%/)?.[0] || $("offline-label").textContent;
    };
    $("pack-banner").classList.remove("hidden");
    try {
      // 1) app shell + latest trail data for all resorts (goes through the service worker into its caches)
      progress("正在更新雪道数据... 0%");
      const appFiles = ["./", "./index.html", "./styles.css", "./app.js", "./resorts.json", "./manifest.json", "./vendor/maplibre-gl.js", "./vendor/maplibre-gl.css",
        "./vendor/glyphs/Noto%20Sans%20Regular/0-255.pbf", "./vendor/glyphs/Noto%20Sans%20Bold/0-255.pbf", "./icons/apple-touch-icon.png"];
      await Promise.all(appFiles.map((u) => fetch(u).catch(() => null)));
      await loadData({ cache: "no-store" });

      // 2) contour tiles for every resort
      const cache = await caches.open("skimap-tiles");
      const todo = [];
      for (const url of allTileUrls()) if (!(await cache.match(url))) todo.push(url);
      const total = todo.length;
      let done = 0, failed = 0;
      const worker = async () => {
        while (todo.length) {
          const url = todo.shift();
          try {
            const resp = await fetch(url, { mode: "cors" });
            if (resp.ok) await cache.put(url, resp); else failed++;
          } catch { failed++; }
          done++;
          progress(`下载离线地图 ${Math.round((done / Math.max(total, 1)) * 100)}% · ${done}/${total}${failed ? ` · 失败 ${failed}` : ""}`);
          await new Promise((res) => setTimeout(res, 40));
        }
      };
      await Promise.all([worker(), worker(), worker()]);

      const names = state.resorts.map((r) => r.name).join(" + ");
      if (failed) {
        progress(`⚠️ 完成，但有 ${failed} 张瓦片失败，再点一次会只补下载缺的部分`);
      } else {
        settings.packAt = Date.now();
        progress(`✅ ${names} 全部离线地图已就绪`);
        toast(`✅ ${names} 全部离线可用，可以开飞行模式测试了`, 4000);
        setTimeout(() => $("pack-banner").classList.add("hidden"), 3500);
      }
      if (!settings.topo) settings.topo = true;
      saveSettings();
      applyTopo();
    } finally {
      packRunning = false;
      btns.forEach((b) => b && (b.disabled = false));
      updatePackInfo();
      updateCacheStats();
    }
  }

  function updatePackInfo() {
    const n = allTileUrls().length;
    const when = settings.packAt ? `上次下载：${new Date(settings.packAt).toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" })}` : "尚未下载";
    if (!packRunning) $("topo-progress").textContent = `包含两个雪场的雪道数据 + 等高线底图（${n} 张瓦片，约 ${Math.round(n * 0.025)} MB）。${when}`;
  }

  $("topo-cache-btn").addEventListener("click", downloadOfflinePack);
  $("pack-start").addEventListener("click", downloadOfflinePack);
  $("pack-dismiss").addEventListener("click", () => { $("pack-banner").classList.add("hidden"); store.set("packDismissed", Date.now()); });

  function maybeOfferPack() {
    const dismissed = store.get("packDismissed", 0);
    if (!settings.packAt && navigator.onLine && Date.now() - dismissed > 3 * 86400000) {
      $("pack-text").textContent = `📦 一键下载全部离线地图（约 ${Math.round(allTileUrls().length * 0.025)} MB）`;
      $("pack-banner").classList.remove("hidden");
    }
  }

  // ---------------------------------------------------------------- service worker
  async function updateCacheStats() {
    if (!("caches" in window)) return;
    try {
      let shell = 0, tiles = 0;
      for (const name of await caches.keys()) {
        const n = (await (await caches.open(name)).keys()).length;
        if (name.includes("tiles")) tiles += n; else shell += n;
      }
      $("stat-cache").textContent = shell + tiles;
      const offline = !navigator.onLine;
      const pill = $("offline-btn");
      if (shell >= 15) {
        pill.classList.toggle("ready", !offline);
        pill.classList.toggle("offline", offline);
        $("offline-label").textContent = offline ? "离线运行" : "离线就绪";
        $("dialog-sw-status").textContent = offline
          ? `📴 当前无网络，已从本地加载全部 ${shell} 个文件，地图 / 搜索 / GPS 均正常可用。`
          : `✅ 已缓存 ${shell} 个核心文件${tiles ? ` + ${tiles} 张等高线瓦片` : ""}，可以开飞行模式测试。`;
      } else {
        $("offline-label").textContent = "缓存中";
      }
    } catch { /* ignore */ }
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
      setInterval(() => reg.update().catch(() => {}), 30 * 60 * 1000);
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

  function handleHash() {
    if (location.hash.length <= 1) return;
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
        }
      }
    }
    history.replaceState(null, "", location.pathname + location.search);
  }

  // ---------------------------------------------------------------- map setup
  let scaleControl = null;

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
      attributionControl: false,
      dragRotate: true,
      pitchWithRotate: false,
      maxPitch: 0,
      localIdeographFontFamily: "'PingFang SC', 'Hiragino Sans GB', 'Noto Sans CJK SC', sans-serif"
    });
    map.touchZoomRotate.enableRotation();
    map.touchPitch.disable(); // flat 2D only, never tilt into 3D
    scaleControl = new maplibregl.ScaleControl({ maxWidth: 100, unit: imperial() ? "imperial" : "metric" });
    map.addControl(scaleControl, "bottom-left");

    map.on("dragstart", () => {
      cancelLongPress();
      if (state.follow) { state.follow = false; updateGpsButton(); }
    });
    // A manual two-finger rotate while in heading mode drops back to plain follow (Google Maps behaviour)
    map.on("rotatestart", (e) => {
      if (e.originalEvent && state.headingUp) { state.headingUp = false; updateGpsButton(); }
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
      const box = [[e.point.x - 10, e.point.y - 10], [e.point.x + 10, e.point.y + 10]];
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
      applyOverlayToggles();
      applyTopo();
      applyPoiVisibility();
      updatePoiLabelField();
      updateZoomButtons();
      applyMapPadding(false);
      if ("ResizeObserver" in window) {
        const ro = new ResizeObserver(() => applyMapPadding(true));
        [$("chip-row"), $("guide-bar"), document.querySelector(".telemetry-bar")].forEach((el) => ro.observe(el));
      }
      window.addEventListener("resize", () => applyMapPadding(false));
      map.getSource("pins").setData(pinsFC());
      updateTrackSource();
      await loadData();
      handleHash();
      updateGuide();
      if (state.target) startGps();
      registerSW();
    });
  }

  // ---------------------------------------------------------------- boot
  async function boot() {
    applyTheme();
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
    syncSettingsUI();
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
