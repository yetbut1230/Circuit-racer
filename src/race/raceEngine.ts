import type {
  GhostReplay,
  RaceEngine,
  RaceSessionState,
  StorageAdapter,
} from '../contracts/race';
import type { TrackQuery } from '../contracts/track';
import type { VehicleState } from '../contracts/vehicle';
import {
  GhostRecorder,
  createGhostPlaybackCursor,
  loadGhostReplay,
  sampleGhostAtTime,
  saveGhostReplayDeferred,
} from './ghostSystem';
import { LapTracker, type LapStepResult } from './lapTracker';
import { evaluateTrackLimits, type TrackLimitOptions } from './trackLimits';

function getBestSectorsStorageKey(trackId: string): string {
  return `circuit-racer:best-sectors:${trackId}:v1`;
}

function loadBestSectors(storage: StorageAdapter, trackId: string): (number | null)[] | null {
  try {
    const raw = storage.getItem(getBestSectorsStorageKey(trackId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length !== 3) return null;
    return parsed.map((v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null));
  } catch {
    return null;
  }
}

export interface RaceEngineOptions {
  totalLaps?: number;
  countdownSeconds?: number;
  storage?: StorageAdapter;
  trackId?: string;
  trackLimits?: TrackLimitOptions;
}

class StandardRaceEngine implements RaceEngine {
  private readonly storage?: StorageAdapter;
  private readonly trackLimitOptions?: TrackLimitOptions;
  private readonly lapTracker: LapTracker;
  private readonly ghostRecorder: GhostRecorder;
  private readonly ghostCursor = createGhostPlaybackCursor();

  private loadedTrackId: string | null = null;
  private bestGhost: GhostReplay | null = null;
  private offTrackWarningActive = false;
  private latestState: RaceSessionState;

  constructor(options: RaceEngineOptions = {}) {
    this.storage = options.storage;
    this.trackLimitOptions = options.trackLimits;
    this.lapTracker = new LapTracker({
      totalLaps: options.totalLaps,
      countdownSeconds: options.countdownSeconds,
    });
    this.ghostRecorder = new GhostRecorder();

    if (options.trackId) {
      this.ensureGhostLoaded(options.trackId);
    }

    this.latestState = this.toSessionState(this.lapTracker.getSnapshot(), null);
  }

  getState(): RaceSessionState {
    return this.latestState;
  }

  start(): void {
    this.reset();
  }

  reset(): void {
    this.lapTracker.reset(true);
    this.ghostRecorder.reset();
    this.ghostCursor.timeIndex = 0;
    this.ghostCursor.arcIndex = 0;
    this.offTrackWarningActive = false;
    this.latestState = this.toSessionState(this.lapTracker.getSnapshot(), null);
  }

  step(vehicle: VehicleState, track: TrackQuery, dt: number): RaceSessionState {
    this.ensureGhostLoaded(track.definition.id);

    const prePhase = this.lapTracker.getSnapshot().phase;
    if (prePhase === 'running') {
      const limits = evaluateTrackLimits(vehicle, track, this.trackLimitOptions);
      this.offTrackWarningActive = limits.offTrackWarningActive;
      if (limits.outsideTrackLimit) {
        this.lapTracker.invalidateLap();
      }
    } else {
      this.offTrackWarningActive = false;
    }

    const referenceFrames = this.bestGhost ? this.bestGhost.frames : null;
    const stepResult = this.lapTracker.step(vehicle, track, dt, referenceFrames);

    if (stepResult.phase === 'running' && !stepResult.lapCompleted) {
      this.ghostRecorder.record(vehicle, stepResult.currentLapTimeMs / 1000);
    }

    if (stepResult.sectorPbUpdated && this.storage) {
      try {
        this.storage.setItem(
          getBestSectorsStorageKey(track.definition.id),
          JSON.stringify(stepResult.bestSectorTimesMs),
        );
      } catch {
        // Ignore storage errors
      }
    }

    if (stepResult.lapCompleted) {
      if (stepResult.isNewBestLap && stepResult.completedLapTimeMs !== null) {
        const replay = this.ghostRecorder.finalizeLap(
          track.definition.id,
          stepResult.completedLapTimeMs,
          vehicle,
        );
        this.bestGhost = replay;
        if (this.storage) {
          saveGhostReplayDeferred(this.storage, replay);
        }
      }
      this.ghostRecorder.reset();
      this.ghostCursor.timeIndex = 0;
      this.ghostCursor.arcIndex = 0;
    }

    const ghostSample =
      stepResult.phase === 'running' && this.bestGhost
        ? sampleGhostAtTime(
            this.bestGhost.frames,
            stepResult.currentLapTimeMs / 1000,
            track,
            this.ghostCursor,
          )
        : null;

    this.latestState = this.toSessionState(stepResult, ghostSample);
    return this.latestState;
  }

  private ensureGhostLoaded(trackId: string): void {
    if (this.loadedTrackId === trackId) return;
    this.loadedTrackId = trackId;
    this.bestGhost = null;
    this.ghostCursor.timeIndex = 0;
    this.ghostCursor.arcIndex = 0;
    this.lapTracker.setBestLapTimeMs(null);
    this.lapTracker.setBestSectorTimesMs([null, null, null]);
    if (!this.storage) return;

    const loaded = loadGhostReplay(this.storage, trackId);
    if (loaded) {
      this.bestGhost = loaded;
      this.lapTracker.setBestLapTimeMs(loaded.lapTimeMs);
    }

    const loadedSectors = loadBestSectors(this.storage, trackId);
    if (loadedSectors) {
      this.lapTracker.setBestSectorTimesMs(loadedSectors);
    }
  }

  private toSessionState(
    stepResult: LapStepResult,
    ghostSample: RaceSessionState['ghostSample'],
  ): RaceSessionState {
    return {
      phase: stepResult.phase,
      countdownSeconds: stepResult.countdownSeconds,
      countdownLights: stepResult.countdownLights,
      currentLap: stepResult.currentLap,
      totalLaps: stepResult.totalLaps,
      currentLapTimeMs: stepResult.currentLapTimeMs,
      lastLapTimeMs: stepResult.lastLapTimeMs,
      bestLapTimeMs: stepResult.bestLapTimeMs,
      liveDeltaMs: stepResult.liveDeltaMs,
      lapTimesMs: stepResult.lapTimesMs,
      currentSector: stepResult.currentSector,
      sectorTimesMs: stepResult.sectorTimesMs,
      bestSectorTimesMs: stepResult.bestSectorTimesMs,
      lastSectorEvent: stepResult.lastSectorEvent,
      lapValid: stepResult.lapValid,
      offTrackWarningActive: this.offTrackWarningActive,
      ghostSample,
    };
  }
}

export function createRaceEngine(options: RaceEngineOptions = {}): RaceEngine {
  return new StandardRaceEngine(options);
}
