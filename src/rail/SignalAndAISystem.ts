import * as THREE from 'three';
import type { RailElevationModel } from '../rail/RailElevationModel';
import type { TrackNetworkBuilder } from '../rail/TrackNetworkBuilder';
import { DestinationSign, type CarBodyGeometry, type LiverySheets } from '../train/CarBody';
import {
  assembleCar, createCarParts, disposeCarParts, placeCarOnTrack, setDoors, type CarParts, type CarRig,
} from '../train/LRVModel';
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
  rig: CarRig;
  parts: CarParts;
  sign: DestinationSign;
  doorProgress: number;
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
const AI_LEN = 20.2;
const AI_TERMINUS_DWELL = 12.0;
/** New trams appear at least this far away once the trip is under way, so none pops up in view. */
const AI_RESPAWN_MIN_GAP = 650;
const AI_FIRST_SPAWN_MIN_GAP = 160;
const AI_SEPARATION = 140;
const RESPAWN_INTERVAL = 1.5;
const LEAD_SCAN_RANGE = 220;
const FLASHING_SECONDS = 4.0;

export class SignalAndAISystem {
  public readonly aiGroup = new THREE.Group();

  private readonly trackNetwork: TrackNetworkBuilder;
  private readonly allSplines: RouteSpline[] = [];
  private readonly signals: SignalState[] = [];
  private readonly aiPool: AITrainInstance[] = [];

  private activePlayerSpline: RouteSpline | null = null;
  private prevPlayerDist = 0;
  private respawnTimer = 0;
  private leadScanTimer = 0;
  private leadGap: number | null = null;

  // Scratch objects (zero per-frame allocations)
  private readonly _sFront = createEmptySplineSample();
  private readonly _sRear = createEmptySplineSample();
  private readonly _sCheck = createEmptySplineSample();
  private readonly _vFront = new THREE.Vector3();
  private readonly _vRear = new THREE.Vector3();
  private readonly _vDir = new THREE.Vector3();
  private readonly _vLookTarget = new THREE.Vector3();

  constructor(
    lrtData: LrtData,
    elevation: RailElevationModel,
    trackNetwork: TrackNetworkBuilder,
    carGeometry: CarBodyGeometry,
    livery: LiverySheets,
  ) {
    this.aiGroup.name = 'AITrainsPool';
    this.trackNetwork = trackNetwork;

    // Precompute RouteSplines for all 20 route directions once (<10ms)
    for (const r of lrtData.routes) {
      for (let di = 0; di < r.directions.length; di++) {
        this.allSplines.push(new RouteSpline(r.ref, di, r.directions[di], elevation));
      }
    }

    for (let i = 0; i < AI_POOL_SIZE; i++) {
      const sign = new DestinationSign();
      const parts = createCarParts(livery, carGeometry, sign);
      const rig = assembleCar(parts, { lead: true, pantograph: true, looseBogies: false });
      rig.group.visible = false;
      this.aiGroup.add(rig.group);
      this.aiPool.push({
        group: rig.group,
        rig,
        parts,
        sign,
        doorProgress: 0,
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

  /** 0 = day, 1 = night. */
  public setNightLevel(level: number): void {
    for (const ai of this.aiPool) {
      ai.parts.mats.shell.emissiveIntensity = 0.08 + level * 0.85;
      ai.parts.mats.door.emissiveIntensity = 0.08 + level * 0.85;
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
    this.respawnTimer = 0;
    this.leadScanTimer = 0;
    this.leadGap = null;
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
    this.respawnNearbyAI(this._sCheck.x, this._sCheck.z, playerSpline, AI_FIRST_SPAWN_MIN_GAP);
  }

  /** Call after moving the player without driving, so signals passed on the way do not count. */
  public syncPlayerDist(dist: number): void {
    this.prevPlayerDist = dist;
    this.leadScanTimer = 0;
    this.leadGap = null;
  }

  /** Metres from the player's nose to the tail of the tram ahead on the same track, if any. */
  public getLeadGap(): number | null {
    return this.leadGap;
  }

  private scanLeadGap(noseDist: number): void {
    this.leadGap = null;
    const player = this.activePlayerSpline;
    if (!player) return;
    for (const ai of this.aiPool) {
      if (!ai.active || !ai.spline) continue;
      ai.spline.sampleAt(ai.dist - AI_LEN, this._sRear);
      for (let d = 0; d <= LEAD_SCAN_RANGE; d += 3) {
        if (this.leadGap !== null && d >= this.leadGap) break;
        player.sampleAt(noseDist + d, this._sCheck);
        if (this._sCheck.tx * this._sRear.tx + this._sCheck.tz * this._sRear.tz < 0.5) continue;
        const dx = this._sRear.x - this._sCheck.x;
        const dz = this._sRear.z - this._sCheck.z;
        const along = dx * this._sCheck.tx + dz * this._sCheck.tz;
        const lateral = Math.abs(dz * this._sCheck.tx - dx * this._sCheck.tz);
        if (Math.abs(along) <= 1.6 && lateral < 1.4 && Math.abs(this._sRear.y - this._sCheck.y) < 2.5) {
          this.leadGap = Math.max(0, d + along);
          break;
        }
      }
    }
  }

  private respawnNearbyAI(px: number, pz: number, playerSpline: RouteSpline, minGap: number): void {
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
        if (gap >= minGap && gap <= AI_ACTIVE_RADIUS) {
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
      // Skip places where another tram already stands
      while (candIdx < candidates.length && this.isOccupied(candidates[candIdx])) candIdx++;
      if (candIdx >= candidates.length) break;

      const pick = candidates[candIdx];
      // Advance by several candidates to spread AI trains out across the corridor
      candIdx += Math.max(1, Math.floor(candidates.length / (AI_POOL_SIZE + 1)));

      ai.spline = pick.spline;
      ai.sign.show(pick.spline.routeRef, pick.spline.toZh, pick.spline.toEn);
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

  private isOccupied(c: { spline: RouteSpline; dist: number }): boolean {
    c.spline.sampleAt(c.dist, this._sCheck);
    for (const ai of this.aiPool) {
      if (!ai.active || !ai.spline) continue;
      ai.spline.sampleAt(ai.dist, this._sFront);
      if (Math.hypot(this._sFront.x - this._sCheck.x, this._sFront.z - this._sCheck.z) < AI_SEPARATION) return true;
    }
    return false;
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
          s.timer = FLASHING_SECONDS;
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
          // An oncoming tram is on the other track and must not hold this one up
          other.group.getWorldDirection(this._vDir);
          const sameWay = this._vDir.x * this._sFront.tx + this._vDir.z * this._sFront.tz > 0.3;
          if (sameWay && ahead > 0 && ahead < 48 && lat < 2.5) {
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
        if (ai.dwellTimer <= 0) {
          if (ai.nextStopIdx < ai.spline.stops.length - 1) {
            ai.nextStopIdx++;
          } else if (ai.spline.isCircular) {
            // The last stop of a loop is also its first
            ai.dist -= ai.spline.totalLength;
            ai.nextStopIdx = 1;
          } else {
            ai.active = false;
            ai.group.visible = false;
            needRespawn = true;
            continue;
          }
        }
      } else if (targetStop) {
        const stopAhead = targetStop.singleCarStopDist - ai.dist;
        if (stopAhead < 38 && stopAhead > -3) {
          targetSpeed = Math.min(targetSpeed, Math.max(0, stopAhead * 0.35));
          if (stopAhead <= 1.2) {
            const isLast = ai.nextStopIdx === ai.spline.stops.length - 1;
            ai.dwellTimer = isLast && !ai.spline.isCircular ? AI_TERMINUS_DWELL : 7.0;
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
      placeCarOnTrack(ai.rig, ai.spline, ai.dist, this._sFront, this._sRear, this._vFront, this._vRear, this._vLookTarget);

      // Doors open for most of the stop
      const wantOpen = ai.dwellTimer > 1.8 ? 1 : 0;
      ai.doorProgress += Math.max(-aiDt / 1.4, Math.min(aiDt / 1.1, wantOpen - ai.doorProgress));
      setDoors(ai.rig, ai.doorProgress);
    }

    this.respawnTimer -= dt;
    if (needRespawn && this.respawnTimer <= 0 && this.activePlayerSpline) {
      this.respawnTimer = RESPAWN_INTERVAL;
      this.respawnNearbyAI(playerX, playerZ, this.activePlayerSpline, AI_RESPAWN_MIN_GAP);
    }

    this.leadScanTimer -= dt;
    if (this.leadScanTimer <= 0) {
      this.leadScanTimer = 0.1;
      this.scanLeadGap(playerNoseDist);
    }
  }

  public dispose(): void {
    for (const ai of this.aiPool) {
      disposeCarParts(ai.parts);
      ai.sign.texture.dispose();
    }
  }
}
