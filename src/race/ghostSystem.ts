import { clamp, lerp, normalizeAngle, wrapArcLength } from '../contracts/math';
import type { GhostFrame, GhostReplay, StorageAdapter } from '../contracts/race';
import type { TrackQuery } from '../contracts/track';
import type { VehicleState } from '../contracts/vehicle';

/** Ghost recording sample interval in seconds (20 Hz). */
export const GHOST_SAMPLE_INTERVAL_S = 1 / 20;

const GHOST_STORAGE_PREFIX = 'circuit-racer:ghost:';

export function getGhostStorageKey(trackId: string): string {
  return `${GHOST_STORAGE_PREFIX}${trackId}`;
}

export function saveGhostReplay(storage: StorageAdapter, replay: GhostReplay): void {
  try {
    storage.setItem(getGhostStorageKey(replay.trackId), JSON.stringify(replay));
  } catch {
    // Ignore storage quota or serialization errors without crashing the race loop.
  }
}

export function loadGhostReplay(storage: StorageAdapter, trackId: string): GhostReplay | null {
  try {
    const raw = storage.getItem(getGhostStorageKey(trackId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GhostReplay>;
    if (
      typeof parsed.trackId !== 'string' ||
      parsed.trackId !== trackId ||
      typeof parsed.lapTimeMs !== 'number' ||
      !Number.isFinite(parsed.lapTimeMs) ||
      !Array.isArray(parsed.frames)
    ) {
      return null;
    }
    return {
      trackId: parsed.trackId,
      lapTimeMs: parsed.lapTimeMs,
      frames: parsed.frames,
    };
  } catch {
    return null;
  }
}

export function clearGhostReplay(storage: StorageAdapter, trackId: string): void {
  try {
    storage.removeItem(getGhostStorageKey(trackId));
  } catch {
    // Ignore storage errors.
  }
}

function interpolateGhostPair(
  a: GhostFrame,
  b: GhostFrame,
  t: number,
  track?: TrackQuery,
): GhostFrame {
  const clampedT = clamp(t, 0, 1);
  const yawDelta = normalizeAngle(b.yaw - a.yaw);
  const yaw = normalizeAngle(a.yaw + yawDelta * clampedT);

  let position = {
    x: lerp(a.position.x, b.position.x, clampedT),
    y: lerp(a.position.y, b.position.y, clampedT),
    z: lerp(a.position.z, b.position.z, clampedT),
  };

  if (track) {
    const totalLength = track.definition.totalLength;
    const frenetA = track.worldToFrenet(a.position);
    const frenetB = track.worldToFrenet(b.position);
    let deltaS = frenetB.s - frenetA.s;
    if (deltaS < -totalLength / 2) deltaS += totalLength;
    if (deltaS > totalLength / 2) deltaS -= totalLength;

    let interpS = wrapArcLength(frenetA.s + deltaS * clampedT, totalLength);
    if (totalLength > 0 && totalLength - interpS < 1e-9) {
      interpS = 0;
    }
    const interpD = lerp(frenetA.d, frenetB.d, clampedT);
    position = track.frenetToWorld(interpS, interpD);
  }

  return {
    timeS: lerp(a.timeS, b.timeS, clampedT),
    position,
    yaw,
    steer: lerp(a.steer, b.steer, clampedT),
    speedMs: lerp(a.speedMs, b.speedMs, clampedT),
  };
}

/**
 * Sample a ghost replay by elapsed lap time (seconds), interpolating smoothly
 * across start/finish wraparound when `track` is supplied.
 */
export function sampleGhostAtTime(
  frames: readonly GhostFrame[],
  timeS: number,
  track?: TrackQuery,
): GhostFrame | null {
  if (frames.length === 0) return null;
  if (frames.length === 1 || timeS <= frames[0].timeS) {
    return { ...frames[0], position: { ...frames[0].position } };
  }
  const last = frames[frames.length - 1];
  if (timeS >= last.timeS) {
    return { ...last, position: { ...last.position } };
  }

  // Binary search for bracketing frames.
  let lo = 0;
  let hi = frames.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].timeS <= timeS) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const f0 = frames[lo];
  const f1 = frames[hi];
  const span = f1.timeS - f0.timeS;
  const t = span > 1e-9 ? (timeS - f0.timeS) / span : 0;
  return interpolateGhostPair(f0, f1, t, track);
}

/**
 * Sample a ghost replay by track arc-length `s`, unwrapping across 0/totalLength
 * so start/finish wraparound remains continuous.
 */
export function sampleGhostAtArcLength(
  frames: readonly GhostFrame[],
  s: number,
  track: TrackQuery,
): GhostFrame | null {
  if (frames.length === 0) return null;
  if (frames.length === 1) {
    return { ...frames[0], position: { ...frames[0].position } };
  }

  const totalLength = track.definition.totalLength;
  const wrappedTargetS = wrapArcLength(s, totalLength);

  // Unwrap arc-lengths monotonically along the recorded lap.
  const unwrappedS = new Array<number>(frames.length);
  const firstRawS = track.worldToFrenet(frames[0].position).s;
  unwrappedS[0] = firstRawS > totalLength * 0.5 ? firstRawS - totalLength : firstRawS;

  for (let i = 1; i < frames.length; i++) {
    const prevRawS = track.worldToFrenet(frames[i - 1].position).s;
    const currRawS = track.worldToFrenet(frames[i].position).s;
    let deltaS = currRawS - prevRawS;
    if (deltaS < -totalLength / 2) deltaS += totalLength;
    if (deltaS > totalLength / 2) deltaS -= totalLength;
    unwrappedS[i] = unwrappedS[i - 1] + deltaS;
  }

  // Align query arc-length to the unwrapped range.
  let queryS = wrappedTargetS;
  if (queryS < unwrappedS[0] && queryS + totalLength <= unwrappedS[frames.length - 1]) {
    queryS += totalLength;
  } else if (
    unwrappedS[0] < 0 &&
    wrappedTargetS > totalLength * 0.5 &&
    wrappedTargetS - totalLength >= unwrappedS[0]
  ) {
    queryS = wrappedTargetS - totalLength;
  }

  if (queryS <= unwrappedS[0]) {
    return { ...frames[0], position: { ...frames[0].position } };
  }
  const lastIdx = frames.length - 1;
  if (queryS >= unwrappedS[lastIdx]) {
    return { ...frames[lastIdx], position: { ...frames[lastIdx].position } };
  }

  for (let i = 0; i < lastIdx; i++) {
    const s0 = unwrappedS[i];
    const s1 = unwrappedS[i + 1];
    if (queryS >= s0 && queryS <= s1) {
      const span = s1 - s0;
      const t = span > 1e-9 ? (queryS - s0) / span : 0;
      return interpolateGhostPair(frames[i], frames[i + 1], t, track);
    }
  }

  return { ...frames[lastIdx], position: { ...frames[lastIdx].position } };
}

/** 20 Hz ghost frame recorder for the active lap. */
export class GhostRecorder {
  private frames: GhostFrame[] = [];
  private lastSampleTimeS = -Infinity;

  reset(): void {
    this.frames = [];
    this.lastSampleTimeS = -Infinity;
  }

  record(vehicle: VehicleState, lapTimeS: number): void {
    if (
      this.frames.length === 0 ||
      lapTimeS - this.lastSampleTimeS >= GHOST_SAMPLE_INTERVAL_S - 1e-9
    ) {
      this.frames.push({
        timeS: lapTimeS,
        position: { ...vehicle.position },
        yaw: vehicle.yaw,
        steer: vehicle.steer,
        speedMs: vehicle.speedMs,
      });
      this.lastSampleTimeS = lapTimeS;
    }
  }

  finalizeLap(trackId: string, lapTimeMs: number, vehicle?: VehicleState): GhostReplay {
    const frames = [...this.frames];
    const lapTimeS = lapTimeMs / 1000;
    if (vehicle && (frames.length === 0 || lapTimeS > frames[frames.length - 1].timeS)) {
      frames.push({
        timeS: lapTimeS,
        position: { ...vehicle.position },
        yaw: vehicle.yaw,
        steer: vehicle.steer,
        speedMs: vehicle.speedMs,
      });
    }
    return {
      trackId,
      lapTimeMs,
      frames,
    };
  }

  getFrames(): readonly GhostFrame[] {
    return this.frames;
  }
}
