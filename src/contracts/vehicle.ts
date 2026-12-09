import type { ControlInput } from './input';
import type { Vec3 } from './math';
import type { SurfaceType, TrackQuery } from './track';

export type WheelId = 'FL' | 'FR' | 'RL' | 'RR';

export type DriftState = 'idle' | 'initiating' | 'drifting' | 'recovering';

export type DriftStage = 'none' | 'safe' | 'high_risk' | 'out_of_control';

export type DriftDirection = -1 | 0 | 1; // -1 = left, 0 = none, +1 = right

export interface WheelState {
  id: WheelId;
  loadN: number;
  slipRatio: number;
  slipAngleRad: number;
  angularVelocityRadS: number;
  steerAngleRad: number;
  surface: SurfaceType;
  grounded: boolean;
  absActive: boolean;
  tcActive: boolean;
}

export interface VehicleAssists {
  abs: boolean;
  tc: boolean;
}

export interface VehicleConfig {
  massKg: number;
  wheelbaseM: number;
  trackWidthM: number;
  cgHeightM: number;
  frontWeightBias: number;
  wheelRadiusM: number;
  maxSteerRad: number;
  maxBrakeTorqueNm: number;
  idleRpm: number;
  redlineRpm: number;
  gearRatios: readonly number[];
  finalDriveRatio: number;
  dragCoefficientArea: number;
  downforceCoefficientArea: number;
  drivetrainLayout?: 'rwd' | 'awd';
  frontTorqueSplit?: number;
  peakEngineTorqueNm?: number;
  yawInertiaScale?: number;
  rearGripBonus?: number;
}

export interface VehicleState {
  position: Vec3;
  velocity: Vec3;
  yaw: number;
  yawRate: number;
  speedMs: number;
  steer: number;
  throttle: number;
  brake: number;
  handbrake?: number;
  gear: number;
  rpm: number;
  assists: VehicleAssists;
  wheels: Record<WheelId, WheelState>;
  s: number;
  d: number;
  onTrack: boolean;
  driftState?: DriftState;
  driftDir?: DriftDirection;
  driftAngleDeg?: number;
  driftStage?: DriftStage;
  driftAngleRad?: number;
  driftIntensity?: number;
}

export interface TrackRecoveryPose {
  position: Vec3;
  yaw: number;
  s: number;
}

export interface VehicleSimulator {
  readonly config: VehicleConfig;
  getState(): VehicleState;
  reset(position: Vec3, yaw: number): void;
  recoverToTrack(track: TrackQuery): TrackRecoveryPose;
  step(input: ControlInput, track: TrackQuery, dt: number): VehicleState;
}

function createMockWheel(id: WheelId): WheelState {
  return {
    id,
    loadN: 2000,
    slipRatio: 0,
    slipAngleRad: 0,
    angularVelocityRadS: 0,
    steerAngleRad: 0,
    surface: 'asphalt',
    grounded: true,
    absActive: false,
    tcActive: false,
  };
}

/** Create a stationary mock VehicleState at the origin facing +Z. */
export function createMockVehicleState(): VehicleState {
  return {
    position: { x: 0, y: 0, z: 0 },
    velocity: { x: 0, y: 0, z: 0 },
    yaw: 0,
    yawRate: 0,
    speedMs: 0,
    steer: 0,
    throttle: 0,
    brake: 0,
    gear: 1,
    rpm: 2000,
    assists: {
      abs: true,
      tc: true,
    },
    wheels: {
      FL: createMockWheel('FL'),
      FR: createMockWheel('FR'),
      RL: createMockWheel('RL'),
      RR: createMockWheel('RR'),
    },
    s: 0,
    d: 0,
    onTrack: true,
  };
}
