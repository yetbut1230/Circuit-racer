import { describe, expect, it } from 'vitest';
import type { GhostFrame, StorageAdapter } from '../../src/contracts/race';
import { createMockTrackQuery } from '../../src/contracts/track';
import { createMockVehicleState, type VehicleState } from '../../src/contracts/vehicle';
import { createVehicleSimulator } from '../../src/physics';
import {
  GHOST_SAMPLE_INTERVAL_S,
  createRaceEngine,
  evaluateTrackLimits,
  loadGhostReplay,
  sampleGhostAtArcLength,
  sampleGhostAtTime,
  saveGhostReplay,
} from '../../src/race';

function createMemoryStorage(): StorageAdapter {
  const store = new Map<string, string>();
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
  };
}

function makeVehicleAt(s: number, d = 0, speedMs = 50): VehicleState {
  const v = createMockVehicleState();
  v.position = { x: -d, y: 0, z: s };
  v.s = s;
  v.d = d;
  v.speedMs = speedMs;
  return v;
}

function advanceThroughCountdown(
  engine: ReturnType<typeof createRaceEngine>,
  track: ReturnType<typeof createMockTrackQuery>,
  seconds = 5,
): void {
  const v = makeVehicleAt(0, 0, 0);
  const steps = Math.round(seconds / 0.5);
  for (let i = 0; i < steps; i++) {
    engine.step(v, track, 0.5);
  }
}

function driveCompleteLap(
  engine: ReturnType<typeof createRaceEngine>,
  track: ReturnType<typeof createMockTrackQuery>,
  stepDt: number,
  speedMs: number,
  offTrackOnS2 = false,
): ReturnType<typeof engine.step> {
  // Drive from s = 0 through S1 (333), S2 (666), and across s = 1000 -> 5.
  const waypoints = [50, 200, 350, 500, 680, 850, 990, 5];
  let state = engine.getState();
  for (const s of waypoints) {
    const v = makeVehicleAt(s, 0, speedMs);
    if (offTrackOnS2 && s === 500) {
      v.wheels.FL.surface = 'grass';
      v.wheels.FR.surface = 'grass';
      v.wheels.RL.surface = 'grass';
      v.wheels.RR.surface = 'grass';
    }
    state = engine.step(v, track, stepDt);
  }
  return state;
}

describe('Race module', () => {
  it('locks lap timer during 5-light countdown until lights go out', () => {
    const track = createMockTrackQuery();
    const engine = createRaceEngine({ countdownSeconds: 5, totalLaps: 3 });
    const v = makeVehicleAt(0, 0, 0);

    let state = engine.getState();
    expect(state.phase).toBe('countdown');
    expect(state.countdownLights).toBe(1);
    expect(state.currentLapTimeMs).toBe(0);

    // Advance 4.5s -> still in countdown, 5 lights lit, lap timer locked at 0.
    for (let i = 0; i < 9; i++) {
      state = engine.step(v, track, 0.5);
    }
    expect(state.phase).toBe('countdown');
    expect(state.countdownLights).toBe(5);
    expect(state.currentLapTimeMs).toBe(0);

    // Final 0.5s -> lights go out, race transitions to running.
    state = engine.step(v, track, 0.5);
    expect(state.phase).toBe('running');
    expect(state.countdownLights).toBe(0);
    expect(state.currentLapTimeMs).toBe(0);

    // Next step in running advances lap timer.
    state = engine.step(makeVehicleAt(10, 0, 20), track, 0.5);
    expect(state.currentLapTimeMs).toBeCloseTo(500, 5);
  });

  it('does not increment lap on reverse crossing across s=0 or incomplete sector shortcut', () => {
    const track = createMockTrackQuery();
    const engine = createRaceEngine({ countdownSeconds: 5, totalLaps: 3 });
    advanceThroughCountdown(engine, track, 5);

    // Reverse across s=0 to s=995.
    let state = engine.step(makeVehicleAt(995, 0, 10), track, 0.2);
    expect(state.currentLap).toBe(1);
    expect(state.lapTimesMs).toHaveLength(0);

    // Drive forward back across s=0 to s=5 without completing S1/S2/S3.
    state = engine.step(makeVehicleAt(5, 0, 10), track, 0.2);
    expect(state.currentLap).toBe(1);
    expect(state.lapTimesMs).toHaveLength(0);
    expect(state.currentSector).toBe(1);
  });

  it('keeps 3 wheels off valid, while 4 wheels off invalidates lap and blocks bestLapTimeMs update', () => {
    const track = createMockTrackQuery();

    // 3 wheels off-track stays valid.
    const threeOff = makeVehicleAt(100, 0, 40);
    threeOff.wheels.FL.surface = 'grass';
    threeOff.wheels.FR.surface = 'grass';
    threeOff.wheels.RL.surface = 'grass';
    threeOff.wheels.RR.surface = 'asphalt';
    const threeLimit = evaluateTrackLimits(threeOff, track);
    expect(threeLimit.wheelsOff).toBe(3);
    expect(threeLimit.outsideTrackLimit).toBe(false);
    expect(threeLimit.offTrackWarningActive).toBe(false);

    // 4 wheels off-track invalidates lap and blocks bestLapTimeMs + ghost save.
    const storage = createMemoryStorage();
    const engine = createRaceEngine({ countdownSeconds: 1, totalLaps: 3, storage });
    advanceThroughCountdown(engine, track, 1);

    // Lap 1: 4 wheels off during S2 -> lapValid becomes false, bestLapTimeMs stays null.
    let state = driveCompleteLap(engine, track, 1.0, 50, true);
    expect(state.currentLap).toBe(2);
    expect(state.lastLapTimeMs).toBeCloseTo(8000, 5);
    expect(state.bestLapTimeMs).toBeNull();
    expect(loadGhostReplay(storage, track.definition.id)).toBeNull();
    // On new lap, lapValid resets to true.
    expect(state.lapValid).toBe(true);

    // Verify offTrackWarningActive is set immediately when 4 wheels leave track.
    const fourOff = makeVehicleAt(100, 0, 40);
    fourOff.wheels.FL.surface = 'grass';
    fourOff.wheels.FR.surface = 'grass';
    fourOff.wheels.RL.surface = 'grass';
    fourOff.wheels.RR.surface = 'grass';
    state = engine.step(fourOff, track, 0.1);
    expect(state.offTrackWarningActive).toBe(true);
    expect(state.lapValid).toBe(false);

    // Returning to track clears offTrackWarningActive, but lapValid stays false for the lap.
    state = engine.step(makeVehicleAt(120, 0, 40), track, 0.1);
    expect(state.offTrackWarningActive).toBe(false);
    expect(state.lapValid).toBe(false);
  });

  it('interpolates ghost smoothly across s=0/totalLength wraparound', () => {
    const track = createMockTrackQuery(); // totalLength = 1000
    const frames: GhostFrame[] = [
      { timeS: 19.8, position: { x: 0, y: 0, z: 990 }, yaw: 0, steer: 0, speedMs: 50 },
      { timeS: 20.0, position: { x: 0, y: 0, z: 10 }, yaw: 0, steer: 0, speedMs: 50 },
    ];

    // Time interpolation at midpoint (19.9s) must be at s=0 (z=0), NOT z=500.
    const midTime = sampleGhostAtTime(frames, 19.9, track);
    expect(midTime).not.toBeNull();
    expect(midTime!.position.z).toBeCloseTo(0, 5);

    const quarterTime = sampleGhostAtTime(frames, 19.95, track);
    expect(quarterTime).not.toBeNull();
    expect(quarterTime!.position.z).toBeCloseTo(5, 5);

    // Arc-length interpolation at s=995 and s=5 must be continuous across 1000 -> 0.
    const at995 = sampleGhostAtArcLength(frames, 995, track);
    expect(at995).not.toBeNull();
    expect(at995!.timeS).toBeCloseTo(19.85, 5);
    expect(at995!.position.z).toBeCloseTo(995, 5);

    const at5 = sampleGhostAtArcLength(frames, 5, track);
    expect(at5).not.toBeNull();
    expect(at5!.timeS).toBeCloseTo(19.95, 5);
    expect(at5!.position.z).toBeCloseTo(5, 5);
  });

  it('computes signed liveDeltaMs accurately (negative = faster, positive = slower)', () => {
    const track = createMockTrackQuery();
    const storage = createMemoryStorage();

    // Seed a 20.0s reference ghost (50 m/s constant).
    const refFrames: GhostFrame[] = [];
    for (let i = 0; i <= 40; i++) {
      const timeS = i * 0.5;
      const s = Math.min(999.9, timeS * 50);
      refFrames.push({
        timeS,
        position: { x: 0, y: 0, z: s },
        yaw: 0,
        steer: 0,
        speedMs: 50,
      });
    }
    saveGhostReplay(storage, {
      trackId: track.definition.id,
      lapTimeMs: 20000,
      frames: refFrames,
    });

    const engine = createRaceEngine({
      countdownSeconds: 1,
      totalLaps: 3,
      storage,
      trackId: track.definition.id,
    });
    expect(engine.getState().bestLapTimeMs).toBe(20000);
    advanceThroughCountdown(engine, track, 1);

    // At s = 250m, reference took 5.0s (5000ms).
    // Player arrives at 4.0s (4000ms) -> 1000ms faster -> liveDeltaMs = -1000.
    let state = engine.step(makeVehicleAt(250, 0, 62.5), track, 4.0);
    expect(state.liveDeltaMs).not.toBeNull();
    expect(state.liveDeltaMs!).toBeCloseTo(-1000, 1);
    expect(state.liveDeltaMs!).toBeLessThan(0);

    // At s = 500m, reference took 10.0s (10000ms).
    // Player arrives at 11.5s (11500ms) -> 1500ms slower -> liveDeltaMs = +1500.
    state = engine.step(makeVehicleAt(500, 0, 33.3), track, 7.5);
    expect(state.liveDeltaMs).not.toBeNull();
    expect(state.liveDeltaMs!).toBeCloseTo(1500, 1);
    expect(state.liveDeltaMs!).toBeGreaterThan(0);

    // Also verify 20Hz sample interval constant.
    expect(GHOST_SAMPLE_INTERVAL_S).toBeCloseTo(0.05, 6);
  });

  it('keeps race timer, lap, and sector progress intact without restarting countdown on track recovery', () => {
    const track = createMockTrackQuery(); // totalLength = 1000, S1 end = 333.3, S2 end = 666.7
    const engine = createRaceEngine({ countdownSeconds: 1, totalLaps: 3 });
    const sim = createVehicleSimulator();
    sim.reset(track.definition.spawnPose.position, track.definition.spawnPose.yaw);
    advanceThroughCountdown(engine, track, 1);

    // Progress past S1 into Sector 2
    let raceState = engine.step(makeVehicleAt(200, 0, 50), track, 4.0);
    raceState = engine.step(makeVehicleAt(360, 0, 50), track, 3.2);
    expect(raceState.phase).toBe('running');
    expect(raceState.currentLap).toBe(1);
    expect(raceState.currentSector).toBe(2);
    const timeBeforeRecoveryMs = raceState.currentLapTimeMs;
    expect(timeBeforeRecoveryMs).toBeCloseTo(7200, 3);

    // Place simulator off-track around s=410 and recover to track
    sim.reset({ x: -14, y: 0, z: 410 }, 0.9);
    const pose = sim.recoverToTrack(track);
    expect(pose.s).toBeCloseTo(410, 3);

    // Step race engine after recovery: timer continues, phase stays running, no false sector/lap completion
    raceState = engine.step(sim.getState(), track, 0.25);
    expect(raceState.phase).toBe('running');
    expect(raceState.countdownLights).toBe(0);
    expect(raceState.currentLap).toBe(1);
    expect(raceState.currentSector).toBe(2);
    expect(raceState.lapTimesMs).toHaveLength(0);
    expect(raceState.currentLapTimeMs).toBeCloseTo(timeBeforeRecoveryMs + 250, 3);
  });
});
