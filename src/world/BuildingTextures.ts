import * as THREE from 'three';
import type { BuildingCategory } from './types';

export type FacadeKind = BuildingCategory | 'shops';

export interface FacadeStyle {
  texture: THREE.CanvasTexture;
  emissiveTexture: THREE.CanvasTexture;
  /** Green = roughness, blue = metalness, so window glass mirrors the sky and walls do not. */
  roughnessTexture: THREE.CanvasTexture;
  tileWidthMeters: number;
  tileHeightMeters: number;
  floors: number;
  cols: number;
  roofColor: [number, number, number];
}

function seededRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function finalizeTexture(canvas: HTMLCanvasElement, srgb: boolean): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.anisotropy = 8;
  return tex;
}

const HOME_LIGHTS = ['#ffd9a0', '#ffe3bd', '#ffc987', '#fff1dc', '#e4eefb', '#dfe9f5'];
const WORK_LIGHTS = ['#e8f1ff', '#f3f6ff', '#fff0d2'];

/** Paints colour, night light and gloss of one facade tile together. */
class Facade {
  public readonly color: CanvasRenderingContext2D;
  public readonly light: CanvasRenderingContext2D;
  public readonly gloss: CanvasRenderingContext2D;
  public readonly rand: () => number;

  constructor(public readonly w: number, public readonly h: number, seed: number, wall: string) {
    this.rand = seededRand(seed);
    const make = (fill: string) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = fill;
      ctx.fillRect(0, 0, w, h);
      return ctx;
    };
    this.color = make(wall);
    this.light = make('#000');
    this.gloss = make('rgb(0,226,0)');
  }

  public rect(fill: string, x: number, y: number, w: number, h: number): void {
    this.color.fillStyle = fill;
    this.color.fillRect(x, y, w, h);
  }

  /** Soft vertical dirt running down the wall. */
  public weather(count: number, strength: number): void {
    for (let i = 0; i < count; i++) {
      const x = this.rand() * this.w;
      const y = this.rand() * this.h;
      const len = 40 + this.rand() * 200;
      const g = this.color.createLinearGradient(0, y, 0, y + len);
      g.addColorStop(0, `rgba(62,56,48,${strength * (0.4 + this.rand() * 0.6)})`);
      g.addColorStop(1, 'rgba(62,56,48,0)');
      this.color.fillStyle = g;
      this.color.fillRect(x, y, 2 + this.rand() * 12, len);
    }
  }

  public window(
    x: number, y: number, w: number, h: number,
    o: { panes?: number; litChance: number; lights?: string[]; frame?: string; transom?: boolean },
  ): void {
    const r = this.rand;
    const c = this.color;
    // Reveal: dark line above and left, pale sill below
    this.rect('rgba(38,36,34,0.55)', x - 3, y - 4, w + 6, h + 6);
    const top = 58 + r() * 34;
    const g = c.createLinearGradient(x, y, x + w * 0.3, y + h);
    g.addColorStop(0, `rgb(${top * 0.92 | 0},${top * 1.08 | 0},${top * 1.18 | 0})`);
    g.addColorStop(1, `rgb(${top * 0.42 | 0},${top * 0.48 | 0},${top * 0.53 | 0})`);
    c.fillStyle = g;
    c.fillRect(x, y, w, h);
    const curtain = r();
    if (curtain > 0.45) {
      const tones = ['214,206,190', '178,188,196', '196,172,150', '226,222,214'];
      c.fillStyle = `rgba(${tones[Math.floor(r() * tones.length)]},${0.28 + r() * 0.35})`;
      const cw = w * (0.2 + r() * 0.35);
      c.fillRect(curtain > 0.75 ? x : x + w - cw, y, cw, h);
      if (curtain > 0.88) c.fillRect(x, y, w, h * 0.4);
    }
    this.gloss.fillStyle = 'rgb(0,34,95)';
    this.gloss.fillRect(x, y, w, h);

    if (r() < o.litChance) {
      const lights = o.lights ?? HOME_LIGHTS;
      const l = this.light;
      l.globalAlpha = 0.35 + r() * 0.65;
      const lg = l.createLinearGradient(0, y, 0, y + h);
      const tone = lights[Math.floor(r() * lights.length)];
      lg.addColorStop(0, tone);
      lg.addColorStop(1, '#4a3a28');
      l.fillStyle = lg;
      l.fillRect(x, y, w, h);
      if (r() > 0.4) {
        l.globalAlpha = 0.6;
        l.fillStyle = '#000';
        const cw = w * (0.2 + r() * 0.4);
        l.fillRect(r() > 0.5 ? x : x + w - cw, y, cw, h);
      }
      l.globalAlpha = 1;
    }

    const panes = o.panes ?? 2;
    const bars: [number, number, number, number][] = [
      [x, y, w, 2.5], [x, y + h - 2.5, w, 2.5], [x, y, 2.5, h], [x + w - 2.5, y, 2.5, h],
    ];
    for (let p = 1; p < panes; p++) bars.push([x + (w * p) / panes - 1.2, y, 2.4, h]);
    if (o.transom) bars.push([x, y + h * 0.3, w, 2.4]);
    for (const [bx, by, bw, bh] of bars) {
      this.rect(o.frame ?? '#a9acab', bx, by, bw, bh);
      this.light.fillStyle = '#000';
      this.light.fillRect(bx, by, bw, bh);
    }
    this.rect('rgba(232,228,220,0.55)', x - 3, y + h + 1, w + 6, 3);
  }

  public airCon(x: number, y: number, w = 24, h = 15): void {
    this.rect('rgba(30,28,26,0.4)', x + 2, y + 3, w, h);
    this.rect(this.rand() > 0.5 ? '#c9c8c2' : '#b4b2aa', x, y, w, h);
    this.rect('#83837e', x + 3, y + 3, w * 0.55, h - 6);
    // Drip stain
    this.rect('rgba(70,64,54,0.22)', x + 5, y + h, 4, 26 + this.rand() * 22);
  }

  public finish(style: Omit<FacadeStyle, 'texture' | 'emissiveTexture' | 'roughnessTexture'>): FacadeStyle {
    return {
      ...style,
      texture: finalizeTexture(this.color.canvas, true),
      emissiveTexture: finalizeTexture(this.light.canvas, true),
      roughnessTexture: finalizeTexture(this.gloss.canvas, false),
    };
  }
}

/** Slab and Harmony-type public housing: painted concrete, small windows, drying racks. */
function paintPublicHousing(): FacadeStyle {
  const f = new Facade(1024, 1024, 101, '#d6d1c5');
  const cell = 128;
  for (let c = 0; c < 8; c++) {
    // Recessed light well with pipes every fourth bay
    if (c % 4 === 3) {
      f.rect('#9f9a8f', c * cell + 84, 0, 44, 1024);
      f.rect('#847f75', c * cell + 84, 0, 7, 1024);
      f.rect('#c0bbb0', c * cell + 101, 0, 5, 1024);
      f.rect('#b5b0a5', c * cell + 112, 0, 4, 1024);
    } else if (c % 4 === 1) {
      f.rect('#bdb3a0', c * cell + 116, 0, 12, 1024);
    }
  }
  for (let r = 0; r < 8; r++) {
    const y = r * cell;
    f.rect('rgba(120,114,102,0.5)', 0, y + 122, 1024, 3);
    f.rect('rgba(245,242,234,0.4)', 0, y + 125, 1024, 3);
    for (let c = 0; c < 8; c++) {
      const x = c * cell;
      const wide = c % 2 === 0;
      f.window(x + 14, y + 26, wide ? 62 : 48, 58, { panes: wide ? 3 : 2, litChance: 0.42, transom: true });
      if (c % 4 !== 3) f.window(x + (wide ? 92 : 78), y + 30, 22, 30, { panes: 1, litChance: 0.2 });
      if (f.rand() > 0.3) f.airCon(x + 18 + f.rand() * 26, y + 92);
      if (f.rand() > 0.72) {
        // Washing on a rack
        for (let k = 0; k < 4; k++) {
          const tone = ['#c8d2da', '#b98f86', '#e6e3da', '#8b9bb0', '#d6c08c'][Math.floor(f.rand() * 5)];
          f.rect(tone, x + 14 + k * 11, y + 86, 9, 13 + f.rand() * 10);
        }
      }
    }
  }
  f.weather(150, 0.13);
  return f.finish({ tileWidthMeters: 24, tileHeightMeters: 23.2, floors: 8, cols: 8, roofColor: [0.62, 0.6, 0.56] });
}

/** Private estates: small ceramic tiles with projecting bay windows. */
function paintPrivateEstate(): FacadeStyle {
  const f = new Facade(1024, 1024, 202, '#d2c7b8');
  for (let y = 0; y < 1024; y += 8) f.rect(`rgba(120,108,94,${0.05 + (y % 64 === 0 ? 0.08 : 0)})`, 0, y, 1024, 1);
  const cell = 128;
  for (let c = 0; c < 8; c++) {
    if (c % 4 === 0) f.rect('#a9937c', c * cell, 0, 20, 1024);
    if (c % 4 === 2) f.rect('#ebe5db', c * cell + 108, 0, 20, 1024);
  }
  for (let r = 0; r < 8; r++) {
    const y = r * cell;
    for (let c = 0; c < 8; c++) {
      const x = c * cell;
      if (c % 4 === 1 || c % 4 === 2) {
        // Bay window: bright top and bottom slabs with a cast shadow
        f.rect('#efeae1', x + 10, y + 18, 92, 9);
        f.window(x + 14, y + 28, 84, 60, { panes: 4, litChance: 0.36, frame: '#8f8a80', transom: true });
        f.rect('#ece6dc', x + 10, y + 91, 92, 9);
        f.rect('rgba(48,42,36,0.35)', x + 12, y + 100, 90, 9);
      } else {
        f.window(x + 34, y + 30, 42, 48, { panes: 2, litChance: 0.3, frame: '#8f8a80' });
        f.rect('#b7aa99', x + 28, y + 90, 60, 24);
        for (let k = 0; k < 7; k++) f.rect('#8d8172', x + 31 + k * 8, y + 93, 4, 18);
      }
    }
  }
  f.weather(90, 0.08);
  return f.finish({ tileWidthMeters: 28, tileHeightMeters: 24.8, floors: 8, cols: 8, roofColor: [0.55, 0.53, 0.5] });
}

/** Three-storey village houses faced with mosaic tiles. */
function paintVillage(): FacadeStyle {
  const f = new Facade(1024, 1024, 303, '#dcd4c6');
  for (let y = 0; y < 1024; y += 12) {
    for (let x = 0; x < 1024; x += 12) {
      const v = (f.rand() - 0.5) * 18;
      f.rect(`rgb(${218 + v | 0},${209 + v | 0},${195 + v | 0})`, x + 0.7, y + 0.7, 10.6, 10.6);
    }
  }
  const fh = 1024 / 3;
  for (let r = 0; r < 3; r++) {
    const y = r * fh;
    f.rect('#bfb4a3', 0, y + fh - 26, 1024, 26);
    f.rect('#8f8576', 0, y + fh - 5, 1024, 5);
    for (let c = 0; c < 4; c++) {
      const x = c * 256;
      const door = c % 2 === 0;
      f.window(x + 40, y + (door ? 62 : 84), door ? 170 : 124, door ? 236 : 142, {
        panes: door ? 3 : 2, litChance: 0.45, frame: r === 0 ? '#c9ccca' : '#7d6f5e', transom: true,
      });
      if (door) {
        // Balcony railing in front of the sliding doors
        f.rect('#6a6c6b', x + 14, y + fh - 118, 228, 7);
        for (let k = 0; k < 16; k++) f.rect('#74777a', x + 18 + k * 14.5, y + fh - 112, 4, 88);
        f.rect('rgba(35,32,28,0.25)', x + 14, y + fh - 24, 228, 10);
      } else {
        f.airCon(x + 60 + f.rand() * 40, y + 246, 58, 36);
        // Security grille
        for (let k = 1; k < 6; k++) f.rect('rgba(205,208,206,0.75)', x + 40 + k * 20.6, y + 84, 2.5, 142);
      }
    }
  }
  f.weather(60, 0.12);
  return f.finish({ tileWidthMeters: 12, tileHeightMeters: 9.3, floors: 3, cols: 4, roofColor: [0.6, 0.55, 0.49] });
}

/** Flatted factories: bare concrete with long steel-framed window bands. */
function paintIndustrial(): FacadeStyle {
  const f = new Facade(1024, 1024, 404, '#a5a69f');
  const fh = 1024 / 6;
  for (let r = 0; r < 6; r++) {
    const y = r * fh;
    f.rect(r % 2 ? '#a9aaa3' : '#9d9e97', 0, y, 1024, fh);
    for (let c = 0; c < 4; c++) {
      const x = c * 256;
      f.window(x + 26, y + 34, 214, 74, { panes: 7, litChance: 0.22, lights: WORK_LIGHTS, frame: '#6f7a74', transom: true });
      f.rect('#bdbeb7', x, y, 18, fh);
      f.rect('#74756f', x + 18, y, 4, fh);
      if (f.rand() > 0.45) f.airCon(x + 40 + f.rand() * 140, y + 118, 40, 26);
    }
    f.rect('#777871', 0, y + fh - 8, 1024, 8);
  }
  f.weather(190, 0.24);
  return f.finish({ tileWidthMeters: 28, tileHeightMeters: 25.5, floors: 6, cols: 4, roofColor: [0.47, 0.47, 0.45] });
}

/** Ground-floor shops: generic trade signs, shutters and lit interiors. */
function paintShops(): FacadeStyle {
  const f = new Facade(2048, 384, 505, '#8e8a82');
  const shops: { name: string; en: string; bg: string; fg: string; closed?: boolean }[] = [
    { name: '茶餐廳', en: 'RESTAURANT', bg: '#a3201d', fg: '#ffe9a8' },
    { name: '藥房', en: 'DISPENSARY', bg: '#0c6b4b', fg: '#ffffff' },
    { name: '地產', en: 'PROPERTY', bg: '#18457a', fg: '#ffffff' },
    { name: '五金水電', en: 'HARDWARE', bg: '#e8e3d6', fg: '#8a1c1c', closed: true },
    { name: '便利店', en: 'CONVENIENCE STORE', bg: '#1d6a52', fg: '#fff3d0' },
    { name: '麵包西餅', en: 'BAKERY', bg: '#e6b645', fg: '#5c2a12' },
    { name: '髮型屋', en: 'HAIR SALON', bg: '#20242b', fg: '#e9edf2' },
    { name: '粥麵專家', en: 'NOODLES & CONGEE', bg: '#c4551a', fg: '#fff6e2' },
  ];
  const w = 256;
  shops.forEach((s, i) => {
    const x = i * w;
    f.rect('#5e5a54', x, 0, 10, 384);
    f.rect(s.bg, x + 10, 14, w - 14, 84);
    const g = f.color.createLinearGradient(0, 14, 0, 98);
    g.addColorStop(0, 'rgba(255,255,255,0.2)');
    g.addColorStop(1, 'rgba(0,0,0,0.25)');
    f.color.fillStyle = g;
    f.color.fillRect(x + 10, 14, w - 14, 84);
    for (const [ctx, bg] of [[f.color, null], [f.light, s.closed ? null : s.bg]] as const) {
      if (ctx === f.light && s.closed) continue;
      if (bg) {
        ctx.fillStyle = bg;
        ctx.fillRect(x + 10, 14, w - 14, 84);
      }
      ctx.fillStyle = s.fg;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `800 ${s.name.length > 3 ? 42 : 50}px "PingFang HK", "Noto Sans TC", sans-serif`;
      ctx.fillText(s.name, x + w / 2 + 3, 48);
      ctx.font = '700 15px "Helvetica Neue", Arial, sans-serif';
      ctx.fillText(s.en, x + w / 2 + 3, 84);
    }
    f.rect('#3b3833', x + 10, 98, w - 14, 10);
    if (s.closed) {
      f.rect('#9c9d99', x + 10, 108, w - 14, 276);
      for (let y = 108; y < 384; y += 10) f.rect('rgba(50,50,48,0.4)', x + 10, y, w - 14, 3);
      return;
    }
    const inside = f.color.createLinearGradient(0, 108, 0, 384);
    inside.addColorStop(0, '#d8c8a6');
    inside.addColorStop(0.5, '#8f7c60');
    inside.addColorStop(1, '#4a4036');
    f.color.fillStyle = inside;
    f.color.fillRect(x + 10, 108, w - 14, 276);
    const glow = f.light.createLinearGradient(0, 108, 0, 384);
    glow.addColorStop(0, '#fff3d8');
    glow.addColorStop(1, '#5c4a34');
    f.light.fillStyle = glow;
    f.light.fillRect(x + 10, 108, w - 14, 276);
    for (let k = 0; k < 46; k++) {
      const tone = ['#b6463a', '#d9a441', '#4f7f62', '#dcd5c5', '#50647e', '#7b5136'][Math.floor(f.rand() * 6)];
      const sx = x + 16 + f.rand() * (w - 44);
      const row = 150 + Math.floor(f.rand() * 5) * 42;
      const sh = 14 + f.rand() * 22;
      f.rect(tone, sx, row + 36 - sh, 8 + f.rand() * 16, sh);
      f.light.fillStyle = 'rgba(0,0,0,0.42)';
      f.light.fillRect(sx, row + 36 - sh, 12, sh);
    }
    for (let k = 0; k <= 3; k++) {
      const bx = x + 10 + (k * (w - 18)) / 3;
      f.rect('#c1c3c1', bx, 108, 5, 276);
      f.light.fillStyle = '#000';
      f.light.fillRect(bx, 108, 5, 276);
    }
    f.gloss.fillStyle = 'rgb(0,70,40)';
    f.gloss.fillRect(x + 10, 108, w - 14, 276);
  });
  f.weather(50, 0.16);
  return f.finish({ tileWidthMeters: 36, tileHeightMeters: 4.6, floors: 1, cols: 8, roofColor: [0.5, 0.5, 0.5] });
}

export class BuildingTextureSet {
  public readonly styles: Record<FacadeKind, FacadeStyle>;

  constructor() {
    this.styles = {
      public_housing: paintPublicHousing(),
      commercial_estate: paintPrivateEstate(),
      village: paintVillage(),
      industrial: paintIndustrial(),
      shops: paintShops(),
    };
  }

  public dispose(): void {
    for (const s of Object.values(this.styles)) {
      s.texture.dispose();
      s.emissiveTexture.dispose();
      s.roughnessTexture.dispose();
    }
  }
}
