import type { CameraMode } from '../train/LRVModel';
import {
  NOTCH_EB_INDEX, NOTCH_LABELS, NOTCH_NEUTRAL_INDEX, type StopScoreEvent, type TripSummary,
} from '../train/LRVPhysics';
import { ICONS } from './icons';
import { DISPLAY_H, DISPLAY_W, drawInfoDisplay, drawSpeedometer, type DriveState } from './instruments';

export interface DrivingHUDCallbacks {
  onSetNotch: (idx: number) => void;
  onBell: () => void;
  onToggleDoors: () => void;
  onCycleCamera: () => void;
  onToggleMute: () => void;
  onOpenMenu: () => void;
  onRestart: () => void;
}

export interface PerfReadout {
  fps: number;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  loadedChunks: number;
}

export type NoteTone = 'ok' | 'warn' | 'bad';

const CAMERA_NAMES: Record<CameraMode, string> = { cab: '駕駛室', chase: '跟車', trackside: '路軌旁', freefly: '自由飛行' };

const KEY_HELP: [string, string][] = [
  ['W  /  ↑', '主控手柄推前一級'],
  ['S  /  ↓', '主控手柄拉後一級'],
  ['X', '手柄回空檔 N'],
  ['E', '緊急制動'],
  ['O', '開門、關門'],
  ['空白鍵', '響鈴'],
  ['L', '車頭燈'],
  ['P', '水撥'],
  ['B', '重播下一站廣播'],
  ['C', '轉換視角'],
  ['M', '靜音'],
  ['R', '由頭開始這一程'],
  ['Esc', '返回選單'],
  ['拖動畫面', '在駕駛室內望左望右'],
];

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, parent?: HTMLElement): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  e.className = cls;
  parent?.appendChild(e);
  return e;
};

/**
 * What floats over the picture. Inside the cab the desk itself carries the instruments,
 * so only messages and a few tools appear here; outside views get copies of the same instruments.
 */
export class DrivingHUD {
  private readonly root: HTMLDivElement;
  private readonly signEl: HTMLDivElement;
  private readonly noteEl: HTMLDivElement;
  private readonly perfEl: HTMLDivElement;
  private readonly deskEl: HTMLDivElement;
  private readonly dial: CanvasRenderingContext2D;
  private readonly display: CanvasRenderingContext2D;
  private readonly camBtn: HTMLButtonElement;
  private readonly muteBtn: HTMLButtonElement;
  private readonly leverEl: HTMLDivElement;
  private readonly gripEl: HTMLDivElement;
  private readonly leverMarks: HTMLSpanElement[] = [];
  private readonly doorBtn: HTMLButtonElement;
  private readonly helpEl: HTMLDivElement;
  private readonly summaryEl: HTMLDivElement;
  private readonly portraitHintEl: HTMLDivElement;

  private noteTimer = 0;
  private signTimer = 0;
  private drawTimer = 0;
  private perfTimer = 0;
  private shownNotch = -1;
  private shownMuted: boolean | null = null;

  constructor(container: HTMLElement, isTouch: boolean, callbacks: DrivingHUDCallbacks) {
    this.root = el('div', 'hud hidden', container);
    this.root.classList.toggle('is-touch', isTouch);

    const top = el('div', 'hud-top', this.root);
    this.signEl = el('div', 'hud-sign hidden', top);
    this.signEl.setAttribute('role', 'status');
    this.noteEl = el('div', 'hud-note hidden', top);
    this.noteEl.setAttribute('role', 'status');

    const tools = el('div', 'hud-tools', this.root);
    const tool = (id: string, icon: string, name: string, onClick: () => void): HTMLButtonElement => {
      const b = el('button', 'orb', tools);
      b.type = 'button';
      b.id = id;
      b.innerHTML = icon;
      b.title = name;
      b.setAttribute('aria-label', name);
      b.addEventListener('click', onClick);
      return b;
    };
    this.camBtn = tool('hud-cam-btn', ICONS.camera, '轉換視角 (C)', callbacks.onCycleCamera);
    this.muteBtn = tool('hud-mute-btn', ICONS.soundOn, '靜音 (M)', callbacks.onToggleMute);
    tool('hud-help-btn', ICONS.keys, '操作說明 (H)', () => this.toggleHelp());
    tool('hud-menu-btn', ICONS.menu, '選單 (Esc)', callbacks.onOpenMenu);

    // Copies of the desk instruments for the outside views
    this.deskEl = el('div', 'hud-desk', this.root);
    const dialCanvas = el('canvas', 'hud-dial', this.deskEl);
    dialCanvas.width = 384;
    dialCanvas.height = 384;
    this.dial = dialCanvas.getContext('2d')!;
    const displayCanvas = el('canvas', 'hud-display', this.deskEl);
    displayCanvas.width = DISPLAY_W;
    displayCanvas.height = DISPLAY_H;
    this.display = displayCanvas.getContext('2d')!;

    // Master controller for fingers
    this.leverEl = el('div', 'lever', this.root);
    this.leverEl.id = 'hud-lever';
    this.leverEl.setAttribute('role', 'slider');
    this.leverEl.setAttribute('aria-label', '主控手柄');
    this.leverEl.setAttribute('aria-orientation', 'vertical');
    this.leverEl.setAttribute('aria-valuemin', '0');
    this.leverEl.setAttribute('aria-valuemax', String(NOTCH_LABELS.length - 1));
    el('div', 'lever-slot', this.leverEl);
    NOTCH_LABELS.forEach((label, i) => {
      const mark = el('span', 'lever-mark', this.leverEl);
      mark.textContent = label;
      mark.style.setProperty('--at', String(i / (NOTCH_LABELS.length - 1)));
      mark.dataset.kind = i === NOTCH_EB_INDEX ? 'eb' : i < NOTCH_NEUTRAL_INDEX ? 'brake' : i === NOTCH_NEUTRAL_INDEX ? 'idle' : 'power';
      this.leverMarks.push(mark);
    });
    this.gripEl = el('div', 'lever-grip', this.leverEl);
    const readNotch = (e: PointerEvent) => {
      const r = this.leverEl.getBoundingClientRect();
      const pad = 24;
      const t = 1 - (e.clientY - r.top - pad) / (r.height - pad * 2);
      callbacks.onSetNotch(Math.round(Math.max(0, Math.min(1, t)) * (NOTCH_LABELS.length - 1)));
    };
    this.leverEl.addEventListener('pointerdown', (e) => {
      this.leverEl.setPointerCapture(e.pointerId);
      readNotch(e);
    });
    this.leverEl.addEventListener('pointermove', (e) => {
      if (this.leverEl.hasPointerCapture(e.pointerId)) readNotch(e);
    });

    const actions = el('div', 'hud-actions', this.root);
    const action = (id: string, icon: string, name: string, onClick: () => void): HTMLButtonElement => {
      const b = el('button', 'orb big', actions);
      b.type = 'button';
      b.id = id;
      b.innerHTML = `${icon}<span>${name}</span>`;
      b.addEventListener('click', onClick);
      return b;
    };
    action('hud-bell-btn', ICONS.bell, '響鈴', callbacks.onBell);
    this.doorBtn = action('hud-door-btn', ICONS.doors, '車門', callbacks.onToggleDoors);
    action('hud-eb-btn', ICONS.stop, '緊急', () => callbacks.onSetNotch(NOTCH_EB_INDEX)).classList.add('danger');

    this.perfEl = el('div', 'hud-perf hidden', this.root);

    this.helpEl = el('div', 'hud-help hidden', this.root);
    this.helpEl.innerHTML = `<h2>操作</h2><dl>${KEY_HELP.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
      <p>駕駛室內的手柄同掣全部可以直接撳、直接拉。</p>`;
    this.helpEl.addEventListener('click', () => this.toggleHelp());

    this.summaryEl = el('div', 'report hidden', this.root);
    this.summaryEl.addEventListener('click', (e) => {
      const act = (e.target as HTMLElement).closest<HTMLElement>('[data-action]')?.dataset.action;
      if (act === 'replay') callbacks.onRestart();
      else if (act === 'menu') callbacks.onOpenMenu();
    });

    this.portraitHintEl = el('div', 'portrait-hint', this.root);
    this.portraitHintEl.innerHTML = '<span>將手機打橫，可以睇到成個駕駛枱。</span><button type="button" class="text-link">知道</button>';
    this.portraitHintEl.querySelector('button')!.addEventListener('click', () => this.portraitHintEl.remove());

    // A clicked button must not keep the focus, or the space bar would press it again
    this.root.addEventListener('click', (e) => (e.target as HTMLElement).closest('button')?.blur());
  }

  public show(): void {
    this.root.classList.remove('hidden');
  }

  public hide(): void {
    this.root.classList.add('hidden');
    this.helpEl.classList.add('hidden');
  }

  public toggleHelp(): void {
    this.helpEl.classList.toggle('hidden');
  }

  public setInCab(inCab: boolean, mode: CameraMode): void {
    this.root.classList.toggle('in-cab', inCab);
    this.camBtn.title = `視角：${CAMERA_NAMES[mode]} (C)`;
  }

  public showNote(text: string, tone: NoteTone = 'ok', seconds = 3.2): void {
    this.noteEl.textContent = text;
    this.noteEl.className = `hud-note ${tone}`;
    this.noteTimer = seconds;
  }

  /** Passenger information sign, shown while the announcement plays. */
  public showAnnouncement(zh: string, en: string): void {
    this.signEl.replaceChildren();
    el('span', '', this.signEl).textContent = zh;
    el('span', 'en', this.signEl).textContent = en;
    this.signEl.classList.remove('hidden');
    this.signTimer = 8;
  }

  public clearMessages(): void {
    this.noteTimer = 0;
    this.signTimer = 0;
    this.noteEl.classList.add('hidden');
    this.signEl.classList.add('hidden');
  }

  public showStopScore(ev: StopScoreEvent): void {
    if (ev.gradeLabel === '過站') {
      this.showNote(`${ev.nameZh}過站未停，扣 ${Math.abs(ev.points)} 分`, 'bad', 4);
      return;
    }
    const off = Math.abs(ev.errorMeters);
    const where = off < 0.05 ? '啱啱好' : `${ev.errorMeters > 0 ? '過咗' : '差'} ${off.toFixed(1)} 米`;
    this.showNote(`${ev.nameZh}　${ev.gradeLabel}，${where}，加 ${ev.points} 分`, ev.points >= 85 ? 'ok' : 'warn', 4);
  }

  public showSummary(s: TripSummary): void {
    const mins = Math.floor(s.elapsedSec / 60);
    const secs = String(Math.floor(s.elapsedSec % 60)).padStart(2, '0');
    const rows: [string, string][] = [
      ['行車時間', `${mins}:${secs}`],
      ['已停靠', `${s.stopsServed} 站`],
      ['過站未停', `${s.stopsMissed} 站`],
      ['平均停站誤差', `${s.avgErrorMeters.toFixed(2)} 米`],
      ['超速', `${s.overspeedViolations} 次`],
      ['衝訊號或追撞', `${s.signalViolations} 次`],
      ['總分', String(s.totalScore)],
    ];
    this.summaryEl.innerHTML = `
      <div class="report-body">
        <p class="report-route">${s.routeRef}　${s.fromZh} → ${s.toZh}</p>
        <h2>行車報告<span class="report-rank">${s.rank}</span></h2>
        <table>${rows.map(([k, v]) => `<tr><th scope="row">${k}</th><td>${v}</td></tr>`).join('')}</table>
        <div class="report-actions">
          <button type="button" class="capsule" data-action="replay">再開一次</button>
          <button type="button" class="text-link" data-action="menu">揀另一條路線</button>
        </div>
      </div>`;
    this.helpEl.classList.add('hidden');
    this.clearMessages();
    this.root.classList.add('reporting');
    this.summaryEl.classList.remove('hidden');
  }

  public hideSummary(): void {
    this.summaryEl.classList.add('hidden');
    this.root.classList.remove('reporting');
  }

  public update(st: DriveState, muted: boolean, perf: PerfReadout | null, dt: number): void {
    if (this.noteTimer > 0 && (this.noteTimer -= dt) <= 0) this.noteEl.classList.add('hidden');
    if (this.signTimer > 0 && (this.signTimer -= dt) <= 0) this.signEl.classList.add('hidden');

    if (this.shownNotch !== st.notchIndex) {
      this.shownNotch = st.notchIndex;
      this.gripEl.style.setProperty('--at', String(st.notchIndex / (NOTCH_LABELS.length - 1)));
      this.leverEl.setAttribute('aria-valuenow', String(st.notchIndex));
      this.leverEl.setAttribute('aria-valuetext', NOTCH_LABELS[st.notchIndex]);
      this.leverMarks.forEach((m, i) => m.classList.toggle('on', i === st.notchIndex));
    }
    if (this.shownMuted !== muted) {
      this.shownMuted = muted;
      this.muteBtn.innerHTML = muted ? ICONS.soundOff : ICONS.soundOn;
    }
    this.doorBtn.classList.toggle('ready', st.canOpenDoors || (st.doorState === 'open' && st.boardingTimer <= 0));

    this.drawTimer -= dt;
    if (this.drawTimer <= 0 && this.deskEl.offsetParent !== null) {
      this.drawTimer = 0.07;
      drawSpeedometer(this.dial, 384, st, true);
      drawInfoDisplay(this.display, st);
    }

    this.perfEl.classList.toggle('hidden', !perf);
    this.perfTimer -= dt;
    if (perf && this.perfTimer <= 0) {
      this.perfTimer = 0.4;
      this.perfEl.textContent = `${perf.fps.toFixed(0)} fps　${perf.drawCalls} calls　${(perf.triangles / 1000).toFixed(0)}k tris　${perf.geometries} geo　${perf.textures} tex　${perf.loadedChunks} chunks`;
    }
  }

  public dispose(): void {
    this.root.remove();
  }
}
