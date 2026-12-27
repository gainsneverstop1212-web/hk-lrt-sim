import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export const CAR_LEN = 20.2;
export const CAR_WIDTH = 2.65; // leaves a gap of about 15 cm to the platform edge
export const HALF_W = CAR_WIDTH * 0.5;
export const BOGIE_FRONT_OFF = 4.3;
export const BOGIE_REAR_OFF = 15.9;
export const DOOR_CENTRES_Z = [-5.75, 0, 5.75];

const HALF_LEN = CAR_LEN * 0.5;
const BODY_BOTTOM = 0.58;
const BODY_TOP = 3.5;
const RAKE_START_Y = 1.5;

/** Half outline of the body seen from the front, from sill to roof centre: [x, y]. */
const OUTLINE: [number, number][] = [
  [1.2, BODY_BOTTOM],
  [1.3, 0.78],
  [HALF_W, 1.0],
  [HALF_W, 1.5],
  [HALF_W, 2.0],
  [HALF_W, 2.75],
  [1.29, 3.02],
  [1.17, 3.26],
  [0.92, 3.42],
  [0.5, 3.48],
  [0, BODY_TOP],
];

/** [distance back from the end, width factor, height factor of the upper body] */
const NOSE: [number, number, number][] = [
  [0, 0.86, 0.965],
  [0.22, 0.93, 0.985],
  [0.6, 0.98, 1],
  [1.15, 1, 1],
];

const rakeAt = (y: number) => Math.max(0, y - RAKE_START_Y) * 0.2;

export interface CarBodyGeometry {
  /** Sides and roof. UV: left side in the upper half of the livery sheet, right side in the lower half. */
  shell: THREE.BufferGeometry;
  /** One end panel, facing +Z. */
  face: THREE.BufferGeometry;
  under: THREE.BufferGeometry;
  bogie: THREE.BufferGeometry;
  roofGear: THREE.BufferGeometry;
  pantograph: THREE.BufferGeometry;
  doorLeaf: THREE.BufferGeometry;
}

function buildShell(): THREE.BufferGeometry {
  const stations: { z: number; w: number; h: number; end: number }[] = [];
  for (const [back, w, h] of NOSE) stations.push({ z: -HALF_LEN + back, w, h, end: 1 - back / 1.15 });
  for (const [back, w, h] of [...NOSE].reverse()) stations.push({ z: HALF_LEN - back, w, h, end: 1 - back / 1.15 });

  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const point = (s: (typeof stations)[number], k: number): [number, number, number] => {
    const [x, y] = OUTLINE[k];
    const yy = y > 2.75 ? 2.75 + (y - 2.75) * s.h : y;
    const rake = rakeAt(yy) * s.end * -Math.sign(s.z);
    return [x * s.w, yy, s.z + rake];
  };
  for (const side of [1, -1]) {
    const base = pos.length / 3;
    for (const s of stations) {
      for (let k = 0; k < OUTLINE.length; k++) {
        const [x, y, z] = point(s, k);
        pos.push(x * side, y, z);
        // The left side (+X) is read front to back from right to left, the right side the other way
        const along = (z + HALF_LEN) / CAR_LEN;
        const up = Math.min(1, (y - BODY_BOTTOM) / (3.3 - BODY_BOTTOM));
        uv.push(side === 1 ? 1 - along : along, side === 1 ? 0.5 + up * 0.5 : up * 0.5);
      }
    }
    const n = OUTLINE.length;
    for (let i = 0; i < stations.length - 1; i++) {
      for (let k = 0; k < n - 1; k++) {
        const a = base + i * n + k;
        const b = a + n;
        if (side === 1) idx.push(a, a + 1, b, a + 1, b + 1, b);
        else idx.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function buildFace(): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const [, w, h] = NOSE[0];
  // Three columns with a slight bulge give the front its curve
  const cols = [-1, -0.6, 0, 0.6, 1];
  for (const [x, y] of OUTLINE) {
    const yy = y > 2.75 ? 2.75 + (y - 2.75) * h : y;
    for (const c of cols) {
      const bulge = (1 - c * c) * 0.09;
      pos.push(x * w * c, yy, HALF_LEN - rakeAt(yy) + bulge);
      uv.push(0.5 + (x * w * c) / CAR_WIDTH, (yy - BODY_BOTTOM) / (BODY_TOP - BODY_BOTTOM));
    }
  }
  const n = cols.length;
  for (let r = 0; r < OUTLINE.length - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const a = r * n + c;
      idx.push(a, a + 1, a + n, a + 1, a + n + 1, a + n);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const flat = parts.map((p) => (p.index ? p.toNonIndexed() : p));
  const m = mergeGeometries(flat, false)!;
  for (const p of parts) p.dispose();
  for (const p of flat) p.dispose();
  return m;
}

const box = (w: number, h: number, l: number, x: number, y: number, z: number): THREE.BufferGeometry => {
  const g = new THREE.BoxGeometry(w, h, l);
  g.translate(x, y, z);
  return g;
};

function buildUnder(): THREE.BufferGeometry {
  return merge([
    box(2.2, 0.24, CAR_LEN - 0.9, 0, 0.62, 0),
    box(2.0, 0.34, 2.6, 0, 0.4, -1.2),
    box(1.9, 0.3, 1.9, 0, 0.42, 1.9),
    box(0.34, 0.22, 0.7, 0, 0.62, HALF_LEN - 0.02),
    box(0.34, 0.22, 0.7, 0, 0.62, -HALF_LEN + 0.02),
    // Obstacle guards
    box(1.9, 0.2, 0.12, 0, 0.32, HALF_LEN - 0.5),
    box(1.9, 0.2, 0.12, 0, 0.32, -HALF_LEN + 0.5),
  ]);
}

function buildBogie(): THREE.BufferGeometry {
  const parts = [
    box(0.16, 0.24, 2.5, 0.86, 0.42, 0),
    box(0.16, 0.24, 2.5, -0.86, 0.42, 0),
    box(1.6, 0.2, 0.5, 0, 0.44, 0),
  ];
  for (const z of [-0.9, 0.9]) {
    const axle = new THREE.CylinderGeometry(0.07, 0.07, 1.6, 8);
    axle.rotateZ(Math.PI / 2);
    axle.translate(0, 0.33, z);
    parts.push(axle);
    for (const x of [-0.72, 0.72]) {
      const wheel = new THREE.CylinderGeometry(0.33, 0.33, 0.12, 24);
      wheel.rotateZ(Math.PI / 2);
      wheel.translate(x, 0.33, z);
      parts.push(wheel);
      parts.push(box(0.2, 0.26, 0.3, x > 0 ? 0.94 : -0.94, 0.36, z));
    }
  }
  return merge(parts);
}

function buildRoofGear(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (const z of [-5.4, 5.0]) {
    parts.push(box(1.7, 0.26, 3.1, 0, 3.6, z));
    for (let k = 0; k < 6; k++) parts.push(box(1.74, 0.03, 0.08, 0, 3.52 + (k % 3) * 0.07, z - 1.3 + Math.floor(k / 3) * 2.6));
    for (const dz of [-0.75, 0.75]) {
      const fan = new THREE.CylinderGeometry(0.42, 0.42, 0.05, 18);
      fan.translate(0, 3.75, z + dz);
      parts.push(fan);
    }
  }
  parts.push(box(0.9, 0.2, 1.5, 0, 3.56, 1.7));
  return merge(parts);
}

function buildPantograph(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [box(1.1, 0.1, 1.5, 0, 3.6, -1.9)];
  const rod = (y0: number, z0: number, y1: number, z1: number, x0: number, x1: number, r: number) => {
    const a = new THREE.Vector3(x0, y0, z0);
    const b = new THREE.Vector3(x1, y1, z1);
    const g = new THREE.CylinderGeometry(r, r, a.distanceTo(b), 6);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
    g.applyQuaternion(q);
    g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    parts.push(g);
  };
  // Single-arm pantograph reaching the contact wire at 5.2 m
  rod(3.66, -2.5, 4.42, -1.35, 0, 0, 0.045);
  rod(3.66, -2.2, 4.3, -1.3, 0.12, 0.12, 0.02);
  rod(4.42, -1.35, 5.12, -2.35, -0.1, -0.42, 0.028);
  rod(4.42, -1.35, 5.12, -2.35, 0.1, 0.42, 0.028);
  parts.push(box(1.55, 0.04, 0.07, 0, 5.16, -2.24), box(1.55, 0.04, 0.07, 0, 5.16, -2.5));
  return merge(parts);
}

export function createCarBodyGeometry(): CarBodyGeometry {
  return {
    shell: buildShell(),
    face: buildFace(),
    under: buildUnder(),
    bogie: buildBogie(),
    roofGear: buildRoofGear(),
    pantograph: buildPantograph(),
    doorLeaf: new THREE.BoxGeometry(0.045, 2.08, 0.66),
  };
}

export function disposeCarBodyGeometry(g: CarBodyGeometry): void {
  for (const geo of Object.values(g) as THREE.BufferGeometry[]) geo.dispose();
}

export interface LiverySheets {
  color: THREE.CanvasTexture;
  light: THREE.CanvasTexture;
  gloss: THREE.CanvasTexture;
  face: THREE.CanvasTexture;
  faceGloss: THREE.CanvasTexture;
  door: THREE.CanvasTexture;
  doorLight: THREE.CanvasTexture;
}

function canvas2d(w: number, h: number): CanvasRenderingContext2D {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c.getContext('2d')!;
}

function toTexture(ctx: CanvasRenderingContext2D, srgb: boolean): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(ctx.canvas);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = 8;
  return t;
}

const GREEN = '#0a9a52';
const PURPLE = '#5f2a80';
const BODY = '#eceeed';
const GLASS_GLOSS = 'rgb(0,26,120)';
const PAINT_GLOSS = 'rgb(0,88,18)';

/** Seats, handrails and ceiling lights glimpsed through a window. */
function paintInterior(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, lit: boolean): void {
  const g = ctx.createLinearGradient(0, y, 0, y + h);
  if (lit) {
    g.addColorStop(0, '#fffaf0');
    g.addColorStop(0.3, '#d9d3c4');
    g.addColorStop(1, '#6d675c');
  } else {
    g.addColorStop(0, '#46525b');
    g.addColorStop(0.35, '#26303a');
    g.addColorStop(1, '#11171d');
  }
  ctx.fillStyle = g;
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = lit ? 'rgba(20,26,34,0.8)' : 'rgba(8,11,15,0.8)';
  for (let sx = x + 8; sx < x + w - 24; sx += 46) {
    ctx.beginPath();
    ctx.roundRect(sx, y + h * 0.62, 28, h * 0.42, 8);
    ctx.fill();
  }
  ctx.fillStyle = lit ? 'rgba(230,190,60,0.9)' : 'rgba(190,150,50,0.5)';
  ctx.fillRect(x + w * 0.5, y, 3, h);
}

export function createLiverySheets(): LiverySheets {
  const W = 2048;
  const H = 512; // one side
  const color = canvas2d(W, H * 2);
  const light = canvas2d(W, H * 2);
  const gloss = canvas2d(W, H * 2);
  light.fillStyle = '#000';
  light.fillRect(0, 0, W, H * 2);
  gloss.fillStyle = PAINT_GLOSS;
  gloss.fillRect(0, 0, W, H * 2);

  // Body heights to canvas rows: y = 0.58 m at the bottom, 3.3 m at the top
  const row = (y: number) => H - ((y - BODY_BOTTOM) / (3.3 - BODY_BOTTOM)) * H;
  const px = W / CAR_LEN;

  for (const side of [0, 1]) {
    const isLeft = side === 0;
    const oy = side * H;
    const at = (z: number) => ((isLeft ? HALF_LEN - z : z + HALF_LEN) / CAR_LEN) * W;
    color.save();
    color.beginPath();
    color.rect(0, oy, W, H);
    color.clip();
    color.translate(0, oy);
    light.save();
    light.translate(0, oy);
    gloss.save();
    gloss.translate(0, oy);

    color.fillStyle = BODY;
    color.fillRect(0, 0, W, H);
    color.fillStyle = '#b9bec2';
    color.fillRect(0, 0, W, row(3.04));
    gloss.fillStyle = 'rgb(0,150,30)';
    gloss.fillRect(0, 0, W, row(3.04));

    // Skirt and the two swept colour bands
    color.fillStyle = PURPLE;
    color.fillRect(0, row(1.02), W, H);
    color.fillStyle = GREEN;
    color.beginPath();
    color.moveTo(0, row(1.3));
    color.bezierCurveTo(W * 0.3, row(1.14), W * 0.62, row(1.36), W, row(1.2));
    color.lineTo(W, row(1.0));
    color.lineTo(0, row(1.0));
    color.fill();
    color.strokeStyle = '#e9bf2f';
    color.lineWidth = 6;
    color.beginPath();
    color.moveTo(0, row(1.34));
    color.bezierCurveTo(W * 0.3, row(1.18), W * 0.62, row(1.4), W, row(1.24));
    color.stroke();

    // Panel joints
    color.fillStyle = 'rgba(70,76,82,0.35)';
    for (let x = 0; x < W; x += W / 12) color.fillRect(x, row(3.02), 2, H);

    // One long dark window band, broken by the doors on the platform side
    const y0 = row(2.72);
    const h = row(1.72) - y0;
    const bandStart = at(isLeft ? 8.35 : -9.2);
    const bandEnd = at(isLeft ? -9.2 : 8.35);
    color.fillStyle = '#161b20';
    color.beginPath();
    color.roundRect(bandStart, y0 - 9, bandEnd - bandStart, h + 18, 16);
    color.fill();
    gloss.fillStyle = GLASS_GLOSS;
    gloss.fillRect(bandStart, y0 - 9, bandEnd - bandStart, h + 18);
    // Cab side window
    const cabX = Math.min(at(8.75), at(9.45));
    color.fillStyle = '#161b20';
    color.beginPath();
    color.roundRect(cabX, y0 - 4, 0.7 * px, h + 6, 10);
    color.fill();
    gloss.fillRect(cabX, y0 - 4, 0.7 * px, h + 6);

    const isDoor = (z: number) => isLeft && DOOR_CENTRES_Z.some((d) => Math.abs(d - z) < 1.55);
    for (let z = -8.6; z < 8.2; z += 1.46) {
      if (isDoor(z)) continue;
      const w = 1.3 * px;
      const x = at(z) - w / 2;
      paintInterior(color, x, y0, w, h, false);
      paintInterior(light, x, y0, w, h, true);
      // Reflection streak
      color.fillStyle = 'rgba(190,212,226,0.1)';
      color.beginPath();
      color.moveTo(x + w * 0.15, y0);
      color.lineTo(x + w * 0.5, y0);
      color.lineTo(x + w * 0.26, y0 + h);
      color.lineTo(x, y0 + h);
      color.fill();
    }

    if (isLeft) {
      // Dark doorways behind the sliding leaves
      for (const dz of DOOR_CENTRES_Z) {
        const w = 1.34 * px;
        const x = at(dz) - w / 2;
        const top = row(2.92);
        paintInterior(color, x, top, w, row(0.92) - top, true);
        color.fillStyle = 'rgba(10,12,14,0.35)';
        color.fillRect(x, top, w, row(0.92) - top);
        paintInterior(light, x, top, w, row(0.92) - top, true);
        color.strokeStyle = '#4b5258';
        color.lineWidth = 5;
        color.strokeRect(x - 3, top - 3, w + 6, row(0.92) - top + 6);
      }
    }

    color.fillStyle = '#3a4046';
    color.font = '700 21px "Helvetica Neue", Arial, sans-serif';
    color.fillText('1131', isLeft ? W - 160 : 120, row(1.5));
    // Road dirt towards the bottom
    const dirt = color.createLinearGradient(0, row(1.3), 0, H);
    dirt.addColorStop(0, 'rgba(70,60,46,0)');
    dirt.addColorStop(1, 'rgba(70,60,46,0.34)');
    color.fillStyle = dirt;
    color.fillRect(0, row(1.3), W, H);
    color.restore();
    light.restore();
    gloss.restore();
  }

  const F = 512;
  const face = canvas2d(F, F);
  const faceGloss = canvas2d(F, F);
  const fy = (y: number) => F - ((y - BODY_BOTTOM) / (BODY_TOP - BODY_BOTTOM)) * F;
  face.fillStyle = BODY;
  face.fillRect(0, 0, F, F);
  faceGloss.fillStyle = PAINT_GLOSS;
  faceGloss.fillRect(0, 0, F, F);
  face.fillStyle = PURPLE;
  face.fillRect(0, fy(1.0), F, F);
  face.fillStyle = GREEN;
  face.fillRect(0, fy(1.28), F, fy(1.0) - fy(1.28));
  face.fillStyle = '#e9bf2f';
  face.fillRect(0, fy(1.32), F, 6);
  // Black mask joining windscreen and destination sign
  face.fillStyle = '#0c0f12';
  face.beginPath();
  face.roundRect(48, fy(3.36), F - 96, fy(1.62) - fy(3.36), 30);
  face.fill();
  faceGloss.fillStyle = GLASS_GLOSS;
  faceGloss.beginPath();
  faceGloss.roundRect(48, fy(3.36), F - 96, fy(1.62) - fy(3.36), 30);
  faceGloss.fill();
  const ws = face.createLinearGradient(0, fy(2.9), 0, fy(1.7));
  ws.addColorStop(0, '#33414b');
  ws.addColorStop(1, '#171e24');
  face.fillStyle = ws;
  face.beginPath();
  face.roundRect(62, fy(2.92), F - 124, fy(1.7) - fy(2.92), 18);
  face.fill();
  face.strokeStyle = '#0a0c0e';
  face.lineWidth = 7;
  face.beginPath();
  face.moveTo(F * 0.5, fy(1.72));
  face.lineTo(F * 0.36, fy(2.6));
  face.stroke();
  // Lamp housings
  for (const cx of [104, F - 104]) {
    face.fillStyle = '#15191d';
    face.beginPath();
    face.roundRect(cx - 52, fy(1.53), 104, 34, 15);
    face.fill();
  }

  const door = canvas2d(128, 384);
  const doorLight = canvas2d(128, 384);
  doorLight.fillStyle = '#000';
  doorLight.fillRect(0, 0, 128, 384);
  door.fillStyle = '#dfe2e2';
  door.fillRect(0, 0, 128, 384);
  door.fillStyle = GREEN;
  door.fillRect(0, 306, 128, 34);
  door.fillStyle = PURPLE;
  door.fillRect(0, 340, 128, 44);
  door.fillStyle = '#12171b';
  door.beginPath();
  door.roundRect(18, 26, 92, 212, 14);
  door.fill();
  paintInterior(door, 24, 32, 80, 200, false);
  paintInterior(doorLight, 24, 32, 80, 200, true);
  door.fillStyle = '#3b4147';
  door.fillRect(0, 0, 4, 384);
  door.fillRect(124, 0, 4, 384);

  return {
    color: toTexture(color, true),
    light: toTexture(light, true),
    gloss: toTexture(gloss, false),
    face: toTexture(face, true),
    faceGloss: toTexture(faceGloss, false),
    door: toTexture(door, true),
    doorLight: toTexture(doorLight, true),
  };
}

export interface CarMaterials {
  shell: THREE.MeshStandardMaterial;
  face: THREE.MeshStandardMaterial;
  door: THREE.MeshStandardMaterial;
  dark: THREE.MeshStandardMaterial;
  roof: THREE.MeshStandardMaterial;
}

export function createCarMaterials(sheets: LiverySheets): CarMaterials {
  const lit = { emissive: 0xffffff, emissiveIntensity: 0 };
  return {
    shell: new THREE.MeshStandardMaterial({
      map: sheets.color, emissiveMap: sheets.light, roughnessMap: sheets.gloss, metalnessMap: sheets.gloss,
      roughness: 1, metalness: 1, ...lit,
    }),
    face: new THREE.MeshStandardMaterial({
      map: sheets.face, roughnessMap: sheets.faceGloss, metalnessMap: sheets.faceGloss, roughness: 1, metalness: 1,
    }),
    door: new THREE.MeshStandardMaterial({ map: sheets.door, emissiveMap: sheets.doorLight, roughness: 0.3, metalness: 0.15, ...lit }),
    dark: new THREE.MeshStandardMaterial({ color: 0x23262a, roughness: 0.75, metalness: 0.35 }),
    roof: new THREE.MeshStandardMaterial({ color: 0xb4b9bd, roughness: 0.6, metalness: 0.15 }),
  };
}

const LED_W = 512;
const LED_H = 96;

/** Amber dot-matrix destination sign. */
export class DestinationSign {
  public readonly texture: THREE.CanvasTexture;
  private readonly ctx = canvas2d(LED_W, LED_H);

  constructor() {
    this.texture = toTexture(this.ctx, true);
    this.show('', '', '');
  }

  public show(route: string, zh: string, en: string): void {
    drawLedSign(this.ctx, LED_W, LED_H, route, zh, en);
    this.texture.needsUpdate = true;
  }
}

/** Draws text small, then enlarges each pixel into one round lamp. */
export function drawLedSign(
  ctx: CanvasRenderingContext2D, w: number, h: number, route: string, zh: string, en: string, pitch = 4,
): void {
  const cols = Math.floor(w / pitch);
  const rows = Math.floor(h / pitch);
  const small = canvas2d(cols, rows);
  small.fillStyle = '#000';
  small.fillRect(0, 0, cols, rows);
  small.fillStyle = '#fff';
  small.textBaseline = 'middle';
  small.font = `800 ${Math.round(rows * 0.92)}px "Helvetica Neue", Arial, sans-serif`;
  small.fillText(route, 1, rows * 0.55);
  const left = Math.max(cols * 0.36, small.measureText(route).width + 5);
  small.font = `700 ${Math.round(rows * 0.62)}px "PingFang HK", "Noto Sans TC", sans-serif`;
  small.fillText(zh, left, rows * 0.36, cols - left - 1);
  small.font = `600 ${Math.max(7, Math.round(rows * 0.33))}px "Helvetica Neue", Arial, sans-serif`;
  small.fillText(en, left, rows * 0.84, cols - left - 1);
  const data = small.getImageData(0, 0, cols, rows).data;

  ctx.fillStyle = '#070605';
  ctx.fillRect(0, 0, w, h);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const v = data[(r * cols + c) * 4] / 255;
      ctx.fillStyle = v > 0.36 ? `rgba(255,${150 + v * 40},${38 + v * 30},${0.55 + v * 0.45})` : 'rgba(80,52,20,0.28)';
      ctx.beginPath();
      ctx.arc((c + 0.5) * pitch, (r + 0.5) * pitch, pitch * 0.4, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}
