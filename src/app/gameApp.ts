import { SoundEngine } from '../audio';
import {
  FIXED_DT,
  type AudioTelemetry,
  type CameraMode,
  type ControlInput,
  type GraphicsQuality,
  type LightingPreset,
  type RenderFrameState,
  type StorageAdapter,
  type SurfaceType,
  type VehicleState,
} from '../contracts';
import { HudController, TouchControlsOverlay } from '../hud';
import { InputManager, isTouchDevice } from '../input';
import { createVehicleSimulator } from '../physics';
import { createRaceEngine } from '../race';
import { SceneManager } from '../render';
import { createGpCircuit01 } from '../track';

const CAMERA_MODES: readonly CameraMode[] = ['chase', 'tcam', 'hood'];
const LIGHTING_PRESETS: readonly LightingPreset[] = ['golden', 'daylight', 'overcast'];
const GRAPHICS_QUALITIES: readonly GraphicsQuality[] = ['high', 'medium', 'low'];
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
  out.driftState = vehicle.driftState;
  out.driftStage = vehicle.driftStage;
  out.driftAngleDeg = vehicle.driftAngleDeg;
  out.driftIntensity = vehicle.driftIntensity;
  return out;
}

export class GameApp {
  private readonly track = createGpCircuit01();
  private readonly vehicle = createVehicleSimulator();
  private readonly race = createRaceEngine({
    totalLaps: 3,
    countdownSeconds: 3.5,
    storage: createLocalStorageAdapter(),
    trackId: this.track.definition.id,
  });
  private readonly input = new InputManager(true);
  private readonly scene: SceneManager;
  private readonly hud: HudController;
  private readonly touchControls: TouchControlsOverlay;
  private readonly sound = new SoundEngine();

  private cameraIndex = 0;
  private lightingIndex = 0;
  private qualityIndex = isTouchDevice() ? 1 : 0;
  private showRacingLine = true;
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
    this.scene = new SceneManager(container, this.track);
    this.touchControls = new TouchControlsOverlay(container, this.input);
    this.hud = new HudController(
      container,
      this.track,
      (action) => this.input.triggerAction(action),
      {
        input: this.input,
        touchControls: this.touchControls,
        onResume: () => this.setPaused(false),
        onRestart: () => {
          this.setPaused(false);
          this.resetToGrid();
        },
        onLayoutEditorOpenChange: (editorOpen) => {
          if (editorOpen) {
            this.setPaused(true);
          }
        },
      },
    );
    this.attachSafariTouchGuards();
    this.resetToGrid();
  }

  private isInScrollableModal(target: EventTarget | null): boolean {
    return target instanceof Element && target.closest('.hud-modal-body') !== null;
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

  private setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    this.input.setSuspended(paused);
    if (paused) {
      this.accumulator = 0;
    }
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
    for (const cleanup of this.cleanupTouchGuards) {
      cleanup();
    }
    this.cleanupTouchGuards.length = 0;
    this.input.destroy();
    this.touchControls.destroy();
    this.hud.destroy();
    this.scene.destroy();
    this.sound.destroy();
  }

  private resetToGrid(): void {
    const { position, yaw } = this.track.definition.spawnPose;
    this.vehicle.reset(position, yaw);
    this.race.reset();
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

    const preVehicle = this.vehicle.getState();
    const polled = this.input.poll(preVehicle.speedMs, frameDt);

    if (polled.togglePause && !this.hud.isLayoutEditorOpen() && !this.hud.isListeningForKey()) {
      this.setPaused(!this.paused);
    }

    if (polled.toggleCamera) {
      this.cameraIndex = (this.cameraIndex + 1) % CAMERA_MODES.length;
    }
    if (polled.toggleLighting) {
      this.lightingIndex = (this.lightingIndex + 1) % LIGHTING_PRESETS.length;
    }
    if (polled.toggleQuality) {
      this.qualityIndex = (this.qualityIndex + 1) % GRAPHICS_QUALITIES.length;
    }
    if (polled.toggleRacingLine) {
      this.showRacingLine = !this.showRacingLine;
    }
    if (polled.toggleMute) {
      this.muted = !this.muted;
      this.sound.setMuted(this.muted);
    }
    if (polled.toggleHud) {
      this.hudHidden = !this.hudHidden;
    }
    if (!this.paused) {
      this.recoverCooldownS = Math.max(0, this.recoverCooldownS - frameDt);
      this.recoverFlashS = Math.max(0, this.recoverFlashS - frameDt);
      this.recoverToastS = Math.max(0, this.recoverToastS - frameDt);
    }

    if (
      polled.reset &&
      !this.paused &&
      this.race.getState().phase === 'running' &&
      this.recoverCooldownS <= 0
    ) {
      this.recoverToTrack();
    }

    if (polled.shiftUp) this.pendingShiftUp = true;
    if (polled.shiftDown) this.pendingShiftDown = true;
    if (polled.toggleAbs) this.pendingToggleAbs = !this.pendingToggleAbs;
    if (polled.toggleTc) this.pendingToggleTc = !this.pendingToggleTc;

    if (!this.paused) {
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
        this.race.step(vehicleState, this.track, FIXED_DT);
        this.accumulator -= FIXED_DT;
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
    const raceState = this.race.getState();
    const drivingInputActive =
      !this.paused &&
      (polled.throttle > 0.05 ||
        Math.abs(polled.steer) > 0.05 ||
        (polled.handbrake ?? 0) > 0.05);
    const frameState: RenderFrameState = {
      vehicle: vehicleState,
      race: raceState,
      cameraMode: CAMERA_MODES[this.cameraIndex],
      showRacingLine: this.showRacingLine,
      muted: this.muted,
      alpha: this.accumulator / FIXED_DT,
      lightingPreset: LIGHTING_PRESETS[this.lightingIndex],
      graphicsQuality: GRAPHICS_QUALITIES[this.qualityIndex],
      fps: this.smoothedFps,
      hudHidden: this.hudHidden,
      paused: this.paused,
      drivingInputActive,
      recoveryFlashRemainingS: this.recoverFlashS,
      recoveryCooldownRatio: this.recoverCooldownS / RECOVERY_COOLDOWN_S,
      recoveryNoticeActive: this.recoverToastS > 0,
    };

    this.scene.render(frameState);
    this.hud.update(
      frameState,
      this.vehicle.config.idleRpm,
      this.vehicle.config.redlineRpm,
    );
    this.touchControls.updateInputFeedback(
      this.paused ? 0 : polled.throttle,
      this.paused ? 0 : polled.brake,
      this.paused ? 0 : (polled.handbrake ?? 0),
    );
    if (!this.paused) {
      this.sound.updateCountdown(raceState.phase, raceState.countdownLights);
    }
    this.sound.update(
      fillAudioTelemetry(
        vehicleState,
        this.vehicle.config.redlineRpm,
        this.muted || this.paused,
        this.audioTelemetry,
      ),
    );

    this.rafId = window.requestAnimationFrame(this.loop);
  };
}
