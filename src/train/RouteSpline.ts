import type { RailElevationModel } from '../rail/RailElevationModel';
import type { LrtCrossing, LrtDirection } from '../world/types';

export interface SplineSample {
  x: number;
  y: number;
  z: number;
  tx: number;
  ty: number;
  tz: number;
  grade: number;
  curvature: number;
  isViaduct: boolean;
  speedLimitKmh: number;
}

export interface RouteStopEntry {
  stationRef: string;
  nameZh: string;
  nameEn: string;
  dist: number;
  singleCarStopDist: number;
  coupledCarStopDist: number;
  isTuenMaInterchange: boolean;
  isElevated: boolean;
}

const TUEN_MA_INTERCHANGE_REFS = new Set(['295', '100', '430', '600']);

export function createEmptySplineSample(): SplineSample {
  return {
    x: 0,
    y: 0,
    z: 0,
    tx: 1,
    ty: 0,
    tz: 0,
    grade: 0,
    curvature: 0,
    isViaduct: false,
    speedLimitKmh: 70,
  };
}

export class RouteSpline {
  public readonly routeRef: string;
  public readonly dirIndex: number;
  public readonly fromZh: string;
  public readonly fromEn: string;
  public readonly toZh: string;
  public readonly toEn: string;
  public readonly isCircular: boolean;
  public readonly totalLength: number;
  public readonly stops: RouteStopEntry[];
  public readonly crossings: LrtCrossing[];

  private readonly count: number;
  private readonly xs: Float64Array;
  private readonly ys: Float64Array;
  private readonly zs: Float64Array;
  private readonly dists: Float64Array;
  private readonly txs: Float64Array;
  private readonly tys: Float64Array;
  private readonly tzs: Float64Array;
  private readonly grades: Float64Array;
  private readonly curvatures: Float64Array;
  private readonly isViaduct: Uint8Array;
  private readonly limits: Float32Array;

  constructor(
    routeRef: string,
    dirIndex: number,
    dir: LrtDirection,
    elevation: RailElevationModel,
  ) {
    this.routeRef = routeRef;
    this.dirIndex = dirIndex;
    this.fromZh = dir.fromZh;
    this.fromEn = dir.fromEn;
    this.toZh = dir.toZh;
    this.toEn = dir.toEn;
    this.isCircular = dir.isCircular;
    this.crossings = dir.crossings.slice().sort((a, b) => (a.dist ?? 0) - (b.dist ?? 0));

    const pts = elevation.evaluateRouteDirection(dir);
    const n = pts.length;
    this.count = n;
    this.totalLength = n > 0 ? pts[n - 1].dist : 0;

    this.xs = new Float64Array(n);
    this.ys = new Float64Array(n);
    this.zs = new Float64Array(n);
    this.dists = new Float64Array(n);
    this.txs = new Float64Array(n);
    this.tys = new Float64Array(n);
    this.tzs = new Float64Array(n);
    this.grades = new Float64Array(n);
    this.curvatures = new Float64Array(n);
    this.isViaduct = new Uint8Array(n);
    this.limits = new Float32Array(n);

    for (let i = 0; i < n; i++) {
      this.xs[i] = pts[i].x;
      this.ys[i] = pts[i].y;
      this.zs[i] = pts[i].z;
      this.dists[i] = pts[i].dist;
      this.isViaduct[i] = pts[i].isViaduct ? 1 : 0;
    }

    // Smooth unit tangents & slope grades
    for (let i = 0; i < n; i++) {
      const i0 = Math.max(0, i - 1);
      const i1 = Math.min(n - 1, i + 1);
      const dx = this.xs[i1] - this.xs[i0];
      const dy = this.ys[i1] - this.ys[i0];
      const dz = this.zs[i1] - this.zs[i0];
      const len = Math.hypot(dx, dy, dz) || 1;
      const horizLen = Math.hypot(dx, dz) || 1;
      this.txs[i] = dx / len;
      this.tys[i] = dy / len;
      this.tzs[i] = dz / len;
      this.grades[i] = Math.max(-0.12, Math.min(0.12, dy / horizLen));
    }

    // Local horizontal curvature & realistic HK Light Rail speed limits
    for (let i = 0; i < n; i++) {
      let curv = 0;
      if (i > 0 && i < n - 1) {
        const dPrev = Math.max(1, this.dists[i] - this.dists[i - 1]);
        const dNext = Math.max(1, this.dists[i + 1] - this.dists[i]);
        const a0 = Math.atan2(this.zs[i] - this.zs[i - 1], this.xs[i] - this.xs[i - 1]);
        const a1 = Math.atan2(this.zs[i + 1] - this.zs[i], this.xs[i + 1] - this.xs[i]);
        const da = Math.abs(Math.atan2(Math.sin(a1 - a0), Math.cos(a1 - a0)));
        curv = da / (0.5 * (dPrev + dNext));
      }
      this.curvatures[i] = curv;

      let limit = 70;
      const x = this.xs[i];
      const z = this.zs[i];
      const d = this.dists[i];

      // Street-running / dense urban core speed limit
      const isUrbanStreet =
        (x > 3600 && z > -4250) || // Yuen Long Main Road / Castle Peak Road
        (x > -750 && x < -100 && z > 1650 && z < 2600); // Tuen Mun Town Centre
      if (isUrbanStreet) {
        limit = Math.min(limit, 50);
      }

      // Sharp curve or approaching level crossing
      if (curv > 1 / 95) {
        limit = Math.min(limit, 30);
      }
      for (let ci = 0; ci < this.crossings.length; ci++) {
        const cd = this.crossings[ci].dist ?? -999;
        const delta = cd - d;
        if (delta >= -8 && delta <= 45) {
          limit = Math.min(limit, 30);
          break;
        }
      }

      // Tight loop or terminus throat
      if (curv > 1 / 42) {
        limit = Math.min(limit, 15);
      }
      if (!this.isCircular && (d < 40 || this.totalLength - d < 40)) {
        limit = Math.min(limit, 15);
      }

      this.limits[i] = limit;
    }

    this.stops = dir.stops.map((st) => ({
      stationRef: st.stationRef,
      nameZh: st.nameZh,
      nameEn: st.nameEn,
      dist: st.dist,
      singleCarStopDist: st.dist + 10.5,
      coupledCarStopDist: st.dist + 20.5,
      isTuenMaInterchange: TUEN_MA_INTERCHANGE_REFS.has(st.stationRef),
      isElevated: st.isElevated,
    }));
  }

  public sampleAt(rawS: number, out: SplineSample): SplineSample {
    const n = this.count;
    if (n === 0) return out;
    if (n === 1) {
      out.x = this.xs[0];
      out.y = this.ys[0];
      out.z = this.zs[0];
      out.tx = 1;
      out.ty = 0;
      out.tz = 0;
      out.grade = 0;
      out.curvature = 0;
      out.isViaduct = this.isViaduct[0] === 1;
      out.speedLimitKmh = this.limits[0];
      return out;
    }

    let s = rawS;
    if (this.isCircular && this.totalLength > 0) {
      s = ((s % this.totalLength) + this.totalLength) % this.totalLength;
    } else if (s < 0) {
      // Linearly extrapolate backward along start tangent (prevents 41m bogie bunching at stop0!)
      const tx = this.txs[0];
      const ty = this.tys[0];
      const tz = this.tzs[0];
      out.x = this.xs[0] + tx * s;
      out.y = this.ys[0] + ty * s;
      out.z = this.zs[0] + tz * s;
      out.tx = tx;
      out.ty = ty;
      out.tz = tz;
      out.grade = this.grades[0];
      out.curvature = 0;
      out.isViaduct = this.isViaduct[0] === 1;
      out.speedLimitKmh = this.limits[0];
      return out;
    } else if (s > this.totalLength) {
      // Linearly extrapolate forward along end tangent (prevents bogie bunching at terminus!)
      const last = n - 1;
      const extra = s - this.totalLength;
      const tx = this.txs[last];
      const ty = this.tys[last];
      const tz = this.tzs[last];
      out.x = this.xs[last] + tx * extra;
      out.y = this.ys[last] + ty * extra;
      out.z = this.zs[last] + tz * extra;
      out.tx = tx;
      out.ty = ty;
      out.tz = tz;
      out.grade = this.grades[last];
      out.curvature = 0;
      out.isViaduct = this.isViaduct[last] === 1;
      out.speedLimitKmh = this.limits[last];
      return out;
    }

    // Binary search segment containing s
    let lo = 0;
    let hi = n - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.dists[mid] <= s) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }

    const i0 = lo;
    const i1 = i0 + 1;
    const segLen = this.dists[i1] - this.dists[i0];
    const t = segLen > 1e-6 ? Math.max(0, Math.min(1, (s - this.dists[i0]) / segLen)) : 0;

    out.x = this.xs[i0] + (this.xs[i1] - this.xs[i0]) * t;
    out.y = this.ys[i0] + (this.ys[i1] - this.ys[i0]) * t;
    out.z = this.zs[i0] + (this.zs[i1] - this.zs[i0]) * t;

    const tx = this.txs[i0] + (this.txs[i1] - this.txs[i0]) * t;
    const ty = this.tys[i0] + (this.tys[i1] - this.tys[i0]) * t;
    const tz = this.tzs[i0] + (this.tzs[i1] - this.tzs[i0]) * t;
    const tl = Math.hypot(tx, ty, tz) || 1;
    out.tx = tx / tl;
    out.ty = ty / tl;
    out.tz = tz / tl;

    out.grade = this.grades[i0] + (this.grades[i1] - this.grades[i0]) * t;
    out.curvature = Math.max(this.curvatures[i0], this.curvatures[i1]);
    out.isViaduct = this.isViaduct[i0] === 1 || this.isViaduct[i1] === 1;
    out.speedLimitKmh = Math.min(this.limits[i0], this.limits[i1]);
    return out;
  }
}
