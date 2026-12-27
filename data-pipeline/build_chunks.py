"""Fetch OSM buildings, roads, waterways, and coastlines and partition into 500m x 500m ENU chunks."""

from __future__ import annotations

import json
import math
import os
import pathlib
import re
from collections import defaultdict
from typing import Any

from geo_utils import (
    BBOX_ENU,
    CHUNK_SIZE,
    EAST,
    NORTH,
    SOUTH,
    WEST,
    enu_to_chunk,
    latlon_to_enu,
    polygon_signed_area,
)
from overpass_client import fetch_overpass

PIPELINE_DIR = pathlib.Path(__file__).resolve().parent
PROJECT_DIR = PIPELINE_DIR.parent
CHUNKS_DIR = PROJECT_DIR / "public" / "data" / "chunks"
WATER_GLOBAL_PATH = PROJECT_DIR / "public" / "data" / "water_global.json"
MAJOR_ROADS_GLOBAL_PATH = PROJECT_DIR / "public" / "data" / "major_roads_global.json"

LAT_ROWS = 5
LON_COLS = 4
TILE_OVERLAP = 0.0005

VILLAGE_TYPES = {
    "house", "detached", "terrace", "bungalow", "farm", "farm_auxiliary",
    "hut", "shed", "cabin", "semidetached_house",
}
INDUSTRIAL_TYPES = {
    "industrial", "warehouse", "manufacture", "factory", "garage",
    "garages", "service", "storage_tank",
}
COMMERCIAL_ESTATE_TYPES = {
    "commercial", "retail", "mall", "office", "hotel", "civic", "public",
    "hospital", "school", "college", "university", "kindergarten",
    "sports_centre", "stadium", "train_station", "transportation",
    "church", "temple", "government",
}
RESIDENTIAL_HIGH_TYPES = {"apartments", "residential", "dormitory"}

ROAD_CLASS_MAP: dict[str, tuple[str, float]] = {
    "motorway": ("motorway", 14.0),
    "motorway_link": ("motorway", 14.0),
    "trunk": ("trunk", 12.0),
    "trunk_link": ("trunk", 12.0),
    "primary": ("primary", 10.0),
    "primary_link": ("primary", 10.0),
    "secondary": ("secondary", 8.0),
    "secondary_link": ("secondary", 8.0),
    "tertiary": ("tertiary", 7.0),
    "tertiary_link": ("tertiary", 7.0),
    "residential": ("residential", 5.5),
    "unclassified": ("residential", 5.5),
}

WATERWAY_WIDTH_MAP: dict[str, float] = {
    "river": 28.0,
    "canal": 20.0,
    "drain": 10.0,
    "stream": 4.0,
}

_HEIGHT_RE = re.compile(r"[-+]?\d*\.?\d+")


def _hash_01(element_id: int, salt: int = 0) -> float:
    """Deterministic pseudo-random float in [0, 1) keyed on OSM element ID."""
    x = (element_id * 2654435761 + salt * 1013904223) & 0xFFFFFFFF
    x ^= x >> 16
    x = (x * 0x85EBCA6B) & 0xFFFFFFFF
    x ^= x >> 13
    return (x & 0xFFFFFF) / float(0x1000000)


def _parse_height(raw: str | None) -> float | None:
    if not raw:
        return None
    s = raw.strip().lower()
    m = _HEIGHT_RE.search(s)
    if not m:
        return None
    try:
        val = float(m.group(0))
    except ValueError:
        return None
    if "ft" in s or "feet" in s or "'" in s:
        val *= 0.3048
    if val <= 0.0:
        return None
    return max(3.0, min(220.0, val))


def _parse_levels(raw: str | None) -> float | None:
    if not raw:
        return None
    m = _HEIGHT_RE.search(raw.strip())
    if not m:
        return None
    try:
        val = float(m.group(0))
    except ValueError:
        return None
    if val <= 0.0:
        return None
    return min(80.0, val)


def _is_bridge(tags: dict[str, str]) -> bool:
    bridge = tags.get("bridge", "")
    if bridge and bridge.lower() != "no":
        return True
    try:
        if int(tags.get("layer", "0")) >= 1:
            return True
    except ValueError:
        pass
    return False


def _stitch_outer_rings(
    rel: dict[str, Any], ways_by_id: dict[int, dict[str, Any]]
) -> list[list[int]]:
    """Stitch multipolygon outer member ways into closed node-ID rings."""
    outer_ways: list[list[int]] = []
    for m in rel.get("members", []):
        if m.get("type") == "way" and m.get("role", "") in ("outer", ""):
            w = ways_by_id.get(m["ref"])
            if w and len(w.get("nodes", [])) >= 2:
                outer_ways.append(list(w["nodes"]))

    rings: list[list[int]] = []
    remaining: list[list[int]] = []
    for wn in outer_ways:
        if len(wn) >= 4 and wn[0] == wn[-1]:
            rings.append(wn)
        else:
            remaining.append(wn)

    while remaining:
        chain = remaining.pop(0)
        changed = True
        while changed and chain[0] != chain[-1]:
            changed = False
            for i, cand in enumerate(remaining):
                if cand[0] == chain[-1]:
                    chain.extend(cand[1:])
                    remaining.pop(i)
                    changed = True
                    break
                if cand[-1] == chain[-1]:
                    chain.extend(reversed(cand[:-1]))
                    remaining.pop(i)
                    changed = True
                    break
                if cand[-1] == chain[0]:
                    chain = cand[:-1] + chain
                    remaining.pop(i)
                    changed = True
                    break
                if cand[0] == chain[0]:
                    chain = list(reversed(cand[1:])) + chain
                    remaining.pop(i)
                    changed = True
                    break
        if len(chain) >= 4 and chain[0] == chain[-1]:
            rings.append(chain)
    return rings


def _nodes_to_ring_enu(
    node_ids: list[int], nodes_by_id: dict[int, dict[str, Any]]
) -> tuple[list[list[float]], float, float, float] | None:
    """Convert closed node list to ENU polygon ring without duplicate closing vertex.
    Returns (ring_pts, area_m2, centroid_x, centroid_z) or None."""
    ids = node_ids[:-1] if (len(node_ids) >= 2 and node_ids[0] == node_ids[-1]) else node_ids
    if len(ids) < 3:
        return None
    pts: list[list[float]] = []
    sum_x = 0.0
    sum_z = 0.0
    for nid in ids:
        n = nodes_by_id.get(nid)
        if n is None:
            return None
        x, z = latlon_to_enu(n["lat"], n["lon"])
        rx, rz = round(x, 1), round(z, 1)
        if pts and pts[-1][0] == rx and pts[-1][1] == rz:
            continue
        pts.append([rx, rz])
        sum_x += x
        sum_z += z
    if len(pts) >= 2 and pts[0][0] == pts[-1][0] and pts[0][1] == pts[-1][1]:
        pts.pop()
    if len(pts) < 3:
        return None
    area = abs(polygon_signed_area(pts))
    if area < 6.0:
        return None
    cx = sum_x / len(ids)
    cz = sum_z / len(ids)
    return pts, area, cx, cz


def _classify_building(
    eid: int, tags: dict[str, str], area: float
) -> tuple[str, float, int]:
    """Return (category, height_m, levels_int)."""
    btype = (tags.get("building") or "yes").strip().lower()
    explicit_h = _parse_height(tags.get("height"))
    explicit_lv = _parse_levels(tags.get("building:levels"))
    r01 = _hash_01(eid, 17)

    if btype in VILLAGE_TYPES or (explicit_lv is not None and explicit_lv <= 3 and area <= 140.0) or (btype == "yes" and explicit_lv is None and explicit_h is None and area <= 120.0):
        cat = "village"
    elif btype in INDUSTRIAL_TYPES:
        cat = "industrial"
    elif btype in COMMERCIAL_ESTATE_TYPES or area >= 1800.0:
        cat = "commercial_estate"
    elif btype in RESIDENTIAL_HIGH_TYPES:
        cat = "public_housing"
    else:
        cat = "public_housing"

    if explicit_h is not None:
        h = explicit_h
    elif explicit_lv is not None:
        if cat == "village":
            h = explicit_lv * 3.0
        elif cat == "industrial":
            h = explicit_lv * 4.2
        elif cat == "commercial_estate":
            h = explicit_lv * 4.0
        else:
            h = explicit_lv * 3.1
    else:
        if cat == "village":
            h = 8.2 + r01 * 1.3
        elif cat == "industrial":
            h = 20.0 + r01 * 25.0
        elif cat == "commercial_estate":
            h = (14.0 + r01 * 16.0) if area >= 2400.0 else (18.0 + r01 * 32.0)
        else:
            # HK public housing / private estate towers
            h = 42.0 + r01 * 50.0

    h = max(3.0, min(220.0, h))
    levels = int(round(explicit_lv)) if explicit_lv is not None else max(1, int(round(h / (4.1 if cat in ("industrial", "commercial_estate") else 3.1))))
    return cat, round(h, 1), levels


def _slice_polyline_by_chunk(
    pts: list[tuple[float, float]]
) -> dict[tuple[int, int], list[list[list[float]]]]:
    """Assign contiguous sub-runs of a polyline to every chunk it traverses (with 1-vertex border overlap)."""
    if len(pts) < 2:
        return {}

    # Determine which chunks each segment touches by sampling segment bounding box
    chunk_runs: dict[tuple[int, int], list[list[list[float]]]] = defaultdict(list)
    seg_chunks: list[set[tuple[int, int]]] = []
    all_chunks: set[tuple[int, int]] = set()
    for i in range(len(pts) - 1):
        ax, az = pts[i]
        bx, bz = pts[i + 1]
        c0 = enu_to_chunk(min(ax, bx), min(az, bz))
        c1 = enu_to_chunk(max(ax, bx), max(az, bz))
        sc: set[tuple[int, int]] = set()
        for cx in range(c0[0], c1[0] + 1):
            for cz in range(c0[1], c1[1] + 1):
                sc.add((cx, cz))
                all_chunks.add((cx, cz))
        seg_chunks.append(sc)

    for ckey in all_chunks:
        current_run: list[list[float]] = []
        for i, sc in enumerate(seg_chunks):
            if ckey in sc:
                p0 = [round(pts[i][0], 1), round(pts[i][1], 1)]
                p1 = [round(pts[i + 1][0], 1), round(pts[i + 1][1], 1)]
                if not current_run:
                    current_run.append(p0)
                elif current_run[-1][0] != p0[0] or current_run[-1][1] != p0[1]:
                    if len(current_run) >= 2:
                        chunk_runs[ckey].append(current_run)
                    current_run = [p0]
                if current_run[-1][0] != p1[0] or current_run[-1][1] != p1[1]:
                    current_run.append(p1)
            else:
                if len(current_run) >= 2:
                    chunk_runs[ckey].append(current_run)
                current_run = []
        if len(current_run) >= 2:
            chunk_runs[ckey].append(current_run)

    return chunk_runs


def _merge_overpass_elements(
    elements: list[dict[str, Any]],
    nodes_by_id: dict[int, dict[str, Any]],
    ways_by_id: dict[int, dict[str, Any]],
    rels_by_id: dict[int, dict[str, Any]],
) -> None:
    for el in elements:
        et = el["type"]
        eid = el["id"]
        if et == "node":
            if eid not in nodes_by_id:
                nodes_by_id[eid] = el
        elif et == "way":
            prev = ways_by_id.get(eid)
            if prev is None or ("tags" in el and "tags" not in prev):
                ways_by_id[eid] = el
        elif et == "relation":
            prev = rels_by_id.get(eid)
            if prev is None or ("tags" in el and "tags" not in prev):
                rels_by_id[eid] = el


def build_chunks() -> dict[str, Any]:
    print("=== [3/3] Building 500m x 500m City Chunks & Waterways ===")

    lat_step = (NORTH - SOUTH) / LAT_ROWS
    lon_step = (EAST - WEST) / LON_COLS

    nodes_by_id: dict[int, dict[str, Any]] = {}
    ways_by_id: dict[int, dict[str, Any]] = {}
    rels_by_id: dict[int, dict[str, Any]] = {}

    total_tiles = LAT_ROWS * LON_COLS
    overpass_cache_dir = PIPELINE_DIR / "cache" / "overpass"
    missing_tiles: list[tuple[int, int, int, float, float, float, float]] = []
    tile_idx = 0
    for r in range(LAT_ROWS):
        s = max(SOUTH - TILE_OVERLAP, SOUTH + r * lat_step - TILE_OVERLAP)
        n = min(NORTH + TILE_OVERLAP, SOUTH + (r + 1) * lat_step + TILE_OVERLAP)
        for c in range(LON_COLS):
            tile_idx += 1
            w = max(WEST - TILE_OVERLAP, WEST + c * lon_step - TILE_OVERLAP)
            e = min(EAST + TILE_OVERLAP, WEST + (c + 1) * lon_step + TILE_OVERLAP)
            cache_file = overpass_cache_dir / f"tile_{r}_{c}.json"
            if cache_file.is_file():
                print(f"  Tile {tile_idx:2d}/{total_tiles} (r={r}, c={c}) [cached]")
                res = fetch_overpass("", f"tile_{r}_{c}")
                _merge_overpass_elements(res["elements"], nodes_by_id, ways_by_id, rels_by_id)
            else:
                missing_tiles.append((tile_idx, r, c, s, w, n, e))

    if missing_tiles:
        print(f"  {total_tiles - len(missing_tiles)}/{total_tiles} tiles cached from Overpass; {len(missing_tiles)} remaining.")
        use_pbf_fallback = False
        for t_idx, r, c, s, w, n, e in missing_tiles:
            q = f"""
[out:json][timeout:120];
(
  way["building"]({s:.5f},{w:.5f},{n:.5f},{e:.5f});
  relation["building"]({s:.5f},{w:.5f},{n:.5f},{e:.5f});
  way["highway"~"^(motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|residential|unclassified)$"]({s:.5f},{w:.5f},{n:.5f},{e:.5f});
  way["waterway"~"^(river|canal|drain|stream)$"]({s:.5f},{w:.5f},{n:.5f},{e:.5f});
  way["natural"~"^(water|coastline)$"]({s:.5f},{w:.5f},{n:.5f},{e:.5f});
  relation["natural"="water"]({s:.5f},{w:.5f},{n:.5f},{e:.5f});
);
out body;
>;
out skel qt;
"""
            print(f"  Tile {t_idx:2d}/{total_tiles} (r={r}, c={c}) [{s:.4f},{w:.4f},{n:.4f},{e:.4f}]")
            try:
                res = fetch_overpass(q, f"tile_{r}_{c}", timeout=60, max_rounds=1)
                _merge_overpass_elements(res["elements"], nodes_by_id, ways_by_id, rels_by_id)
            except Exception as err:  # noqa: BLE001
                print(f"  Overpass rate-limited ({err}); falling back to free official Geofabrik Hong Kong OSM extract...")
                use_pbf_fallback = True
                break

        if use_pbf_fallback:
            from osm_pbf_fallback import extract_bbox_from_pbf

            pbf_nodes, pbf_ways, pbf_rels = extract_bbox_from_pbf(
                set(ROAD_CLASS_MAP.keys()),
                set(WATERWAY_WIDTH_MAP.keys()),
            )
            for nid, nd in pbf_nodes.items():
                if nid not in nodes_by_id:
                    nodes_by_id[nid] = nd
            for wid, wy in pbf_ways.items():
                prev = ways_by_id.get(wid)
                if prev is None or (wy.get("tags") and not prev.get("tags")):
                    ways_by_id[wid] = wy
            for rid, rl in pbf_rels.items():
                prev = rels_by_id.get(rid)
                if prev is None or (rl.get("tags") and not prev.get("tags")):
                    rels_by_id[rid] = rl

    print(
        f"  Deduplicated OSM totals: {len(nodes_by_id)} nodes, "
        f"{len(ways_by_id)} ways, {len(rels_by_id)} relations"
    )

    min_cx, min_cz = enu_to_chunk(BBOX_ENU["minX"], BBOX_ENU["minZ"])
    max_cx, max_cz = enu_to_chunk(BBOX_ENU["maxX"], BBOX_ENU["maxZ"])

    chunk_data: dict[tuple[int, int], dict[str, list[Any]]] = {}
    for cx in range(min_cx, max_cx + 1):
        for cz in range(min_cz, max_cz + 1):
            chunk_data[(cx, cz)] = {
                "buildings": [],
                "roads": [],
                "waterways": [],
                "waterAreas": [],
                "coastlines": [],
            }

    def _in_grid(ckey: tuple[int, int]) -> bool:
        return min_cx <= ckey[0] <= max_cx and min_cz <= ckey[1] <= max_cz

    cat_counts: dict[str, int] = defaultdict(int)
    building_count = 0
    road_count = 0
    waterway_count = 0
    water_area_count = 0
    coastline_count = 0

    global_waterways: list[dict[str, Any]] = []
    global_water_areas: list[dict[str, Any]] = []
    global_coastlines: list[dict[str, Any]] = []

    # Avoid duplicating building ways that also appear as outer members of building multipolygons
    mp_outer_way_ids: set[int] = set()
    for rel in rels_by_id.values():
        rt = rel.get("tags", {})
        if "building" in rt:
            for m in rel.get("members", []):
                if m.get("type") == "way" and m.get("role", "") in ("outer", ""):
                    mp_outer_way_ids.add(m["ref"])

    # 1. Process building ways
    for wid, w in ways_by_id.items():
        if wid in mp_outer_way_ids:
            continue
        t = w.get("tags", {})
        if "building" not in t:
            continue
        wn = w.get("nodes", [])
        if len(wn) < 4 or wn[0] != wn[-1]:
            continue
        parsed = _nodes_to_ring_enu(wn, nodes_by_id)
        if parsed is None:
            continue
        pts, area, cx_m, cz_m = parsed
        ckey = enu_to_chunk(cx_m, cz_m)
        if not _in_grid(ckey):
            continue
        cat, h, lv = _classify_building(wid, t, area)
        chunk_data[ckey]["buildings"].append({
            "id": wid,
            "cat": cat,
            "h": h,
            "lv": lv,
            "pts": pts,
        })
        cat_counts[cat] += 1
        building_count += 1

    # 2. Process building multipolygon relations
    for rid, rel in rels_by_id.items():
        t = rel.get("tags", {})
        if "building" not in t:
            continue
        rings = _stitch_outer_rings(rel, ways_by_id)
        for ring_idx, ring_nids in enumerate(rings):
            parsed = _nodes_to_ring_enu(ring_nids, nodes_by_id)
            if parsed is None:
                continue
            pts, area, cx_m, cz_m = parsed
            ckey = enu_to_chunk(cx_m, cz_m)
            if not _in_grid(ckey):
                continue
            cat, h, lv = _classify_building(rid * 100 + ring_idx, t, area)
            chunk_data[ckey]["buildings"].append({
                "id": -(rid * 100 + ring_idx),
                "cat": cat,
                "h": h,
                "lv": lv,
                "pts": pts,
            })
            cat_counts[cat] += 1
            building_count += 1

    # 3. Process roads, waterways, water areas, coastlines
    water_mp_way_ids: set[int] = set()
    for rel in rels_by_id.values():
        if rel.get("tags", {}).get("natural") == "water":
            for m in rel.get("members", []):
                if m.get("type") == "way" and m.get("role", "") in ("outer", ""):
                    water_mp_way_ids.add(m["ref"])

    for wid, w in ways_by_id.items():
        t = w.get("tags", {})
        wn = w.get("nodes", [])
        if len(wn) < 2:
            continue

        # Roads
        hw = t.get("highway")
        if hw in ROAD_CLASS_MAP:
            cls_name, width = ROAD_CLASS_MAP[hw]
            pts_enu: list[tuple[float, float]] = []
            for nid in wn:
                n = nodes_by_id.get(nid)
                if n is not None:
                    pts_enu.append(latlon_to_enu(n["lat"], n["lon"]))
            if len(pts_enu) >= 2:
                br = _is_bridge(t)
                runs_by_chunk = _slice_polyline_by_chunk(pts_enu)
                for ckey, runs in runs_by_chunk.items():
                    if not _in_grid(ckey):
                        continue
                    for run in runs:
                        chunk_data[ckey]["roads"].append({
                            "id": wid,
                            "cls": cls_name,
                            "w": width,
                            "b": 1 if br else 0,
                            "pts": run,
                        })
                road_count += 1

        # Linear waterways
        ww = t.get("waterway")
        if ww in WATERWAY_WIDTH_MAP:
            width = WATERWAY_WIDTH_MAP[ww]
            pts_enu = []
            for nid in wn:
                n = nodes_by_id.get(nid)
                if n is not None:
                    pts_enu.append(latlon_to_enu(n["lat"], n["lon"]))
            if len(pts_enu) >= 2:
                name = t.get("name:zh") or t.get("name:en") or t.get("name") or ""
                global_waterways.append({
                    "id": wid,
                    "kind": ww,
                    "w": width,
                    "name": name,
                    "pts": [[round(p[0], 1), round(p[1], 1)] for p in pts_enu],
                })
                runs_by_chunk = _slice_polyline_by_chunk(pts_enu)
                for ckey, runs in runs_by_chunk.items():
                    if not _in_grid(ckey):
                        continue
                    for run in runs:
                        chunk_data[ckey]["waterways"].append({
                            "id": wid,
                            "kind": ww,
                            "w": width,
                            "name": name,
                            "pts": run,
                        })
                waterway_count += 1

        # Water area polygons (ways)
        if wid not in water_mp_way_ids and t.get("natural") == "water" and len(wn) >= 4 and wn[0] == wn[-1]:
            parsed = _nodes_to_ring_enu(wn, nodes_by_id)
            if parsed is not None:
                pts_r, _, _, _ = parsed
                name = t.get("name:zh") or t.get("name:en") or t.get("name") or ""
                poly_obj = {"id": wid, "name": name, "pts": pts_r}
                global_water_areas.append(poly_obj)
                xs = [p[0] for p in pts_r]
                zs = [p[1] for p in pts_r]
                c0 = enu_to_chunk(min(xs), min(zs))
                c1 = enu_to_chunk(max(xs), max(zs))
                for cx in range(max(min_cx, c0[0]), min(max_cx, c1[0]) + 1):
                    for cz in range(max(min_cz, c0[1]), min(max_cz, c1[1]) + 1):
                        chunk_data[(cx, cz)]["waterAreas"].append(poly_obj)
                water_area_count += 1

        # Coastlines
        if t.get("natural") == "coastline":
            pts_enu = []
            for nid in wn:
                n = nodes_by_id.get(nid)
                if n is not None:
                    pts_enu.append(latlon_to_enu(n["lat"], n["lon"]))
            if len(pts_enu) >= 2:
                global_coastlines.append({
                    "id": wid,
                    "pts": [[round(p[0], 1), round(p[1], 1)] for p in pts_enu],
                })
                runs_by_chunk = _slice_polyline_by_chunk(pts_enu)
                for ckey, runs in runs_by_chunk.items():
                    if not _in_grid(ckey):
                        continue
                    for run in runs:
                        chunk_data[ckey]["coastlines"].append({"id": wid, "pts": run})
                coastline_count += 1

    # 4. Water multipolygon relations
    for rid, rel in rels_by_id.items():
        t = rel.get("tags", {})
        if t.get("natural") != "water":
            continue
        rings = _stitch_outer_rings(rel, ways_by_id)
        name = t.get("name:zh") or t.get("name:en") or t.get("name") or ""
        for ring_nids in rings:
            parsed = _nodes_to_ring_enu(ring_nids, nodes_by_id)
            if parsed is None:
                continue
            pts_r, _, _, _ = parsed
            poly_obj = {"id": -rid, "name": name, "pts": pts_r}
            global_water_areas.append(poly_obj)
            xs = [p[0] for p in pts_r]
            zs = [p[1] for p in pts_r]
            c0 = enu_to_chunk(min(xs), min(zs))
            c1 = enu_to_chunk(max(xs), max(zs))
            for cx in range(max(min_cx, c0[0]), min(max_cx, c1[0]) + 1):
                for cz in range(max(min_cz, c0[1]), min(max_cz, c1[1]) + 1):
                    chunk_data[(cx, cz)]["waterAreas"].append(poly_obj)
            water_area_count += 1

    # Write chunks & index
    CHUNKS_DIR.mkdir(parents=True, exist_ok=True)
    index_chunks: list[dict[str, Any]] = []
    total_bytes = 0

    for (cx, cz), payload in sorted(chunk_data.items()):
        out_file = CHUNKS_DIR / f"chunk_{cx}_{cz}.json"
        chunk_obj = {
            "cx": cx,
            "cz": cz,
            "minX": round(cx * CHUNK_SIZE, 1),
            "minZ": round(cz * CHUNK_SIZE, 1),
            "size": CHUNK_SIZE,
            "buildings": payload["buildings"],
            "roads": payload["roads"],
            "waterways": payload["waterways"],
            "waterAreas": payload["waterAreas"],
            "coastlines": payload["coastlines"],
        }
        tmp = out_file.with_suffix(".tmp")
        with tmp.open("w", encoding="utf-8") as f:
            json.dump(chunk_obj, f, ensure_ascii=False, separators=(",", ":"))
        os.replace(tmp, out_file)
        total_bytes += out_file.stat().st_size

        index_chunks.append({
            "cx": cx,
            "cz": cz,
            "file": out_file.name,
            "buildings": len(payload["buildings"]),
            "roads": len(payload["roads"]),
            "waterways": len(payload["waterways"]),
            "waterAreas": len(payload["waterAreas"]),
            "coastlines": len(payload["coastlines"]),
        })

    chunks_index = {
        "chunkSize": CHUNK_SIZE,
        "minCx": min_cx,
        "maxCx": max_cx,
        "minCz": min_cz,
        "maxCz": max_cz,
        "chunkCount": len(index_chunks),
        "totals": {
            "buildings": building_count,
            "buildingCategories": dict(sorted(cat_counts.items())),
            "roads": road_count,
            "waterways": waterway_count,
            "waterAreas": water_area_count,
            "coastlines": coastline_count,
        },
        "chunks": index_chunks,
    }
    idx_path = CHUNKS_DIR / "chunks_index.json"
    tmp_idx = idx_path.with_suffix(".tmp")
    with tmp_idx.open("w", encoding="utf-8") as f:
        json.dump(chunks_index, f, ensure_ascii=False, indent=2)
    os.replace(tmp_idx, idx_path)

    water_global = {
        "waterways": global_waterways,
        "waterAreas": global_water_areas,
        "coastlines": global_coastlines,
    }
    tmp_wg = WATER_GLOBAL_PATH.with_suffix(".tmp")
    with tmp_wg.open("w", encoding="utf-8") as f:
        json.dump(water_global, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp_wg, WATER_GLOBAL_PATH)

    major_classes = {"motorway", "trunk", "primary", "secondary"}
    major_by_id: dict[int, dict[str, Any]] = {}
    for payload in chunk_data.values():
        for rd in payload["roads"]:
            if rd["cls"] in major_classes and rd["b"] == 0:
                rid = rd["id"]
                if rid not in major_by_id or len(rd["pts"]) > len(major_by_id[rid]["pts"]):
                    major_by_id[rid] = {"id": rid, "cls": rd["cls"], "w": rd["w"], "pts": rd["pts"]}
    major_roads_global = {"roads": [major_by_id[k] for k in sorted(major_by_id.keys())]}
    tmp_mr = MAJOR_ROADS_GLOBAL_PATH.with_suffix(".tmp")
    with tmp_mr.open("w", encoding="utf-8") as f:
        json.dump(major_roads_global, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp_mr, MAJOR_ROADS_GLOBAL_PATH)

    print(
        f"  Wrote {len(index_chunks)} chunks ({total_bytes / (1024 * 1024):.2f} MB) "
        f"+ water_global.json ({WATER_GLOBAL_PATH.stat().st_size / 1024:.1f} KB) "
        f"+ major_roads_global.json ({MAJOR_ROADS_GLOBAL_PATH.stat().st_size / 1024:.1f} KB)"
    )
    print(
        f"  Totals: buildings={building_count} {dict(sorted(cat_counts.items()))}, "
        f"roads={road_count}, waterways={waterway_count}, "
        f"waterAreas={water_area_count}, coastlines={coastline_count}"
    )
    return chunks_index


if __name__ == "__main__":
    build_chunks()
