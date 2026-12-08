import { describe, expect, it } from 'vitest';
import {
  SURFACE_PROPERTIES,
  checkBarrier,
  createClosedSpline,
  createGpCircuit01,
  type SplineControlPoint,
} from '../../src/track';

function dist3(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function segmentsIntersect2D(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  dx: number,
  dz: number
): boolean {
  const ccw = (p1x: number, p1z: number, p2x: number, p2z: number, p3x: number, p3z: number) =>
    (p3z - p1z) * (p2x - p1x) > (p2z - p1z) * (p3x - p1x);
  return (
    ccw(ax, az, cx, cz, dx, dz) !== ccw(bx, bz, cx, cz, dx, dz) &&
    ccw(ax, az, bx, bz, cx, cz) !== ccw(ax, az, bx, bz, dx, dz)
  );
}

describe('track system', () => {
  it('maintains closed spline position and tangent continuity (< 1e-3) across s = 0 / totalLength', () => {
    const track = createGpCircuit01();
    const total = track.definition.totalLength;

    const s0 = track.sampleCenterline(0);
    const sEnd = track.sampleCenterline(total - 1e-5);
    const sWrapped = track.sampleCenterline(total);

    expect(dist3(s0.position, sEnd.position)).toBeLessThan(1e-3);
    expect(dist3(s0.tangent, sEnd.tangent)).toBeLessThan(1e-3);
    expect(dist3(s0.position, sWrapped.position)).toBeLessThan(1e-9);
    expect(dist3(s0.tangent, sWrapped.tangent)).toBeLessThan(1e-9);

    // Check internal control point boundaries as well
    const points: SplineControlPoint[] = [
      { position: { x: 0, y: 0, z: 0 } },
      { position: { x: 0, y: 0, z: 100 } },
      { position: { x: -100, y: 0, z: 100 } },
      { position: { x: -100, y: 0, z: 0 } },
    ];
    const spline = createClosedSpline(points, 6, 64);
    for (let i = 1; i < 4; i++) {
      const boundaryS = spline.getLutEntry(i * 64).s;
      const before = spline.sampleAt(boundaryS - 1e-5);
      const after = spline.sampleAt(boundaryS + 1e-5);
      expect(dist3(before.position, after.position)).toBeLessThan(1e-3);
      expect(dist3(before.tangent, after.tangent)).toBeLessThan(1e-3);
    }
  });

  it('queries all 4 surfaces (asphalt, kerb, grass, gravel) with accurate gripMultiplier and rollingResistance', () => {
    const track = createGpCircuit01();

    // 1. Asphalt on centerline at s = 50
    const asphaltPos = track.frenetToWorld(50, 0);
    const asphalt = track.sampleSurface(asphaltPos);
    expect(asphalt.surface).toBe('asphalt');
    expect(asphalt.gripMultiplier).toBe(SURFACE_PROPERTIES.asphalt.gripMultiplier);
    expect(asphalt.rollingResistance).toBe(SURFACE_PROPERTIES.asphalt.rollingResistance);

    // 2. Kerb inside first kerb zone
    const kerbZone = track.definition.kerbZones[0];
    const kerbS = (kerbZone.startS + kerbZone.endS) * 0.5;
    const kerbCenter = track.sampleCenterline(kerbS);
    const kerbSign = kerbZone.side === 'right' ? 1 : -1;
    const kerbPos = track.frenetToWorld(kerbS, kerbSign * (kerbCenter.halfWidth + 0.3));
    const kerb = track.sampleSurface(kerbPos);
    expect(kerb.surface).toBe('kerb');
    expect(kerb.gripMultiplier).toBe(SURFACE_PROPERTIES.kerb.gripMultiplier);
    expect(kerb.rollingResistance).toBe(SURFACE_PROPERTIES.kerb.rollingResistance);

    // 3. Grass off-track on main straight
    const grassPos = track.frenetToWorld(50, 9.5);
    const grass = track.sampleSurface(grassPos);
    expect(grass.surface).toBe('grass');
    expect(grass.gripMultiplier).toBe(SURFACE_PROPERTIES.grass.gripMultiplier);
    expect(grass.rollingResistance).toBe(SURFACE_PROPERTIES.grass.rollingResistance);

    // 4. Gravel inside T1 outside runoff gravel trap (left side)
    const t1Kerb = track.definition.kerbZones[0];
    const gravelS = (t1Kerb.startS + t1Kerb.endS) * 0.5;
    const gravelCenter = track.sampleCenterline(gravelS);
    const gravelPos = track.frenetToWorld(gravelS, -(gravelCenter.halfWidth + 4.0));
    const gravel = track.sampleSurface(gravelPos);
    expect(gravel.surface).toBe('gravel');
    expect(gravel.gripMultiplier).toBe(SURFACE_PROPERTIES.gravel.gripMultiplier);
    expect(gravel.rollingResistance).toBe(SURFACE_PROPERTIES.gravel.rollingResistance);
  });

  it('handles hintS wraparound across 0 / totalLength without jump', () => {
    const track = createGpCircuit01();
    const total = track.definition.totalLength;
    const queryWithHint = track as unknown as {
      worldToFrenet(p: { x: number; y: number; z: number }, hintS?: number): { s: number; d: number };
      sampleSurface(p: { x: number; y: number; z: number }, hintS?: number): ReturnType<typeof track.sampleSurface>;
    };

    // Crossing forward from totalLength - 2 to s = 2
    const posAfterWrap = track.frenetToWorld(2, 1.5);
    const frenetHintForward = queryWithHint.worldToFrenet(posAfterWrap, total - 2);
    const frenetGlobalForward = track.worldToFrenet(posAfterWrap);
    expect(frenetHintForward.s).toBeCloseTo(2, 2);
    expect(frenetHintForward.d).toBeCloseTo(1.5, 2);
    expect(Math.abs(frenetHintForward.s - frenetGlobalForward.s)).toBeLessThan(1e-4);

    // Crossing backward from s = 2 to totalLength - 2
    const posBeforeWrap = track.frenetToWorld(total - 2, -2.0);
    const frenetHintBackward = queryWithHint.worldToFrenet(posBeforeWrap, 2);
    const frenetGlobalBackward = track.worldToFrenet(posBeforeWrap);
    expect(frenetHintBackward.s).toBeCloseTo(total - 2, 2);
    expect(frenetHintBackward.d).toBeCloseTo(-2.0, 2);
    expect(Math.abs(frenetHintBackward.s - frenetGlobalBackward.s)).toBeLessThan(1e-4);

    const surf = queryWithHint.sampleSurface(posAfterWrap, total - 2);
    expect(surf.surface).toBe('asphalt');
    expect(surf.s).toBeCloseTo(2, 2);
  });

  it('computes barrier push-out inward normal and correctedPos on both sides', () => {
    const points: SplineControlPoint[] = [
      { position: { x: 0, y: 0, z: 0 } },
      { position: { x: 0, y: 0, z: 100 } },
      { position: { x: -100, y: 0, z: 100 } },
      { position: { x: -100, y: 0, z: 0 } },
    ];
    const spline = createClosedSpline(points, 6, 64);
    const barrierOffset = 8; // barrierHalfWidth = 14
    const radius = 1;

    // Right side breach: d = 15, radius = 1 -> penetration = 2, corrected d = 13
    const rightCenter = spline.sampleAt(25);
    const rightPos = {
      x: rightCenter.position.x + rightCenter.right.x * 15,
      y: 0,
      z: rightCenter.position.z + rightCenter.right.z * 15,
    };
    const rightHit = checkBarrier(spline, barrierOffset, rightPos, radius, 25);
    expect(rightHit.hit).toBe(true);
    expect(rightHit.side).toBe('right');
    expect(rightHit.penetration).toBeCloseTo(2, 2);
    // Inward normal points -right
    expect(rightHit.normal.x).toBeCloseTo(-rightCenter.right.x, 3);
    expect(rightHit.normal.z).toBeCloseTo(-rightCenter.right.z, 3);
    // Corrected position is inside barrier at d = 13
    const rightAfter = checkBarrier(spline, barrierOffset, rightHit.correctedPos, radius, 25);
    expect(rightAfter.hit).toBe(false);

    // Left side breach: d = -15.5, radius = 1 -> penetration = 2.5, corrected d = -13
    const leftPos = {
      x: rightCenter.position.x - rightCenter.right.x * 15.5,
      y: 0,
      z: rightCenter.position.z - rightCenter.right.z * 15.5,
    };
    const leftHit = checkBarrier(spline, barrierOffset, leftPos, radius, 25);
    expect(leftHit.hit).toBe(true);
    expect(leftHit.side).toBe('left');
    expect(leftHit.penetration).toBeCloseTo(2.5, 2);
    // Inward normal points +right
    expect(leftHit.normal.x).toBeCloseTo(rightCenter.right.x, 3);
    expect(leftHit.normal.z).toBeCloseTo(rightCenter.right.z, 3);
    const leftAfter = checkBarrier(spline, barrierOffset, leftHit.correctedPos, radius, 25);
    expect(leftAfter.hit).toBe(false);
  });

  it('verifies gpCircuit01 length, non-self-intersection, racing line, and brake boards', () => {
    const track = createGpCircuit01();
    const total = track.definition.totalLength;

    // 1.6 - 2.0 km target
    expect(total).toBeGreaterThanOrEqual(1600);
    expect(total).toBeLessThanOrEqual(2000);

    // Sample polygon every 10m and check no non-adjacent segments intersect
    const step = 10;
    const n = Math.floor(total / step);
    const pts = Array.from({ length: n }, (_, i) => track.sampleCenterline(i * step).position);

    for (let i = 0; i < n; i++) {
      const iNext = (i + 1) % n;
      for (let j = i + 2; j < n; j++) {
        const jNext = (j + 1) % n;
        if (jNext === i) continue; // adjacent across wraparound
        const hit = segmentsIntersect2D(
          pts[i].x,
          pts[i].z,
          pts[iNext].x,
          pts[iNext].z,
          pts[j].x,
          pts[j].z,
          pts[jNext].x,
          pts[jNext].z
        );
        expect(hit).toBe(false);
      }
    }

    // Racing line and 150/100/50m brake boards
    expect(track.definition.racingLine.length).toBeGreaterThan(100);
    expect(track.definition.brakeBoards.length).toBeGreaterThanOrEqual(3);
    const distances = new Set(track.definition.brakeBoards.map((b) => b.distanceMeters));
    expect(distances.has(150)).toBe(true);
    expect(distances.has(100)).toBe(true);
    expect(distances.has(50)).toBe(true);
  });

  it('exposes physics-aligned gravelZones and barrierOffset on gpCircuit01 definition', () => {
    const track = createGpCircuit01();
    expect(track.definition.gravelZones).toHaveLength(3);
    expect(track.definition.barrierOffset).toBe(8);
  });
});
