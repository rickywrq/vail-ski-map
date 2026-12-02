# Vail Ski Map — Offline GPS PWA

A lightweight, 100% offline-capable Progressive Web App (PWA) for navigating **Vail Ski Resort** (Front Side, Back Bowls, and Blue Sky Basin) on iPhone with zero cell signal.

## Features

- **100% Offline Ready**: Service Worker precaches MapLibre GL JS, self-hosted vector font glyphs, app shell, and Vail's GeoJSON runs, lifts, and mountain POIs.
- **Hardware GPS + Elevation**: Uses `navigator.geolocation.watchPosition({ enableHighAccuracy: true })` to show live position, accuracy radius, speed, and elevation in **feet (`ft`, matching Vail trail signs)** and meters (`m`).
- **iPhone Compass Heading**: Supports `DeviceOrientationEvent.requestPermission()` (`webkitCompassHeading`) to display a directional cone and optional heading-up map rotation.
- **Offline Trail & Lift Search**: Instant in-memory search across all Vail trails, chairlifts, gondolas, peaks, and lodges.
- **Difficulty Filters & Quick Zones**: Filter Green / Blue / Black / Double Black trails, or jump directly to Front Side, Back Bowls, and Blue Sky Basin.
- **Optional Online Topo Layer**: Toggle OpenTopoMap contours when on Wi-Fi; viewed tiles are automatically cached for offline use.

## iPhone Setup Before Heading to the Mountain

1. Open the GitHub Pages HTTPS URL in **Safari** on your iPhone.
2. Wait until the top-right status pill turns green (**离线就绪**).
3. Tap **Share → Add to Home Screen** (`添加到主屏幕`).
4. Tap **GPS** once and allow location access. Then open **iPhone Settings → Privacy & Security → Location Services → Safari Websites** and choose **While Using the App** so it does not re-prompt on the slopes.
5. **Pre-trip check**: Turn on **Airplane Mode** and reopen the app from your Home Screen to confirm full offline operation.

## Updating Vail OSM Data

Re-run the Overpass API script anytime to refresh trail/lift GeoJSON from OpenStreetMap:

```bash
python scripts/fetch_vail_overpass.py
```
