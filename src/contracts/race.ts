import type { Vec3 } from './math';
import type { TrackQuery } from './track';
import type { VehicleState } from './vehicle';

export type RacePhase = 'countdown' | 'running' | 'finished';

export type SectorSplitStatus = 'purple' | 'green' | 'yellow';

export interface SectorSplitEvent {
  seq: number;
  sector: 1 | 2 | 3;
  timeMs: number;
  deltaMs: number | null;
  status: SectorSplitStatus;
}

export interface GhostFrame {
  timeS: number;
  position: Vec3;
  yaw: number;
  steer: number;
  speedMs: number;
}

export interface GhostReplay {
  trackId: string;
  lapTimeMs: number;
  frames: readonly GhostFrame[];
}

export interface StorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface RaceSessionState {
  phase: RacePhase;
  countdownSeconds: number;
  countdownLights: number;
  currentLap: number;
  totalLaps: number;
  currentLapTimeMs: number;
  lastLapTimeMs: number | null;
  bestLapTimeMs: number | null;
  liveDeltaMs: number | null;
  lapTimesMs: readonly number[];
  currentSector: number;
  sectorTimesMs: readonly (number | null)[];
  bestSectorTimesMs?: readonly (number | null)[];
  lastSectorEvent?: SectorSplitEvent | null;
  lapValid: boolean;
  offTrackWarningActive: boolean;
  ghostSample: GhostFrame | null;
}

export interface RaceEngine {
  getState(): RaceSessionState;
  start(): void;
  reset(): void;
  step(vehicle: VehicleState, track: TrackQuery, dt: number): RaceSessionState;
}
