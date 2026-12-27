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
  private readonly limitSample = createEmptySplineSample();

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

    // Curve radius measured over a 24 m chord, so one kinked map vertex is not read as a sharp bend
    const at = createEmptySplineSample();
    const before = createEmptySplineSample();
    const after = createEmptySplineSample();
    const CHORD = 12;
    for (let i = 0; i < n; i++) {
      const d = this.dists[i];
      this.sampleAt(d, at);
      this.sampleAt(d - CHORD, before);
      this.sampleAt(d + CHORD, after);
      const a0 = Math.atan2(at.z - before.z, at.x - before.x);
      const a1 = Math.atan2(after.z - at.z, after.x - at.x);
      this.curvatures[i] = Math.abs(Math.atan2(Math.sin(a1 - a0), Math.cos(a1 - a0))) / CHORD;
    }

    for (let i = 0; i < n; i++) {
      const curv = this.curvatures[i];
      const x = this.xs[i];
      const z = this.zs[i];
      const d = this.dists[i];
      let limit = 70;

      // Street-running / dense urban core speed limit
      const isUrbanStreet =
        (x > 3600 && z > -4250) || // Yuen Long Main Road / Castle Peak Road
        (x > -750 && x < -100 && z > 1650 && z < 2600); // Tuen Mun Town Centre
      if (isUrbanStreet || curv > 1 / 190) limit = 50;
      if (curv > 1 / 95) limit = 30;
      for (let ci = 0; ci < this.crossings.length; ci++) {
        const delta = (this.crossings[ci].dist ?? -999) - d;
        if (delta >= -8 && delta <= 45) {
          limit = Math.min(limit, 30);
          break;
        }
      }
      if (curv > 1 / 38) limit = 15;
      if (!this.isCircular && (d < 40 || this.totalLength - d < 40)) limit = 15;
      this.limits[i] = limit;
    }
    this.consolidateLimits();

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

  /**
   * Removes short faster pockets between two slower zones, and short steps on the way down or up.
   * Real speed boards are not placed where a tram would have to brake again straight away.
   */
  private consolidateLimits(): void {
    const MIN_FAST_ZONE = 110;
    const MIN_STEP_ZONE = 60;
    const n = this.count;
    for (let changed = true; changed; ) {
      changed = false;
      let i = 0;
      while (i < n) {
        let j = i;
        while (j + 1 < n && this.limits[j + 1] === this.limits[i]) j++;
        const left = i > 0 ? this.limits[i - 1] : Infinity;
        const right = j + 1 < n ? this.limits[j + 1] : Infinity;
        const neighbour = Math.max(left === Infinity ? 0 : left, right === Infinity ? 0 : right);
        const isPocket = left < this.limits[i] && right < this.limits[i];
        const len = this.dists[j] - this.dists[i];
        const lower = Math.min(left, right);
        if (isPocket && len < MIN_FAST_ZONE) {
          this.limits.fill(neighbour, i, j + 1);
          changed = true;
        } else if (!isPocket && lower < this.limits[i] && len < MIN_STEP_ZONE) {
          this.limits.fill(lower, i, j + 1);
          changed = true;
        }
        i = j + 1;
      }
    }
  }

  /** Speed limits over the next `range` metres, as distances ahead of `s`. */
  public getLimitZones(s: number, range: number): { from: number; to: number; limitKmh: number }[] {
    const zones: { from: number; to: number; limitKmh: number }[] = [];
    let from = 0;
    let limitKmh = this.sampleAt(s, this.limitSample).speedLimitKmh;
    while (from < range && zones.length < 12) {
      const next = this.getNextLimitChange(s + from, range - from);
      const to = next ? from + Math.max(1, next.distAhead) : range;
      zones.push({ from, to, limitKmh });
      if (!next) break;
      from = to;
      limitKmh = next.limitKmh;
    }
    return zones;
  }

  /** Next change of speed limit within `range` metres, or null when the limit stays the same. */
  public getNextLimitChange(s: number, range = 400): { limitKmh: number; distAhead: number } | null {
    const n = this.count;
    if (n < 2) return null;
    const base = this.isCircular ? ((s % this.totalLength) + this.totalLength) % this.totalLength : s;
    let i = 0;
    let hi = n - 1;
    while (i < hi) {
      const mid = (i + hi + 1) >> 1;
      if (this.dists[mid] <= base) i = mid;
      else hi = mid - 1;
    }
    const current = Math.min(this.limits[i], this.limits[Math.min(n - 1, i + 1)]);
    for (let k = i + 1; k < n - 1; k++) {
      const ahead = this.dists[k] - base;
      if (ahead > range) return null;
      const limit = Math.min(this.limits[k], this.limits[k + 1]);
      if (limit !== current) return { limitKmh: limit, distAhead: Math.max(0, ahead) };
    }
    return null;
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
