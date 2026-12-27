import type { StationInfoSummary } from '../rail/StationFactory';
import type { TrackNetworkStats } from '../rail/TrackNetworkBuilder';
import type { ChunkStats } from '../world/ChunkManager';
import type { TerrainStats } from '../world/TerrainSystem';
import type { LandmarkDef, LrtRoute, LrtStation } from '../world/types';

export interface DebugTelemetry {
  fps: number;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  camX: number;
  camY: number;
  camZ: number;
  targetGroundY: number;
  targetRawY: number;
  chunks: ChunkStats;
  terrain: TerrainStats;
  rail: TrackNetworkStats;
  loadedStations: number;
  totalStations: number;
  activeLandmark: LandmarkDef;
  landmarkGroundY: number;
  landmarkRawY: number;
}

const ARCH_LABELS: Record<LrtStation['archType'], string> = {
  elevated: '高架',
  podium_terminus: '商場總站',
  tsw_modern: '天水圍現代',
  ground_classic: '經典地面',
  compact_rural: '鄉郊精簡',
};

export interface OverlayCallbacks {
  onSelectLandmark: (lm: LandmarkDef) => void;
  onSelectRoute: (routeRef: string, dirIdx: number) => void;
  onSelectStation: (stationRef: string) => void;
}

export class DebugOverlay {
  private readonly root: HTMLDivElement;
  private readonly statsEl: HTMLDivElement;
  private readonly routeSelect: HTMLSelectElement;
  private readonly dirBtn: HTMLButtonElement;
  private readonly routeInfoEl: HTMLDivElement;
  private readonly stationSelect: HTMLSelectElement;
  private readonly stationInfoEl: HTMLDivElement;
  private readonly buttons = new Map<string, HTMLButtonElement>();
  private readonly routes: LrtRoute[];
  private readonly callbacks: OverlayCallbacks;
  private activeRouteRef: string;
  private activeRouteDir = 0;

  constructor(
    container: HTMLElement,
    landmarks: LandmarkDef[],
    initialLandmarkId: string,
    routes: LrtRoute[],
    stations: LrtStation[],
    initialRouteRef: string,
    callbacks: OverlayCallbacks,
  ) {
    this.routes = routes;
    this.callbacks = callbacks;
    this.activeRouteRef = initialRouteRef;

    this.root = document.createElement('div');
    this.root.className = 'm2-overlay';

    // Top-left Debug Telemetry HUD
    this.statsEl = document.createElement('div');
    this.statsEl.className = 'm2-debug-panel';
    this.root.appendChild(this.statsEl);

    // Top-right Milestone 3 Network & Station Inspector
    const m3Panel = document.createElement('div');
    m3Panel.className = 'm3-inspector-panel';

    const title = document.createElement('div');
    title.className = 'm2-title';
    title.textContent = '全線 11 條路線與 68 車站驗收';
    m3Panel.appendChild(title);

    // Route selector row
    const rLabel = document.createElement('label');
    rLabel.className = 'm3-label';
    rLabel.htmlFor = 'm3-route-select';
    rLabel.textContent = '路線高亮（11 條主線）';
    m3Panel.appendChild(rLabel);

    const rRow = document.createElement('div');
    rRow.className = 'm3-row';
    this.routeSelect = document.createElement('select');
    this.routeSelect.id = 'm3-route-select';
    this.routeSelect.className = 'm3-select';
    for (const r of routes) {
      const opt = document.createElement('option');
      opt.value = r.ref;
      opt.textContent = `${r.ref} 綫（${r.directions[0].fromZh} ${r.isCircular ? '循環' : '⇄'} ${r.directions[0].toZh}）`;
      if (r.ref === initialRouteRef) opt.selected = true;
      this.routeSelect.appendChild(opt);
    }
    this.routeSelect.addEventListener('change', () => {
      this.activeRouteRef = this.routeSelect.value;
      this.activeRouteDir = 0;
      this.updateRouteInfo();
      this.callbacks.onSelectRoute(this.activeRouteRef, this.activeRouteDir);
    });
    rRow.appendChild(this.routeSelect);

    this.dirBtn = document.createElement('button');
    this.dirBtn.type = 'button';
    this.dirBtn.id = 'm3-dir-btn';
    this.dirBtn.className = 'm3-dir-btn';
    this.dirBtn.textContent = '反向';
    this.dirBtn.addEventListener('click', () => {
      const r = this.routes.find((x) => x.ref === this.activeRouteRef);
      if (!r || r.directions.length <= 1) return;
      this.activeRouteDir = (this.activeRouteDir + 1) % r.directions.length;
      this.updateRouteInfo();
      this.callbacks.onSelectRoute(this.activeRouteRef, this.activeRouteDir);
    });
    rRow.appendChild(this.dirBtn);
    m3Panel.appendChild(rRow);

    this.routeInfoEl = document.createElement('div');
    this.routeInfoEl.className = 'm3-meta';
    m3Panel.appendChild(this.routeInfoEl);

    // Station selector row
    const sLabel = document.createElement('label');
    sLabel.className = 'm3-label';
    sLabel.htmlFor = 'm3-station-select';
    sLabel.textContent = '車站傳送（68 個車站）';
    m3Panel.appendChild(sLabel);

    this.stationSelect = document.createElement('select');
    this.stationSelect.id = 'm3-station-select';
    this.stationSelect.className = 'm3-select';
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = '— 選擇車站傳送至月台 —';
    this.stationSelect.appendChild(placeholder);

    const sortedStations = [...stations].sort((a, b) => a.ref.localeCompare(b.ref));
    for (const s of sortedStations) {
      const opt = document.createElement('option');
      opt.value = s.ref;
      opt.textContent = `[${ARCH_LABELS[s.archType]}] ${s.ref} ${s.nameZh} (${s.nameEn})`;
      this.stationSelect.appendChild(opt);
    }
    this.stationSelect.addEventListener('change', () => {
      const ref = this.stationSelect.value;
      if (ref) {
        this.callbacks.onSelectStation(ref);
      }
    });
    m3Panel.appendChild(this.stationSelect);

    this.stationInfoEl = document.createElement('div');
    this.stationInfoEl.className = 'm3-meta';
    this.stationInfoEl.textContent = '選擇車站以檢視月台淨空 (1.48m)、燈箱與建築原型';
    m3Panel.appendChild(this.stationInfoEl);

    this.root.appendChild(m3Panel);

    // Bottom centered 6-landmark teleport toolbar
    const bar = document.createElement('div');
    bar.className = 'm2-landmark-bar';

    const btnRow = document.createElement('div');
    btnRow.className = 'm2-landmark-buttons';
    for (const lm of landmarks) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = lm.id === initialLandmarkId ? 'm2-lm-btn active' : 'm2-lm-btn';
      btn.dataset.landmarkId = lm.id;
      btn.innerHTML = `<span class="zh">${lm.nameZh}</span><span class="en">${lm.nameEn}</span>`;
      btn.addEventListener('click', () => {
        this.setActiveLandmark(lm.id);
        this.callbacks.onSelectLandmark(lm);
      });
      this.buttons.set(lm.id, btn);
      btnRow.appendChild(btn);
    }
    bar.appendChild(btnRow);

    const hint = document.createElement('div');
    hint.className = 'm2-controls-hint';
    hint.textContent = '左鍵旋轉 · 右鍵平移 · 滾輪縮放 · WASD / 方向鍵 移動 · Q/E 升降 · Shift 加速';
    bar.appendChild(hint);

    this.root.appendChild(bar);
    container.appendChild(this.root);

    this.updateRouteInfo();
  }

  private updateRouteInfo(): void {
    const r = this.routes.find((x) => x.ref === this.activeRouteRef);
    if (!r) return;
    const d = r.directions[this.activeRouteDir] ?? r.directions[0];
    this.dirBtn.disabled = r.directions.length <= 1;
    const textCol = r.ref === '615' ? '#111827' : '#ffffff';
    this.routeInfoEl.innerHTML = `
      <span class="m3-badge" style="background:${r.color};color:${textCol}">${r.ref}</span>
      <span>${d.fromZh} → ${d.toZh}</span>
      <span class="m3-dim">· ${(d.totalLength / 1000).toFixed(2)}km · ${d.stops.length} 站 · ${d.crossings.length} 平交道</span>
    `;
  }

  public setActiveRoute(routeRef: string, dirIdx = 0): void {
    this.activeRouteRef = routeRef;
    this.activeRouteDir = dirIdx;
    this.routeSelect.value = routeRef;
    this.updateRouteInfo();
  }

  public setActiveStation(info: StationInfoSummary | null): void {
    if (!info) return;
    this.stationSelect.value = info.ref;
    this.stationInfoEl.innerHTML = `
      <strong>${info.nameZh}</strong> (${ARCH_LABELS[info.archType]}) · ${info.platformCount} 月台 · 軌頂 <strong>${info.railTopY.toFixed(2)}m</strong> / 月台 <strong>${info.platformTopY.toFixed(2)}m</strong>
      <br><span class="m3-dim">路線: ${info.routes.join(', ')}</span>
    `;
  }

  public setActiveLandmark(id: string): void {
    for (const [k, btn] of this.buttons) {
      btn.classList.toggle('active', k === id);
    }
  }

  public update(t: DebugTelemetry): void {
    const loadStr = t.chunks.loadingChunks > 0 ? ` (+${t.chunks.loadingChunks} 載入中)` : '';
    const dcClass = t.drawCalls < 250 ? 'val accent' : 'val warn';
    this.statsEl.innerHTML = `
      <div class="m2-title">HK Light Rail 3D · Milestone 3 驗收</div>
      <div class="m2-grid">
        <span class="lbl">FPS</span><span class="val">${t.fps.toFixed(0)}</span>
        <span class="lbl">Draw Calls</span><span class="${dcClass}">${t.drawCalls}</span>
        <span class="lbl">Triangles</span><span class="val">${(t.triangles / 1000).toFixed(1)}k</span>
        <span class="lbl">GPU Geo / Tex</span><span class="val">${t.geometries} / ${t.textures}</span>
        <span class="lbl">城市區塊 (1.5km)</span><span class="val">${t.chunks.loadedChunks}${loadStr}</span>
        <span class="lbl">軌道區段 / 車站</span><span class="val">${t.rail.loadedSectors}/${t.rail.totalSectors} · ${t.loadedStations}/${t.totalStations}</span>
        <span class="lbl">當前建築數</span><span class="val">${t.chunks.activeBuildings.toLocaleString()}</span>
        <span class="lbl">相機 ENU (m)</span><span class="val">${t.camX.toFixed(0)}, ${t.camY.toFixed(0)}, ${t.camZ.toFixed(0)}</span>
        <span class="lbl">焦點地面 / DSM</span><span class="val">${t.targetGroundY.toFixed(1)}m / ${t.targetRawY.toFixed(1)}m</span>
        <span class="lbl">青山主峰高度</span><span class="val">${t.terrain.peakHeight.toFixed(1)}m</span>
      </div>
    `;
  }

  public dispose(): void {
    this.root.remove();
  }
}
