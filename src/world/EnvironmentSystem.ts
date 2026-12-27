import * as THREE from 'three';
import type { TrackNetworkBuilder } from '../rail/TrackNetworkBuilder';
import type { ChunkManager } from './ChunkManager';

export type TimeOfDay = 'day' | 'dusk' | 'night';
export type WeatherMode = 'clear' | 'overcast' | 'rain';

const RAIN_COUNT = 1200;
const RAIN_SPAN_XZ = 50;
const RAIN_HEIGHT = 28;

export class EnvironmentSystem {
  private readonly scene: THREE.Scene;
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
  private sunOffsetX = 1400;
  private sunOffsetY = 1800;
  private sunOffsetZ = 1100;

  constructor(
    scene: THREE.Scene,
    fog: THREE.FogExp2,
    sunLight: THREE.DirectionalLight,
    hemiLight: THREE.HemisphereLight,
    chunkManager: ChunkManager,
    trackNetwork: TrackNetworkBuilder,
  ) {
    this.scene = scene;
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
      opacity: 0.48,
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

  public getSunOffset(): [number, number, number] {
    return [this.sunOffsetX, this.sunOffsetY, this.sunOffsetZ];
  }

  public apply(time: TimeOfDay, weather: WeatherMode): void {
    this.currentTime = time;
    this.currentWeather = weather;

    const bg = this.scene.background as THREE.Color;
    if (time === 'day') {
      this.sunOffsetX = 1400;
      this.sunOffsetY = 1800;
      this.sunOffsetZ = 1100;
      if (weather === 'clear') {
        bg.setHex(0x8ec5eb);
        this.fog.color.setHex(0xc4def0);
        this.fog.density = 0.00016;
        this.sunLight.color.setHex(0xfff4de);
        this.sunLight.intensity = 1.95;
        this.hemiLight.color.setHex(0xdaf0ff);
        this.hemiLight.groundColor.setHex(0x869288);
        this.hemiLight.intensity = 1.12;
      } else if (weather === 'overcast') {
        bg.setHex(0x9fb0be);
        this.fog.color.setHex(0xaab8c4);
        this.fog.density = 0.00028;
        this.sunLight.color.setHex(0xdde5ec);
        this.sunLight.intensity = 0.95;
        this.hemiLight.color.setHex(0xcbd5e1);
        this.hemiLight.groundColor.setHex(0x707b80);
        this.hemiLight.intensity = 1.18;
      } else {
        bg.setHex(0x6c7c8c);
        this.fog.color.setHex(0x788896);
        this.fog.density = 0.00046;
        this.sunLight.color.setHex(0xc5d2de);
        this.sunLight.intensity = 0.7;
        this.hemiLight.color.setHex(0x94a3b8);
        this.hemiLight.groundColor.setHex(0x526068);
        this.hemiLight.intensity = 1.05;
      }
    } else if (time === 'dusk') {
      this.sunOffsetX = -2200;
      this.sunOffsetY = 460;
      this.sunOffsetZ = 800;
      bg.setHex(weather === 'clear' ? 0xd98055 : 0x7a6362);
      this.fog.color.setHex(weather === 'clear' ? 0xe09f76 : 0x867270);
      this.fog.density = weather === 'rain' ? 0.00048 : weather === 'overcast' ? 0.0003 : 0.00022;
      this.sunLight.color.setHex(0xffb470);
      this.sunLight.intensity = weather === 'clear' ? 1.8 : 0.75;
      this.hemiLight.color.setHex(0xffcfa6);
      this.hemiLight.groundColor.setHex(0x4b4252);
      this.hemiLight.intensity = 0.85;
    } else {
      // Night mode
      this.sunOffsetX = 900;
      this.sunOffsetY = 1600;
      this.sunOffsetZ = -1000;
      bg.setHex(0x0c192c);
      this.fog.color.setHex(0x112238);
      this.fog.density = weather === 'rain' ? 0.0005 : 0.00028;
      this.sunLight.color.setHex(0x7ca2d4);
      this.sunLight.intensity = 0.34;
      this.hemiLight.color.setHex(0x3a5478);
      this.hemiLight.groundColor.setHex(0x1c2533);
      this.hemiLight.intensity = 0.56;
    }

    this.rainLines.visible = weather === 'rain';
    this.chunkManager.setNightMode(time === 'night');
    this.trackNetwork.setWetRails(weather === 'rain');
  }

  public update(camX: number, camY: number, camZ: number, dt: number): void {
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

      const x = camX + off[oi];
      const y = camY + ly;
      const z = camZ + off[oi + 2];
      const pi = i * 6;
      pos[pi] = x;
      pos[pi + 1] = y;
      pos[pi + 2] = z;
      pos[pi + 3] = x - 0.14;
      pos[pi + 4] = y - 1.35;
      pos[pi + 5] = z + 0.08;
    }
    (this.rainLines.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }

  public dispose(): void {
    this.scene.remove(this.rainLines);
    this.rainLines.geometry.dispose();
    (this.rainLines.material as THREE.Material).dispose();
  }
}
