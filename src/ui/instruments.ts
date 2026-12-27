import type { SignalPhase } from '../rail/SignalAndAISystem';
import { NOTCH_LABELS, type DoorState } from '../train/LRVPhysics';

/** Everything the driver's instruments show. Used by the desk in the cab and by the outside views. */
export interface DriveState {
  routeRef: string;
  routeColor: string;
  destZh: string;
  destEn: string;
  clock: string;
  speedKmh: number;
  speedLimitKmh: number;
  overspeed: boolean;
  notchIndex: number;
  emergencyLatched: boolean;
  effortMps2: number;
  doorState: DoorState;
  boardingTimer: number;
  canOpenDoors: boolean;
  interlockBlocked: boolean;
  stopErrorMeters: number | null;
  nextStopZh: string;
  nextStopEn: string;
  nextStopDistM: number;
  isInterchange: boolean;
  isTerminus: boolean;
  signal: { distAhead: number; phase: SignalPhase; lit: boolean } | null;
  limitsAhead: { from: number; to: number; limitKmh: number }[];
  leadGap: number | null;
  headlightsOn: boolean;
  wiperOn: boolean;
}

const SANS = '"PingFang HK", "PingFang TC", "Noto Sans TC", "Helvetica Neue", Arial, sans-serif';
const DIGITS = '"Helvetica Neue", "SF Pro Display", Arial, sans-serif';
const WHITE = '#eef1f2';
const GREY = '#93a0a8';
const AMBER = '#f5a524';
const RED = '#f0483e';
const GREEN = '#43c878';

export const DIAL_MAX = 80;
const A0 = Math.PI * 0.75;
const SWEEP = Math.PI * 1.5;
export const dialAngle = (kmh: number) => A0 + (Math.max(0, Math.min(DIAL_MAX + 2, kmh)) / DIAL_MAX) * SWEEP;

/** Analogue speedometer. The red arc starts at the speed limit in force. */
export function drawSpeedometer(ctx: CanvasRenderingContext2D, size: number, st: DriveState, withNeedle: boolean): void {
  const c = size / 2;
  const R = size * 0.47;
  ctx.clearRect(0, 0, size, size);
  const bg = ctx.createRadialGradient(c, c * 0.8, size * 0.05, c, c, R);
  bg.addColorStop(0, '#1d2023');
  bg.addColorStop(1, '#0b0c0e');
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.arc(c, c, R, 0, Math.PI * 2);
  ctx.fill();

  ctx.lineWidth = size * 0.026;
  ctx.strokeStyle = RED;
  ctx.beginPath();
  ctx.arc(c, c, R * 0.945, dialAngle(st.speedLimitKmh), A0 + SWEEP);
  ctx.stroke();

  for (let v = 0; v <= DIAL_MAX; v += 2) {
    const a = dialAngle(v);
    const major = v % 10 === 0;
    const r1 = R * (major ? 0.78 : 0.85);
    ctx.strokeStyle = major ? WHITE : '#8d959a';
    ctx.lineWidth = size * (major ? 0.0085 : 0.004);
    ctx.beginPath();
    ctx.moveTo(c + Math.cos(a) * r1, c + Math.sin(a) * r1);
    ctx.lineTo(c + Math.cos(a) * R * 0.91, c + Math.sin(a) * R * 0.91);
    ctx.stroke();
    if (major) {
      ctx.fillStyle = WHITE;
      ctx.font = `600 ${size * 0.082}px ${DIGITS}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(v), c + Math.cos(a) * R * 0.635, c + Math.sin(a) * R * 0.635);
    }
  }
  ctx.fillStyle = GREY;
  ctx.font = `500 ${size * 0.052}px ${DIGITS}`;
  ctx.fillText('km/h', c, c - R * 0.3);

  ctx.font = `700 ${size * 0.13}px ${DIGITS}`;
  ctx.fillStyle = st.overspeed ? RED : WHITE;
  ctx.fillText(String(Math.round(st.speedKmh)), c, c + R * 0.42);
  ctx.font = `600 ${size * 0.054}px ${SANS}`;
  ctx.fillStyle = st.overspeed ? RED : AMBER;
  ctx.fillText(`限速 ${Math.round(st.speedLimitKmh)}`, c, c + R * 0.7);

  if (withNeedle) {
    const a = dialAngle(st.speedKmh);
    ctx.strokeStyle = '#ff6a2b';
    ctx.lineWidth = size * 0.014;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(c - Math.cos(a) * R * 0.14, c - Math.sin(a) * R * 0.14);
    ctx.lineTo(c + Math.cos(a) * R * 0.83, c + Math.sin(a) * R * 0.83);
    ctx.stroke();
    ctx.fillStyle = '#24272a';
    ctx.beginPath();
    ctx.arc(c, c, R * 0.09, 0, Math.PI * 2);
    ctx.fill();
  }
}

function fitText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, maxW: number, px: number, weight: number, family: string): void {
  ctx.font = `${weight} ${px}px ${family}`;
  const w = ctx.measureText(text).width;
  if (w > maxW) ctx.font = `${weight} ${(px * maxW) / w}px ${family}`;
  ctx.fillText(text, x, y);
}

const STRIP_RANGE = 400;

function drawTrackAhead(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, st: DriveState): void {
  // Square-root scale: the next hundred metres matter most
  const at = (m: number) => x + Math.sqrt(Math.max(0, Math.min(1, m / STRIP_RANGE))) * w;
  const top = y;
  const railY = y + 96;

  ctx.textBaseline = 'middle';
  for (const z of st.limitsAhead) {
    const x0 = at(z.from);
    const x1 = at(z.to);
    const slower = z.limitKmh < st.speedLimitKmh;
    const h = 18 + (z.limitKmh / 70) * 44;
    ctx.fillStyle = z.from === 0 ? 'rgba(147,160,168,0.24)' : slower ? 'rgba(245,165,36,0.3)' : 'rgba(147,160,168,0.14)';
    ctx.fillRect(x0, railY - h, Math.max(2, x1 - x0 - 3), h);
    if (x1 - x0 > 46) {
      ctx.fillStyle = slower ? AMBER : WHITE;
      ctx.font = `700 34px ${DIGITS}`;
      ctx.textAlign = 'left';
      ctx.fillText(String(z.limitKmh), x0 + 8, railY - h - 20);
    }
  }
  ctx.fillStyle = '#5d6970';
  ctx.fillRect(x, railY, w, 5);

  if (st.nextStopDistM > 0 && st.nextStopDistM < STRIP_RANGE) {
    const sx = at(st.nextStopDistM);
    ctx.fillStyle = WHITE;
    ctx.fillRect(sx - 3, top + 4, 6, railY - top);
    ctx.beginPath();
    ctx.moveTo(sx + 3, top + 4);
    ctx.lineTo(sx - 34, top + 20);
    ctx.lineTo(sx + 3, top + 36);
    ctx.fill();
  }
  if (st.leadGap !== null) {
    const lx = at(st.leadGap);
    ctx.fillStyle = RED;
    ctx.beginPath();
    ctx.roundRect(lx, railY - 30, 78, 28, 7);
    ctx.fill();
  }
  if (st.signal) {
    const gx = at(st.signal.distAhead);
    ctx.fillStyle = '#5d6970';
    ctx.fillRect(gx - 2, railY - 8, 4, 40);
    drawSignalHead(ctx, gx, railY + 46, 25, st.signal.phase, st.signal.lit);
  }
  ctx.fillStyle = '#ff6a2b';
  ctx.beginPath();
  ctx.moveTo(x - 4, railY - 17);
  ctx.lineTo(x + 20, railY + 2);
  ctx.lineTo(x - 4, railY + 21);
  ctx.fill();
}

/** Light Rail signal: white vertical bar = go, white horizontal bar = stop. */
export function drawSignalHead(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, phase: SignalPhase, lit: boolean): void {
  ctx.fillStyle = '#000';
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = phase === 'stop' ? RED : phase === 'flashing' ? AMBER : '#5d6970';
  ctx.lineWidth = r * 0.17;
  ctx.stroke();
  if (!lit) return;
  ctx.fillStyle = '#fff';
  if (phase === 'stop') ctx.fillRect(x - r * 0.62, y - r * 0.17, r * 1.24, r * 0.34);
  else ctx.fillRect(x - r * 0.17, y - r * 0.62, r * 0.34, r * 1.24);
}

function drawStopGauge(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, st: DriveState): void {
  const remain = st.nextStopDistM;
  const range = remain > 14 ? 50 : 8;
  const zeroX = x + w * 0.78;
  const scale = (w * 0.78) / range;
  ctx.fillStyle = 'rgba(67,200,120,0.32)';
  const half = Math.min(1.5 * scale, w * 0.2);
  ctx.fillRect(zeroX - half, y + 26, half * 2, 62);
  ctx.fillStyle = '#5d6970';
  ctx.fillRect(x, y + 88, w, 4);
  const step = range === 50 ? 10 : 2;
  ctx.textAlign = 'center';
  for (let m = 0; m <= range; m += step) {
    const tx = zeroX - m * scale;
    ctx.fillStyle = '#93a0a8';
    ctx.fillRect(tx - 1.5, y + 76, 3, 14);
    ctx.font = `600 32px ${DIGITS}`;
    ctx.fillText(String(m), tx, y + 116);
  }
  ctx.fillStyle = WHITE;
  ctx.fillRect(zeroX - 3, y + 8, 6, 82);
  const nx = Math.max(x + 6, Math.min(x + w - 6, zeroX - remain * scale));
  ctx.fillStyle = Math.abs(remain) <= 1.5 ? GREEN : '#ff6a2b';
  ctx.beginPath();
  ctx.moveTo(nx, y + 86);
  ctx.lineTo(nx - 20, y + 48);
  ctx.lineTo(nx + 20, y + 48);
  ctx.fill();
}

export const DISPLAY_W = 1024;
export const DISPLAY_H = 640;

/** The train information screen. */
export function drawInfoDisplay(ctx: CanvasRenderingContext2D, st: DriveState): void {
  const W = DISPLAY_W;
  const H = DISPLAY_H;
  const M = 40;
  ctx.fillStyle = '#080b0e';
  ctx.fillRect(0, 0, W, H);

  // Route, destination, clock
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.font = `700 52px ${DIGITS}`;
  const rw = ctx.measureText(st.routeRef).width + 36;
  ctx.fillStyle = st.routeColor;
  ctx.beginPath();
  ctx.roundRect(M, 26, rw, 66, 14);
  ctx.fill();
  ctx.fillStyle = st.routeRef === '615' ? '#15181b' : '#fff';
  ctx.fillText(st.routeRef, M + 18, 61);
  ctx.fillStyle = WHITE;
  fitText(ctx, `往 ${st.destZh}`, M + rw + 24, 60, 420, 46, 600, SANS);
  ctx.textAlign = 'right';
  ctx.fillStyle = GREY;
  ctx.font = `600 46px ${DIGITS}`;
  ctx.fillText(st.clock, W - M, 60);

  // Next stop and distance
  const atPlatform = st.doorState !== 'closed';
  ctx.textAlign = 'left';
  ctx.fillStyle = GREY;
  ctx.font = `500 36px ${SANS}`;
  ctx.fillText(atPlatform ? '現時停靠' : st.isTerminus ? '終點站' : '下一站', M, 146);
  ctx.fillStyle = WHITE;
  fitText(ctx, st.nextStopZh, M, 218, 590, 92, 700, SANS);
  ctx.fillStyle = '#bcc6cb';
  fitText(ctx, st.nextStopEn + (st.isInterchange ? '  ·  轉乘屯馬綫' : ''), M, 290, 640, 38, 500, SANS);

  ctx.textAlign = 'right';
  const near = st.nextStopDistM < 60;
  const dist = near ? st.nextStopDistM.toFixed(1) : String(Math.round(st.nextStopDistM / 10) * 10);
  ctx.fillStyle = near && Math.abs(st.nextStopDistM) <= 1.5 ? GREEN : WHITE;
  ctx.font = `700 104px ${DIGITS}`;
  if (!atPlatform) {
    ctx.fillText(dist, W - M - 56, 218);
    ctx.fillStyle = GREY;
    ctx.font = `600 44px ${DIGITS}`;
    ctx.fillText('m', W - M, 236);
  }

  if (near && !atPlatform) drawStopGauge(ctx, M + 6, 336, W - M * 2 - 12, st);
  else drawTrackAhead(ctx, M + 6, 340, W - M * 2 - 12, st);

  // Status line. One message only: the most urgent.
  const [msg, tone] = statusMessage(st);
  ctx.fillStyle = tone === 'bad' ? RED : tone === 'warn' ? AMBER : tone === 'ok' ? '#1c4b32' : '#151b20';
  ctx.fillRect(0, H - 104, W, 104);
  ctx.fillStyle = tone === 'warn' ? '#1c1405' : '#fff';
  ctx.textAlign = 'left';
  fitText(ctx, msg, M, H - 52, W - M * 2 - 190, 48, 700, SANS);
  ctx.textAlign = 'right';
  ctx.font = `700 58px ${DIGITS}`;
  ctx.fillText(NOTCH_LABELS[st.notchIndex], W - M, H - 52);
}

export type StatusTone = 'idle' | 'ok' | 'warn' | 'bad';

export function statusMessage(st: DriveState): [string, StatusTone] {
  if (st.emergencyLatched) return ['緊急制動中，停定後可解除', 'bad'];
  if (st.interlockBlocked) return ['車門未關，牽引已鎖', 'bad'];
  if (st.overspeed) return [`超速，限速 ${Math.round(st.speedLimitKmh)}`, 'bad'];
  if (st.leadGap !== null && st.leadGap < 90) return [`前車 ${Math.round(st.leadGap)} 米`, 'warn'];
  if (st.doorState === 'opening') return ['車門開啟中', 'ok'];
  if (st.doorState === 'open') {
    return st.boardingTimer > 0 ? [`乘客上落中 ${Math.ceil(st.boardingTimer)} 秒`, 'ok'] : ['乘客已上車，可以關門', 'ok'];
  }
  if (st.doorState === 'closing') return ['車門關閉中', 'warn'];
  if (st.signal && st.signal.phase === 'stop' && st.signal.distAhead < 160) {
    return [`停車訊號 ${Math.round(st.signal.distAhead)} 米`, 'warn'];
  }
  if (st.canOpenDoors) return ['已停定，可以開門', 'ok'];
  const slower = st.limitsAhead.find((z) => z.from > 0 && z.limitKmh < st.speedLimitKmh);
  if (slower && slower.from < 260 && st.speedKmh > slower.limitKmh - 4) {
    return [`${Math.round(slower.from / 10) * 10} 米後限速 ${slower.limitKmh}`, 'warn'];
  }
  if (st.nextStopDistM < 200 && st.speedKmh > 5) return ['準備停站', 'idle'];
  return ['車門關妥', 'idle'];
}
