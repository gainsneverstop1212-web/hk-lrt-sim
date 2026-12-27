import * as THREE from 'three';
import type { TrackNetworkBuilder } from '../rail/TrackNetworkBuilder';
import type { ChunkManager } from './ChunkManager';
import { SkyDome, type SkyLook } from './SkyDome';

export type TimeOfDay = 'day' | 'dusk' | 'night';
export type WeatherMode = 'clear' | 'overcast' | 'rain';

interface Atmosphere {
  sky: SkyLook;
  fogDensity: number;
  sunColor: number;
  sunIntensity: number;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  envIntensity: number;
  exposure: number;
}

const SUN_DIRECTIONS: Record<TimeOfDay, [number, number, number]> = {
  day: [0.62, 0.68, 0.45],
  dusk: [-0.9, 0.2, 0.34],
  night: [0.42, 0.78, -0.46],
};

const ATMOSPHERES: Record<TimeOfDay, Record<WeatherMode, Atmosphere>> = {
  day: {
    clear: {
      sky: { zenith: 0x2f6fb8, horizon: 0xbcd6e8, cloudLit: 0xffffff, cloudShade: 0xaebccb, cover: 0.3, sunGlow: 0xfff0d0, sunGlowStrength: 1, stars: 0 },
      fogDensity: 0.00017, sunColor: 0xfff1da, sunIntensity: 3.5, hemiSky: 0xe9ecee, hemiGround: 0x8b8776, hemiIntensity: 1.25, envIntensity: 0.34, exposure: 0.92,
    },
    overcast: {
      sky: { zenith: 0x8796a5, horizon: 0xbfc8cf, cloudLit: 0xd5dade, cloudShade: 0x8d99a5, cover: 0.86, sunGlow: 0xffffff, sunGlowStrength: 0.25, stars: 0 },
      fogDensity: 0.0003, sunColor: 0xe8edf2, sunIntensity: 0.9, hemiSky: 0xd4dce3, hemiGround: 0x74766e, hemiIntensity: 0.95, envIntensity: 0.85, exposure: 0.95,
    },
    rain: {
      sky: { zenith: 0x56636f, horizon: 0x8f9ba5, cloudLit: 0x98a3ac, cloudShade: 0x535e69, cover: 1, sunGlow: 0xffffff, sunGlowStrength: 0.05, stars: 0 },
      fogDensity: 0.00085, sunColor: 0xc9d4de, sunIntensity: 0.35, hemiSky: 0xaab6c1, hemiGround: 0x5a6065, hemiIntensity: 1.05, envIntensity: 0.9, exposure: 0.95,
    },
  },
  dusk: {
    clear: {
      sky: { zenith: 0x33456f, horizon: 0xf0a878, cloudLit: 0xffb98c, cloudShade: 0x70587a, cover: 0.4, sunGlow: 0xff9d52, sunGlowStrength: 1.5, stars: 0.12 },
      fogDensity: 0.00022, sunColor: 0xffa566, sunIntensity: 2.9, hemiSky: 0xcbb4b4, hemiGround: 0x6b5850, hemiIntensity: 0.85, envIntensity: 0.45, exposure: 0.95,
    },
    overcast: {
      sky: { zenith: 0x4c5165, horizon: 0xa58f8b, cloudLit: 0xb59a93, cloudShade: 0x575566, cover: 0.86, sunGlow: 0xffa070, sunGlowStrength: 0.4, stars: 0 },
      fogDensity: 0.00032, sunColor: 0xffc29a, sunIntensity: 0.7, hemiSky: 0xa59ba5, hemiGround: 0x554c4a, hemiIntensity: 0.75, envIntensity: 0.75, exposure: 0.95,
    },
    rain: {
      sky: { zenith: 0x343a48, horizon: 0x6d6869, cloudLit: 0x75706f, cloudShade: 0x343943, cover: 1, sunGlow: 0xffa070, sunGlowStrength: 0.1, stars: 0 },
      fogDensity: 0.0009, sunColor: 0xd9b9a0, sunIntensity: 0.25, hemiSky: 0x87838b, hemiGround: 0x45413f, hemiIntensity: 0.8, envIntensity: 0.75, exposure: 0.95,
    },
  },
  night: {
    clear: {
      sky: { zenith: 0x070c18, horizon: 0x3a3a44, cloudLit: 0x2c2d38, cloudShade: 0x12151f, cover: 0.35, sunGlow: 0xaac4e8, sunGlowStrength: 0.12, stars: 0.6 },
      fogDensity: 0.00026, sunColor: 0x8fb0dc, sunIntensity: 0.35, hemiSky: 0x55657f, hemiGround: 0x3b342b, hemiIntensity: 0.5, envIntensity: 0.6, exposure: 1.05,
    },
    overcast: {
      sky: { zenith: 0x171a21, horizon: 0x46423f, cloudLit: 0x4a4540, cloudShade: 0x1f2126, cover: 0.86, sunGlow: 0xaac4e8, sunGlowStrength: 0, stars: 0 },
      fogDensity: 0.0004, sunColor: 0x8fa4c0, sunIntensity: 0.16, hemiSky: 0x5a606c, hemiGround: 0x3d372f, hemiIntensity: 0.52, envIntensity: 0.65, exposure: 1.05,
    },
    rain: {
      sky: { zenith: 0x12151a, horizon: 0x36332f, cloudLit: 0x3a3632, cloudShade: 0x17191d, cover: 1, sunGlow: 0xaac4e8, sunGlowStrength: 0, stars: 0 },
      fogDensity: 0.0011, sunColor: 0x8fa4c0, sunIntensity: 0.1, hemiSky: 0x4f5661, hemiGround: 0x37322b, hemiIntensity: 0.52, envIntensity: 0.65, exposure: 1.05,
    },
  },
};

const SUN_DISTANCE = 900;
const RAIN_COUNT = 2600;
const RAIN_SPAN_XZ = 44;
const RAIN_HEIGHT = 28;

export class EnvironmentSystem {
  private readonly scene: THREE.Scene;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly sky: SkyDome;
  private readonly fog: THREE.FogExp2;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly chunkManager: ChunkManager;
  private readonly trackNetwork: TrackNetworkBuilder;

  private readonly rainLines: THREE.LineSegments;
  private readonly rainPos: Float32Array;
  private readonly rainOffsets: Float32Array; // local x, y, z, fallSpeed per drop

  private currentTime: TimeOfDay = 'day';
  private currentWeather: WeatherMode = 'clear';
  private readonly sunDir = new THREE.Vector3(0, 1, 0);
  private readonly sunRight = new THREE.Vector3();
  private readonly sunUp = new THREE.Vector3();
  private readonly sunFocus = new THREE.Vector3();

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    fog: THREE.FogExp2,
    sunLight: THREE.DirectionalLight,
    hemiLight: THREE.HemisphereLight,
    chunkManager: ChunkManager,
    trackNetwork: TrackNetworkBuilder,
  ) {
    this.scene = scene;
    this.renderer = renderer;
    this.sky = new SkyDome(renderer, scene);
    this.fog = fog;
    this.sunLight = sunLight;
    this.hemiLight = hemiLight;
    this.chunkManager = chunkManager;
    this.trackNetwork = trackNetwork;

    // 1 Draw Call GPU-friendly rain volume wrapped around camera
    this.rainPos = new Float32Array(RAIN_COUNT * 2 * 3);
    this.rainOffsets = new Float32Array(RAIN_COUNT * 4);
    for (let i = 0; i < RAIN_COUNT; i++) {
      this.rainOffsets[i * 4 + 0] = (Math.random() - 0.5) * RAIN_SPAN_XZ;
      this.rainOffsets[i * 4 + 1] = Math.random() * RAIN_HEIGHT;
      this.rainOffsets[i * 4 + 2] = (Math.random() - 0.5) * RAIN_SPAN_XZ;
      this.rainOffsets[i * 4 + 3] = 20 + Math.random() * 10;
    }

    const rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute('position', new THREE.BufferAttribute(this.rainPos, 3));
    const rainMat = new THREE.LineBasicMaterial({
      color: 0xd0e4f7,
      transparent: true,
      opacity: 0.3,
      depthWrite: false,
    });
    this.rainLines = new THREE.LineSegments(rainGeo, rainMat);
    this.rainLines.frustumCulled = false;
    this.rainLines.visible = false;
    this.rainLines.name = 'RainStreaks';
    this.scene.add(this.rainLines);

    this.apply('day', 'clear');
  }

  public getTimeOfDay(): TimeOfDay {
    return this.currentTime;
  }

  public getWeather(): WeatherMode {
    return this.currentWeather;
  }

  public apply(time: TimeOfDay, weather: WeatherMode): void {
    this.currentTime = time;
    this.currentWeather = weather;
    const a = ATMOSPHERES[time][weather];

    this.sunDir.fromArray(SUN_DIRECTIONS[time]).normalize();
    this.sunRight.set(0, 1, 0).cross(this.sunDir).normalize();
    this.sunUp.crossVectors(this.sunDir, this.sunRight);
    this.sky.setLook(a.sky, this.sunDir);

    this.fog.color.setHex(a.sky.horizon);
    this.fog.density = a.fogDensity;
    this.sunLight.color.setHex(a.sunColor);
    this.sunLight.intensity = a.sunIntensity;
    this.hemiLight.color.setHex(a.hemiSky);
    this.hemiLight.groundColor.setHex(a.hemiGround);
    this.hemiLight.intensity = a.hemiIntensity;
    this.scene.environmentIntensity = a.envIntensity;
    this.renderer.toneMappingExposure = a.exposure;

    this.rainLines.visible = weather === 'rain';
    this.chunkManager.setNightMode(time === 'night' ? 1 : time === 'dusk' ? 0.45 : 0);
    this.chunkManager.setWetGround(weather === 'rain');
    this.trackNetwork.setWetRails(weather === 'rain');
  }

  /** Keeps the shadow map over the area in view, moved in whole shadow pixels so edges do not crawl. */
  public updateSun(x: number, y: number, z: number): void {
    const cam = this.sunLight.shadow.camera;
    const texel = (cam.right - cam.left) / this.sunLight.shadow.mapSize.width;
    this.sunFocus.set(x, y, z);
    const r = this.sunFocus.dot(this.sunRight);
    const u = this.sunFocus.dot(this.sunUp);
    this.sunFocus.addScaledVector(this.sunRight, Math.round(r / texel) * texel - r);
    this.sunFocus.addScaledVector(this.sunUp, Math.round(u / texel) * texel - u);
    this.sunLight.target.position.copy(this.sunFocus);
    this.sunLight.position.copy(this.sunFocus).addScaledVector(this.sunDir, SUN_DISTANCE);
    this.sunLight.target.updateMatrixWorld();
  }

  public update(camX: number, camY: number, camZ: number, dt: number): void {
    this.sky.update(dt);
    if (!this.rainLines.visible) return;
    const pos = this.rainPos;
    const off = this.rainOffsets;
    for (let i = 0; i < RAIN_COUNT; i++) {
      const oi = i * 4;
      let ly = off[oi + 1] - off[oi + 3] * dt;
      if (ly < -6) {
        ly += RAIN_HEIGHT;
      }
      off[oi + 1] = ly;

      // Drops keep their place in the world, so they streak past as the tram moves
      const half = RAIN_SPAN_XZ * 0.5;
      const lx = ((((off[oi] - camX) % RAIN_SPAN_XZ) + RAIN_SPAN_XZ) % RAIN_SPAN_XZ) - half;
      const lz = ((((off[oi + 2] - camZ) % RAIN_SPAN_XZ) + RAIN_SPAN_XZ) % RAIN_SPAN_XZ) - half;
      // None inside the cab
      const tooClose = lx * lx + lz * lz < 9;
      const x = camX + lx;
      const y = tooClose ? camY - 60 : camY + ly;
      const z = camZ + lz;
      const pi = i * 6;
      pos[pi] = x;
      pos[pi + 1] = y;
      pos[pi + 2] = z;
      pos[pi + 3] = x - 0.07;
      pos[pi + 4] = y - 0.75;
      pos[pi + 5] = z + 0.04;
    }
    (this.rainLines.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }

  public dispose(): void {
    this.sky.dispose();
    this.scene.remove(this.rainLines);
    this.rainLines.geometry.dispose();
    (this.rainLines.material as THREE.Material).dispose();
  }
}
