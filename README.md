# Maine Mesonet 2.5 km Temperature

A GitHub Pages map of Maine temperature every 5 minutes for the past 24 hours, on a 2.5 km grid.

**Experimental.** Not an official analysis; not for safety decisions.

**Not affiliated.** This page and its author are not affiliated with, or endorsed by, the Maine Mesonet program or the University of Maine.

## What the map shows

One product, the **best estimate**, on RTMA's own 2.5 km cells:

`T = RTMA + 0.6 x mean(station ob - RTMA at the station)`

RTMA is interpolated between its hourly analyses. Frames newer than the latest one hold it, add the average station temperature change since that hour, and average the result with the same estimate from the newer 15-minute RTMA Rapid Update (offset share 0.5).

Colors are 1 °F steps of the RTMA viewer's ramp (2 °F and 5 °F under Layers). The scale is fixed: the bar under the map always shows -40 to 100 °F, and a temperature has the same color at every time step. Cell values appear when zoomed in.

## Why this method

Leave-one-station-out, 1 Sep to 14 Dec 2026, sampled every 7 hours (MAE, °F). Settings were chosen on data before 8 Nov and scored after it.

| Method | Scored period | Whole period |
| --- | --- | --- |
| RTMA + 60% mean offset (used) | 1.33 | 1.28 |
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
