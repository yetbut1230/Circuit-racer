import { wrapArcLength, type Vec3 } from '../contracts/math';
import type { CenterlineSample } from '../contracts/track';

export interface SplineControlPoint {
  position: Vec3;
  halfWidth?: number;
}

interface LutEntry {
  s: number;
  segIdx: number;
  u: number;
  position: Vec3;
  tangent: Vec3;
  right: Vec3;
  normal: Vec3;
  curvature: number;
  halfWidth: number;
}

export interface ClosedSpline {
  readonly totalLength: number;
  readonly defaultHalfWidth: number;
  readonly lut: readonly LutEntry[];
  sampleAt(s: number): CenterlineSample;
  getLutCount(): number;
  getLutEntry(index: number): LutEntry;
}

function normalize3(x: number, y: number, z: number): Vec3 {
  const len = Math.hypot(x, y, z);
  if (len < 1e-12) return { x: 0, y: 0, z: 1 };
  return { x: x / len, y: y / len, z: z / len };
}

function evalCatmullRom(
  p0: Vec3,
  p1: Vec3,
  p2: Vec3,
  p3: Vec3,
  u: number
): { pos: Vec3; d1: Vec3; d2: Vec3 } {
  const u2 = u * u;
  const u3 = u2 * u;

  const evalAxis = (a: number, b: number, c: number, d: number) => {
    const c0 = 2 * b;
    const c1 = -a + c;
    const c2 = 2 * a - 5 * b + 4 * c - d;
    const c3 = -a + 3 * b - 3 * c + d;
    return {
      p: 0.5 * (c0 + c1 * u + c2 * u2 + c3 * u3),
      v: 0.5 * (c1 + 2 * c2 * u + 3 * c3 * u2),
      a: 0.5 * (2 * c2 + 6 * c3 * u),
    };
  };

  const rx = evalAxis(p0.x, p1.x, p2.x, p3.x);
  const ry = evalAxis(p0.y, p1.y, p2.y, p3.y);
  const rz = evalAxis(p0.z, p1.z, p2.z, p3.z);

  return {
    pos: { x: rx.p, y: ry.p, z: rz.p },
    d1: { x: rx.v, y: ry.v, z: rz.v },
    d2: { x: rx.a, y: ry.a, z: rz.a },
  };
}

function computeFrame(d1: Vec3, d2: Vec3): {
  tangent: Vec3;
  right: Vec3;
  normal: Vec3;
  curvature: number;
} {
  const tangent = normalize3(d1.x, d1.y, d1.z);

  // Y-up right-handed frame: right = normalize(tangent x (0, 1, 0)) = normalize(-tz, 0, tx)
  // Matches rightFromYaw(0) = (-1, 0, 0) when tangent = (0, 0, 1).
  const horizLen = Math.hypot(tangent.x, tangent.z);
  const right: Vec3 =
    horizLen > 1e-9
      ? { x: -tangent.z / horizLen, y: 0, z: tangent.x / horizLen }
      : { x: -1, y: 0, z: 0 };

  // normal = normalize(right x tangent)
  const nx = right.y * tangent.z - right.z * tangent.y;
  const ny = right.z * tangent.x - right.x * tangent.z;
  const nz = right.x * tangent.y - right.y * tangent.x;
  const normal = normalize3(nx, ny, nz);

  // Signed curvature in XZ plane: positive when curving toward `right`, negative toward left.
  const speedSq = d1.x * d1.x + d1.z * d1.z;
  const speed = Math.sqrt(speedSq);
  let curvature = 0;
  if (speed > 1e-6) {
    curvature = (d1.x * d2.z - d1.z * d2.x) / (speedSq * speed);
  }

  return { tangent, right, normal, curvature };
}

/**
 * Build a closed Catmull-Rom spline with a dense arc-length lookup table.
 * Control point 0 corresponds to s = 0 (Start/Finish).
 */
export function createClosedSpline(
  controlPoints: readonly SplineControlPoint[],
  defaultHalfWidth: number,
  samplesPerSegment = 64
): ClosedSpline {
  const n = controlPoints.length;
  if (n < 4) {
    throw new Error('Closed Catmull-Rom spline requires at least 4 control points.');
  }

  const lut: LutEntry[] = [];
  let cumulativeS = 0;
  let prevPos: Vec3 | null = null;

  for (let segIdx = 0; segIdx < n; segIdx++) {
    const p0 = controlPoints[(segIdx - 1 + n) % n];
    const p1 = controlPoints[segIdx];
    const p2 = controlPoints[(segIdx + 1) % n];
    const p3 = controlPoints[(segIdx + 2) % n];
    const w1 = p1.halfWidth ?? defaultHalfWidth;
    const w2 = p2.halfWidth ?? defaultHalfWidth;

    const steps = segIdx === n - 1 ? samplesPerSegment + 1 : samplesPerSegment;
    for (let step = 0; step < steps; step++) {
      const u = step / samplesPerSegment;
      const { pos, d1, d2 } = evalCatmullRom(p0.position, p1.position, p2.position, p3.position, u);
      if (prevPos !== null) {
        cumulativeS += Math.hypot(pos.x - prevPos.x, pos.y - prevPos.y, pos.z - prevPos.z);
      }
      prevPos = pos;

      const { tangent, right, normal, curvature } = computeFrame(d1, d2);
      const halfWidth = w1 + (w2 - w1) * u;

      lut.push({
        s: cumulativeS,
        segIdx: step === samplesPerSegment ? 0 : segIdx,
        u: step === samplesPerSegment ? 0 : u,
        position: pos,
        tangent,
        right,
        normal,
        curvature,
        halfWidth,
      });
    }
  }

  const totalLength = cumulativeS;

  const sampleAt = (s: number): CenterlineSample => {
    const wrappedS = wrapArcLength(s, totalLength);
    // Binary search in lut[0 .. lut.length - 1]
    let lo = 0;
    let hi = lut.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (lut[mid].s <= wrappedS) {
        lo = mid;
      } else {
        hi = mid;
      }
    }

    const a = lut[lo];
    const b = lut[hi];
    const span = b.s - a.s;
    const alpha = span > 1e-9 ? (wrappedS - a.s) / span : 0;

    // Evaluate exact spline at interpolated parameter within segment `a.segIdx`
    const segIdx = a.segIdx;
    const uA = a.u;
    const uB = b.segIdx !== a.segIdx || hi === lut.length - 1 ? 1 : b.u;
    const u = uA + (uB - uA) * alpha;

    const p0 = controlPoints[(segIdx - 1 + n) % n];
    const p1 = controlPoints[segIdx];
    const p2 = controlPoints[(segIdx + 1) % n];
    const p3 = controlPoints[(segIdx + 2) % n];
    const w1 = p1.halfWidth ?? defaultHalfWidth;
    const w2 = p2.halfWidth ?? defaultHalfWidth;

    const { pos, d1, d2 } = evalCatmullRom(p0.position, p1.position, p2.position, p3.position, u);
    const { tangent, right, normal, curvature } = computeFrame(d1, d2);

    return {
      s: wrappedS,
      position: pos,
      tangent,
      right,
      normal,
      curvature,
      halfWidth: w1 + (w2 - w1) * u,
    };
  };

  return {
    totalLength,
    defaultHalfWidth,
    lut,
    sampleAt,
    getLutCount: () => lut.length - 1, // exclude duplicate closing endpoint for modular indexing
    getLutEntry: (index: number) => {
      const count = lut.length - 1;
      const wrappedIdx = ((index % count) + count) % count;
      return lut[wrappedIdx];
    },
  };
}
