import * as THREE from 'three';
import type { BuildingCategory } from './types';

export interface BuildingCategoryStyle {
  texture: THREE.CanvasTexture;
  emissiveTexture: THREE.CanvasTexture;
  tileWidthMeters: number;
  tileHeightMeters: number;
  roofColor: [number, number, number];
  roughness: number;
  metalness: number;
}

function seededRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0xffffffff;
  };
}

function finalizeTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function createPublicHousingTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rand = seededRand(101);

  // Warm cream/mint Hong Kong Harmony block concrete base
  ctx.fillStyle = '#ddd7cb';
  ctx.fillRect(0, 0, size, size);

  // Subtle horizontal concrete slab bands & vertical staining
  const floors = 8;
  const cols = 8;
  const fw = size / cols;
  const fh = size / floors;

  for (let i = 0; i < 64; i++) {
    ctx.fillStyle = `rgba(110, 105, 95, ${0.03 + rand() * 0.05})`;
    ctx.fillRect(rand() * size, 0, 2 + rand() * 6, size);
  }

  for (let r = 0; r < floors; r++) {
    const y = r * fh;
    // Slight warm/cool tonal band every 4 floors (classic HK estate accent)
    ctx.fillStyle = r % 4 === 0 ? '#cbc4b4' : r % 2 === 0 ? '#d8d3c8' : '#e2ddd2';
    ctx.fillRect(0, y, size, fh);

    // Concrete ledge line
    ctx.fillStyle = '#aba59a';
    ctx.fillRect(0, y + fh - 4, size, 4);

    for (let c = 0; c < cols; c++) {
      const x = c * fw;
      // Vertical structural rib
      if (c % 2 === 0) {
        ctx.fillStyle = '#c8c2b6';
        ctx.fillRect(x, y, 5, fh);
      }

      // Window bay
      const wx = x + 10;
      const wy = y + 11;
      const ww = fw - 20;
      const wh = fh - 26;

      // Recessed sill shadow
      ctx.fillStyle = '#9b968c';
      ctx.fillRect(wx - 2, wy - 2, ww + 4, wh + 4);

      const lit = rand();
      if (lit > 0.78) {
        ctx.fillStyle = '#9cb1bd';
      } else if (lit > 0.4) {
        ctx.fillStyle = '#485a68';
      } else {
        ctx.fillStyle = '#33424e';
      }
      ctx.fillRect(wx, wy, ww, wh);

      // Subtle curtain / interior reflection
      ctx.fillStyle = `rgba(220, 232, 238, ${0.08 + rand() * 0.14})`;
      ctx.fillRect(wx + 2, wy + 2, ww * 0.42, wh - 4);

      // Aluminium window frame mullions
      ctx.strokeStyle = '#c7ccd0';
      ctx.lineWidth = 2;
      ctx.strokeRect(wx, wy, ww, wh);
      ctx.beginPath();
      ctx.moveTo(wx + ww * 0.5, wy);
      ctx.lineTo(wx + ww * 0.5, wy + wh);
      ctx.moveTo(wx, wy + wh * 0.48);
      ctx.lineTo(wx + ww, wy + wh * 0.48);
      ctx.stroke();

      // Air-conditioner box beneath random windows
      if (rand() > 0.25) {
        ctx.fillStyle = rand() > 0.5 ? '#c6c9cb' : '#b2b6b8';
        const acW = ww * 0.42;
        const acX = rand() > 0.5 ? wx + 2 : wx + ww - acW - 2;
        ctx.fillRect(acX, wy + wh + 3, acW, 8);
        ctx.fillStyle = '#6c7276';
        ctx.fillRect(acX + 2, wy + wh + 5, acW * 0.55, 4);
      }

      // Laundry drying rack highlight on occasional flats
      if (rand() > 0.65) {
        ctx.fillStyle = rand() > 0.5 ? '#e4e8ec' : '#94a7b5';
        ctx.fillRect(wx + 4, wy + wh + 1, 7, 5);
      }
    }
  }

  return finalizeTexture(canvas);
}

function createCommercialEstateTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rand = seededRand(202);

  // Reflective blue-silver curtain wall with champagne stone mullions
  const grad = ctx.createLinearGradient(0, 0, size, size);
  grad.addColorStop(0, '#5a768e');
  grad.addColorStop(0.5, '#7290a8');
  grad.addColorStop(1, '#4f687e');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const floors = 8;
  const cols = 8;
  const fw = size / cols;
  const fh = size / floors;

  for (let r = 0; r < floors; r++) {
    const y = r * fh;
    // Spandrel glass / warm stone band
    ctx.fillStyle = r % 2 === 0 ? '#b7bcc2' : '#9da6ae';
    ctx.fillRect(0, y, size, 14);
    ctx.fillStyle = '#3d4f60';
    ctx.fillRect(0, y + 14, size, 3);

    for (let c = 0; c < cols; c++) {
      const x = c * fw;
      const g = ctx.createLinearGradient(x, y + 17, x + fw, y + fh);
      const tone = 0.85 + rand() * 0.3;
      const rCol = Math.min(255, Math.round(70 * tone));
      const gCol = Math.min(255, Math.round(108 * tone));
      const bCol = Math.min(255, Math.round(138 * tone));
      g.addColorStop(0, `rgb(${rCol + 22}, ${gCol + 24}, ${bCol + 22})`);
      g.addColorStop(0.55, `rgb(${rCol}, ${gCol}, ${bCol})`);
      g.addColorStop(1, `rgb(${Math.max(0, rCol - 18)}, ${Math.max(0, gCol - 16)}, ${Math.max(0, bCol - 12)})`);
      ctx.fillStyle = g;
      ctx.fillRect(x + 2, y + 17, fw - 4, fh - 19);

      // Diagonal sky specular sheen
      if (rand() > 0.35) {
        ctx.fillStyle = `rgba(215, 236, 250, ${0.09 + rand() * 0.14})`;
        ctx.beginPath();
        ctx.moveTo(x + 2, y + 17);
        ctx.lineTo(x + fw * 0.58, y + 17);
        ctx.lineTo(x + 2, y + fh * 0.82);
        ctx.closePath();
        ctx.fill();
      }

      // Vertical mullion
      ctx.fillStyle = '#cdd3d8';
      ctx.fillRect(x, y, 3, fh);
    }
  }

  return finalizeTexture(canvas);
}

function createVillageTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rand = seededRand(303);

  // Classic NT 3-storey Ding House ceramic mosaic tiles (紙皮石)
  ctx.fillStyle = '#e7dfd1';
  ctx.fillRect(0, 0, size, size);

  // Tiny mosaic tile grid
  const tile = 16;
  for (let ty = 0; ty < size; ty += tile) {
    for (let tx = 0; tx < size; tx += tile) {
      const shade = Math.round((rand() - 0.5) * 14);
      ctx.fillStyle = `rgb(${231 + shade}, ${222 + shade}, ${208 + shade})`;
      ctx.fillRect(tx + 1, ty + 1, tile - 2, tile - 2);
    }
  }

  // 3 storeys repeated across 512px
  const floors = 3;
  const fh = size / floors;
  const cols = 4;
  const fw = size / cols;

  for (let r = 0; r < floors; r++) {
    const y = r * fh;
    // Balcony concrete overhang line
    ctx.fillStyle = '#c9bfae';
    ctx.fillRect(0, y + fh - 16, size, 16);
    ctx.fillStyle = '#a39988';
    ctx.fillRect(0, y + fh - 4, size, 4);

    // Subtle balustrade railings across balconies
    ctx.strokeStyle = '#6f777d';
    ctx.lineWidth = 2;
    for (let rx = 8; rx < size; rx += 12) {
      ctx.beginPath();
      ctx.moveTo(rx, y + fh - 42);
      ctx.lineTo(rx, y + fh - 16);
      ctx.stroke();
    }
    ctx.fillStyle = '#636b70';
    ctx.fillRect(0, y + fh - 44, size, 4);

    for (let c = 0; c < cols; c++) {
      const x = c * fw;
      const wx = x + 18;
      const wy = y + 32;
      const ww = fw - 36;
      const wh = fh - 86;

      ctx.fillStyle = '#7e766b';
      ctx.fillRect(wx - 3, wy - 3, ww + 6, wh + 6);

      ctx.fillStyle = rand() > 0.4 ? '#3c4e5b' : '#536775';
      ctx.fillRect(wx, wy, ww, wh);

      // Warm window curtains hint
      if (rand() > 0.5) {
        ctx.fillStyle = 'rgba(242, 224, 195, 0.25)';
        ctx.fillRect(wx + 2, wy + 2, ww * 0.35, wh - 4);
      }

      // White/bronze aluminium window frame & grille
      ctx.strokeStyle = '#d9dee0';
      ctx.lineWidth = 3;
      ctx.strokeRect(wx, wy, ww, wh);
      ctx.beginPath();
      ctx.moveTo(wx + ww * 0.5, wy);
      ctx.lineTo(wx + ww * 0.5, wy + wh);
      ctx.stroke();

      // AC box
      if (rand() > 0.3) {
        ctx.fillStyle = '#c9cdd0';
        ctx.fillRect(wx + ww * 0.56, wy + wh + 6, 30, 18);
      }
    }
  }

  return finalizeTexture(canvas);
}

function createIndustrialTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rand = seededRand(404);

  // Weathered HK flatted factory concrete
  ctx.fillStyle = '#9aa1a8';
  ctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 80; i++) {
    ctx.fillStyle = `rgba(60, 66, 72, ${0.04 + rand() * 0.08})`;
    ctx.fillRect(rand() * size, 0, 3 + rand() * 10, size);
  }

  const floors = 6;
  const fh = size / floors;
  const cols = 4;
  const fw = size / cols;

  for (let r = 0; r < floors; r++) {
    const y = r * fh;
    ctx.fillStyle = r % 2 === 0 ? '#8c949c' : '#969da5';
    ctx.fillRect(0, y, size, fh);

    // Strip window band
    const wy = y + 20;
    const wh = fh * 0.44;
    ctx.fillStyle = '#36414a';
    ctx.fillRect(0, wy, size, wh);

    for (let c = 0; c < cols; c++) {
      const x = c * fw;
      // Glass reflection panes
      for (let p = 0; p < 4; p++) {
        const px = x + 6 + p * ((fw - 12) / 4);
        const pw = (fw - 12) / 4 - 4;
        ctx.fillStyle = rand() > 0.4 ? '#4a5a66' : '#313d46';
        ctx.fillRect(px, wy + 4, pw, wh - 8);
      }

      // Vertical concrete column
      ctx.fillStyle = '#aeb5bc';
      ctx.fillRect(x, y, 10, fh);
      ctx.fillStyle = '#6f777f';
      ctx.fillRect(x + 10, y, 3, fh);
    }

    // Horizontal concrete beam shadow
    ctx.fillStyle = '#6d747c';
    ctx.fillRect(0, y + fh - 6, size, 6);
  }

  return finalizeTexture(canvas);
}

function pickNightGlow(rand: () => number, isCommercialOrIndustrial: boolean): string {
  const p = rand();
  if (isCommercialOrIndustrial) {
    if (p < 0.45) return '#dbeafe'; // cool office fluorescent
    if (p < 0.8) return '#fde68a'; // warm office lamp
    return '#fef3c7';
  }
  if (p < 0.45) return '#ffd285'; // warm living room
  if (p < 0.78) return '#ffe4b5'; // soft tungsten
  if (p < 0.9) return '#ffbe6b'; // amber lamp
  return '#bae6fd'; // cool TV / fluorescent room
}

function createPublicHousingEmissiveTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rand = seededRand(1101);

  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, size, size);

  const floors = 8;
  const cols = 8;
  const fw = size / cols;
  const fh = size / floors;

  for (let r = 0; r < floors; r++) {
    const y = r * fh;
    for (let c = 0; c < cols; c++) {
      if (rand() > 0.44) continue;
      const x = c * fw;
      const wx = x + 10;
      const wy = y + 11;
      const ww = fw - 20;
      const wh = fh - 26;

      ctx.fillStyle = pickNightGlow(rand, false);
      ctx.fillRect(wx + 2, wy + 2, ww - 4, wh - 4);
      // Thin dark window mullions for authentic lit pane look
      ctx.fillStyle = '#000000';
      ctx.fillRect(wx + ww * 0.5 - 1, wy, 2, wh);
      ctx.fillRect(wx, wy + wh * 0.48 - 1, ww, 2);
    }
  }
  return finalizeTexture(canvas);
}

function createCommercialEstateEmissiveTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rand = seededRand(1202);

  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, size, size);

  const floors = 8;
  const cols = 8;
  const fw = size / cols;
  const fh = size / floors;

  for (let r = 0; r < floors; r++) {
    const y = r * fh;
    const floorActive = rand() < 0.72;
    for (let c = 0; c < cols; c++) {
      if (!floorActive || rand() > 0.48) continue;
      const x = c * fw;
      ctx.fillStyle = pickNightGlow(rand, true);
      ctx.fillRect(x + 4, y + 19, fw - 8, fh - 23);
    }
  }
  return finalizeTexture(canvas);
}

function createVillageEmissiveTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rand = seededRand(1303);

  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, size, size);

  const floors = 3;
  const fh = size / floors;
  const cols = 4;
  const fw = size / cols;

  for (let r = 0; r < floors; r++) {
    const y = r * fh;
    for (let c = 0; c < cols; c++) {
      if (rand() > 0.42) continue;
      const x = c * fw;
      const wx = x + 18;
      const wy = y + 32;
      const ww = fw - 36;
      const wh = fh - 86;

      ctx.fillStyle = pickNightGlow(rand, false);
      ctx.fillRect(wx + 3, wy + 3, ww - 6, wh - 6);
      ctx.fillStyle = '#000000';
      ctx.fillRect(wx + ww * 0.5 - 2, wy, 4, wh);
    }
  }
  return finalizeTexture(canvas);
}

function createIndustrialEmissiveTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rand = seededRand(1404);

  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, size, size);

  const floors = 6;
  const fh = size / floors;
  const cols = 4;
  const fw = size / cols;

  for (let r = 0; r < floors; r++) {
    const y = r * fh;
    const wy = y + 20;
    const wh = fh * 0.44;
    for (let c = 0; c < cols; c++) {
      const x = c * fw;
      for (let p = 0; p < 4; p++) {
        if (rand() > 0.24) continue;
        const px = x + 6 + p * ((fw - 12) / 4);
        const pw = (fw - 12) / 4 - 4;
        ctx.fillStyle = pickNightGlow(rand, true);
        ctx.fillRect(px, wy + 4, pw, wh - 8);
      }
    }
  }
  return finalizeTexture(canvas);
}

export class BuildingTextureSet {
  public readonly styles: Record<BuildingCategory, BuildingCategoryStyle>;

  constructor() {
    this.styles = {
      public_housing: {
        texture: createPublicHousingTexture(),
        emissiveTexture: createPublicHousingEmissiveTexture(),
        tileWidthMeters: 24,
        tileHeightMeters: 24,
        roofColor: [0.68, 0.67, 0.64],
        roughness: 0.86,
        metalness: 0.04,
      },
      commercial_estate: {
        texture: createCommercialEstateTexture(),
        emissiveTexture: createCommercialEstateEmissiveTexture(),
        tileWidthMeters: 28,
        tileHeightMeters: 30,
        roofColor: [0.56, 0.60, 0.64],
        roughness: 0.36,
        metalness: 0.32,
      },
      village: {
        texture: createVillageTexture(),
        emissiveTexture: createVillageEmissiveTexture(),
        tileWidthMeters: 12,
        tileHeightMeters: 9.2,
        roofColor: [0.66, 0.63, 0.58],
        roughness: 0.88,
        metalness: 0.03,
      },
      industrial: {
        texture: createIndustrialTexture(),
        emissiveTexture: createIndustrialEmissiveTexture(),
        tileWidthMeters: 28,
        tileHeightMeters: 26,
        roofColor: [0.50, 0.52, 0.54],
        roughness: 0.82,
        metalness: 0.1,
      },
    };
  }

  public dispose(): void {
    const keys: BuildingCategory[] = ['public_housing', 'commercial_estate', 'village', 'industrial'];
    for (const k of keys) {
      this.styles[k].texture.dispose();
      this.styles[k].emissiveTexture.dispose();
    }
  }
}
