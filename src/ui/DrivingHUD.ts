import type { UpcomingSignalInfo } from '../rail/SignalAndAISystem';
import type { CameraMode } from '../train/LRVModel';
import { NOTCH_LABELS, type DoorState, type StopScoreEvent, type TripSummary } from '../train/LRVPhysics';

export interface DrivingHUDCallbacks {
  onNotchChange: (delta: number) => void;
  onSetNotch: (idx: number) => void;
  onBell: () => void;
  onToggleDoors: () => void;
  onCycleCamera: () => void;
  onToggleHeadlights: () => void;
  onToggleMute: () => void;
  onVolumeChange: (v: number) => void;
  onOpenMenu: () => void;
  onRestart: () => void;
  onToggleDebug: () => void;
}

export interface DrivingHUDState {
  routeRef: string;
  routeColor: string;
  destZh: string;
  speedKmh: number;
  speedLimitKmh: number;
  overspeed: boolean;
  notchIndex: number;
  doorState: DoorState;
  boardingTimer: number;
  canOpenDoors: boolean;
  stopErrorMeters: number | null;
  interlockBlocked: boolean;
  nextStopNameZh: string;
  nextStopNameEn: string;
  nextStopDistM: number;
  isInterchange: boolean;
  upcomingSignal: UpcomingSignalInfo | null;
  score: number;
  signalViolations: number;
  overspeedViolations: number;
  cameraMode: CameraMode;
  headlightsOn: boolean;
  muted: boolean;
  showDebug: boolean;
  fps: number;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  loadedChunks: number;
  railSectors: number;
  loadedStations: number;
  aiTrains: number;
}

const CAM_LABELS: Record<CameraMode, string> = {
  cab: '駕駛室',
  chase: '跟隨',
  trackside: '路旁',
  freefly: '自由',
};

export class DrivingHUD {
  private readonly root: HTMLDivElement;
  private readonly marqueeEl: HTMLDivElement;
  private readonly subtitleEl: HTMLDivElement;
  private readonly debugEl: HTMLDivElement;
  private readonly speedValEl: HTMLDivElement;
  private readonly limitBadgeEl: HTMLDivElement;
  private readonly signalEl: HTMLDivElement;
  private readonly doorEl: HTMLDivElement;
  private readonly scoreEl: HTMLDivElement;
  private readonly notchBarEl: HTMLDivElement;
  private readonly notchBtns: HTMLButtonElement[] = [];
  private readonly toastEl: HTMLDivElement;
  private readonly summaryEl: HTMLDivElement;
  private readonly camBtn: HTMLButtonElement;
  private readonly lightBtn: HTMLButtonElement;
  private readonly muteBtn: HTMLButtonElement;
  private readonly doorTouchBtn: HTMLButtonElement;
  private readonly portraitHintEl: HTMLDivElement;

  private toastTimer = 0;
  private subtitleTextZh = '';
  private subtitleTextEn = '';
  private subtitleIsXfer = false;
  private subtitleTimer = 0;

  constructor(container: HTMLElement, callbacks: DrivingHUDCallbacks) {
    this.root = document.createElement('div');
    this.root.className = 'dh-root hidden';

    // Top-left compact toggleable Debug Telemetry readout
    this.debugEl = document.createElement('div');
    this.debugEl.className = 'dh-debug';
    this.root.appendChild(this.debugEl);

    // Top-center MTR LED Marquee
    const topCenter = document.createElement('div');
    topCenter.className = 'dh-marquee-wrap';
    this.marqueeEl = document.createElement('div');
    this.marqueeEl.className = 'dh-marquee-main';
    this.subtitleEl = document.createElement('div');
    this.subtitleEl.className = 'dh-subtitle hidden';
    topCenter.appendChild(this.marqueeEl);
    topCenter.appendChild(this.subtitleEl);
    this.root.appendChild(topCenter);

    // Top-right quick toolbar
    const topRight = document.createElement('div');
    topRight.className = 'dh-top-actions';

    this.camBtn = document.createElement('button');
    this.camBtn.type = 'button';
    this.camBtn.className = 'dh-pill-btn';
    this.camBtn.id = 'hud-cam-btn';
    this.camBtn.addEventListener('click', callbacks.onCycleCamera);

    this.lightBtn = document.createElement('button');
    this.lightBtn.type = 'button';
    this.lightBtn.className = 'dh-pill-btn';
    this.lightBtn.id = 'hud-light-btn';
    this.lightBtn.addEventListener('click', callbacks.onToggleHeadlights);

    this.muteBtn = document.createElement('button');
    this.muteBtn.type = 'button';
    this.muteBtn.className = 'dh-pill-btn';
    this.muteBtn.id = 'hud-mute-btn';
    this.muteBtn.addEventListener('click', callbacks.onToggleMute);

    const volInput = document.createElement('input');
    volInput.type = 'range';
    volInput.min = '0';
    volInput.max = '1';
    volInput.step = '0.05';
    volInput.value = '0.7';
    volInput.className = 'dh-vol-slider';
    volInput.title = '音量';
    volInput.addEventListener('input', () => callbacks.onVolumeChange(Number(volInput.value)));

    const dbgBtn = document.createElement('button');
    dbgBtn.type = 'button';
    dbgBtn.className = 'dh-pill-btn';
    dbgBtn.textContent = 'FPS';
    dbgBtn.addEventListener('click', callbacks.onToggleDebug);

    const rstBtn = document.createElement('button');
    rstBtn.type = 'button';
    rstBtn.className = 'dh-pill-btn';
    rstBtn.id = 'hud-restart-btn';
    rstBtn.textContent = '重置 R';
    rstBtn.addEventListener('click', callbacks.onRestart);

    const menuBtn = document.createElement('button');
    menuBtn.type = 'button';
    menuBtn.className = 'dh-pill-btn primary';
    menuBtn.id = 'hud-menu-btn';
    menuBtn.textContent = '路線選單';
    menuBtn.addEventListener('click', callbacks.onOpenMenu);

    topRight.append(this.camBtn, this.lightBtn, this.muteBtn, volInput, dbgBtn, rstBtn, menuBtn);
    this.root.appendChild(topRight);

    // Center Stop Accuracy / Warning Toast
    this.toastEl = document.createElement('div');
    this.toastEl.className = 'dh-toast hidden';
    this.root.appendChild(this.toastEl);

    // Bottom-left touch Master Controller controls
    const leftTouch = document.createElement('div');
    leftTouch.className = 'dh-touch-left';
    const upBtn = document.createElement('button');
    upBtn.type = 'button';
    upBtn.className = 'dh-touch-btn accel';
    upBtn.textContent = '+ 加速 (W)';
    upBtn.addEventListener('click', () => callbacks.onNotchChange(1));

    const nBtn = document.createElement('button');
    nBtn.type = 'button';
    nBtn.className = 'dh-touch-btn';
    nBtn.textContent = 'N 滑行 (X)';
    nBtn.addEventListener('click', () => callbacks.onSetNotch(5));

    const dnBtn = document.createElement('button');
    dnBtn.type = 'button';
    dnBtn.className = 'dh-touch-btn brake';
    dnBtn.textContent = '- 減速 (S)';
    dnBtn.addEventListener('click', () => callbacks.onNotchChange(-1));
    leftTouch.append(upBtn, nBtn, dnBtn);
    this.root.appendChild(leftTouch);

    // Bottom-center driver instrument strip
    const consoleWrap = document.createElement('div');
    consoleWrap.className = 'dh-console';

    const speedCol = document.createElement('div');
    speedCol.className = 'dh-speed-col';
    this.speedValEl = document.createElement('div');
    this.speedValEl.className = 'dh-speed-val';
    this.limitBadgeEl = document.createElement('div');
    this.limitBadgeEl.className = 'dh-limit-badge';
    speedCol.append(this.speedValEl, this.limitBadgeEl);

    const midCol = document.createElement('div');
    midCol.className = 'dh-mid-col';
    const statusRow = document.createElement('div');
    statusRow.className = 'dh-status-row';
    this.signalEl = document.createElement('div');
    this.signalEl.className = 'dh-signal-box';
    this.doorEl = document.createElement('div');
    this.doorEl.className = 'dh-door-badge';
    this.scoreEl = document.createElement('div');
    this.scoreEl.className = 'dh-score-badge';
    statusRow.append(this.signalEl, this.doorEl, this.scoreEl);

    this.notchBarEl = document.createElement('div');
    this.notchBarEl.className = 'dh-notch-bar';
    NOTCH_LABELS.forEach((lbl, idx) => {
      const nb = document.createElement('button');
      nb.type = 'button';
      nb.className = 'dh-notch-btn';
      nb.textContent = lbl;
      nb.addEventListener('click', () => callbacks.onSetNotch(idx));
      this.notchBtns.push(nb);
      this.notchBarEl.appendChild(nb);
    });
    midCol.append(statusRow, this.notchBarEl);

    consoleWrap.append(speedCol, midCol);
    this.root.appendChild(consoleWrap);

    // Bottom-right touch action buttons
    const rightTouch = document.createElement('div');
    rightTouch.className = 'dh-touch-right';

    const bellBtn = document.createElement('button');
    bellBtn.type = 'button';
    bellBtn.className = 'dh-touch-btn bell';
    bellBtn.id = 'hud-bell-btn';
    bellBtn.textContent = '叮叮 (Space)';
    bellBtn.addEventListener('click', callbacks.onBell);

    this.doorTouchBtn = document.createElement('button');
    this.doorTouchBtn.type = 'button';
    this.doorTouchBtn.className = 'dh-touch-btn door';
    this.doorTouchBtn.id = 'hud-door-btn';
    this.doorTouchBtn.textContent = '開關車門 (O)';
    this.doorTouchBtn.addEventListener('click', callbacks.onToggleDoors);

    const ebBtn = document.createElement('button');
    ebBtn.type = 'button';
    ebBtn.className = 'dh-touch-btn eb';
    ebBtn.id = 'hud-eb-btn';
    ebBtn.textContent = '緊急制動 (E)';
    ebBtn.addEventListener('click', () => callbacks.onSetNotch(0));

    rightTouch.append(bellBtn, this.doorTouchBtn, ebBtn);
    this.root.appendChild(rightTouch);

    // Trip Completion Summary Modal
    this.summaryEl = document.createElement('div');
    this.summaryEl.className = 'dh-summary hidden';
    this.root.appendChild(this.summaryEl);

    container.appendChild(this.root);

    // Lightweight dismissible portrait orientation suggestion for iPhone/phones
    this.portraitHintEl = document.createElement('div');
    this.portraitHintEl.className = 'portrait-hint';
    this.portraitHintEl.innerHTML = `
      <span>建議將手機橫屏放置，以獲得最佳全螢幕駕駛視野。</span>
      <button type="button" class="portrait-hint-close">知道了</button>
    `;
    const closeHintBtn = this.portraitHintEl.querySelector('.portrait-hint-close') as HTMLButtonElement;
    closeHintBtn.addEventListener('click', () => {
      this.portraitHintEl.classList.add('dismissed');
    });
    container.appendChild(this.portraitHintEl);

    this.summaryEl.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      if (target.dataset.action === 'replay') {
        this.hideSummary();
        callbacks.onRestart();
      } else if (target.dataset.action === 'menu') {
        this.hideSummary();
        callbacks.onOpenMenu();
      }
    });
  }

  public show(): void {
    this.root.classList.remove('hidden');
  }

  public hide(): void {
    this.root.classList.add('hidden');
  }

  public showToast(text: string, tone: 'ok' | 'warn' | 'bad' = 'ok', durationSec = 3.2): void {
    this.toastEl.textContent = text;
    this.toastEl.className = `dh-toast ${tone}`;
    this.toastTimer = durationSec;
  }

  public showAnnouncementSubtitle(zh: string, en: string, isInterchange: boolean): void {
    this.subtitleTextZh = zh;
    this.subtitleTextEn = en;
    this.subtitleIsXfer = isInterchange;
    this.subtitleTimer = 7.5;
    this.subtitleEl.innerHTML = `${zh} <span class="en">${en}</span>${isInterchange ? ' <span class="xfer">屯馬綫轉乘</span>' : ''}`;
    this.subtitleEl.classList.remove('hidden');
  }

  public clearSubtitle(): void {
    this.subtitleTimer = 0;
    this.subtitleTextZh = '';
    this.subtitleTextEn = '';
    this.subtitleEl.textContent = '';
    this.subtitleEl.classList.add('hidden');
  }

  public showStopScore(ev: StopScoreEvent): void {
    const sign = ev.errorMeters >= 0 ? '+' : '';
    const tone = ev.gradeLabel === '過站' ? 'bad' : ev.gradeLabel === '完美' ? 'ok' : 'warn';
    const msg =
      ev.gradeLabel === '過站'
        ? `過站未停：${ev.nameZh} (${ev.points})`
        : `${ev.nameZh} 停站${ev.gradeLabel}！誤差 ${sign}${ev.errorMeters.toFixed(2)}m (+${ev.points})`;
    this.showToast(msg, tone, 3.6);
  }

  public showSummary(s: TripSummary): void {
    const mins = Math.floor(s.elapsedSec / 60);
    const secs = Math.floor(s.elapsedSec % 60);
    this.summaryEl.innerHTML = `
      <div class="dh-sum-card">
        <div class="dh-sum-rank">${s.rank}</div>
        <h2>行程完成 · ${s.routeRef} 綫 (${s.fromZh} → ${s.toZh})</h2>
        <div class="dh-sum-grid">
          <span>總行車時間</span><strong>${mins}分 ${String(secs).padStart(2, '0')}秒</strong>
          <span>成功停站 / 過站</span><strong>${s.stopsServed} / ${s.stopsMissed}</strong>
          <span>平均停站誤差</span><strong>${s.avgErrorMeters.toFixed(2)} m</strong>
          <span>超速 / 衝燈違規</span><strong>${s.overspeedViolations} / ${s.signalViolations}</strong>
          <span>總評分</span><strong>${s.totalScore} 分</strong>
        </div>
        <div class="dh-sum-btns">
          <button type="button" class="sm-seg-btn active" data-action="replay">再玩一次</button>
          <button type="button" class="sm-start-btn" data-action="menu">更換路線</button>
        </div>
      </div>
    `;
    this.summaryEl.classList.remove('hidden');
  }

  public hideSummary(): void {
    this.summaryEl.classList.add('hidden');
  }

  public update(st: DrivingHUDState, dt: number): void {
    if (this.toastTimer > 0) {
      this.toastTimer -= dt;
      if (this.toastTimer <= 0) this.toastEl.classList.add('hidden');
    }
    if (this.subtitleTimer > 0) {
      this.subtitleTimer -= dt;
      if (this.subtitleTimer <= 0 && this.subtitleTextZh) {
        this.subtitleEl.classList.add('hidden');
      } else if (this.subtitleIsXfer) {
        void this.subtitleTextEn;
      }
    }

    // Top-center LED marquee
    const routeTextCol = st.routeRef === '615' ? '#111827' : '#ffffff';
    this.marqueeEl.innerHTML = `
      <span class="m3-badge" style="background:${st.routeColor};color:${routeTextCol}">${st.routeRef}</span>
      <span class="dest">往 ${st.destZh}</span>
      <span class="sep">|</span>
      <span class="next">下一站：<strong>${st.nextStopNameZh}</strong> ${st.nextStopNameEn}</span>
      <span class="dist">${Math.max(0, Math.round(st.nextStopDistM))}m</span>
      ${st.isInterchange ? '<span class="xfer-pill">屯馬綫</span>' : ''}
    `;

    // Quick toolbar labels
    this.camBtn.textContent = `視角: ${CAM_LABELS[st.cameraMode]} (C)`;
    this.lightBtn.textContent = st.headlightsOn ? '燈: 開 (L)' : '燈: 關 (L)';
    this.muteBtn.textContent = st.muted ? '靜音' : '音效開';

    // Speed & limit
    this.speedValEl.textContent = `${Math.round(st.speedKmh)}`;
    this.speedValEl.classList.toggle('overspeed', st.overspeed);
    this.limitBadgeEl.textContent = `限速 ${Math.round(st.speedLimitKmh)}`;
    this.limitBadgeEl.classList.toggle('overspeed', st.overspeed);

    // Upcoming crossing signal aspect
    if (st.upcomingSignal) {
      const sym =
        st.upcomingSignal.aspectShown === 'proceed'
          ? '┃'
          : st.upcomingSignal.aspectShown === 'stop'
            ? '━'
            : '·';
      const cls = st.upcomingSignal.phase === 'stop' ? 'stop' : st.upcomingSignal.phase === 'flashing' ? 'flash' : 'go';
      this.signalEl.innerHTML = `<span class="sig-lens ${cls}">${sym}</span><span>${Math.round(st.upcomingSignal.distAhead)}m</span>`;
    } else {
      this.signalEl.innerHTML = '<span class="sig-lens go">┃</span><span>暢通</span>';
    }

    // Door & interlock status
    let doorLabel = '門已關';
    let doorCls = 'closed';
    if (st.doorState === 'opening') {
      doorLabel = '開門中…';
      doorCls = 'open';
    } else if (st.doorState === 'open') {
      doorLabel = st.boardingTimer > 0 ? `上落客 ${st.boardingTimer.toFixed(1)}s` : '可關門 (O)';
      doorCls = 'open';
    } else if (st.doorState === 'closing') {
      doorLabel = '關門中…';
      doorCls = 'open';
    } else if (st.canOpenDoors) {
      doorLabel = `可開門 (${st.stopErrorMeters !== null ? (st.stopErrorMeters >= 0 ? '+' : '') + st.stopErrorMeters.toFixed(1) + 'm' : ''})`;
      doorCls = 'ready';
    }
    if (st.interlockBlocked) {
      doorLabel = '⚠ 車門未關·互鎖禁止牽引';
      doorCls = 'warn';
    }
    this.doorEl.textContent = doorLabel;
    this.doorEl.className = `dh-door-badge ${doorCls}`;
    this.doorTouchBtn.classList.toggle('ready', st.canOpenDoors || (st.doorState === 'open' && st.boardingTimer <= 0));

    // Score & violations
    this.scoreEl.textContent = `${st.score}分 · 違規 ${st.signalViolations + st.overspeedViolations}`;

    // Active notch buttons
    for (let i = 0; i < this.notchBtns.length; i++) {
      const btn = this.notchBtns[i];
      const active = i === st.notchIndex;
      btn.classList.toggle('active', active);
      btn.dataset.kind = i === 0 ? 'eb' : i < 5 ? 'brake' : i === 5 ? 'neutral' : 'power';
    }

    // Debug telemetry
    this.debugEl.classList.toggle('hidden', !st.showDebug);
    if (st.showDebug) {
      const dcCls = st.drawCalls < 280 ? 'ok' : 'bad';
      this.debugEl.innerHTML = `
        <div>FPS <strong>${st.fps.toFixed(0)}</strong> · DC <strong class="${dcCls}">${st.drawCalls}</strong> · Tri <strong>${(st.triangles / 1000).toFixed(0)}k</strong></div>
        <div>Geo/Tex <strong>${st.geometries}/${st.textures}</strong> · 區塊 <strong>${st.loadedChunks}</strong> · 軌 <strong>${st.railSectors}</strong> · 站 <strong>${st.loadedStations}</strong> · AI <strong>${st.aiTrains}</strong></div>
      `;
    }
  }

  public dispose(): void {
    this.root.remove();
    this.portraitHintEl.remove();
  }
}
