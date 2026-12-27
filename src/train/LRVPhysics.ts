import { createEmptySplineSample, type RouteSpline, type RouteStopEntry } from './RouteSpline';

export const NOTCH_LABELS = ['EB', 'B4', 'B3', 'B2', 'B1', 'N', 'P1', 'P2', 'P3', 'P4'] as const;
export type NotchLabel = (typeof NOTCH_LABELS)[number];
export const NOTCH_NEUTRAL_INDEX = 5;
export const NOTCH_EB_INDEX = 0;

export type DoorState = 'closed' | 'opening' | 'open' | 'closing';

export interface StopScoreEvent {
  stationRef: string;
  nameZh: string;
  nameEn: string;
  errorMeters: number;
  gradeLabel: '完美' | '優良' | '合格' | '偏差' | '過站';
  points: number;
}

export interface TripSummary {
  routeRef: string;
  fromZh: string;
  toZh: string;
  elapsedSec: number;
  stopsServed: number;
  stopsMissed: number;
  avgErrorMeters: number;
  overspeedViolations: number;
  signalViolations: number;
  totalScore: number;
  rank: 'S' | 'A' | 'B' | 'C' | 'D';
}

export interface PhysicsCallbacks {
  onStopScored?: (ev: StopScoreEvent) => void;
  onDoorClosingChime?: () => void;
  onAnnounceNextStop?: (stop: RouteStopEntry) => void;
  onTripFinished?: (summary: TripSummary) => void;
}

const MAX_SPEED_MPS = 70 / 3.6; // 19.444 m/s (70 km/h design top speed)
const TRACTION_ACCEL = [0, 0.32, 0.6, 0.9, 1.2]; // P1..P4 m/s^2
const BRAKE_DECEL = [0, 0.35, 0.65, 0.98, 1.3, 2.6]; // B1..B4, EB m/s^2
const TRACTION_JERK = 1.1; // m/s^3, how fast traction and service braking build up
const EB_JERK = 6.0;
const DOOR_OPEN_DURATION = 1.1;
const DOOR_CLOSE_DURATION = 1.4;
const BOARDING_DURATION = 5.0;

export class LRVPhysics {
  public spline!: RouteSpline;
  public consistMode: '1car' | '2car' = '2car';
  public notchIndex = NOTCH_NEUTRAL_INDEX;
  public speedMps = 0;
  /** Acceleration the motors or brakes are really giving, m/s^2 (negative = braking). */
  public effortMps2 = 0;
  /** Change of speed felt on board, m/s^2, including gradient and drag. */
  public accelMps2 = 0;
  public noseDist = 0;
  public doorState: DoorState = 'closed';
  public doorProgress = 0; // 0 = closed, 1 = open
  public boardingTimer = 0;
  public interlockBlocked = false;
  public overspeed = false;
  public tripFinished = false;
  public elapsedSec = 0;
  public score = 0;
  public stopsServed = 0;
  public stopsMissed = 0;
  public overspeedViolations = 0;
  public signalViolations = 0;
  public nextStopIndex = 1;
  public speedLimitKmh = 70;
  public currentGrade = 0;
  public currentCurvature = 0;

  private readonly callbacks: PhysicsCallbacks;
  private readonly _sample = createEmptySplineSample();
  private totalAbsError = 0;
  private errorCount = 0;
  private overspeedTimer = 0;
  private announcedStopIdx = -1;
  private startStopIndex = 0;
  private stopDistAtSpawn = 0;
  private startDepartAnnounced = false;
  private lapDistance = 0;
  private totalStopCountInTrip = 0;

  constructor(callbacks: PhysicsCallbacks = {}) {
    this.callbacks = callbacks;
  }

  public reset(spline: RouteSpline, startStopIndex: number, consistMode: '1car' | '2car'): void {
    this.spline = spline;
    this.consistMode = consistMode;
    this.startStopIndex = Math.max(0, Math.min(spline.stops.length - 2, startStopIndex));
    const st = spline.stops[this.startStopIndex];
    this.noseDist = consistMode === '2car' ? st.coupledCarStopDist : st.singleCarStopDist;
    this.stopDistAtSpawn = this.noseDist;
    this.lapDistance = 0;
    this.totalStopCountInTrip = spline.stops.length - 1 - this.startStopIndex;
    this.nextStopIndex = Math.min(spline.stops.length - 1, this.startStopIndex + 1);
    this.notchIndex = NOTCH_NEUTRAL_INDEX;
    this.speedMps = 0;
    this.effortMps2 = 0;
    this.accelMps2 = 0;
    this.doorState = 'closed';
    this.doorProgress = 0;
    this.boardingTimer = 0;
    this.interlockBlocked = false;
    this.overspeed = false;
    this.overspeedTimer = 0;
    this.tripFinished = false;
    this.elapsedSec = 0;
    this.score = 0;
    this.stopsServed = 0;
    this.stopsMissed = 0;
    this.overspeedViolations = 0;
    this.signalViolations = 0;
    this.totalAbsError = 0;
    this.errorCount = 0;
    this.announcedStopIdx = -1;
    this.startDepartAnnounced = false;

    this.readTrack();
  }

  public getNotchLabel(): NotchLabel {
    return NOTCH_LABELS[this.notchIndex];
  }

  public getNotchPowerSigned(): number {
    // Normalized -1 (EB/B4) .. 0 (N) .. +1 (P4)
    if (this.notchIndex === NOTCH_NEUTRAL_INDEX) return 0;
    if (this.notchIndex > NOTCH_NEUTRAL_INDEX) {
      return (this.notchIndex - NOTCH_NEUTRAL_INDEX) / 4;
    }
    return -(NOTCH_NEUTRAL_INDEX - this.notchIndex) / 5;
  }

  public getSpeedKmh(): number {
    return this.speedMps * 3.6;
  }

  public getNextStop(): RouteStopEntry | null {
    if (!this.spline || this.nextStopIndex >= this.spline.stops.length) return null;
    return this.spline.stops[this.nextStopIndex];
  }

  public getTargetStopDist(stop: RouteStopEntry): number {
    return this.consistMode === '2car' ? stop.coupledCarStopDist : stop.singleCarStopDist;
  }

  public getDistToNextStop(): number {
    const st = this.getNextStop();
    if (!st) return 0;
    const target = this.getTargetStopDist(st);
    return target - this.noseDist;
  }

  public getActiveStopAlignment(): { stop: RouteStopEntry; errorMeters: number; canOpen: boolean } | null {
    if (!this.spline || this.tripFinished) return null;
    // Allow opening doors at either the starting stop (before moving away) or the next target stop
    const candidates: RouteStopEntry[] = [];
    if (this.stopsServed === 0 && this.stopsMissed === 0) {
      candidates.push(this.spline.stops[this.startStopIndex]);
    }
    const nxt = this.getNextStop();
    if (nxt) candidates.push(nxt);

    for (const stop of candidates) {
      const target =
        stop === this.spline.stops[this.startStopIndex]
          ? this.stopDistAtSpawn
          : this.getTargetStopDist(stop);
      const err = this.noseDist - target;
      if (Math.abs(err) <= 6.0) {
        return {
          stop,
          errorMeters: err,
          canOpen: Math.abs(this.speedMps) < 0.08 && this.doorState === 'closed',
        };
      }
    }
    return null;
  }

  public changeNotch(delta: number): boolean {
    return this.setNotch(this.notchIndex + delta);
  }

  /** Emergency braking cannot be cancelled until the tram has stopped. */
  public isEmergencyLatched(): boolean {
    return this.notchIndex === NOTCH_EB_INDEX && this.speedMps > 0.05;
  }

  /** Returns false when the controller is locked and did not move. */
  public setNotch(idx: number): boolean {
    const next = Math.max(0, Math.min(NOTCH_LABELS.length - 1, Math.round(idx)));
    if (this.tripFinished || (this.isEmergencyLatched() && next !== NOTCH_EB_INDEX)) return false;
    this.notchIndex = next;
    return true;
  }

  /** Stops dead against an obstacle, such as the tram ahead. */
  public recordCollision(): void {
    this.speedMps = 0;
    this.effortMps2 = 0;
    this.notchIndex = NOTCH_EB_INDEX;
    this.signalViolations++;
    this.score = Math.max(0, this.score - 200);
  }

  public toggleDoors(): boolean {
    if (this.tripFinished) return false;
    if (this.doorState === 'closed') {
      const align = this.getActiveStopAlignment();
      if (!align || !align.canOpen) return false;
      this.doorState = 'opening';
      this.boardingTimer = BOARDING_DURATION;
      this.notchIndex = NOTCH_NEUTRAL_INDEX;

      // Score only when arriving at nextStopIndex (not initial spawn re-open)
      const nxt = this.getNextStop();
      if (nxt && align.stop === nxt && Math.abs(this.noseDist - this.stopDistAtSpawn) > 15) {
        const absErr = Math.abs(align.errorMeters);
        let gradeLabel: StopScoreEvent['gradeLabel'] = '偏差';
        let points = 40;
        if (absErr <= 0.5) {
          gradeLabel = '完美';
          points = 100;
        } else if (absErr <= 1.5) {
          gradeLabel = '優良';
          points = 85;
        } else if (absErr <= 3.5) {
          gradeLabel = '合格';
          points = 65;
        }
        this.stopsServed++;
        this.totalAbsError += absErr;
        this.errorCount++;
        this.score += points;
        this.callbacks.onStopScored?.({
          stationRef: nxt.stationRef,
          nameZh: nxt.nameZh,
          nameEn: nxt.nameEn,
          errorMeters: align.errorMeters,
          gradeLabel,
          points,
        });
      }
      return true;
    }

    if (this.doorState === 'open' && this.boardingTimer <= 0) {
      this.doorState = 'closing';
      this.callbacks.onDoorClosingChime?.();
      return true;
    }
    return false;
  }

  public recordSignalViolation(): void {
    this.signalViolations++;
    this.score = Math.max(0, this.score - 100);
  }

  /**
   * Used by automated tests to warp cleanly along the route spline.
   */
  public warpToDist(dist: number): void {
    this.noseDist = dist;
    this.speedMps = 0;
    this.effortMps2 = 0;
    this.accelMps2 = 0;
    const ahead = this.spline.stops.findIndex(
      (st, i) => i > this.startStopIndex && this.getTargetStopDist(st) > dist - 6,
    );
    this.nextStopIndex = ahead < 0 ? this.spline.stops.length - 1 : ahead;
    this.notchIndex = NOTCH_NEUTRAL_INDEX;
    this.doorState = 'closed';
    this.doorProgress = 0;
    this.boardingTimer = 0;
    this.readTrack();
  }

  /** Speed limit and bend at the nose; gradient averaged over the whole tram, since that is what pulls on it. */
  private readTrack(): void {
    const length = this.consistMode === '2car' ? 41 : 20.2;
    let grade = 0;
    for (const back of [1, 0.75, 0.5, 0.25, 0]) {
      this.spline.sampleAt(this.noseDist - length * back, this._sample);
      grade += this._sample.grade / 5;
    }
    this.speedLimitKmh = this._sample.speedLimitKmh;
    this.currentCurvature = this._sample.curvature;
    this.currentGrade = grade;
  }

  public step(rawDt: number): void {
    if (!this.spline || this.tripFinished) return;
    const dt = Math.min(rawDt, 0.05);
    this.elapsedSec += dt;

    // 1. Update door open/boarding/close state machine
    if (this.doorState === 'opening') {
      this.doorProgress = Math.min(1, this.doorProgress + dt / DOOR_OPEN_DURATION);
      if (this.doorProgress >= 1) {
        this.doorState = 'open';
      }
    } else if (this.doorState === 'open') {
      this.boardingTimer = Math.max(0, this.boardingTimer - dt);
    } else if (this.doorState === 'closing') {
      this.doorProgress = Math.max(0, this.doorProgress - dt / DOOR_CLOSE_DURATION);
      if (this.doorProgress <= 0) {
        this.doorState = 'closed';
        const nxt = this.getNextStop();
        // If we just closed doors after serving nextStopIndex, advance!
        if (nxt && Math.abs(this.noseDist - this.getTargetStopDist(nxt)) <= 7.0) {
          if (this.nextStopIndex >= this.spline.stops.length - 1) {
            this.finishTrip();
            return;
          }
          this.nextStopIndex++;
        }
      }
    }

    // 2. Sample current spline grade, curvature, and speed limit
    this.readTrack();

    // 3. Door-traction interlock (strictly blocks acceleration whenever doors are not closed!)
    const requestingTraction = this.notchIndex > NOTCH_NEUTRAL_INDEX;
    if (this.doorState !== 'closed') {
      this.interlockBlocked = requestingTraction;
      this.speedMps = 0;
      this.effortMps2 = 0;
      this.accelMps2 = 0;
      return;
    }
    this.interlockBlocked = false;

    // 4. Longitudinal train physics: traction, service/EB brake, ramp gravity, aero/rolling drag
    let command = 0;
    if (requestingTraction) {
      const pIdx = this.notchIndex - NOTCH_NEUTRAL_INDEX; // 1..4
      const speedTaper = Math.max(0.2, 1.0 - (this.speedMps / MAX_SPEED_MPS) * 0.45);
      command = TRACTION_ACCEL[pIdx] * speedTaper;
    } else if (this.notchIndex < NOTCH_NEUTRAL_INDEX) {
      command = -BRAKE_DECEL[NOTCH_NEUTRAL_INDEX - this.notchIndex]; // 1..5 (5=EB)
    }

    // Effort builds up gradually instead of switching on at once
    const jerk = this.notchIndex === NOTCH_EB_INDEX ? EB_JERK : TRACTION_JERK;
    // Leaving traction for brake (or the reverse) first drops the old effort quickly
    const rate = this.effortMps2 * command < 0 ? jerk * 3 : jerk;
    this.effortMps2 += Math.max(-rate * dt, Math.min(rate * dt, command - this.effortMps2));

    let nextSpeed = 0;
    // At a stand the holding brake keeps the tram still until traction is applied
    const heldAtStand = this.speedMps < 0.01 && !requestingTraction;
    if (!heldAtStand) {
      let accel = this.effortMps2 - 9.81 * this.currentGrade;
      if (this.speedMps > 0.01) accel -= 0.045 + 0.00055 * this.speedMps * this.speedMps;
      nextSpeed = Math.max(0, Math.min(MAX_SPEED_MPS, this.speedMps + accel * dt));
      // Brakes never let the tram creep away on a slope
      if (this.notchIndex < NOTCH_NEUTRAL_INDEX) nextSpeed = Math.min(nextSpeed, this.speedMps);
    }
    this.accelMps2 = (nextSpeed - this.speedMps) / dt;

    const deltaDist = 0.5 * (this.speedMps + nextSpeed) * dt;
    this.speedMps = nextSpeed;
    this.noseDist += deltaDist;
    this.lapDistance += deltaDist;

    // 5. Buffer stop clamp (non-circular routes)
    if (!this.spline.isCircular) {
      const lastStop = this.spline.stops[this.spline.stops.length - 1];
      const maxDist = this.getTargetStopDist(lastStop) + 26.0;
      if (this.noseDist > maxDist) {
        this.noseDist = maxDist;
        this.speedMps = 0;
        this.effortMps2 = 0;
      }
    }

    // 6. Overspeed monitoring
    const kmh = this.speedMps * 3.6;
    if (kmh > this.speedLimitKmh + 2.0) {
      this.overspeed = true;
      this.overspeedTimer += dt;
      if (this.overspeedTimer >= 3.0) {
        this.overspeedTimer = 0;
        this.overspeedViolations++;
        this.score = Math.max(0, this.score - 25);
      }
    } else {
      this.overspeed = false;
      this.overspeedTimer = 0;
    }

    // 7. Automatic trilingual announcement shortly after departing stop
    if (!this.startDepartAnnounced && this.lapDistance > 14.0) {
      this.startDepartAnnounced = true;
      const nxt = this.getNextStop();
      if (nxt) {
        this.announcedStopIdx = this.nextStopIndex;
        this.callbacks.onAnnounceNextStop?.(nxt);
      }
    } else if (
      this.startDepartAnnounced &&
      this.announcedStopIdx !== this.nextStopIndex &&
      this.nextStopIndex < this.spline.stops.length &&
      this.speedMps > 1.5
    ) {
      this.announcedStopIdx = this.nextStopIndex;
      this.callbacks.onAnnounceNextStop?.(this.spline.stops[this.nextStopIndex]);
    }

    // 8. Missed-stop detection (> 14m past target stop line)
    const nxt = this.getNextStop();
    if (nxt) {
      const target = this.getTargetStopDist(nxt);
      if (this.noseDist > target + 14.0) {
        this.stopsMissed++;
        this.score = Math.max(0, this.score - 80);
        this.callbacks.onStopScored?.({
          stationRef: nxt.stationRef,
          nameZh: nxt.nameZh,
          nameEn: nxt.nameEn,
          errorMeters: this.noseDist - target,
          gradeLabel: '過站',
          points: -80,
        });
        if (this.nextStopIndex >= this.spline.stops.length - 1) {
          this.finishTrip();
          return;
        }
        this.nextStopIndex++;
      }
    }
  }

  private finishTrip(): void {
    this.tripFinished = true;
    this.speedMps = 0;
    this.effortMps2 = 0;
    this.accelMps2 = 0;
    this.overspeed = false;
    this.notchIndex = NOTCH_NEUTRAL_INDEX;
    this.callbacks.onTripFinished?.(this.getTripSummary());
  }

  public getTripSummary(): TripSummary {
    const avgErr = this.errorCount > 0 ? this.totalAbsError / this.errorCount : 0;
    const maxPossible = Math.max(100, this.totalStopCountInTrip * 100);
    const ratio = this.score / maxPossible;
    let rank: TripSummary['rank'] = 'D';
    const clean = this.signalViolations === 0 && this.stopsMissed === 0 && this.overspeedViolations === 0;
    if (ratio >= 0.9 && clean) rank = 'S';
    else if (ratio >= 0.78) rank = 'A';
    else if (ratio >= 0.6) rank = 'B';
    else if (ratio >= 0.4) rank = 'C';

    return {
      routeRef: this.spline.routeRef,
      fromZh: this.spline.stops[this.startStopIndex].nameZh,
      toZh: this.spline.stops[this.spline.stops.length - 1].nameZh,
      elapsedSec: this.elapsedSec,
      stopsServed: this.stopsServed,
      stopsMissed: this.stopsMissed,
      avgErrorMeters: avgErr,
      overspeedViolations: this.overspeedViolations,
      signalViolations: this.signalViolations,
      totalScore: Math.round(this.score),
      rank,
    };
  }
}
