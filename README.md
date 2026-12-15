# Maine Mesonet 2.5 km Temperature

A GitHub Pages map of Maine temperature every 5 minutes for the past 24 hours, on a 2.5 km grid.

**Experimental.** Not an official analysis; not for safety decisions.

**Not affiliated.** This page and its author are not affiliated with, or endorsed by, the Maine Mesonet program or the University of Maine.

## What the map shows

One product, the **best estimate**, on RTMA's own 2.5 km cells:

1. **Mesonet grid:** station readings interpolated to the cells (Gaussian optimum interpolation about the station mean, length 30 km, noise 0.05).
2. **Difference grid:** `RTMA - Mesonet grid`.
3. **RTMA detail:** the difference, minus RTMA's disagreement with the stations (RTMA's station values interpolated the same way, minus the Mesonet grid).
4. **Map:** `Mesonet grid + RTMA detail`. Far from every station this is damped to RTMA + 60% of the mean station difference. Keeping 100% scored 1.38 F with a station left out (hourly, 8 Nov to 14 Dec), the same as RTMA alone, against 1.32 F.

Lakes and ocean are masked out. A 2.5 km cell is kept only if its centre is inside Maine's outline and the base map's land, and not inside a lake outline (Natural Earth, from `basemap.json`).

RTMA is interpolated between its hourly analyses. Frames newer than the latest one hold it, add the average station temperature change since that hour, and average the result with the same estimate from the newer 15-minute RTMA Rapid Update (offset share 0.5).

Colors are 1 °F steps of the RTMA viewer's ramp (2 °F and 5 °F under Layers). The scale is fixed: the bar under the map always shows -40 to 100 °F, and a temperature has the same color at every time step. Cell values appear when zoomed in.

## Saving an animated GIF

The **GIF** button saves an animated GIF framed on Maine: the box is just outside the state, whatever the screen shows, so the picture is taller than wide. It follows the layers, color steps and station values you have turned on. Choose the period (3 to 24 h), the time step (5 min to 1 h), the width (400 to 800 px) and the speed. Everything is made in the browser; nothing is uploaded.

How it keeps files small without softening the picture:

- One shared 256-color palette for the whole animation. Every temperature step color gets its own exact palette entry, so the colors are identical from frame to frame. The rest of the palette comes from the map, labels and text.
- No dithering and no lossy step. The only reduction is the palette itself.
- After the first frame only the rectangle that changed is stored, and unchanged pixels are marked transparent.
- Identical frames are merged into a longer pause.
- The legend covers the range in the loop (rounded out to 10 °F), so its colors are exact as well.

Sizes are measured in the notes below the build. `gif.js` is the encoder, `gifexport.js` draws the frames.

## Why this method

Leave-one-station-out, every hour, 8 Nov to 14 Dec 2026 (MAE, °F):

| Method | Station left out | At the stations |
| --- | --- | --- |
| Mesonet grid + RTMA detail, far field 60% (used) | 1.32 | 0.06 |
| Mesonet grid + RTMA detail, far field 100% | 1.38 | 0.06 |
| Statewide offset only | 1.32 | 1.21 |
| Original Barnes Mesonet downscaling | 1.95 | 0.57 |
| RTMA alone | 1.38 | |

"At the stations" includes the station in its own analysis, so it shows how closely the map follows the readings, not accuracy. With 5-minute data, 8 to 15 Dec 2026, the left-out error was 1.30 for finished frames and 1.55 for the newest frames. Reaches of 40 km or more raised the error.

Earlier tests, every 7 hours, 1 Sep to 14 Dec 2026 (settings chosen before 8 Nov):

| Method | Scored period | Whole period |
| --- | --- | --- |
| RTMA + 60% mean offset | 1.33 | 1.28 |
| RTMA + optimal interpolation | 1.33 | 1.28 |
| RTMA alone | 1.39 | 1.36 |
| Mesonet 2.5 km, Barnes x9 smoothing | 1.46 | 1.41 |
| Mesonet 2.5 km, Barnes | 1.95 | 1.93 |

* URMA tied RTMA, and averaging the two added less than 0.01 °F, so only RTMA is used.
* The 15-minute RTMA rapid update was worse than hourly RTMA (1.53 vs 1.36).
* For an analysis 1 h old, adding the station trend lowered the error from 1.92 to 1.57 °F (9 to 15 Dec 2026).
* The observations in the long test are hourly means centered on the analysis time.
* With 5-minute observations, 8 to 15 Dec 2026: best estimate 1.30, Rapid Update alone 1.60. For the newest frames, averaging in the Rapid Update lowered the error from 1.63 to 1.55 (one week of testing).
* RTMA may already assimilate these stations, which would make the test optimistic.

## Set up (once)

1. Settings > Pages > Source: **GitHub Actions**.
2. Actions > "Update viewer" > Run workflow. The site is `https://aaronperry-dev.github.io/maine-mesonet-viewer/`.
3. GitHub often starts scheduled runs late. For steady 5-minute updates, trigger the workflow from cron-job.org, as with the radar viewer.

## Data

* Station observations: [Maine Mesonet / Maine Climate Office](https://mco.umaine.edu/mesonet/), read from the files behind its web page. This is not a documented API.
* RTMA: NOAA, from the `noaa-rtma-pds` bucket on AWS.
* Basemap: Natural Earth and GeoNames. Map library: Leaflet (see `LEAFLET-LICENSE`).

## Local run

```
pip install -r requirements.txt
python -m pytest -q
python build.py --out site/data
cp index.html style.css app.js colors.js basemap.js basemap.json leaflet.js leaflet.css site/
python -m http.server -d site
```

Data compiled and map created by Aaron Perry ([aaronperry-dev.github.io](https://aaronperry-dev.github.io)).
