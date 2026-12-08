import { clamp, lerp } from '../contracts/math';
import type { DriftStage } from '../contracts/vehicle';

/**
 * Normal-grip stability & high-limit natural oversteer drift entry thresholds.
 */
export const GRIP_STABILITY_TUNING = {
  NORMAL_REAR_GRIP_MULTIPLIER: 1.18,
  NORMAL_YAW_DAMPING_S: 2.2,
  NATURAL_ENTRY_MIN_SPEED_MS: 34,
  NATURAL_ENTRY_MIN_STEER: 0.72,
  NATURAL_ENTRY_MIN_BRAKE: 0.55,
  NATURAL_ENTRY_MIN_SLIP_DEG: 14,
  NATURAL_ENTRY_HOLD_S: 0.16,
} as const;

/**
 * Angle thresholds (degrees) defining the 3 drift stages and entry/exit bounds.
 */
export const DRIFT_ANGLE_THRESHOLDS_DEG = {
  EXIT_THRESHOLD_DEG: 8,
  INITIAL_TAP_ANGLE_DEG: 12,
  SAFE_MIN_DEG: 10,
  HIGH_RISK_MIN_DEG: 26,
  OUT_OF_CONTROL_MIN_DEG: 42,
  MAX_ANGLE_DEG: 58,
} as const;

/**
 * Longitudinal speed-loss drag rates (1/s) and throttle scaling per drift stage.
 */
export const DRIFT_SPEED_PENALTY = {
  SAFE_MIN_DRAG_RATE_S: 0.02,
  SAFE_DRAG_RATE_S: 0.045,
  HIGH_RISK_DRAG_RATE_S: 0.24,
  OUT_OF_CONTROL_DRAG_RATE_S: 0.72,
  HANDBRAKE_HOLD_DRAG_RATE_S: 0.28,
  SAFE_THROTTLE_SCALE: 0.96,
  HIGH_RISK_THROTTLE_SCALE: 0.80,
  OUT_OF_CONTROL_THROTTLE_SCALE: 0.55,
} as const;

/**
 * Drift angle buildup, steering modulation, and smoothing constants.
 */
export const DRIFT_CONTROL_RATES = {
  ENTRY_MIN_SPEED_MS: 11,
  EXIT_MIN_SPEED_MS: 6.2,
  ENTRY_MIN_STEER: 0.14,
  HANDBRAKE_THRESHOLD: 0.2,
  STEER_AUTHORITY_NORM: 0.55,
  ENTRY_TRANSITION_DURATION_S: 0.26,
  HANDBRAKE_HOLD_ANGLE_RATE_DEG_S: 20,
  HANDBRAKE_WITH_STEER_BONUS_DEG_S: 4,
  SAME_STEER_ANGLE_RATE_DEG_S: 15,
  COUNTER_STEER_ANGLE_RATE_DEG_S: 40,
  NATURAL_RETURN_RATE_DEG_S: 4.5,
  ANGLE_SMOOTH_TAU_S: 0.16,
  RECOVER_STRAIGHTEN_TAU_S: 0.16,
} as const;

/**
 * Inward centripetal turn-rate curve (rad/s) bending velocity vector toward the apex.
 */
export const DRIFT_INWARD_TURN = {
  SAFE_MIN_TURN_RATE_RAD_S: 0.36,
  SAFE_MAX_TURN_RATE_RAD_S: 0.58,
  HIGH_RISK_MAX_TURN_RATE_RAD_S: 0.78,
  OUT_OF_CONTROL_TURN_RATE_RAD_S: 0.68,
  MAX_LATERAL_ACCEL_MS2: 22.5,
  NEUTRAL_STEER_TURN_SCALE: 0.72,
  SAME_STEER_TURN_BONUS: 0.16,
  COUNTER_STEER_TURN_REDUCTION: 0.84,
} as const;

/**
 * Classify active drift angle into none / safe / high_risk / out_of_control.
 */
export function classifyDriftStage(driftActive: boolean, driftAngleDeg: number): DriftStage {
  if (!driftActive || driftAngleDeg < DRIFT_ANGLE_THRESHOLDS_DEG.EXIT_THRESHOLD_DEG) {
    return 'none';
  }
  if (driftAngleDeg >= DRIFT_ANGLE_THRESHOLDS_DEG.OUT_OF_CONTROL_MIN_DEG) {
    return 'out_of_control';
  }
  if (driftAngleDeg >= DRIFT_ANGLE_THRESHOLDS_DEG.HIGH_RISK_MIN_DEG) {
    return 'high_risk';
  }
  return 'safe';
}

/**
 * Compute continuous speed-penalty drag rate (1/s) and throttle scale across the 3 drift stages.
 */
export function computeDriftSpeedPenalty(
  driftAngleDeg: number,
  handbrake: number,
): { dragRateS: number; throttleScale: number } {
  const { SAFE_MIN_DEG, HIGH_RISK_MIN_DEG, OUT_OF_CONTROL_MIN_DEG, MAX_ANGLE_DEG } =
    DRIFT_ANGLE_THRESHOLDS_DEG;
  const p = DRIFT_SPEED_PENALTY;
  const angle = Math.max(0, driftAngleDeg);

  let dragRateS: number;
  let throttleScale: number;

  if (angle <= HIGH_RISK_MIN_DEG) {
    const t = clamp((angle - SAFE_MIN_DEG) / Math.max(1, HIGH_RISK_MIN_DEG - SAFE_MIN_DEG), 0, 1);
    dragRateS = lerp(p.SAFE_MIN_DRAG_RATE_S, p.SAFE_DRAG_RATE_S, t);
    throttleScale = p.SAFE_THROTTLE_SCALE;
  } else if (angle <= OUT_OF_CONTROL_MIN_DEG) {
    const t = clamp(
      (angle - HIGH_RISK_MIN_DEG) / Math.max(1, OUT_OF_CONTROL_MIN_DEG - HIGH_RISK_MIN_DEG),
      0,
      1,
    );
    dragRateS = lerp(p.SAFE_DRAG_RATE_S, p.HIGH_RISK_DRAG_RATE_S, t);
    throttleScale = lerp(p.SAFE_THROTTLE_SCALE, p.HIGH_RISK_THROTTLE_SCALE, t);
  } else {
    const t = clamp(
      (angle - OUT_OF_CONTROL_MIN_DEG) / Math.max(1, MAX_ANGLE_DEG - OUT_OF_CONTROL_MIN_DEG),
      0,
      1,
    );
    dragRateS = lerp(0.41, p.OUT_OF_CONTROL_DRAG_RATE_S, t);
    throttleScale = lerp(p.HIGH_RISK_THROTTLE_SCALE, p.OUT_OF_CONTROL_THROTTLE_SCALE, t);
  }

  const hb = clamp(handbrake, 0, 1);
  if (hb >= DRIFT_CONTROL_RATES.HANDBRAKE_THRESHOLD) {
    dragRateS += p.HANDBRAKE_HOLD_DRAG_RATE_S * hb;
  }

  return { dragRateS, throttleScale };
}

/**
 * Compute inward centripetal turn rate (rad/s) pulling the velocity vector toward the corner apex.
 */
export function computeDriftInwardTurnRate(
  driftAngleDeg: number,
  speedMs: number,
  steerControl: number,
  avgSurfaceGrip: number,
  entryBlend = 1,
): number {
  const { SAFE_MIN_DEG, HIGH_RISK_MIN_DEG, OUT_OF_CONTROL_MIN_DEG, MAX_ANGLE_DEG } =
    DRIFT_ANGLE_THRESHOLDS_DEG;
  const c = DRIFT_INWARD_TURN;
  const angle = Math.max(0, driftAngleDeg);

  let baseRate: number;
  if (angle <= HIGH_RISK_MIN_DEG) {
    const t = clamp((angle - SAFE_MIN_DEG) / Math.max(1, HIGH_RISK_MIN_DEG - SAFE_MIN_DEG), 0, 1);
    baseRate = lerp(c.SAFE_MIN_TURN_RATE_RAD_S, c.SAFE_MAX_TURN_RATE_RAD_S, t);
  } else if (angle <= OUT_OF_CONTROL_MIN_DEG) {
    const t = clamp(
      (angle - HIGH_RISK_MIN_DEG) / Math.max(1, OUT_OF_CONTROL_MIN_DEG - HIGH_RISK_MIN_DEG),
      0,
      1,
    );
    baseRate = lerp(c.SAFE_MAX_TURN_RATE_RAD_S, c.HIGH_RISK_MAX_TURN_RATE_RAD_S, t);
  } else {
    const t = clamp(
      (angle - OUT_OF_CONTROL_MIN_DEG) / Math.max(1, MAX_ANGLE_DEG - OUT_OF_CONTROL_MIN_DEG),
      0,
      1,
    );
    baseRate = lerp(c.HIGH_RISK_MAX_TURN_RATE_RAD_S, c.OUT_OF_CONTROL_TURN_RATE_RAD_S, t);
  }

  const clampedSteer = clamp(steerControl, -1, 1);
  const steerFactor =
    clampedSteer >= 0
      ? lerp(c.NEUTRAL_STEER_TURN_SCALE, 1 + c.SAME_STEER_TURN_BONUS, clampedSteer)
      : c.NEUTRAL_STEER_TURN_SCALE * (1 + c.COUNTER_STEER_TURN_REDUCTION * clampedSteer);
  const gripScale = clamp(avgSurfaceGrip, 0.45, 1.0);
  const lowSpeedScale = clamp((speedMs - 4) / 14, 0.35, 1.0);
  const entryScale = lerp(0.32, 1.0, clamp(entryBlend, 0, 1));
  const maxByLatAccel = c.MAX_LATERAL_ACCEL_MS2 / Math.max(speedMs, 10);

  return Math.min(baseRate * steerFactor * gripScale * lowSpeedScale * entryScale, maxByLatAccel);
}
