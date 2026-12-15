#!/usr/bin/env python3
"""Build 24 hours of 5-minute Maine temperature frames (the best estimate) for the web viewer.

Best estimate = hourly RTMA + 60% of the mean (station ob - RTMA) over the Mesonet.
RTMA is interpolated between hours. After the newest analysis it is held, and the average
station temperature change since that hour is added, and the result is averaged with the
same estimate made from the newer 15-minute RTMA Rapid Update.

    python build.py --out site/data
"""
import argparse, gzip, json, math, re, sys, time, urllib.error, urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import pygrib
import pyproj

MCO = "https://mco.umaine.edu/mesonet/"
S3 = "https://noaa-rtma-pds.s3.amazonaws.com/"
ET = ZoneInfo("America/New_York")               # Mesonet CSV stamps are Eastern
UTC = timezone.utc
STEP = timedelta(minutes=5)
HOURS = 24
MAX_INNOV = 8.0                                  # degC, gross-error check against RTMA
MATCH_KM = 30.0           # reach of each station's own correction (Gaussian length)
MATCH_NOISE = 0.05        # small observation noise, so the grid passes close to the readings
F_STEP = 0.25                                    # finest degF per byte code
SHARE = 0.6                                      # of the mean Mesonet-minus-RTMA offset (chosen by test, README)
RU_SHARE = 0.5                                   # the same, against the Rapid Update
BBOX = (-71.35, -66.75, 42.90, 47.60)            # RTMA subset: west, east, south, north
HERE = Path(__file__).resolve().parent


# ---------------------------------------------------------------- downloads
def get(url, start=None, end=None, tries=3):
    """(status, body). start=-n asks for the last n bytes."""
    headers = {"User-Agent": "maine-mesonet-viewer (github.com/aaronperry-dev)"}
    if start is not None:
        headers["Range"] = f"bytes={start}" if start < 0 else f"bytes={start}-{end if end else ''}"
    req = urllib.request.Request(url, headers=headers)
    for i in range(tries):
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.status, r.read()
        except urllib.error.HTTPError as e:
            if e.code in (403, 404) or i == tries - 1:
                raise
        except OSError:
            if i == tries - 1:
                raise
        time.sleep(2 * (i + 1))


# ---------------------------------------------------------------- Mesonet
def station_list():
    """Station metadata from the Maine Mesonet web app, so new sites appear on their own."""
    js = get(MCO + "js_v28/mesonet_init.min.js")[1].decode("utf-8", "replace")
    pat = (r'\{id:"(\w+)",id_long:"(\w+)",[^{}]*?town_city:"([^"]*)",[^{}]*?'
           r'lat:([-\d.]+),lon:([-\d.]+)')
    found = re.findall(pat, js[js.find("stn_meta=["):])
    if not found:
        sys.exit("Could not read the station list; the Mesonet site layout has changed.")
    return [dict(id=a, sid=b, name=c, lat=float(d), lon=float(e)) for a, b, c, d, e in found]


def parse_rows(lines, col):
    """{UTC 'YYYYmmddHHMM' on a 5-minute mark: degC}. Stamps look like 2026-12-14T2230:30."""
    out = {}
    for line in lines:
        f = line.split(",")
        try:
            local = datetime.strptime(f[0][:15], "%Y-%m-%dT%H%M").replace(tzinfo=ET)
            value = float(f[col])
        except (ValueError, IndexError):
            continue
        if -45 < value < 45:
            t = local.astimezone(UTC)
            t -= timedelta(minutes=t.minute % 5)
            out[f"{t:%Y%m%d%H%M}"] = value
    return out


def station_obs(st, cached, now):
    """Merge new rows into the cache. Only the tail of the file is read when possible."""
    url = f"{MCO}csv/5min/{st['id']}/{st['id']}_5min_last7_primary.csv"
    series, col = dict(cached.get("series", {})), cached.get("col")
    recent = series and max(series) > f"{now - timedelta(hours=2):%Y%m%d%H%M}"
    try:
        status, body = get(url, start=-12000) if recent and col else get(url)
    except OSError as e:
        print(f"  {st['sid']}: download failed ({e})")
        return {"series": series, "col": col}
    lines = body.decode("utf-8", "replace").split("\n")
    if status == 206:
        lines = lines[1:]                        # first line is cut in the middle
    else:
        col = lines[0].strip().split(",").index("tair [degC]")
    series.update(parse_rows(lines, col))
    oldest = f"{now - timedelta(hours=HOURS + 4):%Y%m%d%H%M}"
    return {"series": {k: v for k, v in series.items() if k >= oldest}, "col": col}


# ---------------------------------------------------------------- RTMA (hourly) and Rapid Update
def rtma_url(t):
    return f"{S3}rtma2p5.{t:%Y%m%d}/rtma2p5.t{t:%H}z.2dvaranl_ndfd.grb2_wexp"


def ru_url(t):
    return f"{S3}rtma2p5_ru.{t:%Y%m%d}/rtma2p5_ru.t{t:%H%M}z.2dvaranl_ndfd.grb2"


def available_cycles(now):
    found = []
    for day in (now - timedelta(days=2), now - timedelta(days=1), now):
        xml = get(f"{S3}?list-type=2&prefix=rtma2p5.{day:%Y%m%d}/")[1].decode()
        for d, hm in re.findall(r"rtma2p5\.(\d{8})/rtma2p5\.t(\d{2})z\.2dvaranl_ndfd\.grb2_wexp\.idx", xml):
            found.append(datetime.strptime(d + hm, "%Y%m%d%H").replace(tzinfo=UTC))
    return sorted(set(found))


def download_tmp(t, url=rtma_url):
    """The 2 m temperature GRIB message only, located through the .idx file."""
    try:
        lines = get(url(t) + ".idx")[1].decode().split("\n")
        for i, line in enumerate(lines):
            f = line.split(":")
            if len(f) > 4 and f[3] == "TMP" and f[4] == "2 m above ground":
                end = int(lines[i + 1].split(":")[1]) - 1
                return t, get(url(t), start=int(f[1]), end=end)[1]
    except (OSError, IndexError) as e:
        print(f"  RTMA {t:%d/%H%M}z skipped: {e}")
    return t, None


def decode(msg_bytes, cache):
    """degC on the Maine subset of the native grid; saves the grid definition once."""
    msg = pygrib.fromstring(msg_bytes)
    grid_file = cache / "grid.npz"
    if not grid_file.exists():
        lat, lon = msg.latlons()
        lon = (lon + 180) % 360 - 180
        w, e, s, n = BBOX
        jj, ii = np.where((lon >= w) & (lon <= e) & (lat >= s) & (lat <= n))
        proj = pyproj.Proj(dict(msg.projparams))
        x0, y0 = proj(lon[0, 0], lat[0, 0])
        dx, dy = msg["DxInMetres"] / 1000, msg["DyInMetres"] / 1000
        x = x0 / 1000 + dx * np.arange(ii.min(), ii.max() + 1)
        y = y0 / 1000 + dy * np.arange(jj.min(), jj.max() + 1)
        gx, gy = proj(lon[jj.min(), ii.min()], lat[jj.min(), ii.min()])
        if np.hypot(gx / 1000 - x[0], gy / 1000 - y[0]) > 0.1:
            sys.exit("Grid projection mismatch")
        np.savez(grid_file, x=x, y=y, window=[jj.min(), jj.max() + 1, ii.min(), ii.max() + 1],
                 proj=json.dumps(dict(msg.projparams)))
    j0, j1, i0, i1 = np.load(grid_file)["window"]
    return np.asarray(msg.values)[j0:j1, i0:i1] - 273.15


def rtma_fields(now, cache):
    """{valid time: degC array} covering the 24-hour window, using the on-disk cache."""
    folder = cache / "rtma"
    folder.mkdir(exist_ok=True)
    first = now - timedelta(hours=HOURS + 1)
    wanted = [t for t in available_cycles(now) if t >= first]
    name = lambda t: folder / f"{t:%Y%m%d%H%M}.npy"
    missing = [t for t in wanted if not name(t).exists()]
    print(f"RTMA: {len(wanted)} analyses in window, downloading {len(missing)}")
    with ThreadPoolExecutor(6) as pool:
        for t, body in pool.map(download_tmp, missing):
            if body:
                np.save(name(t), np.round(decode(body, cache) * 100).astype(np.int16))
    for old in folder.glob("*.npy"):
        if old.stem < f"{first - timedelta(hours=2):%Y%m%d%H%M}":
            old.unlink()
    return {t: np.load(name(t)) / 100.0 for t in wanted if name(t).exists()}


def ru_fields(since, end, cache):
    """{valid time: degC} Rapid Update analyses from the newest hourly one onward. Same grid as hourly."""
    folder = cache / "ru"
    folder.mkdir(exist_ok=True)
    fields, t = {}, since
    while t <= end:
        name = folder / f"{t:%Y%m%d%H%M}.npy"
        if not name.exists():
            try:
                body = download_tmp(t, ru_url)[1]          # not published yet: 404, skipped
                if body:
                    np.save(name, np.round(decode(body, cache) * 100).astype(np.int16))
            except OSError:
                pass
        if name.exists():
            fields[t] = np.load(name) / 100.0
        t += timedelta(minutes=15)
    for old in folder.glob("*.npy"):
        if old.stem < f"{since - timedelta(hours=3):%Y%m%d%H%M}":
            old.unlink()
    return fields


def at_time(fields, times, t):
    """Linear interpolation between analyses; held outside them. -> (field, newest used, held)"""
    k = np.searchsorted([x.timestamp() for x in times], t.timestamp())
    if k == 0:
        return fields[times[0]], times[0], True
    if k == len(times):
        return fields[times[-1]], times[-1], t > times[-1]
    a, b = times[k - 1], times[k]
    w = (t - a) / (b - a)
    return (1 - w) * fields[a] + w * fields[b], b, False


def mesonet_shift(obs, rtma_stn, obs_then=None, share=SHARE):
    """Statewide correction (degC) added to RTMA.

    Normally share x mean(ob - RTMA). For a held analysis pass obs_then, the obs at the
    analysis hour: the offset is taken at that hour and the full mean station change since
    then is added on top.
    """
    if obs_then is None:
        d = obs - rtma_stn
        d = d[np.abs(d) <= MAX_INNOV]
        return share * d.mean() if d.size else 0.0
    change = obs - obs_then
    change = change[np.isfinite(change) & (np.abs(obs_then - rtma_stn) <= MAX_INNOV)]
    return mesonet_shift(obs_then, rtma_stn, share=share) + (change.mean() if change.size else 0.0)


# ---------------------------------------------------------------- difference grid
def station_weights(targets, stations):
    """Gaussian optimum-interpolation weights W (positions in km): field at targets = W @ station values."""
    gauss = lambda a, b: np.exp(-((a[:, None] - b[None]) ** 2).sum(-1) / MATCH_KM ** 2)
    noise = MATCH_NOISE * np.eye(len(stations))
    return np.linalg.solve(gauss(stations, stations) + noise, gauss(stations, targets)).T


def analysis(targets, stations, obs, rtma, rtma_stn, shift, use):
    """Temperature (degC) at the target points. rtma is RTMA there, rtma_stn is RTMA at the stations.

    1. mesonet     the usable station readings, interpolated to the points
    2. difference  RTMA minus that Mesonet grid
    3. detail      what is left of the difference after removing RTMA's disagreement with the
                   stations (RTMA's station values interpolated the same way, minus the Mesonet
                   grid): RTMA's own terrain and coastline pattern
    The result is mesonet + detail. Without step 3, adding the difference back would just
    return RTMA. Far from every station only part of the average disagreement is kept (shift,
    see mesonet_shift), because keeping all of it tested no better than RTMA alone.
    """
    if not use.any():
        return rtma + shift
    weights = station_weights(targets, stations[use])

    def interpolate(values):                      # about the station mean, so it fills the whole map
        return values.mean() + weights @ (values - values.mean())

    mesonet = interpolate(obs[use])
    difference = rtma - mesonet
    disagreement = interpolate(rtma_stn[use]) - mesonet
    detail = difference - disagreement
    far = 1 - weights.sum(axis=1)                 # 0 near stations, 1 far from all of them
    damping = far * ((obs[use] - rtma_stn[use]).mean() - shift)
    return mesonet + detail - damping


# ---------------------------------------------------------------- native grid
def inside(rings, lon, lat):
    """Even-odd point-in-polygon for many points at once."""
    result = np.zeros(lon.shape, bool)
    for ring in rings:
        xs, ys = np.asarray(ring).T
        hit = np.zeros(lon.shape, bool)
        for x1, y1, x2, y2 in zip(xs[:-1], ys[:-1], xs[1:], ys[1:]):
            if y1 == y2:
                continue
            cross = (y1 > lat) != (y2 > lat)
            hit ^= cross & (lon < x1 + (lat - y1) * (x2 - x1) / (y2 - y1))
        result |= hit
    return result


def inside_evenodd(rings, lon, lat):
    """Even-odd over all rings together, the way the basemap fills land: a ring inside another is a hole."""
    result = np.zeros(lon.shape, bool)
    for ring in rings:
        result ^= inside([ring], lon, lat)
    return result


def water_free(lon, lat):
    """Cells that are land and not a lake, by the same outlines the page draws as its basemap (Natural Earth).

    Maine's own outline (maine.json) keeps islands but is coarse along the coast; the basemap coastline is finer.
    A cell counts only if its centre is inside both, and not inside any lake outline.
    """
    base = json.loads((HERE / "basemap.json").read_text())
    near = lambda ring: (max(p[0] for p in ring) > -71.3 and min(p[0] for p in ring) < -66.7
                         and max(p[1] for p in ring) > 42.9 and min(p[1] for p in ring) < 47.6)
    land = inside_evenodd([r for r in base["land"] if near(r)], lon, lat)
    lakes = inside([r for _, r in base["lakes"] if near(r)], lon, lat)
    return land & ~lakes


def lcc_constants(p):
    """Spherical, tangent Lambert conformal: what the page needs to find the cell under a pixel (km)."""
    phi1 = math.radians(p["lat_1"])
    n = math.sin(phi1)
    rf = p["a"] / 1000 * math.cos(phi1) * math.tan(math.pi / 4 + phi1 / 2) ** n / n
    rho0 = rf / math.tan(math.pi / 4 + math.radians(p["lat_0"]) / 2) ** n
    return {"n": n, "rf": rf, "rho0": rho0, "lon0": (p["lon_0"] + 180) % 360 - 180}


class Geometry:
    """RTMA's own cells over Maine's land, lakes and ocean left out. Nothing is resampled."""

    def __init__(self, stations, cache):
        g = np.load(cache / "grid.npz")
        self.x, self.y = g["x"], g["y"]
        params = json.loads(str(g["proj"]))
        proj = pyproj.Proj(params)
        gx, gy = np.meshgrid(self.x, self.y)
        lon, lat = proj(gx * 1000, gy * 1000, inverse=True)
        inmaine = inside(json.loads((HERE / "maine.json").read_text()), lon, lat) & water_free(lon, lat)
        self.cj, self.ci = np.nonzero(inmaine)           # row, column of every Maine cell
        j0, j1, i0, i1 = self.cj.min(), self.cj.max() + 1, self.ci.min(), self.ci.max() + 1
        self.mask = inmaine[j0:j1, i0:i1]                # rows run south to north
        sx, sy = proj([s["lon"] for s in stations], [s["lat"] for s in stations])
        self.stn = np.column_stack([sx, sy]) / 1000
        self.cells = np.column_stack([self.x[self.ci], self.y[self.cj]])   # km
        self.grid = {"x0": float(self.x[i0]), "y0": float(self.y[j0]),
                     "dx": float(self.x[1] - self.x[0]), "dy": float(self.y[1] - self.y[0]),
                     "nx": int(i1 - i0), "ny": int(j1 - j0), **lcc_constants(params)}

    def at_stations(self, field):
        """Bilinear interpolation of a native field to the station points."""
        fx = (self.stn[:, 0] - self.x[0]) / (self.x[1] - self.x[0])
        fy = (self.stn[:, 1] - self.y[0]) / (self.y[1] - self.y[0])
        i, j = np.floor(fx).astype(int), np.floor(fy).astype(int)
        a, b = fx - i, fy - j
        return ((1 - a) * (1 - b) * field[j, i] + a * (1 - b) * field[j, i + 1]
                + (1 - a) * b * field[j + 1, i] + a * b * field[j + 1, i + 1])

# ---------------------------------------------------------------- frames
to_f = lambda c: np.asarray(c) * 1.8 + 32


def encode(mask, planes):
    """One uint8 layer per plane (the viewer uses one: the best estimate); 0 = outside Maine.
    -> (offset degF, step, gzip bytes)"""
    values = [to_f(p) for p in planes]
    offset = float(np.floor(min(v.min() for v in values)))
    span = max(v.max() for v in values) - offset
    step = max(F_STEP, math.ceil(span / 253 * 1000) / 1000)          # widen rather than clip
    blob = b""
    for v in values:
        grid = np.zeros(mask.shape, np.uint8)
        grid[mask] = np.rint((v - offset) / step) + 1
        blob += grid.tobytes()
    return offset, step, gzip.compress(blob, 6, mtime=0)


def build(out, cache, now=None):
    now = now or datetime.now(UTC)
    out.mkdir(parents=True, exist_ok=True)
    cache.mkdir(parents=True, exist_ok=True)

    stations = station_list()
    obs_file = cache / "obs.json"
    old = json.loads(obs_file.read_text()) if obs_file.exists() else {}
    with ThreadPoolExecutor(4) as pool:
        got = list(pool.map(lambda s: station_obs(s, old.get(s["sid"], {}), now), stations))
    store = {s["sid"]: g for s, g in zip(stations, got)}
    obs_file.write_text(json.dumps(store))
    series = [store[s["sid"]]["series"] for s in stations]

    # newest 5-minute slot that all but two stations have reported
    need = max(3, len(stations) - 2)
    t = now.replace(second=0, microsecond=0) - timedelta(minutes=now.minute % 5)
    for _ in range(12 * 6):
        if sum(f"{t:%Y%m%d%H%M}" in s for s in series) >= need:
            break
        t -= STEP
    else:
        sys.exit("No recent Mesonet observations; keeping the previous site.")
    end = t

    fields = rtma_fields(end, cache)
    if not fields:
        sys.exit("No RTMA analyses available.")
    times = sorted(fields)
    geo = Geometry(stations, cache)
    ru = ru_fields(times[-1], end, cache)                    # only matters after the newest hourly analysis
    ru_times = sorted(ru)

    frames, written = [], set()
    errors = {"Best estimate": [], "Raw RTMA": []}
    t = end - timedelta(hours=HOURS)
    while t <= end:
        key = f"{t:%Y%m%d%H%M}"
        obs = np.array([s.get(key, np.nan) for s in series])
        field, newest, held = at_time(fields, times, t)
        rtma_stn = geo.at_stations(field)
        ok = np.abs(rtma_stn - obs) <= MAX_INNOV          # False where the ob is missing
        if ok.sum() >= 3:
            obs_at = lambda when: np.array([s.get(f"{when:%Y%m%d%H%M}", np.nan) for s in series])
            then = obs_at(newest) if held and t > newest else None
            shift = mesonet_shift(obs, rtma_stn, then)
            base, base_stn, ru_used = field[geo.cj, geo.ci], rtma_stn, None
            if then is not None and ru_times and ru_times[-1] > newest:
                # average the held hourly estimate with the fresher Rapid Update one
                ru_field, ru_used, ru_held = at_time(ru, ru_times, t)
                ru_stn = geo.at_stations(ru_field)
                ru_then = obs_at(ru_used) if ru_held and t > ru_used else None
                shift = (shift + mesonet_shift(obs, ru_stn, ru_then, share=RU_SHARE)) / 2
                base = (base + ru_field[geo.cj, geo.ci]) / 2
                base_stn = (rtma_stn + ru_stn) / 2
            cells = analysis(geo.cells, geo.stn, obs, base, base_stn, shift, ok)
            offset, step, blob = encode(geo.mask, [cells])
            name = f"f_{key}.bin.gz"
            (out / name).write_bytes(blob)
            written.add(name)
            num = lambda v: None if np.isnan(v) else round(float(v), 1)
            frames.append({
                "time": f"{t:%Y-%m-%dT%H:%MZ}", "file": name, "offset": offset, "step": step,
                "obs": [num(to_f(v)) if g else None for v, g in zip(obs, ok)],
                "shift": round(float(shift) * 1.8, 2),             # degF
                "rtma_time": f"{newest:%Y-%m-%dT%H:%MZ}", "held": bool(held),
                "best": [num(to_f(v)) for v in analysis(geo.stn, geo.stn, obs, base_stn, base_stn, shift, ok)],
                "ru_time": f"{ru_used:%Y-%m-%dT%H:%MZ}" if ru_used else None,
            })
            if t in fields:                                # skill, at real analysis times only
                for k in np.flatnonzero(ok):             # same rule as the map, without station k
                    use = ok.copy()
                    use[k] = False
                    part = mesonet_shift(obs[use], rtma_stn[use], None if then is None else then[use])
                    guess = analysis(geo.stn[k:k + 1], geo.stn, obs, rtma_stn[k:k + 1], rtma_stn, part, use)[0]
                    errors["Best estimate"].append(abs(guess - obs[k]) * 1.8)
                errors["Raw RTMA"] += list(np.abs(rtma_stn[ok] - obs[ok]) * 1.8)
        t += STEP
    if not frames:
        sys.exit("No frames could be built.")

    manifest = {
        "built": f"{datetime.now(UTC):%Y-%m-%dT%H:%MZ}",
        "version": int(time.time()),
        "grid": geo.grid,
        "stations": [{k: s[k] for k in ("sid", "name", "lat", "lon")} for s in stations],
        "frames": frames,
        "skill_mae_f": {k: round(float(np.mean(v)), 2) for k, v in errors.items() if v},
    }
    (out / "manifest.json").write_text(json.dumps(manifest, separators=(",", ":")))
    for old_file in out.glob("f_*.bin.gz"):
        if old_file.name not in written:
            old_file.unlink()
    print(f"{len(frames)} frames, {frames[0]['time']} to {frames[-1]['time']}; "
          f"{len(stations)} stations; leave-one-out MAE degF {manifest['skill_mae_f']}")


def main():
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("--out", type=Path, default=Path("site/data"))
    p.add_argument("--cache", type=Path, default=Path("cache"))
    a = p.parse_args()
    build(a.out, a.cache)


if __name__ == "__main__":
    main()
