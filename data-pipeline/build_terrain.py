"""Download AWS Terrarium z13 elevation tiles and build an ENU Float32 heightmap."""

from __future__ import annotations

import array
import io
import json
import math
import os
import pathlib
import sys
import time
import urllib.request
from typing import Any

from PIL import Image

from geo_utils import (
    BBOX_ENU,
    EAST,
    METERS_PER_DEG_LAT,
    METERS_PER_DEG_LON,
    NORTH,
    ORIGIN_LAT,
    ORIGIN_LON,
    SOUTH,
    WEST,
    enu_to_latlon,
    latlon_to_mercator_tile_float,
)

ZOOM = 13
TILE_SIZE = 256
GRID_COLS = 600
GRID_ROWS = 750
TILE_URL_TMPL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"

PIPELINE_DIR = pathlib.Path(__file__).resolve().parent
PROJECT_DIR = PIPELINE_DIR.parent
CACHE_DIR = PIPELINE_DIR / "cache" / "terrarium"
OUT_DIR = PROJECT_DIR / "public" / "data"


def download_tile(z: int, x: int, y: int) -> tuple[pathlib.Path, bool]:
    """Download a Terrarium PNG tile to local cache. Returns (path, was_downloaded)."""
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    tile_path = CACHE_DIR / f"{z}_{x}_{y}.png"
    if tile_path.is_file() and tile_path.stat().st_size > 0:
        return tile_path, False

    url = TILE_URL_TMPL.format(z=z, x=x, y=y)
    last_err: Exception | None = None
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "HK-LRT-3D-Sim/1.0"})
            with urllib.request.urlopen(req, timeout=20) as resp:
                raw = resp.read()
            # Validate image bytes before caching
            Image.open(io.BytesIO(raw)).verify()
            tmp = tile_path.with_suffix(f".{os.getpid()}.tmp")
            with tmp.open("wb") as f:
                f.write(raw)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, tile_path)
            return tile_path, True
        except Exception as e:  # noqa: BLE001
            last_err = e
            print(f"  [retry {attempt + 1}/3] {url} -> {e}")
            time.sleep(1.5 * (attempt + 1))

    raise RuntimeError(f"Failed to download Terrarium tile {url}: {last_err}")


def build_terrain() -> dict[str, Any]:
    print("=== [1/3] Building Terrain Heightmap (AWS Terrarium z13) ===")
    fx0, fy0 = latlon_to_mercator_tile_float(NORTH, WEST, ZOOM)
    fx1, fy1 = latlon_to_mercator_tile_float(SOUTH, EAST, ZOOM)
    tx0, ty0 = math.floor(fx0), math.floor(fy0)
    tx1, ty1 = math.floor(fx1), math.floor(fy1)

    nx_tiles = tx1 - tx0 + 1
    ny_tiles = ty1 - ty0 + 1
    total_tiles = nx_tiles * ny_tiles
    print(f"  Tile range z={ZOOM}: x=[{tx0}..{tx1}], y=[{ty0}..{ty1}] ({total_tiles} tiles)")

    stitched_w = nx_tiles * TILE_SIZE
    stitched_h = ny_tiles * TILE_SIZE
    stitched = Image.new("RGB", (stitched_w, stitched_h))

    downloaded = 0
    for ty in range(ty0, ty1 + 1):
        for tx in range(tx0, tx1 + 1):
            path, was_dl = download_tile(ZOOM, tx, ty)
            if was_dl:
                downloaded += 1
            with Image.open(path) as im:
                stitched.paste(im.convert("RGB"), ((tx - tx0) * TILE_SIZE, (ty - ty0) * TILE_SIZE))

    print(f"  Stitched {total_tiles} tiles ({downloaded} newly downloaded, {total_tiles - downloaded} cached) -> {stitched_w}x{stitched_h}px")

    # Decode Terrarium RGB -> float elevation in meters, clamp below sea level to 0.0
    rgb_bytes = stitched.tobytes()
    elev = [0.0] * (stitched_w * stitched_h)
    for idx in range(stitched_w * stitched_h):
        off = idx * 3
        r = rgb_bytes[off]
        g = rgb_bytes[off + 1]
        b = rgb_bytes[off + 2]
        h = (r * 256.0 + g + b / 256.0) - 32768.0
        elev[idx] = h if h > 0.0 else 0.0

    # Resample onto regular ENU grid (row 0 = North minZ, row rows-1 = South maxZ)
    min_x = BBOX_ENU["minX"]
    max_x = BBOX_ENU["maxX"]
    min_z = BBOX_ENU["minZ"]
    max_z = BBOX_ENU["maxZ"]
    width_m = max_x - min_x
    depth_m = max_z - min_z
    cell_x = width_m / (GRID_COLS - 1)
    cell_z = depth_m / (GRID_ROWS - 1)

    out_data = array.array("f", [0.0] * (GRID_COLS * GRID_ROWS))
    min_h = float("inf")
    max_h = float("-inf")
    peak_info = {"x": 0.0, "z": 0.0, "lat": ORIGIN_LAT, "lon": ORIGIN_LON, "height": 0.0}

    max_px = stitched_w - 1.0001
    max_py = stitched_h - 1.0001

    for row in range(GRID_ROWS):
        z = min_z + row * cell_z
        row_off = row * GRID_COLS
        for col in range(GRID_COLS):
            x = min_x + col * cell_x
            lat, lon = enu_to_latlon(x, z)
            fx, fy = latlon_to_mercator_tile_float(lat, lon, ZOOM)
            px = min(max((fx - tx0) * TILE_SIZE, 0.0), max_px)
            py = min(max((fy - ty0) * TILE_SIZE, 0.0), max_py)

            ix = int(px)
            iy = int(py)
            dx = px - ix
            dy = py - iy

            i00 = iy * stitched_w + ix
            h00 = elev[i00]
            h10 = elev[i00 + 1]
            h01 = elev[i00 + stitched_w]
            h11 = elev[i00 + stitched_w + 1]

            h0 = h00 + (h10 - h00) * dx
            h1 = h01 + (h11 - h01) * dx
            h = h0 + (h1 - h0) * dy
            if h < 0.0:
                h = 0.0

            out_data[row_off + col] = h
            if h < min_h:
                min_h = h
            if h > max_h:
                max_h = h
                peak_info = {
                    "x": round(x, 2),
                    "z": round(z, 2),
                    "lat": round(lat, 6),
                    "lon": round(lon, 6),
                    "height": round(h, 2),
                }

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    bin_path = OUT_DIR / "terrain_heightmap.bin"
    if sys.byteorder != "little":
        out_data.byteswap()
    tmp_bin = bin_path.with_suffix(".tmp")
    with tmp_bin.open("wb") as f:
        out_data.tofile(f)
    os.replace(tmp_bin, bin_path)

    meta: dict[str, Any] = {
        "origin": {"lat": ORIGIN_LAT, "lon": ORIGIN_LON, "name": "Siu Hong Station"},
        "bbox": {"south": SOUTH, "north": NORTH, "west": WEST, "east": EAST},
        "metersPerDegLat": round(METERS_PER_DEG_LAT, 4),
        "metersPerDegLon": round(METERS_PER_DEG_LON, 4),
        "minX": round(min_x, 3),
        "maxX": round(max_x, 3),
        "minZ": round(min_z, 3),
        "maxZ": round(max_z, 3),
        "widthMeters": round(width_m, 3),
        "depthMeters": round(depth_m, 3),
        "cols": GRID_COLS,
        "rows": GRID_ROWS,
        "cellSizeX": round(cell_x, 4),
        "cellSizeZ": round(cell_z, 4),
        "minHeight": round(min_h, 3),
        "maxHeight": round(max_h, 3),
        "peakLocation": peak_info,
        "zoom": ZOOM,
        "tilesTotal": total_tiles,
        "tilesDownloaded": downloaded,
        "encoding": "float32le",
        "rowOrder": "north_to_south_minZ_to_maxZ",
        "source": "AWS Elevation Tiles (Terrarium)",
    }

    meta_path = OUT_DIR / "terrain_meta.json"
    tmp_meta = meta_path.with_suffix(".tmp")
    with tmp_meta.open("w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)
    os.replace(tmp_meta, meta_path)

    print(
        f"  Wrote {bin_path.name} ({bin_path.stat().st_size / 1024:.1f} KB), "
        f"grid {GRID_COLS}x{GRID_ROWS} ({cell_x:.1f}m x {cell_z:.1f}m)"
    )
    print(
        f"  Height range: {min_h:.2f}m .. {max_h:.2f}m "
        f"(peak at lat={peak_info['lat']}, lon={peak_info['lon']}, ENU=({peak_info['x']}, {peak_info['z']}))"
    )
    return meta


if __name__ == "__main__":
    build_terrain()
