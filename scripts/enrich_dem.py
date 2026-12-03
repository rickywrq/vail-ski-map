#!/usr/bin/env python3
"""Enrich ski runs / lifts / POIs with elevation and slope from a public DEM.

DEM: AWS Terrain Tiles (Terrarium encoding, ~10 m USGS 3DEP data in the US), zoom 14 (~7 m pixels at Vail).
https://registry.opendata.aws/terrain-tiles/

For every run (LineString):
  * samples the line every ~10 m
  * fixes direction so the line runs downhill (OSM convention, but not always followed)
  * ele_top / ele_bottom / drop_m / len_m
  * avg_deg  = atan(drop / length)
  * max_deg  = steepest 40 m stretch measured ALONG the run (so catwalks crossing steep terrain stay flat)
  * steep segments (>= 25 deg) exported to data/<id>_steep.geojson for map highlighting
Lifts get ele_bottom / ele_top / rise_m and are oriented bottom -> top.
POIs without an OSM "ele" tag get one from the DEM.

Usage:
    python scripts/enrich_dem.py              # enrich existing data/*.geojson for all resorts
    python scripts/enrich_dem.py beavercreek
"""

from __future__ import annotations

import io
import json
import math
import pathlib
import sys
import time
import urllib.request
from array import array

from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
CACHE_DIR = ROOT / "scripts" / ".dem_cache"
TILE_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
ZOOM = 14
SAMPLE_M = 10.0
WINDOW_M = 40.0
SLOPE_MIN_DEG = 6   # export slope segments from 6 deg upward in 2-deg bins so UI thresholds are fully customizable
SLOPE_BIN_DEG = 2


class DEM:
    def __init__(self, zoom: int = ZOOM):
        self.z = zoom
        self.n = 2 ** zoom
        self.tiles: dict[tuple[int, int], array] = {}
        CACHE_DIR.mkdir(parents=True, exist_ok=True)

    def _tile(self, tx: int, ty: int) -> array:
        key = (tx, ty)
        if key in self.tiles:
            return self.tiles[key]
        path = CACHE_DIR / f"{self.z}_{tx}_{ty}.png"
        if not path.exists():
            url = TILE_URL.format(z=self.z, x=tx, y=ty)
            for attempt in range(3):
                try:
                    req = urllib.request.Request(url, headers={"User-Agent": "OfflineSkiMapPWA/2.0"})
                    with urllib.request.urlopen(req, timeout=30) as r:
                        path.write_bytes(r.read())
                    break
                except Exception as err:  # noqa: BLE001
                    if attempt == 2:
                        raise RuntimeError(f"DEM tile download failed: {url}: {err}") from err
                    time.sleep(2)
        img = Image.open(io.BytesIO(path.read_bytes())).convert("RGB")
        data = array("f", (r * 256 + g + b / 256 - 32768 for r, g, b in img.getdata()))  # noqa: works on Pillow <14
        self.tiles[key] = data
        return data

    def _px(self, lon: float, lat: float) -> tuple[float, float]:
        x = (lon + 180) / 360 * self.n * 256
        lr = math.radians(lat)
        y = (1 - math.log(math.tan(lr) + 1 / math.cos(lr)) / math.pi) / 2 * self.n * 256
        return x, y

    def _raw(self, ix: int, iy: int) -> float:
        tx, px = divmod(ix, 256)
        ty, py = divmod(iy, 256)
        return self._tile(tx, ty)[py * 256 + px]

    def elev(self, lon: float, lat: float) -> float:
        x, y = self._px(lon, lat)
        x -= 0.5
        y -= 0.5
        x0, y0 = math.floor(x), math.floor(y)
        fx, fy = x - x0, y - y0
        e00 = self._raw(x0, y0)
        e10 = self._raw(x0 + 1, y0)
        e01 = self._raw(x0, y0 + 1)
        e11 = self._raw(x0 + 1, y0 + 1)
        return (e00 * (1 - fx) + e10 * fx) * (1 - fy) + (e01 * (1 - fx) + e11 * fx) * fy


def local_dist(a: list[float], b: list[float]) -> float:
    kx = math.cos(math.radians((a[1] + b[1]) / 2)) * 111320
    return math.hypot((b[0] - a[0]) * kx, (b[1] - a[1]) * 110540)


def densify(coords: list[list[float]], step: float = SAMPLE_M) -> list[tuple[float, float, float]]:
    """Return (lon, lat, cumulative_m) every ~step metres, always including the vertices."""
    out = [(coords[0][0], coords[0][1], 0.0)]
    dist = 0.0
    for a, b in zip(coords, coords[1:]):
        seg = local_dist(a, b)
        if seg == 0:
            continue
        k = max(1, int(seg // step))
        for i in range(1, k + 1):
            t = i / k
            out.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, dist + seg * t))
        dist += seg
    return out


def slope_bin(deg: float) -> int:
    if deg < SLOPE_MIN_DEG:
        return 0
    return min(46, int(deg // SLOPE_BIN_DEG) * SLOPE_BIN_DEG)


def enrich_run(f: dict, dem: DEM, steep_out: list) -> None:
    g = f["geometry"]
    p = f["properties"]
    if g["type"] != "LineString" or len(g["coordinates"]) < 2:
        if g["type"] == "Polygon":
            ring = g["coordinates"][0]
            elevs = [dem.elev(x, y) for x, y in ring[:: max(1, len(ring) // 30)]]
            p["ele_top"], p["ele_bottom"] = round(max(elevs)), round(min(elevs))
            p["drop_m"] = round(max(elevs) - min(elevs))
        return

    pts = densify(g["coordinates"])
    elev = [dem.elev(x, y) for x, y, _ in pts]
    if elev[0] < elev[-1] - 8:  # drawn uphill -> flip so arrows point downhill
        g["coordinates"].reverse()
        pts = densify(g["coordinates"])
        elev = [dem.elev(x, y) for x, y, _ in pts]
        p["reversed"] = True

    length = pts[-1][2]
    top, bottom = max(elev), min(elev)
    drop = max(0.0, elev[0] - elev[-1])
    p["ele_top"] = round(top)
    p["ele_bottom"] = round(bottom)
    p["drop_m"] = round(drop)
    p["len_m"] = round(length)
    p["avg_deg"] = round(math.degrees(math.atan2(drop, length)), 1) if length > 0 else 0

    # along-run gradient over a ~40 m window, centred on each sample
    n = len(pts)
    piece_deg = [0.0] * n
    j0 = j1 = 0
    for i in range(n):
        while pts[i][2] - pts[j0][2] > WINDOW_M / 2:
            j0 += 1
        while j1 < n - 1 and pts[j1][2] - pts[i][2] < WINDOW_M / 2:
            j1 += 1
        d = pts[j1][2] - pts[j0][2]
        if d >= WINDOW_M * 0.6:
            piece_deg[i] = math.degrees(math.atan2(abs(elev[j0] - elev[j1]), d))
    p["max_deg"] = round(max(piece_deg), 1) if length >= WINDOW_M * 0.6 else p["avg_deg"]

    # Compact elevation + peak-slope profile along the run for the detail-card chart: [[ele_m, deg], ...]
    if n >= 2 and length >= 40:
        k = min(20, max(6, round(length / 55)))
        prof: list[list[int]] = []
        for idx_k in range(k):
            lo = round(idx_k * (n - 1) / k)
            hi = round((idx_k + 1) * (n - 1) / k)
            if idx_k == k - 1:
                hi = n - 1
            sample_i = round(idx_k * (n - 1) / (k - 1))
            seg_max_deg = max(piece_deg[lo : max(lo + 1, hi + 1)]) if length >= WINDOW_M * 0.6 else p["avg_deg"]
            prof.append([round(elev[sample_i]), round(seg_max_deg)])
        p["prof"] = prof

    # Smooth piece_deg slightly (median of 3) & step every 20 m for clean, compact, flicker-free slope segments
    smooth = [
        sorted(piece_deg[max(0, i - 1) : min(n, i + 2)])[len(piece_deg[max(0, i - 1) : min(n, i + 2)]) // 2]
        for i in range(n)
    ]
    idxs = list(range(0, n, 2))
    if idxs[-1] != n - 1:
        idxs.append(n - 1)

    seg: list[list[float]] = []
    seg_bin = 0

    def flush():
        if seg_bin and len(seg) >= 2:
            coords = [[round(a, 5), round(b, 5)] for a, b in seg]
            steep_out.append({
                "type": "Feature",
                "properties": {"difficulty": p.get("difficulty", "unknown"), "deg": seg_bin},
                "geometry": {"type": "LineString", "coordinates": coords},
            })

    for i in idxs:
        b = slope_bin(smooth[i])
        if b != seg_bin:
            if seg:
                seg.append([pts[i][0], pts[i][1]])
            flush()
            seg, seg_bin = [], b
        seg.append([pts[i][0], pts[i][1]])
    flush()


def enrich_lift(f: dict, dem: DEM) -> None:
    c = f["geometry"]["coordinates"]
    e0, e1 = dem.elev(*c[0]), dem.elev(*c[-1])
    if e0 > e1 + 10:
        c.reverse()
        e0, e1 = e1, e0
    p = f["properties"]
    p["ele_bottom"], p["ele_top"] = round(e0), round(e1)
    p["rise_m"] = round(max(0.0, e1 - e0))
    p["len_m"] = round(sum(local_dist(a, b) for a, b in zip(c, c[1:])))


def enrich_poi(f: dict, dem: DEM) -> None:
    p = f["properties"]
    if p.get("ele_m") is None:
        e = dem.elev(*f["geometry"]["coordinates"])
        p["ele_m"] = round(e, 1)
        p["ele_ft"] = round(e * 3.28084)


def enrich(resort_id: str, runs: dict, lifts: dict, pois: dict, dem: DEM | None = None) -> dict:
    dem = dem or DEM()
    steep: list = []
    for f in runs["features"]:
        enrich_run(f, dem, steep)
    for f in lifts["features"]:
        enrich_lift(f, dem)
    for f in pois["features"]:
        enrich_poi(f, dem)
    print(f"[{resort_id}] DEM: {len(dem.tiles)} tiles, {len(steep)} steep segments, "
          f"{sum(1 for f in runs['features'] if f['properties'].get('reversed'))} runs re-oriented downhill")
    return {"type": "FeatureCollection", "features": steep}


def main(argv: list[str]) -> int:
    config = json.loads((ROOT / "resorts.json").read_text(encoding="utf-8"))
    wanted = set(argv) if argv else None
    dem = DEM()
    for r in config["resorts"]:
        rid = r["id"]
        if wanted and rid not in wanted:
            continue
        files = {k: DATA_DIR / f"{rid}_{k}.geojson" for k in ("runs", "lifts", "pois")}
        fcs = {k: json.loads(v.read_text(encoding="utf-8")) for k, v in files.items()}
        steep = enrich(rid, fcs["runs"], fcs["lifts"], fcs["pois"], dem)
        for k, v in files.items():
            v.write_text(json.dumps(fcs[k], separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
        out = DATA_DIR / f"{rid}_steep.geojson"
        out.write_text(json.dumps(steep, separators=(",", ":")), encoding="utf-8")
        print(f"[{rid}] wrote {out.name} ({out.stat().st_size / 1024:.0f} KB)")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
