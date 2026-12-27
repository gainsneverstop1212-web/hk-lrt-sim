import * as THREE from 'three';
import type { DoorState } from './LRVPhysics';
import { createEmptySplineSample, type RouteSpline } from './RouteSpline';

export type CameraMode = 'cab' | 'chase' | 'trackside' | 'freefly';

const CAR_LEN = 20.2;
const CAR_WIDTH = 2.65; // Exact HK Light Rail car width (1.48m platform offset -> ~15.5cm gap)
const HALF_W = CAR_WIDTH * 0.5;
const BOGIE_FRONT_OFF = 4.3;
const BOGIE_REAR_OFF = 15.9;
const COUPLER_GAP = 0.6;
const CAR2_NOSE_OFFSET = CAR_LEN + COUPLER_GAP; // 20.8m behind Car 1 nose (total consist 41.0m)

function createPhaseVLiveryTexture(): THREE.CanvasTexture {
  const w = 1024;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  // White Phase V upper/mid body
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, w, h);

  // Subtle top silver roof band
  ctx.fillStyle = '#cfd8e3';
  ctx.fillRect(0, 0, w, 24);

  // Classic Phase V deep purple skirt
  ctx.fillStyle = '#6f2c91';
  ctx.fillRect(0, 188, w, 68);

  // Signature MTR Light Rail green wave ribbon
  ctx.fillStyle = '#00a650';
  ctx.beginPath();
  ctx.moveTo(0, 174);
  ctx.bezierCurveTo(260, 146, 520, 206, 780, 168);
  ctx.bezierCurveTo(900, 152, 970, 160, w, 172);
  ctx.lineTo(w, 204);
  ctx.lineTo(0, 204);
  ctx.closePath();
  ctx.fill();

  // Golden yellow accent pinstripe
  ctx.strokeStyle = '#facc15';
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.moveTo(0, 164);
  ctx.bezierCurveTo(260, 136, 520, 196, 780, 158);
  ctx.bezierCurveTo(900, 142, 970, 150, w, 162);
  ctx.stroke();

  // Dark tinted passenger windows (leave clear spaces for 3 sliding door bays)
  const doorCenters = [220, 512, 804];
  ctx.fillStyle = '#1d2d3e';
  for (let x = 28; x < w - 50; x += 72) {
    if (doorCenters.some((dc) => Math.abs(x + 28 - dc) < 48)) continue;
    ctx.fillRect(x, 52, 56, 86);
    ctx.fillStyle = 'rgba(200,225,245,0.14)';
    ctx.fillRect(x + 4, 56, 18, 78);
    ctx.fillStyle = '#1d2d3e';
  }

  // Door recess frames
  for (const dc of doorCenters) {
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 3;
    ctx.strokeRect(dc - 34, 46, 68, 178);
  }

  // Small MTR Phase V logo emblem
  ctx.fillStyle = '#0b2c54';
  ctx.font = '700 18px "Helvetica Neue", Arial, sans-serif';
  ctx.fillText('MTR Light Rail · 1131', 42, 232);
  ctx.fillText('Phase V', w - 122, 232);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

interface DoorPair {
  frontLeaf: THREE.Mesh;
  rearLeaf: THREE.Mesh;
  baseFrontZ: number;
  baseRearZ: number;
}

interface CarRig {
  group: THREE.Group;
  frontBogie: THREE.Group;
  rearBogie: THREE.Group;
  leftDoors: DoorPair[];
}

export class LRVModel {
  public readonly root = new THREE.Group();
  public consistMode: '1car' | '2car' = '2car';
  public headlightsOn = true;

  private readonly car1: CarRig;
  private readonly car2: CarRig;
  private readonly coupler: THREE.Mesh;
  private readonly headSpot: THREE.SpotLight;
  private readonly headSpotTarget = new THREE.Object3D();
  private readonly headLampMat: THREE.MeshBasicMaterial;
  private readonly tailLampMat: THREE.MeshBasicMaterial;
  private readonly extWindshield: THREE.Mesh;
  private readonly cabInterior: THREE.Group;
  private readonly wiperPivot: THREE.Group;
  private readonly controllerPivot: THREE.Group;
  private readonly car1FrontPos = new THREE.Vector3();

  // Reusable CanvasTextures (updated in place -> ZERO texture leaks on route switch!)
  private readonly liveryTex: THREE.CanvasTexture;
  private readonly destCanvas: HTMLCanvasElement;
  private readonly destCtx: CanvasRenderingContext2D;
  private readonly destTex: THREE.CanvasTexture;
  private readonly dashCanvas: HTMLCanvasElement;
  private readonly dashCtx: CanvasRenderingContext2D;
  private readonly dashTex: THREE.CanvasTexture;
  private lastDashDrawMs = 0;

  // Shared disposable assets
  private readonly sharedGeos: THREE.BufferGeometry[] = [];
  private readonly sharedMats: THREE.Material[] = [];

  // Camera state
  private cameraMode: CameraMode = 'cab';
  private chaseYawOffset = 0;
  private chasePitchOffset = 0.22;
  private chaseZoom = 1.0;
  private tracksideCamPos = new THREE.Vector3();
  private tracksideAnchorDist = -99999;
  private isDraggingChase = false;
  private lastDragX = 0;
  private lastDragY = 0;

  // Scratch vectors / samples (strictly zero per-frame allocations)
  private readonly _sFront = createEmptySplineSample();
  private readonly _sRear = createEmptySplineSample();
  private readonly _sBogie = createEmptySplineSample();
  private readonly _sCam = createEmptySplineSample();
  private readonly _vFront = new THREE.Vector3();
  private readonly _vRear = new THREE.Vector3();
  private readonly _vMid = new THREE.Vector3();
  private readonly _vDir = new THREE.Vector3();
  private readonly _vLook = new THREE.Vector3();
  private readonly _vCar1Rear = new THREE.Vector3();
  private readonly _vCar2Front = new THREE.Vector3();
  private readonly _vUp = new THREE.Vector3(0, 1, 0);
  private readonly _vEye = new THREE.Vector3();
  private readonly _vTarget = new THREE.Vector3();
  private readonly _domElement: HTMLElement;

  private readonly onPointerDown = (e: PointerEvent) => {
    if (this.cameraMode !== 'chase') return;
    this.isDraggingChase = true;
    this.lastDragX = e.clientX;
    this.lastDragY = e.clientY;
  };
  private readonly onPointerMove = (e: PointerEvent) => {
    if (!this.isDraggingChase || this.cameraMode !== 'chase') return;
    const dx = e.clientX - this.lastDragX;
    const dy = e.clientY - this.lastDragY;
    this.lastDragX = e.clientX;
    this.lastDragY = e.clientY;
    this.chaseYawOffset -= dx * 0.006;
    this.chasePitchOffset = Math.max(0.06, Math.min(0.75, this.chasePitchOffset + dy * 0.005));
  };
  private readonly onPointerUp = () => {
    this.isDraggingChase = false;
  };
  private readonly onWheel = (e: WheelEvent) => {
    if (this.cameraMode !== 'chase') return;
    this.chaseZoom = Math.max(0.6, Math.min(2.4, this.chaseZoom + e.deltaY * 0.001));
  };

  constructor(domElement: HTMLElement) {
    this.root.name = 'PhaseVLRV';
    this._domElement = domElement;

    this.liveryTex = createPhaseVLiveryTexture();

    this.destCanvas = document.createElement('canvas');
    this.destCanvas.width = 256;
    this.destCanvas.height = 64;
    this.destCtx = this.destCanvas.getContext('2d')!;
    this.destTex = new THREE.CanvasTexture(this.destCanvas);
    this.destTex.colorSpace = THREE.SRGBColorSpace;

    this.dashCanvas = document.createElement('canvas');
    this.dashCanvas.width = 256;
    this.dashCanvas.height = 128;
    this.dashCtx = this.dashCanvas.getContext('2d')!;
    this.dashTex = new THREE.CanvasTexture(this.dashCanvas);
    this.dashTex.colorSpace = THREE.SRGBColorSpace;

    this.headLampMat = new THREE.MeshBasicMaterial({ color: 0xfef9c3 });
    this.tailLampMat = new THREE.MeshBasicMaterial({ color: 0xef4444 });
    this.sharedMats.push(this.headLampMat, this.tailLampMat);

    // Build Car 1 (lead car with cab interior + pantograph + headlight cone)
    this.car1 = this.createCarRig(true);
    this.root.add(this.car1.group);

    // Build Car 2 (trailing coupled car)
    this.car2 = this.createCarRig(false);
    this.root.add(this.car2.group);

    // Scharfenberg coupler spanning Car 1 rear -> Car 2 front
    const couplerGeo = this.trackGeo(new THREE.BoxGeometry(0.45, 0.28, 1.4));
    const couplerMat = this.trackMat(new THREE.MeshStandardMaterial({ color: 0x262c34, roughness: 0.7, metalness: 0.5 }));
    this.coupler = new THREE.Mesh(couplerGeo, couplerMat);
    this.root.add(this.coupler);

    // Exterior front windshield (hidden/transparent in cab view so forward vista is crystal clear)
    const wsGeo = this.trackGeo(new THREE.PlaneGeometry(CAR_WIDTH - 0.16, 1.42));
    const wsMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x16283a,
        roughness: 0.15,
        metalness: 0.35,
        transparent: true,
        opacity: 0.78,
      }),
    );
    this.extWindshield = new THREE.Mesh(wsGeo, wsMat);
    this.extWindshield.position.set(0, 2.38, CAR_LEN * 0.5 + 0.02);
    this.car1.group.add(this.extWindshield);

    // Headlight SpotLight cone (visible at night / dusk / rain)
    this.headSpot = new THREE.SpotLight(0xfff5d6, 0, 120, Math.PI * 0.18, 0.55, 1.2);
    this.headSpot.position.set(0, 1.35, CAR_LEN * 0.5 + 0.1);
    this.headSpotTarget.position.set(0, 0.2, CAR_LEN * 0.5 + 42);
    this.car1.group.add(this.headSpot);
    this.car1.group.add(this.headSpotTarget);
    this.headSpot.target = this.headSpotTarget;

    // Build first-person Phase V driving cab interior (attached to Car 1 nose)
    const cab = this.buildCabInterior();
    this.cabInterior = cab.group;
    this.wiperPivot = cab.wiperPivot;
    this.controllerPivot = cab.controllerPivot;
    this.car1.group.add(this.cabInterior);

    this.setDestination('507', '田景', 'Tin King');
    this.setCameraMode('cab');
    this.setHeadlights(true);

    domElement.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    domElement.addEventListener('wheel', this.onWheel, { passive: true });
  }

  private trackGeo<T extends THREE.BufferGeometry>(g: T): T {
    this.sharedGeos.push(g);
    return g;
  }

  private trackMat<T extends THREE.Material>(m: T): T {
    this.sharedMats.push(m);
    return m;
  }

  private createCarRig(isLead: boolean): CarRig {
    const group = new THREE.Group();
    const halfLen = CAR_LEN * 0.5;

    const sideMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: this.liveryTex,
        roughness: 0.36,
        metalness: 0.14,
      }),
    );
    const whiteMat = this.trackMat(new THREE.MeshStandardMaterial({ color: 0xf4f7fa, roughness: 0.38, metalness: 0.12 }));
    const purpleMat = this.trackMat(new THREE.MeshStandardMaterial({ color: 0x6f2c91, roughness: 0.45, metalness: 0.1 }));
    const roofMat = this.trackMat(new THREE.MeshStandardMaterial({ color: 0xd0d8e2, roughness: 0.65, metalness: 0.1 }));
    const darkMat = this.trackMat(new THREE.MeshStandardMaterial({ color: 0x222933, roughness: 0.72, metalness: 0.4 }));
    const doorMat = this.trackMat(new THREE.MeshStandardMaterial({ color: 0xe6edf5, roughness: 0.35, metalness: 0.18 }));
    const glassMat = this.trackMat(new THREE.MeshStandardMaterial({ color: 0x1e3447, roughness: 0.15, metalness: 0.35 }));
    const destMat = this.trackMat(new THREE.MeshBasicMaterial({ map: this.destTex }));

    // Main underframe & chassis (above bogies y=0.62..0.91)
    const chassis = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(CAR_WIDTH - 0.18, 0.34, CAR_LEN - 0.4)), darkMat);
    chassis.position.y = 0.74;
    group.add(chassis);

    // Side body panels (mapped with Phase V wave livery)
    const sidePanelGeo = this.trackGeo(new THREE.PlaneGeometry(CAR_LEN, 2.48));
    const leftSide = new THREE.Mesh(sidePanelGeo, sideMat);
    leftSide.position.set(HALF_W, 2.15, 0);
    leftSide.rotation.y = Math.PI * 0.5;
    group.add(leftSide);

    const rightSide = new THREE.Mesh(sidePanelGeo, sideMat);
    rightSide.position.set(-HALF_W, 2.15, 0);
    rightSide.rotation.y = -Math.PI * 0.5;
    group.add(rightSide);

    // Hollow interior floor/ceiling shell so cab view looks forward cleanly
    const floor = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(CAR_WIDTH - 0.08, 0.12, CAR_LEN - 0.08)), darkMat);
    floor.position.y = 0.91;
    group.add(floor);

    const roof = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(CAR_WIDTH - 0.06, 0.16, CAR_LEN - 0.04)), roofMat);
    roof.position.y = 3.4;
    roof.castShadow = true;
    group.add(roof);

    // Air-conditioning pods on roof
    const acGeo = this.trackGeo(new THREE.BoxGeometry(1.75, 0.24, 3.2));
    for (const zPos of [-5.0, 4.6]) {
      const ac = new THREE.Mesh(acGeo, roofMat);
      ac.position.set(0, 3.58, zPos);
      group.add(ac);
    }

    // Rear bulkhead wall & front nose lower apron (keep front upper window open for cab!)
    const rearWall = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(CAR_WIDTH, 2.48, 0.14)), whiteMat);
    rearWall.position.set(0, 2.15, -halfLen + 0.07);
    group.add(rearWall);

    const rearSkirt = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(CAR_WIDTH + 0.01, 0.62, 0.18)), purpleMat);
    rearSkirt.position.set(0, 1.22, -halfLen + 0.06);
    group.add(rearSkirt);

    // Front lower apron + purple bumper
    const frontApron = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(CAR_WIDTH, 0.78, 0.16)), whiteMat);
    frontApron.position.set(0, 1.3, halfLen - 0.08);
    group.add(frontApron);

    const frontBumper = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(CAR_WIDTH + 0.02, 0.42, 0.22)), purpleMat);
    frontBumper.position.set(0, 1.0, halfLen - 0.02);
    group.add(frontBumper);

    // Front brow housing LED destination board
    const frontBrow = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(CAR_WIDTH, 0.42, 0.18)), whiteMat);
    frontBrow.position.set(0, 3.24, halfLen - 0.08);
    group.add(frontBrow);

    // Dynamic LED route destination board on nose & tail
    const destGeo = this.trackGeo(new THREE.PlaneGeometry(1.75, 0.34));
    const frontDest = new THREE.Mesh(destGeo, destMat);
    frontDest.position.set(0, 3.22, halfLen + 0.02);
    group.add(frontDest);

    const rearDest = new THREE.Mesh(destGeo, destMat);
    rearDest.position.set(0, 3.16, -halfLen - 0.02);
    rearDest.rotation.y = Math.PI;
    group.add(rearDest);

    // Headlights & Taillights
    const lampGeo = this.trackGeo(new THREE.BoxGeometry(0.36, 0.16, 0.08));
    for (const sx of [-0.88, 0.88]) {
      const fLamp = new THREE.Mesh(lampGeo, isLead ? this.headLampMat : this.tailLampMat);
      fLamp.position.set(sx, 1.24, halfLen + 0.02);
      group.add(fLamp);

      const rLamp = new THREE.Mesh(lampGeo, this.tailLampMat);
      rLamp.position.set(sx, 1.24, -halfLen - 0.02);
      group.add(rLamp);
    }

    // Diamond Pantograph reaching overhead contact wire (+5.20m) on lead car
    if (isLead) {
      const pBase = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(1.0, 0.12, 1.2)), darkMat);
      pBase.position.set(0, 3.54, -1.2);
      group.add(pBase);

      const armGeo = this.trackGeo(new THREE.BoxGeometry(0.06, 1.68, 0.06));
      for (const side of [-0.28, 0.28]) {
        const lower = new THREE.Mesh(armGeo, darkMat);
        lower.position.set(side, 4.18, -1.78);
        lower.rotation.x = 0.65;
        group.add(lower);

        const upper = new THREE.Mesh(armGeo, darkMat);
        upper.position.set(side, 4.62, -1.78);
        upper.rotation.x = -0.65;
        group.add(upper);
      }
      const panHead = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(1.5, 0.06, 0.18)), darkMat);
      panHead.position.set(0, 5.18, -1.22);
      group.add(panHead);
    }

    // 3 Left-side double-leaf sliding passenger doors (+X = left!)
    const leftDoors: DoorPair[] = [];
    const doorCentersZ = [-5.75, 0, 5.75];
    const leafGeo = this.trackGeo(new THREE.BoxGeometry(0.06, 1.98, 0.66));
    const doorWinGeo = this.trackGeo(new THREE.BoxGeometry(0.075, 0.88, 0.44));
    for (const cz of doorCentersZ) {
      const fLeaf = new THREE.Mesh(leafGeo, doorMat);
      fLeaf.position.set(HALF_W + 0.015, 1.9, cz + 0.34);
      const fw = new THREE.Mesh(doorWinGeo, glassMat);
      fw.position.set(0.0, 0.32, 0);
      fLeaf.add(fw);
      group.add(fLeaf);

      const rLeaf = new THREE.Mesh(leafGeo, doorMat);
      rLeaf.position.set(HALF_W + 0.015, 1.9, cz - 0.34);
      const rw = new THREE.Mesh(doorWinGeo, glassMat);
      rw.position.set(0.0, 0.32, 0);
      rLeaf.add(rw);
      group.add(rLeaf);

      leftDoors.push({
        frontLeaf: fLeaf,
        rearLeaf: rLeaf,
        baseFrontZ: cz + 0.34,
        baseRearZ: cz - 0.34,
      });
    }

    // Independent articulated front & rear bogies
    const buildBogie = (): THREE.Group => {
      const bg = new THREE.Group();
      const frame = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(1.85, 0.28, 2.25)), darkMat);
      frame.position.y = 0.42;
      bg.add(frame);

      const wheelGeo = this.trackGeo(new THREE.CylinderGeometry(0.33, 0.33, 0.12, 10));
      wheelGeo.rotateZ(Math.PI * 0.5);
      for (const wz of [-0.82, 0.82]) {
        for (const wx of [-0.72, 0.72]) {
          const w = new THREE.Mesh(wheelGeo, darkMat);
          w.position.set(wx, 0.33, wz);
          bg.add(w);
        }
      }
      return bg;
    };

    const frontBogie = buildBogie();
    const rearBogie = buildBogie();
    this.root.add(frontBogie);
    this.root.add(rearBogie);

    return { group, frontBogie, rearBogie, leftDoors };
  }

  private buildCabInterior(): {
    group: THREE.Group;
    wiperPivot: THREE.Group;
    controllerPivot: THREE.Group;
  } {
    const g = new THREE.Group();
    const halfLen = CAR_LEN * 0.5;
    const frameMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x1e2530,
        emissive: 0x0f172a,
        emissiveIntensity: 0.45,
        roughness: 0.6,
        metalness: 0.35,
      }),
    );
    const consoleMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x334155,
        emissive: 0x1e293b,
        emissiveIntensity: 0.45,
        roughness: 0.65,
        metalness: 0.25,
      }),
    );
    const dashMat = this.trackMat(new THREE.MeshBasicMaterial({ map: this.dashTex }));
    const knobMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xe11d48,
        emissive: 0xbe123c,
        emissiveIntensity: 0.7,
        roughness: 0.4,
        metalness: 0.2,
      }),
    );

    // Slimmer A-pillars & higher upper sun-visor brow for wide panoramic windshield
    const pillarGeo = this.trackGeo(new THREE.BoxGeometry(0.12, 1.85, 0.14));
    for (const sx of [-HALF_W + 0.07, HALF_W - 0.07]) {
      const p = new THREE.Mesh(pillarGeo, frameMat);
      p.position.set(sx, 2.42, halfLen - 0.14);
      g.add(p);
    }
    const brow = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(CAR_WIDTH, 0.18, 0.24)), frameMat);
    brow.position.set(0, 3.01, halfLen - 0.14);
    g.add(brow);

    // Dashboard console low enough for clear forward view
    const desk = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(CAR_WIDTH - 0.18, 0.44, 0.84)), consoleMat);
    desk.position.set(0, 1.60, halfLen - 0.56);
    g.add(desk);

    // Compact live digital dashboard screen clear above the 2D bottom HUD strip
    const screen = new THREE.Mesh(this.trackGeo(new THREE.PlaneGeometry(0.38, 0.19)), dashMat);
    screen.position.set(0.02, 2.02, halfLen - 0.74);
    screen.rotation.y = Math.PI;
    screen.rotation.x = -0.18;
    g.add(screen);

    // Dynamic left-hand (+X) single-handle Master Controller lever next to dash screen
    const controllerPivot = new THREE.Group();
    controllerPivot.position.set(0.42, 1.84, halfLen - 0.78);
    const arm = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.036, 0.19, 0.036)), frameMat);
    arm.position.y = 0.095;
    controllerPivot.add(arm);
    const grip = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.14, 0.048, 0.056)), knobMat);
    grip.position.y = 0.20;
    controllerPivot.add(grip);
    g.add(controllerPivot);

    // Windshield wiper tucked cleanly at bottom sill when parked
    const wiperPivot = new THREE.Group();
    wiperPivot.position.set(0.0, 1.83, halfLen - 0.04);
    wiperPivot.rotation.z = -1.48;
    const blade = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.028, 0.90, 0.024)), frameMat);
    blade.position.y = 0.45;
    wiperPivot.add(blade);
    g.add(wiperPivot);

    return { group: g, wiperPivot, controllerPivot };
  }

  public setConsistMode(mode: '1car' | '2car'): void {
    this.consistMode = mode;
    const coupled = mode === '2car';
    this.car2.group.visible = coupled;
    this.car2.frontBogie.visible = coupled;
    this.car2.rearBogie.visible = coupled;
    this.coupler.visible = coupled;
  }

  public setHeadlights(on: boolean): void {
    this.headlightsOn = on;
    this.headLampMat.color.setHex(on ? 0xfef9c3 : 0x52525b);
    this.headSpot.intensity = on ? 22 : 0;
  }

  public updateHeadlightForEnv(isNightOrDusk: boolean): void {
    this.headSpot.intensity = this.headlightsOn ? (isNightOrDusk ? 42 : 4) : 0;
  }

  public setDestination(routeRef: string, destZh: string, destEn: string): void {
    const ctx = this.destCtx;
    ctx.fillStyle = '#090b10';
    ctx.fillRect(0, 0, 256, 64);

    ctx.fillStyle = '#facc15';
    ctx.font = '800 32px "Helvetica Neue", Arial, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(routeRef, 10, 32);

    ctx.fillStyle = '#fb923c';
    ctx.font = '700 22px "PingFang HK", "Noto Sans TC", sans-serif';
    ctx.fillText(destZh, 104, 24);

    ctx.fillStyle = '#fcd34d';
    ctx.font = '600 13px "Helvetica Neue", Arial, sans-serif';
    ctx.fillText(destEn, 104, 46);

    this.destTex.needsUpdate = true;
  }

  public setCameraMode(mode: CameraMode): void {
    this.cameraMode = mode;
    const isCab = mode === 'cab';
    this.extWindshield.visible = !isCab;
    this.cabInterior.visible = isCab;
    if (mode === 'trackside') {
      this.tracksideAnchorDist = -99999;
    }
  }

  public getCameraMode(): CameraMode {
    return this.cameraMode;
  }

  public cycleCameraMode(allowFreeFly = true): CameraMode {
    const order: CameraMode[] = allowFreeFly
      ? ['cab', 'chase', 'trackside', 'freefly']
      : ['cab', 'chase', 'trackside'];
    const idx = order.indexOf(this.cameraMode);
    const nxt = order[(idx + 1) % order.length];
    this.setCameraMode(nxt);
    return nxt;
  }

  private drawDashboard(
    speedKmh: number,
    speedLimitKmh: number,
    notchLabel: string,
    doorState: DoorState,
    overspeed: boolean,
  ): void {
    const ctx = this.dashCtx;
    ctx.fillStyle = '#090e17';
    ctx.fillRect(0, 0, 256, 128);
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 3;
    ctx.strokeRect(2, 2, 252, 124);

    ctx.fillStyle = overspeed ? '#ef4444' : '#38bdf8';
    ctx.font = '800 54px "Helvetica Neue", Arial, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(Math.round(speedKmh)).padStart(2, '0'), 18, 52);

    ctx.fillStyle = '#94a3b8';
    ctx.font = '600 14px Arial, sans-serif';
    ctx.fillText('km/h', 94, 62);

    ctx.fillStyle = overspeed ? '#f87171' : '#facc15';
    ctx.font = '700 16px Arial, sans-serif';
    ctx.fillText(`LIMIT ${Math.round(speedLimitKmh)}`, 18, 102);

    ctx.fillStyle = notchLabel === 'EB' ? '#ef4444' : notchLabel.startsWith('P') ? '#22c55e' : notchLabel.startsWith('B') ? '#f59e0b' : '#cbd5e1';
    ctx.font = '800 32px Arial, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(notchLabel, 236, 44);

    ctx.fillStyle = doorState === 'closed' ? '#475569' : '#f97316';
    ctx.fillRect(156, 78, 82, 26);
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 13px "PingFang HK", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(doorState === 'closed' ? '門已關' : '門開啟', 197, 92);

    this.dashTex.needsUpdate = true;
  }

  private placeCar(car: CarRig, spline: RouteSpline, carNoseDist: number, doorProgress: number): void {
    spline.sampleAt(carNoseDist - BOGIE_FRONT_OFF, this._sFront);
    spline.sampleAt(carNoseDist - BOGIE_REAR_OFF, this._sRear);

    this._vFront.set(this._sFront.x, this._sFront.y, this._sFront.z);
    this._vRear.set(this._sRear.x, this._sRear.y, this._sRear.z);
    this._vMid.addVectors(this._vFront, this._vRear).multiplyScalar(0.5);
    this._vDir.subVectors(this._vFront, this._vRear).normalize();
    this._vLook.addVectors(this._vMid, this._vDir);

    car.group.position.copy(this._vMid);
    car.group.up.copy(this._vUp);
    car.group.lookAt(this._vLook);

    // Independent bogies aligned strictly to local spline tangents
    car.frontBogie.position.copy(this._vFront);
    this._vLook.set(
      this._sFront.x + this._sFront.tx * 2,
      this._sFront.y + this._sFront.ty * 2,
      this._sFront.z + this._sFront.tz * 2,
    );
    car.frontBogie.lookAt(this._vLook);

    car.rearBogie.position.copy(this._vRear);
    this._vLook.set(
      this._sRear.x + this._sRear.tx * 2,
      this._sRear.y + this._sRear.ty * 2,
      this._sRear.z + this._sRear.tz * 2,
    );
    car.rearBogie.lookAt(this._vLook);

    // Animate left-side double-leaf sliding doors
    const slide = doorProgress * 0.6;
    for (let i = 0; i < car.leftDoors.length; i++) {
      const dp = car.leftDoors[i];
      dp.frontLeaf.position.z = dp.baseFrontZ + slide;
      dp.rearLeaf.position.z = dp.baseRearZ - slide;
    }
  }

  public getFrontPosition(out: THREE.Vector3): THREE.Vector3 {
    return out.copy(this.car1FrontPos);
  }

  public snapWiperParked(): void {
    this.wiperPivot.rotation.z = -1.48;
  }

  public updateTransform(
    spline: RouteSpline,
    noseDist: number,
    speedKmh: number,
    speedLimitKmh: number,
    notchIndex: number,
    notchLabel: string,
    doorState: DoorState,
    doorProgress: number,
    overspeed: boolean,
    rainActive: boolean,
    timeSec: number,
  ): void {
    this.placeCar(this.car1, spline, noseDist, doorProgress);
    spline.sampleAt(noseDist, this._sBogie);
    this.car1FrontPos.set(this._sBogie.x, this._sBogie.y, this._sBogie.z);

    if (this.consistMode === '2car') {
      this.placeCar(this.car2, spline, noseDist - CAR2_NOSE_OFFSET, doorProgress);
      // Coupler spans from Car 1 rear to Car 2 front
      this._vCar1Rear.set(0, 0.9, -CAR_LEN * 0.5).applyMatrix4(this.car1.group.matrixWorld);
      this._vCar2Front.set(0, 0.9, CAR_LEN * 0.5).applyMatrix4(this.car2.group.matrixWorld);
      this._vMid.addVectors(this._vCar1Rear, this._vCar2Front).multiplyScalar(0.5);
      this.coupler.position.copy(this._vMid);
      this.coupler.lookAt(this._vCar1Rear);
    }

    // Animate cab master controller handle (EB tilted forward/away -> P4 pulled back)
    const targetPitch = -0.45 + (notchIndex / 9) * 0.9;
    this.controllerPivot.rotation.x += (targetPitch - this.controllerPivot.rotation.x) * 0.25;

    // Animate windshield wiper in heavy rain; park flat along bottom sill when dry
    if (rainActive) {
      this.wiperPivot.rotation.z = Math.sin(timeSec * 4.4) * 0.88;
    } else {
      this.wiperPivot.rotation.z += (-1.48 - this.wiperPivot.rotation.z) * 0.18;
    }

    // Throttled live in-cab dashboard canvas refresh (~10 Hz)
    const now = performance.now();
    if (this.cameraMode === 'cab' && now - this.lastDashDrawMs > 95) {
      this.lastDashDrawMs = now;
      this.drawDashboard(speedKmh, speedLimitKmh, notchLabel, doorState, overspeed);
    }
  }

  public updateCamera(
    camera: THREE.PerspectiveCamera,
    spline: RouteSpline,
    noseDist: number,
    speedMps: number,
    timeSec: number,
  ): void {
    if (this.cameraMode === 'freefly') return;

    this.car1.group.updateMatrixWorld(true);

    if (this.cameraMode === 'cab') {
      const swayX = Math.sin(timeSec * 5.2) * Math.min(0.014, speedMps * 0.001);
      const swayY = Math.cos(timeSec * 10.4) * Math.min(0.009, speedMps * 0.0007);
      this._vEye.set(0.14 + swayX, 2.22 + swayY, CAR_LEN * 0.5 - 1.62).applyMatrix4(this.car1.group.matrixWorld);
      this._vTarget.set(0.08, 1.96, CAR_LEN * 0.5 + 20.0).applyMatrix4(this.car1.group.matrixWorld);
      camera.position.copy(this._vEye);
      camera.lookAt(this._vTarget);
    } else if (this.cameraMode === 'chase') {
      const distBack = (this.consistMode === '2car' ? 25.0 : 16.0) * this.chaseZoom;
      const distTarget = this.consistMode === '2car' ? -10.0 : 0.0;
      const sinY = Math.sin(this.chaseYawOffset);
      const cosY = Math.cos(this.chaseYawOffset);
      const elev = 3.2 + Math.sin(this.chasePitchOffset) * distBack * 0.72;
      const horiz = Math.cos(this.chasePitchOffset) * distBack;

      this._vEye.set(sinY * horiz, elev, -CAR_LEN * 0.5 - cosY * horiz).applyMatrix4(this.car1.group.matrixWorld);
      this._vTarget.set(0, 2.0, distTarget).applyMatrix4(this.car1.group.matrixWorld);
      camera.position.copy(this._vEye);
      camera.lookAt(this._vTarget);
    } else {
      // Trackside cinematic railfan camera leaping ahead when train passes 60m behind
      if (this.tracksideAnchorDist < noseDist - 60 || this.tracksideAnchorDist > noseDist + 140) {
        this.tracksideAnchorDist = noseDist + 46;
        spline.sampleAt(this.tracksideAnchorDist, this._sCam);
        const rx = -this._sCam.tz;
        const rz = this._sCam.tx;
        this.tracksideCamPos.set(
          this._sCam.x + rx * 6.8,
          this._sCam.y + 2.7,
          this._sCam.z + rz * 6.8,
        );
      }
      camera.position.copy(this.tracksideCamPos);
      this._vTarget.set(0, 2.1, 2.0).applyMatrix4(this.car1.group.matrixWorld);
      camera.lookAt(this._vTarget);
    }
  }

  public dispose(): void {
    this._domElement.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    this._domElement.removeEventListener('wheel', this.onWheel);

    for (const g of this.sharedGeos) g.dispose();
    for (const m of this.sharedMats) m.dispose();
    this.liveryTex.dispose();
    this.destTex.dispose();
    this.dashTex.dispose();
  }
}
