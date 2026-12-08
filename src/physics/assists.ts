import { clamp } from '../contracts/math';
import type { VehicleAssists, WheelId } from '../contracts/vehicle';

export interface AssistsInput {
  throttle: number;
  brake: number;
  assists: VehicleAssists;
  slipRatios: Record<WheelId, number>;
  speedMs: number;
  driftActive?: boolean;
}

export interface AssistsOutput {
  appliedThrottle: number;
  wheelBrakeScales: Record<WheelId, number>;
  absActive: Record<WheelId, boolean>;
  tcActive: Record<WheelId, boolean>;
}

const ABS_SLIP_THRESHOLD = 0.12;
const TC_SLIP_THRESHOLD = 0.12;
const MIN_ASSIST_SPEED_MS = 2.0;

/**
 * Evaluate ABS (brake slip modulation) and TC (throttle slip modulation).
 */
export function evaluateAssists(input: AssistsInput): AssistsOutput {
  const wheelBrakeScales: Record<WheelId, number> = { FL: 1, FR: 1, RL: 1, RR: 1 };
  const absActive: Record<WheelId, boolean> = { FL: false, FR: false, RL: false, RR: false };
  const tcActive: Record<WheelId, boolean> = { FL: false, FR: false, RL: false, RR: false };

  const activeAtSpeed = input.speedMs >= MIN_ASSIST_SPEED_MS;

  if (input.assists.abs && input.brake > 0.05 && activeAtSpeed) {
    const ids: WheelId[] = ['FL', 'FR', 'RL', 'RR'];
    for (const id of ids) {
      const slip = -input.slipRatios[id]; // positive when locking under braking
      if (slip > ABS_SLIP_THRESHOLD) {
        const excess = (slip - ABS_SLIP_THRESHOLD) / 0.25;
        wheelBrakeScales[id] = clamp(1 - excess * 0.85, 0.15, 1);
        absActive[id] = true;
      }
    }
  }

  let appliedThrottle = input.throttle;
  if (input.assists.tc && !input.driftActive && input.throttle > 0.05 && activeAtSpeed) {
    // Driven rear wheels (RL, RR)
    const drivenIds: WheelId[] = ['RL', 'RR'];
    let maxExcessSlip = 0;
    for (const id of drivenIds) {
      const slip = input.slipRatios[id];
      if (slip > TC_SLIP_THRESHOLD) {
        tcActive[id] = true;
        maxExcessSlip = Math.max(maxExcessSlip, slip - TC_SLIP_THRESHOLD);
      }
    }
    if (maxExcessSlip > 0) {
      const cut = clamp(maxExcessSlip / 0.25, 0, 0.85);
      appliedThrottle = input.throttle * (1 - cut);
    }
  }

  return {
    appliedThrottle,
    wheelBrakeScales,
    absActive,
    tcActive,
  };
}
