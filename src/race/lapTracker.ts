import { wrapArcLength } from '../contracts/math';
import type { GhostFrame, RacePhase } from '../contracts/race';
import type { TrackQuery } from '../contracts/track';
import type { VehicleState } from '../contracts/vehicle';
import {
  createGhostPlaybackCursor,
  sampleGhostTimeAtArcLength,
  type GhostPlaybackCursor,
} from './ghostSystem';

export interface LapTrackerOptions {
  totalLaps?: number;
  countdownSeconds?: number;
}

export interface LapStepResult {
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
  lapValid: boolean;
  lapCompleted: boolean;
  completedLapTimeMs: number | null;
  completedLapValid: boolean;
  isNewBestLap: boolean;
  currentS: number;
}

const DEFAULT_TOTAL_LAPS = 3;
const DEFAULT_COUNTDOWN_SECONDS = 5;

function resolveVehicleArcLength(vehicle: VehicleState, track: TrackQuery): number {
  const totalLength = track.definition.totalLength;
  const frenetS = track.worldToFrenet(vehicle.position, vehicle.s).s;
  if (frenetS !== 0 || vehicle.s === 0) {
    return wrapArcLength(frenetS, totalLength);
  }
  return wrapArcLength(vehicle.s, totalLength);
}

export function computeCountdownLights(
  phase: RacePhase,
  countdownSeconds: number,
  countdownDurationS: number,
): number {
  if (phase !== 'countdown' || countdownSeconds <= 0) {
    return 0;
  }
  const elapsed = Math.max(0, countdownDurationS - countdownSeconds);
  return Math.min(5, Math.max(1, Math.floor(elapsed) + 1));
}

export function computeLiveDeltaMs(
  phase: RacePhase,
  currentLapTimeMs: number,
  currentS: number,
  referenceFrames: readonly GhostFrame[] | null,
  track: TrackQuery,
  cursor?: GhostPlaybackCursor,
): number | null {
  if (phase !== 'running' || !referenceFrames || referenceFrames.length === 0) {
    return null;
  }
  const refTimeS = sampleGhostTimeAtArcLength(referenceFrames, currentS, track, cursor);
  if (refTimeS === null) {
    return null;
  }
  return currentLapTimeMs - refTimeS * 1000;
}

export class LapTracker {
  private readonly totalLaps: number;
  private readonly countdownDurationS: number;

  private phase: RacePhase = 'countdown';
  private countdownSeconds: number;
  private countdownLights = 1;
  private currentLap = 1;
  private currentLapTimeMs = 0;
  private lastLapTimeMs: number | null = null;
  private bestLapTimeMs: number | null = null;
  private lapTimesMs: number[] = [];
  private currentSector = 1;
  private sectorTimesMs: (number | null)[] = [null, null, null];
  private lapValid = true;

  private prevS: number | null = null;
  private lapProgressS = 0;
  private readonly deltaCursor: GhostPlaybackCursor = createGhostPlaybackCursor();

  constructor(options: LapTrackerOptions = {}) {
    this.totalLaps = options.totalLaps ?? DEFAULT_TOTAL_LAPS;
    this.countdownDurationS = options.countdownSeconds ?? DEFAULT_COUNTDOWN_SECONDS;
    this.countdownSeconds = this.countdownDurationS;
    this.countdownLights = computeCountdownLights(
      this.phase,
      this.countdownSeconds,
      this.countdownDurationS,
    );
  }

  setBestLapTimeMs(bestLapTimeMs: number | null): void {
    this.bestLapTimeMs = bestLapTimeMs;
  }

  invalidateLap(): void {
    if (this.phase === 'running') {
      this.lapValid = false;
    }
  }

  reset(preserveBestLap = true): void {
    const savedBest = preserveBestLap ? this.bestLapTimeMs : null;
    this.phase = 'countdown';
    this.countdownSeconds = this.countdownDurationS;
    this.countdownLights = computeCountdownLights(
      this.phase,
      this.countdownSeconds,
      this.countdownDurationS,
    );
    this.currentLap = 1;
    this.currentLapTimeMs = 0;
    this.lastLapTimeMs = null;
    this.bestLapTimeMs = savedBest;
    this.lapTimesMs = [];
    this.currentSector = 1;
    this.sectorTimesMs = [null, null, null];
    this.lapValid = true;
    this.prevS = null;
    this.lapProgressS = 0;
    this.deltaCursor.arcIndex = 0;
  }

  step(
    vehicle: VehicleState,
    track: TrackQuery,
    dt: number,
    referenceFrames: readonly GhostFrame[] | null = null,
  ): LapStepResult {
    const safeDt = Math.max(0, dt);
    const totalLength = track.definition.totalLength;
    const currentS = resolveVehicleArcLength(vehicle, track);

    let lapCompleted = false;
    let completedLapTimeMs: number | null = null;
    let completedLapValid = false;
    let isNewBestLap = false;

    if (this.phase === 'countdown') {
      this.prevS = currentS;
      this.countdownSeconds = Math.max(0, this.countdownSeconds - safeDt);
      if (this.countdownSeconds <= 0) {
        this.countdownSeconds = 0;
        this.countdownLights = 0;
        this.phase = 'running';
      } else {
        this.countdownLights = computeCountdownLights(
          this.phase,
          this.countdownSeconds,
          this.countdownDurationS,
        );
      }

      return this.buildResult(currentS, null, false, null, false, false);
    }

    if (this.phase === 'finished') {
      return this.buildResult(currentS, null, false, null, false, false);
    }

    // Running phase
    this.currentLapTimeMs += safeDt * 1000;

    if (this.prevS === null) {
      this.prevS = currentS;
    }

    let deltaS = currentS - this.prevS;
    if (deltaS < -totalLength / 2) deltaS += totalLength;
    if (deltaS > totalLength / 2) deltaS -= totalLength;

    this.lapProgressS += deltaS;

    const splits = track.definition.sectorSplits;
    const s1End = splits[0] ?? totalLength / 3;
    const s2End = splits[1] ?? (totalLength * 2) / 3;

    // Sequential sector progression (only when moving forward).
    if (deltaS > 0) {
      if (
        this.currentSector === 1 &&
        this.prevS < s1End &&
        currentS >= s1End &&
        this.lapProgressS >= s1End * 0.5
      ) {
        this.sectorTimesMs[0] = this.currentLapTimeMs;
        this.currentSector = 2;
      } else if (
        this.currentSector === 2 &&
        this.prevS < s2End &&
        currentS >= s2End &&
        this.lapProgressS >= s2End * 0.5
      ) {
        this.sectorTimesMs[1] = this.currentLapTimeMs - (this.sectorTimesMs[0] ?? 0);
        this.currentSector = 3;
      }

      // Forward start/finish crossing: requires Sector 3 and at least half-lap progress.
      const crossedStartForward =
        this.prevS > totalLength * 0.5 && currentS <= totalLength * 0.5;
      if (
        crossedStartForward &&
        this.currentSector === 3 &&
        this.lapProgressS >= totalLength * 0.5
      ) {
        this.sectorTimesMs[2] =
          this.currentLapTimeMs -
          (this.sectorTimesMs[0] ?? 0) -
          (this.sectorTimesMs[1] ?? 0);

        lapCompleted = true;
        completedLapTimeMs = this.currentLapTimeMs;
        completedLapValid = this.lapValid;

        this.lastLapTimeMs = completedLapTimeMs;
        this.lapTimesMs.push(completedLapTimeMs);

        if (
          completedLapValid &&
          (this.bestLapTimeMs === null || completedLapTimeMs < this.bestLapTimeMs)
        ) {
          this.bestLapTimeMs = completedLapTimeMs;
          isNewBestLap = true;
        }

        if (this.currentLap >= this.totalLaps) {
          this.phase = 'finished';
        } else {
          this.currentLap += 1;
          this.currentLapTimeMs = 0;
          this.currentSector = 1;
          this.sectorTimesMs = [null, null, null];
          this.lapValid = true;
          this.lapProgressS = currentS;
          this.deltaCursor.arcIndex = 0;
        }
      }
    }

    this.prevS = currentS;

    const liveDeltaMs = lapCompleted
      ? 0
      : computeLiveDeltaMs(
          this.phase,
          this.currentLapTimeMs,
          currentS,
          referenceFrames,
          track,
          this.deltaCursor,
        );

    return this.buildResult(
      currentS,
      liveDeltaMs,
      lapCompleted,
      completedLapTimeMs,
      completedLapValid,
      isNewBestLap,
    );
  }

  getSnapshot(
    referenceFrames: readonly GhostFrame[] | null = null,
    track?: TrackQuery,
    currentS = 0,
  ): LapStepResult {
    const liveDeltaMs = track
      ? computeLiveDeltaMs(
          this.phase,
          this.currentLapTimeMs,
          currentS,
          referenceFrames,
          track,
        )
      : null;
    return this.buildResult(currentS, liveDeltaMs, false, null, false, false);
  }

  private buildResult(
    currentS: number,
    liveDeltaMs: number | null,
    lapCompleted: boolean,
    completedLapTimeMs: number | null,
    completedLapValid: boolean,
    isNewBestLap: boolean,
  ): LapStepResult {
    return {
      phase: this.phase,
      countdownSeconds: this.countdownSeconds,
      countdownLights: this.countdownLights,
      currentLap: this.currentLap,
      totalLaps: this.totalLaps,
      currentLapTimeMs: this.currentLapTimeMs,
      lastLapTimeMs: this.lastLapTimeMs,
      bestLapTimeMs: this.bestLapTimeMs,
      liveDeltaMs,
      lapTimesMs: [...this.lapTimesMs],
      currentSector: this.currentSector,
      sectorTimesMs: [...this.sectorTimesMs],
      lapValid: this.lapValid,
      lapCompleted,
      completedLapTimeMs,
      completedLapValid,
      isNewBestLap,
      currentS,
    };
  }
}
