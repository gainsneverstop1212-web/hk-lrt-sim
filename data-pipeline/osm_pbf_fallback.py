"""Free official Geofabrik Hong Kong OSM PBF extractor used when Overpass rate-limits."""

from __future__ import annotations

import os
import pathlib
import time
import urllib.request
from typing import Any

from geo_utils import EAST, NORTH, SOUTH, WEST

GEOFABRIK_HK_URL = "https://download.geofabrik.de/asia/china/hong-kong-latest.osm.pbf"
PIPELINE_DIR = pathlib.Path(__file__).resolve().parent
CACHE_PBF_PATH = PIPELINE_DIR / "cache" / "osm" / "hong-kong-latest.osm.pbf"
USER_AGENT = "HK-LRT-3D-Sim/1.0"
PAD_DEG = 0.01


def download_hk_pbf() -> pathlib.Path:
    """Download and cache the free Geofabrik Hong Kong OSM PBF extract."""
    CACHE_PBF_PATH.parent.mkdir(parents=True, exist_ok=True)
    if CACHE_PBF_PATH.is_file() and CACHE_PBF_PATH.stat().st_size > 10 * 1024 * 1024:
        size_mb = CACHE_PBF_PATH.stat().st_size / (1024 * 1024)
        print(f"  [cache hit] osm/{CACHE_PBF_PATH.name} ({size_mb:.1f} MB)")
        return CACHE_PBF_PATH

    print(f"  Downloading {GEOFABRIK_HK_URL} ...")
    t0 = time.monotonic()
    req = urllib.request.Request(GEOFABRIK_HK_URL, headers={"User-Agent": USER_AGENT})
    tmp_path = CACHE_PBF_PATH.with_suffix(f".{os.getpid()}.tmp")
    try:
        with urllib.request.urlopen(req, timeout=180) as resp, tmp_path.open("wb") as out:
            while True:
                chunk = resp.read(256 * 1024)
                if not chunk:
                    break
                out.write(chunk)
            out.flush()
            os.fsync(out.fileno())
        if tmp_path.stat().st_size < 10 * 1024 * 1024:
            raise RuntimeError(f"Downloaded PBF unexpectedly small: {tmp_path.stat().st_size} bytes")
        os.replace(tmp_path, CACHE_PBF_PATH)
    except Exception:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
        raise

    size_mb = CACHE_PBF_PATH.stat().st_size / (1024 * 1024)
    print(f"  [fetched] osm/{CACHE_PBF_PATH.name} ({size_mb:.1f} MB in {time.monotonic() - t0:.1f}s)")
    return CACHE_PBF_PATH


def extract_bbox_from_pbf(
    road_classes: set[str],
    waterway_types: set[str],
) -> tuple[dict[int, dict[str, Any]], dict[int, dict[str, Any]], dict[int, dict[str, Any]]]:
    """Single-pass extraction of buildings, roads, waterways, and coastlines inside padded bbox."""
    import osmium  # Imported lazily so cached Overpass runs do not require it

    pbf_path = download_hk_pbf()

    min_lat = SOUTH - PAD_DEG
    max_lat = NORTH + PAD_DEG
    min_lon = WEST - PAD_DEG
    max_lon = EAST + PAD_DEG

    nodes_by_id: dict[int, dict[str, Any]] = {}
    ways_by_id: dict[int, dict[str, Any]] = {}
    candidate_mp_ways: dict[int, list[int]] = {}
    rels_by_id: dict[int, dict[str, Any]] = {}

    class _Extractor(osmium.SimpleHandler):
        def node(self, n: Any) -> None:
            loc = n.location
            if not loc.valid():
                return
            lat = float(loc.lat)
            lon = float(loc.lon)
            if min_lat <= lat <= max_lat and min_lon <= lon <= max_lon:
                nid = int(n.id)
                nodes_by_id[nid] = {"type": "node", "id": nid, "lat": lat, "lon": lon}

        def way(self, w: Any) -> None:
            nids = [int(nd.ref) for nd in w.nodes]
            if len(nids) < 2:
                return
            if not any(nid in nodes_by_id for nid in nids):
                return
            tags = w.tags
            hw = tags.get("highway")
            ww = tags.get("waterway")
            nat = tags.get("natural")
            matched = (
                ("building" in tags)
                or (hw in road_classes)
                or (ww in waterway_types)
                or (nat in ("water", "coastline"))
            )
            wid = int(w.id)
            if matched:
                ways_by_id[wid] = {
                    "type": "way",
                    "id": wid,
                    "nodes": nids,
                    "tags": {str(t.k): str(t.v) for t in tags},
                }
            else:
                # Retain untagged candidate ways that may serve as multipolygon outer rings
                candidate_mp_ways[wid] = nids

        def relation(self, r: Any) -> None:
            tags = r.tags
            if "building" not in tags and tags.get("natural") != "water":
                return
            members: list[dict[str, Any]] = []
            hits_bbox = False
            for m in r.members:
                mt = m.type
                mtype = "way" if mt == "w" else ("node" if mt == "n" else "relation")
                mref = int(m.ref)
                members.append({"type": mtype, "ref": mref, "role": str(m.role)})
                if mtype == "way" and (mref in ways_by_id or mref in candidate_mp_ways):
                    hits_bbox = True
            if not hits_bbox:
                return
            for m in members:
                if m["type"] == "way":
                    mref = m["ref"]
                    if mref not in ways_by_id and mref in candidate_mp_ways:
                        ways_by_id[mref] = {
                            "type": "way",
                            "id": mref,
                            "nodes": candidate_mp_ways[mref],
                            "tags": {},
                        }
            rid = int(r.id)
            rels_by_id[rid] = {
                "type": "relation",
                "id": rid,
                "members": members,
                "tags": {str(t.k): str(t.v) for t in tags},
            }

    t0 = time.monotonic()
    print(f"  Parsing {pbf_path.name} for bbox [{min_lat:.3f},{min_lon:.3f},{max_lat:.3f},{max_lon:.3f}] ...")
    handler = _Extractor()
    handler.apply_file(str(pbf_path), locations=False)
    print(
        f"  Extracted from PBF in {time.monotonic() - t0:.1f}s: "
        f"{len(nodes_by_id)} nodes, {len(ways_by_id)} ways, {len(rels_by_id)} relations"
    )
    return nodes_by_id, ways_by_id, rels_by_id
