import { describe, expect, it } from 'vitest';
import type { ControlInput } from '../../src/contracts/input';
import { FIXED_DT } from '../../src/contracts/math';
import { createMockTrackQuery, type SurfaceType, type TrackQuery } from '../../src/contracts/track';
import {
  RECOVERY_HEIGHT_CLEARANCE_M,
  computeTireForces,
  computeTrackRecoveryPose,
  createVehicleSimulator,
  evaluateAssists,
} from '../../src/physics';
import { createGpCircuit01 } from '../../src/track';

function makeInput(overrides: Partial<ControlInput> = {}): ControlInput {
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
    ...overrides,
  };
}

function makeOpenAsphaltTrack(): TrackQuery {
  const base = createMockTrackQuery();
  return {
    ...base,
    sampleSurface(position) {
      const s = base.sampleSurface(position);
      return {
        ...s,
        surface: 'asphalt',
        gripMultiplier: 1.0,
        rollingResistance: 0.015,
        height: 0,
      };
    },
    queryBarrier() {
      return {
        hit: false,
        penetration: 0,
        normal: { x: 0, y: 0, z: 0 },
        contactPoint: { x: 0, y: 0, z: 0 },
        side: 'none',
      };
    },
  };
}

function assertFiniteState(state: ReturnType<ReturnType<typeof createVehicleSimulator>['getState']>): void {
  expect(Number.isFinite(state.position.x)).toBe(true);
  expect(Number.isFinite(state.position.y)).toBe(true);
  expect(Number.isFinite(state.position.z)).toBe(true);
  expect(Number.isFinite(state.velocity.x)).toBe(true);
  expect(Number.isFinite(state.velocity.z)).toBe(true);
  expect(Number.isFinite(state.yaw)).toBe(true);
  expect(Number.isFinite(state.yawRate)).toBe(true);
  expect(Number.isFinite(state.speedMs)).toBe(true);
  expect(Number.isFinite(state.rpm)).toBe(true);
  expect(Number.isFinite(state.pitchRad)).toBe(true);
  expect(Number.isFinite(state.rollRad)).toBe(true);
}

describe('Vehicle Physics Module', () => {
  it('accelerates monotonically 0 -> 100 km/h with auto upshift and zero NaN', () => {
    const sim = createVehicleSimulator();
    const track = createMockTrackQuery();
    sim.reset(track.definition.spawnPose.position, track.definition.spawnPose.yaw);

    const targetSpeedMs = 100 / 3.6; // 27.78 m/s
    let prevSpeed = -1;
    let maxGearSeen = 1;
    let reachedTarget = false;

    for (let step = 0; step < 120 * 8; step++) {
      const state = sim.step(makeInput({ throttle: 1 }), track, FIXED_DT);
      assertFiniteState(state);

      // Speed should be non-decreasing (allowing tiny 1e-4 tolerance during gear shift)
      expect(state.speedMs).toBeGreaterThanOrEqual(prevSpeed - 1e-3);
      prevSpeed = state.speedMs;
      maxGearSeen = Math.max(maxGearSeen, state.gear);

      if (state.speedMs >= targetSpeedMs) {
        reachedTarget = true;
        break;
      }
    }

    expect(reachedTarget).toBe(true);
    expect(maxGearSeen).toBeGreaterThanOrEqual(2);
  });

  it('maintains ABS-regulated braking stability at high speed', () => {
    const sim = createVehicleSimulator();
    const track = createMockTrackQuery();
    sim.reset(track.definition.spawnPose.position, track.definition.spawnPose.yaw);

    // Accelerate up to ~40 m/s (~144 km/h)
    for (let i = 0; i < 120 * 6; i++) {
      const s = sim.step(makeInput({ throttle: 1 }), track, FIXED_DT);
      if (s.speedMs >= 40) break;
    }

    const preBrakeState = sim.getState();
    expect(preBrakeState.speedMs).toBeGreaterThan(35);

    // Full emergency braking with ABS enabled
    let sawAbsActive = false;
    let maxAbsYawRate = 0;
    for (let i = 0; i < 120 * 5; i++) {
      const s = sim.step(makeInput({ brake: 1 }), track, FIXED_DT);
      assertFiniteState(s);
      if (
        s.wheels.FL.absActive ||
        s.wheels.FR.absActive ||
        s.wheels.RL.absActive ||
        s.wheels.RR.absActive
      ) {
        sawAbsActive = true;
      }
      maxAbsYawRate = Math.max(maxAbsYawRate, Math.abs(s.yawRate));
      if (s.speedMs < 0.5) break;
    }

    const finalState = sim.getState();
    expect(sawAbsActive).toBe(true);
    expect(finalState.speedMs).toBeLessThan(1.0);
    // Car remains stable and straight under ABS braking
    expect(maxAbsYawRate).toBeLessThan(0.1);
  });

  it('enforces grip and rolling drag hierarchy across asphalt > grass > gravel', () => {
    const asphaltForces = computeTireForces({
      loadN: 3000,
      slipRatio: 0.12,
      slipAngleRad: 0.08,
      gripMultiplier: 1.0,
      rollingResistance: 0.015,
      forwardSpeedMs: 20,
    });
    const grassForces = computeTireForces({
      loadN: 3000,
      slipRatio: 0.12,
      slipAngleRad: 0.08,
      gripMultiplier: 0.55,
      rollingResistance: 0.08,
      forwardSpeedMs: 20,
    });
    const gravelForces = computeTireForces({
      loadN: 3000,
      slipRatio: 0.12,
      slipAngleRad: 0.08,
      gripMultiplier: 0.42,
      rollingResistance: 0.14,
      forwardSpeedMs: 20,
    });

    // Grip hierarchy: asphalt > grass > gravel
    expect(asphaltForces.longitudinalN).toBeGreaterThan(grassForces.longitudinalN);
    expect(grassForces.longitudinalN).toBeGreaterThan(gravelForces.longitudinalN);
    expect(Math.abs(asphaltForces.lateralN)).toBeGreaterThan(Math.abs(grassForces.lateralN));
    expect(Math.abs(grassForces.lateralN)).toBeGreaterThan(Math.abs(gravelForces.lateralN));

    // Rolling drag magnitude hierarchy: gravel > grass > asphalt
    expect(Math.abs(gravelForces.rollingResistanceN)).toBeGreaterThan(
      Math.abs(grassForces.rollingResistanceN),
    );
    expect(Math.abs(grassForces.rollingResistanceN)).toBeGreaterThan(
      Math.abs(asphaltForces.rollingResistanceN),
    );

    // Full-vehicle acceleration test on asphalt vs grass vs gravel
    const makeSurfaceTrack = (surface: SurfaceType, grip: number, rolling: number): TrackQuery => {
      const base = createMockTrackQuery();
      return {
        ...base,
        sampleSurface(position) {
          const s = base.sampleSurface(position);
          return {
            ...s,
            surface,
            gripMultiplier: grip,
            rollingResistance: rolling,
          };
        },
      };
    };

    const runAccel = (track: TrackQuery): number => {
      const sim = createVehicleSimulator();
      sim.reset({ x: 0, y: 0, z: 0 }, 0);
      for (let i = 0; i < 120 * 2; i++) {
        sim.step(makeInput({ throttle: 1 }), track, FIXED_DT);
      }
      return sim.getState().speedMs;
    };

    const vAsphalt = runAccel(makeSurfaceTrack('asphalt', 1.0, 0.015));
    const vGrass = runAccel(makeSurfaceTrack('grass', 0.55, 0.08));
    const vGravel = runAccel(makeSurfaceTrack('gravel', 0.42, 0.14));

    expect(vAsphalt).toBeGreaterThan(vGrass);
    expect(vGrass).toBeGreaterThan(vGravel);
  });

  it('handles barrier sliding collision with deceleration and no tunneling or velocity blow-up', () => {
    const sim = createVehicleSimulator();
    const track = createMockTrackQuery();
    // Barrier in mock track is at |d| + radius = 10 => |x| = 10 - 1.05 = 8.95
    // Start at x = -6.0 angled toward the right-side barrier (yaw = -0.45, facing +Z and -X)
    sim.reset({ x: -6.0, y: 0, z: 0 }, -0.45);

    let maxSpeedBeforeHit = 0;
    let hitDetected = false;
    let speedAfterHit = 0;

    for (let i = 0; i < 120 * 3; i++) {
      // Accelerate for first 1.0s then coast into the barrier so impact deceleration is clearly observable
      const throttle = i < 120 ? 1.0 : 0;
      const s = sim.step(makeInput({ throttle }), track, FIXED_DT);
      assertFiniteState(s);

      // Must never tunnel past the barrier wall at x = -10
      expect(s.position.x).toBeGreaterThan(-10.0);

      if (!hitDetected) {
        maxSpeedBeforeHit = Math.max(maxSpeedBeforeHit, s.speedMs);
        if (s.position.x <= -8.85) {
          hitDetected = true;
        }
      } else {
        speedAfterHit = s.speedMs;
        // No velocity blow-up after impact
        expect(s.speedMs).toBeLessThan(maxSpeedBeforeHit);
      }
    }

    expect(hitDetected).toBe(true);
    expect(Number.isFinite(speedAfterHit)).toBe(true);
    expect(speedAfterHit).toBeLessThan(maxSpeedBeforeHit);
  });

  it('pulls velocity vector inward toward apex on drift and keeps tap drift in safe stage', () => {
    const track = makeOpenAsphaltTrack();

    // Baseline normal grip right steer turn over 1.0s
    const simGrip = createVehicleSimulator();
    simGrip.reset({ x: 0, y: 0, z: 0 }, 0);
    for (let i = 0; i < 120 * 3; i++) {
      simGrip.step(makeInput({ throttle: 1 }), track, FIXED_DT);
    }
    for (let i = 0; i < 120; i++) {
      simGrip.step(makeInput({ throttle: 0.9, steer: 0.65 }), track, FIXED_DT);
    }
    const gripVel = simGrip.getState().velocity;
    const gripVelYaw = Math.atan2(gripVel.x, gripVel.z);

    // Tap-handbrake right drift (release handbrake after 0.12s, maintain steer + throttle)
    const simDrift = createVehicleSimulator();
    simDrift.reset({ x: 0, y: 0, z: 0 }, 0);
    for (let i = 0; i < 120 * 3; i++) {
      simDrift.step(makeInput({ throttle: 1 }), track, FIXED_DT);
    }
    const preDriftSpeed = simDrift.getState().speedMs;
    expect(preDriftSpeed).toBeGreaterThan(15);

    let sawSafeStage = false;
    for (let i = 0; i < 120; i++) {
      const s = simDrift.step(
        makeInput({ throttle: 0.9, steer: 0.5, handbrake: i < 14 ? 1 : 0 }),
        track,
        FIXED_DT,
      );
      assertFiniteState(s);
      if (s.driftStage === 'safe') sawSafeStage = true;
    }

    const postDrift = simDrift.getState();
    const driftVelYaw = Math.atan2(postDrift.velocity.x, postDrift.velocity.z);

    // Right drift turns velocity vector strongly toward -X (more negative yaw than normal grip)
    expect(sawSafeStage).toBe(true);
    expect(postDrift.driftDir).toBe(1);
    expect(postDrift.driftState).toBe('drifting');
    expect(postDrift.driftStage).toBe('safe');
    expect(driftVelYaw).toBeLessThan(gripVelYaw);
    expect(postDrift.speedMs).toBeGreaterThan(preDriftSpeed * 0.8);
  });

  it('progresses through safe, high_risk, and out_of_control stages and recovers cleanly on counter-steer', () => {
    const track = makeOpenAsphaltTrack();

    const sim = createVehicleSimulator();
    sim.reset({ x: 0, y: 0, z: 0 }, 0);
    for (let i = 0; i < 120 * 3; i++) {
      sim.step(makeInput({ throttle: 1 }), track, FIXED_DT);
    }

    // Hold handbrake + right steer for 1.8s -> escalate safe -> high_risk -> out_of_control
    let sawSafe = false;
    let sawHighRisk = false;
    let sawOutOfControl = false;
    let safeSpeed = 0;
    let oocSpeed = 0;

    for (let i = 0; i < 216; i++) {
      const s = sim.step(
        makeInput({ throttle: 0.85, steer: 0.8, handbrake: 1.0 }),
        track,
        FIXED_DT,
      );
      assertFiniteState(s);
      if (s.driftStage === 'safe') {
        sawSafe = true;
        safeSpeed = s.speedMs;
      } else if (s.driftStage === 'high_risk') {
        sawHighRisk = true;
      } else if (s.driftStage === 'out_of_control') {
        sawOutOfControl = true;
        oocSpeed = s.speedMs;
      }
    }

    expect(sawSafe).toBe(true);
    expect(sawHighRisk).toBe(true);
    expect(sawOutOfControl).toBe(true);
    expect(oocSpeed).toBeLessThan(safeSpeed);

    // Release handbrake and counter-steer left (-0.8) -> pull angle down cleanly out of drift
    let sawRecovering = false;
    let returnedToIdle = false;
    let maxExitCounterYaw = 0;

    for (let i = 0; i < 240; i++) {
      const curr = sim.getState();
      const counter = curr.driftState === 'initiating' || curr.driftState === 'drifting' ? -0.8 : 0;
      const s = sim.step(
        makeInput({ throttle: 0.75, steer: counter }),
        track,
        FIXED_DT,
      );
      assertFiniteState(s);
      if (s.driftState === 'recovering') sawRecovering = true;
      if (sawRecovering && s.driftState === 'idle') returnedToIdle = true;
      if (s.driftState === 'recovering' && (s.driftAngleRad ?? 0) > 0) {
        maxExitCounterYaw = Math.max(maxExitCounterYaw, Math.abs(s.driftAngleRad ?? 0));
      }
    }

    const end = sim.getState();
    expect(sawRecovering).toBe(true);
    expect(returnedToIdle).toBe(true);
    expect(end.driftState).toBe('idle');
    expect(end.driftStage).toBe('none');
    expect(end.driftAngleDeg ?? 0).toBeLessThan(1);
    expect(maxExitCounterYaw).toBeLessThan(0.18);
  });

  it('bypasses TC throttle cut when driftActive is true', () => {
    const baseInput = {
      throttle: 1.0,
      brake: 0,
      assists: { abs: true, tc: true },
      slipRatios: { FL: 0, FR: 0, RL: 0.4, RR: 0.4 },
      speedMs: 22,
    };

    const normalOut = evaluateAssists(baseInput);
    expect(normalOut.appliedThrottle).toBeLessThan(1.0);
    expect(normalOut.tcActive.RL).toBe(true);
    expect(normalOut.tcActive.RR).toBe(true);

    const driftOut = evaluateAssists({ ...baseInput, driftActive: true });
    expect(driftOut.appliedThrottle).toBe(1.0);
    expect(driftOut.tcActive.RL).toBe(false);
    expect(driftOut.tcActive.RR).toBe(false);

    // Full simulator check: TC remains enabled in state, yet does not cut throttle during active drift
    const track = makeOpenAsphaltTrack();
    const sim = createVehicleSimulator();
    sim.reset({ x: 0, y: 0, z: 0 }, 0);
    for (let i = 0; i < 120 * 2.5; i++) {
      sim.step(makeInput({ throttle: 1 }), track, FIXED_DT);
    }
    let sawDriftWithFullThrottle = false;
    for (let i = 0; i < 45; i++) {
      const s = sim.step(
        makeInput({ throttle: 1.0, steer: -0.8, handbrake: i < 20 ? 1.0 : 0 }),
        track,
        FIXED_DT,
      );
      if (s.driftState === 'initiating' || s.driftState === 'drifting') {
        sawDriftWithFullThrottle = true;
        expect(s.assists.tc).toBe(true);
        expect(s.throttle).toBeGreaterThan(0.5);
        expect(s.wheels.RL.tcActive).toBe(false);
        expect(s.wheels.RR.tcActive).toBe(false);
      }
    }
    expect(sawDriftWithFullThrottle).toBe(true);
  });

  it('recovers off-track spinning car to centerline, clears velocities/drift, sets gear 1, and prevents forward shortcuts', () => {
    const track = createGpCircuit01();
    const sim = createVehicleSimulator();
    sim.reset(track.definition.spawnPose.position, track.definition.spawnPose.yaw);

    // Toggle ABS off to confirm recovery preserves user assist settings
    sim.step(makeInput({ toggleAbs: true, throttle: 1 }), track, FIXED_DT);

    // Accelerate down main straight
    for (let i = 0; i < 120 * 3.5; i++) {
      sim.step(makeInput({ throttle: 1 }), track, FIXED_DT);
    }
    const preOffTrackS = sim.getState().s;
    expect(preOffTrackS).toBeGreaterThan(25);

    // Initiate drift and veer off track so speed, yawRate, driftState, and off-track d are active
    for (let i = 0; i < 120 * 1.4; i++) {
      sim.step(makeInput({ throttle: 0.9, steer: -0.9, handbrake: i < 25 ? 1 : 0 }), track, FIXED_DT);
    }
    const spinning = sim.getState();
    expect(spinning.speedMs).toBeGreaterThan(5);
    expect(Math.abs(spinning.d)).toBeGreaterThan(0.5);

    const pose = sim.recoverToTrack(track);
    const recovered = sim.getState();
    const centerline = track.sampleCenterline(pose.s);
    const expectedYaw = Math.atan2(centerline.tangent.x, centerline.tangent.z);

    expect(recovered.position.x).toBeCloseTo(centerline.position.x, 4);
    expect(recovered.position.y).toBeCloseTo(centerline.position.y + RECOVERY_HEIGHT_CLEARANCE_M, 5);
    expect(recovered.position.z).toBeCloseTo(centerline.position.z, 4);
    expect(recovered.yaw).toBeCloseTo(expectedYaw, 4);
    expect(recovered.d).toBeCloseTo(0, 4);
    expect(recovered.onTrack).toBe(true);
    expect(recovered.speedMs).toBe(0);
    expect(recovered.velocity.x).toBe(0);
    expect(recovered.velocity.z).toBe(0);
    expect(recovered.yawRate).toBe(0);
    expect(recovered.driftState).toBe('idle');
    expect(recovered.driftAngleRad).toBe(0);
    expect(recovered.driftIntensity).toBe(0);
    expect(recovered.pitchRad).toBe(0);
    expect(recovered.rollRad).toBe(0);
    expect(recovered.gear).toBe(1);
    expect(recovered.rpm).toBe(sim.config.idleRpm);
    expect(recovered.assists.abs).toBe(false);

    // Anti-shortcut math check: moving forward off-track must clamp back to referenceS, moving backward uses nearest s
    const mockTrack = createMockTrackQuery();
    const forwardCut = computeTrackRecoveryPose({ x: -14, y: 0, z: 320 }, 200, mockTrack);
    expect(forwardCut.s).toBeCloseTo(200, 4);
    expect(forwardCut.position.z).toBeCloseTo(200, 4);

    const backwardSlip = computeTrackRecoveryPose({ x: -14, y: 0, z: 160 }, 200, mockTrack);
    expect(backwardSlip.s).toBeCloseTo(160, 4);
    expect(backwardSlip.position.z).toBeCloseTo(160, 4);
  });
});
