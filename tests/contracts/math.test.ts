import { describe, expect, it } from 'vitest';
import {
  FIXED_DT,
  clamp,
  forwardFromYaw,
  lerp,
  normalizeAngle,
  rightFromYaw,
  wrapArcLength,
} from '../../src/contracts';

describe('math contracts', () => {
  it('defines FIXED_DT as 1/120', () => {
    expect(FIXED_DT).toBeCloseTo(1 / 120, 12);
  });

  it('clamps values within [min, max]', () => {
    expect(clamp(5, 0, 10)).toBe(5);
    expect(clamp(-3, 0, 10)).toBe(0);
    expect(clamp(15, 0, 10)).toBe(10);
    expect(clamp(0, 0, 10)).toBe(0);
    expect(clamp(10, 0, 10)).toBe(10);
  });

  it('linearly interpolates between a and b', () => {
    expect(lerp(10, 20, 0)).toBe(10);
    expect(lerp(10, 20, 1)).toBe(20);
    expect(lerp(10, 20, 0.25)).toBe(12.5);
    expect(lerp(-5, 5, 0.5)).toBe(0);
  });

  it('wraps arc length into [0, totalLength)', () => {
    expect(wrapArcLength(0, 100)).toBe(0);
    expect(wrapArcLength(25, 100)).toBe(25);
    expect(wrapArcLength(100, 100)).toBe(0);
    expect(wrapArcLength(125, 100)).toBe(25);
    expect(wrapArcLength(-10, 100)).toBe(90);
    expect(wrapArcLength(-110, 100)).toBe(90);
    expect(wrapArcLength(10, 0)).toBe(0);
  });

  it('normalizes angles into [-PI, PI)', () => {
    expect(normalizeAngle(0)).toBeCloseTo(0, 10);
    expect(normalizeAngle(Math.PI / 2)).toBeCloseTo(Math.PI / 2, 10);
    expect(normalizeAngle(-Math.PI / 2)).toBeCloseTo(-Math.PI / 2, 10);
    expect(normalizeAngle(Math.PI)).toBeCloseTo(-Math.PI, 10);
    expect(normalizeAngle(-Math.PI)).toBeCloseTo(-Math.PI, 10);
    expect(normalizeAngle(3 * Math.PI)).toBeCloseTo(-Math.PI, 10);
    expect(normalizeAngle(2 * Math.PI + 0.5)).toBeCloseTo(0.5, 10);
    expect(normalizeAngle(-2 * Math.PI - 0.5)).toBeCloseTo(-0.5, 10);
  });

  it('computes forwardFromYaw at 0, PI/2, and -PI/2', () => {
    const f0 = forwardFromYaw(0);
    expect(f0.x).toBeCloseTo(0, 10);
    expect(f0.y).toBe(0);
    expect(f0.z).toBeCloseTo(1, 10);

    const fPos90 = forwardFromYaw(Math.PI / 2);
    expect(fPos90.x).toBeCloseTo(1, 10);
    expect(fPos90.y).toBe(0);
    expect(fPos90.z).toBeCloseTo(0, 10);

    const fNeg90 = forwardFromYaw(-Math.PI / 2);
    expect(fNeg90.x).toBeCloseTo(-1, 10);
    expect(fNeg90.y).toBe(0);
    expect(fNeg90.z).toBeCloseTo(0, 10);
  });

  it('computes rightFromYaw at 0, PI/2, and -PI/2', () => {
    const r0 = rightFromYaw(0);
    expect(r0.x).toBeCloseTo(-1, 10);
    expect(r0.y).toBe(0);
    expect(r0.z).toBeCloseTo(0, 10);

    const rPos90 = rightFromYaw(Math.PI / 2);
    expect(rPos90.x).toBeCloseTo(0, 10);
    expect(rPos90.y).toBe(0);
    expect(rPos90.z).toBeCloseTo(1, 10);

    const rNeg90 = rightFromYaw(-Math.PI / 2);
    expect(rNeg90.x).toBeCloseTo(0, 10);
    expect(rNeg90.y).toBe(0);
    expect(rNeg90.z).toBeCloseTo(-1, 10);
  });
});
