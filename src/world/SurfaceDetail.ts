import * as THREE from 'three';

export type SurfaceKind = 'grass' | 'ballast' | 'asphalt' | 'concrete';

function seededRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

/** Draws a blob on a tile so that it wraps across the edges. */
function wrapped(size: number, x: number, y: number, r: number, draw: (x: number, y: number) => void): void {
  for (const ox of x < r ? [0, size] : x > size - r ? [0, -size] : [0]) {
    for (const oy of y < r ? [0, size] : y > size - r ? [0, -size] : [0]) draw(x + ox, y + oy);
  }
}

function createDetailTexture(kind: SurfaceKind): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rand = seededRand({ grass: 11, ballast: 22, asphalt: 33, concrete: 44 }[kind]);
  const grey = (v: number, a = 1) => `rgba(${v},${v},${v},${a})`;

  ctx.fillStyle = grey(kind === 'ballast' ? 58 : 128);
  ctx.fillRect(0, 0, size, size);

  // Broad uneven patches
  for (let i = 0; i < 70; i++) {
    const r = 30 + rand() * 90;
    const v = rand() > 0.5 ? 175 : 85;
    const a = kind === 'grass' ? 0.16 : 0.09;
    wrapped(size, rand() * size, rand() * size, r, (x, y) => {
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, grey(v, a));
      g.addColorStop(1, grey(v, 0));
      ctx.fillStyle = g;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    });
  }

  if (kind === 'grass') {
    ctx.lineWidth = 1.4;
    for (let i = 0; i < 15000; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const a = rand() * Math.PI * 2;
      const l = 3 + rand() * 6;
      ctx.strokeStyle = grey(60 + rand() * 150, 0.5);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
      ctx.stroke();
    }
  } else if (kind === 'ballast') {
    for (let i = 0; i < 6500; i++) {
      const r = 3.5 + rand() * 5;
      const v = 95 + rand() * 115;
      const turn = rand() * Math.PI;
      const sides = 5 + Math.floor(rand() * 3);
      const wob = Array.from({ length: sides }, () => 0.7 + rand() * 0.45);
      wrapped(size, rand() * size, rand() * size, r * 1.3, (x, y) => {
        const shape = (dx: number, dy: number, k: number) => {
          ctx.beginPath();
          for (let s = 0; s < sides; s++) {
            const a = turn + (s / sides) * Math.PI * 2;
            ctx.lineTo(x + dx + Math.cos(a) * r * wob[s] * k, y + dy + Math.sin(a) * r * wob[s] * k);
          }
          ctx.closePath();
          ctx.fill();
        };
        ctx.fillStyle = grey(30, 0.75);
        shape(1.2, 1.4, 1.08);
        ctx.fillStyle = grey(v);
        shape(0, 0, 1);
        ctx.fillStyle = grey(Math.min(255, v + 35), 0.6);
        shape(-r * 0.18, -r * 0.2, 0.55);
      });
    }
  } else {
    const grains = kind === 'asphalt' ? 42000 : 16000;
    for (let i = 0; i < grains; i++) {
      ctx.fillStyle = grey(rand() > 0.5 ? 205 : 45, kind === 'asphalt' ? 0.34 : 0.14);
      const d = 0.8 + rand() * 1.4;
      ctx.fillRect(rand() * size, rand() * size, d, d);
    }
    // Hairline cracks and repairs
    ctx.lineWidth = 1;
    for (let i = 0; i < (kind === 'asphalt' ? 7 : 4); i++) {
      ctx.strokeStyle = grey(50, 0.35);
      ctx.beginPath();
      let x = rand() * size;
      let y = rand() * size;
      ctx.moveTo(x, y);
      for (let k = 0; k < 9; k++) {
        x += (rand() - 0.5) * 46;
        y += (rand() - 0.5) * 46;
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.anisotropy = 8;
  return tex;
}

const cache = new Map<SurfaceKind, THREE.CanvasTexture>();

export function getDetailTexture(kind: SurfaceKind): THREE.CanvasTexture {
  let t = cache.get(kind);
  if (!t) {
    t = createDetailTexture(kind);
    cache.set(kind, t);
  }
  return t;
}

/** Declares the world-space varyings that applyWorldDetail and the road markings read. */
function addWorldVaryings(shader: THREE.WebGLProgramParametersWithUniforms): void {
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vDetailPos;\nvarying vec3 vDetailNormal;')
    .replace(
      '#include <project_vertex>',
      `#include <project_vertex>
      {
        vec4 dPos = vec4(transformed, 1.0);
        vec3 dNor = objectNormal;
        #ifdef USE_INSTANCING
          dPos = instanceMatrix * dPos;
          dNor = mat3(instanceMatrix) * dNor;
        #endif
        vDetailPos = (modelMatrix * dPos).xyz;
        vDetailNormal = mat3(modelMatrix) * dNor;
      }`,
    );
  shader.fragmentShader = shader.fragmentShader.replace(
    '#include <common>',
    '#include <common>\nvarying vec3 vDetailPos;\nvarying vec3 vDetailNormal;\nuniform sampler2D uDetailMap;',
  );
}

/**
 * Multiplies a material's colour by a grain texture projected in world space,
 * so merged geometry needs no texture coordinates of its own.
 */
export function applyWorldDetail(
  mat: THREE.MeshStandardMaterial,
  kind: SurfaceKind,
  options: { metres: number; strength: number; extraFragment?: string },
): void {
  const scale = (1 / options.metres).toFixed(5);
  const strength = options.strength.toFixed(3);
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uDetailMap = { value: getDetailTexture(kind) };
    addWorldVaryings(shader);
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <color_fragment>',
      `#include <color_fragment>
      {
        vec3 dw = pow(abs(normalize(vDetailNormal)), vec3(4.0));
        dw /= dw.x + dw.y + dw.z;
        vec3 dp = vDetailPos * ${scale};
        float fine = texture2D(uDetailMap, dp.xz).r * dw.y
          + texture2D(uDetailMap, dp.zy).r * dw.x
          + texture2D(uDetailMap, dp.xy).r * dw.z;
        // A second, much larger sample hides the repeat
        float broad = texture2D(uDetailMap, dp.xz * 0.071 + 0.37).r;
        float detail = fine * 2.0 * mix(1.0, broad * 2.0, 0.5);
        diffuseColor.rgb *= mix(1.0, detail, ${strength});
      }
      ${options.extraFragment ?? ''}`,
    );
  };
  mat.customProgramCacheKey = () => `detail-${kind}-${scale}-${strength}-${options.extraFragment?.length ?? 0}`;
}

export function disposeDetailTextures(): void {
  for (const t of cache.values()) t.dispose();
  cache.clear();
}
