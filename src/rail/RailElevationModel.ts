import { RIVER_WATER_LEVEL, TerrainSystem } from '../world/TerrainSystem';
import type { LrtData, LrtDirection, WaterGlobalData } from '../world/types';

export const RAIL_GROUND_OFFSET = 0.24;
export const BRIDGE_HEIGHT = 6.5;
export const RAMP_LENGTH = 75.0;
export const WATER_MIN_CLEARANCE = 1.6;
export const WATER_RAMP_LENGTH = 20.0;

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

interface GraphEdge {
  to: number;
  len: number;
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
  private readonly sampleGrid = new Map<string, EvaluatedRailPoint[]>();
  private readonly gridSize = 30.0;

  // Compact spatial index of non-stream waterways for quick point tests
  private readonly waterwaySegs: { ax: number; az: number; bx: number; bz: number; halfW: number }[] = [];
  private readonly waterAreaPolys: { minX: number; maxX: number; minZ: number; maxZ: number; pts: [number, number][] }[] = [];

  constructor(terrain: TerrainSystem, lrtData: LrtData, waterGlobal: WaterGlobalData) {
    this.terrain = terrain;
    this.indexLowlandWater(waterGlobal);
    this.precompute(lrtData);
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
    for (const tr of lrtData.allTracks) {
      const ids: number[] = [];
      for (const [x, z] of tr.pts) {
        ids.push(getOrAddNode(x, z, tr.isBridge));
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
    for (let i = 0; i < nNodes; i++) {
      const g = this.terrain.getGroundHeight(nodeX[i], nodeZ[i]);
      nodeGround[i] = g;
      if (!nodeIsBridge[i] && this.isOverWater(nodeX[i], nodeZ[i], g)) {
        nodeIsWater[i] = true;
      }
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

      const gY = nodeGround[i];
      const groundRailY = gY + RAIL_GROUND_OFFSET;
      const waterRailY = Math.max(groundRailY, RIVER_WATER_LEVEL + WATER_MIN_CLEARANCE);
      const refGround = Math.max(2.8, gY);
      const viaductRailY = refGround + BRIDGE_HEIGHT;

      const baseY = groundRailY * (1 - wf) + waterRailY * wf;
      nodeY[i] = baseY * (1 - bf) + viaductRailY * bf;
      nodeBridgeFac[i] = bf;
      nodeWaterFac[i] = wf;
    }

    // 4. Build evaluated tracks with 2-pass interior bidirectional smoothing (locking endpoints!)
    for (let wi = 0; wi < lrtData.allTracks.length; wi++) {
      const tr = lrtData.allTracks[wi];
      const ids = wayNodeIds[wi];
      const len = tr.pts.length;
      const smoothedY = new Float32Array(len);
      for (let i = 0; i < len; i++) {
        smoothedY[i] = nodeY[ids[i]];
      }

      if (len >= 3) {
        const startLocked = smoothedY[0];
        const endLocked = smoothedY[len - 1];
        const alpha = 0.35;
        for (let pass = 0; pass < 2; pass++) {
          for (let i = 1; i < len - 1; i++) {
            smoothedY[i] = smoothedY[i - 1] * alpha + smoothedY[i] * (1 - alpha);
          }
          for (let i = len - 2; i >= 1; i--) {
            smoothedY[i] = smoothedY[i + 1] * alpha + smoothedY[i] * (1 - alpha);
          }
          smoothedY[0] = startLocked;
          smoothedY[len - 1] = endLocked;
        }
      }

      const evalPts: EvaluatedRailPoint[] = [];
      for (let i = 0; i < len; i++) {
        const nid = ids[i];
        const bf = nodeBridgeFac[nid];
        const wf = nodeWaterFac[nid];
        // On pure viaduct segments keep dead-level deck above reference ground
        const ep: EvaluatedRailPoint = {
          x: tr.pts[i][0],
          y: bf >= 0.999 ? Math.max(2.8, nodeGround[nid]) + BRIDGE_HEIGHT : smoothedY[i],
          z: tr.pts[i][1],
          groundY: nodeGround[nid],
          bridgeFactor: bf,
          waterFactor: wf,
          isViaduct: bf > 0.08,
          isWaterBridge: wf > 0.35 && bf <= 0.08,
        };
        evalPts.push(ep);

        // Insert into 30m spatial hash for O(1) station & train sampling
        const gx = Math.floor(ep.x / this.gridSize);
        const gz = Math.floor(ep.z / this.gridSize);
        const key = `${gx},${gz}`;
        let bucket = this.sampleGrid.get(key);
        if (!bucket) {
          bucket = [];
          this.sampleGrid.set(key, bucket);
        }
        bucket.push(ep);
      }

      this.tracks.push({
        id: tr.id,
        isBridge: tr.isBridge,
        pts: evalPts,
      });
    }
  }

  public sampleRailTopAt(x: number, z: number, hintIsElevated?: boolean): RailSample {
    const gx = Math.floor(x / this.gridSize);
    const gz = Math.floor(z / this.gridSize);
    const groundY = this.terrain.getGroundHeight(x, z);

    let best: EvaluatedRailPoint | null = null;
    let bestScore = Infinity;

    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const bucket = this.sampleGrid.get(`${gx + dx},${gz + dz}`);
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const p = bucket[i];
          const d = Math.hypot(p.x - x, p.z - z);
          let penalty = 0;
          if (hintIsElevated !== undefined) {
            const pElev = p.bridgeFactor > 0.5;
            if (pElev !== hintIsElevated) penalty = 40;
          }
          const score = d + penalty;
          if (score < bestScore) {
            bestScore = score;
            best = p;
          }
        }
      }
    }

    if (!best) {
      const bf = hintIsElevated ? 1.0 : 0.0;
      const y = hintIsElevated ? Math.max(2.8, groundY) + BRIDGE_HEIGHT : groundY + RAIL_GROUND_OFFSET;
      return {
        y,
        groundY,
        bridgeFactor: bf,
        isViaduct: bf > 0.08,
        isWaterBridge: false,
      };
    }

    return {
      y: best.y,
      groundY,
      bridgeFactor: best.bridgeFactor,
      isViaduct: best.isViaduct,
      isWaterBridge: best.isWaterBridge,
    };
  }

  public evaluateRouteDirection(dir: LrtDirection): EvaluatedRoutePoint[] {
    const n = dir.points.length;
    const out: EvaluatedRoutePoint[] = new Array(n);
    for (let i = 0; i < n; i++) {
      const p = dir.points[i];
      const s = this.sampleRailTopAt(p.x, p.z, p.isBridge);
      let angle = 0;
      if (i < n - 1) {
        angle = Math.atan2(dir.points[i + 1].z - p.z, dir.points[i + 1].x - p.x);
      } else if (i > 0) {
        angle = Math.atan2(p.z - dir.points[i - 1].z, p.x - dir.points[i - 1].x);
      }
      out[i] = {
        x: p.x,
        y: s.y,
        z: p.z,
        groundY: s.groundY,
        bridgeFactor: p.isBridge ? Math.max(s.bridgeFactor, 1.0) : s.bridgeFactor,
        waterFactor: s.isWaterBridge ? 1.0 : 0.0,
        isViaduct: p.isBridge || s.isViaduct,
        isWaterBridge: s.isWaterBridge,
        dist: p.dist,
        angle,
      };
    }
    return out;
  }
}
