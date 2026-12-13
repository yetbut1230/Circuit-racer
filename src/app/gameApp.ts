import { SoundEngine } from '../audio';
import type {
  AudioTelemetry,
  CameraMode,
  ControlInput,
  GameMode,
  GraphicsQuality,
  LightingPreset,
  RaceSessionState,
  RacingLineMode,
  RenderFrameState,
  StorageAdapter,
  SurfaceType,
  TrackQuery,
  VehicleSimulator,
  VehicleState,
} from '../contracts';
import { FIXED_DT } from '../contracts';
import { ActionCalloutEngine } from '../game/actionCalloutEngine';
import {
  CalloutToastOverlay,
  GarageOverlay,
  HudController,
  MenuOverlay,
  ResultsOverlay,
  TouchControlsOverlay,
} from '../hud';
import { InputManager, isTouchDevice } from '../input';
import { createVehicleSimulator } from '../physics';
import { CreditsStore, getCarById, type CarCatalogEntry } from '../progression';
import { createRaceEngine, evaluateMedal } from '../race';
import { SceneManager } from '../render';
import {
  DEFAULT_TRACK_ID,
  TRACK_REGISTRY,
  TRACK_STORAGE_KEY,
  createTrackById,
  getTrackBestLapMs,
  getTrackCatalogEntry,
  type TrackId,
} from '../track';

const CAMERA_MODES: readonly CameraMode[] = ['chase', 'tcam', 'hood'];
const LIGHTING_PRESETS: readonly LightingPreset[] = ['golden', 'daylight', 'overcast'];
const GRAPHICS_QUALITIES: readonly GraphicsQuality[] = ['high', 'medium', 'low'];
const RACING_LINE_MODES: readonly RacingLineMode[] = ['full', 'braking', 'off'];
const RACING_LINE_MODE_STORAGE_KEY = 'circuit-racer:racing-line-mode:v1';
const CAMERA_SHAKE_STORAGE_KEY = 'circuit-racer:camera-shake:v1';
const MAX_FRAME_DT = 0.05;
const RECOVERY_COOLDOWN_S = 1.0;
const RECOVERY_FLASH_DURATION_S = 0.8;
const RECOVERY_TOAST_DURATION_S = 1.1;

function createLocalStorageAdapter(): StorageAdapter {
  return {
    getItem(key: string): string | null {
      try {
        return typeof window !== 'undefined' ? window.localStorage.getItem(key) : null;
      } catch {
        return null;
      }
    },
    setItem(key: string, value: string): void {
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem(key, value);
        }
      } catch {
        // Ignore storage quota or privacy-mode errors
      }
    },
    removeItem(key: string): void {
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.removeItem(key);
        }
      } catch {
        // Ignore storage errors
      }
    },
  };
}

function pickAudioSurface4(
  s0: SurfaceType,
  s1: SurfaceType,
  s2: SurfaceType,
  s3: SurfaceType,
): SurfaceType {
  if (s0 === 'gravel' || s1 === 'gravel' || s2 === 'gravel' || s3 === 'gravel') return 'gravel';
  if (s0 === 'kerb' || s1 === 'kerb' || s2 === 'kerb' || s3 === 'kerb') return 'kerb';
  if (s0 === 'grass' || s1 === 'grass' || s2 === 'grass' || s3 === 'grass') return 'grass';
  return 'asphalt';
}

function fillAudioTelemetry(
  vehicle: VehicleState,
  redlineRpm: number,
  muted: boolean,
  engineSilent: boolean,
  out: AudioTelemetry,
): AudioTelemetry {
  const { FL, FR, RL, RR } = vehicle.wheels;
  const maxLateralSlip = Math.max(
    Math.abs(Math.sin(FL.slipAngleRad)),
    Math.abs(Math.sin(FR.slipAngleRad)),
    Math.abs(Math.sin(RL.slipAngleRad)),
    Math.abs(Math.sin(RR.slipAngleRad)),
  );
  const maxLongitudinalSlip = Math.max(
    Math.abs(FL.slipRatio),
    Math.abs(FR.slipRatio),
    Math.abs(RL.slipRatio),
    Math.abs(RR.slipRatio),
  );

  out.rpm = vehicle.rpm;
  out.redlineRpm = redlineRpm;
  out.throttle = vehicle.throttle;
  out.speedMs = vehicle.speedMs;
  out.gear = vehicle.gear;
  out.maxLateralSlip = maxLateralSlip;
  out.maxLongitudinalSlip = maxLongitudinalSlip;
  out.surface = pickAudioSurface4(FL.surface, FR.surface, RL.surface, RR.surface);
  out.absActive = FL.absActive || FR.absActive || RL.absActive || RR.absActive;
  out.tcActive = FL.tcActive || FR.tcActive || RL.tcActive || RR.tcActive;
  out.muted = muted;
  out.engineSilent = engineSilent;
  out.driftState = vehicle.driftState;
  out.driftStage = vehicle.driftStage;
  out.driftAngleDeg = vehicle.driftAngleDeg;
  out.driftIntensity = vehicle.driftIntensity;
  return out;
}

export class GameApp {
  private readonly storage = createLocalStorageAdapter();
  private readonly creditsStore = new CreditsStore(this.storage);
  private track: TrackQuery;
  private vehicle: VehicleSimulator;
  private race: ReturnType<typeof createRaceEngine>;
  private readonly input = new InputManager(true);
  private readonly scene: SceneManager;
  private readonly hud: HudController;
  private readonly touchControls: TouchControlsOverlay;
  private readonly menuOverlay: MenuOverlay;
  private readonly garageOverlay: GarageOverlay;
  private readonly resultsOverlay: ResultsOverlay;
  private readonly calloutToast: CalloutToastOverlay;
  private readonly calloutEngine: ActionCalloutEngine;
  private readonly sound = new SoundEngine();

  private mode: GameMode = 'menu';
  private previewCarId: string;
  private raceRewardAwarded = false;
  private preRaceBestLapTimeMs: number | null = null;
  private lastCalloutSectorSeq = 0;
  private sessionDriftCount = 0;
  private sessionDriftTimeS = 0;
  private sessionHighRiskDriftTimeS = 0;
  private sessionMaxDriftAngleDeg = 0;
  private wasDriftingInRace = false;
  private readonly unsubscribeCredits: () => void;
  private readonly onWindowKeyDown = (e: KeyboardEvent): void => {
    if (e.code === 'Escape' && this.mode === 'menu' && this.hud.isSettingsOpen() && !this.hud.isListeningForKey()) {
      this.hud.closeSettings();
    } else if (e.code === 'Escape' && this.mode === 'garage') {
      this.exitGarageToMenu();
    }
  };

  private cameraIndex = 0;
  private lightingIndex = 0;
  private qualityIndex = isTouchDevice() ? 1 : 0;
  private racingLineMode: RacingLineMode = 'full';
  private cameraShakeEnabled = true;
  private muted = false;
  private hudHidden = false;
  private paused = false;
  private smoothedFps: number | undefined = undefined;
  private accumulator = 0;
  private lastTimeMs = 0;
  private rafId: number | null = null;
  private running = false;

  // Buffer discrete vehicle actions across high-refresh frames until a physics step runs
  private pendingShiftUp = false;
  private pendingShiftDown = false;
  private pendingToggleAbs = false;
  private pendingToggleTc = false;
  private recoverCooldownS = 0;
  private recoverFlashS = 0;
  private recoverToastS = 0;
  private lastTouchStartMs = 0;
  private readonly cleanupTouchGuards: Array<() => void> = [];
  private readonly stepInput: ControlInput = {
    throttle: 0,
    brake: 0,
    handbrake: 0,
    steer: 0,
    shiftUp: false,
    shiftDown: false,
    reset: false,
    toggleCamera: false,
    toggleRacingLine: false,
    toggleAbs: false,
    toggleTc: false,
    toggleMute: false,
  };
  private readonly audioTelemetry: AudioTelemetry = {
    rpm: 1600,
    redlineRpm: 9000,
    throttle: 0,
    speedMs: 0,
    gear: 1,
    maxLateralSlip: 0,
    maxLongitudinalSlip: 0,
    surface: 'asphalt',
    absActive: false,
    tcActive: false,
    muted: false,
  };

  constructor(private readonly container: HTMLElement) {
    const savedTrackId = this.storage.getItem(TRACK_STORAGE_KEY);
    const initialTrackEntry = getTrackCatalogEntry(savedTrackId ?? DEFAULT_TRACK_ID);
    this.track = createTrackById(initialTrackEntry.id);
    this.race = createRaceEngine({
      totalLaps: 3,
      countdownSeconds: 3.5,
      storage: this.storage,
      trackId: this.track.definition.id,
    });

    const initialCar = getCarById(this.creditsStore.getSelectedCarId());
    this.previewCarId = initialCar.id;
    this.vehicle = createVehicleSimulator(initialCar.physicsOverrides);
    const savedLineMode = this.storage.getItem(RACING_LINE_MODE_STORAGE_KEY);
    if (savedLineMode === 'full' || savedLineMode === 'braking' || savedLineMode === 'off') {
      this.racingLineMode = savedLineMode;
    }
    const savedShake = this.storage.getItem(CAMERA_SHAKE_STORAGE_KEY);
    if (savedShake === '0' || savedShake === 'false') {
      this.cameraShakeEnabled = false;
    }

    this.scene = new SceneManager(container, this.track);
    this.scene.setVehicleModel(initialCar.model);
    this.sound.setAudioProfile(initialCar.audioProfile);
    this.touchControls = new TouchControlsOverlay(container, this.input);
    this.hud = new HudController(
      container,
      this.track,
      (action) => this.input.triggerAction(action),
      {
        input: this.input,
        touchControls: this.touchControls,
        onResume: () => {
          if (this.mode === 'menu') {
            this.hud.closeSettings();
          } else {
            this.setMode('racing');
          }
        },
        onRestart: () => {
          this.resetToGrid();
          this.setMode('racing');
        },
        onReturnToMenu: () => {
          this.hud.closeSettings();
          this.equipCar(this.creditsStore.getSelectedCarId());
          this.resetToGrid();
          this.setMode('menu');
        },
        onOpenGarage: () => {
          this.hud.closeSettings();
          this.enterGarage();
        },
        onSetRacingLineMode: (mode) => {
          this.setRacingLineMode(mode);
        },
        onToggleCameraShake: () => {
          this.cameraShakeEnabled = !this.cameraShakeEnabled;
          this.storage.setItem(CAMERA_SHAKE_STORAGE_KEY, this.cameraShakeEnabled ? '1' : '0');
        },
        onLayoutEditorOpenChange: (editorOpen) => {
          if (editorOpen && this.mode === 'racing') {
            this.setPaused(true);
          }
        },
      },
    );

    this.menuOverlay = new MenuOverlay({
      container,
      onStartRace: () => {
        this.equipCar(this.creditsStore.getSelectedCarId());
        this.resetToGrid();
        this.setMode('racing');
      },
      onOpenGarage: () => {
        this.enterGarage();
      },
      onOpenSettings: () => {
        this.hud.openSettings(true, this.buildRenderFrameState(this.vehicle.getState(), false));
      },
      onSelectTrack: (trackId) => {
        this.selectTrack(trackId);
      },
    });

    this.garageOverlay = new GarageOverlay({
      container,
      onBack: () => {
        this.exitGarageToMenu();
      },
      onResetCamera: () => {
        this.scene.resetGarageCamera();
      },
      onPreviewCar: (car: CarCatalogEntry) => {
        this.previewCarId = car.id;
        if (this.creditsStore.isCarOwned(car.id)) {
          this.creditsStore.selectCar(car.id);
          this.equipCar(car.id);
        } else {
          this.scene.setVehicleModel(car.model);
          this.syncOverlays();
        }
      },
      onEquipCar: (carId: string) => {
        if (this.creditsStore.selectCar(carId)) {
          this.equipCar(carId);
        }
      },
      onBuyCar: (carId: string) => {
        const res = this.creditsStore.purchaseCar(carId);
        if (res.ok) {
          this.equipCar(carId);
        }
      },
      onStartWithCar: (carId: string) => {
        if (!this.creditsStore.isCarOwned(carId)) return;
        this.creditsStore.selectCar(carId);
        this.equipCar(carId);
        this.resetToGrid();
        this.setMode('racing');
      },
    });

    this.resultsOverlay = new ResultsOverlay({
      container,
      onRestart: () => {
        this.equipCar(this.creditsStore.getSelectedCarId());
        this.resetToGrid();
        this.setMode('racing');
      },
      onOpenGarage: () => {
        this.enterGarage();
      },
      onReturnToMenu: () => {
        this.equipCar(this.creditsStore.getSelectedCarId());
        this.resetToGrid();
        this.setMode('menu');
      },
      onTickSound: (isFinal) => {
        this.sound.playCreditTick(isFinal);
      },
    });

    this.calloutToast = new CalloutToastOverlay(container);
    this.calloutEngine = new ActionCalloutEngine(this.calloutToast);

    this.unsubscribeCredits = this.creditsStore.onChange(() => {
      this.syncOverlays();
    });

    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this.onWindowKeyDown);
    }

    this.attachSafariTouchGuards();
    this.resetToGrid();
    this.setMode('menu');
  }

  private isInScrollableModal(target: EventTarget | null): boolean {
    return target instanceof Element && target.closest('.hud-modal-body, .results-panel') !== null;
  }

  private attachSafariTouchGuards(): void {
    if (typeof document !== 'undefined') {
      const blockGesture: EventListener = (e: Event) => {
        e.preventDefault();
      };
      const gestureEvents = ['gesturestart', 'gesturechange', 'gestureend'] as const;
      for (const evt of gestureEvents) {
        document.addEventListener(evt, blockGesture, { passive: false });
      }
      this.cleanupTouchGuards.push(() => {
        for (const evt of gestureEvents) {
          document.removeEventListener(evt, blockGesture);
        }
      });
    }

    const onTouchStart = (e: TouchEvent): void => {
      if (this.isInScrollableModal(e.target)) return;
      const now = Date.now();
      if (e.touches.length > 1) {
        e.preventDefault();
      } else if (this.lastTouchStartMs > 0 && now - this.lastTouchStartMs < 300) {
        e.preventDefault();
      }
      if (e.touches.length === 1) {
        this.lastTouchStartMs = now;
      }
    };

    const onTouchMove = (e: TouchEvent): void => {
      if (this.isInScrollableModal(e.target)) return;
      if (e.touches.length > 1) {
        e.preventDefault();
        return;
      }
      if (e.target instanceof HTMLInputElement && e.target.type === 'range') {
        return;
      }
      e.preventDefault();
    };

    this.container.addEventListener('touchstart', onTouchStart, { passive: false });
    this.container.addEventListener('touchmove', onTouchMove, { passive: false });
    this.cleanupTouchGuards.push(() => {
      this.container.removeEventListener('touchstart', onTouchStart);
      this.container.removeEventListener('touchmove', onTouchMove);
    });
  }

  private equipCar(carId: string): void {
    const car = getCarById(carId);
    this.vehicle = createVehicleSimulator(car.physicsOverrides);
    const { position, yaw } = this.track.definition.spawnPose;
    this.vehicle.reset(position, yaw);
    this.scene.setVehicleModel(car.model);
    this.sound.setAudioProfile(car.audioProfile);
    this.previewCarId = car.id;
    this.syncOverlays();
  }

  private enterGarage(): void {
    const active = getCarById(this.creditsStore.getSelectedCarId());
    this.previewCarId = active.id;
    this.resetToGrid();
    this.scene.setVehicleModel(active.model);
    this.sound.setAudioProfile(active.audioProfile);
    this.scene.resetGarageCamera();
    this.setMode('garage');
  }

  private exitGarageToMenu(): void {
    const active = getCarById(this.creditsStore.getSelectedCarId());
    this.previewCarId = active.id;
    this.scene.setVehicleModel(active.model);
    this.sound.setAudioProfile(active.audioProfile);
    this.setMode('menu');
  }

  private syncOverlays(): void {
    const profile = this.creditsStore.getProfile();
    const activeCar = getCarById(profile.selectedCarId);
    const bestLapsByTrack: Partial<Record<TrackId, number | null>> = {};
    for (const entry of TRACK_REGISTRY) {
      bestLapsByTrack[entry.id] = getTrackBestLapMs(this.storage, entry.id);
    }
    const activeTrackId = getTrackCatalogEntry(this.track.definition.id).id;
    this.menuOverlay.sync(profile.credits, activeCar, activeTrackId, bestLapsByTrack);
    this.garageOverlay.sync(profile, this.previewCarId);
  }

  public selectTrack(trackId: TrackId): void {
    const entry = getTrackCatalogEntry(trackId);
    this.storage.setItem(TRACK_STORAGE_KEY, entry.id);
    if (this.track.definition.id === entry.id) {
      this.syncOverlays();
      return;
    }

    const nextTrack = createTrackById(entry.id);
    this.track = nextTrack;
    this.race = createRaceEngine({
      totalLaps: 3,
      countdownSeconds: 3.5,
      storage: this.storage,
      trackId: nextTrack.definition.id,
    });
    this.scene.setTrack(nextTrack);
    this.hud.setTrack(nextTrack);
    this.resetToGrid();
    this.syncOverlays();
  }

  private setMode(nextMode: GameMode): void {
    this.mode = nextMode;
    this.paused = nextMode === 'paused';
    this.input.setSuspended(nextMode !== 'racing');
    if (nextMode !== 'racing') {
      this.accumulator = 0;
    }

    this.menuOverlay.setVisible(nextMode === 'menu');
    this.garageOverlay.setVisible(nextMode === 'garage');
    if (nextMode !== 'results') {
      this.resultsOverlay.hide();
    }
    this.hud.setRacingHudVisible(nextMode === 'racing' || nextMode === 'paused');
    this.touchControls.setModeVisible(nextMode === 'racing');
    this.calloutToast.setVisible(nextMode === 'racing' && !this.hudHidden);

    if (nextMode !== 'paused' && nextMode !== 'menu') {
      this.hud.closeSettings();
    }
    this.syncOverlays();
  }

  private setPaused(paused: boolean): void {
    if (this.mode !== 'racing' && this.mode !== 'paused') return;
    if (this.paused === paused) return;
    this.setMode(paused ? 'paused' : 'racing');
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    this.lastTimeMs = performance.now();
    this.rafId = window.requestAnimationFrame(this.loop);
  }

  public destroy(): void {
    this.running = false;
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.onWindowKeyDown);
    }
    this.unsubscribeCredits();
    for (const cleanup of this.cleanupTouchGuards) {
      cleanup();
    }
    this.cleanupTouchGuards.length = 0;
    this.input.destroy();
    this.touchControls.destroy();
    this.menuOverlay.destroy();
    this.garageOverlay.destroy();
    this.resultsOverlay.destroy();
    this.calloutToast.destroy();
    this.hud.destroy();
    this.scene.destroy();
    this.sound.destroy();
  }

  private resetToGrid(): void {
    const { position, yaw } = this.track.definition.spawnPose;
    this.vehicle.reset(position, yaw);
    this.race.reset();
    this.calloutEngine.reset();
    this.calloutToast.clear();
    this.scene.clearVfx();
    this.scene.onVehicleRecovered(this.vehicle.getState());
    this.accumulator = 0;
    this.pendingShiftUp = false;
    this.pendingShiftDown = false;
    this.pendingToggleAbs = false;
    this.pendingToggleTc = false;
    this.recoverCooldownS = 0;
    this.recoverFlashS = 0;
    this.recoverToastS = 0;
    this.raceRewardAwarded = false;
    this.sessionDriftCount = 0;
    this.sessionDriftTimeS = 0;
    this.sessionHighRiskDriftTimeS = 0;
    this.sessionMaxDriftAngleDeg = 0;
    this.wasDriftingInRace = false;
    this.lastCalloutSectorSeq = 0;
    this.preRaceBestLapTimeMs = this.race.getState().bestLapTimeMs;
  }

  private handleRaceFinished(raceState: RaceSessionState): void {
    if (this.raceRewardAwarded) return;
    this.raceRewardAwarded = true;

    const lapTimesMs = [...raceState.lapTimesMs];
    const totalTimeMs = lapTimesMs.reduce((sum, t) => sum + t, 0);
    const sessionBestLapMs =
      lapTimesMs.length > 0 ? Math.min(...lapTimesMs) : raceState.bestLapTimeMs;
    const isNewBest =
      raceState.bestLapTimeMs !== null &&
      (this.preRaceBestLapTimeMs === null || raceState.bestLapTimeMs < this.preRaceBestLapTimeMs);

    const finishReward = 150;
    const newBestBonus = isNewBest ? 50 : 0;
    const driftBonus =
      this.sessionDriftTimeS >= 1.0
        ? Math.min(100, Math.round(this.sessionDriftTimeS * 8 + this.sessionHighRiskDriftTimeS * 6))
        : 0;
    const { skillBonus, actionCount: skillActionCount } = this.calloutEngine.getSummary();
    const medal = evaluateMedal(this.track.definition.id, sessionBestLapMs);
    const medalBonus = medal.bonusCr;
    const totalEarned = finishReward + newBestBonus + driftBonus + skillBonus + medalBonus;

    const startBalance = this.creditsStore.getCredits();
    this.creditsStore.awardCredits(totalEarned);
    this.setMode('results');

    const activeCar = getCarById(this.creditsStore.getSelectedCarId());
    this.resultsOverlay.show({
      trackName: this.track.definition.name,
      carName: activeCar.name,
      totalTimeMs,
      sessionBestLapMs,
      isNewBest,
      lapTimesMs,
      driftCount: this.sessionDriftCount,
      driftTimeS: this.sessionDriftTimeS,
      maxDriftAngleDeg: Math.round(this.sessionMaxDriftAngleDeg),
      startBalance,
      finishReward,
      newBestBonus,
      driftBonus,
      skillBonus,
      skillActionCount,
      medalTier: medal.tier,
      medalLabel: medal.labelZh,
      medalBonus,
      totalEarned,
    });
  }

  private recoverToTrack(): void {
    this.vehicle.recoverToTrack(this.track);
    this.scene.onVehicleRecovered(this.vehicle.getState());
    this.recoverCooldownS = RECOVERY_COOLDOWN_S;
    this.recoverFlashS = RECOVERY_FLASH_DURATION_S;
    this.recoverToastS = RECOVERY_TOAST_DURATION_S;
    this.pendingShiftUp = false;
    this.pendingShiftDown = false;
  }

  private setRacingLineMode(mode: RacingLineMode): void {
    if (this.racingLineMode === mode) return;
    this.racingLineMode = mode;
    this.storage.setItem(RACING_LINE_MODE_STORAGE_KEY, mode);
  }

  private buildRenderFrameState(
    vehicleState: VehicleState,
    drivingInputActive: boolean,
  ): RenderFrameState {
    return {
      vehicle: vehicleState,
      race: this.race.getState(),
      cameraMode: CAMERA_MODES[this.cameraIndex],
      gameMode: this.mode,
      credits: this.creditsStore.getCredits(),
      showRacingLine: this.racingLineMode !== 'off',
      racingLineMode: this.racingLineMode,
      muted: this.muted,
      alpha: this.accumulator / FIXED_DT,
      lightingPreset: LIGHTING_PRESETS[this.lightingIndex],
      graphicsQuality: GRAPHICS_QUALITIES[this.qualityIndex],
      cameraShakeEnabled: this.cameraShakeEnabled,
      fps: this.smoothedFps,
      hudHidden: this.hudHidden,
      paused: this.paused,
      drivingInputActive,
      recoveryFlashRemainingS: this.recoverFlashS,
      recoveryCooldownRatio: this.recoverCooldownS / RECOVERY_COOLDOWN_S,
      recoveryNoticeActive: this.recoverToastS > 0,
    };
  }

  private readonly loop = (nowMs: number): void => {
    if (!this.running) return;

    const rawDt = (nowMs - this.lastTimeMs) / 1000;
    this.lastTimeMs = nowMs;
    const frameDt = Math.min(MAX_FRAME_DT, Math.max(0, rawDt));

    if (rawDt > 0.001 && rawDt < 0.5) {
      const instFps = 1 / rawDt;
      this.smoothedFps =
        this.smoothedFps === undefined ? instFps : this.smoothedFps * 0.9 + instFps * 0.1;
    }

    const isRacing = this.mode === 'racing';
    const preVehicle = this.vehicle.getState();
    const polled = this.input.poll(preVehicle.speedMs, frameDt);

    if (
      polled.togglePause &&
      (this.mode === 'racing' || this.mode === 'paused') &&
      !this.hud.isLayoutEditorOpen() &&
      !this.hud.isListeningForKey()
    ) {
      this.setPaused(!this.paused);
    }

    if (polled.toggleCamera && isRacing) {
      this.cameraIndex = (this.cameraIndex + 1) % CAMERA_MODES.length;
    }
    if (polled.toggleLighting) {
      this.lightingIndex = (this.lightingIndex + 1) % LIGHTING_PRESETS.length;
    }
    if (polled.toggleQuality) {
      this.qualityIndex = (this.qualityIndex + 1) % GRAPHICS_QUALITIES.length;
    }
    if (polled.toggleRacingLine) {
      const idx = RACING_LINE_MODES.indexOf(this.racingLineMode);
      this.setRacingLineMode(RACING_LINE_MODES[(idx + 1) % RACING_LINE_MODES.length]);
    }
    if (polled.toggleMute) {
      this.muted = !this.muted;
      this.sound.setMuted(this.muted);
    }
    if (polled.toggleHud && isRacing) {
      this.hudHidden = !this.hudHidden;
      this.calloutToast.setVisible(!this.hudHidden);
    }

    if (isRacing) {
      this.recoverCooldownS = Math.max(0, this.recoverCooldownS - frameDt);
      this.recoverFlashS = Math.max(0, this.recoverFlashS - frameDt);
      this.recoverToastS = Math.max(0, this.recoverToastS - frameDt);

      if (
        polled.reset &&
        this.race.getState().phase === 'running' &&
        this.recoverCooldownS <= 0
      ) {
        this.recoverToTrack();
      }

      if (polled.shiftUp) this.pendingShiftUp = true;
      if (polled.shiftDown) this.pendingShiftDown = true;
      if (polled.toggleAbs) this.pendingToggleAbs = !this.pendingToggleAbs;
      if (polled.toggleTc) this.pendingToggleTc = !this.pendingToggleTc;

      this.accumulator += frameDt;
      while (this.accumulator >= FIXED_DT) {
        const racePhase = this.race.getState().phase;
        this.stepInput.throttle = racePhase === 'countdown' ? 0 : polled.throttle;
        this.stepInput.brake = racePhase === 'countdown' ? 1 : polled.brake;
        this.stepInput.handbrake = racePhase === 'countdown' ? 0 : (polled.handbrake ?? 0);
        this.stepInput.steer = polled.steer;
        this.stepInput.shiftUp = this.pendingShiftUp;
        this.stepInput.shiftDown = this.pendingShiftDown;
        this.stepInput.toggleAbs = this.pendingToggleAbs;
        this.stepInput.toggleTc = this.pendingToggleTc;
        this.pendingShiftUp = false;
        this.pendingShiftDown = false;
        this.pendingToggleAbs = false;
        this.pendingToggleTc = false;

        const vehicleState = this.vehicle.step(this.stepInput, this.track, FIXED_DT);
        const raceState = this.race.step(vehicleState, this.track, FIXED_DT);
        this.accumulator -= FIXED_DT;

        if (raceState.phase === 'running') {
          this.calloutEngine.step(vehicleState, this.track, FIXED_DT);
          const sectorEvt = raceState.lastSectorEvent;
          if (sectorEvt && sectorEvt.seq !== this.lastCalloutSectorSeq) {
            this.lastCalloutSectorSeq = sectorEvt.seq;
            if (sectorEvt.status === 'purple') {
              this.calloutEngine.notifySectorPb(sectorEvt.sector, sectorEvt.timeMs);
            }
          }
          const isDrifting =
            vehicleState.driftState === 'drifting' ||
            vehicleState.driftStage === 'safe' ||
            vehicleState.driftStage === 'high_risk' ||
            vehicleState.driftStage === 'out_of_control';
          if (isDrifting) {
            if (!this.wasDriftingInRace) {
              this.sessionDriftCount += 1;
            }
            this.sessionDriftTimeS += FIXED_DT;
            if (
              vehicleState.driftStage === 'high_risk' ||
              vehicleState.driftStage === 'out_of_control'
            ) {
              this.sessionHighRiskDriftTimeS += FIXED_DT;
            }
            this.sessionMaxDriftAngleDeg = Math.max(
              this.sessionMaxDriftAngleDeg,
              Math.abs(vehicleState.driftAngleDeg ?? 0),
            );
          }
          this.wasDriftingInRace = isDrifting;
        }

        if (raceState.phase === 'finished') {
          this.handleRaceFinished(raceState);
          break;
        }
      }
    } else if (this.mode === 'results') {
      if (this.vehicle.getState().speedMs > 0.4) {
        this.accumulator += frameDt * 0.35;
        while (this.accumulator >= FIXED_DT) {
          this.stepInput.throttle = 0;
          this.stepInput.brake = 0.28;
          this.stepInput.handbrake = 0;
          this.stepInput.steer = 0;
          this.stepInput.shiftUp = false;
          this.stepInput.shiftDown = false;
          this.stepInput.toggleAbs = false;
          this.stepInput.toggleTc = false;
          this.vehicle.step(this.stepInput, this.track, FIXED_DT);
          this.accumulator -= FIXED_DT;
        }
      } else {
        this.accumulator = 0;
      }
    } else {
      this.accumulator = 0;
    }

    const rawVehicleState = this.vehicle.getState();
    const vehicleState: VehicleState =
      this.pendingToggleAbs || this.pendingToggleTc
        ? {
            ...rawVehicleState,
            assists: {
              abs: this.pendingToggleAbs
                ? !rawVehicleState.assists.abs
                : rawVehicleState.assists.abs,
              tc: this.pendingToggleTc
                ? !rawVehicleState.assists.tc
                : rawVehicleState.assists.tc,
            },
          }
        : rawVehicleState;
    const drivingInputActive =
      isRacing &&
      (polled.throttle > 0.05 ||
        Math.abs(polled.steer) > 0.05 ||
        (polled.handbrake ?? 0) > 0.05);
    const frameState = this.buildRenderFrameState(vehicleState, drivingInputActive);

    this.scene.render(frameState);

    if (this.mode === 'racing' || this.mode === 'paused') {
      this.hud.update(
        frameState,
        this.vehicle.config.idleRpm,
        this.vehicle.config.redlineRpm,
      );
    } else if (this.hud.isSettingsOpen()) {
      this.hud.openSettings(true, frameState);
    }

    this.touchControls.updateInputFeedback(
      isRacing ? polled.throttle : 0,
      isRacing ? polled.brake : 0,
      isRacing ? (polled.handbrake ?? 0) : 0,
    );
    if (isRacing) {
      this.sound.updateCountdown(frameState.race.phase, frameState.race.countdownLights);
    }
    this.sound.update(
      fillAudioTelemetry(
        vehicleState,
        this.vehicle.config.redlineRpm,
        this.muted,
        !isRacing,
        this.audioTelemetry,
      ),
    );

    this.rafId = window.requestAnimationFrame(this.loop);
  };
}
