# Ski Map — Vail & Beaver Creek Offline GPS PWA

**Live:** https://rickywrq.github.io/vail-ski-map/

A fully offline Progressive Web App for **Vail** and **Beaver Creek** on iPhone. It works with zero cell signal: iPhone GPS talks to satellites directly, and all app code and trail data are cached on the phone.

## Features

| | |
|---|---|
| 🏔 **Two resorts + switching** | Vail (Front Side, Back Bowls, Blue Sky Basin) and Beaver Creek (Village, Bachelor Gulch, Arrowhead, McCoy Park, Grouse, Rose Bowl). Switch with the top-left picker, or let GPS switch automatically. |
| 📍 **GPS + altitude** | High-accuracy position, accuracy circle, altitude in ft / m, speed. |
| ⛷ **"Which run am I on?"** | Shows the run or lift you're on right now (or the nearest lift). |
| 🧭 **Compass** | iOS compass permission, heading cone, heading-up map rotation. |
| 🚩 **Pins** | Meeting point, parking, lunch, custom. Long-press the map or tap 标记. Share a pin link with friends. |
| ➤ **Navigate to anything** | Arrow, distance, and elevation difference to a pin, a lift's bottom station, a run entry, or a lodge. |
| 🚡 **Nearby** | Lifts, restaurants, restrooms, patrol, and parking, sorted by distance. |
| 📈 **Track recording** | Distance, vertical, top speed, run count, time. Export as GPX. Keeps the screen awake while recording. |
| 🆘 **SOS** | Coordinates (decimal + DMS), altitude, current run. One tap to call 911, copy, or share. |
| 🌙 **Dark mode** | Auto, light, or dark. Units: imperial or metric. |
| 🗺 **Offline contours** | Optional OpenTopoMap layer, with a one-tap download for the current resort. |
| 🔄 **Auto data refresh** | A GitHub Action re-pulls OpenStreetMap data every Monday. The app updates its data in the background the next time you're online. |
| 📤 **Export** | Pins → GPX, track → GPX, resort data → GeoJSON. |

## Before you go (iPhone)

1. Open the link in **Safari** and wait for the top-right pill to say **离线就绪**.
2. **Share → Add to Home Screen**.
3. Tap **GPS** and allow location. Then go to *Settings → Privacy & Security → Location Services → Safari Websites* and choose **While Using the App**.
4. Optional: Settings (tap the pill) → **下载本雪场等高线**.
5. Test it: turn on **Airplane Mode** and open the app from your Home Screen.

## Data

Trail and lift data © OpenStreetMap contributors (ODbL). To refresh manually:

```bash
python scripts/fetch_resorts.py            # all resorts
python scripts/fetch_resorts.py beavercreek
```

To add a resort, add an entry to `resorts.json` (bbox + zones), add its id to `RESORTS` in `sw.js`, then run the script.
