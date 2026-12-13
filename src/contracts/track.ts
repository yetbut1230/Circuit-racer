import { wrapArcLength, type Vec3 } from './math';

export type SurfaceType = 'asphalt' | 'kerb' | 'grass' | 'gravel';

export type TrackTheme = 'day-gp' | 'tokyo-night';

export interface TunnelZone {
  readonly startS: number;
  readonly endS: number;
  readonly height?: number;
}

export interface SurfaceSample {
  surface: SurfaceType;
  gripMultiplier: number;
  rollingResistance: number;
  height: number;
  normal: Vec3;
  s: number;
  d: number;
}

export interface BarrierSample {
  hit: boolean;
  penetration: number;
  normal: Vec3;
  contactPoint: Vec3;
  side: 'left' | 'right' | 'none';
}

export interface CenterlineSample {
  s: number;
  position: Vec3;
  tangent: Vec3;
  right: Vec3;
  normal: Vec3;
  curvature: number;
  halfWidth: number;
}

export interface RacingLinePoint {
  s: number;
  d: number;
  position: Vec3;
  targetSpeed: number;
  brakeZone: boolean;
}

export interface BrakeBoardPose {
  s: number;
  d: number;
  distanceMeters: number;
  position: Vec3;
  yaw: number;
}

export interface KerbZone {
  startS: number;
  endS: number;
  side: 'left' | 'right';
  width: number;
}

export interface GravelZone {
  startS: number;
  endS: number;
  side: 'left' | 'right';
  innerOffset: number;
  outerOffset: number;
}

export interface TrackDefinition {
  id: string;
  name: string;
  displayNameZh?: string;
  theme?: TrackTheme;
  totalLength: number;
  defaultHalfWidth: number;
  sectorSplits: readonly number[];
  spawnPose: {
    position: Vec3;
    yaw: number;
    s: number;
    d: number;
  };
  kerbZones: readonly KerbZone[];
  gravelZones?: readonly GravelZone[];
  tunnelZones?: readonly TunnelZone[];
  barrierOffset?: number;
  brakeBoards: readonly BrakeBoardPose[];
  racingLine: readonly RacingLinePoint[];
}

export interface TrackQuery {
  readonly definition: TrackDefinition;
  sampleCenterline(s: number): CenterlineSample;
  worldToFrenet(position: Vec3, hintS?: number): { s: number; d: number };
  frenetToWorld(s: number, d: number): Vec3;
  sampleSurface(position: Vec3, hintS?: number): SurfaceSample;
  queryBarrier(position: Vec3, radius?: number, hintS?: number): BarrierSample;
}

/** Create a flat straight-loop mock TrackQuery for unit tests and isolation. */
export function createMockTrackQuery(): TrackQuery {
  const totalLength = 1000;
  const defaultHalfWidth = 6;
  const definition: TrackDefinition = {
    id: 'mock-track',
    name: 'Mock Straight Track',
    totalLength,
    defaultHalfWidth,
    sectorSplits: [333, 666],
    spawnPose: {
      position: { x: 0, y: 0, z: 0 },
      yaw: 0,
      s: 0,
      d: 0,
    },
    kerbZones: [],
    brakeBoards: [],
    racingLine: [],
  };

  return {
    definition,
    sampleCenterline(s: number): CenterlineSample {
      const wrappedS = wrapArcLength(s, totalLength);
      return {
        s: wrappedS,
        position: { x: 0, y: 0, z: wrappedS },
        tangent: { x: 0, y: 0, z: 1 },
        right: { x: -1, y: 0, z: 0 },
        normal: { x: 0, y: 1, z: 0 },
        curvature: 0,
        halfWidth: defaultHalfWidth,
      };
    },
    worldToFrenet(position: Vec3): { s: number; d: number } {
      return {
        s: wrapArcLength(position.z, totalLength),
        d: -position.x,
      };
    },
    frenetToWorld(s: number, d: number): Vec3 {
      const wrappedS = wrapArcLength(s, totalLength);
      return {
        x: -d,
        y: 0,
        z: wrappedS,
      };
    },
    sampleSurface(position: Vec3): SurfaceSample {
      const { s, d } = this.worldToFrenet(position);
      const onAsphalt = Math.abs(d) <= defaultHalfWidth;
      return {
        surface: onAsphalt ? 'asphalt' : 'grass',
        gripMultiplier: onAsphalt ? 1.0 : 0.55,
        rollingResistance: onAsphalt ? 0.015 : 0.08,
        height: 0,
        normal: { x: 0, y: 1, z: 0 },
        s,
        d,
      };
    },
    queryBarrier(position: Vec3, radius = 1): BarrierSample {
      const barrierHalfWidth = defaultHalfWidth + 4;
      const { d } = this.worldToFrenet(position);
      const absD = Math.abs(d);
      if (absD + radius <= barrierHalfWidth) {
        return {
          hit: false,
          penetration: 0,
          normal: { x: 0, y: 1, z: 0 },
          contactPoint: { ...position },
          side: 'none',
        };
      }
      const side = d > 0 ? 'right' : 'left';
      const penetration = absD + radius - barrierHalfWidth;
      const normalX = d > 0 ? 1 : -1;
      return {
        hit: true,
        penetration,
        normal: { x: normalX, y: 0, z: 0 },
        contactPoint: {
          x: d > 0 ? -barrierHalfWidth : barrierHalfWidth,
          y: 0,
          z: position.z,
        },
        side,
      };
    },
  };
}
