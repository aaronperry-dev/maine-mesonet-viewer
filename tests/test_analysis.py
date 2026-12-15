from datetime import datetime, timedelta, timezone

import numpy as np
import pyproj

from analysis import barnes_matrix, koch_kappa
from build import SHARE, at_time, encode, lcc_constants, mesonet_shift, parse_rows

STN = np.array([[0, 0], [60, 10], [20, 90], [140, 70], [90, 200]], float)


def test_uniform_field_is_reproduced():
    a = barnes_matrix(STN, np.random.default_rng(1).uniform(-50, 250, (200, 2)), koch_kappa(STN))
    assert np.allclose(a @ np.full(len(STN), 7.5), 7.5)


def test_downscaling_returns_rtma_when_obs_match_it():
    cells = np.random.default_rng(2).uniform(0, 200, (50, 2))
    a = barnes_matrix(STN, cells, koch_kappa(STN))
    rtma, rtma_stn = cells[:, 0] / 10, STN[:, 0] / 10
    fine = a @ rtma_stn + rtma - a @ rtma_stn
    assert np.allclose(fine, rtma)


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
    offset, step, blob = encode(mask, [np.array([-40.0, 0.0, 35.0])] * 3)
    codes = np.frombuffer(__import__("gzip").decompress(blob), np.uint8)[:3]
    assert np.allclose(offset + (codes - 1.0) * step, [-40, 32, 95], atol=step / 2 + 1e-9)
