import { clamp } from '../contracts/math';
import type { VehicleConfig } from '../contracts/vehicle';

export interface DrivetrainState {
  gear: number; // -1 = reverse, 1..N = forward gears
  rpm: number;
  shiftCooldownS: number;
}

export interface DrivetrainStepInput {
  throttle: number;
  brake: number;
  wheelAngularVelocityAvg: number;
  forwardSpeedMs: number;
  shiftUp: boolean;
  shiftDown: boolean;
  dt: number;
}

export interface DrivetrainStepOutput {
  gear: number;
  rpm: number;
  driveTorqueNm: number;
  shiftCooldownS: number;
}

const REVERSE_GEAR_RATIO = -3.1;
const PEAK_ENGINE_TORQUE_NM = 500;
const SHIFT_COOLDOWN_S = 0.14;

/**
 * Smooth engine torque curve (Nm) across [idleRpm, redlineRpm].
 */
export function evaluateEngineTorqueNm(rpm: number, config: VehicleConfig): number {
  const norm = clamp(
    (rpm - config.idleRpm) / Math.max(1, config.redlineRpm - config.idleRpm),
    0,
    1.05,
  );
  const peakTorque = config.peakEngineTorqueNm ?? PEAK_ENGINE_TORQUE_NM;
  // High-revving naturally aspirated torque curve peaking near upper-mid/redline range
  const curve = 0.58 + 0.42 * Math.sin(norm * Math.PI * 0.78);
  const revLimiter = rpm > config.redlineRpm ? clamp(1 - (rpm - config.redlineRpm) / 300, 0, 1) : 1;
  return peakTorque * curve * revLimiter;
}

export function getGearRatio(gear: number, config: VehicleConfig): number {
  if (gear === -1) return REVERSE_GEAR_RATIO;
  if (gear >= 1 && gear <= config.gearRatios.length) {
    return config.gearRatios[gear - 1];
  }
  return 0;
}

/**
 * Step the 6-speed + reverse drivetrain, handling manual shifts, auto-shift,
 * clutch engagement at launch, and wheel drive torque calculation.
 */
export function stepDrivetrain(
  state: DrivetrainState,
  input: DrivetrainStepInput,
  config: VehicleConfig,
): DrivetrainStepOutput {
  const maxGear = config.gearRatios.length;
  let gear = state.gear;
  let cooldown = Math.max(0, state.shiftCooldownS - input.dt);

  // Manual shifts
  if (input.shiftUp && gear < maxGear) {
    gear = gear === -1 ? 1 : gear + 1;
    cooldown = SHIFT_COOLDOWN_S;
  } else if (input.shiftDown && gear > -1) {
    if (gear > 1) {
      gear = gear - 1;
      cooldown = SHIFT_COOLDOWN_S;
    } else if (gear === 1 && input.forwardSpeedMs < 1.5) {
      gear = -1;
      cooldown = SHIFT_COOLDOWN_S;
    }
  }

  // Auto-reverse / auto-forward transition at near-standstill
  if (cooldown <= 0) {
    if (gear === 1 && input.forwardSpeedMs < 0.5 && input.brake > 0.15 && input.throttle < 0.05) {
      gear = -1;
      cooldown = SHIFT_COOLDOWN_S;
    } else if (gear === -1 && input.forwardSpeedMs > -0.5 && input.throttle > 0.1 && input.brake < 0.05) {
      gear = 1;
      cooldown = SHIFT_COOLDOWN_S;
    }
  }

  const ratio = getGearRatio(gear, config) * config.finalDriveRatio;
  const wheelRpmFromWheels = (input.wheelAngularVelocityAvg * 60) / (Math.PI * 2);
  const coupledRpm = Math.abs(wheelRpmFromWheels * ratio);

  // Clutch slip blend at low speed / launch so engine stays above idle under throttle
  const launchTargetRpm = config.idleRpm + input.throttle * (config.redlineRpm * 0.45 - config.idleRpm);
  const clutchEngagement = clamp(Math.abs(input.forwardSpeedMs) / 6.0, 0, 1);
  const rawRpm = coupledRpm * clutchEngagement + Math.max(coupledRpm, launchTargetRpm) * (1 - clutchEngagement);
  const targetRpm = clamp(rawRpm, config.idleRpm, config.redlineRpm + 150);
  const rpm = state.rpm + (targetRpm - state.rpm) * clamp(1 - Math.exp(-18 * input.dt), 0, 1);

  // Auto upshift / downshift for 7-speed close-ratio PDK forward gears
  if (cooldown <= 0 && gear >= 1) {
    if (rpm >= config.redlineRpm * 0.96 && gear < maxGear && input.throttle > 0.15) {
      gear += 1;
      cooldown = SHIFT_COOLDOWN_S;
    } else if (
      rpm <= config.idleRpm + (config.redlineRpm - config.idleRpm) * 0.34 &&
      gear > 1 &&
      input.throttle < 0.8
    ) {
      gear -= 1;
      cooldown = SHIFT_COOLDOWN_S;
    }
  }

  const activeRatio = getGearRatio(gear, config) * config.finalDriveRatio;
  const engineTorque = evaluateEngineTorqueNm(rpm, config);
  const driveTorqueNm =
    gear === -1
      ? input.throttle * engineTorque * activeRatio
      : input.throttle * engineTorque * activeRatio;

  return {
    gear,
    rpm,
    driveTorqueNm,
    shiftCooldownS: cooldown,
  };
}
