(() => {
  "use strict";

  // Vail Resort view presets
  const ZONES = {
    overview: { center: [-106.355, 39.612], zoom: 12.6, pitch: 0, bearing: 0 },
    front: { center: [-106.373, 39.631], zoom: 13.8, pitch: 0, bearing: 0 },
    bowls: { center: [-106.342, 39.609], zoom: 13.5, pitch: 0, bearing: 0 },
    bluesky: { center: [-106.343, 39.586], zoom: 13.8, pitch: 0, bearing: 0 }
  };

  const DIFF_INFO = {
    novice: { label: "● Green (Novice)", cls: "green", group: "green" },
    easy: { label: "● Green (Easy)", cls: "green", group: "green" },
    intermediate: { label: "■ Blue (Intermediate)", cls: "blue", group: "blue" },
    advanced: { label: "◆ Black (Advanced)", cls: "black", group: "black" },
    expert: { label: "◆◆ Double Black (Expert)", cls: "double-black", group: "double-black" },
    unknown: { label: "Trail", cls: "", group: "all" }
  };

  const state = {
    runs: null,
    lifts: null,
    pois: null,
    searchIndex: [],
    watchId: null,
    followGps: false,
    lastPos: null,
    compassEnabled: false,
    headingUp: false,
    compassHeading: null,
    topoVisible: false,
    activeFilter: "all",
    gpsMarker: null,
    gpsConeEl: null
  };

  // DOM elements
  const els = {
    searchInput: document.getElementById("search-input"),
    searchClear: document.getElementById("search-clear"),
    searchResults: document.getElementById("search-results"),
    offlineBtn: document.getElementById("offline-btn"),
    offlineLabel: document.getElementById("offline-label"),
    gpsBtn: document.getElementById("gps-btn"),
    compassBtn: document.getElementById("compass-btn"),
    topoBtn: document.getElementById("topo-btn"),
    resetNorthBtn: document.getElementById("reset-north-btn"),
    featureCard: document.getElementById("feature-card"),
    featureBadge: document.getElementById("feature-badge"),
    featureTitle: document.getElementById("feature-title"),
    featureMeta: document.getElementById("feature-meta"),
    featureClose: document.getElementById("feature-close"),
    valAlt: document.getElementById("val-alt"),
    valAltM: document.getElementById("val-alt-m"),
    valAcc: document.getElementById("val-acc"),
    valGpsState: document.getElementById("val-gps-state"),
    valHeading: document.getElementById("val-heading"),
    valSpeed: document.getElementById("val-speed"),
    infoDialog: document.getElementById("info-dialog"),
    dialogClose: document.getElementById("dialog-close"),
    dialogOkBtn: document.getElementById("dialog-ok-btn"),
    refreshCacheBtn: document.getElementById("refresh-cache-btn"),
    dialogSwStatus: document.getElementById("dialog-sw-status"),
    statRuns: document.getElementById("stat-runs"),
    statLifts: document.getElementById("stat-lifts"),
    statPois: document.getElementById("stat-pois"),
    statCache: document.getElementById("stat-cache")
  };

  // Build self-hosted glyphs URL without percent-encoding MapLibre template placeholders
  const glyphsUrl =
    new URL("./vendor/glyphs/", window.location.href).href + "{fontstack}/{range}.pbf";

  const map = new maplibregl.Map({
    container: "map",
    center: ZONES.overview.center,
    zoom: ZONES.overview.zoom,
    minZoom: 10.5,
    maxZoom: 18,
    maxBounds: [
      [-106.50, 39.50],
      [-106.20, 39.72]
    ],
    attributionControl: false,
    style: {
      version: 8,
      glyphs: glyphsUrl,
      sources: {
        opentopo: {
          type: "raster",
          tiles: ["https://a.tile.opentopomap.org/{z}/{x}/{y}.png"],
          tileSize: 256,
          maxzoom: 17
        },
        runs: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
        lifts: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
        pois: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
        "gps-accuracy": { type: "geojson", data: { type: "FeatureCollection", features: [] } },
        highlight: { type: "geojson", data: { type: "FeatureCollection", features: [] } }
      },
      layers: [
        {
          id: "bg-snow",
          type: "background",
          paint: { "background-color": "#edf2f7" }
        },
        {
          id: "topo-raster",
          type: "raster",
          source: "opentopo",
          layout: { visibility: "none" },
          paint: { "raster-opacity": 0.48 }
        },
        // Polygon ski areas / glades
        {
          id: "runs-area-fill",
          type: "fill",
          source: "runs",
          filter: ["==", ["geometry-type"], "Polygon"],
          paint: {
            "fill-color": [
              "match",
              ["get", "difficulty"],
              ["novice", "easy"], "#86efac",
              "intermediate", "#93c5fd",
              "advanced", "#94a3b8",
              "expert", "#fca5a5",
              "#cbd5e1"
            ],
            "fill-opacity": 0.35
          }
        },
        // GPS accuracy ring
        {
          id: "gps-accuracy-fill",
          type: "fill",
          source: "gps-accuracy",
          paint: {
            "fill-color": "#2563eb",
            "fill-opacity": 0.14
          }
        },
        {
          id: "gps-accuracy-outline",
          type: "line",
          source: "gps-accuracy",
          paint: {
            "line-color": "#2563eb",
            "line-width": 1.2,
            "line-opacity": 0.45
          }
        },
        // White casing under ski runs for sunlight legibility
        {
          id: "runs-casing",
          type: "line",
          source: "runs",
          filter: ["==", ["geometry-type"], "LineString"],
          layout: { "line-join": "round", "line-cap": "round" },
          paint: {
            "line-color": "#ffffff",
            "line-width": ["interpolate", ["linear"], ["zoom"], 11, 2.8, 15, 7.5],
            "line-opacity": 0.9
          }
        },
        // Ski runs colored by difficulty
        {
          id: "runs-line",
          type: "line",
          source: "runs",
          filter: ["==", ["geometry-type"], "LineString"],
          layout: { "line-join": "round", "line-cap": "round" },
          paint: {
            "line-color": [
              "match",
              ["get", "difficulty"],
              ["novice", "easy"], "#16a34a",
              "intermediate", "#2563eb",
              "advanced", "#111827",
              "expert", "#991b1b",
              "#64748b"
            ],
            "line-width": ["interpolate", ["linear"], ["zoom"], 11, 1.6, 15, 4.4]
          }
        },
        // Dashed overlay for expert (Double Black) runs so they pop visually
        {
          id: "runs-expert-dash",
          type: "line",
          source: "runs",
          filter: ["all", ["==", ["geometry-type"], "LineString"], ["==", ["get", "difficulty"], "expert"]],
          layout: { "line-join": "round", "line-cap": "butt" },
          paint: {
            "line-color": "#111827",
            "line-width": ["interpolate", ["linear"], ["zoom"], 11, 1.6, 15, 4.4],
            "line-dasharray": [2.2, 2.2]
          }
        },
        // Selected / searched feature highlight
        {
          id: "highlight-line",
          type: "line",
          source: "highlight",
          layout: { "line-join": "round", "line-cap": "round" },
          paint: {
            "line-color": "#f59e0b",
            "line-width": 8,
            "line-opacity": 0.85
          }
        },
        // Lifts casing + bold red line
        {
          id: "lifts-casing",
          type: "line",
          source: "lifts",
          layout: { "line-join": "round", "line-cap": "round" },
          paint: {
            "line-color": "#ffffff",
            "line-width": ["interpolate", ["linear"], ["zoom"], 11, 4, 15, 7.5]
          }
        },
        {
          id: "lifts-line",
          type: "line",
          source: "lifts",
          layout: { "line-join": "round", "line-cap": "round" },
          paint: {
            "line-color": "#dc2626",
            "line-width": ["interpolate", ["linear"], ["zoom"], 11, 2.2, 15, 4.2],
            "line-dasharray": [4, 1.5]
          }
        },
        // Run name labels (ASCII-safe offline Noto Sans Regular)
        {
          id: "runs-labels",
          type: "symbol",
          source: "runs",
          minzoom: 13.0,
          filter: ["all", ["==", ["geometry-type"], "LineString"], ["!=", ["get", "name"], ""]],
          layout: {
            "symbol-placement": "line",
            "text-field": ["get", "name"],
            "text-font": ["Noto Sans Regular"],
            "text-size": ["interpolate", ["linear"], ["zoom"], 13, 10.5, 16, 13],
            "text-max-angle": 35,
            "symbol-spacing": 240
          },
          paint: {
            "text-color": [
              "match",
              ["get", "difficulty"],
              ["novice", "easy"], "#14532d",
              "intermediate", "#1e3a8a",
              "advanced", "#0f172a",
              "expert", "#7f1d1d",
              "#334155"
            ],
            "text-halo-color": "#ffffff",
            "text-halo-width": 2
          }
        },
        // Lift labels (Bold crimson)
        {
          id: "lifts-labels",
          type: "symbol",
          source: "lifts",
          minzoom: 12.0,
          filter: ["!=", ["get", "name"], ""],
          layout: {
            "symbol-placement": "line",
            "text-field": ["get", "name"],
            "text-font": ["Noto Sans Bold"],
            "text-size": ["interpolate", ["linear"], ["zoom"], 12, 11, 15, 13.5],
            "symbol-spacing": 260
          },
          paint: {
            "text-color": "#b91c1c",
            "text-halo-color": "#ffffff",
            "text-halo-width": 2.2
          }
        },
        // POI dots (peaks, lodges, patrol, lift stations)
        {
          id: "pois-circle",
          type: "circle",
          source: "pois",
          minzoom: 12.2,
          paint: {
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 12, 3.5, 15, 6],
            "circle-color": [
              "match",
              ["get", "category"],
              "peak", "#0f2744",
              "lodge", "#d97706",
              "patrol", "#dc2626",
              "lift_station", "#b91c1c",
              "#0f766e"
            ],
            "circle-stroke-color": "#ffffff",
            "circle-stroke-width": 1.8
          }
        },
        {
          id: "pois-labels",
          type: "symbol",
          source: "pois",
          minzoom: 13.2,
          filter: ["!=", ["get", "name"], ""],
          layout: {
            "text-field": [
              "case",
              ["has", "ele_ft"],
              ["concat", ["get", "name"], " (", ["to-string", ["get", "ele_ft"]], " ft)"],
              ["get", "name"]
            ],
            "text-font": ["Noto Sans Bold"],
            "text-size": 11.5,
            "text-offset": [0, 1.15],
            "text-anchor": "top"
          },
          paint: {
            "text-color": "#0f2744",
            "text-halo-color": "#ffffff",
            "text-halo-width": 2
          }
        }
      ]
    }
  });

  map.addControl(new maplibregl.ScaleControl({ maxWidth: 110, unit: "imperial" }), "bottom-left");

  // Disable GPS auto-follow if the user manually pans the map
  map.on("dragstart", () => {
    if (state.followGps) {
      state.followGps = false;
      updateGpsButtonStyle();
    }
  });

  map.on("rotate", () => {
    const bearing = Math.abs(map.getBearing());
    els.resetNorthBtn.classList.toggle("hidden", bearing < 4);
  });

  // Load local GeoJSON files
  async function loadSkiData() {
    try {
      const [runs, lifts, pois] = await Promise.all([
        fetch("./data/vail_runs.geojson").then((r) => r.json()),
        fetch("./data/vail_lifts.geojson").then((r) => r.json()),
        fetch("./data/vail_pois.geojson").then((r) => r.json())
      ]);

      state.runs = runs;
      state.lifts = lifts;
      state.pois = pois;

      map.getSource("runs").setData(runs);
      map.getSource("lifts").setData(lifts);
      map.getSource("pois").setData(pois);

      els.statRuns.textContent = runs.features.length;
      els.statLifts.textContent = lifts.features.length;
      els.statPois.textContent = pois.features.length;

      buildSearchIndex(runs, lifts, pois);
    } catch (err) {
      console.error("Failed to load GeoJSON:", err);
      els.offlineLabel.textContent = "数据加载失败";
    }
  }

  function featureCenter(feature) {
    const geom = feature.geometry;
    if (!geom) return null;
    if (geom.type === "Point") return geom.coordinates;
    const pts = geom.type === "LineString" ? geom.coordinates : geom.coordinates[0];
    if (!pts || !pts.length) return null;
    const mid = pts[Math.floor(pts.length / 2)];
    return mid;
  }

  function buildSearchIndex(runs, lifts, pois) {
    const mapByKey = new Map();

    for (const f of lifts.features) {
      const name = (f.properties.name || "").trim();
      if (!name) continue;
      const key = "lift:" + name.toLowerCase();
      if (!mapByKey.has(key)) {
        mapByKey.set(key, {
          name,
          kind: "lift",
          subtitle: `缆车 · ${f.properties.aerialway || "lift"}`,
          feature: f,
          center: featureCenter(f)
        });
      }
    }

    for (const f of runs.features) {
      const name = (f.properties.name || "").trim();
      if (!name) continue;
      const diff = f.properties.difficulty || "unknown";
      const key = "run:" + name.toLowerCase();
      if (!mapByKey.has(key)) {
        mapByKey.set(key, {
          name,
          kind: "run",
          difficulty: diff,
          subtitle: (DIFF_INFO[diff] || DIFF_INFO.unknown).label,
          feature: f,
          center: featureCenter(f)
        });
      }
    }

    for (const f of pois.features) {
      const name = (f.properties.name || "").trim();
      if (!name) continue;
      const key = "poi:" + name.toLowerCase();
      if (!mapByKey.has(key)) {
        const ele = f.properties.ele_ft ? ` · ${f.properties.ele_ft} ft` : "";
        mapByKey.set(key, {
          name,
          kind: "poi",
          subtitle: `${f.properties.category}${ele}`,
          feature: f,
          center: featureCenter(f)
        });
      }
    }

    state.searchIndex = Array.from(mapByKey.values()).sort((a, b) => a.name.localeCompare(b.name));
  }

  // Distance helper (Haversine in meters)
  function distanceMeters(lon1, lat1, lon2, lat2) {
    const R = 6371000;
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function formatDist(meters) {
    if (meters < 300) return `${Math.round(meters)} m (${Math.round(meters * 3.28084)} ft)`;
    const miles = meters / 1609.344;
    return `${(meters / 1000).toFixed(2)} km (${miles.toFixed(2)} mi)`;
  }

  function showFeatureCard(feature, kind) {
    const p = feature.properties || {};
    const name = p.name || (kind === "lift" ? "Unnamed Lift" : kind === "poi" ? p.category : "Unnamed Trail");
    els.featureTitle.textContent = name;

    const parts = [];
    if (kind === "run") {
      const info = DIFF_INFO[p.difficulty] || DIFF_INFO.unknown;
      els.featureBadge.className = `diff-pill ${info.cls}`;
      els.featureBadge.textContent = info.label;
      if (p.grooming) parts.push(`压雪: ${p.grooming}`);
      if (p.gladed === "yes") parts.push("树林道 (Gladed)");
      if (p.piste_type && p.piste_type !== "downhill") parts.push(p.piste_type);
    } else if (kind === "lift") {
      els.featureBadge.className = "diff-pill lift";
      els.featureBadge.textContent = "缆车 LIFT";
      if (p.aerialway) parts.push(`类型: ${p.aerialway}`);
      if (p.occupancy) parts.push(`${p.occupancy} 人座`);
      if (p.bubble === "yes") parts.push("防风罩");
      if (p.heating === "yes") parts.push("座椅加热");
    } else {
      els.featureBadge.className = "diff-pill poi";
      els.featureBadge.textContent = (p.category || "POI").toUpperCase();
      if (p.ele_ft) parts.push(`海拔: ${p.ele_ft.toLocaleString()} ft (${p.ele_m} m)`);
    }

    const center = featureCenter(feature);
    if (state.lastPos && center) {
      const d = distanceMeters(
        state.lastPos.longitude,
        state.lastPos.latitude,
        center[0],
        center[1]
      );
      parts.push(`距当前位置约 ${formatDist(d)}`);
    }

    els.featureMeta.textContent = parts.length ? parts.join(" · ") : "Vail Mountain (OSM 离线数据)";
    els.featureCard.classList.remove("hidden");

    // Highlight line on map if LineString
    if (feature.geometry && feature.geometry.type === "LineString") {
      map.getSource("highlight").setData({ type: "FeatureCollection", features: [feature] });
    } else {
      map.getSource("highlight").setData({ type: "FeatureCollection", features: [] });
    }
  }

  function clearFeatureCard() {
    els.featureCard.classList.add("hidden");
    const src = map.getSource("highlight");
    if (src) src.setData({ type: "FeatureCollection", features: [] });
  }

  els.featureClose.addEventListener("click", clearFeatureCard);

  // Map tap inspection
  map.on("click", (e) => {
    const hits = map.queryRenderedFeatures(e.point, {
      layers: ["lifts-line", "runs-line", "pois-circle", "runs-area-fill"]
    });
    if (!hits.length) {
      clearFeatureCard();
      return;
    }
    const top = hits[0];
    const layerId = top.layer.id;
    const kind = layerId.startsWith("lifts") ? "lift" : layerId.startsWith("pois") ? "poi" : "run";
    showFeatureCard(top, kind);
  });

  // Difficulty filter chips
  function applyDifficultyFilter(filterKey) {
    state.activeFilter = filterKey;
    const baseLine = ["==", ["geometry-type"], "LineString"];
    const basePoly = ["==", ["geometry-type"], "Polygon"];

    let diffExpr = null;
    if (filterKey === "green") diffExpr = ["in", ["get", "difficulty"], ["literal", ["novice", "easy"]]];
    else if (filterKey === "blue") diffExpr = ["==", ["get", "difficulty"], "intermediate"];
    else if (filterKey === "black") diffExpr = ["==", ["get", "difficulty"], "advanced"];
    else if (filterKey === "double-black") diffExpr = ["==", ["get", "difficulty"], "expert"];

    const lineFilter = diffExpr ? ["all", baseLine, diffExpr] : baseLine;
    const polyFilter = diffExpr ? ["all", basePoly, diffExpr] : basePoly;

    map.setFilter("runs-casing", lineFilter);
    map.setFilter("runs-line", lineFilter);
    map.setFilter("runs-area-fill", polyFilter);
    map.setFilter("runs-labels", ["all", lineFilter, ["!=", ["get", "name"], ""]]);
    map.setFilter(
      "runs-expert-dash",
      filterKey === "all" || filterKey === "double-black"
        ? ["all", baseLine, ["==", ["get", "difficulty"], "expert"]]
        : ["==", ["get", "difficulty"], "__none__"]
    );
  }

  document.querySelectorAll(".chip[data-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".chip[data-filter]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      applyDifficultyFilter(btn.dataset.filter);
    });
  });

  document.querySelectorAll(".zone-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      const z = ZONES[btn.dataset.zone];
      if (!z) return;
      state.followGps = false;
      updateGpsButtonStyle();
      map.flyTo({ center: z.center, zoom: z.zoom, bearing: 0, duration: 750 });
    });
  });

  // Search box
  function renderSearchResults(q) {
    const term = q.trim().toLowerCase();
    els.searchClear.classList.toggle("hidden", !term);
    if (!term) {
      els.searchResults.classList.add("hidden");
      els.searchResults.innerHTML = "";
      return;
    }

    const matches = state.searchIndex
      .filter((item) => item.name.toLowerCase().includes(term))
      .slice(0, 14);

    if (!matches.length) {
      els.searchResults.innerHTML = `<li><span class="search-item-sub">未找到匹配 "${q}" 的雪道或缆车</span></li>`;
      els.searchResults.classList.remove("hidden");
      return;
    }

    els.searchResults.innerHTML = matches
      .map(
        (m, idx) =>
          `<li data-idx="${idx}"><span class="search-item-name">${escapeHtml(m.name)}</span><span class="search-item-sub">${escapeHtml(m.subtitle)}</span></li>`
      )
      .join("");
    els.searchResults.classList.remove("hidden");

    els.searchResults.querySelectorAll("li[data-idx]").forEach((li) => {
      li.addEventListener("click", () => {
        const item = matches[Number(li.dataset.idx)];
        els.searchResults.classList.add("hidden");
        els.searchInput.blur();
        if (item.center) {
          state.followGps = false;
          updateGpsButtonStyle();
          map.flyTo({ center: item.center, zoom: 15.2, duration: 700 });
        }
        showFeatureCard(item.feature, item.kind);
      });
    });
  }

  function escapeHtml(str) {
    return str.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  els.searchInput.addEventListener("input", (e) => renderSearchResults(e.target.value));
  els.searchClear.addEventListener("click", () => {
    els.searchInput.value = "";
    renderSearchResults("");
  });

  // GPS accuracy circle GeoJSON helper
  function makeCirclePolygon(lon, lat, radiusMeters, steps = 40) {
    const coords = [];
    const latRad = (lat * Math.PI) / 180;
    const degLat = radiusMeters / 111320;
    const degLon = radiusMeters / (111320 * Math.cos(latRad));
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      coords.push([lon + degLon * Math.cos(a), lat + degLat * Math.sin(a)]);
    }
    return {
      type: "FeatureCollection",
      features: [{ type: "Feature", geometry: { type: "Polygon", coordinates: [coords] }, properties: {} }]
    };
  }

  function ensureGpsMarker(lon, lat) {
    if (!state.gpsMarker) {
      const root = document.createElement("div");
      root.className = "gps-marker-root";
      root.innerHTML = `<div class="gps-pulse"></div><div class="gps-cone"></div><div class="gps-dot"></div>`;
      state.gpsConeEl = root.querySelector(".gps-cone");
      state.gpsMarker = new maplibregl.Marker({ element: root, anchor: "center" })
        .setLngLat([lon, lat])
        .addTo(map);
    } else {
      state.gpsMarker.setLngLat([lon, lat]);
    }
  }

  function updateHeadingVisual(deg) {
    if (deg == null || Number.isNaN(deg)) return;
    const norm = ((deg % 360) + 360) % 360;
    const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
    const dirLabel = dirs[Math.round(norm / 45) % 8];
    els.valHeading.textContent = `${Math.round(norm)}° ${dirLabel}`;

    if (state.gpsConeEl) {
      state.gpsConeEl.classList.add("visible");
      const mapBearing = map.getBearing();
      state.gpsConeEl.style.transform = `rotate(${norm - mapBearing}deg)`;
    }

    if (state.headingUp && state.followGps) {
      map.easeTo({ bearing: norm, duration: 250 });
    }
  }

  function updateGpsButtonStyle() {
    els.gpsBtn.classList.toggle("active", state.followGps);
    els.gpsBtn.classList.toggle("tracking", state.watchId !== null && !state.followGps);
  }

  function onGpsPosition(pos) {
    const c = pos.coords;
    state.lastPos = c;

    ensureGpsMarker(c.longitude, c.latitude);

    const acc = Math.round(c.accuracy);
    map.getSource("gps-accuracy").setData(makeCirclePolygon(c.longitude, c.latitude, Math.min(acc, 500)));

    // Altitude in ft (matches Vail trail signs) & meters
    if (typeof c.altitude === "number" && !Number.isNaN(c.altitude)) {
      const ft = Math.round(c.altitude * 3.28084);
      els.valAlt.textContent = `${ft.toLocaleString()} ft`;
      els.valAltM.textContent = `${Math.round(c.altitude)} m`;
    } else {
      els.valAlt.textContent = "-- ft";
      els.valAltM.textContent = "等待海拔信号";
    }

    els.valAcc.textContent = `±${acc} m`;
    const inVail =
      c.latitude >= 39.54 && c.latitude <= 39.67 && c.longitude >= -106.45 && c.longitude <= -106.26;
    els.valGpsState.textContent = inVail ? "在 Vail 雪场内" : "已定位 (非雪场区)";

    if (typeof c.speed === "number" && c.speed >= 0) {
      const mph = c.speed * 2.23694;
      els.valSpeed.textContent = `${mph.toFixed(1)} mph`;
    }

    if (!state.compassEnabled && typeof c.heading === "number" && !Number.isNaN(c.heading) && c.speed > 0.8) {
      updateHeadingVisual(c.heading);
    }

    if (state.followGps) {
      if (inVail) {
        map.easeTo({ center: [c.longitude, c.latitude], zoom: Math.max(map.getZoom(), 14.8), duration: 500 });
      } else {
        // If user is testing from home far away from Vail, show toast status without leaving Vail bounds
        els.valGpsState.textContent = `GPS 正常 (${c.latitude.toFixed(3)}, ${c.longitude.toFixed(3)})`;
        state.followGps = false;
        updateGpsButtonStyle();
      }
    }
  }

  function onGpsError(err) {
    els.valAcc.textContent = "定位失败";
    if (err.code === 1) els.valGpsState.textContent = "请允许定位权限";
    else if (err.code === 2) els.valGpsState.textContent = "无卫星信号";
    else els.valGpsState.textContent = "定位超时";
    state.followGps = false;
    updateGpsButtonStyle();
  }

  function toggleGps() {
    if (!("geolocation" in navigator)) {
      els.valAcc.textContent = "不支持 GPS";
      return;
    }

    if (state.watchId === null) {
      els.valAcc.textContent = "搜星中...";
      els.valGpsState.textContent = "高精度 GPS";
      state.followGps = true;
      updateGpsButtonStyle();
      state.watchId = navigator.geolocation.watchPosition(onGpsPosition, onGpsError, {
        enableHighAccuracy: true,
        maximumAge: 2000,
        timeout: 15000
      });
    } else if (!state.followGps) {
      state.followGps = true;
      updateGpsButtonStyle();
      if (state.lastPos) {
        const c = state.lastPos;
        const inVail =
          c.latitude >= 39.54 && c.latitude <= 39.67 && c.longitude >= -106.45 && c.longitude <= -106.26;
        if (inVail) {
          map.flyTo({ center: [c.longitude, c.latitude], zoom: Math.max(map.getZoom(), 15), duration: 600 });
        } else {
          els.valGpsState.textContent = `GPS 正常 (${c.latitude.toFixed(3)}, ${c.longitude.toFixed(3)})`;
          state.followGps = false;
          updateGpsButtonStyle();
        }
      }
    } else {
      // Turn off GPS watch to save battery
      navigator.geolocation.clearWatch(state.watchId);
      state.watchId = null;
      state.followGps = false;
      els.valGpsState.textContent = "GPS 已暂停";
      updateGpsButtonStyle();
    }
  }

  els.gpsBtn.addEventListener("click", toggleGps);

  // iOS Compass (DeviceOrientationEvent)
  function handleOrientation(event) {
    let heading = null;
    if (typeof event.webkitCompassHeading === "number") {
      // iOS Safari provides true magnetic compass heading directly
      heading = event.webkitCompassHeading;
    } else if (event.absolute && typeof event.alpha === "number") {
      heading = 360 - event.alpha;
    } else if (typeof event.alpha === "number") {
      heading = 360 - event.alpha;
    }
    if (heading !== null) {
      state.compassHeading = heading;
      updateHeadingVisual(heading);
    }
  }

  async function toggleCompass() {
    if (state.compassEnabled) {
      // Second tap toggles map heading-up rotation; third tap turns off
      if (!state.headingUp) {
        state.headingUp = true;
        els.compassBtn.classList.add("tracking");
        els.compassBtn.querySelector("span").textContent = "车头朝上";
      } else {
        window.removeEventListener("deviceorientation", handleOrientation);
        window.removeEventListener("deviceorientationabsolute", handleOrientation);
        state.compassEnabled = false;
        state.headingUp = false;
        els.compassBtn.classList.remove("active", "tracking");
        els.compassBtn.querySelector("span").textContent = "朝向";
        if (state.gpsConeEl) state.gpsConeEl.classList.remove("visible");
        map.easeTo({ bearing: 0, duration: 300 });
      }
      return;
    }

    if (typeof DeviceOrientationEvent !== "undefined" && typeof DeviceOrientationEvent.requestPermission === "function") {
      try {
        const res = await DeviceOrientationEvent.requestPermission();
        if (res !== "granted") {
          els.valHeading.textContent = "未授权";
          return;
        }
      } catch (err) {
        console.warn("Compass permission denied/error:", err);
        els.valHeading.textContent = "需 HTTPS";
        return;
      }
    }

    window.addEventListener("deviceorientation", handleOrientation, true);
    window.addEventListener("deviceorientationabsolute", handleOrientation, true);
    state.compassEnabled = true;
    els.compassBtn.classList.add("active");
    els.compassBtn.querySelector("span").textContent = "指南针开";
  }

  els.compassBtn.addEventListener("click", toggleCompass);

  // Toggle optional online topo raster layer
  els.topoBtn.addEventListener("click", () => {
    state.topoVisible = !state.topoVisible;
    map.setLayoutProperty("topo-raster", "visibility", state.topoVisible ? "visible" : "none");
    els.topoBtn.classList.toggle("active", state.topoVisible);
  });

  els.resetNorthBtn.addEventListener("click", () => {
    state.headingUp = false;
    map.easeTo({ bearing: 0, pitch: 0, duration: 400 });
  });

  // Service Worker registration & offline cache inspection
  async function updateCacheStats() {
    if (!("caches" in window)) return;
    try {
      const names = await caches.keys();
      let count = 0;
      for (const name of names) {
        const c = await caches.open(name);
        const keys = await c.keys();
        count += keys.length;
      }
      els.statCache.textContent = count;

      const offline = !navigator.onLine;
      if (count >= 12) {
        els.offlineBtn.classList.toggle("ready", !offline);
        els.offlineBtn.classList.toggle("offline", offline);
        els.offlineLabel.textContent = offline ? "离线运行中" : "离线就绪";
        els.dialogSwStatus.textContent = offline
          ? `当前无网络连接，但已从本地缓存加载全部 ${count} 个资源，GPS 定位与雪道地图均可正常使用。`
          : `Service Worker 已激活并缓存 ${count} 个核心文件。现在即可开启飞行模式测试离线可用性！`;
      } else {
        els.offlineLabel.textContent = "正在缓存...";
      }
    } catch {
      els.statCache.textContent = "--";
    }
  }

  async function registerServiceWorker() {
    if (!("serviceWorker" in navigator)) {
      els.offlineLabel.textContent = "无 SW";
      els.dialogSwStatus.textContent = "当前环境不支持 Service Worker（请通过 HTTPS 链接在 Safari 打开）。";
      return;
    }

    try {
      const reg = await navigator.serviceWorker.register("./sw.js");
      if (reg.waiting) reg.waiting.postMessage({ type: "SKIP_WAITING" });
      await navigator.serviceWorker.ready;
      await updateCacheStats();
    } catch (err) {
      console.warn("SW registration failed:", err);
      els.offlineLabel.textContent = "需 HTTPS";
      els.dialogSwStatus.textContent = "离线缓存需要在 HTTPS 域名（如 GitHub Pages）下运行。";
    }
  }

  window.addEventListener("online", updateCacheStats);
  window.addEventListener("offline", updateCacheStats);

  // Dialog controls
  els.offlineBtn.addEventListener("click", async () => {
    await updateCacheStats();
    els.infoDialog.showModal();
  });
  els.dialogClose.addEventListener("click", () => els.infoDialog.close());
  els.dialogOkBtn.addEventListener("click", () => els.infoDialog.close());
  els.infoDialog.addEventListener("click", (e) => {
    if (e.target === els.infoDialog) els.infoDialog.close();
  });

  els.refreshCacheBtn.addEventListener("click", async () => {
    if ("caches" in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
    if ("serviceWorker" in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
    }
    window.location.reload();
  });

  // Boot
  map.on("load", () => {
    loadSkiData();
    registerServiceWorker();
  });
})();
