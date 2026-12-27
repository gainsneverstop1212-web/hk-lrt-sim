"""Resilient Overpass API client with disk caching, rate limiting, and endpoint failover."""

from __future__ import annotations

import json
import os
import pathlib
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

ENDPOINTS = [
    "https://overpass.openstreetmap.fr/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass-api.de/api/interpreter",
]

PIPELINE_DIR = pathlib.Path(__file__).resolve().parent
CACHE_DIR = PIPELINE_DIR / "cache" / "overpass"
USER_AGENT = "HK-LRT-3D-Sim/1.0"
MIN_INTERVAL_SEC = 3.5
BACKOFF_SEC = [5.0, 10.0, 15.0, 25.0, 35.0, 45.0]
RETRYABLE_HTTP_CODES = {429, 500, 502, 503, 504}

_last_live_request_time = 0.0
_endpoint_cooldown_until: dict[str, float] = {}
_next_endpoint_idx = 0


def _read_cache(cache_path: pathlib.Path) -> dict[str, Any] | None:
    if not cache_path.is_file():
        return None
    try:
        with cache_path.open("r", encoding="utf-8") as f:
            data = json.load(f)
        if isinstance(data, dict) and isinstance(data.get("elements"), list):
            return data
    except (OSError, json.JSONDecodeError):
        return None
    return None


def _write_cache_atomic(cache_path: pathlib.Path, raw_bytes: bytes) -> None:
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = cache_path.with_suffix(f".{os.getpid()}.tmp")
    with tmp_path.open("wb") as f:
        f.write(raw_bytes)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp_path, cache_path)


def fetch_overpass(
    query: str,
    cache_key: str,
    timeout: int = 90,
    max_rounds: int | None = None,
) -> dict[str, Any]:
    """Execute an Overpass QL query with local caching, per-endpoint cooldowns, and mirror failover."""
    global _last_live_request_time, _next_endpoint_idx

    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    cache_path = CACHE_DIR / f"{cache_key}.json"
    cached = _read_cache(cache_path)
    if cached is not None:
        print(f"  [cache hit] overpass/{cache_key}.json ({len(cached['elements'])} elements)")
        return cached

    encoded = urllib.parse.urlencode({"data": query}).encode("utf-8")
    errors: list[str] = []
    rounds = len(BACKOFF_SEC) if max_rounds is None else max(1, min(len(BACKOFF_SEC), max_rounds))

    for round_idx in range(rounds):
        tried_any = False
        now = time.monotonic()
        n_ep = len(ENDPOINTS)
        for offset in range(n_ep):
            idx = (_next_endpoint_idx + offset) % n_ep
            endpoint = ENDPOINTS[idx]
            if _endpoint_cooldown_until.get(endpoint, 0.0) > now:
                continue
            tried_any = True

            wait = MIN_INTERVAL_SEC - (time.monotonic() - _last_live_request_time)
            if wait > 0:
                time.sleep(wait)

            req = urllib.request.Request(
                endpoint,
                data=encoded,
                headers={"User-Agent": USER_AGENT, "Content-Type": "application/x-www-form-urlencoded"},
            )
            t0 = time.monotonic()
            try:
                _last_live_request_time = t0
                with urllib.request.urlopen(req, timeout=timeout) as resp:
                    raw = resp.read()
                data = json.loads(raw.decode("utf-8"))
                if not isinstance(data, dict) or not isinstance(data.get("elements"), list):
                    raise ValueError("Unexpected Overpass JSON payload (missing elements list)")
                if data.get("remark") and "runtime error" in str(data.get("remark")).lower():
                    raise RuntimeError(f"Overpass runtime remark: {data['remark']}")
                _write_cache_atomic(cache_path, raw)
                _next_endpoint_idx = (idx + 1) % n_ep
                elapsed = time.monotonic() - t0
                print(
                    f"  [fetched] overpass/{cache_key}.json via {urllib.parse.urlparse(endpoint).netloc} "
                    f"({len(data['elements'])} elements, {len(raw) / 1024:.0f} KB, {elapsed:.1f}s)"
                )
                return data
            except urllib.error.HTTPError as e:
                msg = f"{endpoint} -> HTTP {e.code}: {e.reason}"
                errors.append(msg)
                print(f"  [retry] {msg}")
                if e.code == 429:
                    _endpoint_cooldown_until[endpoint] = time.monotonic() + 25.0
                elif e.code in (502, 503, 504):
                    _endpoint_cooldown_until[endpoint] = time.monotonic() + 10.0
                if e.code not in RETRYABLE_HTTP_CODES and e.code != 400:
                    continue
            except Exception as e:  # noqa: BLE001
                msg = f"{endpoint} -> {type(e).__name__}: {e}"
                errors.append(msg)
                print(f"  [retry] {msg}")
                if "101" in str(e) or "unreachable" in str(e).lower():
                    _endpoint_cooldown_until[endpoint] = time.monotonic() + 120.0
                else:
                    _endpoint_cooldown_until[endpoint] = time.monotonic() + 15.0

        delay = BACKOFF_SEC[round_idx]
        if not tried_any:
            soonest = min(_endpoint_cooldown_until.get(ep, 0.0) for ep in ENDPOINTS) - time.monotonic()
            delay = max(1.0, min(delay, soonest + 0.5))
        if round_idx < rounds - 1:
            print(f"  [backoff] round {round_idx + 1} sleeping {delay:.1f}s...")
            time.sleep(delay)

    raise RuntimeError(f"Overpass query '{cache_key}' failed on all endpoints:\n  " + "\n  ".join(errors[-8:]))
