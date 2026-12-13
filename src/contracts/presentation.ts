import type { RaceSessionState } from './race';
import type { SurfaceType } from './track';
import type { DriftStage, DriftState, VehicleState } from './vehicle';

export type CameraMode = 'chase' | 'tcam' | 'hood';

export type GameMode = 'menu' | 'garage' | 'racing' | 'paused' | 'results';

export type LightingPreset = 'golden' | 'daylight' | 'overcast';

export type GraphicsQuality = 'high' | 'medium' | 'low';

export type RacingLineMode = 'full' | 'braking' | 'off';

export interface RenderFrameState {
  vehicle: VehicleState;
  race: RaceSessionState;
  cameraMode: CameraMode;
  gameMode?: GameMode;
  credits?: number;
  showRacingLine: boolean;
  racingLineMode?: RacingLineMode;
  muted: boolean;
  alpha: number;
  lightingPreset?: LightingPreset;
  graphicsQuality?: GraphicsQuality;
  cameraShakeEnabled?: boolean;
  fps?: number;
  hudHidden?: boolean;
  paused?: boolean;
  drivingInputActive?: boolean;
  recoveryFlashRemainingS?: number;
  recoveryCooldownRatio?: number;
  recoveryNoticeActive?: boolean;
}

export interface VehicleAudioProfile {
  readonly id: string;
  readonly lowSampleUrl: string;
  readonly highSampleUrl: string;
  readonly fallbackLowSampleUrl: string;
  readonly fallbackHighSampleUrl: string;
  readonly lowBaseRpm: number;
  readonly highBaseRpm: number;
  readonly crossfadeStartRpm: number;
  readonly crossfadeEndRpm: number;
  readonly pitchScale: number;
  readonly lowpassBoostHz: number;
  readonly resonanceFilterHz?: number;
  readonly resonanceGainDb?: number;
}

export interface AudioTelemetry {
  rpm: number;
  redlineRpm: number;
  throttle: number;
  speedMs: number;
  gear: number;
  maxLateralSlip: number;
  maxLongitudinalSlip: number;
  surface: SurfaceType;
  absActive: boolean;
  tcActive: boolean;
  muted: boolean;
  engineSilent?: boolean;
  driftState?: DriftState;
  driftStage?: DriftStage;
  driftAngleDeg?: number;
  driftIntensity?: number;
}
