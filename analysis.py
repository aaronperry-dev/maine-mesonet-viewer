"""Barnes weights and the Mesonet + RTMA-detail downscaling.

    fine = coarse(obs) + [ RTMA - coarse(RTMA sampled at the stations) ]

The two-pass Barnes analysis is linear in the station values, so it is built once as a
(target x station) matrix and reused for every frame that has the same set of stations.
"""
import numpy as np


def sqdist(a, b):
    return ((a[:, None, :] - b[None, :, :]) ** 2).sum(-1)


def weights(targets, stations, kappa):
    d2 = sqdist(targets, stations)
    # subtract the row minimum so far-away points do not underflow to 0/0
    w = np.exp(-(d2 - d2.min(axis=1, keepdims=True)) / kappa)
    return w / w.sum(axis=1, keepdims=True)


def barnes_matrix(stations, targets, kappa, gamma=0.3):
    """A such that A @ values is the two-pass Barnes analysis at the targets."""
    first = weights(targets, stations, kappa)
    residual = np.eye(len(stations)) - weights(stations, stations, kappa)
    return first + weights(targets, stations, gamma * kappa) @ residual


def koch_kappa(stations):
    """Smoothing parameter (Koch et al. 1983) from the mean nearest-station spacing, km^2."""
    d2 = sqdist(stations, stations)
    np.fill_diagonal(d2, np.inf)
    spacing = np.sqrt(d2.min(axis=1)).mean()
    return 5.052 * (2 * spacing / np.pi) ** 2


def leave_one_out(stations, obs, rtma_stn, kappa):
    """Predicted minus observed at each station when it is withheld: (coarse, fine)."""
    n = len(obs)
    coarse, fine = np.empty(n), np.empty(n)
    for i in range(n):
        keep = np.arange(n) != i
        a = barnes_matrix(stations[keep], stations[i:i + 1], kappa)[0]
        coarse[i] = a @ obs[keep] - obs[i]
        fine[i] = a @ obs[keep] + rtma_stn[i] - a @ rtma_stn[keep] - obs[i]
    return coarse, fine
