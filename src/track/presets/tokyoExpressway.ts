import type { TrackDefinition, TrackQuery, TunnelZone } from '../../contracts/track';
import { generateRacingLine } from '../racingLine';
import { createClosedSpline, type SplineControlPoint } from '../spline';
import { createTrackQuery } from '../surfaceQuery';

const SAMPLES_PER_SEGMENT = 64;
const DEFAULT_HALF_WIDTH = 6.0;
const BARRIER_OFFSET = 0.85;

// Tokyo Expressway (C1 / Wangan Loop): ~3.1 km elevated urban highway
// Coordinate frame: +Z forward at s=0, -X is right, +X is left.
const TOKYO_CONTROL_POINTS: readonly SplineControlPoint[] = [
  // 0: Start/Finish on Wangan Elevated Main Straight (heading pure +Z, y = 8.0m)
  { position: { x: 0, y: 8.0, z: 0 }, halfWidth: 6.25 },
  // 1: Wangan Main Straight mid
  { position: { x: 0, y: 8.0, z: 145 }, halfWidth: 6.25 },
  // 2: Wangan Main Straight end / JCT entry
  { position: { x: 0, y: 8.0, z: 290 }, halfWidth: 6.25 },
  // 3-8: JCT Interchange Sweeping High-Speed Corner (rises smoothly to y = 11.5m)
  { position: { x: -30, y: 8.7, z: 410 }, halfWidth: 6.2 },
  { position: { x: -120, y: 10.1, z: 490 }, halfWidth: 6.15 },
  { position: { x: -240, y: 11.2, z: 505 }, halfWidth: 6.1 },
  { position: { x: -355, y: 11.5, z: 445 }, halfWidth: 6.1 },
  { position: { x: -425, y: 10.8, z: 330 }, halfWidth: 6.0 },
  { position: { x: -440, y: 9.8, z: 205 }, halfWidth: 5.95 },
  // 9-14: C1 Urban Concrete-Wall S-Bends (rhythmic chicanes descending toward y = 7.0m)
  { position: { x: -415, y: 9.0, z: 95 }, halfWidth: 5.85 },
  { position: { x: -495, y: 8.3, z: -5 }, halfWidth: 5.8 },
  { position: { x: -555, y: 7.8, z: -110 }, halfWidth: 5.8 },
  { position: { x: -475, y: 7.4, z: -215 }, halfWidth: 5.75 },
  { position: { x: -410, y: 7.1, z: -320 }, halfWidth: 5.75 },
  { position: { x: -470, y: 7.0, z: -435 }, halfWidth: 5.8 },
  // 15: Shuto Tunnel approach bend
  { position: { x: -430, y: 6.7, z: -535 }, halfWidth: 5.85 },
  // 16-18: Illuminated Shuto Tunnel (~300m segment, y = 6.5m)
  { position: { x: -325, y: 6.5, z: -580 }, halfWidth: 5.9 },
  { position: { x: -175, y: 6.5, z: -585 }, halfWidth: 5.9 },
  { position: { x: -25, y: 6.5, z: -575 }, halfWidth: 5.9 },
  // 19-20: Skyline approach (tunnel exit toward Tokyo skyline across +X/+Z)
  { position: { x: 115, y: 6.9, z: -555 }, halfWidth: 6.0 },
  { position: { x: 205, y: 7.3, z: -495 }, halfWidth: 6.0 },
  // 21-23: Heavy-Braking Hairpin Turnaround back onto Wangan straight
  { position: { x: 220, y: 7.6, z: -400 }, halfWidth: 6.1 },
  { position: { x: 145, y: 7.8, z: -345 }, halfWidth: 6.1 },
  { position: { x: 45, y: 7.95, z: -335 }, halfWidth: 6.15 },
  // 24-25: Wangan straight entry & pre-start (ensures pure +Z tangent at s = 0)
  { position: { x: 0, y: 8.0, z: -280 }, halfWidth: 6.25 },
  { position: { x: 0, y: 8.0, z: -140 }, halfWidth: 6.25 },
];

/**
 * Create the Tokyo Expressway TrackQuery (~3.1 km elevated night urban loop).
 * Features Wangan main straight, sweeping JCT interchange, C1 S-bends,
 * illuminated Shuto tunnel, skyline approach, and heavy-braking hairpin.
 */
export function createTokyoExpressway(): TrackQuery {
  const spline = createClosedSpline(TOKYO_CONTROL_POINTS, DEFAULT_HALF_WIDTH, SAMPLES_PER_SEGMENT);
  const totalLength = spline.totalLength;
  const sAt = (cpIdx: number) => spline.getLutEntry(cpIdx * SAMPLES_PER_SEGMENT).s;

  const tunnelZones: TunnelZone[] = [
    {
      startS: sAt(16),
      endS: sAt(18),
      height: 5.8,
    },
  ];

  const { points: racingLine, brakeBoards } = generateRacingLine(spline, {
    stepMeters: 5,
    maxSpeedMps: 84,
    lateralGripG: 1.5,
  });

  const startSample = spline.sampleAt(0);
  const spawnYaw = Math.atan2(startSample.tangent.x, startSample.tangent.z);

  const definition: TrackDefinition = {
    id: 'tokyo-expressway',
    name: 'Tokyo Expressway',
    displayNameZh: '东京首都高 · 环状高速',
    theme: 'tokyo-night',
    totalLength,
    defaultHalfWidth: DEFAULT_HALF_WIDTH,
    sectorSplits: [totalLength / 3, (2 * totalLength) / 3],
    spawnPose: {
      position: { ...startSample.position },
      yaw: spawnYaw,
      s: 0,
      d: 0,
    },
    kerbZones: [],
    gravelZones: [],
    tunnelZones,
    barrierOffset: BARRIER_OFFSET,
    brakeBoards,
    racingLine,
  };

  return createTrackQuery(spline, definition, [], BARRIER_OFFSET);
}
