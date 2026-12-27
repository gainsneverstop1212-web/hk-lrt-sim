"""Run the complete Milestone 1 data preprocessing and verification pipeline."""

from __future__ import annotations

import time

from build_chunks import build_chunks
from build_lrt_routes import build_lrt_routes
from build_terrain import build_terrain
from verify_data import verify_all


def main() -> int:
    t0 = time.monotonic()
    build_terrain()
    build_lrt_routes()
    build_chunks()
    rc = verify_all()
    print(f"Total pipeline elapsed: {time.monotonic() - t0:.1f}s")
    return rc


if __name__ == "__main__":
    raise SystemExit(main())
