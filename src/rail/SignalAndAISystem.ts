import * as THREE from 'three';
import type { RailElevationModel } from '../rail/RailElevationModel';
import type { TrackNetworkBuilder } from '../rail/TrackNetworkBuilder';
import { createEmptySplineSample, RouteSpline } from '../train/RouteSpline';
import type { LrtData } from '../world/types';

export type SignalPhase = 'proceed' | 'flashing' | 'stop';

interface SignalState {
  crossingId: number;
  dist: number;
  phase: SignalPhase;
  timer: number;
  flashAcc: number;
  flashOn: boolean;
  lastReportedAspect: 'proceed' | 'stop' | 'off';
  spadRecorded: boolean;
  priorityApplied: boolean;
}

export interface UpcomingSignalInfo {
  crossingId: number;
  distAhead: number;
  phase: SignalPhase;
  aspectShown: 'proceed' | 'stop' | 'off';
}

interface AITrainInstance {
  group: THREE.Group;
  spline: RouteSpline | null;
  dist: number;
  speedMps: number;
  cruiseSpeedMps: number;
  dwellTimer: number;
  nextStopIdx: number;
  active: boolean;
}

const AI_POOL_SIZE = 6;
const AI_ACTIVE_RADIUS = 1500;
const AI_RECYCLE_RADIUS = 1650;

function createSharedLiveryTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, 512, 128);

  // Classic HK Light Rail Phase V green/purple/yellow wave livery
  ctx.fillStyle = '#6f2c91';
  ctx.fillRect(0, 92, 512, 36);
  ctx.fillStyle = '#00a650';
  ctx.beginPath();
  ctx.moveTo(0, 82);
  ctx.bezierCurveTo(160, 68, 340, 102, 512, 78);
  ctx.lineTo(512, 102);
  ctx.lineTo(0, 102);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#facc15';
  ctx.fillRect(0, 74, 512, 6);

  // Tinted passenger windows
  ctx.fillStyle = '#1e293b';
  for (let x = 22; x < 490; x += 58) {
    ctx.fillRect(x, 22, 42, 40);
  }
  // Roof stripe
  ctx.fillStyle = '#cbd5e1';
  ctx.fillRect(0, 0, 512, 10);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export class SignalAndAISystem {
  public readonly aiGroup = new THREE.Group();

  private readonly trackNetwork: TrackNetworkBuilder;
  private readonly allSplines: RouteSpline[] = [];
  private readonly signals: SignalState[] = [];
  private readonly aiPool: AITrainInstance[] = [];

  private readonly aiBodyGeo: THREE.BoxGeometry;
  private readonly aiRoofGeo: THREE.BoxGeometry;
  private readonly aiLampGeo: THREE.BoxGeometry;
  private readonly aiLiveryTex: THREE.CanvasTexture;
  private readonly aiSideMat: THREE.MeshStandardMaterial;
  private readonly aiRoofMat: THREE.MeshStandardMaterial;
  private readonly aiHeadlampMat: THREE.MeshBasicMaterial;

  private activePlayerSpline: RouteSpline | null = null;
  private prevPlayerDist = 0;

  // Scratch objects (zero per-frame allocations)
  private readonly _sFront = createEmptySplineSample();
  private readonly _sRear = createEmptySplineSample();
  private readonly _sCheck = createEmptySplineSample();
  private readonly _vFront = new THREE.Vector3();
  private readonly _vRear = new THREE.Vector3();
  private readonly _vDir = new THREE.Vector3();
  private readonly _vMid = new THREE.Vector3();
  private readonly _vUp = new THREE.Vector3(0, 1, 0);
  private readonly _vLookTarget = new THREE.Vector3();

  constructor(
    lrtData: LrtData,
    elevation: RailElevationModel,
    trackNetwork: TrackNetworkBuilder,
  ) {
    this.aiGroup.name = 'AITrainsPool';
    this.trackNetwork = trackNetwork;

    // Precompute RouteSplines for all 20 route directions once (<10ms)
    for (const r of lrtData.routes) {
      for (let di = 0; di < r.directions.length; di++) {
        this.allSplines.push(new RouteSpline(r.ref, di, r.directions[di], elevation));
      }
    }

    // Build shared pooled AI geometries & materials (6 reusable trains -> minimal draw calls, ZERO leaks!)
    this.aiBodyGeo = new THREE.BoxGeometry(2.62, 2.75, 20.0);
    this.aiRoofGeo = new THREE.BoxGeometry(2.3, 0.25, 18.8);
    this.aiLampGeo = new THREE.BoxGeometry(0.42, 0.22, 0.14);
    this.aiLiveryTex = createSharedLiveryTexture();

    this.aiSideMat = new THREE.MeshStandardMaterial({
      map: this.aiLiveryTex,
      roughness: 0.45,
      metalness: 0.12,
    });
    this.aiRoofMat = new THREE.MeshStandardMaterial({
      color: 0xdbe2ea,
      roughness: 0.65,
      metalness: 0.1,
    });
    this.aiHeadlampMat = new THREE.MeshBasicMaterial({ color: 0xfef9c3 });

    for (let i = 0; i < AI_POOL_SIZE; i++) {
      const g = new THREE.Group();
      const body = new THREE.Mesh(this.aiBodyGeo, this.aiSideMat);
      body.position.y = 1.92;
      g.add(body);

      const roof = new THREE.Mesh(this.aiRoofGeo, this.aiRoofMat);
      roof.position.y = 3.4;
      g.add(roof);

      const lampL = new THREE.Mesh(this.aiLampGeo, this.aiHeadlampMat);
      lampL.position.set(-0.78, 1.05, 10.02);
      g.add(lampL);
      const lampR = new THREE.Mesh(this.aiLampGeo, this.aiHeadlampMat);
      lampR.position.set(0.78, 1.05, 10.02);
      g.add(lampR);

      g.visible = false;
      this.aiGroup.add(g);
      this.aiPool.push({
        group: g,
        spline: null,
        dist: 0,
        speedMps: 0,
        cruiseSpeedMps: 10.5 + (i % 3) * 1.6,
        dwellTimer: 0,
        nextStopIdx: 1,
        active: false,
      });
    }
  }

  public getSpline(routeRef: string, dirIdx: number): RouteSpline | null {
    return (
      this.allSplines.find((s) => s.routeRef === routeRef && s.dirIndex === dirIdx) ??
      this.allSplines.find((s) => s.routeRef === routeRef) ??
      null
    );
  }

  public configureForRoute(playerSpline: RouteSpline, startDist: number): void {
    this.activePlayerSpline = playerSpline;
    this.prevPlayerDist = startDist;
    this.signals.length = 0;

    for (let i = 0; i < playerSpline.crossings.length; i++) {
      const c = playerSpline.crossings[i];
      const d = c.dist ?? 0;
      const startStop = i % 4 === 2;
      const phase: SignalPhase = startStop ? 'stop' : 'proceed';
      const st: SignalState = {
        crossingId: c.id,
        dist: d,
        phase,
        timer: startStop ? 8.5 + (i % 3) : 14 + (i % 5) * 1.8,
        flashAcc: 0,
        flashOn: true,
        lastReportedAspect: startStop ? 'stop' : 'proceed',
        spadRecorded: false,
        priorityApplied: false,
      };
      this.signals.push(st);
      this.trackNetwork.setCrossingAspect(c.id, st.lastReportedAspect);
    }

    // Recycle all AI trains around player's initial spawn
    playerSpline.sampleAt(startDist, this._sCheck);
    for (let i = 0; i < this.aiPool.length; i++) {
      this.aiPool[i].active = false;
      this.aiPool[i].group.visible = false;
    }
    this.respawnNearbyAI(this._sCheck.x, this._sCheck.z, playerSpline);
  }

  private respawnNearbyAI(px: number, pz: number, playerSpline: RouteSpline): void {
    // Prioritize opposite direction of player's current route so oncoming trains pass authentically
    const candidates: { spline: RouteSpline; dist: number; gap: number; isOpposite: boolean }[] = [];
    for (let si = 0; si < this.allSplines.length; si++) {
      const sp = this.allSplines[si];
      const isOpposite = sp.routeRef === playerSpline.routeRef && sp.dirIndex !== playerSpline.dirIndex;
      if (sp === playerSpline) continue;

      const step = Math.max(120, sp.totalLength / 14);
      for (let d = 60; d < sp.totalLength - 60; d += step) {
        sp.sampleAt(d, this._sCheck);
        const gap = Math.hypot(this._sCheck.x - px, this._sCheck.z - pz);
        if (gap >= 160 && gap <= AI_ACTIVE_RADIUS) {
          candidates.push({ spline: sp, dist: d, gap, isOpposite });
        }
      }
    }

    candidates.sort((a, b) => {
      if (a.isOpposite !== b.isOpposite) return a.isOpposite ? -1 : 1;
      return a.gap - b.gap;
    });

    let candIdx = 0;
    for (let i = 0; i < this.aiPool.length; i++) {
      const ai = this.aiPool[i];
      if (ai.active) continue;
      if (candIdx >= candidates.length) break;

      const pick = candidates[candIdx];
      // Advance by several candidates to spread AI trains out across the corridor
      candIdx += Math.max(1, Math.floor(candidates.length / (AI_POOL_SIZE + 1)));

      ai.spline = pick.spline;
      ai.dist = pick.dist;
      ai.speedMps = ai.cruiseSpeedMps * 0.7;
      ai.dwellTimer = 0;
      ai.active = true;
      ai.group.visible = true;

      let nextIdx = pick.spline.stops.length - 1;
      for (let k = 0; k < pick.spline.stops.length; k++) {
        if (pick.spline.stops[k].dist > pick.dist) {
          nextIdx = k;
          break;
        }
      }
      ai.nextStopIdx = nextIdx;
    }
  }

  public getUpcomingSignal(noseDist: number): UpcomingSignalInfo | null {
    let best: SignalState | null = null;
    let bestAhead = Infinity;
    for (let i = 0; i < this.signals.length; i++) {
      const s = this.signals[i];
      const ahead = s.dist - noseDist;
      if (ahead >= -2 && ahead < 260 && ahead < bestAhead) {
        bestAhead = ahead;
        best = s;
      }
    }
    if (!best) return null;
    return {
      crossingId: best.crossingId,
      distAhead: Math.max(0, bestAhead),
      phase: best.phase,
      aspectShown: best.lastReportedAspect,
    };
  }

  public forceNextSignalStop(noseDist: number): number | null {
    let best: SignalState | null = null;
    let bestAhead = Infinity;
    for (let i = 0; i < this.signals.length; i++) {
      const s = this.signals[i];
      const ahead = s.dist - noseDist;
      if (ahead >= 4 && ahead < bestAhead) {
        bestAhead = ahead;
        best = s;
      }
    }
    if (!best) return null;
    best.phase = 'stop';
    best.timer = 14.0;
    best.priorityApplied = false;
    best.spadRecorded = false;
    best.lastReportedAspect = 'stop';
    this.trackNetwork.setCrossingAspect(best.crossingId, 'stop');
    return best.crossingId;
  }

  public getActiveAICount(): number {
    let c = 0;
    for (let i = 0; i < this.aiPool.length; i++) {
      if (this.aiPool[i].active) c++;
    }
    return c;
  }

  public update(
    dt: number,
    playerX: number,
    playerZ: number,
    playerTx: number,
    playerTz: number,
    playerNoseDist: number,
    playerSpeedMps: number,
    onSpadViolation: () => void,
  ): void {
    const signalDt = Math.min(dt, 0.25);
    const aiDt = Math.min(dt, 0.08);

    // 1. Update active route crossing signals with HK Light Rail flash warning + anti-softlock priority
    for (let i = 0; i < this.signals.length; i++) {
      const s = this.signals[i];
      const ahead = s.dist - playerNoseDist;

      // Anti-softlock priority: slowing/stopping within 70m of a horizontal stop bar guarantees release <= 7.0s
      if (s.phase === 'stop' && ahead >= 0 && ahead <= 70 && playerSpeedMps * 3.6 < 22) {
        if (!s.priorityApplied) {
          s.priorityApplied = true;
          if (s.timer > 7.0) s.timer = 7.0;
        }
      }

      s.timer -= signalDt;
      if (s.phase === 'proceed') {
        if (s.timer <= 0) {
          s.phase = 'flashing';
          s.timer = 3.0;
          s.flashAcc = 0;
          s.flashOn = true;
        }
      } else if (s.phase === 'flashing') {
        s.flashAcc += signalDt;
        if (s.flashAcc >= 0.2) {
          s.flashAcc = 0;
          s.flashOn = !s.flashOn;
        }
        if (s.timer <= 0) {
          s.phase = 'stop';
          s.timer = 10.5;
          s.priorityApplied = false;
        }
      } else {
        if (s.timer <= 0) {
          s.phase = 'proceed';
          s.timer = 16.0;
          s.spadRecorded = false;
        }
      }

      const desired: 'proceed' | 'stop' | 'off' =
        s.phase === 'proceed'
          ? 'proceed'
          : s.phase === 'stop'
            ? 'stop'
            : s.flashOn
              ? 'proceed'
              : 'off';
      if (desired !== s.lastReportedAspect) {
        s.lastReportedAspect = desired;
        this.trackNetwork.setCrossingAspect(s.crossingId, desired);
      }

      // SPAD detection: crossed while horizontal white 'stop' bar displayed
      if (
        s.phase === 'stop' &&
        !s.spadRecorded &&
        this.prevPlayerDist < s.dist &&
        playerNoseDist >= s.dist &&
        playerSpeedMps > 0.5
      ) {
        s.spadRecorded = true;
        onSpadViolation();
      }
    }
    this.prevPlayerDist = playerNoseDist;

    // 2. Update pooled AI Light Rail trains with station dwell + collision avoidance
    let needRespawn = false;
    for (let i = 0; i < this.aiPool.length; i++) {
      const ai = this.aiPool[i];
      if (!ai.active || !ai.spline) {
        needRespawn = true;
        continue;
      }

      ai.spline.sampleAt(ai.dist, this._sFront);
      const distToPlayer = Math.hypot(this._sFront.x - playerX, this._sFront.z - playerZ);
      if (distToPlayer > AI_RECYCLE_RADIUS) {
        ai.active = false;
        ai.group.visible = false;
        needRespawn = true;
        continue;
      }

      // Collision avoidance vs player & other AI trains moving in same direction
      let blocked = false;
      const toPlayerX = playerX - this._sFront.x;
      const toPlayerZ = playerZ - this._sFront.z;
      const pFwdDot = this._sFront.tx * playerTx + this._sFront.tz * playerTz;
      const pAhead = toPlayerX * this._sFront.tx + toPlayerZ * this._sFront.tz;
      const pLat = Math.abs(-this._sFront.tz * toPlayerX + this._sFront.tx * toPlayerZ);
      if (pFwdDot > 0.7 && pAhead > 0 && pAhead < 55 && pLat < 2.5) {
        blocked = true;
      }

      if (!blocked) {
        for (let j = 0; j < this.aiPool.length; j++) {
          if (i === j || !this.aiPool[j].active) continue;
          const other = this.aiPool[j];
          const dx = other.group.position.x - this._sFront.x;
          const dz = other.group.position.z - this._sFront.z;
          const ahead = dx * this._sFront.tx + dz * this._sFront.tz;
          const lat = Math.abs(-this._sFront.tz * dx + this._sFront.tx * dz);
          if (ahead > 0 && ahead < 48 && lat < 2.5) {
            blocked = true;
            break;
          }
        }
      }

      // Station dwell & speed profile
      const targetStop = ai.spline.stops[ai.nextStopIdx];
      let targetSpeed = blocked ? 0 : ai.cruiseSpeedMps;
      if (ai.dwellTimer > 0) {
        ai.dwellTimer -= aiDt;
        targetSpeed = 0;
        if (ai.dwellTimer <= 0 && ai.nextStopIdx < ai.spline.stops.length - 1) {
          ai.nextStopIdx++;
        }
      } else if (targetStop) {
        const stopAhead = targetStop.singleCarStopDist - ai.dist;
        if (stopAhead < 38 && stopAhead > -3) {
          targetSpeed = Math.min(targetSpeed, Math.max(0, stopAhead * 0.35));
          if (stopAhead <= 1.2) {
            ai.dwellTimer = 7.0;
            ai.speedMps = 0;
          }
        }
      }

      const rate = targetSpeed < ai.speedMps ? 1.8 : 1.0;
      if (ai.speedMps < targetSpeed) {
        ai.speedMps = Math.min(targetSpeed, ai.speedMps + rate * aiDt);
      } else if (ai.speedMps > targetSpeed) {
        ai.speedMps = Math.max(targetSpeed, ai.speedMps - rate * aiDt);
      }

      ai.dist += ai.speedMps * aiDt;
      if (ai.spline.isCircular) {
        if (ai.dist >= ai.spline.totalLength) {
          ai.dist %= ai.spline.totalLength;
          ai.nextStopIdx = 1;
        }
      } else if (ai.dist >= ai.spline.totalLength - 15) {
        ai.active = false;
        ai.group.visible = false;
        needRespawn = true;
        continue;
      }

      // Position articulated single-car body cleanly between bogies
      ai.spline.sampleAt(ai.dist - 4.3, this._sFront);
      ai.spline.sampleAt(ai.dist - 15.7, this._sRear);
      this._vFront.set(this._sFront.x, this._sFront.y, this._sFront.z);
      this._vRear.set(this._sRear.x, this._sRear.y, this._sRear.z);
      this._vMid.addVectors(this._vFront, this._vRear).multiplyScalar(0.5);
      this._vDir.subVectors(this._vFront, this._vRear).normalize();
      this._vLookTarget.addVectors(this._vMid, this._vDir);

      ai.group.position.copy(this._vMid);
      ai.group.up.copy(this._vUp);
      ai.group.lookAt(this._vLookTarget);
    }

    if (needRespawn && this.activePlayerSpline) {
      this.respawnNearbyAI(playerX, playerZ, this.activePlayerSpline);
    }
  }

  public dispose(): void {
    this.aiBodyGeo.dispose();
    this.aiRoofGeo.dispose();
    this.aiLampGeo.dispose();
    this.aiLiveryTex.dispose();
    this.aiSideMat.dispose();
    this.aiRoofMat.dispose();
    this.aiHeadlampMat.dispose();
  }
}
