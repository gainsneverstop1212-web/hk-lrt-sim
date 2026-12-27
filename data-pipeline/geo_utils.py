"""Shared geospatial constants and coordinate conversions for the HK Light Rail pipeline."""

from __future__ import annotations

import math

# Local ENU tangent-plane origin: Siu Hong Station (兆康站)
ORIGIN_LAT = 22.4112
ORIGIN_LON = 113.9786

# Bounding box covering Castle Peak, Tuen Mun Ferry Pier, Wetland Park, and Yuen Long
SOUTH = 22.365
NORTH = 22.475
WEST = 113.950
EAST = 114.045

CHUNK_SIZE = 500.0

# WGS84 ellipsoid parameters
_WGS84_A = 6378137.0
_WGS84_E2 = 0.00669437999014
_PHI0 = math.radians(ORIGIN_LAT)
_SIN_PHI0 = math.sin(_PHI0)
_DENOM = math.sqrt(1.0 - _WGS84_E2 * _SIN_PHI0 * _SIN_PHI0)
_MERIDIONAL_R = _WGS84_A * (1.0 - _WGS84_E2) / (_DENOM ** 3)
_PRIME_VERTICAL_R = _WGS84_A / _DENOM

METERS_PER_DEG_LAT = _MERIDIONAL_R * math.pi / 180.0
METERS_PER_DEG_LON = _PRIME_VERTICAL_R * math.cos(_PHI0) * math.pi / 180.0


def latlon_to_enu(lat: float, lon: float) -> tuple[float, float]:
    """Convert WGS84 (lat, lon) to local ENU (x=East, z=-North) in meters."""
    x = (lon - ORIGIN_LON) * METERS_PER_DEG_LON
    z = -(lat - ORIGIN_LAT) * METERS_PER_DEG_LAT
    return x, z


def enu_to_latlon(x: float, z: float) -> tuple[float, float]:
    """Convert local ENU (x=East, z=-North) in meters back to WGS84 (lat, lon)."""
    lat = ORIGIN_LAT - z / METERS_PER_DEG_LAT
    lon = ORIGIN_LON + x / METERS_PER_DEG_LON
    return lat, lon


def latlon_to_mercator_tile_float(lat: float, lon: float, zoom: int) -> tuple[float, float]:
    """Convert WGS84 (lat, lon) to continuous Web Mercator slippy-map tile coordinates."""
    lat_rad = math.radians(lat)
    n = float(1 << zoom)
    fx = (lon + 180.0) / 360.0 * n
    fy = (1.0 - math.asinh(math.tan(lat_rad)) / math.pi) / 2.0 * n
    return fx, fy


def enu_to_chunk(x: float, z: float) -> tuple[int, int]:
    """Return chunk index (cx, cz) for local ENU coordinate (x, z)."""
    return math.floor(x / CHUNK_SIZE), math.floor(z / CHUNK_SIZE)


def _compute_bbox_enu() -> dict[str, float]:
    corners = [
        latlon_to_enu(SOUTH, WEST),
        latlon_to_enu(SOUTH, EAST),
        latlon_to_enu(NORTH, WEST),
        latlon_to_enu(NORTH, EAST),
    ]
    xs = [c[0] for c in corners]
    zs = [c[1] for c in corners]
    return {
        "minX": min(xs),
        "maxX": max(xs),
        "minZ": min(zs),
        "maxZ": max(zs),
    }


BBOX_ENU = _compute_bbox_enu()


def polygon_signed_area(pts: list[tuple[float, float]] | list[list[float]]) -> float:
    """Shoelace signed area of a 2D polygon in (x, z) coordinates."""
    n = len(pts)
    if n < 3:
        return 0.0
    acc = 0.0
    for i in range(n):
        x1, z1 = pts[i][0], pts[i][1]
        x2, z2 = pts[(i + 1) % n][0], pts[(i + 1) % n][1]
        acc += x1 * z2 - x2 * z1
    return 0.5 * acc
