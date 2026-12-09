import {
  clamp,
  type AudioTelemetry,
  type RacePhase,
  type VehicleAudioProfile,
} from '../contracts/index';

const DRIFT_SAMPLE_URL = '/audio/drift_screech.wav';
const MASTER_VOLUME = 0.42;

const DEFAULT_AUDIO_PROFILE: VehicleAudioProfile = {
  id: 'gt3r-flat6',
  lowSampleUrl: '/audio/gt3rs_low.wav',
  highSampleUrl: '/audio/gt3rs_high.wav',
  fallbackLowSampleUrl: '/audio/gt3rs_low.wav',
  fallbackHighSampleUrl: '/audio/gt3rs_high.wav',
  lowBaseRpm: 2320,
  highBaseRpm: 5360,
  crossfadeStartRpm: 3200,
  crossfadeEndRpm: 5800,
  pitchScale: 1.0,
  lowpassBoostHz: 0,
  resonanceFilterHz: 900,
  resonanceGainDb: 0,
};

interface CachedEngineBuffers {
  low: AudioBuffer;
  high: AudioBuffer;
  usedFallback: boolean;
}

type SampleLoadState = 'idle' | 'loading' | 'loaded' | 'fallback';

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;

  // Dual-layer sample playback graph
  private lowSource: AudioBufferSourceNode | null = null;
  private highSource: AudioBufferSourceNode | null = null;
  private lowLayerGain: GainNode | null = null;
  private highLayerGain: GainNode | null = null;
  private engineLowpass: BiquadFilterNode | null = null;
  private engineResonance: BiquadFilterNode | null = null;
  private engineCutGain: GainNode | null = null;
  private engineGain: GainNode | null = null;

  private activeProfile: VehicleAudioProfile = DEFAULT_AUDIO_PROFILE;
  private activeEngineUsedFallback = false;
  private readonly engineBufferCache = new Map<string, CachedEngineBuffers>();
  private engineLoadToken = 0;

  // Minimal fallback oscillators (only activated if WAV fetch/decode fails)
  private fallbackOsc1: OscillatorNode | null = null;
  private fallbackOsc2: OscillatorNode | null = null;

  // Tire drift screech sample & kerb/gravel rumble
  private driftSource: AudioBufferSourceNode | null = null;
  private driftGain: GainNode | null = null;
  private fallbackTireSource: AudioBufferSourceNode | null = null;
  private kerbOsc: OscillatorNode | null = null;
  private kerbGain: GainNode | null = null;

  private muted = false;
  private initialized = false;
  private sampleState: SampleLoadState = 'idle';
  private driftSampleState: SampleLoadState = 'idle';
  private lastCountdownLights = 0;
  private lastPhase: RacePhase = 'countdown';
  private hasTelemetry = false;
  private prevGear = 1;

  private readonly onGesture = (): void => {
    this.unlock();
  };

  constructor() {
    if (typeof window !== 'undefined') {
      window.addEventListener('pointerdown', this.onGesture, { passive: true });
      window.addEventListener('touchstart', this.onGesture, { passive: true });
      window.addEventListener('keydown', this.onGesture, { passive: true });
    }
  }

  public unlock(): void {
    if (typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    if (!this.ctx) {
      this.ctx = new AudioCtx();
      this.setupGraph(this.ctx);
    }

    if (this.ctx.state !== 'running') {
      void this.ctx.resume();
    }

    if (this.sampleState === 'idle') {
      void this.loadEngineSamples(this.ctx, this.activeProfile);
    }
    if (this.driftSampleState === 'idle') {
      void this.loadDriftSample(this.ctx);
    }
  }

  private setupGraph(ctx: AudioContext): void {
    if (this.initialized) return;
    this.initialized = true;

    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = this.muted ? 0 : MASTER_VOLUME;
    this.masterGain.connect(ctx.destination);

    // Lightweight sample engine bus: low/high layer gains -> throttle lowpass -> PDK shift cut -> engineGain -> master
    this.lowLayerGain = ctx.createGain();
    this.lowLayerGain.gain.value = 1.0;
    this.highLayerGain = ctx.createGain();
    this.highLayerGain.gain.value = 0.0;

    this.engineLowpass = ctx.createBiquadFilter();
    this.engineLowpass.type = 'lowpass';
    this.engineLowpass.frequency.value = 1400;
    this.engineLowpass.Q.value = 0.85;

    this.engineResonance = ctx.createBiquadFilter();
    this.engineResonance.type = 'peaking';
    this.engineResonance.frequency.value = this.activeProfile.resonanceFilterHz ?? 900;
    this.engineResonance.Q.value = 2.2;
    this.engineResonance.gain.value = 0;

    this.engineCutGain = ctx.createGain();
    this.engineCutGain.gain.value = 1.0;

    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0.0;

    this.lowLayerGain.connect(this.engineLowpass);
    this.highLayerGain.connect(this.engineLowpass);
    this.engineLowpass.connect(this.engineResonance);
    this.engineResonance.connect(this.engineCutGain);
    this.engineCutGain.connect(this.engineGain);
    this.engineGain.connect(this.masterGain);

    // Drift tire screech gain bus (persistent sample buffer connects asynchronously)
    this.driftGain = ctx.createGain();
    this.driftGain.gain.value = 0;
    this.driftGain.connect(this.masterGain);

    // Kerb / gravel rumble
    this.kerbOsc = ctx.createOscillator();
    this.kerbOsc.type = 'square';
    this.kerbOsc.frequency.value = 38;

    const kerbFilter = ctx.createBiquadFilter();
    kerbFilter.type = 'lowpass';
    kerbFilter.frequency.value = 140;

    this.kerbGain = ctx.createGain();
    this.kerbGain.gain.value = 0;

    this.kerbOsc.connect(kerbFilter);
    kerbFilter.connect(this.kerbGain);
    this.kerbGain.connect(this.masterGain);
    this.kerbOsc.start();
  }

  private async fetchAndDecodePair(
    ctx: AudioContext,
    lowUrl: string,
    highUrl: string,
  ): Promise<{ low: AudioBuffer; high: AudioBuffer }> {
    const [lowRes, highRes] = await Promise.all([
      fetch(lowUrl, { cache: 'no-cache' }),
      fetch(highUrl, { cache: 'no-cache' }),
    ]);
    if (!lowRes.ok || !highRes.ok) {
      throw new Error(`HTTP ${lowRes.status}/${highRes.status}`);
    }
    const [lowBufRaw, highBufRaw] = await Promise.all([
      lowRes.arrayBuffer(),
      highRes.arrayBuffer(),
    ]);
    const [low, high] = await Promise.all([
      ctx.decodeAudioData(lowBufRaw),
      ctx.decodeAudioData(highBufRaw),
    ]);
    return { low, high };
  }

  private async loadEngineSamples(ctx: AudioContext, profile: VehicleAudioProfile): Promise<void> {
    const token = ++this.engineLoadToken;
    this.sampleState = 'loading';
    try {
      let cached = this.engineBufferCache.get(profile.id);
      if (!cached) {
        let usedFallback = false;
        let pair: { low: AudioBuffer; high: AudioBuffer };
        try {
          pair = await this.fetchAndDecodePair(ctx, profile.lowSampleUrl, profile.highSampleUrl);
        } catch {
          if (
            profile.fallbackLowSampleUrl === profile.lowSampleUrl &&
            profile.fallbackHighSampleUrl === profile.highSampleUrl
          ) {
            throw new Error('Primary audio decode failed');
          }
          pair = await this.fetchAndDecodePair(
            ctx,
            profile.fallbackLowSampleUrl,
            profile.fallbackHighSampleUrl,
          );
          usedFallback = true;
        }
        cached = { low: pair.low, high: pair.high, usedFallback };
        this.engineBufferCache.set(profile.id, cached);
      }

      if (
        token !== this.engineLoadToken ||
        !this.ctx ||
        this.ctx !== ctx ||
        !this.lowLayerGain ||
        !this.highLayerGain ||
        !this.engineGain
      ) {
        return;
      }

      try {
        this.lowSource?.stop();
        this.highSource?.stop();
      } catch {
        // Ignore already-stopped nodes
      }
      this.lowSource?.disconnect();
      this.highSource?.disconnect();
      if (this.fallbackOsc1 || this.fallbackOsc2) {
        try {
          this.fallbackOsc1?.stop();
          this.fallbackOsc2?.stop();
        } catch {
          // Ignore already-stopped nodes
        }
        this.fallbackOsc1?.disconnect();
        this.fallbackOsc2?.disconnect();
        this.fallbackOsc1 = null;
        this.fallbackOsc2 = null;
      }

      const lowSrc = ctx.createBufferSource();
      lowSrc.buffer = cached.low;
      lowSrc.loop = true;
      lowSrc.connect(this.lowLayerGain);

      const highSrc = ctx.createBufferSource();
      highSrc.buffer = cached.high;
      highSrc.loop = true;
      highSrc.connect(this.highLayerGain);

      lowSrc.start();
      highSrc.start();

      this.lowSource = lowSrc;
      this.highSource = highSrc;
      this.activeEngineUsedFallback = cached.usedFallback;
      this.sampleState = 'loaded';
    } catch {
      if (token !== this.engineLoadToken || !this.ctx || this.ctx !== ctx) return;
      this.activateFallbackSynth(ctx);
    }
  }

  private activateFallbackSynth(ctx: AudioContext): void {
    if (!this.engineLowpass || this.fallbackOsc1) return;
    this.sampleState = 'fallback';

    const osc1 = ctx.createOscillator();
    osc1.type = 'sawtooth';
    osc1.frequency.value = 80;

    const osc2 = ctx.createOscillator();
    osc2.type = 'triangle';
    osc2.frequency.value = 160;

    const g = ctx.createGain();
    g.gain.value = 0.25;

    osc1.connect(g);
    osc2.connect(g);
    g.connect(this.engineLowpass);

    osc1.start();
    osc2.start();
    this.fallbackOsc1 = osc1;
    this.fallbackOsc2 = osc2;
  }

  private async loadDriftSample(ctx: AudioContext): Promise<void> {
    this.driftSampleState = 'loading';
    try {
      const res = await fetch(DRIFT_SAMPLE_URL, { cache: 'no-cache' });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const rawBuf = await res.arrayBuffer();
      const audioBuf = await ctx.decodeAudioData(rawBuf);

      if (!this.ctx || this.ctx !== ctx || !this.driftGain) {
        return;
      }

      const src = ctx.createBufferSource();
      src.buffer = audioBuf;
      src.loop = true;
      src.playbackRate.value = 1.0;
      src.connect(this.driftGain);
      src.start();

      this.driftSource = src;
      this.driftSampleState = 'loaded';
    } catch {
      if (!this.ctx || this.ctx !== ctx || !this.driftGain) return;
      this.activateFallbackTireNoise(ctx);
    }
  }

  private activateFallbackTireNoise(ctx: AudioContext): void {
    if (!this.driftGain || this.fallbackTireSource) return;
    this.driftSampleState = 'fallback';

    const bufferSize = ctx.sampleRate * 2;
    const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = Math.random() * 2 - 1;
    }

    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1150;
    filter.Q.value = 1.4;

    src.connect(filter);
    filter.connect(this.driftGain);
    src.start();
    this.fallbackTireSource = src;
  }

  public setAudioProfile(profile: VehicleAudioProfile): void {
    if (profile.id === this.activeProfile.id) return;
    this.activeProfile = profile;
    if (this.ctx && this.initialized) {
      void this.loadEngineSamples(this.ctx, profile);
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : MASTER_VOLUME, this.ctx.currentTime, 0.02);
    }
  }

  public update(telemetry: AudioTelemetry): void {
    if (telemetry.muted !== this.muted) {
      this.setMuted(telemetry.muted);
    }
    if (!this.ctx || !this.initialized) return;

    const now = this.ctx.currentTime;
    if (telemetry.engineSilent) {
      this.engineGain?.gain.setTargetAtTime(0, now, 0.04);
      this.driftGain?.gain.setTargetAtTime(0, now, 0.04);
      this.kerbGain?.gain.setTargetAtTime(0, now, 0.04);
      return;
    }

    const redline = Math.max(2000, telemetry.redlineRpm);
    const rpm = clamp(telemetry.rpm, 800, redline * 1.06);
    const rpmNorm = clamp(rpm / redline, 0.12, 1.06);
    const throttle = clamp(telemetry.throttle, 0, 1);

    if (!this.hasTelemetry) {
      this.hasTelemetry = true;
      this.prevGear = telemetry.gear;
    }

    // Subtle ~45ms PDK shift dip on gear changes
    if (telemetry.gear !== this.prevGear) {
      if (telemetry.gear >= 1 && this.prevGear >= 1 && rpm > 2800 && !this.muted && this.engineCutGain) {
        const cut = this.engineCutGain.gain;
        cut.cancelScheduledValues(now);
        cut.setValueAtTime(1.0, now);
        cut.linearRampToValueAtTime(0.28, now + 0.008);
        cut.linearRampToValueAtTime(1.0, now + 0.048);
      }
      this.prevGear = telemetry.gear;
    }

    const profile = this.activeProfile;
    const usingFallbackShape = this.activeEngineUsedFallback;
    const pitchScale = usingFallbackShape ? profile.pitchScale : 1.0;
    const lowpassBoost = usingFallbackShape ? profile.lowpassBoostHz : 0;
    const resGain = usingFallbackShape ? (profile.resonanceGainDb ?? 0) : 0;
    const resFreq = profile.resonanceFilterHz ?? 900;

    if (this.sampleState === 'loaded') {
      const lowRate = clamp((rpm / profile.lowBaseRpm) * pitchScale, 0.45, 3.0);
      const highRate = clamp((rpm / profile.highBaseRpm) * pitchScale, 0.40, 2.05);

      this.lowSource?.playbackRate.setTargetAtTime(lowRate, now, 0.015);
      this.highSource?.playbackRate.setTargetAtTime(highRate, now, 0.015);

      // Equal-power cos/sin crossfade across active vehicle RPM band
      const span = Math.max(100, profile.crossfadeEndRpm - profile.crossfadeStartRpm);
      const blend = clamp((rpm - profile.crossfadeStartRpm) / span, 0, 1);
      const theta = blend * Math.PI * 0.5;
      this.lowLayerGain?.gain.setTargetAtTime(Math.cos(theta), now, 0.02);
      this.highLayerGain?.gain.setTargetAtTime(Math.sin(theta), now, 0.02);

      // Throttle load filter & optional V12 formant resonance
      const cutoffHz = 1150 + lowpassBoost + throttle * 5400 + rpmNorm * (200 + throttle * 1450);
      this.engineLowpass?.frequency.setTargetAtTime(cutoffHz, now, 0.025);
      this.engineResonance?.frequency.setTargetAtTime(resFreq + rpmNorm * 320, now, 0.03);
      this.engineResonance?.gain.setTargetAtTime(resGain, now, 0.03);
      this.engineGain?.gain.setTargetAtTime(0.28 + throttle * 0.34 + rpmNorm * 0.14, now, 0.025);
    } else if (this.sampleState === 'fallback') {
      const crankHz = (rpm / 60) * pitchScale;
      this.fallbackOsc1?.frequency.setTargetAtTime(crankHz * 3.0, now, 0.02);
      this.fallbackOsc2?.frequency.setTargetAtTime(crankHz * 6.02, now, 0.02);
      const cutoffHz = 1150 + lowpassBoost + throttle * 4500 + rpmNorm * 1200;
      this.engineLowpass?.frequency.setTargetAtTime(cutoffHz, now, 0.025);
      this.engineResonance?.frequency.setTargetAtTime(resFreq + rpmNorm * 320, now, 0.03);
      this.engineResonance?.gain.setTargetAtTime(resGain, now, 0.03);
      this.engineGain?.gain.setTargetAtTime(0.16 + throttle * 0.20, now, 0.025);
    }

    const slipMag = Math.max(telemetry.maxLateralSlip, telemetry.maxLongitudinalSlip);
    const speedFactor = clamp((telemetry.speedMs - 5) / 28, 0, 1);
    const angleNorm = clamp((telemetry.driftAngleDeg ?? 0) / 48, 0, 1);
    const driftIntensity = clamp(telemetry.driftIntensity ?? 0, 0, 1);
    const driftStage = telemetry.driftStage ?? 'none';
    const isDrifting =
      driftStage !== 'none' ||
      telemetry.driftState === 'initiating' ||
      telemetry.driftState === 'drifting';
    const onHardSurface = telemetry.surface !== 'grass' && telemetry.surface !== 'gravel';

    let driftVolume = 0;
    if (!this.muted && telemetry.speedMs > 4 && onHardSurface) {
      if (isDrifting) {
        if (driftStage === 'out_of_control') {
          driftVolume = (0.31 + 0.10 * angleNorm) * (0.65 + 0.35 * speedFactor);
        } else if (driftStage === 'high_risk') {
          driftVolume = (0.22 + 0.10 * angleNorm) * (0.55 + 0.45 * speedFactor);
        } else if (driftStage === 'safe') {
          driftVolume = (0.12 + 0.10 * Math.max(angleNorm, driftIntensity)) * (0.45 + 0.55 * speedFactor);
        } else {
          driftVolume = 0.10 * speedFactor * Math.max(0.4, driftIntensity);
        }
      } else if (slipMag >= 0.24 && telemetry.speedMs > 6) {
        driftVolume = clamp((slipMag - 0.22) * 0.45, 0, 0.16) * speedFactor;
      }
    }

    const driftTau = driftVolume > 0.001 ? 0.045 : 0.06;
    this.driftGain?.gain.setTargetAtTime(clamp(driftVolume, 0, 0.41), now, driftTau);
    if (this.driftSource && this.driftSampleState === 'loaded') {
      const targetRate = clamp(0.92 + speedFactor * 0.12 + angleNorm * 0.08, 0.92, 1.12);
      this.driftSource.playbackRate.setTargetAtTime(targetRate, now, 0.05);
    }

    const rumbleSurface =
      telemetry.surface === 'kerb' || telemetry.surface === 'gravel' || telemetry.surface === 'grass';
    const kerbLevel = rumbleSurface && telemetry.speedMs > 2 ? clamp(telemetry.speedMs / 30, 0, 0.32) : 0;
    this.kerbGain?.gain.setTargetAtTime(kerbLevel, now, 0.02);
    this.kerbOsc?.frequency.setTargetAtTime(24 + clamp(telemetry.speedMs * 1.1, 0, 48), now, 0.03);
  }

  public updateCountdown(phase: RacePhase, countdownLights: number): void {
    if (phase === 'countdown' && countdownLights > this.lastCountdownLights && countdownLights > 0) {
      this.playBeep(520, 0.11);
    } else if (this.lastPhase === 'countdown' && phase === 'running') {
      this.playBeep(880, 0.28);
    }
    this.lastCountdownLights = countdownLights;
    this.lastPhase = phase;
  }

  public playCreditTick(isFinal = false): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    if (isFinal) {
      const osc1 = this.ctx.createOscillator();
      const gain1 = this.ctx.createGain();
      osc1.type = 'triangle';
      osc1.frequency.setValueAtTime(1568, now);
      gain1.gain.setValueAtTime(0.16, now);
      gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
      osc1.connect(gain1);
      gain1.connect(this.masterGain);
      osc1.start(now);
      osc1.stop(now + 0.145);

      const osc2 = this.ctx.createOscillator();
      const gain2 = this.ctx.createGain();
      osc2.type = 'sine';
      osc2.frequency.setValueAtTime(2093, now);
      gain2.gain.setValueAtTime(0.09, now);
      gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
      osc2.connect(gain2);
      gain2.connect(this.masterGain);
      osc2.start(now);
      osc2.stop(now + 0.145);
      return;
    }

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(1380, now);
    osc.frequency.exponentialRampToValueAtTime(1620, now + 0.032);
    gain.gain.setValueAtTime(0.11, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.032);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.036);
  }

  private playBeep(freq: number, durationSec: number): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.35, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + durationSec);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + durationSec);
  }

  public destroy(): void {
    if (typeof window !== 'undefined') {
      window.removeEventListener('pointerdown', this.onGesture);
      window.removeEventListener('touchstart', this.onGesture);
      window.removeEventListener('keydown', this.onGesture);
    }
    try {
      this.lowSource?.stop();
      this.highSource?.stop();
      this.driftSource?.stop();
      this.fallbackTireSource?.stop();
      this.fallbackOsc1?.stop();
      this.fallbackOsc2?.stop();
    } catch {
      // Ignore already-stopped nodes
    }
    this.lowSource = null;
    this.highSource = null;
    this.driftSource = null;
    this.fallbackTireSource = null;
    this.fallbackOsc1 = null;
    this.fallbackOsc2 = null;
    this.engineBufferCache.clear();
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.initialized = false;
    this.sampleState = 'idle';
    this.driftSampleState = 'idle';
  }
}
