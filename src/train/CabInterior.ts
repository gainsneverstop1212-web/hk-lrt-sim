import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import {
  dialAngle, DISPLAY_H, DISPLAY_W, drawInfoDisplay, drawSpeedometer, type DriveState,
} from '../ui/instruments';
import { NOTCH_EB_INDEX, NOTCH_LABELS, NOTCH_NEUTRAL_INDEX } from './LRVPhysics';

export type CabControl = 'controller' | 'doorOpen' | 'doorClose' | 'bell' | 'headlight' | 'announce' | 'wiper' | 'emergency';

/** Driver's eye in car coordinates (+Z forward, +X left, Y above the rail). */
export const CAB_EYE = new THREE.Vector3(0.02, 2.2, 8.46);
/** Looking slightly down, so the desk and the track are both in view. */
export const CAB_PITCH = -0.125;

const PANEL_DIST = 0.82;
const PANEL_DROP = 0.455; // radians below the horizon
const LEVER_LEN = 0.125;
const LEVER_SWING = 0.62;

interface PushButton {
  id: CabControl;
  cap: THREE.Mesh;
  mat: THREE.MeshStandardMaterial;
  restZ: number;
  pressed: number;
}

const notchAngle = (idx: number) => ((idx - 4.5) / 4.5) * LEVER_SWING;

function canvasTexture(w: number, h: number, draw: (ctx: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d')!);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** Fine moulded-plastic grain. */
function createGrain(): THREE.CanvasTexture {
  const t = canvasTexture(256, 256, (ctx) => {
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 9000; i++) {
      const v = Math.random() > 0.5 ? 150 : 105;
      ctx.fillStyle = `rgba(${v},${v},${v},0.5)`;
      ctx.fillRect(Math.random() * 256, Math.random() * 256, 1.6, 1.6);
    }
  });
  t.colorSpace = THREE.NoColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(5, 5);
  return t;
}

const RAIN_FRAGMENT = /* glsl */ `
  varying vec2 vUv;
  uniform float uTime;
  uniform float uWiper;
  uniform float uAmount;
  uniform vec3 uTint;
  float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  vec3 drops(vec2 uv, float scale, float speed, float wet) {
    vec2 g = uv * vec2(scale * 2.1, scale);
    float colId = floor(g.x);
    g.y += uTime * speed * (0.4 + hash(vec2(colId, 1.0)));
    vec2 id = floor(g);
    vec2 f = fract(g) - 0.5;
    float h = hash(id);
    vec2 off = vec2(hash(id + 3.1) - 0.5, hash(id + 7.7) - 0.5) * 0.5;
    vec2 d = (f - off) * vec2(1.0, 0.72);
    float r = 0.09 + 0.17 * hash(id + 5.5);
    float m = smoothstep(r, r * 0.55, length(d)) * step(1.0 - 0.75 * wet, h);
    return vec3(d / r, m);
  }
  void main() {
    // Seconds since the blade last passed this point
    vec2 q = (vUv - vec2(0.5, -0.04)) * vec2(2.3, 1.16);
    float ang = atan(q.x, q.y);
    float reach = step(length(q), 1.02) * step(abs(ang), 0.97) * uWiper;
    float a = asin(clamp(ang / 0.98, -1.0, 1.0));
    float p = uTime * 3.6;
    float age = min(mod(p - a, 6.2832), mod(p - 3.14159 + a, 6.2832)) / 3.6;
    float wet = uAmount * mix(1.0, smoothstep(0.05, 1.9, age), reach);
    vec3 d1 = drops(vUv, 17.0, 0.1, wet);
    vec3 d2 = drops(vUv + 0.31, 34.0, 0.02, wet);
    vec3 d = d1.z > d2.z ? d1 : d2;
    // Each drop shows the sky upside down: bright below, dark rim above
    float shine = smoothstep(0.7, -0.6, d.y) ;
    vec3 col = mix(uTint * 0.35, uTint * 1.25, shine);
    float alpha = d.z * 0.6 + wet * 0.07;
    gl_FragColor = vec4(col, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/** The driving cab: desk, working controls, windscreen, and the paper duty card. */
export class CabInterior {
  public readonly group = new THREE.Group();
  /** Meshes that can be clicked; userData.control names the control. */
  public readonly pickTargets: THREE.Mesh[] = [];

  private readonly geos: THREE.BufferGeometry[] = [];
  private readonly mats: THREE.Material[] = [];
  private readonly texs: THREE.Texture[] = [];
  private readonly buttons: PushButton[] = [];
  private readonly plastic: THREE.MeshStandardMaterial;
  private readonly trim: THREE.MeshStandardMaterial;
  private readonly metal: THREE.MeshStandardMaterial;

  private readonly lever = new THREE.Group();
  private readonly needle = new THREE.Group();
  private readonly wiper = new THREE.Group();
  private readonly rainMat: THREE.ShaderMaterial;
  private readonly rainGlass: THREE.Mesh;
  private readonly deskLamp: THREE.PointLight;
  private readonly labelMats: THREE.MeshStandardMaterial[] = [];
  private emergencyCap!: THREE.Mesh;

  private readonly dialCtx: CanvasRenderingContext2D;
  private readonly dialTex: THREE.CanvasTexture;
  private readonly displayCtx: CanvasRenderingContext2D;
  private readonly displayTex: THREE.CanvasTexture;
  private readonly cardCtx: CanvasRenderingContext2D;
  private readonly cardTex: THREE.CanvasTexture;
  private dialKey = '';
  private displayTimer = 0;
  private shownSpeed = 0;
  private wiperAngle = -1.45;

  constructor() {
    this.group.name = 'CabInterior';
    const grain = this.keepTex(createGrain());
    const plastic = (color: number, roughness: number) =>
      this.keepMat(new THREE.MeshStandardMaterial({ color, roughness, metalness: 0.0, bumpMap: grain, bumpScale: 0.25, envMapIntensity: 0.45 }));
    this.plastic = plastic(0x34373a, 0.78);
    this.trim = plastic(0x16181a, 0.6);
    this.metal = this.keepMat(new THREE.MeshStandardMaterial({ color: 0xaeb3b6, roughness: 0.32, metalness: 0.85, envMapIntensity: 0.7 }));

    const canvas = (w: number, h: number) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 8;
      return [c.getContext('2d')!, this.keepTex(t)] as const;
    };
    [this.dialCtx, this.dialTex] = canvas(512, 512);
    [this.displayCtx, this.displayTex] = canvas(DISPLAY_W, DISPLAY_H);
    [this.cardCtx, this.cardTex] = canvas(384, 540);

    this.rainMat = this.keepMat(
      new THREE.ShaderMaterial({
        vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: RAIN_FRAGMENT,
        transparent: true,
        depthWrite: false,
        uniforms: {
          uTime: { value: 0 }, uWiper: { value: 0 }, uAmount: { value: 1 }, uTint: { value: new THREE.Color(0.7, 0.75, 0.8) },
        },
      }),
    );
    this.rainGlass = new THREE.Mesh();
    this.deskLamp = new THREE.PointLight(0xffe2b8, 0, 2.4, 1.6);
    this.deskLamp.position.set(0, 2.62, 9.0);
    this.group.add(this.deskLamp);

    this.buildFrame();
    this.buildDesk();
  }

  private keepMat<T extends THREE.Material>(m: T): T {
    this.mats.push(m);
    return m;
  }

  private keepTex<T extends THREE.Texture>(t: T): T {
    this.texs.push(t);
    return t;
  }

  private mesh(geo: THREE.BufferGeometry, mat: THREE.Material, parent: THREE.Object3D, x: number, y: number, z: number): THREE.Mesh {
    this.geos.push(geo);
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.receiveShadow = true;
    parent.add(m);
    return m;
  }

  /** Windscreen surround, pillars, blind, side windows, wiper and duty card. */
  private buildFrame(): void {
    const g = this.group;
    for (const side of [-1, 1]) {
      const pillar = this.mesh(new RoundedBoxGeometry(0.17, 1.75, 0.2, 3, 0.05), this.plastic, g, side * 1.2, 2.35, 9.72);
      pillar.rotation.x = -0.2;
      pillar.rotation.y = side * 0.35;
      // Lower side wall, window rail and rear pillar
      this.mesh(new THREE.BoxGeometry(0.07, 0.95, 1.9), this.plastic, g, side * 1.27, 1.32, 8.9);
      this.mesh(new RoundedBoxGeometry(0.12, 0.07, 1.6, 2, 0.02), this.trim, g, side * 1.24, 1.82, 8.95);
      this.mesh(new THREE.BoxGeometry(0.08, 0.3, 1.9), this.plastic, g, side * 1.26, 2.9, 8.9);
      this.mesh(new RoundedBoxGeometry(0.12, 1.5, 0.22, 2, 0.03), this.plastic, g, side * 1.25, 2.3, 8.55);
    }
    this.mesh(new RoundedBoxGeometry(2.6, 0.34, 0.4, 3, 0.06), this.plastic, g, 0, 2.93, 9.5);
    this.mesh(new THREE.BoxGeometry(2.6, 0.05, 2.2), this.plastic, g, 0, 3.05, 8.6);
    // Roller blind, pulled down a little
    const blind = this.mesh(new THREE.BoxGeometry(1.9, 0.1, 0.012), this.trim, g, 0, 2.735, 9.58);
    blind.rotation.x = -0.2;
    const bar = this.mesh(new THREE.CylinderGeometry(0.011, 0.011, 1.92, 10), this.metal, g, 0, 2.685, 9.575);
    bar.rotation.z = Math.PI / 2;

    // Glass and wiper share one tilted frame: x = driver's right, y = up the glass
    const glass = new THREE.Group();
    glass.rotation.order = 'YXZ';
    glass.rotation.set(0.2, Math.PI, 0);
    glass.position.set(0, 1.72, 9.98);
    g.add(glass);
    this.rainGlass.geometry = new THREE.PlaneGeometry(2.3, 1.16);
    this.geos.push(this.rainGlass.geometry);
    this.rainGlass.material = this.rainMat;
    this.rainGlass.position.set(0, 0.58, 0);
    this.rainGlass.renderOrder = 5;
    this.rainGlass.visible = false;
    glass.add(this.rainGlass);

    this.wiper.position.set(0, -0.04, -0.035);
    glass.add(this.wiper);
    this.mesh(new THREE.BoxGeometry(0.016, 0.62, 0.012), this.trim, this.wiper, 0, 0.31, -0.01);
    this.mesh(new THREE.BoxGeometry(0.02, 0.72, 0.014), this.trim, this.wiper, 0, 0.62, 0.008);

    // Duty card clipped beside the left pillar
    const cardMat = this.keepMat(new THREE.MeshStandardMaterial({ map: this.cardTex, roughness: 0.92, envMapIntensity: 0.5 }));
    const card = this.mesh(new THREE.PlaneGeometry(0.17, 0.239), cardMat, g, 0.885, 2.2, 9.5);
    card.lookAt(CAB_EYE);
    const clip = this.mesh(new RoundedBoxGeometry(0.06, 0.018, 0.014, 2, 0.004), this.metal, card, 0, 0.118, 0.004);
    clip.castShadow = false;
  }

  private buildDesk(): void {
    const g = this.group;
    const panel = new THREE.Group();
    panel.position.set(
      CAB_EYE.x,
      CAB_EYE.y - Math.sin(PANEL_DROP) * PANEL_DIST,
      CAB_EYE.z + Math.cos(PANEL_DROP) * PANEL_DIST,
    );
    panel.lookAt(CAB_EYE);
    g.add(panel);

    // Panel body, cowl over the instruments, shelf up to the glass, knee board
    this.mesh(new RoundedBoxGeometry(2.36, 0.36, 0.1, 4, 0.03), this.plastic, panel, 0, -0.012, -0.052);
    this.mesh(new RoundedBoxGeometry(0.76, 0.03, 0.12, 4, 0.014), this.trim, panel, -0.055, 0.156, 0.03);
    const shelf = this.mesh(new THREE.BoxGeometry(2.42, 0.05, 0.74), this.trim, g, 0, 1.878, 9.67);
    shelf.rotation.x = 0.24;
    this.mesh(new THREE.BoxGeometry(2.4, 0.9, 0.1), this.plastic, g, 0, 1.2, 9.3);

    this.buildDial(panel, -0.228, 0.002);
    this.buildDisplay(panel, 0.105, 0.002);
    this.buildController(panel, -0.535, 0);

    this.addButton(panel, 'doorOpen', '開門', 0x2fb768, -0.402, 0.078);
    this.addButton(panel, 'doorClose', '關門', 0xf0a020, -0.402, -0.052);
    this.addButton(panel, 'bell', '響鈴', 0xe9ecee, 0.395, 0.078);
    this.addButton(panel, 'headlight', '車頭燈', 0x5aa9f0, 0.478, 0.078);
    this.addButton(panel, 'announce', '廣播', 0xe9ecee, 0.395, -0.052);
    this.addButton(panel, 'wiper', '水撥', 0x5aa9f0, 0.478, -0.052);
    this.buildEmergency(panel, 0.61, 0.012);

    // Radio handset and speaker on the far right, ventilator on the far left
    const radio = this.mesh(new RoundedBoxGeometry(0.17, 0.2, 0.05, 3, 0.012), this.trim, panel, 0.83, 0.02, 0.02);
    for (let i = 0; i < 6; i++) this.mesh(new THREE.BoxGeometry(0.11, 0.005, 0.006), this.metal, radio, 0, 0.065 - i * 0.014, 0.026);
    this.mesh(new RoundedBoxGeometry(0.045, 0.16, 0.04, 3, 0.015), this.plastic, radio, 0.02, -0.02, 0.045);
    for (let i = 0; i < 7; i++) this.mesh(new THREE.BoxGeometry(0.2, 0.007, 0.02), this.trim, panel, -0.85, 0.07 - i * 0.022, 0.002);
  }

  private buildDial(panel: THREE.Group, x: number, y: number): void {
    const R = 0.113;
    const face = this.keepMat(
      new THREE.MeshStandardMaterial({ map: this.dialTex, emissive: 0xffffff, emissiveMap: this.dialTex, emissiveIntensity: 0.42, roughness: 0.6, envMapIntensity: 0.3 }),
    );
    this.mesh(new THREE.CircleGeometry(R, 64), face, panel, x, y, 0.004);
    this.mesh(new THREE.TorusGeometry(R + 0.004, 0.0075, 12, 64), this.metal, panel, x, y, 0.006);

    this.needle.position.set(x, y, 0.012);
    panel.add(this.needle);
    const needleMat = this.keepMat(new THREE.MeshStandardMaterial({ color: 0xff5a1f, emissive: 0xff4a10, emissiveIntensity: 0.7, roughness: 0.5 }));
    const blade = this.mesh(new THREE.BoxGeometry(R * 0.92, 0.0036, 0.002), needleMat, this.needle, R * 0.32, 0, 0);
    blade.castShadow = true;
    const hub = this.mesh(new THREE.CylinderGeometry(0.011, 0.012, 0.008, 24), this.trim, this.needle, 0, 0, 0.002);
    hub.rotation.x = Math.PI / 2;
  }

  private buildDisplay(panel: THREE.Group, x: number, y: number): void {
    const w = 0.372;
    const h = (w * DISPLAY_H) / DISPLAY_W;
    this.mesh(new RoundedBoxGeometry(w + 0.026, h + 0.026, 0.02, 4, 0.008), this.trim, panel, x, y, -0.002);
    const mat = this.keepMat(new THREE.MeshBasicMaterial({ map: this.displayTex, toneMapped: false }));
    this.mesh(new THREE.PlaneGeometry(w, h), mat, panel, x, y, 0.0085);
  }

  /** Text engraved on the panel. It glows faintly at night. */
  private label(parent: THREE.Object3D, text: string, w: number, h: number, x: number, y: number, z: number): void {
    const tex = this.keepTex(
      canvasTexture(Math.round((w / h) * 64), 64, (ctx) => {
        ctx.font = '600 44px "PingFang HK", "Noto Sans TC", sans-serif';
        ctx.fillStyle = '#fff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, ctx.canvas.width / 2, 34, ctx.canvas.width - 4);
      }),
    );
    const mat = this.keepMat(
      new THREE.MeshStandardMaterial({ color: 0xd9dee0, alphaMap: null, map: tex, transparent: true, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.25, roughness: 0.8, depthWrite: false }),
    );
    this.labelMats.push(mat);
    this.mesh(new THREE.PlaneGeometry(w, h), mat, parent, x, y, z);
  }

  private buildController(panel: THREE.Group, x: number, y: number): void {
    this.mesh(new RoundedBoxGeometry(0.17, 0.3, 0.012, 4, 0.006), this.trim, panel, x - 0.005, y, 0.002);
    this.mesh(new THREE.BoxGeometry(0.024, 0.19, 0.004), this.keepMat(new THREE.MeshBasicMaterial({ color: 0x020202 })), panel, x, y, 0.009);

    const scale = this.keepTex(
      canvasTexture(128, 512, (ctx) => {
        const at = (i: number) => 256 - (Math.sin(notchAngle(i)) * LEVER_LEN * 512) / 0.27;
        ctx.textBaseline = 'middle';
        NOTCH_LABELS.forEach((l, i) => {
          ctx.fillStyle = i === 0 ? '#ff5b4f' : i < NOTCH_NEUTRAL_INDEX ? '#f6b545' : i === NOTCH_NEUTRAL_INDEX ? '#ffffff' : '#5bd58c';
          ctx.fillRect(4, at(i) - 2.5, i === NOTCH_NEUTRAL_INDEX || i === 0 ? 30 : 18, 5);
          ctx.font = '700 31px "Helvetica Neue", Arial, sans-serif';
          ctx.fillText(l, 42, at(i) + 1);
        });
      }),
    );
    const scaleMat = this.keepMat(new THREE.MeshBasicMaterial({ map: scale, transparent: true, depthWrite: false }));
    this.mesh(new THREE.PlaneGeometry(0.0675, 0.27), scaleMat, panel, x + 0.052, y, 0.0092);

    this.lever.position.set(x, y, 0.004);
    panel.add(this.lever);
    const stem = this.mesh(new THREE.CylinderGeometry(0.0085, 0.011, LEVER_LEN, 16), this.metal, this.lever, 0, 0, LEVER_LEN / 2);
    stem.rotation.x = Math.PI / 2;
    const grip = this.mesh(new THREE.CapsuleGeometry(0.0185, 0.074, 8, 20), this.trim, this.lever, 0, 0, LEVER_LEN);
    grip.rotation.z = Math.PI / 2;
    grip.castShadow = true;
    const deadman = this.mesh(
      new RoundedBoxGeometry(0.05, 0.012, 0.018, 3, 0.005),
      this.keepMat(new THREE.MeshStandardMaterial({ color: 0xc92a22, roughness: 0.45, envMapIntensity: 0.5 })),
      this.lever, 0, 0.002, LEVER_LEN + 0.017,
    );
    // Generous invisible target around the handle
    const hit = this.mesh(new THREE.BoxGeometry(0.17, 0.085, 0.11), this.keepMat(new THREE.MeshBasicMaterial({ visible: false })), this.lever, 0, 0, LEVER_LEN);
    for (const m of [grip, deadman, hit]) this.makePickable(m, 'controller');
  }

  private makePickable(m: THREE.Mesh, id: CabControl): void {
    m.userData.control = id;
    this.pickTargets.push(m);
  }

  private addButton(panel: THREE.Group, id: CabControl, text: string, color: number, x: number, y: number): void {
    const s = 0.05;
    this.mesh(new RoundedBoxGeometry(s + 0.014, s + 0.014, 0.014, 3, 0.006), this.metal, panel, x, y, 0.002);
    const mat = this.keepMat(
      new THREE.MeshStandardMaterial({ color: new THREE.Color(color).multiplyScalar(0.55), emissive: color, emissiveIntensity: 0, roughness: 0.38, envMapIntensity: 0.6 }),
    );
    const cap = this.mesh(new RoundedBoxGeometry(s, s, 0.02, 4, 0.007), mat, panel, x, y, 0.014);
    this.makePickable(cap, id);
    this.buttons.push({ id, cap, mat, restZ: 0.014, pressed: 0 });
    this.label(panel, text, 0.075, 0.0225, x, y - s / 2 - 0.0225, 0.0012);
  }

  private buildEmergency(panel: THREE.Group, x: number, y: number): void {
    const yellow = this.keepMat(new THREE.MeshStandardMaterial({ color: 0xd9a90c, roughness: 0.6, envMapIntensity: 0.5 }));
    const red = this.keepMat(new THREE.MeshStandardMaterial({ color: 0xc31d16, roughness: 0.34, envMapIntensity: 0.6 }));
    const plate = this.mesh(new THREE.CylinderGeometry(0.056, 0.056, 0.01, 40), yellow, panel, x, y, 0.004);
    plate.rotation.x = Math.PI / 2;
    const neck = this.mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.036, 24), this.metal, panel, x, y, 0.022);
    neck.rotation.x = Math.PI / 2;
    const dome = new THREE.SphereGeometry(0.04, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2);
    dome.scale(1, 0.55, 1);
    dome.rotateX(Math.PI / 2);
    this.emergencyCap = this.mesh(dome, red, panel, x, y, 0.036);
    this.emergencyCap.castShadow = true;
    this.makePickable(this.emergencyCap, 'emergency');
    this.makePickable(plate, 'emergency');
    this.label(panel, '緊急制動', 0.1, 0.0225, x, y - 0.078, 0.0012);
  }

  public press(id: CabControl): void {
    const b = this.buttons.find((q) => q.id === id);
    if (b) b.pressed = 1;
  }

  /** Paper card with the duty for this trip. */
  public setDuty(route: string, from: string, to: string, stops: string[], consist: string): void {
    const ctx = this.cardCtx;
    const { width: w, height: h } = ctx.canvas;
    ctx.fillStyle = '#efe9da';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#23262a';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = '800 70px "Helvetica Neue", Arial, sans-serif';
    ctx.fillText(route, 24, 62);
    ctx.textAlign = 'right';
    ctx.font = '600 27px "PingFang HK", "Noto Sans TC", sans-serif';
    ctx.fillText('行車指引', w - 24, 44);
    ctx.fillText(consist, w - 24, 80);
    ctx.fillRect(24, 110, w - 48, 3);
    ctx.textAlign = 'left';
    ctx.font = '700 33px "PingFang HK", "Noto Sans TC", sans-serif';
    ctx.fillText(`${from} → ${to}`, 24, 144, w - 48);
    const rows = Math.ceil(stops.length / 2);
    const step = Math.min(34, (h - 196) / rows);
    ctx.font = `500 ${Math.min(26, step * 0.82)}px "PingFang HK", "Noto Sans TC", sans-serif`;
    stops.forEach((s, i) => {
      const col = Math.floor(i / rows);
      ctx.fillText(`${i + 1}  ${s}`, 24 + col * (w / 2 - 10), 192 + (i % rows) * step, w / 2 - 34);
    });
    this.cardTex.needsUpdate = true;
  }

  /** Brings the needle and the wiper straight to their resting place, for a new trip. */
  public settle(): void {
    this.shownSpeed = 0;
    this.wiperAngle = -1.45;
    this.displayTimer = 0;
    this.dialKey = '';
  }

  public update(st: DriveState, env: { raining: boolean; night: number }, timeSec: number, dt: number): void {
    const ease = (rate: number) => 1 - Math.exp(-rate * dt);

    this.lever.rotation.x += (-notchAngle(st.notchIndex) - this.lever.rotation.x) * ease(16);
    this.shownSpeed += (st.speedKmh - this.shownSpeed) * ease(9);
    this.needle.rotation.z = -dialAngle(this.shownSpeed);
    this.emergencyCap.position.z = st.notchIndex === NOTCH_EB_INDEX ? 0.024 : 0.036;

    const blink = timeSec % 0.8 < 0.5 ? 1 : 0.1;
    const canClose = st.doorState === 'open' && st.boardingTimer <= 0;
    const glow: Partial<Record<CabControl, number>> = {
      doorOpen: st.canOpenDoors ? blink : st.doorState === 'open' || st.doorState === 'opening' ? 1 : 0.04,
      doorClose: canClose ? blink : st.doorState === 'closed' ? 0.75 : 0.04,
      headlight: st.headlightsOn ? 0.9 : 0.04,
      wiper: st.wiperOn ? 0.9 : 0.04,
      bell: 0.12,
      announce: 0.12,
    };
    for (const b of this.buttons) {
      b.pressed = Math.max(0, b.pressed - dt * 5);
      b.cap.position.z = b.restZ - b.pressed * 0.007;
      b.mat.emissiveIntensity = (glow[b.id] ?? 0) + b.pressed * 0.5;
    }
    for (const m of this.labelMats) m.emissiveIntensity = 0.25 + env.night * 0.35;
    this.deskLamp.intensity = 0.06 + env.night * 0.62;

    // Wiper: sweeps while on, otherwise returns to rest along the sill
    const target = st.wiperOn ? Math.sin(timeSec * 3.6) * 0.98 : -1.45;
    this.wiperAngle += (target - this.wiperAngle) * (st.wiperOn ? ease(30) : ease(3));
    this.wiper.rotation.z = -this.wiperAngle;
    this.rainGlass.visible = env.raining;
    this.rainMat.uniforms.uTime.value = timeSec;
    this.rainMat.uniforms.uWiper.value = st.wiperOn ? 1 : 0;
    this.rainMat.uniforms.uTint.value.setScalar(env.night > 0.6 ? 0.14 : env.night > 0 ? 0.35 : 0.72);

    const dialKey = `${Math.round(st.speedKmh)}|${st.speedLimitKmh}|${st.overspeed}`;
    if (dialKey !== this.dialKey) {
      this.dialKey = dialKey;
      drawSpeedometer(this.dialCtx, 512, st, false);
      this.dialTex.needsUpdate = true;
    }
    this.displayTimer -= dt;
    if (this.displayTimer <= 0) {
      this.displayTimer = 0.12;
      drawInfoDisplay(this.displayCtx, st);
      this.displayTex.needsUpdate = true;
    }
  }

  public dispose(): void {
    for (const g of this.geos) g.dispose();
    for (const m of this.mats) m.dispose();
    for (const t of this.texs) t.dispose();
  }
}
