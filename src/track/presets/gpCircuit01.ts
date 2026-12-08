import type { KerbZone, TrackDefinition, TrackQuery } from '../../contracts/track';
import { generateRacingLine } from '../racingLine';
import { createClosedSpline, type SplineControlPoint } from '../spline';
import { createTrackQuery, type GravelZone } from '../surfaceQuery';

const SAMPLES_PER_SEGMENT = 64;
const DEFAULT_HALF_WIDTH = 6.5;

const GP_CONTROL_POINTS: readonly SplineControlPoint[] = [
  // 0: Start/Finish on main straight (heading +Z)
  { position: { x: 0, y: 0, z: 0 }, halfWidth: 6.5 },
  // 1: Main straight mid
  { position: { x: 0, y: 0, z: 165 }, halfWidth: 6.5 },
  // 2: T1 braking zone end / turn-in
  { position: { x: 0, y: 0, z: 330 }, halfWidth: 6.8 },
  // 3: T1 heavy hairpin entry (right-hander toward -X)
  { position: { x: -35, y: 0, z: 395 }, halfWidth: 7.2 },
  // 4: T1 hairpin apex
  { position: { x: -100, y: 0, z: 395 }, halfWidth: 7.2 },
  // 5: T1 hairpin exit (heading -Z)
  { position: { x: -135, y: 0, z: 335 }, halfWidth: 6.8 },
  // 6: Short chute into S-chicane
  { position: { x: -140, y: 0, z: 235 }, halfWidth: 6.5 },
  // 7: Fast S-chicane entry (left toward -X)
  { position: { x: -180, y: 0, z: 165 }, halfWidth: 6.5 },
  // 8: S-chicane first apex
  { position: { x: -250, y: 0, z: 130 }, halfWidth: 6.5 },
  // 9: S-chicane second apex (right toward +X)
  { position: { x: -265, y: 0, z: 50 }, halfWidth: 6.5 },
  // 10: S-chicane exit
  { position: { x: -215, y: 0, z: -20 }, halfWidth: 6.5 },
  // 11: Back straight into double-apex sweeper
  { position: { x: -220, y: 0, z: -130 }, halfWidth: 6.5 },
  // 12: Double-apex sweeper first apex
  { position: { x: -265, y: 0, z: -230 }, halfWidth: 7.0 },
  // 13: Double-apex sweeper mid-transition
  { position: { x: -220, y: 0, z: -325 }, halfWidth: 7.0 },
  // 14: Double-apex sweeper second apex
  { position: { x: -110, y: 0, z: -355 }, halfWidth: 7.0 },
  // 15: Sweeper exit toward final corner
  { position: { x: -20, y: 0, z: -295 }, halfWidth: 6.5 },
  // 16: Final corner onto main straight
  { position: { x: 5, y: 0, z: -225 }, halfWidth: 6.5 },
  // 17: Main straight approach (ensures tangent at s=0 is pure +Z)
  { position: { x: 0, y: 0, z: -155 }, halfWidth: 6.5 },
];

/**
 * Create the GP Circuit 01 TrackQuery (~1.8 km Grand Prix layout).
 * Features a long main straight, T1 heavy hairpin, fast S-chicane,
 * technical double-apex sweepers, kerbs, grass, and gravel traps.
 */
export function createGpCircuit01(): TrackQuery {
  const spline = createClosedSpline(GP_CONTROL_POINTS, DEFAULT_HALF_WIDTH, SAMPLES_PER_SEGMENT);
  const totalLength = spline.totalLength;
  const sAt = (cpIdx: number) => spline.getLutEntry(cpIdx * SAMPLES_PER_SEGMENT).s;

  const kerbZones: KerbZone[] = [
    // T1 hairpin inside apex kerb (right) & exit kerb (left)
    { startS: sAt(3) - 10, endS: sAt(4) + 18, side: 'right', width: 1.4 },
    { startS: sAt(5) - 10, endS: sAt(5) + 35, side: 'left', width: 1.2 },
    // S-chicane apex kerbs (left then right)
    { startS: sAt(7) + 10, endS: sAt(8) + 25, side: 'left', width: 1.3 },
    { startS: sAt(9) - 15, endS: sAt(10) + 10, side: 'right', width: 1.3 },
    // Double-apex sweeper inside kerbs (left)
    { startS: sAt(12) - 15, endS: sAt(13) + 15, side: 'left', width: 1.4 },
    { startS: sAt(14) - 20, endS: sAt(15) + 10, side: 'left', width: 1.4 },
    // Final corner inside kerb (left) & exit kerb (right)
    { startS: sAt(16) - 15, endS: sAt(16) + 30, side: 'left', width: 1.2 },
    { startS: sAt(17) - 10, endS: sAt(17) + 30, side: 'right', width: 1.2 },
  ];

  const gravelZones: GravelZone[] = [
    // T1 hairpin outside runoff gravel trap (left)
    {
      startS: sAt(3) - 15,
      endS: sAt(5) + 10,
      side: 'left',
      innerOffset: 1.5,
      outerOffset: 7.5,
    },
    // S-chicane exit gravel trap (left)
    {
      startS: sAt(9) - 10,
      endS: sAt(10) + 25,
      side: 'left',
      innerOffset: 1.5,
      outerOffset: 7.5,
    },
    // Double-apex sweeper outside gravel trap (right)
    {
      startS: sAt(12) + 10,
      endS: sAt(14) + 20,
      side: 'right',
      innerOffset: 1.8,
      outerOffset: 7.5,
    },
  ];

  const { points: racingLine, brakeBoards } = generateRacingLine(spline, {
    stepMeters: 5,
    maxSpeedMps: 72,
    lateralGripG: 1.55,
  });

  const startSample = spline.sampleAt(0);
  const spawnYaw = Math.atan2(startSample.tangent.x, startSample.tangent.z);

  const definition: TrackDefinition = {
    id: 'gp-circuit-01',
    name: 'GP Circuit 01',
    totalLength,
    defaultHalfWidth: DEFAULT_HALF_WIDTH,
    sectorSplits: [totalLength / 3, (2 * totalLength) / 3],
    spawnPose: {
      position: { ...startSample.position },
      yaw: spawnYaw,
      s: 0,
      d: 0,
    },
    kerbZones,
    gravelZones,
    barrierOffset: 8,
    brakeBoards,
    racingLine,
  };

  return createTrackQuery(spline, definition, gravelZones, 8);
}
