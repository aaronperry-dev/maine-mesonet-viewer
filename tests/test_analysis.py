import gzip
from datetime import datetime, timedelta, timezone

import numpy as np
import pyproj

from build import SHARE, inside_evenodd, at_time, analysis, encode, lcc_constants, mesonet_shift, parse_rows

def test_eastern_stamps_become_utc():
    assert parse_rows(["2026-12-14T2230:30,96,12.5"], 2) == {"202612150330": 12.5}
    assert parse_rows(["2026-07-14T2230:30,96,20.0"], 2) == {"202607150230": 20.0}


def test_rtma_is_interpolated_then_held():
    t0 = datetime(2026, 12, 15, 3, tzinfo=timezone.utc)
    times = [t0, t0 + timedelta(minutes=15)]
    fields = {times[0]: np.array(0.0), times[1]: np.array(3.0)}
    value, _, held = at_time(fields, times, t0 + timedelta(minutes=5))
    assert np.isclose(value, 1.0) and not held
    value, _, held = at_time(fields, times, t0 + timedelta(minutes=30))
    assert value == 3.0 and held


def test_shift_is_a_share_of_the_mean_offset():
    rtma = np.zeros(4)
    obs = np.array([1.0, 2.0, 3.0, np.nan])
    assert np.isclose(mesonet_shift(obs, rtma), SHARE * 2.0)


def test_held_analysis_follows_the_station_trend():
    rtma, then = np.zeros(3), np.array([1.0, 1.0, 1.0])
    assert np.isclose(mesonet_shift(then - 2.0, rtma, then), SHARE * 1.0 - 2.0)


def test_page_projection_matches_proj():
    p = {"proj": "lcc", "a": 6371200.0, "b": 6371200.0, "lon_0": 265.0, "lat_0": 25.0, "lat_1": 25.0, "lat_2": 25.0}
    c, lon, lat = lcc_constants(p), -69.3, 45.2
    rho = c["rf"] / np.tan(np.pi / 4 + np.radians(lat) / 2) ** c["n"]
    theta = c["n"] * np.radians(lon - c["lon0"])
    x, y = pyproj.Proj(p)(lon, lat)
    assert np.allclose([rho * np.sin(theta), c["rho0"] - rho * np.cos(theta)], [x / 1000, y / 1000])


def test_encoding_never_clips():
    mask = np.ones((1, 3), bool)
    offset, step, blob = encode(mask, [np.array([-40.0, 0.0, 35.0])])
    codes = np.frombuffer(gzip.decompress(blob), np.uint8)
    assert np.allclose(offset + (codes - 1.0) * step, [-40, 32, 95], atol=step / 2 + 1e-9)


def test_rapid_update_share_is_used_for_offset_and_trend():
    base, then = np.zeros(3), np.array([2.0, 2.0, 2.0])
    assert np.isclose(mesonet_shift(then, base, share=0.5), 1.0)
    assert np.isclose(mesonet_shift(then + 1.0, base, then, share=0.5), 2.0)


def test_map_matches_stations_and_keeps_the_statewide_part_far_away():
    stations = np.array([[0.0, 0.0], [60.0, 0.0], [0.0, 80.0]])
    rtma_stn, obs = np.array([1.0, 2.0, 3.0]), np.array([3.0, 1.0, 3.5])
    shift = mesonet_shift(obs, rtma_stn)
    at = analysis(stations, stations, obs, rtma_stn, rtma_stn, shift, np.ones(3, bool))
    assert np.allclose(at, obs, atol=0.15)
    far = np.array([[500.0, 500.0], [600.0, 500.0]])
    rtma = np.array([-4.0, 6.0])                       # RTMA's own detail must survive
    grid = analysis(far, stations, obs, rtma, rtma_stn, shift, np.ones(3, bool))
    assert np.allclose(grid, rtma + shift)


def test_a_missing_station_is_ignored():
    stations = np.array([[0.0, 0.0], [60.0, 0.0]])
    obs, use = np.array([1.0, np.nan]), np.array([True, False])
    grid = analysis(stations, stations, obs, np.zeros(2), np.zeros(2), 0.5, use)
    assert np.isfinite(grid).all() and np.isclose(grid[0], 1.0, atol=0.05)


def test_a_ring_inside_a_ring_is_a_hole():
    square = lambda a, b: [[a, a], [b, a], [b, b], [a, b], [a, a]]
    lon, lat = np.array([5.0, 5.0, 20.0]), np.array([5.0, 1.0, 5.0])
    got = inside_evenodd([square(0, 10), square(3, 7)], lon, lat)      # a lake (second ring) inside land
    assert got.tolist() == [False, True, False]


def test_gif_encoder_round_trips(tmp_path):
    """gif.js writes a GIF that PIL decodes back to the same pixels, with unchanged pixels left transparent."""
    import shutil, subprocess
    if not shutil.which("node"):
        import pytest
        pytest.skip("node is not installed")
    pytest = __import__("pytest")
    Image = pytest.importorskip("PIL.Image")
    out = tmp_path / "t.gif"
    js = """
const {GifWriter, Palette} = require('./gif.js');
const W = 40, H = 30, pal = new Uint8Array(768);
for (let i = 0; i < 255; i++) { pal[3*i] = i; pal[3*i+1] = 255 - i; pal[3*i+2] = (i * 7) & 255; }
const w = new GifWriter(W, H, pal, 255);
const a = new Uint8Array(W*H); for (let i = 0; i < a.length; i++) a[i] = (i * 5) % 250;
w.frame(0, 0, W, H, a, 10);
const b = new Uint8Array(10*8).fill(255); for (let i = 0; i < b.length; i += 3) b[i] = 7;
w.frame(5, 4, 10, 8, b, 20);
require('fs').writeFileSync(process.argv[1], w.finish());
"""
    subprocess.run(["node", "-e", js, str(out)], cwd=str(__import__("pathlib").Path(__file__).parent.parent), check=True)
    im = Image.open(out)
    assert im.size == (40, 30) and im.n_frames == 2
    f0 = im.convert("RGB").copy()
    im.seek(1)
    f1 = im.convert("RGB").copy()
    assert f0.getpixel((1, 0)) == f1.getpixel((1, 0))            # unchanged pixel carried over
    assert f1.getpixel((5, 4)) == (7, 248, 49)                     # changed pixel
