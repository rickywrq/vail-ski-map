#!/usr/bin/env python3
"""Fetch ski runs, lifts and POIs for every resort in resorts.json from OpenStreetMap (Overpass API).

Usage:
    python scripts/fetch_resorts.py              # all resorts
    python scripts/fetch_resorts.py beavercreek  # only selected resort ids

Writes data/<id>_runs.geojson, data/<id>_lifts.geojson, data/<id>_pois.geojson and data/meta.json.
If a resort fails to download, its existing files are kept untouched.
"""

from __future__ import annotations

import datetime as dt
import json
import pathlib
import sys
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
CONFIG = ROOT / "resorts.json"

OVERPASS_ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://z.overpass-api.de/api/interpreter",
    "https://lz4.overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]

QUERY_TEMPLATE = """
[out:json][timeout:40];
(
  way["piste:type"]({s},{w},{n},{e});
  way["aerialway"]({s},{w},{n},{e});
  node["aerialway"="station"]({s},{w},{n},{e});
  node["natural"="peak"]({s},{w},{n},{e});
  node["amenity"~"^(restaurant|cafe|fast_food|bar|shelter)$"]["name"]({s},{w},{n},{e});
  way["amenity"~"^(restaurant|cafe|fast_food)$"]["name"]({s},{w},{n},{e});
  node["amenity"="toilets"]({s},{w},{n},{e});
  way["amenity"="parking"]["name"]({s},{w},{n},{e});
  node["amenity"="parking"]["name"]({s},{w},{n},{e});
  node["emergency"~"^(mountain_rescue|defibrillator)$"]({s},{w},{n},{e});
  node["tourism"~"^(viewpoint|information)$"]["name"]({s},{w},{n},{e});
);
out body geom;
""".strip()

ASCII_FIX = {
    "\u2019": "'", "\u2018": "'", "\u201c": '"', "\u201d": '"',
    "\u2013": "-", "\u2014": "-", "\u2026": "...",
}


def clean_name(name: str) -> str:
    """Keep labels inside the Latin-1 glyph range that is bundled for offline use."""
    name = (name or "").strip()
    for src, dst in ASCII_FIX.items():
        name = name.replace(src, dst)
    if any(ord(ch) > 255 for ch in name):
        name = "".join(
            ch if ord(ch) <= 255 else unicodedata.normalize("NFKD", ch).encode("ascii", "ignore").decode()
            for ch in name
        )
    return name


def fetch_overpass(query: str) -> dict:
    data = urllib.parse.urlencode({"data": query}).encode("utf-8")
    last_err: Exception | None = None
    for attempt in range(2):
        for endpoint in OVERPASS_ENDPOINTS:
            print(f"  -> {endpoint}", flush=True)
            req = urllib.request.Request(
                endpoint,
                data=data,
                headers={
                    "User-Agent": "OfflineSkiMapPWA/2.0 (personal offline ski map; github.com/rickywrq/vail-ski-map)",
                    "Content-Type": "application/x-www-form-urlencoded",
                },
            )
            try:
                with urllib.request.urlopen(req, timeout=60) as resp:
                    payload = json.loads(resp.read().decode("utf-8"))
                    if payload.get("elements"):
                        return payload
                    raise ValueError("empty result")
            except (urllib.error.URLError, TimeoutError, ValueError, json.JSONDecodeError) as err:
                print(f"     failed: {err}", flush=True)
                last_err = err
                time.sleep(2 + attempt * 3)
    raise RuntimeError(f"All Overpass endpoints failed: {last_err}")


DIFFICULTY = {
    "novice": "novice", "easy": "easy", "intermediate": "intermediate",
    "advanced": "advanced", "expert": "expert", "freeride": "expert", "extreme": "expert",
}


def coords_of(el: dict) -> list[list[float]]:
    return [[round(p["lon"], 6), round(p["lat"], 6)] for p in (el.get("geometry") or [])]


def to_float(v) -> float | None:
    try:
        return float(str(v).replace("m", "").strip())
    except (TypeError, ValueError):
        return None


def convert(osm: dict, resort_id: str) -> tuple[dict, dict, dict]:
    runs, lifts, pois = [], [], []
    seen: set[tuple] = set()

    for el in osm.get("elements", []):
        tags = el.get("tags") or {}
        etype = el.get("type")

        if etype == "way" and "piste:type" in tags:
            pt = tags.get("piste:type", "")
            if pt not in {"downhill", "connection", "sled", "skitour", "nordic"}:
                continue
            c = coords_of(el)
            if len(c) < 2:
                continue
            is_area = tags.get("area") == "yes" and len(c) >= 4 and c[0] == c[-1]
            runs.append({
                "type": "Feature",
                "properties": {
                    "fid": f"{resort_id}:w{el['id']}",
                    "resort": resort_id,
                    "name": clean_name(tags.get("piste:name") or tags.get("name") or ""),
                    "piste_type": pt,
                    "difficulty": DIFFICULTY.get((tags.get("piste:difficulty") or "").lower(), "unknown"),
                    "grooming": tags.get("piste:grooming", ""),
                    "gladed": tags.get("gladed", "") or ("yes" if tags.get("piste:grooming") == "backcountry" else ""),
                },
                "geometry": {"type": "Polygon", "coordinates": [c]} if is_area else {"type": "LineString", "coordinates": c},
            })
            continue

        if etype == "way" and "aerialway" in tags:
            aw = tags["aerialway"]
            if aw in {"pylon", "station", "goods", "zip_line"}:
                continue
            c = coords_of(el)
            if len(c) < 2:
                continue
            lifts.append({
                "type": "Feature",
                "properties": {
                    "fid": f"{resort_id}:w{el['id']}",
                    "resort": resort_id,
                    "name": clean_name(tags.get("name", "")),
                    "ref": tags.get("ref", ""),
                    "aerialway": aw,
                    "occupancy": tags.get("aerialway:occupancy", ""),
                    "heating": tags.get("aerialway:heating", ""),
                    "bubble": tags.get("aerialway:bubble", ""),
                    "duration": tags.get("aerialway:duration", ""),
                },
                # OSM convention: aerialways are drawn bottom -> top
                "geometry": {"type": "LineString", "coordinates": c},
            })
            continue

        # POIs
        if etype == "node":
            point = [round(el["lon"], 6), round(el["lat"], 6)]
        elif etype == "way":
            c = coords_of(el)
            if not c:
                continue
            point = [round(sum(p[0] for p in c) / len(c), 6), round(sum(p[1] for p in c) / len(c), 6)]
        else:
            continue

        amenity = tags.get("amenity")
        category = None
        if tags.get("natural") == "peak":
            category = "peak"
        elif tags.get("aerialway") == "station":
            category = "lift_station"
        elif tags.get("emergency") == "mountain_rescue":
            category = "patrol"
        elif tags.get("emergency") == "defibrillator":
            category = "aed"
        elif amenity in {"restaurant", "cafe", "fast_food", "bar", "shelter"}:
            category = "lodge"
        elif amenity == "toilets":
            category = "toilets"
        elif amenity == "parking":
            category = "parking"
        elif tags.get("tourism") in {"viewpoint", "information"}:
            category = "viewpoint"
        if not category:
            continue

        name = clean_name(tags.get("name", ""))
        if not name and category not in {"patrol", "toilets", "aed"}:
            continue
        key = (category, name.lower(), round(point[0], 4), round(point[1], 4))
        if key in seen:
            continue
        seen.add(key)

        ele = to_float(tags.get("ele"))
        pois.append({
            "type": "Feature",
            "properties": {
                "fid": f"{resort_id}:{etype[0]}{el['id']}",
                "resort": resort_id,
                "name": name,
                "category": category,
                "ele_m": round(ele, 1) if ele is not None else None,
                "ele_ft": round(ele * 3.28084) if ele is not None else None,
            },
            "geometry": {"type": "Point", "coordinates": point},
        })

    fc = lambda feats: {"type": "FeatureCollection", "features": feats}
    return fc(runs), fc(lifts), fc(pois)


def main(argv: list[str]) -> int:
    config = json.loads(CONFIG.read_text(encoding="utf-8"))
    wanted = set(argv) if argv else None
    DATA_DIR.mkdir(parents=True, exist_ok=True)

    meta_path = DATA_DIR / "meta.json"
    meta = json.loads(meta_path.read_text(encoding="utf-8")) if meta_path.exists() else {"resorts": {}}
    failures = 0

    for resort in config["resorts"]:
        rid = resort["id"]
        if wanted and rid not in wanted:
            continue
        w, s, e, n = resort["bbox"]
        print(f"[{rid}] fetching bbox {resort['bbox']}", flush=True)
        try:
            osm = fetch_overpass(QUERY_TEMPLATE.format(s=s, w=w, n=n, e=e))
        except RuntimeError as err:
            print(f"[{rid}] FAILED, keeping existing data: {err}", flush=True)
            failures += 1
            continue

        runs, lifts, pois = convert(osm, rid)
        if len(runs["features"]) < 20 or len(lifts["features"]) < 3:
            print(f"[{rid}] suspiciously small result, keeping existing data", flush=True)
            failures += 1
            continue

        steep = None
        try:
            from enrich_dem import enrich  # elevation, slope, downhill orientation
            steep = enrich(rid, runs, lifts, pois)
        except Exception as err:  # noqa: BLE001 - slope data is optional
            print(f"[{rid}] DEM enrichment skipped: {err}", flush=True)
        if steep is not None:
            (DATA_DIR / f"{rid}_steep.geojson").write_text(json.dumps(steep, separators=(",", ":")), encoding="utf-8")

        for suffix, fc in (("runs", runs), ("lifts", lifts), ("pois", pois)):
            path = DATA_DIR / f"{rid}_{suffix}.geojson"
            path.write_text(json.dumps(fc, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
            print(f"[{rid}] {path.name}: {len(fc['features'])} features ({path.stat().st_size / 1024:.0f} KB)")

        meta["resorts"][rid] = {
            "updated": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "runs": len(runs["features"]),
            "lifts": len(lifts["features"]),
            "pois": len(pois["features"]),
            "source": "OpenStreetMap contributors (ODbL)",
        }
        time.sleep(3)

    meta_path.write_text(json.dumps(meta, indent=2), encoding="utf-8")
    return 1 if failures and wanted is None and failures == len(config["resorts"]) else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
