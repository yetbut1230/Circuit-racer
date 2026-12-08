import { describe, expect, it } from 'vitest';
import {
  FIXED_DT,
  clamp,
  forwardFromYaw,
  rightFromYaw,
  type ControlInput,
  type RaceSessionState,
  type StorageAdapter,
  type TrackQuery,
  type VehicleState,
} from '../../src/contracts';
import { createVehicleSimulator } from '../../src/physics';
import { createRaceEngine, loadGhostReplay } from '../../src/race';
import { createGpCircuit01 } from '../../src/track';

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

function createIdleInput(): ControlInput {
  return {
    throttle: 0,
    brake: 0,
    steer: 0,
    shiftUp: false,
    shiftDown: false,
    reset: false,
    toggleCamera: false,
    toggleRacingLine: false,
    toggleAbs: false,
    toggleTc: false,
    toggleMute: false,
  };
}

function assertFiniteVehicleState(v: VehicleState): void {
  const nums = [
    v.position.x,
    v.position.y,
    v.position.z,
    v.velocity.x,
    v.velocity.y,
    v.velocity.z,
    v.yaw,
    v.yawRate,
    v.speedMs,
    v.steer,
    v.throttle,
    v.brake,
    v.gear,
    v.rpm,
    v.s,
    v.d,
  ];
  for (const n of nums) {
    expect(Number.isFinite(n)).toBe(true);
  }
  for (const w of Object.values(v.wheels)) {
    expect(Number.isFinite(w.loadN)).toBe(true);
    expect(Number.isFinite(w.slipRatio)).toBe(true);
    expect(Number.isFinite(w.slipAngleRad)).toBe(true);
    expect(Number.isFinite(w.angularVelocityRadS)).toBe(true);
    expect(Number.isFinite(w.steerAngleRad)).toBe(true);
  }
}

function assertFiniteRaceState(r: RaceSessionState): void {
  expect(Number.isFinite(r.countdownSeconds)).toBe(true);
  expect(Number.isFinite(r.countdownLights)).toBe(true);
  expect(Number.isFinite(r.currentLap)).toBe(true);
  expect(Number.isFinite(r.totalLaps)).toBe(true);
  expect(Number.isFinite(r.currentLapTimeMs)).toBe(true);
  expect(Number.isFinite(r.currentSector)).toBe(true);
  if (r.lastLapTimeMs !== null) expect(Number.isFinite(r.lastLapTimeMs)).toBe(true);
  if (r.bestLapTimeMs !== null) expect(Number.isFinite(r.bestLapTimeMs)).toBe(true);
  if (r.liveDeltaMs !== null) expect(Number.isFinite(r.liveDeltaMs)).toBe(true);
  for (const t of r.lapTimesMs) {
    expect(Number.isFinite(t)).toBe(true);
  }
  for (const s of r.sectorTimesMs) {
    if (s !== null) expect(Number.isFinite(s)).toBe(true);
  }
  if (r.ghostSample !== null) {
    expect(Number.isFinite(r.ghostSample.timeS)).toBe(true);
    expect(Number.isFinite(r.ghostSample.position.x)).toBe(true);
    expect(Number.isFinite(r.ghostSample.position.y)).toBe(true);
    expect(Number.isFinite(r.ghostSample.position.z)).toBe(true);
    expect(Number.isFinite(r.ghostSample.yaw)).toBe(true);
    expect(Number.isFinite(r.ghostSample.steer)).toBe(true);
    expect(Number.isFinite(r.ghostSample.speedMs)).toBe(true);
  }
}

function computePurePursuitInput(vehicle: VehicleState, track: TrackQuery): ControlInput {
  const lookaheadM = clamp(8 + vehicle.speedMs * 0.4, 8, 26);
  const target = track.sampleCenterline(vehicle.s + lookaheadM).position;

  const dx = target.x - vehicle.position.x;
  const dz = target.z - vehicle.position.z;
  const fwd = forwardFromYaw(vehicle.yaw);
  const right = rightFromYaw(vehicle.yaw);

  const fwdDist = dx * fwd.x + dz * fwd.z;
  const rightDist = dx * right.x + dz * right.z;
  const headingErr = Math.atan2(rightDist, Math.max(0.5, fwdDist));
  const steer = clamp(headingErr * 2.2, -1, 1);

  // Sample upcoming curvature to set safe cornering speed
  let maxCurvature = 0;
  for (const offset of [10, 22, 38, 55]) {
    const k = Math.abs(track.sampleCenterline(vehicle.s + offset).curvature);
    if (k > maxCurvature) maxCurvature = k;
  }
  const targetSpeedMs = clamp(Math.sqrt(9.5 / Math.max(maxCurvature, 1e-4)), 13, 62);

  let throttle = 0;
  let brake = 0;
  if (vehicle.speedMs > targetSpeedMs + 1.5) {
    brake = clamp((vehicle.speedMs - targetSpeedMs) / 8, 0.1, 1);
  } else if (vehicle.speedMs < targetSpeedMs) {
    throttle = clamp((targetSpeedMs - vehicle.speedMs) / 5, 0.25, 1);
  } else {
    throttle = 0.25;
  }

  return {
    ...createIdleInput(),
    throttle,
    brake,
    steer,
  };
}

describe('Phase 1.6 Full-Lap Integration', () => {
  it('completes 2 valid laps with pure-pursuit autopilot, records GhostReplay, and produces liveDeltaMs + ghostPose on Lap 2', () => {
    const track = createGpCircuit01();
    const vehicle = createVehicleSimulator();
    const storage = createMemoryStorage();
    const race = createRaceEngine({
      totalLaps: 2,
      countdownSeconds: 3.5,
      storage,
      trackId: track.definition.id,
    });

    const { position, yaw } = track.definition.spawnPose;
    vehicle.reset(position, yaw);
    race.reset();

    const maxSteps = 120 * 240; // 240 seconds max simulated time
    let lap1Completed = false;
    let lap2LiveDeltaSeen = false;
    let lap2GhostPoseSeen = false;
    let raceState = race.getState();

    for (let step = 0; step < maxSteps; step++) {
      const vState = vehicle.getState();
      const input: ControlInput =
        raceState.phase === 'countdown'
          ? { ...createIdleInput(), brake: 1 }
          : computePurePursuitInput(vState, track);

      const nextVehicle = vehicle.step(input, track, FIXED_DT);
      raceState = race.step(nextVehicle, track, FIXED_DT);

      // Assert zero NaN/Infinity on every 10th step (and on phase transitions)
      if (step % 10 === 0 || raceState.phase === 'finished') {
        assertFiniteVehicleState(nextVehicle);
        assertFiniteRaceState(raceState);
      }

      if (!lap1Completed && raceState.lapTimesMs.length >= 1) {
        lap1Completed = true;
        expect(raceState.bestLapTimeMs).not.toBeNull();
        expect(raceState.bestLapTimeMs!).toBeGreaterThan(20_000);
        const savedGhost = loadGhostReplay(storage, track.definition.id);
        expect(savedGhost).not.toBeNull();
        expect(savedGhost!.frames.length).toBeGreaterThan(10);
      }

      if (lap1Completed && raceState.phase === 'running') {
        if (raceState.liveDeltaMs !== null && Number.isFinite(raceState.liveDeltaMs)) {
          lap2LiveDeltaSeen = true;
        }
        if (raceState.ghostSample !== null) {
          lap2GhostPoseSeen = true;
        }
      }

      if (raceState.phase === 'finished') {
        break;
      }
    }

    expect(lap1Completed).toBe(true);
    expect(raceState.phase).toBe('finished');
    expect(raceState.lapTimesMs.length).toBe(2);
    expect(raceState.bestLapTimeMs).not.toBeNull();
    expect(lap2LiveDeltaSeen).toBe(true);
    expect(lap2GhostPoseSeen).toBe(true);
  });

  it('invalidates the lap on an intentional 4-wheel off-track excursion', () => {
    const track = createGpCircuit01();
    const vehicle = createVehicleSimulator();
    const storage = createMemoryStorage();
    const race = createRaceEngine({
      totalLaps: 2,
      countdownSeconds: 1.0,
      storage,
      trackId: track.definition.id,
    });

    const { position, yaw } = track.definition.spawnPose;
    vehicle.reset(position, yaw);
    race.reset();

    let raceState = race.getState();
    let sawOffTrackWarning = false;
    let sawInvalidLap = false;

    // Wait out 1.0s countdown, then steer hard right off-track for up to 10s
    for (let step = 0; step < 120 * 12; step++) {
      const input: ControlInput =
        raceState.phase === 'countdown'
          ? { ...createIdleInput(), brake: 1 }
          : { ...createIdleInput(), throttle: 0.7, steer: 1.0 };

      const nextVehicle = vehicle.step(input, track, FIXED_DT);
      raceState = race.step(nextVehicle, track, FIXED_DT);

      assertFiniteVehicleState(nextVehicle);
      assertFiniteRaceState(raceState);

      if (raceState.offTrackWarningActive) {
        sawOffTrackWarning = true;
      }
      if (raceState.phase === 'running' && !raceState.lapValid) {
        sawInvalidLap = true;
        break;
      }
    }

    expect(sawOffTrackWarning).toBe(true);
    expect(sawInvalidLap).toBe(true);
    expect(raceState.lapValid).toBe(false);
    expect(raceState.bestLapTimeMs).toBeNull();
  });
});
