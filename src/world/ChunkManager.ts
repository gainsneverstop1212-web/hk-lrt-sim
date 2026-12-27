import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { StationClearanceZone } from '../rail/StationFactory';
import { resolveDataUrl } from '../utils/assetUrl';
import { BuildingTextureSet } from './BuildingTextures';
import { TerrainSystem } from './TerrainSystem';
import type { BuildingCategory, ChunkData, ChunkIndexEntry, ChunksIndex, RoadData } from './types';

export interface StreamRadiusOptions {
  loadRadius?: number;
  unloadRadius?: number;
  teleportUnloadRadius?: number;
}

const DEFAULT_LOAD_RADIUS = 1500;
const DEFAULT_UNLOAD_RADIUS = 1750;
const DEFAULT_TELEPORT_UNLOAD_RADIUS = 1550;
const MAX_CONCURRENT_FETCHES = 4;

const CATEGORIES: BuildingCategory[] = ['public_housing', 'commercial_estate', 'village', 'industrial'];

interface LoadedChunk {
  key: string;
  cx: number;
  cz: number;
  centerX: number;
  centerZ: number;
  group: THREE.Group;
  buildingsCount: number;
  roadsCount: number;
}

interface PendingFetch {
  key: string;
  entry: ChunkIndexEntry;
  centerX: number;
  centerZ: number;
  controller: AbortController;
}

interface AttrBuffers {
  pos: number[];
  norm: number[];
  uv: number[];
}

function hash01(id: number): number {
  let x = (id * 2654435761) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x85ebca6b) >>> 0;
  x ^= x >>> 13;
  return (x & 0xffffff) / 0x1000000;
}

function signedAreaXZ(pts: [number, number][]): number {
  let acc = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    acc += a[0] * b[1] - b[0] * a[1];
  }
  return 0.5 * acc;
}

function cleanPolygon(raw: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < raw.length; i++) {
    const p = raw[i];
    if (out.length > 0) {
      const prev = out[out.length - 1];
      if (Math.hypot(p[0] - prev[0], p[1] - prev[1]) < 0.15) continue;
    }
    out.push([p[0], p[1]]);
  }
  if (out.length >= 2) {
    const f = out[0];
    const l = out[out.length - 1];
    if (Math.hypot(f[0] - l[0], f[1] - l[1]) < 0.15) out.pop();
  }
  if (out.length < 3) return out;
  // In Y-up (X=East, Z=South), signedAreaXZ < 0 corresponds to CCW viewed from +Y down
  // so edge AB=(dx, dz) has outward normal (-dz, 0, dx)
  if (signedAreaXZ(out) > 0) {
    out.reverse();
  }
  return out;
}

function roadColor(cls: RoadData['cls'], out: THREE.Color): void {
  switch (cls) {
    case 'motorway':
    case 'trunk':
    case 'primary':
      out.setHex(0x363b42);
      break;
    case 'secondary':
    case 'tertiary':
      out.setHex(0x454b53);
      break;
    default:
      out.setHex(0x585e66);
      break;
  }
}

function pushUpwardColorTri(
  pos: number[],
  norm: number[],
  col: number[],
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
  r: number,
  g: number,
  b: number,
): void {
  // Check horizontal cross product Y to guarantee +Y facing winding
  const crossY = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
  if (Math.abs(crossY) < 1e-6) return;
  if (crossY > 0) {
    pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
  } else {
    pos.push(ax, ay, az, cx, cy, cz, bx, by, bz);
  }
  norm.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
  col.push(r, g, b, r, g, b, r, g, b);
}

export interface ChunkStats {
  loadedChunks: number;
  loadingChunks: number;
  activeBuildings: number;
  activeRoads: number;
  totalIndexChunks: number;
}

export class ChunkManager {
  public readonly group = new THREE.Group();

  private readonly terrain: TerrainSystem;
  private readonly textures: BuildingTextureSet;
  private readonly stationClearances: StationClearanceZone[];
  private readonly chunkSize: number;
  private readonly indexEntries: { entry: ChunkIndexEntry; key: string; centerX: number; centerZ: number }[] = [];
  private readonly loaded = new Map<string, LoadedChunk>();
  private readonly pending = new Map<string, PendingFetch>();
  private readonly failedUntil = new Map<string, number>();
  private readonly _tmpColor = new THREE.Color();
  private disposed = false;
  private isNight = false;

  private activeBuildings = 0;
  private activeRoads = 0;
  private idleResolvers: (() => void)[] = [];
  private readonly loadRadius: number;
  private readonly unloadRadius: number;
  private readonly teleportUnloadRadius: number;

  constructor(
    terrain: TerrainSystem,
    index: ChunksIndex,
    stationClearances: StationClearanceZone[] = [],
    radiusOptions?: StreamRadiusOptions,
  ) {
    this.group.name = 'ChunkManager';
    this.terrain = terrain;
    this.textures = new BuildingTextureSet();
    this.stationClearances = stationClearances;
    this.chunkSize = index.chunkSize;
    this.loadRadius = radiusOptions?.loadRadius ?? DEFAULT_LOAD_RADIUS;
    this.unloadRadius = radiusOptions?.unloadRadius ?? DEFAULT_UNLOAD_RADIUS;
    this.teleportUnloadRadius = radiusOptions?.teleportUnloadRadius ?? DEFAULT_TELEPORT_UNLOAD_RADIUS;

    for (const entry of index.chunks) {
      if (entry.buildings === 0 && entry.roads === 0) continue;
      const key = `${entry.cx},${entry.cz}`;
      this.indexEntries.push({
        entry,
        key,
        centerX: (entry.cx + 0.5) * this.chunkSize,
        centerZ: (entry.cz + 0.5) * this.chunkSize,
      });
    }
  }

  public update(focusX: number, focusZ: number, aggressiveUnload = false): void {
    if (this.disposed) return;

    const unloadR = aggressiveUnload ? this.teleportUnloadRadius : this.unloadRadius;

    // 1. Unload distant chunks and thoroughly dispose geometries & materials
    for (const [key, chunk] of this.loaded) {
      const dist = Math.hypot(chunk.centerX - focusX, chunk.centerZ - focusZ);
      if (dist > unloadR) {
        this.unloadChunk(key, chunk);
      }
    }

    // 2. Abort inflight fetches that are now outside unload radius
    for (const [key, pf] of this.pending) {
      const dist = Math.hypot(pf.centerX - focusX, pf.centerZ - focusZ);
      if (dist > unloadR) {
        pf.controller.abort();
        this.pending.delete(key);
      }
    }

    // 3. Queue nearby chunks sorted nearest-first up to MAX_CONCURRENT_FETCHES
    const availableSlots = MAX_CONCURRENT_FETCHES - this.pending.size;
    if (availableSlots <= 0) {
      this.checkIdle();
      return;
    }

    const nowMs = performance.now();
    const candidates: { entry: ChunkIndexEntry; key: string; centerX: number; centerZ: number; dist: number }[] = [];
    for (let i = 0; i < this.indexEntries.length; i++) {
      const item = this.indexEntries[i];
      if (this.loaded.has(item.key) || this.pending.has(item.key)) continue;
      const retryAt = this.failedUntil.get(item.key);
      if (retryAt !== undefined && nowMs < retryAt) continue;
      const dist = Math.hypot(item.centerX - focusX, item.centerZ - focusZ);
      if (dist <= this.loadRadius) {
        candidates.push({ ...item, dist });
      }
    }

    candidates.sort((a, b) => a.dist - b.dist);
    const launchCount = Math.min(availableSlots, candidates.length);
    for (let i = 0; i < launchCount; i++) {
      const c = candidates[i];
      this.startFetch(c.key, c.entry, c.centerX, c.centerZ);
    }

    this.checkIdle();
  }

  private startFetch(key: string, entry: ChunkIndexEntry, centerX: number, centerZ: number): void {
    const controller = new AbortController();
    const pf: PendingFetch = { key, entry, centerX, centerZ, controller };
    this.pending.set(key, pf);

    fetch(resolveDataUrl(`data/chunks/${entry.file}`), { signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status} loading ${entry.file}`);
        return res.json() as Promise<ChunkData>;
      })
      .then((data) => {
        if (this.disposed || this.pending.get(key) !== pf) return;
        this.pending.delete(key);
        this.failedUntil.delete(key);
        const built = this.buildChunkGroup(data);
        const lc: LoadedChunk = {
          key,
          cx: entry.cx,
          cz: entry.cz,
          centerX,
          centerZ,
          group: built.group,
          buildingsCount: built.buildingsCount,
          roadsCount: built.roadsCount,
        };
        this.loaded.set(key, lc);
        this.activeBuildings += lc.buildingsCount;
        this.activeRoads += lc.roadsCount;
        this.group.add(lc.group);
        this.checkIdle();
      })
      .catch((err: unknown) => {
        if (this.pending.get(key) === pf) {
          this.pending.delete(key);
        }
        if (err instanceof DOMException && err.name === 'AbortError') return;
        this.failedUntil.set(key, performance.now() + 5000);
        console.warn(`[ChunkManager] Failed loading ${entry.file}:`, err);
        this.checkIdle();
      });
  }

  private unloadChunk(key: string, chunk: LoadedChunk): void {
    this.group.remove(chunk.group);
    chunk.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) {
          for (const m of obj.material) m.dispose();
        } else {
          obj.material.dispose();
        }
      }
    });
    this.activeBuildings -= chunk.buildingsCount;
    this.activeRoads -= chunk.roadsCount;
    this.loaded.delete(key);
  }

  private buildChunkGroup(data: ChunkData): {
    group: THREE.Group;
    buildingsCount: number;
    roadsCount: number;
  } {
    const group = new THREE.Group();
    group.name = `chunk_${data.cx}_${data.cz}`;

    // Wall buckets per category
    const wallBuckets: Record<BuildingCategory, AttrBuffers> = {
      public_housing: { pos: [], norm: [], uv: [] },
      commercial_estate: { pos: [], norm: [], uv: [] },
      village: { pos: [], norm: [], uv: [] },
      industrial: { pos: [], norm: [], uv: [] },
    };

    const roofPos: number[] = [];
    const roofNorm: number[] = [];
    const roofCol: number[] = [];

    let buildingsCount = 0;

    for (let bi = 0; bi < data.buildings.length; bi++) {
      const b = data.buildings[bi];
      const poly = cleanPolygon(b.pts);
      if (poly.length < 3) continue;

      const style = this.textures.styles[b.cat];
      const bucket = wallBuckets[b.cat];

      // Sample terrain at every footprint vertex AND centroid -> anti-floating foundation
      let minGroundY = Infinity;
      let maxGroundY = -Infinity;
      let sumGroundY = 0;
      let cx = 0;
      let cz = 0;
      for (let i = 0; i < poly.length; i++) {
        const px = poly[i][0];
        const pz = poly[i][1];
        cx += px;
        cz += pz;
        const gy = this.terrain.getGroundHeight(px, pz);
        if (gy < minGroundY) minGroundY = gy;
        if (gy > maxGroundY) maxGroundY = gy;
        sumGroundY += gy;
      }
      cx /= poly.length;
      cz /= poly.length;

      // Station-bay clearance check: skip low station roofs & lift upper podium towers above +5.5m deck
      let skipBuilding = false;
      let liftedBaseY = -Infinity;
      for (let zi = 0; zi < this.stationClearances.length; zi++) {
        const z = this.stationClearances[zi];
        const maxR = z.boundRadius + 40;
        if (Math.abs(cx - z.x) > maxR || Math.abs(cz - z.z) > maxR) continue;
        const lx = z.tz;
        const lz = -z.tx;
        let overlaps = false;
        const checkPt = (px: number, pz: number): boolean => {
          const vx = px - z.x;
          const vz = pz - z.z;
          const s = vx * z.tx + vz * z.tz;
          const l = vx * lx + vz * lz;
          return Math.abs(s) <= z.halfLen && l >= z.lMin && l <= z.lMax;
        };
        if (checkPt(cx, cz)) {
          overlaps = true;
        } else {
          for (let i = 0; i < poly.length; i++) {
            if (checkPt(poly[i][0], poly[i][1])) {
              overlaps = true;
              break;
            }
          }
        }
        if (!overlaps) continue;
        if (b.h <= 14.0) {
          skipBuilding = true;
          break;
        }
        if (z.isPodium && checkPt(cx, cz) && z.podiumDeckTopY > liftedBaseY) {
          liftedBaseY = z.podiumDeckTopY;
        }
      }
      if (skipBuilding) continue;

      const cGround = this.terrain.getGroundHeight(cx, cz);
      if (cGround < minGroundY) minGroundY = cGround;
      if (cGround > maxGroundY) maxGroundY = cGround;
      const avgGroundY = (sumGroundY + cGround) / (poly.length + 1);

      // 4m underground foundation below lowest corner so hillside buildings never float;
      // upper podium towers sit cleanly on top of the podium ceiling deck.
      const baseY = liftedBaseY > -Infinity ? liftedBaseY : minGroundY - 4.0;
      const topY =
        liftedBaseY > -Infinity
          ? Math.max(liftedBaseY + 6.0, avgGroundY + b.h)
          : Math.max(avgGroundY + b.h, maxGroundY + Math.min(b.h, 3.5));
      const wallH = topY - baseY;
      const uvScaleU = 1.0 / style.tileWidthMeters;
      const uvScaleV = 1.0 / style.tileHeightMeters;
      const vTop = wallH * uvScaleV;

      let uAcc = 0;
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i];
        const nxt = poly[(i + 1) % poly.length];
        const dx = nxt[0] - a[0];
        const dz = nxt[1] - a[1];
        const segLen = Math.hypot(dx, dz);
        if (segLen < 0.05) continue;

        const nx = -dz / segLen;
        const nz = dx / segLen;
        const u0 = uAcc * uvScaleU;
        const u1 = (uAcc + segLen) * uvScaleU;
        uAcc += segLen;

        // Two non-indexed triangles per outward-facing wall quad
        bucket.pos.push(
          a[0], baseY, a[1],
          nxt[0], baseY, nxt[1],
          nxt[0], topY, nxt[1],
          a[0], baseY, a[1],
          nxt[0], topY, nxt[1],
          a[0], topY, a[1],
        );
        bucket.norm.push(
          nx, 0, nz,
          nx, 0, nz,
          nx, 0, nz,
          nx, 0, nz,
          nx, 0, nz,
          nx, 0, nz,
        );
        bucket.uv.push(
          u0, 0,
          u1, 0,
          u1, vTop,
          u0, 0,
          u1, vTop,
          u0, vTop,
        );
      }

      // Roof cap
      const contour = poly.map((p) => new THREE.Vector2(p[0], p[1]));
      const tris = THREE.ShapeUtils.triangulateShape(contour, []);
      if (tris.length > 0) {
        const jitter = 0.88 + hash01(b.id) * 0.22;
        this._tmpColor.setRGB(
          Math.min(1, style.roofColor[0] * jitter),
          Math.min(1, style.roofColor[1] * jitter),
          Math.min(1, style.roofColor[2] * jitter),
          THREE.SRGBColorSpace,
        );
        const rr = this._tmpColor.r;
        const rg = this._tmpColor.g;
        const rb = this._tmpColor.b;
        for (let t = 0; t < tris.length; t++) {
          const [ia, ib, ic] = tris[t];
          const pA = contour[ia];
          const pB = contour[ib];
          const pC = contour[ic];
          pushUpwardColorTri(
            roofPos, roofNorm, roofCol,
            pA.x, topY, pA.y,
            pB.x, topY, pB.y,
            pC.x, topY, pC.y,
            rr, rg, rb,
          );
        }
      }
      buildingsCount++;
    }

    // Create at most 4 merged wall meshes (1 per category)
    for (let ci = 0; ci < CATEGORIES.length; ci++) {
      const cat = CATEGORIES[ci];
      const bucket = wallBuckets[cat];
      if (bucket.pos.length === 0) continue;

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(bucket.pos, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(bucket.norm, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(bucket.uv, 2));

      const style = this.textures.styles[cat];
      const mat = new THREE.MeshStandardMaterial({
        map: style.texture,
        roughness: style.roughness,
        metalness: style.metalness,
        emissive: this.isNight ? 0xffffff : 0x000000,
        emissiveMap: style.emissiveTexture,
        emissiveIntensity: this.isNight ? (cat === 'industrial' ? 0.72 : 1.05) : 0,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.userData.buildingCat = cat;
      mesh.castShadow = cat !== 'village';
      mesh.receiveShadow = true;
      group.add(mesh);
    }

    // Create 1 merged roof mesh
    if (roofPos.length > 0) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(roofPos, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(roofNorm, 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(roofCol, 3));
      const mat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.9,
        metalness: 0.04,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.receiveShadow = true;
      group.add(mesh);
    }

    // Create 1 merged road mesh (subdividing long segments to follow hillsides smoothly)
    const roadMesh = this.buildRoadsMesh(data.roads);
    if (roadMesh) {
      group.add(roadMesh);
    }

    return {
      group,
      buildingsCount,
      roadsCount: data.roads.length,
    };
  }

  private buildRoadsMesh(roads: RoadData[]): THREE.Mesh | null {
    if (roads.length === 0) return null;

    const parts: THREE.BufferGeometry[] = [];
    const pos: number[] = [];
    const norm: number[] = [];
    const col: number[] = [];

    for (let ri = 0; ri < roads.length; ri++) {
      const r = roads[ri];
      if (r.pts.length < 2) continue;
      roadColor(r.cls, this._tmpColor);
      const cr = this._tmpColor.r;
      const cg = this._tmpColor.g;
      const cb = this._tmpColor.b;
      const halfW = r.w * 0.5;
      const yOff = r.b === 1 ? 5.5 : 0.22;

      for (let i = 0; i < r.pts.length - 1; i++) {
        const ax = r.pts[i][0];
        const az = r.pts[i][1];
        const bx = r.pts[i + 1][0];
        const bz = r.pts[i + 1][1];
        const dx = bx - ax;
        const dz = bz - az;
        const len = Math.hypot(dx, dz);
        if (len < 0.2) continue;

        const nx = (-dz / len) * halfW;
        const nz = (dx / len) * halfW;
        const subCount = Math.max(1, Math.ceil(len / 18.0));

        for (let s = 0; s < subCount; s++) {
          const t0 = s / subCount;
          const t1 = (s + 1) / subCount;
          const sx0 = ax + dx * t0;
          const sz0 = az + dz * t0;
          const sx1 = ax + dx * t1;
          const sz1 = az + dz * t1;
          const y0 = this.terrain.getGroundHeight(sx0, sz0) + yOff;
          const y1 = this.terrain.getGroundHeight(sx1, sz1) + yOff;

          const p0x = sx0 + nx;
          const p0z = sz0 + nz;
          const p1x = sx0 - nx;
          const p1z = sz0 - nz;
          const p2x = sx1 - nx;
          const p2z = sz1 - nz;
          const p3x = sx1 + nx;
          const p3z = sz1 + nz;

          pushUpwardColorTri(
            pos, norm, col,
            p0x, y0, p0z,
            p1x, y0, p1z,
            p2x, y1, p2z,
            cr, cg, cb,
          );
          pushUpwardColorTri(
            pos, norm, col,
            p0x, y0, p0z,
            p2x, y1, p2z,
            p3x, y1, p3z,
            cr, cg, cb,
          );
        }
      }
    }

    if (pos.length === 0) return null;

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    parts.push(g);

    const merged = mergeGeometries(parts, false);
    for (const p of parts) p.dispose();
    if (!merged) return null;

    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.92,
      metalness: 0.02,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    const mesh = new THREE.Mesh(merged, mat);
    mesh.receiveShadow = true;
    return mesh;
  }

  private checkIdle(): void {
    if (this.pending.size === 0 && this.idleResolvers.length > 0) {
      const list = this.idleResolvers;
      this.idleResolvers = [];
      for (let i = 0; i < list.length; i++) list[i]();
    }
  }

  public waitForIdle(): Promise<void> {
    if (this.pending.size === 0) return Promise.resolve();
    return new Promise((resolve) => {
      this.idleResolvers.push(resolve);
    });
  }

  public getStats(): ChunkStats {
    return {
      loadedChunks: this.loaded.size,
      loadingChunks: this.pending.size,
      activeBuildings: this.activeBuildings,
      activeRoads: this.activeRoads,
      totalIndexChunks: this.indexEntries.length,
    };
  }

  public setNightMode(isNight: boolean): void {
    if (this.isNight === isNight) return;
    this.isNight = isNight;
    for (const lc of this.loaded.values()) {
      lc.group.traverse((obj) => {
        if (obj instanceof THREE.Mesh && obj.userData.buildingCat) {
          const mat = obj.material as THREE.MeshStandardMaterial;
          const cat = obj.userData.buildingCat as BuildingCategory;
          mat.emissive.setHex(isNight ? 0xffffff : 0x000000);
          mat.emissiveIntensity = isNight ? (cat === 'industrial' ? 0.72 : 1.05) : 0;
        }
      });
    }
  }

  public dispose(): void {
    this.disposed = true;
    for (const pf of this.pending.values()) {
      pf.controller.abort();
    }
    this.pending.clear();
    this.failedUntil.clear();
    for (const [key, chunk] of Array.from(this.loaded.entries())) {
      this.unloadChunk(key, chunk);
    }
    this.textures.dispose();
    this.checkIdle();
  }
}
