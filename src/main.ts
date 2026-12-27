import './style.css';
import * as THREE from 'three';
import { LRVAudioEngine } from './audio/LRVAudioEngine';
import { RailElevationModel } from './rail/RailElevationModel';
import { SignalAndAISystem } from './rail/SignalAndAISystem';
import { StationFactory } from './rail/StationFactory';
import { SharedRailTextures } from './rail/StationSignTextures';
import { TrackNetworkBuilder } from './rail/TrackNetworkBuilder';
import { LRVModel, type CameraMode } from './train/LRVModel';
import { LRVPhysics, NOTCH_EB_INDEX, NOTCH_NEUTRAL_INDEX } from './train/LRVPhysics';
import { DrivingHUD } from './ui/DrivingHUD';
import { StartMenu, type TripConfig } from './ui/StartMenu';
import { isTouchMobileDevice, resolveDataUrl } from './utils/assetUrl';
import { ChunkManager } from './world/ChunkManager';
import { EnvironmentSystem, type TimeOfDay, type WeatherMode } from './world/EnvironmentSystem';
import { FreeFlyCamera } from './world/FreeFlyCamera';
import { TerrainSystem } from './world/TerrainSystem';
import type {
  ChunksIndex,
  LrtData,
  MajorRoadsGlobalData,
  TerrainMeta,
  WaterGlobalData,
} from './world/types';

declare global {
  interface Window {
    __HK_LRT_DEBUG__?: {
      startTrip: (cfg: Partial<TripConfig>) => boolean;
      getDrivingState: () => {
        routeRef: string;
        dirIndex: number;
        consistMode: '1car' | '2car';
        timeOfDay: TimeOfDay;
        weather: WeatherMode;
        cameraMode: CameraMode;
        speedKmh: number;
        speedLimitKmh: number;
        notchLabel: string;
        noseDist: number;
        doorState: string;
        doorProgress: number;
        boardingTimer: number;
        canOpenDoors: boolean;
        interlockBlocked: boolean;
        overspeed: boolean;
        score: number;
        stopsServed: number;
        stopsMissed: number;
        signalViolations: number;
        nextStopZh: string;
        nextStopDistM: number;
        upcomingSignal: ReturnType<SignalAndAISystem['getUpcomingSignal']>;
      };
      setNotch: (idx: number) => void;
      toggleDoors: () => boolean;
      ringBell: () => void;
      setCameraMode: (mode: CameraMode) => void;
      testWarpToDist: (dist: number) => void;
      forceNextSignalStop: () => number | null;
      getStats: () => {
        fps: number;
        drawCalls: number;
        triangles: number;
        geometries: number;
        textures: number;
        loadedChunks: number;
        loadingChunks: number;
        railSectors: number;
        loadedStations: number;
        aiTrains: number;
      };
      waitForChunks: () => Promise<void>;
    };
  }
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  return (await res.json()) as T;
}

async function fetchBinary(url: string): Promise<ArrayBuffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  return await res.arrayBuffer();
}

async function bootstrap(): Promise<void> {
  const app = document.getElementById('app');
  if (!app) throw new Error('Missing #app element');

  const isMobile = isTouchMobileDevice();
  const maxPixelRatio = isMobile ? 1.5 : 2;
  const chunkRadii = isMobile
    ? { loadRadius: 1200, unloadRadius: 1450, teleportUnloadRadius: 1250 }
    : undefined;
  const trackRadii = isMobile
    ? { loadRadius: 1350, unloadRadius: 1600, teleportUnloadRadius: 1400 }
    : undefined;

  const loadingEl = document.createElement('div');
  loadingEl.className = 'm2-loading';
  loadingEl.innerHTML = `
    <div class="m2-loading-title">香港輕鐵全線 1:1 3D 駕駛模擬遊戲</div>
    <div class="m2-loading-status" id="loading-status">正在載入新界西北真實地形、11 條主線與 68 個車站…</div>
  `;
  app.appendChild(loadingEl);
  const statusEl = loadingEl.querySelector('#loading-status') as HTMLDivElement;

  const renderer = new THREE.WebGLRenderer({
    antialias: !isMobile,
    powerPreference: 'high-performance',
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxPixelRatio));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  app.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x8ec5eb);
  const fog = new THREE.FogExp2(0xc4def0, 0.00016);
  scene.fog = fog;

  const camera = new THREE.PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.25, 22000);

  const hemiLight = new THREE.HemisphereLight(0xdaf0ff, 0x869288, 1.12);
  scene.add(hemiLight);

  const sunLight = new THREE.DirectionalLight(0xfff4de, 1.95);
  sunLight.position.set(1400, 1800, 1100);
  sunLight.castShadow = true;
  const shadowSize = isMobile ? 1024 : 2048;
  sunLight.shadow.mapSize.set(shadowSize, shadowSize);
  sunLight.shadow.camera.near = 200;
  sunLight.shadow.camera.far = 5200;
  sunLight.shadow.camera.left = -1200;
  sunLight.shadow.camera.right = 1200;
  sunLight.shadow.camera.top = 1200;
  sunLight.shadow.camera.bottom = -1200;
  sunLight.shadow.bias = -0.0005;
  scene.add(sunLight);
  scene.add(sunLight.target);

  const [terrainMeta, heightBuffer, lrtData, waterGlobal, majorRoadsGlobal, chunksIndex] =
    await Promise.all([
      fetchJson<TerrainMeta>(resolveDataUrl('data/terrain_meta.json')),
      fetchBinary(resolveDataUrl('data/terrain_heightmap.bin')),
      fetchJson<LrtData>(resolveDataUrl('data/lrt_all_routes.json')),
      fetchJson<WaterGlobalData>(resolveDataUrl('data/water_global.json')),
      fetchJson<MajorRoadsGlobalData>(resolveDataUrl('data/major_roads_global.json')),
      fetchJson<ChunksIndex>(resolveDataUrl('data/chunks/chunks_index.json')),
    ]);

  statusEl.textContent = '正在建構地形、高架橋、車站、第五期列車與訊號系統…';
  await new Promise((r) => requestAnimationFrame(() => r(undefined)));

  const terrain = new TerrainSystem(terrainMeta, heightBuffer, lrtData, waterGlobal, majorRoadsGlobal);
  scene.add(terrain.group);

  const railTextures = new SharedRailTextures();
  const railElevation = new RailElevationModel(terrain, lrtData, waterGlobal);
  const trackNetwork = new TrackNetworkBuilder(terrain, railElevation, lrtData, railTextures, trackRadii);
  const stationFactory = new StationFactory(terrain, railElevation, lrtData, railTextures, chunkRadii);
  const chunkManager = new ChunkManager(terrain, chunksIndex, stationFactory.getClearanceZones(), chunkRadii);
  scene.add(chunkManager.group);
  scene.add(trackNetwork.group);
  scene.add(stationFactory.group);

  const envSystem = new EnvironmentSystem(scene, fog, sunLight, hemiLight, chunkManager, trackNetwork);
  const signalAI = new SignalAndAISystem(lrtData, railElevation, trackNetwork);
  scene.add(signalAI.aiGroup);

  const lrvModel = new LRVModel(renderer.domElement);
  scene.add(lrvModel.root);

  const audio = new LRVAudioEngine();
  const flyCam = new FreeFlyCamera(camera, renderer.domElement, terrain);

  const routeColorMap = new Map<string, string>();
  for (const r of lrtData.routes) routeColorMap.set(r.ref, r.color);

  let activeConfig: TripConfig = {
    routeRef: '507',
    dirIndex: 0,
    startStopIndex: 0,
    consistMode: '2car',
    timeOfDay: 'day',
    weather: 'clear',
    showDebug: true,
    allowFreeFly: true,
  };
  let isDriving = false;

  // Declared ahead of physics callbacks
  let hud: DrivingHUD;
  let startMenu: StartMenu;

  const physics = new LRVPhysics({
    onStopScored: (ev) => hud.showStopScore(ev),
    onDoorClosingChime: () => audio.playDoorChime(),
    onAnnounceNextStop: (stop) => {
      audio.announceNextStation(stop, (zh, en, isXfer) => {
        hud.showAnnouncementSubtitle(zh, en, isXfer);
      });
    },
    onTripFinished: (summary) => {
      hud.showSummary(summary);
    },
  });

  // Scratch vectors (zero per-frame allocations)
  const _frontPos = new THREE.Vector3();
  const _dirSample = { x: 0, y: 0, z: 0, tx: 1, ty: 0, tz: 0, grade: 0, curvature: 0, isViaduct: false, speedLimitKmh: 70 };
  let lastSunSnapX = Number.NaN;
  let lastSunSnapZ = Number.NaN;

  const applyTripConfig = (cfg: TripConfig, aggressiveStream: boolean) => {
    const spline = signalAI.getSpline(cfg.routeRef, cfg.dirIndex);
    if (!spline) return false;
    activeConfig = { ...cfg };

    audio.cancelSpeech();
    hud.hideSummary();
    hud.clearSubtitle();

    trackNetwork.setSelectedRoute(cfg.routeRef, cfg.dirIndex);
    trackNetwork.setRouteHighlightVisible(false);
    envSystem.apply(cfg.timeOfDay, cfg.weather);

    physics.reset(spline, cfg.startStopIndex, cfg.consistMode);
    lrvModel.setConsistMode(cfg.consistMode);
    lrvModel.setDestination(cfg.routeRef, spline.toZh, spline.toEn);
    lrvModel.setHeadlights(cfg.timeOfDay !== 'day' || cfg.weather === 'rain' || lrvModel.headlightsOn);
    lrvModel.updateHeadlightForEnv(cfg.timeOfDay !== 'day');
    lrvModel.setCameraMode('cab');
    if (cfg.weather !== 'rain') lrvModel.snapWiperParked();

    signalAI.configureForRoute(spline, physics.noseDist);
    lrvModel.updateTransform(
      spline,
      physics.noseDist,
      0,
      physics.speedLimitKmh,
      physics.notchIndex,
      physics.getNotchLabel(),
      physics.doorState,
      physics.doorProgress,
      false,
      cfg.weather === 'rain',
      0,
    );
    lrvModel.getFrontPosition(_frontPos);
    terrain.update(_frontPos.x, _frontPos.z, 0);
    chunkManager.update(_frontPos.x, _frontPos.z, aggressiveStream);
    trackNetwork.update(_frontPos.x, _frontPos.z, aggressiveStream);
    stationFactory.update(_frontPos.x, _frontPos.z, aggressiveStream);
    flyCam.setPose([_frontPos.x - 16, _frontPos.y + 8, _frontPos.z + 18], [_frontPos.x, _frontPos.y + 2, _frontPos.z]);
    return true;
  };

  hud = new DrivingHUD(app, {
    onNotchChange: (delta) => {
      audio.unlock();
      physics.changeNotch(delta);
    },
    onSetNotch: (idx) => {
      audio.unlock();
      physics.setNotch(idx);
    },
    onBell: () => audio.playBell(),
    onToggleDoors: () => {
      audio.unlock();
      const ok = physics.toggleDoors();
      if (!ok && physics.doorState === 'closed') {
        hud.showToast('請先將列車完全停穩於 1卡/2卡 停車線 ±6m 內', 'warn', 2.4);
      }
    },
    onCycleCamera: () => {
      const mode = lrvModel.cycleCameraMode(activeConfig.allowFreeFly);
      trackNetwork.setRouteHighlightVisible(mode === 'freefly');
      if (mode === 'freefly') {
        lrvModel.getFrontPosition(_frontPos);
        flyCam.setPose([_frontPos.x - 28, _frontPos.y + 18, _frontPos.z + 32], [_frontPos.x, _frontPos.y + 2, _frontPos.z]);
      }
    },
    onToggleHeadlights: () => {
      lrvModel.setHeadlights(!lrvModel.headlightsOn);
      lrvModel.updateHeadlightForEnv(activeConfig.timeOfDay !== 'day');
    },
    onToggleMute: () => {
      audio.unlock();
      audio.setMuted(!audio.isMuted());
    },
    onVolumeChange: (v) => audio.setVolume(v),
    onOpenMenu: () => {
      isDriving = false;
      audio.cancelSpeech();
      startMenu.setConfig(activeConfig);
      startMenu.show();
      hud.hide();
    },
    onRestart: () => {
      audio.unlock();
      applyTripConfig(activeConfig, true);
      isDriving = true;
      hud.show();
      hud.showToast(`已重置 ${activeConfig.routeRef} 綫行程`, 'ok', 2.2);
    },
    onToggleDebug: () => {
      activeConfig.showDebug = !activeConfig.showDebug;
    },
  });

  startMenu = new StartMenu(app, lrtData.routes, activeConfig, (cfg) => {
    audio.unlock();
    applyTripConfig(cfg, true);
    isDriving = true;
    hud.show();
    const st = physics.spline.stops[cfg.startStopIndex];
    if (st) {
      hud.showToast(`${cfg.routeRef} 綫 · 由 ${st.nameZh} 出發（W 加速 / O 開關門 / Space 叮叮）`, 'ok', 3.5);
    }
  });

  // Pre-load default 507 Tuen Mun Ferry Pier scene behind the translucent start menu
  applyTripConfig(activeConfig, true);
  await chunkManager.waitForIdle();
  loadingEl.classList.add('hidden');
  setTimeout(() => loadingEl.remove(), 400);

  // Single global keyboard handler (zero duplicate listeners!)
  const onKeyDown = (e: KeyboardEvent) => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

    if (e.code === 'Escape') {
      if (startMenu.isVisible()) {
        startMenu.hide();
        isDriving = true;
        hud.show();
      } else {
        isDriving = false;
        audio.cancelSpeech();
        startMenu.setConfig(activeConfig);
        startMenu.show();
        hud.hide();
      }
      return;
    }

    if (!isDriving || startMenu.isVisible()) return;
    audio.unlock();

    if (e.code === 'KeyW' || e.code === 'ArrowUp') {
      e.preventDefault();
      physics.changeNotch(1);
    } else if (e.code === 'KeyS' || e.code === 'ArrowDown') {
      e.preventDefault();
      physics.changeNotch(-1);
    } else if (e.code === 'KeyX') {
      physics.setNotch(NOTCH_NEUTRAL_INDEX);
    } else if (e.code === 'KeyE') {
      physics.setNotch(NOTCH_EB_INDEX);
      hud.showToast('緊急制動 EB 已觸發！', 'bad', 2.0);
    } else if (e.code === 'Space') {
      e.preventDefault();
      audio.playBell();
    } else if (e.code === 'KeyO') {
      const ok = physics.toggleDoors();
      if (!ok && physics.doorState === 'closed') {
        hud.showToast('請先將列車完全停穩於 1卡/2卡 停車線 ±6m 內', 'warn', 2.4);
      }
    } else if (e.code === 'KeyC') {
      const mode = lrvModel.cycleCameraMode(activeConfig.allowFreeFly);
      trackNetwork.setRouteHighlightVisible(mode === 'freefly');
      if (mode === 'freefly') {
        lrvModel.getFrontPosition(_frontPos);
        flyCam.setPose([_frontPos.x - 28, _frontPos.y + 18, _frontPos.z + 32], [_frontPos.x, _frontPos.y + 2, _frontPos.z]);
      }
    } else if (e.code === 'KeyL') {
      lrvModel.setHeadlights(!lrvModel.headlightsOn);
      lrvModel.updateHeadlightForEnv(activeConfig.timeOfDay !== 'day');
    } else if (e.code === 'KeyR') {
      applyTripConfig(activeConfig, true);
      hud.showToast(`已重置 ${activeConfig.routeRef} 綫行程`, 'ok', 2.2);
    }
  };
  window.addEventListener('keydown', onKeyDown);

  let fpsSmoothed = 60;
  let lastTime = performance.now();
  let streamTimer = 0;
  let rafId = 0;

  // Test/automation debug handle
  window.__HK_LRT_DEBUG__ = {
    startTrip: (partial) => {
      const merged: TripConfig = { ...activeConfig, ...partial };
      const ok = applyTripConfig(merged, true);
      if (ok) {
        startMenu.hide();
        isDriving = true;
        hud.show();
      }
      return ok;
    },
    getDrivingState: () => {
      const align = physics.getActiveStopAlignment();
      const nxt = physics.getNextStop();
      return {
        routeRef: activeConfig.routeRef,
        dirIndex: activeConfig.dirIndex,
        consistMode: physics.consistMode,
        timeOfDay: envSystem.getTimeOfDay(),
        weather: envSystem.getWeather(),
        cameraMode: lrvModel.getCameraMode(),
        speedKmh: Number(physics.getSpeedKmh().toFixed(2)),
        speedLimitKmh: physics.speedLimitKmh,
        notchLabel: physics.getNotchLabel(),
        noseDist: Number(physics.noseDist.toFixed(2)),
        doorState: physics.doorState,
        doorProgress: Number(physics.doorProgress.toFixed(2)),
        boardingTimer: Number(physics.boardingTimer.toFixed(2)),
        canOpenDoors: align?.canOpen ?? false,
        interlockBlocked: physics.interlockBlocked,
        overspeed: physics.overspeed,
        score: physics.score,
        stopsServed: physics.stopsServed,
        stopsMissed: physics.stopsMissed,
        signalViolations: physics.signalViolations,
        nextStopZh: nxt?.nameZh ?? '',
        nextStopDistM: Number(physics.getDistToNextStop().toFixed(2)),
        upcomingSignal: signalAI.getUpcomingSignal(physics.noseDist),
      };
    },
    setNotch: (idx) => physics.setNotch(idx),
    toggleDoors: () => physics.toggleDoors(),
    ringBell: () => audio.playBell(),
    setCameraMode: (mode) => {
      lrvModel.setCameraMode(mode);
      trackNetwork.setRouteHighlightVisible(mode === 'freefly');
    },
    testWarpToDist: (dist) => {
      physics.warpToDist(dist);
      lrvModel.updateTransform(
        physics.spline,
        physics.noseDist,
        0,
        physics.speedLimitKmh,
        physics.notchIndex,
        physics.getNotchLabel(),
        physics.doorState,
        physics.doorProgress,
        false,
        envSystem.getWeather() === 'rain',
        0,
      );
      lrvModel.getFrontPosition(_frontPos);
      chunkManager.update(_frontPos.x, _frontPos.z, true);
      trackNetwork.update(_frontPos.x, _frontPos.z, true);
      stationFactory.update(_frontPos.x, _frontPos.z, true);
    },
    forceNextSignalStop: () => signalAI.forceNextSignalStop(physics.noseDist),
    getStats: () => {
      const cStats = chunkManager.getStats();
      const rStats = trackNetwork.getStats();
      return {
        fps: Math.round(fpsSmoothed),
        drawCalls: renderer.info.render.calls,
        triangles: renderer.info.render.triangles,
        geometries: renderer.info.memory.geometries,
        textures: renderer.info.memory.textures,
        loadedChunks: cStats.loadedChunks,
        loadingChunks: cStats.loadingChunks,
        railSectors: rStats.loadedSectors,
        loadedStations: stationFactory.getLoadedCount(),
        aiTrains: signalAI.getActiveAICount(),
      };
    },
    waitForChunks: () => chunkManager.waitForIdle(),
  };

  const onResize = () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxPixelRatio));
    renderer.setSize(window.innerWidth, window.innerHeight);
  };
  window.addEventListener('resize', onResize);

  const animate = (now: number) => {
    rafId = requestAnimationFrame(animate);
    const rawDt = Math.max(0.0001, (now - lastTime) * 0.001);
    lastTime = now;
    fpsSmoothed = fpsSmoothed * 0.9 + Math.min(240, 1 / rawDt) * 0.1;
    const dt = Math.min(0.08, rawDt);
    const realDt = Math.min(0.25, rawDt);
    const timeSec = now * 0.001;

    if (isDriving && !startMenu.isVisible()) {
      let rem = realDt;
      while (rem > 0) {
        const stepDt = Math.min(0.05, rem);
        physics.step(stepDt);
        rem -= stepDt;
      }
    }

    physics.spline.sampleAt(physics.noseDist, _dirSample);
    lrvModel.updateTransform(
      physics.spline,
      physics.noseDist,
      physics.getSpeedKmh(),
      physics.speedLimitKmh,
      physics.notchIndex,
      physics.getNotchLabel(),
      physics.doorState,
      physics.doorProgress,
      physics.overspeed,
      envSystem.getWeather() === 'rain',
      timeSec,
    );
    lrvModel.getFrontPosition(_frontPos);

    if (isDriving && !startMenu.isVisible()) {
      signalAI.update(
        realDt,
        _frontPos.x,
        _frontPos.z,
        _dirSample.tx,
        _dirSample.tz,
        physics.noseDist,
        physics.speedMps,
        () => {
          physics.recordSignalViolation();
          audio.playWarningBeep();
          hud.showToast('違規：闖過橫白燈停車訊號 (-100)', 'bad', 3.4);
        },
      );
      if (physics.overspeed) {
        audio.playWarningBeep();
      }
      audio.update(physics.speedMps, physics.getNotchPowerSigned(), physics.currentCurvature);
    }

    if (lrvModel.getCameraMode() === 'freefly') {
      flyCam.update(dt);
    } else {
      lrvModel.updateCamera(camera, physics.spline, physics.noseDist, physics.speedMps, timeSec);
    }

    const focusX = lrvModel.getCameraMode() === 'freefly' ? flyCam.controls.target.x : _frontPos.x;
    const focusZ = lrvModel.getCameraMode() === 'freefly' ? flyCam.controls.target.z : _frontPos.z;

    terrain.update(focusX, focusZ, dt);
    envSystem.update(camera.position.x, camera.position.y, camera.position.z, dt);

    streamTimer += dt;
    if (streamTimer >= 0.14) {
      streamTimer = 0;
      chunkManager.update(focusX, focusZ, false);
      trackNetwork.update(focusX, focusZ, false);
      stationFactory.update(focusX, focusZ, false);
    }

    const sx = Math.round(focusX / 32) * 32;
    const sz = Math.round(focusZ / 32) * 32;
    if (sx !== lastSunSnapX || sz !== lastSunSnapZ) {
      lastSunSnapX = sx;
      lastSunSnapZ = sz;
      const [ox, oy, oz] = envSystem.getSunOffset();
      sunLight.target.position.set(sx, 0, sz);
      sunLight.position.set(sx + ox, oy, sz + oz);
      sunLight.target.updateMatrixWorld();
    }

    renderer.render(scene, camera);

    if (isDriving && !startMenu.isVisible()) {
      const align = physics.getActiveStopAlignment();
      const nxt = physics.getNextStop();
      const cStats = chunkManager.getStats();
      const rStats = trackNetwork.getStats();
      hud.update(
        {
          routeRef: activeConfig.routeRef,
          routeColor: routeColorMap.get(activeConfig.routeRef) ?? '#334155',
          destZh: physics.spline.toZh,
          speedKmh: physics.getSpeedKmh(),
          speedLimitKmh: physics.speedLimitKmh,
          overspeed: physics.overspeed,
          notchIndex: physics.notchIndex,
          doorState: physics.doorState,
          boardingTimer: physics.boardingTimer,
          canOpenDoors: align?.canOpen ?? false,
          stopErrorMeters: align ? align.errorMeters : null,
          interlockBlocked: physics.interlockBlocked,
          nextStopNameZh: nxt?.nameZh ?? physics.spline.toZh,
          nextStopNameEn: nxt?.nameEn ?? physics.spline.toEn,
          nextStopDistM: physics.getDistToNextStop(),
          isInterchange: nxt?.isTuenMaInterchange ?? false,
          upcomingSignal: signalAI.getUpcomingSignal(physics.noseDist),
          score: physics.score,
          signalViolations: physics.signalViolations,
          overspeedViolations: physics.overspeedViolations,
          cameraMode: lrvModel.getCameraMode(),
          headlightsOn: lrvModel.headlightsOn,
          muted: audio.isMuted(),
          showDebug: activeConfig.showDebug,
          fps: fpsSmoothed,
          drawCalls: renderer.info.render.calls,
          triangles: renderer.info.render.triangles,
          geometries: renderer.info.memory.geometries,
          textures: renderer.info.memory.textures,
          loadedChunks: cStats.loadedChunks,
          railSectors: rStats.loadedSectors,
          loadedStations: stationFactory.getLoadedCount(),
          aiTrains: signalAI.getActiveAICount(),
        },
        dt,
      );
    }
  };

  rafId = requestAnimationFrame(animate);

  window.addEventListener('beforeunload', () => {
    cancelAnimationFrame(rafId);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('keydown', onKeyDown);
    startMenu.dispose();
    hud.dispose();
    audio.dispose();
    lrvModel.dispose();
    signalAI.dispose();
    envSystem.dispose();
    flyCam.dispose();
    stationFactory.dispose();
    trackNetwork.dispose();
    railTextures.dispose();
    chunkManager.dispose();
    terrain.dispose();
    renderer.dispose();
  });
}

bootstrap().catch((err: unknown) => {
  console.error('[HK-LRT-Sim] Bootstrap failed:', err);
  const app = document.getElementById('app');
  if (app) {
    app.innerHTML = `<div style="padding:24px;color:#fff;background:#7f1d1d;font-family:monospace">啟動失敗：${String(err)}</div>`;
  }
});
