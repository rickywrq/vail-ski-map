#!/usr/bin/env python3
"""Fetch Vail Ski Resort runs, lifts, and key POIs from OpenStreetMap via Overpass API.

Outputs clean GeoJSON files into ../data/:
  - vail_runs.geojson   (piste:type=downhill/etc. lines & areas)
  - vail_lifts.geojson  (aerialway=* lines)
  - vail_pois.geojson   (peaks, lodges, restaurants, viewpoints, patrol, parking)
"""

from __future__ import annotations

import json
import pathlib
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

# Bounding box covering Vail Front Side, Back Bowls, and Blue Sky Basin
# (south, west, north, east)
VAIL_BBOX = (39.560, -106.415, 39.655, -106.290)

OVERPASS_ENDPOINTS = [
    "https://lz4.overpass-api.de/api/interpreter",
    "https://z.overpass-api.de/api/interpreter",
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]

QUERY_TEMPLATE = """
[out:json][timeout:25];
(
  way["piste:type"]({s},{w},{n},{e});
  way["aerialway"]({s},{w},{n},{e});
  node["aerialway"="station"]({s},{w},{n},{e});
  node["natural"="peak"]({s},{w},{n},{e});
  node["amenity"="restaurant"]["name"]({s},{w},{n},{e});
  node["amenity"="cafe"]["name"]({s},{w},{n},{e});
  node["amenity"="shelter"]["name"]({s},{w},{n},{e});
  node["emergency"="mountain_rescue"]({s},{w},{n},{e});
  node["tourism"="viewpoint"]["name"]({s},{w},{n},{e});
);
out body geom;
""".strip()


def fetch_overpass(query: str) -> dict:
    data = urllib.parse.urlencode({"data": query}).encode("utf-8")
    last_err = None
    for endpoint in OVERPASS_ENDPOINTS:
        print(f"Querying {endpoint} ...", flush=True)
        req = urllib.request.Request(
            endpoint,
            data=data,
            headers={
                "User-Agent": "VailOfflineSkiPWA/1.0 (personal offline ski map)",
                "Content-Type": "application/x-www-form-urlencoded",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                raw = resp.read().decode("utf-8")
                return json.loads(raw)
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as err:
            print(f"  Failed ({endpoint}): {err}", flush=True)
            last_err = err
            time.sleep(1)
    raise RuntimeError(f"All Overpass endpoints failed. Last error: {last_err}")


def normalize_difficulty(raw: str | None) -> str:
    if not raw:
        return "unknown"
    v = raw.strip().lower()
    mapping = {
        "novice": "novice",
        "easy": "easy",
        "intermediate": "intermediate",
        "advanced": "advanced",
        "expert": "expert",
        "freeride": "expert",
        "extreme": "expert",
    }
    return mapping.get(v, "unknown")


def way_coords(el: dict) -> list[list[float]]:
    geom = el.get("geometry") or []
    return [[round(pt["lon"], 6), round(pt["lat"], 6)] for pt in geom]


def way_centroid(coords: list[list[float]]) -> list[float]:
    lon = sum(c[0] for c in coords) / len(coords)
    lat = sum(c[1] for c in coords) / len(coords)
    return [round(lon, 6), round(lat, 6)]


def convert_elements(osm: dict) -> tuple[dict, dict, dict]:
    runs = []
    lifts = []
    pois = []
    seen_poi_keys: set[tuple[str, float, float]] = set()

    for el in osm.get("elements", []):
        tags = el.get("tags") or {}
        el_type = el.get("type")

        if el_type == "way" and "piste:type" in tags:
            coords = way_coords(el)
            if len(coords) < 2:
                continue
            piste_type = tags.get("piste:type", "")
            if piste_type not in {"downhill", "skitour", "nordic", "sled", "connection"}:
                continue
            name = tags.get("piste:name") or tags.get("name") or ""
            diff = normalize_difficulty(tags.get("piste:difficulty"))
            is_area = (
                tags.get("area") == "yes"
                and len(coords) >= 4
                and coords[0] == coords[-1]
            )
            geom = (
                {"type": "Polygon", "coordinates": [coords]}
                if is_area
                else {"type": "LineString", "coordinates": coords}
            )
            runs.append(
                {
                    "type": "Feature",
                    "id": f"way/{el['id']}",
                    "properties": {
                        "name": name,
                        "piste_type": piste_type,
                        "difficulty": diff,
                        "grooming": tags.get("piste:grooming", ""),
                        "gladed": tags.get("gladed", ""),
                        "lit": tags.get("lit", ""),
                    },
                    "geometry": geom,
                }
            )

        elif el_type == "way" and "aerialway" in tags:
            aw = tags.get("aerialway", "")
            if aw in {"pylon", "station", "goods"}:
                continue
            coords = way_coords(el)
            if len(coords) < 2:
                continue
            lifts.append(
                {
                    "type": "Feature",
                    "id": f"way/{el['id']}",
                    "properties": {
                        "name": tags.get("name", ""),
                        "ref": tags.get("ref", ""),
                        "aerialway": aw,
                        "occupancy": tags.get("aerialway:occupancy", ""),
                        "heating": tags.get("aerialway:heating", ""),
                        "bubble": tags.get("aerialway:bubble", ""),
                    },
                    "geometry": {"type": "LineString", "coordinates": coords},
                }
            )

        else:
            # POIs: peaks, lift stations, restaurants/lodges, viewpoints, rescue
            if el_type == "node":
                pt = [round(el["lon"], 6), round(el["lat"], 6)]
            elif el_type == "way":
                coords = way_coords(el)
                if not coords:
                    continue
                pt = way_centroid(coords)
            else:
                continue

            name = tags.get("name", "").strip()
            category = None
            if tags.get("natural") == "peak":
                category = "peak"
            elif tags.get("aerialway") == "station":
                category = "lift_station"
            elif tags.get("emergency") == "mountain_rescue":
                category = "patrol"
            elif tags.get("amenity") in {"restaurant", "cafe", "fast_food", "shelter"}:
                category = "lodge"
            elif tags.get("amenity") == "toilets":
                category = "toilets"
            elif tags.get("amenity") == "parking":
                category = "parking"
            elif tags.get("tourism") in {"viewpoint", "information", "alpine_hut", "chalet"}:
                category = "viewpoint"

            if not category:
                continue
            # Skip unnamed minor nodes except patrol/toilets
            if not name and category not in {"patrol", "toilets"}:
                continue

            dedup_key = (name.lower() or category, round(pt[0], 4), round(pt[1], 4))
            if dedup_key in seen_poi_keys:
                continue
            seen_poi_keys.add(dedup_key)

            ele_m = None
            if "ele" in tags:
                try:
                    ele_m = round(float(tags["ele"]), 1)
                except ValueError:
                    ele_m = None

            pois.append(
                {
                    "type": "Feature",
                    "id": f"{el_type}/{el['id']}",
                    "properties": {
                        "name": name,
                        "category": category,
                        "ele_m": ele_m,
                        "ele_ft": round(ele_m * 3.28084) if ele_m is not None else None,
                    },
                    "geometry": {"type": "Point", "coordinates": pt},
                }
            )

    return (
        {"type": "FeatureCollection", "features": runs},
        {"type": "FeatureCollection", "features": lifts},
        {"type": "FeatureCollection", "features": pois},
    )


def main() -> int:
    s, w, n, e = VAIL_BBOX
    query = QUERY_TEMPLATE.format(s=s, w=w, n=n, e=e)
    osm = fetch_overpass(query)
    print(f"Downloaded {len(osm.get('elements', []))} raw OSM elements.")

    runs_fc, lifts_fc, pois_fc = convert_elements(osm)

    out_dir = pathlib.Path(__file__).resolve().parent.parent / "data"
    out_dir.mkdir(parents=True, exist_ok=True)

    for fname, fc in [
        ("vail_runs.geojson", runs_fc),
        ("vail_lifts.geojson", lifts_fc),
        ("vail_pois.geojson", pois_fc),
    ]:
        path = out_dir / fname
        path.write_text(json.dumps(fc, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
        size_kb = path.stat().st_size / 1024
        print(f"Wrote {path.name}: {len(fc['features'])} features ({size_kb:.1f} KB)")

    return 0


if __name__ == "__main__":
    sys.exit(main())
