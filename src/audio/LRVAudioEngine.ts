import type { RouteStopEntry } from '../train/RouteSpline';

export class LRVAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;

  // VVVF inverter oscillators
  private vvvfOsc1: OscillatorNode | null = null;
  private vvvfOsc2: OscillatorNode | null = null;
  private vvvfFilter: BiquadFilterNode | null = null;
  private vvvfGain: GainNode | null = null;

  // Rolling noise & curve flange squeal
  private rollFilter: BiquadFilterNode | null = null;
  private rollGain: GainNode | null = null;
  private squealFilter: BiquadFilterNode | null = null;
  private squealGain: GainNode | null = null;

  private muted = false;
  private volume = 0.7;
  private lastWarnTime = 0;
  private disposed = false;
  private iosSilentUnlocked = false;
  private cachedVoices: SpeechSynthesisVoice[] = [];
  private readonly onUserGesture: () => void;
  private readonly onVoicesChanged: () => void;

  constructor() {
    this.onUserGesture = () => {
      if (!this.ctx || this.ctx.state !== 'running') {
        this.unlock();
      }
    };
    this.onVoicesChanged = () => {
      this.refreshVoices();
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('pointerdown', this.onUserGesture, { passive: true });
      window.addEventListener('touchstart', this.onUserGesture, { passive: true });
      window.addEventListener('keydown', this.onUserGesture, { passive: true });
      if ('speechSynthesis' in window) {
        this.refreshVoices();
        try {
          window.speechSynthesis.addEventListener('voiceschanged', this.onVoicesChanged);
        } catch {
          // Ignore browsers lacking EventTarget on speechSynthesis
        }
      }
    }
  }

  private refreshVoices(): void {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      const list = window.speechSynthesis.getVoices();
      if (Array.isArray(list)) {
        this.cachedVoices = list;
      }
    } catch {
      this.cachedVoices = [];
    }
  }

  public unlock(): void {
    if (this.disposed) return;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      try {
        this.ctx = new AudioCtx();
        this.setupGraph(this.ctx);
      } catch {
        this.ctx = null;
        return;
      }
    }
    const state = this.ctx.state as string;
    if (state === 'suspended' || state === 'interrupted') {
      void this.ctx.resume().catch(() => {});
    }
    // Kickstart Web Audio on iOS Safari using a 1-sample silent buffer
    if (!this.iosSilentUnlocked && this.ctx) {
      try {
        const silent = this.ctx.createBuffer(1, 1, this.ctx.sampleRate);
        const src = this.ctx.createBufferSource();
        src.buffer = silent;
        src.connect(this.ctx.destination);
        src.start(0);
        this.iosSilentUnlocked = true;
      } catch {
        // Ignore silent unlock error
      }
    }
  }

  private setupGraph(ctx: AudioContext): void {
    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = this.muted ? 0 : this.volume;
    this.masterGain.connect(ctx.destination);

    // 1. VVVF Phase V inverter dual-oscillator synth
    this.vvvfFilter = ctx.createBiquadFilter();
    this.vvvfFilter.type = 'bandpass';
    this.vvvfFilter.frequency.value = 350;
    this.vvvfFilter.Q.value = 2.2;

    this.vvvfGain = ctx.createGain();
    this.vvvfGain.gain.value = 0;

    this.vvvfOsc1 = ctx.createOscillator();
    this.vvvfOsc1.type = 'triangle';
    this.vvvfOsc1.frequency.value = 180;
    this.vvvfOsc1.connect(this.vvvfFilter);

    this.vvvfOsc2 = ctx.createOscillator();
    this.vvvfOsc2.type = 'sine';
    this.vvvfOsc2.frequency.value = 360;
    this.vvvfOsc2.connect(this.vvvfFilter);

    this.vvvfFilter.connect(this.vvvfGain);
    this.vvvfGain.connect(this.masterGain);
    this.vvvfOsc1.start();
    this.vvvfOsc2.start();

    // 2. Looped noise buffer for rail rolling rumble + flange squeal
    const len = ctx.sampleRate * 2;
    const noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }

    const rollSrc = ctx.createBufferSource();
    rollSrc.buffer = noiseBuf;
    rollSrc.loop = true;
    this.rollFilter = ctx.createBiquadFilter();
    this.rollFilter.type = 'lowpass';
    this.rollFilter.frequency.value = 180;
    this.rollGain = ctx.createGain();
    this.rollGain.gain.value = 0;
    rollSrc.connect(this.rollFilter);
    this.rollFilter.connect(this.rollGain);
    this.rollGain.connect(this.masterGain);
    rollSrc.start();

    const squealSrc = ctx.createBufferSource();
    squealSrc.buffer = noiseBuf;
    squealSrc.loop = true;
    this.squealFilter = ctx.createBiquadFilter();
    this.squealFilter.type = 'bandpass';
    this.squealFilter.frequency.value = 2650;
    this.squealFilter.Q.value = 16;
    this.squealGain = ctx.createGain();
    this.squealGain.gain.value = 0;
    squealSrc.connect(this.squealFilter);
    this.squealFilter.connect(this.squealGain);
    this.squealGain.connect(this.masterGain);
    squealSrc.start();
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : this.volume, this.ctx.currentTime, 0.04);
    }
    if (muted && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.masterGain && this.ctx && !this.muted) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.04);
    }
  }

  public getVolume(): number {
    return this.volume;
  }

  /** Fades out the running sounds, for the menu and when the page is in the background. */
  public silenceRunning(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    for (const g of [this.vvvfGain, this.rollGain, this.squealGain]) {
      g?.gain.setTargetAtTime(0, now, 0.08);
    }
  }

  public update(speedMps: number, notchPower: number, curvature: number): void {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const absSpeed = Math.abs(speedMps);
    const effort = Math.abs(notchPower);

    // Authentic stepped VVVF harmonic pitch curve
    let baseFreq = 165 + absSpeed * 32;
    if (absSpeed > 6 && absSpeed <= 11) {
      baseFreq = 350 + (absSpeed - 6) * 44;
    } else if (absSpeed > 11) {
      baseFreq = 570 + (absSpeed - 11) * 26;
    }
    const vvvfLevel = absSpeed > 0.15 ? Math.min(0.085, 0.02 + effort * 0.055) : effort * 0.015;

    if (this.vvvfOsc1 && this.vvvfOsc2 && this.vvvfFilter && this.vvvfGain) {
      this.vvvfOsc1.frequency.setTargetAtTime(baseFreq, now, 0.08);
      this.vvvfOsc2.frequency.setTargetAtTime(baseFreq * 1.98, now, 0.08);
      this.vvvfFilter.frequency.setTargetAtTime(baseFreq * 1.5, now, 0.08);
      this.vvvfGain.gain.setTargetAtTime(vvvfLevel, now, 0.1);
    }

    // Rolling rumble
    if (this.rollFilter && this.rollGain) {
      const rollLevel = Math.min(0.14, absSpeed * 0.0085);
      this.rollFilter.frequency.setTargetAtTime(140 + absSpeed * 18, now, 0.1);
      this.rollGain.gain.setTargetAtTime(rollLevel, now, 0.12);
    }

    // Curve flange squeal
    if (this.squealGain) {
      const squeal = curvature > 0.012 && absSpeed > 3.0 ? Math.min(0.045, (curvature - 0.012) * 2.2) : 0;
      this.squealGain.gain.setTargetAtTime(squeal, now, 0.12);
    }
  }

  /**
   * Hong Kong Light Rail iconic double-strike metallic "叮叮" bell chime.
   */
  public playBell(): void {
    this.unlock();
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const strike = (offset: number) => {
      if (!this.ctx || !this.masterGain) return;
      const partials: [number, number, number][] = [
        [1180, 0.22, 0.65],
        [2360, 0.1, 0.4],
        [3510, 0.05, 0.25],
      ];
      for (const [freq, amp, decay] of partials) {
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + offset);
        g.gain.setValueAtTime(0.0001, now + offset);
        g.gain.linearRampToValueAtTime(amp, now + offset + 0.008);
        g.gain.exponentialRampToValueAtTime(0.0001, now + offset + decay);
        osc.connect(g);
        g.connect(this.masterGain);
        osc.start(now + offset);
        osc.stop(now + offset + decay + 0.03);
      }
    };
    strike(0);
    strike(0.16);
  }

  /**
   * MTR 4-beep door-closing chime ("嘟嘟嘟嘟").
   */
  public playDoorChime(): void {
    this.unlock();
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    for (let i = 0; i < 4; i++) {
      const t0 = now + i * 0.28;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(1850, t0);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.055, t0 + 0.01);
      g.gain.setValueAtTime(0.055, t0 + 0.14);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.18);
      osc.connect(g);
      g.connect(this.masterGain);
      osc.start(t0);
      osc.stop(t0 + 0.2);
    }
  }

  public playWarningBeep(): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const nowMs = performance.now();
    if (nowMs - this.lastWarnTime < 850) return;
    this.lastWarnTime = nowMs;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(920, now);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.07, now + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.24);
  }

  private pickVoice(patterns: string[]): SpeechSynthesisVoice | null {
    if (this.cachedVoices.length === 0) {
      this.refreshVoices();
    }
    const voices = this.cachedVoices;
    for (const pat of patterns) {
      const p = pat.toLowerCase();
      const exact = voices.find((v) => v.lang.toLowerCase() === p);
      if (exact) return exact;
    }
    for (const pat of patterns) {
      const p = pat.toLowerCase();
      const prefix = voices.find((v) => v.lang.toLowerCase().startsWith(p));
      if (prefix) return prefix;
    }
    return null;
  }

  public announceNextStation(
    stop: RouteStopEntry,
    onSubtitle: (zh: string, en: string, isInterchange: boolean) => void,
  ): void {
    const xferZh = stop.isTuenMaInterchange ? '乘客可以轉乘屯馬綫。' : '';
    const xferEn = stop.isTuenMaInterchange ? ' Interchange for the Tuen Ma Line.' : '';
    const xferMn = stop.isTuenMaInterchange ? ' 乘客可以換乘屯馬綫。' : '';

    const zhText = `下一站：${stop.nameZh}。${xferZh}`;
    const enText = `Next station: ${stop.nameEn}.${xferEn}`;
    // Always display LED marquee subtitle regardless of speech availability or iOS silent mode
    onSubtitle(zhText, enText, stop.isTuenMaInterchange);

    if (this.muted || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      const synth = window.speechSynthesis;
      synth.cancel();

      const yueVoice = this.pickVoice(['zh-HK', 'yue-HK', 'yue', 'zh-TW']);
      const enVoice = this.pickVoice(['en-HK', 'en-GB', 'en-US', 'en']);
      const manVoice = this.pickVoice(['zh-CN', 'zh-SG', 'cmn-Hans']);

      // Silently degrade to LED marquee if no voices are installed/loaded on this device
      if (!yueVoice && !enVoice && !manVoice) return;

      const speakOne = (text: string, lang: string, voice: SpeechSynthesisVoice | null, rate: number) => {
        if (!voice) return;
        const u = new SpeechSynthesisUtterance(text);
        u.lang = voice.lang || lang;
        u.voice = voice;
        u.volume = this.volume;
        u.rate = rate;
        u.onerror = () => {
          // Silent degrade on iOS silent switch or speech interruption
        };
        synth.speak(u);
      };

      speakOne(`下一站，${stop.nameZh}。${xferZh}`, 'zh-HK', yueVoice, 0.98);
      speakOne(`Next station, ${stop.nameEn}.${xferEn}`, 'en-HK', enVoice, 0.96);
      speakOne(`下一站，${stop.nameZh}。${xferMn}`, 'zh-CN', manVoice, 0.98);
    } catch {
      // Silently ignore speech synthesis errors on restricted/silent devices
    }
  }

  public cancelSpeech(): void {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
  }

  public dispose(): void {
    this.disposed = true;
    if (typeof window !== 'undefined') {
      window.removeEventListener('pointerdown', this.onUserGesture);
      window.removeEventListener('touchstart', this.onUserGesture);
      window.removeEventListener('keydown', this.onUserGesture);
      if ('speechSynthesis' in window) {
        try {
          window.speechSynthesis.removeEventListener('voiceschanged', this.onVoicesChanged);
        } catch {
          // Ignore
        }
      }
    }
    this.cancelSpeech();
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
