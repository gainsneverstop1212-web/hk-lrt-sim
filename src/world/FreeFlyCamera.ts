import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { TerrainSystem } from './TerrainSystem';
import type { LandmarkDef } from './types';

export class FreeFlyCamera {
  public readonly camera: THREE.PerspectiveCamera;
  public readonly controls: OrbitControls;

  private readonly terrain: TerrainSystem;
  private readonly keys = new Set<string>();

  // Pre-allocated scratch vectors (zero per-frame allocations)
  private readonly _forward = new THREE.Vector3();
  private readonly _right = new THREE.Vector3();
  private readonly _move = new THREE.Vector3();
  private readonly _up = new THREE.Vector3(0, 1, 0);

  private readonly onKeyDown = (e: KeyboardEvent) => {
    this.keys.add(e.code);
  };
  private readonly onKeyUp = (e: KeyboardEvent) => {
    this.keys.delete(e.code);
  };
  private readonly onBlur = () => {
    this.keys.clear();
  };

  constructor(camera: THREE.PerspectiveCamera, domElement: HTMLElement, terrain: TerrainSystem) {
    this.camera = camera;
    this.terrain = terrain;
    this.controls = new OrbitControls(camera, domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.minDistance = 6;
    this.controls.maxDistance = 4200;

    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
  }

  public setPose(
    camPos: [number, number, number],
    targetPos: [number, number, number],
  ): void {
    this.camera.position.set(camPos[0], camPos[1], camPos[2]);
    this.controls.target.set(targetPos[0], targetPos[1], targetPos[2]);
    this.controls.update();
  }

  public teleportTo(landmark: LandmarkDef): void {
    const groundY = this.terrain.getGroundHeight(landmark.x, landmark.z);
    const tx = landmark.x + landmark.lookOffset[0];
    const tz = landmark.z + landmark.lookOffset[2];
    const targetGround = this.terrain.getGroundHeight(tx, tz);
    const ty = Math.max(targetGround + 1.5, groundY + landmark.lookOffset[1]);

    const cx = landmark.x + landmark.camOffset[0];
    const cz = landmark.z + landmark.camOffset[2];
    const camGround = this.terrain.getGroundHeight(cx, cz);
    const cy = Math.max(camGround + 6.0, groundY + landmark.camOffset[1]);

    this.camera.position.set(cx, cy, cz);
    this.controls.target.set(tx, ty, tz);
    this.controls.update();
  }

  public update(dt: number): void {
    const clampedDt = Math.min(dt, 0.05);
    const baseSpeed = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') ? 540 : 180;
    let moveFwd = 0;
    let moveRight = 0;
    let moveUp = 0;

    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) moveFwd += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) moveFwd -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) moveRight += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) moveRight -= 1;
    if (this.keys.has('KeyE') || this.keys.has('Space')) moveUp += 1;
    if (this.keys.has('KeyQ')) moveUp -= 1;

    if (moveFwd !== 0 || moveRight !== 0 || moveUp !== 0) {
      this._forward.subVectors(this.controls.target, this.camera.position);
      this._forward.y = 0;
      if (this._forward.lengthSq() < 1e-4) {
        this._forward.set(0, 0, -1);
      } else {
        this._forward.normalize();
      }
      this._right.crossVectors(this._forward, this._up).normalize();

      this._move.set(0, 0, 0);
      if (moveFwd !== 0) this._move.addScaledVector(this._forward, moveFwd);
      if (moveRight !== 0) this._move.addScaledVector(this._right, moveRight);
      if (this._move.lengthSq() > 1e-4) this._move.normalize();
      this._move.y = moveUp;

      const step = baseSpeed * clampedDt;
      this.camera.position.addScaledVector(this._move, step);
      this.controls.target.addScaledVector(this._move, step);
    }

    this.controls.update();

    // Prevent camera from diving below terrain surface
    const groundY = this.terrain.getGroundHeight(this.camera.position.x, this.camera.position.z);
    if (this.camera.position.y < groundY + 2.5) {
      this.camera.position.y = groundY + 2.5;
    }
  }

  public dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    this.controls.dispose();
  }
}
