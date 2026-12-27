import { RIVER_WATER_LEVEL, TerrainSystem } from '../world/TerrainSystem';
import type { LrtData, LrtDirection, WaterGlobalData } from '../world/types';

export const RAIL_GROUND_OFFSET = 0.24;
export const BRIDGE_HEIGHT = 6.5;
export const RAMP_LENGTH = 150.0;
/** Steepest gradient the finished track profile may have (HK Light Rail viaduct ramps are ~5-6%). */
export const MAX_RAIL_GRADE = 0.055;
export const WATER_MIN_CLEARANCE = 1.6;
export const WATER_RAMP_LENGTH = 20.0;
/** Bridges shorter than this only carry the line over a drainage channel, level with the track on either side. */
const SHORT_BRIDGE_LEN = 45.0;

export interface EvaluatedRailPoint {
  x: number;
  y: number;
  z: number;
  groundY: number;
  bridgeFactor: number;
  waterFactor: number;
  isViaduct: boolean;
  isWaterBridge: boolean;
}

export interface EvaluatedTrackWay {
  id: number;
  isBridge: boolean;
  pts: EvaluatedRailPoint[];
}

export interface EvaluatedRoutePoint extends EvaluatedRailPoint {
  dist: number;
  angle: number;
}

export interface RailSample {
  y: number;
  groundY: number;
  bridgeFactor: number;
  isViaduct: boolean;
  isWaterBridge: boolean;
}

/** Longest straight piece of track kept as one segment; longer ones are split so ramps stay smooth. */
const MAX_SEGMENT_LEN = 12.0;
/** Half length of the dead-level track beside each platform. */
const STATION_LEVEL_HALF_LEN = 33.0;

interface EvaluatedSegment {
  a: EvaluatedRailPoint;
  b: EvaluatedRailPoint;
}

interface GraphEdge {
  to: number;
  len: number;
}

function densifyPolyline(pts: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < pts.length; i++) {
    out.push(pts[i]);
    if (i === pts.length - 1) break;
    const [ax, az] = pts[i];
    const [bx, bz] = pts[i + 1];
    const pieces = Math.ceil(Math.hypot(bx - ax, bz - az) / MAX_SEGMENT_LEN);
    for (let k = 1; k < pieces; k++) {
      const t = k / pieces;
      out.push([ax + (bx - ax) * t, az + (bz - az) * t]);
    }
  }
  return out;
}

function polylineLength(pts: [number, number][]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return len;
}

function smoothstep01(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

function pointToSegDist(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): number {
  const abx = bx - ax;
  const abz = bz - az;
  const lenSq = abx * abx + abz * abz;
  if (lenSq < 1e-8) return Math.hypot(px - ax, pz - az);
  let t = ((px - ax) * abx + (pz - az) * abz) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return Math.hypot(px - (ax + t * abx), pz - (az + t * abz));
}

function pointInPolygon(px: number, pz: number, pts: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0];
    const zi = pts[i][1];
    const xj = pts[j][0];
    const zj = pts[j][1];
    const hit = zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-12) + xi;
    if (hit) inside = !inside;
  }
  return inside;
}

// Lightweight binary min-heap for bounded multi-source Dijkstra
class MinHeap {
  private nodes: number[] = [];
  private dists: number[] = [];

  get size(): number {
    return this.nodes.length;
  }

  push(node: number, dist: number): void {
    const idx = this.nodes.length;
    this.nodes.push(node);
    this.dists.push(dist);
    this.siftUp(idx);
  }

  pop(): { node: number; dist: number } | undefined {
    if (this.nodes.length === 0) return undefined;
    const topNode = this.nodes[0];
    const topDist = this.dists[0];
    const lastNode = this.nodes.pop()!;
    const lastDist = this.dists.pop()!;
    if (this.nodes.length > 0) {
      this.nodes[0] = lastNode;
      this.dists[0] = lastDist;
      this.siftDown(0);
    }
    return { node: topNode, dist: topDist };
  }

  private siftUp(i: number): void {
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.dists[p] <= this.dists[i]) break;
      this.swap(i, p);
      i = p;
    }
  }

  private siftDown(i: number): void {
    const n = this.nodes.length;
    while (true) {
      const l = i * 2 + 1;
      const r = l + 1;
      let best = i;
      if (l < n && this.dists[l] < this.dists[best]) best = l;
      if (r < n && this.dists[r] < this.dists[best]) best = r;
      if (best === i) break;
      this.swap(i, best);
      i = best;
    }
  }

  private swap(a: number, b: number): void {
    const tn = this.nodes[a];
    this.nodes[a] = this.nodes[b];
    this.nodes[b] = tn;
    const td = this.dists[a];
    this.dists[a] = this.dists[b];
    this.dists[b] = td;
  }
}

export class RailElevationModel {
  public readonly tracks: EvaluatedTrackWay[] = [];
  private readonly terrain: TerrainSystem;
  private readonly segmentGrid = new Map<string, EvaluatedSegment[]>();
  private readonly gridSize = 30.0;

  // Compact spatial index of non-stream waterways for quick point tests
  private readonly waterwaySegs: { ax: number; az: number; bx: number; bz: number; halfW: number }[] = [];
  private readonly waterAreaPolys: { minX: number; maxX: number; minZ: number; maxZ: number; pts: [number, number][] }[] = [];

  constructor(terrain: TerrainSystem, lrtData: LrtData, waterGlobal: WaterGlobalData) {
    this.terrain = terrain;
    this.indexLowlandWater(waterGlobal);
    this.precompute(lrtData);
    // Bring the ground to the finished rail profile so it never pokes through the track
    this.terrain.conformToRails(this.tracks);
    for (const tr of this.tracks) {
      for (const p of tr.pts) p.groundY = this.terrain.getGroundHeight(p.x, p.z);
    }
  }

  private indexLowlandWater(waterGlobal: WaterGlobalData): void {
    for (const ww of waterGlobal.waterways) {
      if (ww.kind === 'stream' || ww.pts.length < 2) continue;
      const mid = ww.pts[Math.floor(ww.pts.length / 2)];
      if (this.terrain.getGroundHeight(mid[0], mid[1]) >= 16.0) continue;
      const halfW = Math.max(ww.w * 0.5 + 2.0, 9.0);
      for (let i = 0; i < ww.pts.length - 1; i++) {
        this.waterwaySegs.push({
          ax: ww.pts[i][0],
          az: ww.pts[i][1],
          bx: ww.pts[i + 1][0],
          bz: ww.pts[i + 1][1],
          halfW,
        });
      }
    }

    for (const wa of waterGlobal.waterAreas) {
      if (wa.pts.length < 3) continue;
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      let sumX = 0;
      let sumZ = 0;
      for (const p of wa.pts) {
        if (p[0] < minX) minX = p[0];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] < minZ) minZ = p[1];
        if (p[1] > maxZ) maxZ = p[1];
        sumX += p[0];
        sumZ += p[1];
      }
      const cX = sumX / wa.pts.length;
      const cZ = sumZ / wa.pts.length;
      if (this.terrain.getGroundHeight(cX, cZ) >= 16.0) continue;
      this.waterAreaPolys.push({ minX, maxX, minZ, maxZ, pts: wa.pts });
    }
  }

  private isOverWater(x: number, z: number, groundY: number): boolean {
    if (groundY < RIVER_WATER_LEVEL + 0.8) return true;
    for (let i = 0; i < this.waterwaySegs.length; i++) {
      const s = this.waterwaySegs[i];
      if (
        x < Math.min(s.ax, s.bx) - s.halfW ||
        x > Math.max(s.ax, s.bx) + s.halfW ||
        z < Math.min(s.az, s.bz) - s.halfW ||
        z > Math.max(s.az, s.bz) + s.halfW
      ) {
        continue;
      }
      if (pointToSegDist(x, z, s.ax, s.az, s.bx, s.bz) <= s.halfW) {
        return true;
      }
    }
    for (let i = 0; i < this.waterAreaPolys.length; i++) {
      const p = this.waterAreaPolys[i];
      if (x < p.minX || x > p.maxX || z < p.minZ || z > p.maxZ) continue;
      if (pointInPolygon(x, z, p.pts)) return true;
    }
    return false;
  }

  /** Ground level of the bank beside a channel: the highest point close by. */
  private bankHeight(x: number, z: number): number {
    let best = this.terrain.getGroundHeight(x, z);
    for (let k = 0; k < 12; k++) {
      const a = (k * Math.PI) / 6;
      best = Math.max(best, this.terrain.getGroundHeight(x + Math.cos(a) * 12, z + Math.sin(a) * 12));
    }
    return best;
  }

  private precompute(lrtData: LrtData): void {
    // 1. Snap all allTracks vertices into 1.5m spatial hash buckets to build a shared graph
    const snap = 1.5;
    const keyToNode = new Map<string, number>();
    const nodeX: number[] = [];
    const nodeZ: number[] = [];
    const nodeIsBridge: boolean[] = [];
    const nodeIsWater: boolean[] = [];
    const adj: GraphEdge[][] = [];

    const getOrAddNode = (x: number, z: number, isBr: boolean): number => {
      const kx = Math.round(x / snap);
      const kz = Math.round(z / snap);
      const k = `${kx},${kz}`;
      let id = keyToNode.get(k);
      if (id === undefined) {
        id = nodeX.length;
        keyToNode.set(k, id);
        nodeX.push(x);
        nodeZ.push(z);
        nodeIsBridge.push(isBr);
        nodeIsWater.push(false);
        adj.push([]);
      } else if (isBr) {
        nodeIsBridge[id] = true;
      }
      return id;
    };

    const wayNodeIds: number[][] = [];
    const wayPts: [number, number][][] = lrtData.allTracks.map((tr) => densifyPolyline(tr.pts));
    for (let wi = 0; wi < lrtData.allTracks.length; wi++) {
      const tr = lrtData.allTracks[wi];
      const ids: number[] = [];
      const raised = tr.isBridge && polylineLength(tr.pts) >= SHORT_BRIDGE_LEN;
      for (const [x, z] of wayPts[wi]) {
        ids.push(getOrAddNode(x, z, raised));
      }
      wayNodeIds.push(ids);
      for (let i = 0; i < ids.length - 1; i++) {
        const a = ids[i];
        const b = ids[i + 1];
        if (a === b) continue;
        const len = Math.hypot(nodeX[b] - nodeX[a], nodeZ[b] - nodeZ[a]);
        adj[a].push({ to: b, len });
        adj[b].push({ to: a, len });
      }
    }

    const nNodes = nodeX.length;
    const nodeGround = new Float32Array(nNodes);
    const deckGround = new Map<number, number>();
    for (let i = 0; i < nNodes; i++) {
      const g = this.terrain.getGroundHeight(nodeX[i], nodeZ[i]);
      nodeGround[i] = g;
      if (!nodeIsBridge[i] && this.isOverWater(nodeX[i], nodeZ[i], g)) {
        nodeIsWater[i] = true;
      }
    }

    // Short bridges: the deck runs straight from bank to bank, whatever the bed below does
    for (let wi = 0; wi < lrtData.allTracks.length; wi++) {
      const ids = wayNodeIds[wi];
      if (!lrtData.allTracks[wi].isBridge || nodeIsBridge[ids[0]] || nodeIsBridge[ids[ids.length - 1]]) continue;
      const banks = [ids[0], ids[ids.length - 1]].map((i) => this.bankHeight(nodeX[i], nodeZ[i]));
      ids.forEach((id, k) => {
        deckGround.set(id, banks[0] + ((banks[1] - banks[0]) * k) / Math.max(1, ids.length - 1));
        nodeIsWater[id] = true;
      });
    }

    // 2. Multi-source bounded Dijkstra for bridge ramp distance (75m)
    const runBoundedDijkstra = (seeds: boolean[], maxDist: number): Float32Array => {
      const dist = new Float32Array(nNodes);
      dist.fill(Infinity);
      const heap = new MinHeap();
      for (let i = 0; i < nNodes; i++) {
        if (seeds[i]) {
          dist[i] = 0;
          heap.push(i, 0);
        }
      }
      while (heap.size > 0) {
        const top = heap.pop()!;
        if (top.dist > dist[top.node] || top.dist > maxDist) continue;
        const edges = adj[top.node];
        for (let e = 0; e < edges.length; e++) {
          const edge = edges[e];
          const nd = top.dist + edge.len;
          if (nd < dist[edge.to] && nd <= maxDist) {
            dist[edge.to] = nd;
            heap.push(edge.to, nd);
          }
        }
      }
      return dist;
    };

    const distToBridge = runBoundedDijkstra(nodeIsBridge, RAMP_LENGTH);
    const distToWater = runBoundedDijkstra(nodeIsWater, WATER_RAMP_LENGTH);

    // 3. Compute exact rail top Y at every graph node (clamping viaduct ref ground >= 2.8m)
    const nodeY = new Float32Array(nNodes);
    const nodeBridgeFac = new Float32Array(nNodes);
    const nodeWaterFac = new Float32Array(nNodes);

    for (let i = 0; i < nNodes; i++) {
      const dB = distToBridge[i];
      const bf = nodeIsBridge[i] ? 1.0 : dB < RAMP_LENGTH ? smoothstep01(1 - dB / RAMP_LENGTH) : 0.0;
      const dW = distToWater[i];
      const wf = nodeIsWater[i] ? 1.0 : dW < WATER_RAMP_LENGTH ? smoothstep01(1 - dW / WATER_RAMP_LENGTH) : 0.0;

      const gY = deckGround.get(i) ?? nodeGround[i];
      const groundRailY = gY + RAIL_GROUND_OFFSET;
      const waterRailY = Math.max(groundRailY, RIVER_WATER_LEVEL + WATER_MIN_CLEARANCE);
      const refGround = Math.max(2.8, gY);
      const viaductRailY = refGround + BRIDGE_HEIGHT;

      const baseY = groundRailY * (1 - wf) + waterRailY * wf;
      nodeY[i] = baseY * (1 - bf) + viaductRailY * bf;
      nodeBridgeFac[i] = bf;
      nodeWaterFac[i] = wf;
    }

    // 4. Level the track beside platforms, then limit gradients over the whole graph.
    this.relaxProfile(lrtData, nodeX, nodeZ, nodeIsBridge, adj, nodeY);

    // 5. Build evaluated tracks. Every way shares node heights, so joints between ways are seamless.
    for (let wi = 0; wi < lrtData.allTracks.length; wi++) {
      const tr = lrtData.allTracks[wi];
      const ids = wayNodeIds[wi];
      const pts = wayPts[wi];
      const evalPts: EvaluatedRailPoint[] = [];
      for (let i = 0; i < pts.length; i++) {
        const nid = ids[i];
        const bf = nodeBridgeFac[nid];
        const wf = nodeWaterFac[nid];
        evalPts.push({
          x: pts[i][0],
          y: nodeY[nid],
          z: pts[i][1],
          groundY: nodeGround[nid],
          bridgeFactor: bf,
          waterFactor: wf,
          isViaduct: bf > 0.08,
          isWaterBridge: wf > 0.35 && bf <= 0.08,
        });
      }
      for (let i = 0; i < evalPts.length - 1; i++) this.indexSegment(evalPts[i], evalPts[i + 1]);
      this.tracks.push({ id: tr.id, isBridge: tr.isBridge, pts: evalPts });
    }
  }

  private indexSegment(a: EvaluatedRailPoint, b: EvaluatedRailPoint): void {
    const seg: EvaluatedSegment = { a, b };
    const gx0 = Math.floor(Math.min(a.x, b.x) / this.gridSize);
    const gx1 = Math.floor(Math.max(a.x, b.x) / this.gridSize);
    const gz0 = Math.floor(Math.min(a.z, b.z) / this.gridSize);
    const gz1 = Math.floor(Math.max(a.z, b.z) / this.gridSize);
    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const key = `${gx},${gz}`;
        const bucket = this.segmentGrid.get(key);
        if (bucket) bucket.push(seg);
        else this.segmentGrid.set(key, [seg]);
      }
    }
  }

  /**
   * Adjusts node heights in place so that track beside a platform is level and no gradient
   * exceeds MAX_RAIL_GRADE. Nodes of one platform move together as a rigid group.
   */
  private relaxProfile(
    lrtData: LrtData,
    nodeX: number[],
    nodeZ: number[],
    nodeIsBridge: boolean[],
    adj: GraphEdge[][],
    nodeY: Float32Array,
  ): void {
    const n = nodeX.length;
    const parent = new Int32Array(n);
    for (let i = 0; i < n; i++) parent[i] = i;
    const find = (i: number): number => {
      while (parent[i] !== i) {
        parent[i] = parent[parent[i]];
        i = parent[i];
      }
      return i;
    };

    const cell = 40;
    const grid = new Map<string, number[]>();
    for (let i = 0; i < n; i++) {
      const key = `${Math.floor(nodeX[i] / cell)},${Math.floor(nodeZ[i] / cell)}`;
      const bucket = grid.get(key);
      if (bucket) bucket.push(i);
      else grid.set(key, [i]);
    }

    for (const route of lrtData.routes) {
      for (const dir of route.directions) {
        for (const st of dir.stops) {
          const tx = Math.cos(st.angle);
          const tz = Math.sin(st.angle);
          const gx = Math.floor(st.x / cell);
          const gz = Math.floor(st.z / cell);
          let first = -1;
          for (let dz = -1; dz <= 1; dz++) {
            for (let dx = -1; dx <= 1; dx++) {
              for (const i of grid.get(`${gx + dx},${gz + dz}`) ?? []) {
                const vx = nodeX[i] - st.x;
                const vz = nodeZ[i] - st.z;
                if (Math.abs(vx * tx + vz * tz) > STATION_LEVEL_HALF_LEN) continue;
                if (Math.abs(vx * tz - vz * tx) > 2.2) continue;
                if (nodeIsBridge[i] !== st.isElevated) continue;
                if (first < 0) first = i;
                else parent[find(i)] = find(first);
              }
            }
          }
        }
      }
    }

    const root = new Int32Array(n);
    const y = new Float64Array(n);
    const mass = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      root[i] = find(i);
      y[root[i]] += nodeY[i];
      mass[root[i]]++;
    }
    for (let i = 0; i < n; i++) if (root[i] === i) y[i] /= mass[i];

    const edges: { a: number; b: number; len: number }[] = [];
    for (let i = 0; i < n; i++) {
      for (const e of adj[i]) {
        if (e.to <= i || root[i] === root[e.to]) continue;
        edges.push({ a: root[i], b: root[e.to], len: Math.max(0.5, e.len) });
      }
    }

    const limitGrades = (passes: number): void => {
      for (let p = 0; p < passes; p++) {
        let worst = 0;
        for (let k = 0; k < edges.length; k++) {
          const e = edges[p % 2 === 0 ? k : edges.length - 1 - k];
          const dy = y[e.b] - y[e.a];
          const excess = Math.abs(dy) - MAX_RAIL_GRADE * e.len;
          if (excess <= 0) continue;
          worst = Math.max(worst, excess / e.len);
          const wa = mass[e.b] / (mass[e.a] + mass[e.b]);
          const s = Math.sign(dy) * excess;
          y[e.a] += s * wa;
          y[e.b] -= s * (1 - wa);
        }
        if (worst < 0.001) break;
      }
    };

    // Vertical curves: average each height with its neighbours, weighted by closeness
    const smooth = (passes: number): void => {
      const sum = new Float64Array(n);
      const wgt = new Float64Array(n);
      for (let p = 0; p < passes; p++) {
        sum.fill(0);
        wgt.fill(0);
        for (const e of edges) {
          const w = 1 / e.len;
          sum[e.a] += y[e.b] * w;
          wgt[e.a] += w;
          sum[e.b] += y[e.a] * w;
          wgt[e.b] += w;
        }
        for (let i = 0; i < n; i++) {
          if (root[i] !== i || wgt[i] === 0) continue;
          const k = 0.5 / mass[i];
          y[i] = y[i] * (1 - k) + (sum[i] / wgt[i]) * k;
        }
      }
    };

    limitGrades(600);
    smooth(8);
    limitGrades(600);
    for (let i = 0; i < n; i++) nodeY[i] = y[root[i]];
  }

  /** Horizontal distance to the nearest track centre line; 999 when none is within about 30 m. */
  public getTrackClearance(x: number, z: number): number {
    const gx = Math.floor(x / this.gridSize);
    const gz = Math.floor(z / this.gridSize);
    let best = 999;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        for (const { a, b } of this.segmentGrid.get(`${gx + dx},${gz + dz}`) ?? []) {
          best = Math.min(best, pointToSegDist(x, z, a.x, a.z, b.x, b.z));
        }
      }
    }
    return best;
  }

  /**
   * Finds the rail nearest to (x, z), interpolated along the track.
   * `nearY` picks the right level where tracks cross above each other.
   */
  public sampleRailTopAt(x: number, z: number, hintIsElevated?: boolean, nearY?: number): RailSample {
    const gx = Math.floor(x / this.gridSize);
    const gz = Math.floor(z / this.gridSize);
    const groundY = this.terrain.getGroundHeight(x, z);

    let best: EvaluatedSegment | null = null;
    let bestT = 0;
    let bestScore = Infinity;

    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const bucket = this.segmentGrid.get(`${gx + dx},${gz + dz}`);
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const { a, b } = bucket[i];
          const ex = b.x - a.x;
          const ez = b.z - a.z;
          const lenSq = ex * ex + ez * ez;
          const t = lenSq > 1e-8 ? Math.max(0, Math.min(1, ((x - a.x) * ex + (z - a.z) * ez) / lenSq)) : 0;
          let score = Math.hypot(x - (a.x + ex * t), z - (a.z + ez * t));
          if (nearY !== undefined) {
            score += Math.abs(a.y + (b.y - a.y) * t - nearY) * 0.8;
          } else if (hintIsElevated !== undefined) {
            const isElevated = a.bridgeFactor + (b.bridgeFactor - a.bridgeFactor) * t > 0.5;
            if (isElevated !== hintIsElevated) score += 5;
          }
          if (score < bestScore) {
            bestScore = score;
            best = bucket[i];
            bestT = t;
          }
        }
      }
    }

    if (!best) {
      const bf = hintIsElevated ? 1.0 : 0.0;
      const y = hintIsElevated ? Math.max(2.8, groundY) + BRIDGE_HEIGHT : groundY + RAIL_GROUND_OFFSET;
      return { y, groundY, bridgeFactor: bf, isViaduct: bf > 0.08, isWaterBridge: false };
    }

    const nearest = bestT < 0.5 ? best.a : best.b;
    return {
      y: best.a.y + (best.b.y - best.a.y) * bestT,
      groundY,
      bridgeFactor: best.a.bridgeFactor + (best.b.bridgeFactor - best.a.bridgeFactor) * bestT,
      isViaduct: nearest.isViaduct,
      isWaterBridge: nearest.isWaterBridge,
    };
  }

  public evaluateRouteDirection(dir: LrtDirection): EvaluatedRoutePoint[] {
    const out: EvaluatedRoutePoint[] = [];
    let prevY: number | undefined;
    const add = (x: number, z: number, dist: number, angle: number, isBridge: boolean): void => {
      // Following the previous height keeps the train on its own track where levels cross
      const s = this.sampleRailTopAt(x, z, isBridge, prevY);
      prevY = s.y;
      out.push({
        x,
        y: s.y,
        z,
        groundY: s.groundY,
        bridgeFactor: s.bridgeFactor,
        waterFactor: s.isWaterBridge ? 1.0 : 0.0,
        isViaduct: s.isViaduct,
        isWaterBridge: s.isWaterBridge,
        dist,
        angle,
      });
    };

    const pts = dir.points;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const q = pts[Math.min(i + 1, pts.length - 1)];
      const prev = pts[Math.max(0, i - 1)];
      const angle = q !== p ? Math.atan2(q.z - p.z, q.x - p.x) : Math.atan2(p.z - prev.z, p.x - prev.x);
      add(p.x, p.z, p.dist, angle, p.isBridge);
      if (q === p) continue;
      const pieces = Math.ceil(Math.hypot(q.x - p.x, q.z - p.z) / MAX_SEGMENT_LEN);
      for (let k = 1; k < pieces; k++) {
        const t = k / pieces;
        add(p.x + (q.x - p.x) * t, p.z + (q.z - p.z) * t, p.dist + (q.dist - p.dist) * t, angle, p.isBridge);
      }
    }
    return out;
  }
}
