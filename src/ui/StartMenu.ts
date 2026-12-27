import type { TimeOfDay, WeatherMode } from '../world/EnvironmentSystem';
import type { LrtRoute } from '../world/types';

export interface TripConfig {
  routeRef: string;
  dirIndex: number;
  startStopIndex: number;
  consistMode: '1car' | '2car';
  timeOfDay: TimeOfDay;
  weather: WeatherMode;
  showDebug: boolean;
  allowFreeFly: boolean;
}

export class StartMenu {
  private readonly root: HTMLDivElement;
  private readonly routeGrid: HTMLDivElement;
  private readonly dirSelect: HTMLSelectElement;
  private readonly stopSelect: HTMLSelectElement;
  private readonly routes: LrtRoute[];
  private readonly onStart: (config: TripConfig) => void;

  private selectedRouteRef: string;
  private selectedDir = 0;
  private selectedStop = 0;
  private selectedConsist: '1car' | '2car' = '2car';
  private selectedTime: TimeOfDay = 'day';
  private selectedWeather: WeatherMode = 'clear';
  private showDebug = true;
  private allowFreeFly = true;

  private readonly routeBtns = new Map<string, HTMLButtonElement>();
  private readonly consistBtns = new Map<'1car' | '2car', HTMLButtonElement>();
  private readonly timeBtns = new Map<TimeOfDay, HTMLButtonElement>();
  private readonly weatherBtns = new Map<WeatherMode, HTMLButtonElement>();

  constructor(
    container: HTMLElement,
    routes: LrtRoute[],
    initialConfig: TripConfig,
    onStart: (config: TripConfig) => void,
  ) {
    this.routes = routes;
    this.onStart = onStart;
    this.selectedRouteRef = initialConfig.routeRef;
    this.selectedDir = initialConfig.dirIndex;
    this.selectedStop = initialConfig.startStopIndex;
    this.selectedConsist = initialConfig.consistMode;
    this.selectedTime = initialConfig.timeOfDay;
    this.selectedWeather = initialConfig.weather;
    this.showDebug = initialConfig.showDebug;
    this.allowFreeFly = initialConfig.allowFreeFly;

    this.root = document.createElement('div');
    this.root.className = 'sm-backdrop';
    this.root.id = 'start-menu';

    const card = document.createElement('div');
    card.className = 'sm-card';

    card.innerHTML = `
      <div class="sm-header">
        <div>
          <div class="sm-kicker">MTR LIGHT RAIL · 1:1 REAL-WORLD 3D SIMULATOR</div>
          <h1 class="sm-title">香港輕鐵全線駕駛模擬</h1>
        </div>
        <div class="sm-subtitle">全網 11 條主線 · 68 個真實車站 · 新界西北 1:1 地形與城市</div>
      </div>
    `;

    // 1. Route grid (11 routes with official MTR colors)
    const rSec = document.createElement('div');
    rSec.className = 'sm-section';
    rSec.innerHTML = '<div class="sm-label">選擇路線（11 條主線）</div>';
    this.routeGrid = document.createElement('div');
    this.routeGrid.className = 'sm-route-grid';
    for (const r of routes) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sm-route-btn';
      btn.dataset.routeRef = r.ref;
      const textCol = r.ref === '615' ? '#111827' : '#ffffff';
      btn.innerHTML = `<span class="sm-rpill" style="background:${r.color};color:${textCol}">${r.ref}</span><span class="sm-rsub">${r.directions[0].fromZh}${r.isCircular ? '循環' : '⇄'}${r.directions[0].toZh}</span>`;
      btn.addEventListener('click', () => {
        this.selectedRouteRef = r.ref;
        this.selectedDir = 0;
        this.selectedStop = 0;
        this.refreshControls();
      });
      this.routeBtns.set(r.ref, btn);
      this.routeGrid.appendChild(btn);
    }
    rSec.appendChild(this.routeGrid);
    card.appendChild(rSec);

    // 2. Direction + Starting Station
    const row2 = document.createElement('div');
    row2.className = 'sm-two-col';

    const dirWrap = document.createElement('div');
    dirWrap.className = 'sm-section';
    dirWrap.innerHTML = '<label class="sm-label" for="sm-dir-select">行車方向</label>';
    this.dirSelect = document.createElement('select');
    this.dirSelect.id = 'sm-dir-select';
    this.dirSelect.className = 'sm-select';
    this.dirSelect.addEventListener('change', () => {
      this.selectedDir = Number(this.dirSelect.value);
      this.selectedStop = 0;
      this.populateStops();
    });
    dirWrap.appendChild(this.dirSelect);

    const stopWrap = document.createElement('div');
    stopWrap.className = 'sm-section';
    stopWrap.innerHTML = '<label class="sm-label" for="sm-stop-select">出發車站</label>';
    this.stopSelect = document.createElement('select');
    this.stopSelect.id = 'sm-stop-select';
    this.stopSelect.className = 'sm-select';
    this.stopSelect.addEventListener('change', () => {
      this.selectedStop = Number(this.stopSelect.value);
    });
    stopWrap.appendChild(this.stopSelect);

    row2.appendChild(dirWrap);
    row2.appendChild(stopWrap);
    card.appendChild(row2);

    // 3. Consist / Time / Weather
    const row3 = document.createElement('div');
    row3.className = 'sm-three-col';

    const cWrap = document.createElement('div');
    cWrap.className = 'sm-section';
    cWrap.innerHTML = '<div class="sm-label">列車編組</div>';
    const cGrp = document.createElement('div');
    cGrp.className = 'sm-seg';
    for (const [val, label] of [
      ['1car', '1 卡 (20m)'],
      ['2car', '2 卡 (41m)'],
    ] as const) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'sm-seg-btn';
      b.dataset.consist = val;
      b.textContent = label;
      b.addEventListener('click', () => {
        this.selectedConsist = val;
        this.refreshSegButtons();
      });
      this.consistBtns.set(val, b);
      cGrp.appendChild(b);
    }
    cWrap.appendChild(cGrp);

    const tWrap = document.createElement('div');
    tWrap.className = 'sm-section';
    tWrap.innerHTML = '<div class="sm-label">時間</div>';
    const tGrp = document.createElement('div');
    tGrp.className = 'sm-seg';
    for (const [val, label] of [
      ['day', '日間'],
      ['dusk', '黃昏'],
      ['night', '夜間'],
    ] as const) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'sm-seg-btn';
      b.dataset.time = val;
      b.textContent = label;
      b.addEventListener('click', () => {
        this.selectedTime = val;
        this.refreshSegButtons();
      });
      this.timeBtns.set(val, b);
      tGrp.appendChild(b);
    }
    tWrap.appendChild(tGrp);

    const wWrap = document.createElement('div');
    wWrap.className = 'sm-section';
    wWrap.innerHTML = '<div class="sm-label">天氣</div>';
    const wGrp = document.createElement('div');
    wGrp.className = 'sm-seg';
    for (const [val, label] of [
      ['clear', '晴天'],
      ['overcast', '陰天'],
      ['rain', '暴雨'],
    ] as const) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'sm-seg-btn';
      b.dataset.weather = val;
      b.textContent = label;
      b.addEventListener('click', () => {
        this.selectedWeather = val;
        this.refreshSegButtons();
      });
      this.weatherBtns.set(val, b);
      wGrp.appendChild(b);
    }
    wWrap.appendChild(wGrp);

    row3.appendChild(cWrap);
    row3.appendChild(tWrap);
    row3.appendChild(wWrap);
    card.appendChild(row3);

    // 4. Footer checkboxes + Start CTA
    const footer = document.createElement('div');
    footer.className = 'sm-footer';

    const opts = document.createElement('div');
    opts.className = 'sm-checks';
    opts.innerHTML = `
      <label><input type="checkbox" id="sm-chk-debug" ${this.showDebug ? 'checked' : ''}> 顯示效能資訊</label>
      <label><input type="checkbox" id="sm-chk-freefly" ${this.allowFreeFly ? 'checked' : ''}> 允許自由視角</label>
    `;
    const chkDbg = opts.querySelector('#sm-chk-debug') as HTMLInputElement;
    const chkFly = opts.querySelector('#sm-chk-freefly') as HTMLInputElement;
    chkDbg.addEventListener('change', () => {
      this.showDebug = chkDbg.checked;
    });
    chkFly.addEventListener('change', () => {
      this.allowFreeFly = chkFly.checked;
    });
    footer.appendChild(opts);

    const startBtn = document.createElement('button');
    startBtn.type = 'button';
    startBtn.id = 'sm-start-btn';
    startBtn.className = 'sm-start-btn';
    startBtn.textContent = '開始駕駛 · Start Driving';
    startBtn.addEventListener('click', () => {
      this.hide();
      this.onStart(this.getConfig());
    });
    footer.appendChild(startBtn);
    card.appendChild(footer);

    // Key hint strip
    const keys = document.createElement('div');
    keys.className = 'sm-key-hint';
    keys.textContent = '鍵盤：W/S 主控器加減檔 · X 歸中 N · E 緊急制動 EB · Space 叮叮響鈴 · O 開關車門 · C 切換視角 · L 車頭燈 · R 重置 · ESC 選單';
    card.appendChild(keys);

    this.root.appendChild(card);
    container.appendChild(this.root);

    this.refreshControls();
  }

  private getCurrentRoute(): LrtRoute {
    return this.routes.find((r) => r.ref === this.selectedRouteRef) ?? this.routes[0];
  }

  private refreshControls(): void {
    for (const [ref, btn] of this.routeBtns) {
      btn.classList.toggle('active', ref === this.selectedRouteRef);
    }

    const r = this.getCurrentRoute();
    this.dirSelect.innerHTML = '';
    r.directions.forEach((d, idx) => {
      const opt = document.createElement('option');
      opt.value = String(idx);
      opt.textContent = `${d.fromZh} → ${d.toZh}（${(d.totalLength / 1000).toFixed(2)}km · ${d.stops.length} 站）`;
      if (idx === this.selectedDir) opt.selected = true;
      this.dirSelect.appendChild(opt);
    });
    this.populateStops();
    this.refreshSegButtons();
  }

  private populateStops(): void {
    const r = this.getCurrentRoute();
    const d = r.directions[this.selectedDir] ?? r.directions[0];
    this.stopSelect.innerHTML = '';
    const maxStart = Math.max(1, d.stops.length - 1);
    for (let i = 0; i < maxStart; i++) {
      const st = d.stops[i];
      const opt = document.createElement('option');
      opt.value = String(i);
      opt.textContent = `${i + 1}. ${st.nameZh} (${st.nameEn})`;
      if (i === this.selectedStop) opt.selected = true;
      this.stopSelect.appendChild(opt);
    }
  }

  private refreshSegButtons(): void {
    for (const [k, b] of this.consistBtns) b.classList.toggle('active', k === this.selectedConsist);
    for (const [k, b] of this.timeBtns) b.classList.toggle('active', k === this.selectedTime);
    for (const [k, b] of this.weatherBtns) b.classList.toggle('active', k === this.selectedWeather);
  }

  public getConfig(): TripConfig {
    return {
      routeRef: this.selectedRouteRef,
      dirIndex: this.selectedDir,
      startStopIndex: this.selectedStop,
      consistMode: this.selectedConsist,
      timeOfDay: this.selectedTime,
      weather: this.selectedWeather,
      showDebug: this.showDebug,
      allowFreeFly: this.allowFreeFly,
    };
  }

  public setConfig(cfg: TripConfig): void {
    this.selectedRouteRef = cfg.routeRef;
    this.selectedDir = cfg.dirIndex;
    this.selectedStop = cfg.startStopIndex;
    this.selectedConsist = cfg.consistMode;
    this.selectedTime = cfg.timeOfDay;
    this.selectedWeather = cfg.weather;
    this.showDebug = cfg.showDebug;
    this.allowFreeFly = cfg.allowFreeFly;
    this.refreshControls();
  }

  public show(): void {
    this.root.classList.remove('hidden');
  }

  public hide(): void {
    this.root.classList.add('hidden');
  }

  public isVisible(): boolean {
    return !this.root.classList.contains('hidden');
  }

  public dispose(): void {
    this.root.remove();
  }
}
