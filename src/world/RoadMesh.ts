import * as THREE from 'three';
import { applyWorldDetail } from './SurfaceDetail';
import type { RoadData } from './types';

export const FLYOVER_HEIGHT = 7.0;
const RAMP_LEN = 110;
const STEP = 9;
const PAVEMENT_W = 2.4;
const DECK_THICKNESS = 0.9;
const PARAPET_H = 0.95;

/** Higher classes sit a little higher, so the busier road's markings win at junctions. */
const CLASS_LIFT: Record<RoadData['cls'], number> = {
  residential: 0.165,
  tertiary: 0.18,
  secondary: 0.195,
  primary: 0.21,
  trunk: 0.22,
  motorway: 0.23,
};

export interface RoadNode {
  x: number;
  y: number;
  z: number;
  /** Unit vector to the right-hand kerb, lengthened at bends so the edges meet. */
  nx: number;
  nz: number;
  dist: number;
  elevated: boolean;
}

export interface RoadPath {
  road: RoadData;
  halfW: number;
  nodes: RoadNode[];
  length: number;
}

interface RoadContext {
  groundAt: (x: number, z: number) => number;
  railClearance: (x: number, z: number) => number;
}

const endKey = (p: [number, number]) => `${Math.round(p[0])},${Math.round(p[1])}`;

/** Works out heights and joined-up kerb lines for every road in a chunk. */
export function layOutRoads(roads: RoadData[], ctx: RoadContext): RoadPath[] {
  // A bridge that only spans a river channel stays level with its banks; others are flyovers
  const isFlyover = (r: RoadData): boolean => {
    if (r.b !== 1) return false;
    let overWater = false;
    let nearRail = false;
    let crossesRail = false;
    let len = 0;
    for (let i = 0; i < r.pts.length; i++) {
      const [x, z] = r.pts[i];
      const [px, pz] = r.pts[Math.max(0, i - 1)];
      const piece = Math.hypot(x - px, z - pz);
      len += piece;
      const steps = Math.max(1, Math.ceil(piece / 4));
      for (let k = 1; k <= steps; k++) {
        const qx = px + ((x - px) * k) / steps;
        const qz = pz + ((z - pz) * k) / steps;
        const rail = ctx.railClearance(qx, qz);
        if (rail < 12) nearRail = true;
        if (rail < 2.5) crossesRail = true;
        if (ctx.groundAt(qx, qz) < 1.4) overWater = true;
      }
    }
    // Beside the line in town, a short bridge over a channel is as level as the track
    if (overWater && len < 60 && !crossesRail) return false;
    return nearRail || !overWater;
  };
  const flyover = roads.map(isFlyover);
  const highEnds = new Set<string>();
  roads.forEach((r, i) => {
    if (!flyover[i] || r.pts.length < 2) return;
    highEnds.add(endKey(r.pts[0]));
    highEnds.add(endKey(r.pts[r.pts.length - 1]));
  });

  const paths: RoadPath[] = [];
  roads.forEach((road, ri) => {
    const pts: { x: number; z: number; dist: number }[] = [];
    let dist = 0;
    for (let i = 0; i < road.pts.length; i++) {
      const [x, z] = road.pts[i];
      if (i === 0) {
        pts.push({ x, z, dist });
        continue;
      }
      const [px, pz] = road.pts[i - 1];
      const len = Math.hypot(x - px, z - pz);
      if (len < 0.2) continue;
      const pieces = Math.max(1, Math.ceil(len / STEP));
      for (let k = 1; k <= pieces; k++) {
        const t = k / pieces;
        pts.push({ x: px + (x - px) * t, z: pz + (z - pz) * t, dist: dist + len * t });
      }
      dist += len;
    }
    if (pts.length < 2) return;

    const lift = CLASS_LIFT[road.cls] + ((road.id % 7) * 0.012) / 7;
    const startHigh = !flyover[ri] && highEnds.has(endKey(road.pts[0]));
    const endHigh = !flyover[ri] && highEnds.has(endKey(road.pts[road.pts.length - 1]));
    const ramp = (d: number) => {
      const t = Math.max(0, Math.min(1, 1 - d / RAMP_LEN));
      return FLYOVER_HEIGHT * t * t * (3 - 2 * t);
    };
    const levelBridge = road.b === 1 && !flyover[ri];
    const bankA = ctx.groundAt(pts[0].x, pts[0].z);
    const bankB = ctx.groundAt(pts[pts.length - 1].x, pts[pts.length - 1].z);

    const nodes: RoadNode[] = pts.map((p, i) => {
      const a = pts[Math.max(0, i - 1)];
      const b = pts[Math.min(pts.length - 1, i + 1)];
      const l0 = Math.hypot(p.x - a.x, p.z - a.z) || 1;
      const l1 = Math.hypot(b.x - p.x, b.z - p.z) || 1;
      let tx = (i > 0 ? (p.x - a.x) / l0 : 0) + (i < pts.length - 1 ? (b.x - p.x) / l1 : 0);
      let tz = (i > 0 ? (p.z - a.z) / l0 : 0) + (i < pts.length - 1 ? (b.z - p.z) / l1 : 0);
      const tl = Math.hypot(tx, tz) || 1;
      tx /= tl;
      tz /= tl;
      const isInner = i > 0 && i < pts.length - 1;
      const miter = isInner ? Math.min(1.6, 2 / Math.max(0.5, tl)) : 1;

      let extra = 0;
      let base = ctx.groundAt(p.x, p.z);
      if (flyover[ri]) extra = FLYOVER_HEIGHT;
      else if (levelBridge) base = Math.max(1.6, bankA + (bankB - bankA) * (p.dist / dist));
      else extra = Math.max(startHigh ? ramp(p.dist) : 0, endHigh ? ramp(dist - p.dist) : 0);
      return {
        x: p.x,
        y: base + lift + extra,
        z: p.z,
        nx: -tz * miter,
        nz: tx * miter,
        dist: p.dist,
        elevated: extra > 0.7 || levelBridge,
      };
    });
    paths.push({ road, halfW: road.w * 0.5, nodes, length: dist });
  });
  return paths;
}

const ASPHALT: Record<RoadData['cls'], [number, number, number]> = {
  motorway: [0.052, 0.054, 0.058],
  trunk: [0.052, 0.054, 0.058],
  primary: [0.056, 0.058, 0.062],
  secondary: [0.064, 0.066, 0.069],
  tertiary: [0.072, 0.073, 0.075],
  residential: [0.092, 0.092, 0.092],
};
const PAVING: [number, number, number] = [0.27, 0.255, 0.235];
const CONCRETE: [number, number, number] = [0.36, 0.36, 0.35];

class Quads {
  public readonly pos: number[] = [];
  public readonly norm: number[] = [];
  public readonly col: number[] = [];
  /** x = metres right of the centre line, y = metres along, z = half width, w = marking style */
  public readonly lane: number[] = [];

  /** a, b are the two ends of one edge; c, d the matching ends of the other. Flat quads face up. */
  public strip(
    a: number[], b: number[], c: number[], d: number[],
    n: [number, number, number], col: [number, number, number], lanes: number[][],
  ): void {
    const verts = [a, c, d, a, d, b];
    const order = [0, 2, 3, 0, 3, 1];
    const ux = c[0] - a[0], uy = c[1] - a[1], uz = c[2] - a[2];
    const vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
    const facing = (uy * vz - uz * vy) * n[0] + (uz * vx - ux * vz) * n[1] + (ux * vy - uy * vx) * n[2];
    const seq = facing >= 0 ? [0, 1, 2, 3, 4, 5] : [0, 2, 1, 3, 5, 4];
    for (const k of seq) {
      this.pos.push(verts[k][0], verts[k][1], verts[k][2]);
      this.norm.push(n[0], n[1], n[2]);
      this.col.push(col[0], col[1], col[2]);
      this.lane.push(...lanes[order[k]]);
    }
  }
}

const NO_LANE = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];

/** 0 none, 1 single carriageway with centre dashes, 2 lane dividers (one-way or multi-lane) */
function markingStyle(road: RoadData): number {
  if (road.cls === 'residential') return 1;
  return road.w >= 9 ? 2 : 1;
}

export function buildRoadGeometry(paths: RoadPath[]): THREE.BufferGeometry | null {
  const q = new Quads();
  for (const { road, halfW, nodes } of paths) {
    const style = markingStyle(road);
    const hasPavement = road.cls !== 'motorway' && road.cls !== 'trunk';
    for (let i = 0; i < nodes.length - 1; i++) {
      const p = nodes[i];
      const n = nodes[i + 1];
      const edge = (node: RoadNode, off: number, dy = 0) => [node.x + node.nx * off, node.y + dy, node.z + node.nz * off];

      q.strip(
        edge(p, halfW), edge(n, halfW), edge(p, -halfW), edge(n, -halfW),
        [0, 1, 0], ASPHALT[road.cls],
        [[halfW, p.dist, halfW, style], [halfW, n.dist, halfW, style], [-halfW, p.dist, halfW, style], [-halfW, n.dist, halfW, style]],
      );

      if (p.elevated || n.elevated) {
        for (const side of [-1, 1]) {
          const o = halfW * side;
          const out: [number, number, number] = [p.nx * side, 0, p.nz * side];
          const inn: [number, number, number] = [-p.nx * side, 0, -p.nz * side];
          const w = o + 0.28 * side;
          q.strip(edge(p, w, -DECK_THICKNESS), edge(n, w, -DECK_THICKNESS), edge(p, w, PARAPET_H), edge(n, w, PARAPET_H), out, CONCRETE, NO_LANE);
          q.strip(edge(p, o), edge(n, o), edge(p, o, PARAPET_H), edge(n, o, PARAPET_H), inn, CONCRETE, NO_LANE);
          q.strip(edge(p, o, PARAPET_H), edge(n, o, PARAPET_H), edge(p, w, PARAPET_H), edge(n, w, PARAPET_H), [0, 1, 0], CONCRETE, NO_LANE);
        }
        q.strip(edge(p, halfW + 0.28, -DECK_THICKNESS), edge(n, halfW + 0.28, -DECK_THICKNESS), edge(p, -halfW - 0.28, -DECK_THICKNESS), edge(n, -halfW - 0.28, -DECK_THICKNESS), [0, -1, 0], CONCRETE, NO_LANE);
      } else if (hasPavement) {
        // Drawn slightly lower than the carriageway, so side roads cut through it
        const dy = 0.135 - CLASS_LIFT[road.cls];
        for (const side of [-1, 1]) {
          const a = halfW * side;
          const b = (halfW + PAVEMENT_W) * side;
          q.strip(edge(p, a - 0.05 * side, dy), edge(n, a - 0.05 * side, dy), edge(p, b, dy), edge(n, b, dy), [0, 1, 0], PAVING, NO_LANE);
        }
      }
    }
  }
  if (q.pos.length === 0) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(q.pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(q.norm, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(q.col, 3));
  g.setAttribute('lane', new THREE.Float32BufferAttribute(q.lane, 4));
  return g;
}

const MARKINGS = /* glsl */ `
  if (vLane.w > 0.5) {
    float across = vLane.x;
    float fw = max(fwidth(across), 0.0001);
    #define BAND(c, w) (smoothstep((w) + fw, (w), abs(across - (c))) * min(1.0, (w) * 2.5 / fw))
    float edge = vLane.z;
    float dashShort = step(fract(vLane.y / 6.0), 0.34);
    float dashLong = step(fract(vLane.y / 9.0), 0.4);
    float white = 0.0;
    float yellow = 0.0;
    if (vLane.w < 1.5) {
      white = BAND(0.0, 0.06) * dashShort;
      yellow = max(BAND(edge - 0.42, 0.045), BAND(-edge + 0.42, 0.045));
    } else {
      float lanes = floor(edge * 2.0 / 3.3 + 0.25);
      float laneW = edge * 2.0 / lanes;
      for (float k = 1.0; k < 5.0; k += 1.0) {
        if (k >= lanes) break;
        white = max(white, BAND(-edge + laneW * k, 0.06) * dashLong);
      }
      white = max(white, max(BAND(edge - 0.32, 0.055), BAND(-edge + 0.32, 0.055)));
    }
    float worn = 0.72 + 0.28 * texture2D(uDetailMap, vDetailPos.xz * 0.43).r * 2.0;
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.66, 0.66, 0.63), clamp(white * worn * 0.85, 0.0, 1.0));
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.42, 0.05), clamp(yellow * worn * 0.8, 0.0, 1.0));
    // Pale kerbstone along the very edge
    float kerb = smoothstep(edge - 0.16, edge - 0.14, abs(across));
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.34, 0.34, 0.32), kerb);
  }
`;

export function createRoadMaterial(): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.93,
    metalness: 0.0,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  applyWorldDetail(mat, 'asphalt', { metres: 3.2, strength: 0.75, extraFragment: MARKINGS });
  const base = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    base.call(mat, shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 lane;\nvarying vec4 vLane;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLane = lane;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec4 vLane;');
  };
  return mat;
}
