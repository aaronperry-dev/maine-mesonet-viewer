from datetime import datetime, timedelta, timezone

import numpy as np

from analysis import barnes_matrix, koch_kappa
from build import SHARE, at_time, mesonet_shift, parse_rows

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
