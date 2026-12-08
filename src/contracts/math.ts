export interface Vec2 {
  x: number;
  y: number;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** Fixed physics timestep in seconds (120 Hz). */
export const FIXED_DT = 1 / 120;

/** Clamp a numeric value to the inclusive range [min, max]. */
export function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/** Linearly interpolate between a and b by t. */
export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Wrap track arc length s into [0, totalLength). */
export function wrapArcLength(s: number, totalLength: number): number {
  if (totalLength <= 0) return 0;
  const wrapped = ((s % totalLength) + totalLength) % totalLength;
  return wrapped >= totalLength ? 0 : wrapped;
}

/** Normalize an angle in radians into [-PI, PI). */
export function normalizeAngle(angle: number): number {
  const twoPi = Math.PI * 2;
  const wrapped = ((((angle + Math.PI) % twoPi) + twoPi) % twoPi) - Math.PI;
  return wrapped >= Math.PI ? -Math.PI : wrapped;
}

/**
 * Unit forward vector in world space for a given yaw (radians).
 * yaw = 0 faces +Z; positive yaw rotates CCW around +Y.
 */
export function forwardFromYaw(yaw: number): Vec3 {
  return {
    x: Math.sin(yaw),
    y: 0,
    z: Math.cos(yaw),
  };
}

/**
 * Unit right vector in world space for a given yaw (radians).
 * Vehicle local frame: +X left, -X right, +Z forward.
 */
export function rightFromYaw(yaw: number): Vec3 {
  return {
    x: -Math.cos(yaw),
    y: 0,
    z: Math.sin(yaw),
  };
}
