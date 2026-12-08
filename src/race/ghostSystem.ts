import { clamp, lerp, normalizeAngle, wrapArcLength } from '../contracts/math';
import type { GhostFrame, GhostReplay, StorageAdapter } from '../contracts/race';
import type { TrackQuery } from '../contracts/track';
import type { VehicleState } from '../contracts/vehicle';

/** Ghost recording sample interval in seconds (20 Hz). */
export const GHOST_SAMPLE_INTERVAL_S = 1 / 20;

const GHOST_STORAGE_PREFIX = 'circuit-racer:ghost:';

export interface GhostPlaybackCursor {
  timeIndex: number;
  arcIndex: number;
}

export function createGhostPlaybackCursor(): GhostPlaybackCursor {
  return { timeIndex: 0, arcIndex: 0 };
}

interface GhostArcIndex {
  rawS: Float64Array;
  d: Float64Array;
  unwrappedS: Float64Array;
  totalLength: number;
}

type CompactGhostTuple = [number, number, number, number, number, number, number];

interface CompactGhostReplayPayload {
  v: 2;
  trackId: string;
  lapTimeMs: number;
  f: CompactGhostTuple[];
}

const arcIndexCache = new WeakMap<readonly GhostFrame[], WeakMap<TrackQuery, GhostArcIndex>>();
let pendingDeferredSaveHandle: number | null = null;
let pendingDeferredSaveIsIdle = false;

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function getGhostArcIndex(frames: readonly GhostFrame[], track: TrackQuery): GhostArcIndex {
  let perTrack = arcIndexCache.get(frames);
  if (!perTrack) {
    perTrack = new WeakMap<TrackQuery, GhostArcIndex>();
    arcIndexCache.set(frames, perTrack);
  }
  const existing = perTrack.get(track);
  if (existing) {
    return existing;
  }

  const len = frames.length;
  const totalLength = track.definition.totalLength;
  const rawS = new Float64Array(len);
  const d = new Float64Array(len);
  const unwrappedS = new Float64Array(len);

  if (len > 0) {
    const first = track.worldToFrenet(frames[0].position);
    rawS[0] = first.s;
    d[0] = first.d;
    unwrappedS[0] = first.s > totalLength * 0.5 ? first.s - totalLength : first.s;

    for (let i = 1; i < len; i++) {
      const frenet = track.worldToFrenet(frames[i].position, rawS[i - 1]);
      rawS[i] = frenet.s;
      d[i] = frenet.d;
      let deltaS = frenet.s - rawS[i - 1];
      if (deltaS < -totalLength / 2) deltaS += totalLength;
      if (deltaS > totalLength / 2) deltaS -= totalLength;
      unwrappedS[i] = unwrappedS[i - 1] + deltaS;
    }
  }

  const built: GhostArcIndex = { rawS, d, unwrappedS, totalLength };
  perTrack.set(track, built);
  return built;
}

export function getGhostStorageKey(trackId: string): string {
  return `${GHOST_STORAGE_PREFIX}${trackId}`;
}

export function serializeGhostReplay(replay: GhostReplay): string {
  const payload: CompactGhostReplayPayload = {
    v: 2,
    trackId: replay.trackId,
    lapTimeMs: Math.round(replay.lapTimeMs),
    f: replay.frames.map((frame) => [
      round2(frame.timeS),
      round2(frame.position.x),
      round2(frame.position.y),
      round2(frame.position.z),
      round2(frame.yaw),
      round2(frame.steer),
      round2(frame.speedMs),
    ]),
  };
  return JSON.stringify(payload);
}

export function saveGhostReplay(storage: StorageAdapter, replay: GhostReplay): void {
  try {
    storage.setItem(getGhostStorageKey(replay.trackId), serializeGhostReplay(replay));
  } catch {
    // Ignore storage quota or serialization errors without crashing the race loop.
  }
}

export function saveGhostReplayDeferred(storage: StorageAdapter, replay: GhostReplay): void {
  if (typeof window === 'undefined') {
    saveGhostReplay(storage, replay);
    return;
  }

  if (pendingDeferredSaveHandle !== null) {
    if (pendingDeferredSaveIsIdle && typeof window.cancelIdleCallback === 'function') {
      window.cancelIdleCallback(pendingDeferredSaveHandle);
    } else {
      window.clearTimeout(pendingDeferredSaveHandle);
    }
    pendingDeferredSaveHandle = null;
  }

  const writeTask = () => {
    pendingDeferredSaveHandle = null;
    saveGhostReplay(storage, replay);
  };

  if (typeof window.requestIdleCallback === 'function') {
    pendingDeferredSaveIsIdle = true;
    pendingDeferredSaveHandle = window.requestIdleCallback(writeTask, { timeout: 500 });
  } else {
    pendingDeferredSaveIsIdle = false;
    pendingDeferredSaveHandle = window.setTimeout(writeTask, 0);
  }
}

function parseCompactFrames(tuples: unknown): GhostFrame[] | null {
  if (!Array.isArray(tuples)) return null;
  const frames: GhostFrame[] = [];
  for (let i = 0; i < tuples.length; i++) {
    const item = tuples[i];
    if (!Array.isArray(item) || item.length < 7) return null;
    const [timeS, x, y, z, yaw, steer, speedMs] = item;
    if (
      typeof timeS !== 'number' ||
      typeof x !== 'number' ||
      typeof y !== 'number' ||
      typeof z !== 'number' ||
      typeof yaw !== 'number' ||
      typeof steer !== 'number' ||
      typeof speedMs !== 'number'
    ) {
      return null;
    }
    frames.push({
      timeS,
      position: { x, y, z },
      yaw,
      steer,
      speedMs,
    });
  }
  return frames;
}

export function loadGhostReplay(storage: StorageAdapter, trackId: string): GhostReplay | null {
  try {
    const raw = storage.getItem(getGhostStorageKey(trackId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GhostReplay & CompactGhostReplayPayload>;
    if (
      typeof parsed.trackId !== 'string' ||
      parsed.trackId !== trackId ||
      typeof parsed.lapTimeMs !== 'number' ||
      !Number.isFinite(parsed.lapTimeMs)
    ) {
      return null;
    }

    if (parsed.v === 2 && Array.isArray(parsed.f)) {
      const frames = parseCompactFrames(parsed.f);
      if (!frames) return null;
      return {
        trackId: parsed.trackId,
        lapTimeMs: parsed.lapTimeMs,
        frames,
      };
    }

    if (!Array.isArray(parsed.frames)) {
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
  arcIndex?: GhostArcIndex,
  idxA?: number,
  idxB?: number,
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
    const sA = arcIndex && idxA !== undefined ? arcIndex.rawS[idxA] : track.worldToFrenet(a.position).s;
    const sB = arcIndex && idxB !== undefined ? arcIndex.rawS[idxB] : track.worldToFrenet(b.position).s;

    // Only use Frenet spline interpolation when the pair straddles start/finish wraparound
    if (Math.abs(sB - sA) > totalLength * 0.5) {
      const dA = arcIndex && idxA !== undefined ? arcIndex.d[idxA] : track.worldToFrenet(a.position).d;
      const dB = arcIndex && idxB !== undefined ? arcIndex.d[idxB] : track.worldToFrenet(b.position).d;
      let deltaS = sB - sA;
      if (deltaS < -totalLength / 2) deltaS += totalLength;
      if (deltaS > totalLength / 2) deltaS -= totalLength;

      let interpS = wrapArcLength(sA + deltaS * clampedT, totalLength);
      if (totalLength > 0 && totalLength - interpS < 1e-9) {
        interpS = 0;
      }
      position = track.frenetToWorld(interpS, lerp(dA, dB, clampedT));
    }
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
 * Sample a ghost replay by elapsed lap time (seconds), using an optional O(1)
 * playback cursor and interpolating smoothly across start/finish wraparound.
 */
export function sampleGhostAtTime(
  frames: readonly GhostFrame[],
  timeS: number,
  track?: TrackQuery,
  cursor?: GhostPlaybackCursor,
): GhostFrame | null {
  const len = frames.length;
  if (len === 0) return null;
  if (len === 1 || timeS <= frames[0].timeS) {
    if (cursor) cursor.timeIndex = 0;
    return { ...frames[0], position: { ...frames[0].position } };
  }
  const lastIdx = len - 1;
  const last = frames[lastIdx];
  if (timeS >= last.timeS) {
    if (cursor) cursor.timeIndex = Math.max(0, lastIdx - 1);
    return { ...last, position: { ...last.position } };
  }

  let lo = -1;
  if (cursor) {
    const startIdx = clamp(cursor.timeIndex, 0, lastIdx - 1);
    if (timeS >= frames[startIdx].timeS) {
      const scanEnd = Math.min(lastIdx - 1, startIdx + 6);
      for (let i = startIdx; i <= scanEnd; i++) {
        if (timeS <= frames[i + 1].timeS) {
          lo = i;
          break;
        }
      }
    }
  }

  if (lo < 0) {
    lo = 0;
    let hi = lastIdx;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (frames[mid].timeS <= timeS) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
  }

  if (cursor) {
    cursor.timeIndex = lo;
  }

  const hiIdx = lo + 1;
  const f0 = frames[lo];
  const f1 = frames[hiIdx];
  const span = f1.timeS - f0.timeS;
  const t = span > 1e-9 ? (timeS - f0.timeS) / span : 0;
  const arcIndex = track ? getGhostArcIndex(frames, track) : undefined;
  return interpolateGhostPair(f0, f1, t, track, arcIndex, lo, hiIdx);
}

function findArcBracket(
  unwrappedS: Float64Array,
  queryS: number,
  cursor?: GhostPlaybackCursor,
): number {
  const lastIdx = unwrappedS.length - 1;
  if (cursor) {
    const startIdx = clamp(cursor.arcIndex, 0, lastIdx - 1);
    if (queryS >= unwrappedS[startIdx]) {
      const scanEnd = Math.min(lastIdx - 1, startIdx + 8);
      for (let i = startIdx; i <= scanEnd; i++) {
        if (queryS <= unwrappedS[i + 1]) {
          cursor.arcIndex = i;
          return i;
        }
      }
    }
  }

  let lo = 0;
  let hi = lastIdx;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (unwrappedS[mid] <= queryS) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  if (cursor) {
    cursor.arcIndex = lo;
  }
  return lo;
}

function alignQueryS(unwrappedS: Float64Array, wrappedTargetS: number, totalLength: number): number {
  const firstS = unwrappedS[0];
  const lastS = unwrappedS[unwrappedS.length - 1];
  let queryS = wrappedTargetS;
  if (queryS < firstS && queryS + totalLength <= lastS) {
    queryS += totalLength;
  } else if (firstS < 0 && wrappedTargetS > totalLength * 0.5 && wrappedTargetS - totalLength >= firstS) {
    queryS = wrappedTargetS - totalLength;
  }
  return queryS;
}

/**
 * Sample only the ghost's reference elapsed time (seconds) at track arc-length `s`.
 * Uses cached unwrapped arc-lengths and an O(1) cursor with zero allocations.
 */
export function sampleGhostTimeAtArcLength(
  frames: readonly GhostFrame[],
  s: number,
  track: TrackQuery,
  cursor?: GhostPlaybackCursor,
): number | null {
  const len = frames.length;
  if (len === 0) return null;
  if (len === 1) return frames[0].timeS;

  const arcIndex = getGhostArcIndex(frames, track);
  const { unwrappedS, totalLength } = arcIndex;
  const queryS = alignQueryS(unwrappedS, wrapArcLength(s, totalLength), totalLength);

  if (queryS <= unwrappedS[0]) {
    if (cursor) cursor.arcIndex = 0;
    return frames[0].timeS;
  }
  const lastIdx = len - 1;
  if (queryS >= unwrappedS[lastIdx]) {
    if (cursor) cursor.arcIndex = Math.max(0, lastIdx - 1);
    return frames[lastIdx].timeS;
  }

  const i = findArcBracket(unwrappedS, queryS, cursor);
  const s0 = unwrappedS[i];
  const s1 = unwrappedS[i + 1];
  const span = s1 - s0;
  const t = span > 1e-9 ? clamp((queryS - s0) / span, 0, 1) : 0;
  return lerp(frames[i].timeS, frames[i + 1].timeS, t);
}

/**
 * Sample a ghost replay by track arc-length `s`, using cached unwrapped arc-lengths
 * and an optional O(1) playback cursor across start/finish wraparound.
 */
export function sampleGhostAtArcLength(
  frames: readonly GhostFrame[],
  s: number,
  track: TrackQuery,
  cursor?: GhostPlaybackCursor,
): GhostFrame | null {
  const len = frames.length;
  if (len === 0) return null;
  if (len === 1) {
    return { ...frames[0], position: { ...frames[0].position } };
  }

  const arcIndex = getGhostArcIndex(frames, track);
  const { unwrappedS, totalLength } = arcIndex;
  const queryS = alignQueryS(unwrappedS, wrapArcLength(s, totalLength), totalLength);

  if (queryS <= unwrappedS[0]) {
    if (cursor) cursor.arcIndex = 0;
    return { ...frames[0], position: { ...frames[0].position } };
  }
  const lastIdx = len - 1;
  if (queryS >= unwrappedS[lastIdx]) {
    if (cursor) cursor.arcIndex = Math.max(0, lastIdx - 1);
    return { ...frames[lastIdx], position: { ...frames[lastIdx].position } };
  }

  const i = findArcBracket(unwrappedS, queryS, cursor);
  const s0 = unwrappedS[i];
  const s1 = unwrappedS[i + 1];
  const span = s1 - s0;
  const t = span > 1e-9 ? (queryS - s0) / span : 0;
  return interpolateGhostPair(frames[i], frames[i + 1], t, track, arcIndex, i, i + 1);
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
