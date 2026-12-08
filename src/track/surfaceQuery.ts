import { clamp, wrapArcLength, type Vec3 } from '../contracts/math';
import type {
  BarrierSample,
  CenterlineSample,
  GravelZone,
  KerbZone,
  SurfaceSample,
  SurfaceType,
  TrackDefinition,
  TrackQuery,
} from '../contracts/track';
import type { ClosedSpline } from './spline';

export type { GravelZone };

export interface SurfaceProperties {
  gripMultiplier: number;
  rollingResistance: number;
}

export const SURFACE_PROPERTIES: Record<SurfaceType, SurfaceProperties> = {
  asphalt: { gripMultiplier: 1.0, rollingResistance: 0.015 },
  kerb: { gripMultiplier: 0.88, rollingResistance: 0.025 },
  grass: { gripMultiplier: 0.55, rollingResistance: 0.08 },
  gravel: { gripMultiplier: 0.42, rollingResistance: 0.16 },
};

export interface BarrierCheckResult extends BarrierSample {
  correctedPos: Vec3;
}

function isSInRange(s: number, startS: number, endS: number, totalLength: number): boolean {
  const ws = wrapArcLength(s, totalLength);
  const a = wrapArcLength(startS, totalLength);
  const b = wrapArcLength(endS, totalLength);
  if (a <= b) {
    return ws >= a && ws <= b;
  }
  // Range wraps across 0 / totalLength
  return ws >= a || ws <= b;
}

function findNearestLutIndex(
  spline: ClosedSpline,
  x: number,
  z: number,
  hintS?: number
): number {
  const count = spline.getLutCount();
  const totalLength = spline.totalLength;

  if (hintS !== undefined && Number.isFinite(hintS)) {
    const wrappedHint = wrapArcLength(hintS, totalLength);
    // Binary search for hint index
    let lo = 0;
    let hi = count - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (spline.getLutEntry(mid).s < wrappedHint) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }

    const windowRadius = Math.min(40, Math.floor(count / 4));
    let bestOffset = 0;
    let bestDistSq = Infinity;

    for (let offset = -windowRadius; offset <= windowRadius; offset++) {
      const entry = spline.getLutEntry(lo + offset);
      const dx = x - entry.position.x;
      const dz = z - entry.position.z;
      const distSq = dx * dx + dz * dz;
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        bestOffset = offset;
      }
    }

    // Accept local window result if strictly interior and reasonably close to track
    if (Math.abs(bestOffset) < windowRadius && bestDistSq < 45 * 45) {
      return (((lo + bestOffset) % count) + count) % count;
    }
  }

  // Global nearest fallback
  let bestIdx = 0;
  let bestDistSq = Infinity;
  for (let i = 0; i < count; i++) {
    const entry = spline.getLutEntry(i);
    const dx = x - entry.position.x;
    const dz = z - entry.position.z;
    const distSq = dx * dx + dz * dz;
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function projectOntoSegment(
  x: number,
  z: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): { t: number; distSq: number } {
  const abx = bx - ax;
  const abz = bz - az;
  const lenSq = abx * abx + abz * abz;
  if (lenSq < 1e-12) {
    const dx = x - ax;
    const dz = z - az;
    return { t: 0, distSq: dx * dx + dz * dz };
  }
  const t = clamp(((x - ax) * abx + (z - az) * abz) / lenSq, 0, 1);
  const px = ax + abx * t;
  const pz = az + abz * t;
  const dx = x - px;
  const dz = z - pz;
  return { t, distSq: dx * dx + dz * dz };
}

/**
 * Convert world coordinates to track Frenet coordinates (s, d),
 * optionally accelerated by a previous arc-length hintS.
 */
export function worldToFrenet(
  spline: ClosedSpline,
  position: Vec3,
  hintS?: number
): { s: number; d: number } {
  const count = spline.getLutCount();
  const totalLength = spline.totalLength;
  const idx = findNearestLutIndex(spline, position.x, position.z, hintS);

  const prev = spline.getLutEntry(idx - 1);
  const curr = spline.getLutEntry(idx);
  const next = spline.getLutEntry(idx + 1);

  const segPrev = projectOntoSegment(
    position.x,
    position.z,
    prev.position.x,
    prev.position.z,
    curr.position.x,
    curr.position.z
  );
  const segNext = projectOntoSegment(
    position.x,
    position.z,
    curr.position.x,
    curr.position.z,
    next.position.x,
    next.position.z
  );

  let s: number;
  if (segPrev.distSq <= segNext.distSq) {
    const sA = prev.s;
    const sB = idx === 0 ? totalLength : curr.s;
    s = wrapArcLength(sA + (sB - sA) * segPrev.t, totalLength);
  } else {
    const sA = curr.s;
    const sB = idx + 1 >= count ? totalLength : next.s;
    s = wrapArcLength(sA + (sB - sA) * segNext.t, totalLength);
  }

  // Two tangential refinement iterations for sub-millimeter accuracy
  let sample = spline.sampleAt(s);
  for (let iter = 0; iter < 2; iter++) {
    const dx = position.x - sample.position.x;
    const dz = position.z - sample.position.z;
    const ds = dx * sample.tangent.x + dz * sample.tangent.z;
    s = wrapArcLength(s + ds, totalLength);
    sample = spline.sampleAt(s);
  }

  const dx = position.x - sample.position.x;
  const dz = position.z - sample.position.z;
  const d = dx * sample.right.x + dz * sample.right.z;

  return { s, d };
}

/** Convert track Frenet coordinates (s, d) into a world-space position. */
export function frenetToWorld(spline: ClosedSpline, s: number, d: number): Vec3 {
  const sample = spline.sampleAt(s);
  return {
    x: sample.position.x + sample.right.x * d,
    y: sample.position.y,
    z: sample.position.z + sample.right.z * d,
  };
}

/** Query the surface type, grip, rolling resistance, height, and normal at a world position. */
export function sampleSurface(
  spline: ClosedSpline,
  kerbZones: readonly KerbZone[],
  gravelZones: readonly GravelZone[],
  position: Vec3,
  hintS?: number
): SurfaceSample {
  const { s, d } = worldToFrenet(spline, position, hintS);
  const center = spline.sampleAt(s);
  const totalLength = spline.totalLength;
  const absD = Math.abs(d);
  const side: 'left' | 'right' = d >= 0 ? 'right' : 'left';

  let surface: SurfaceType = 'grass';

  // Check kerbs first (kerb straddles asphalt edge: [halfWidth - 0.25, halfWidth + kerb.width - 0.25])
  let onKerb = false;
  for (let i = 0; i < kerbZones.length; i++) {
    const kerb = kerbZones[i];
    if (kerb.side !== side) continue;
    if (!isSInRange(s, kerb.startS, kerb.endS, totalLength)) continue;
    const innerEdge = center.halfWidth - 0.25;
    const outerEdge = innerEdge + kerb.width;
    if (absD >= innerEdge && absD <= outerEdge) {
      onKerb = true;
      break;
    }
  }

  if (onKerb) {
    surface = 'kerb';
  } else if (absD <= center.halfWidth) {
    surface = 'asphalt';
  } else {
    // Check gravel traps outside asphalt/kerb
    for (let i = 0; i < gravelZones.length; i++) {
      const gravel = gravelZones[i];
      if (gravel.side !== side) continue;
      if (!isSInRange(s, gravel.startS, gravel.endS, totalLength)) continue;
      const innerD = center.halfWidth + gravel.innerOffset;
      const outerD = center.halfWidth + gravel.outerOffset;
      if (absD >= innerD && absD <= outerD) {
        surface = 'gravel';
        break;
      }
    }
  }

  const props = SURFACE_PROPERTIES[surface];
  return {
    surface,
    gripMultiplier: props.gripMultiplier,
    rollingResistance: props.rollingResistance,
    height: center.position.y,
    normal: center.normal,
    s,
    d,
  };
}

/** Check barrier collision and return inward normal, contact point, and corrected position. */
export function checkBarrier(
  spline: ClosedSpline,
  barrierOffset: number,
  position: Vec3,
  radius = 1,
  hintS?: number
): BarrierCheckResult {
  const { s, d } = worldToFrenet(spline, position, hintS);
  const center = spline.sampleAt(s);
  const barrierHalfWidth = center.halfWidth + barrierOffset;
  const absD = Math.abs(d);

  if (absD + radius <= barrierHalfWidth) {
    return {
      hit: false,
      penetration: 0,
      normal: { x: 0, y: 1, z: 0 },
      contactPoint: { ...position },
      side: 'none',
      correctedPos: { ...position },
    };
  }

  const side: 'left' | 'right' = d >= 0 ? 'right' : 'left';
  const sign = d >= 0 ? 1 : -1;
  const penetration = absD + radius - barrierHalfWidth;

  // Inward normal points toward centerline: -right on right side (d > 0), +right on left side (d < 0)
  const normal: Vec3 = {
    x: -sign * center.right.x,
    y: 0,
    z: -sign * center.right.z,
  };

  const contactD = sign * barrierHalfWidth;
  const contactPoint: Vec3 = {
    x: center.position.x + center.right.x * contactD,
    y: center.position.y,
    z: center.position.z + center.right.z * contactD,
  };

  const correctedD = sign * Math.max(0, barrierHalfWidth - radius - 1e-4);
  const correctedPos: Vec3 = {
    x: center.position.x + center.right.x * correctedD,
    y: position.y,
    z: center.position.z + center.right.z * correctedD,
  };

  return {
    hit: true,
    penetration,
    normal,
    contactPoint,
    side,
    correctedPos,
  };
}

/** Create a TrackQuery implementation backed by a ClosedSpline and surface/barrier definitions. */
export function createTrackQuery(
  spline: ClosedSpline,
  definition: TrackDefinition,
  gravelZones: readonly GravelZone[] = [],
  barrierOffset = 8
): TrackQuery {
  return {
    definition,
    sampleCenterline(s: number): CenterlineSample {
      return spline.sampleAt(s);
    },
    worldToFrenet(position: Vec3, hintS?: number): { s: number; d: number } {
      return worldToFrenet(spline, position, hintS);
    },
    frenetToWorld(s: number, d: number): Vec3 {
      return frenetToWorld(spline, s, d);
    },
    sampleSurface(position: Vec3, hintS?: number): SurfaceSample {
      return sampleSurface(spline, definition.kerbZones, gravelZones, position, hintS);
    },
    queryBarrier(position: Vec3, radius = 1, hintS?: number): BarrierSample {
      return checkBarrier(spline, barrierOffset, position, radius, hintS);
    },
  };
}
