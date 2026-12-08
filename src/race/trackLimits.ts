import { forwardFromYaw, rightFromYaw, type Vec3 } from '../contracts/math';
import type { SurfaceType, TrackQuery } from '../contracts/track';
import type { VehicleState, WheelId } from '../contracts/vehicle';

export interface TrackLimitOptions {
  halfWheelbaseM?: number;
  halfTrackWidthM?: number;
}

export interface TrackLimitResult {
  wheelsOff: number;
  offTrackWheels: readonly WheelId[];
  outsideTrackLimit: boolean;
  offTrackWarningActive: boolean;
}

const WHEEL_IDS: readonly WheelId[] = ['FL', 'FR', 'RL', 'RR'];
const DEFAULT_HALF_WHEELBASE_M = 1.35;
const DEFAULT_HALF_TRACK_WIDTH_M = 0.85;

function isOffTrackSurface(surface: SurfaceType): boolean {
  return surface === 'grass' || surface === 'gravel';
}

function getWheelWorldPosition(
  vehicle: VehicleState,
  wheelId: WheelId,
  halfWheelbaseM: number,
  halfTrackWidthM: number,
): Vec3 {
  const forward = forwardFromYaw(vehicle.yaw);
  const right = rightFromYaw(vehicle.yaw);
  const longSign = wheelId === 'FL' || wheelId === 'FR' ? 1 : -1;
  // Vehicle local frame: +X is left (-right), -X is right (+right).
  const rightSign = wheelId === 'FR' || wheelId === 'RR' ? 1 : -1;

  return {
    x: vehicle.position.x + forward.x * (longSign * halfWheelbaseM) + right.x * (rightSign * halfTrackWidthM),
    y: vehicle.position.y,
    z: vehicle.position.z + forward.z * (longSign * halfWheelbaseM) + right.z * (rightSign * halfTrackWidthM),
  };
}

/**
 * Evaluate 4-wheel track-limit compliance.
 * 3 wheels off-track remains valid; all 4 wheels off-track triggers outsideTrackLimit.
 */
export function evaluateTrackLimits(
  vehicle: VehicleState,
  track: TrackQuery,
  options: TrackLimitOptions = {},
): TrackLimitResult {
  const halfWheelbaseM = options.halfWheelbaseM ?? DEFAULT_HALF_WHEELBASE_M;
  const halfTrackWidthM = options.halfTrackWidthM ?? DEFAULT_HALF_TRACK_WIDTH_M;

  const offTrackWheels: WheelId[] = [];

  for (const id of WHEEL_IDS) {
    const wheelState = vehicle.wheels[id];
    let offTrack = isOffTrackSurface(wheelState.surface);

    if (!offTrack) {
      const wheelPos = getWheelWorldPosition(vehicle, id, halfWheelbaseM, halfTrackWidthM);
      const sampled = track.sampleSurface(wheelPos, vehicle.s);
      offTrack = isOffTrackSurface(sampled.surface);
    }

    if (offTrack) {
      offTrackWheels.push(id);
    }
  }

  const outsideTrackLimit = offTrackWheels.length === WHEEL_IDS.length;

  return {
    wheelsOff: offTrackWheels.length,
    offTrackWheels,
    outsideTrackLimit,
    offTrackWarningActive: outsideTrackLimit,
  };
}
