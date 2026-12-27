import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0;
    const t = Math.imul(s ^ (s >>> 12), 0x297a2d39) >>> 0;
    return ((t ^ (t >>> 15)) >>> 0) / 0x100000000;
  };
}
export { rng as createRandom };

/** Left 3/4 of the tile holds a clump of leaves on a clear ground; the right 1/4 is bark. */
function createFoliageTexture(seed: number, base: [number, number, number]): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 384;
  const ctx = canvas.getContext('2d')!;
  const rand = rng(seed);
  const cx = 192;
  const cy = 192;

  // Clear pixels carry leaf colour too, so distant mip levels do not turn dark at the rim
  ctx.fillStyle = `rgba(${base[0]},${base[1]},${base[2]},0.004)`;
  ctx.fillRect(0, 0, 384, 384);

  const lobes = Array.from({ length: 11 }, () => {
    const a = rand() * Math.PI * 2;
    const r = Math.sqrt(rand()) * 100;
    return { x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r * 0.92, r: 46 + rand() * 34 };
  });
  for (let i = 0; i < 2600; i++) {
    const depth = i / 2600;
    const lobe = lobes[Math.floor(rand() * lobes.length)];
    const a = rand() * Math.PI * 2;
    const d = Math.pow(rand(), 0.62) * lobe.r;
    const x = lobe.x + Math.cos(a) * d;
    const y = lobe.y + Math.sin(a) * d;
    if (x < 8 || x > 376 || y < 8 || y > 376) continue;
    const up = 1 - (y - 30) / 330;
    const tone = 0.42 + depth * 0.42 + up * 0.36 + (rand() - 0.5) * 0.3;
    const c = base.map((v, k) => Math.max(0, Math.min(255, v * tone + (k === 0 ? rand() * 16 : 0))));
    ctx.fillStyle = `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`;
    ctx.beginPath();
    ctx.ellipse(x, y, 4 + rand() * 5, 2 + rand() * 2.6, rand() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.fillStyle = '#5d5247';
  ctx.fillRect(384, 0, 128, 384);
  for (let i = 0; i < 500; i++) {
    ctx.fillStyle = rand() > 0.5 ? 'rgba(130,118,102,0.35)' : 'rgba(40,34,28,0.35)';
    ctx.fillRect(384 + rand() * 128, rand() * 384, 1 + rand() * 3, 8 + rand() * 34);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** One tree, 1 unit tall: a tapered trunk and leaf cards turned different ways around the crown. */
function createTreeGeometry(seed: number, crownY: number, crownR: number, cards: number): THREE.BufferGeometry {
  const rand = rng(seed);
  const parts: THREE.BufferGeometry[] = [];
  const trunk = new THREE.CylinderGeometry(0.012, 0.024, crownY, 5, 1, true).toNonIndexed();
  trunk.translate(0, crownY * 0.5, 0);
  const tuv = trunk.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < tuv.count; i++) tuv.setX(i, 0.78 + tuv.getX(i) * 0.2);
  parts.push(trunk);

  const centre = new THREE.Vector3(0, crownY, 0);
  const v = new THREE.Vector3();
  const m = new THREE.Matrix4();
  const e = new THREE.Euler();
  for (let i = 0; i < cards; i++) {
    const card = new THREE.PlaneGeometry(1, 1).toNonIndexed();
    const uv = card.attributes.uv as THREE.BufferAttribute;
    for (let k = 0; k < uv.count; k++) uv.setX(k, uv.getX(k) * 0.75);
    const main = i < 3;
    const size = crownR * (main ? 2.05 : 1.35);
    e.set((rand() - 0.5) * (main ? 0.25 : 1.3), (i / 3) * Math.PI + rand() * 0.35, (rand() - 0.5) * 0.5);
    m.makeRotationFromEuler(e).scale(v.set(size, size * 0.84, size));
    const a = rand() * Math.PI * 2;
    const off = main ? 0 : crownR * 0.48;
    m.setPosition(Math.cos(a) * off, crownY + (main ? 0 : (rand() - 0.3) * crownR * 0.6), Math.sin(a) * off);
    card.applyMatrix4(m);
    // Normals point away from the crown's centre, so light falls on the crown as on a ball
    const pos = card.attributes.position as THREE.BufferAttribute;
    const nor = card.attributes.normal as THREE.BufferAttribute;
    for (let k = 0; k < pos.count; k++) {
      v.fromBufferAttribute(pos, k).sub(centre);
      v.y += crownR * 0.45;
      v.normalize();
      nor.setXYZ(k, v.x, v.y, v.z);
    }
    parts.push(card);
  }
  const merged = mergeGeometries(parts, false)!;
  for (const p of parts) p.dispose();
  return merged;
}

function createLampGeometry(): { pole: THREE.BufferGeometry; head: THREE.BufferGeometry } {
  const mast = new THREE.CylinderGeometry(0.055, 0.1, 8.6, 6).toNonIndexed();
  mast.translate(0, 4.3, 0);
  const arm = new THREE.CylinderGeometry(0.04, 0.05, 1.9, 5).toNonIndexed();
  arm.rotateZ(Math.PI / 2 - 0.12);
  arm.translate(0.9, 8.68, 0);
  const housing = new THREE.BoxGeometry(0.72, 0.13, 0.26).toNonIndexed();
  housing.translate(1.95, 8.82, 0);
  const pole = mergeGeometries([mast, arm, housing], false)!;
  mast.dispose();
  arm.dispose();
  housing.dispose();
  const head = new THREE.PlaneGeometry(0.6, 0.2);
  head.rotateX(Math.PI / 2);
  head.translate(1.95, 8.74, 0);
  return { pole, head };
}

function createGlowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,0.75)');
  g.addColorStop(0.35, 'rgba(255,255,255,0.3)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(canvas);
}

export interface TreeSpot {
  x: number;
  y: number;
  z: number;
  height: number;
  kind: number;
}

export interface LampSpot {
  x: number;
  y: number;
  z: number;
  yaw: number;
}

/** Shared shapes and materials for trees and street lamps; each chunk only adds instances. */
export class StreetScenery {
  private readonly trees: { geo: THREE.BufferGeometry; mat: THREE.MeshStandardMaterial }[];
  private readonly lamp = createLampGeometry();
  private readonly poleMat = new THREE.MeshStandardMaterial({ color: 0x7b8288, roughness: 0.5, metalness: 0.6 });
  private readonly headMat = new THREE.MeshBasicMaterial({ color: 0xd8dde2 });
  private readonly poolGeo: THREE.BufferGeometry;
  private readonly poolMat: THREE.MeshBasicMaterial;

  constructor() {
    const kinds: { base: [number, number, number]; crownY: number; r: number; cards: number }[] = [
      { base: [84, 104, 52], crownY: 0.66, r: 0.36, cards: 8 }, // broad banyan-like crown
      { base: [98, 114, 68], crownY: 0.62, r: 0.25, cards: 7 }, // slimmer paperbark / bauhinia
      { base: [80, 96, 50], crownY: 0.45, r: 0.5, cards: 6 }, // shrub
    ];
    this.trees = kinds.map((k, i) => ({
      geo: createTreeGeometry(91 + i * 7, k.crownY, k.r, k.cards),
      mat: new THREE.MeshStandardMaterial({
        map: createFoliageTexture(31 + i * 13, k.base),
        alphaTest: 0.42,
        side: THREE.DoubleSide,
        roughness: 0.88,
        metalness: 0,
        envMapIntensity: 0.6,
      }),
    }));
    // Both sides of a leaf card use the crown's outward normal
    for (const t of this.trees) {
      t.mat.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace(
          'float faceDirection = gl_FrontFacing ? 1.0 : - 1.0;',
          'float faceDirection = 1.0;',
        ).replace('#include <map_fragment>', `#include <map_fragment>
          {
            // Small mip levels average the gaps away; raise alpha there so far trees keep their body
            vec2 texel = vMapUv * vec2(512.0, 384.0);
            float lod = max(0.0, 0.5 * log2(max(dot(dFdx(texel), dFdx(texel)), dot(dFdy(texel), dFdy(texel)))));
            diffuseColor.a *= 1.0 + lod * 0.42;
          }`).replace('#include <normal_fragment_begin>', THREE.ShaderChunk.normal_fragment_begin.replace('gl_FrontFacing ? 1.0 : - 1.0', '1.0'));
      };
      t.mat.customProgramCacheKey = () => 'foliage';
    }

    this.poolGeo = new THREE.PlaneGeometry(19, 19);
    this.poolGeo.rotateX(-Math.PI / 2);
    this.poolGeo.translate(2, 0.3, 0);
    this.poolMat = new THREE.MeshBasicMaterial({
      map: createGlowTexture(),
      color: 0xffc27a,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
      polygonOffset: true,
      polygonOffsetFactor: -6,
      polygonOffsetUnits: -6,
    });
  }

  public plantTrees(spots: TreeSpot[], group: THREE.Group): void {
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const c = new THREE.Color();
    this.trees.forEach((t, kind) => {
      const mine = spots.filter((s) => s.kind === kind);
      if (mine.length === 0) return;
      const inst = new THREE.InstancedMesh(t.geo, t.mat, mine.length);
      mine.forEach((s, i) => {
        const r = rng((Math.imul(Math.round(s.x * 10), 73856093) ^ Math.imul(Math.round(s.z * 10), 19349663)) >>> 0);
        q.setFromAxisAngle(up, r() * Math.PI * 2);
        const w = s.height * (0.86 + r() * 0.34);
        m.compose(new THREE.Vector3(s.x, s.y - 0.12, s.z), q, new THREE.Vector3(w, s.height, w));
        inst.setMatrixAt(i, m);
        const l = 0.78 + r() * 0.4;
        inst.setColorAt(i, c.setRGB(l * (0.94 + r() * 0.2), l, l * (0.86 + r() * 0.14)));
      });
      inst.castShadow = true;
      inst.receiveShadow = true;
      inst.userData.sharedAssets = true;
      group.add(inst);
    });
  }

  public placeLamps(spots: LampSpot[], group: THREE.Group): void {
    if (spots.length === 0) return;
    const m = new THREE.Matrix4();
    const poles = new THREE.InstancedMesh(this.lamp.pole, this.poleMat, spots.length);
    const heads = new THREE.InstancedMesh(this.lamp.head, this.headMat, spots.length);
    const pools = new THREE.InstancedMesh(this.poolGeo, this.poolMat, spots.length);
    spots.forEach((s, i) => {
      m.makeRotationY(s.yaw).setPosition(s.x, s.y, s.z);
      poles.setMatrixAt(i, m);
      heads.setMatrixAt(i, m);
      pools.setMatrixAt(i, m);
    });
    poles.castShadow = true;
    pools.renderOrder = 2;
    for (const inst of [poles, heads, pools]) {
      inst.userData.sharedAssets = true;
      group.add(inst);
    }
  }

  /** 0 = day, 1 = night. */
  public setLampLevel(level: number): void {
    this.poolMat.opacity = level * 0.3;
    this.poolMat.visible = level > 0;
    this.headMat.color.setHex(level > 0 ? 0xffd9a0 : 0xd8dde2).multiplyScalar(level > 0 ? 2.4 : 0.8);
  }

  public dispose(): void {
    for (const t of this.trees) {
      t.geo.dispose();
      t.mat.map?.dispose();
      t.mat.dispose();
    }
    this.lamp.pole.dispose();
    this.lamp.head.dispose();
    this.poolGeo.dispose();
    this.poolMat.map?.dispose();
    this.poolMat.dispose();
    this.poleMat.dispose();
    this.headMat.dispose();
  }
}
