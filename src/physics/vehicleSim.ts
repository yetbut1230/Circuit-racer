import type { ControlInput } from '../contracts/input';
import {
  FIXED_DT,
  clamp,
  forwardFromYaw,
  normalizeAngle,
  rightFromYaw,
  wrapArcLength,
  type Vec3,
} from '../contracts/math';
import type { SurfaceSample, TrackQuery } from '../contracts/track';
import type {
  DriftDirection,
  DriftStage,
  DriftState,
  TrackRecoveryPose,
  VehicleAssists,
  VehicleConfig,
  VehicleSimulator,
  VehicleState,
  WheelId,
  WheelState,
} from '../contracts/vehicle';
import { evaluateAssists } from './assists';
import { DEFAULT_CAR_CONFIG } from './defaultCarConfig';
import {
  DRIFT_ANGLE_THRESHOLDS_DEG,
  DRIFT_CONTROL_RATES,
  GRIP_STABILITY_TUNING,
  classifyDriftStage,
  computeDriftInwardTurnRate,
  computeDriftSpeedPenalty,
} from './driftModel';
import { stepDrivetrain, type DrivetrainState } from './drivetrain';
import { computeTireForces } from './tireModel';

const GRAVITY = 9.81;
const AIR_DENSITY = 1.225;
const WHEEL_INERTIA = 1.2;
const MIN_SLIP_SPEED_MS = 2.0;
const CAR_COLLISION_RADIUS_M = 1.05;
const HANDBRAKE_STATIC_BRAKE_DRAG = 0.72;
const DEG_TO_RAD = Math.PI / 180;

export const RECOVERY_HEIGHT_CLEARANCE_M = 0.05;

export function computeTrackRecoveryPose(
  position: Vec3,
  referenceS: number | null,
  track: TrackQuery,
): TrackRecoveryPose {
  const totalLength = track.definition.totalLength;
  let targetS: number;

  if (referenceS !== null && Number.isFinite(referenceS)) {
    const wrappedRefS = wrapArcLength(referenceS, totalLength);
    const nearest = track.worldToFrenet(position);
    const wrappedNearestS = wrapArcLength(nearest.s, totalLength);

    let ds = wrappedNearestS - wrappedRefS;
    if (ds < -totalLength / 2) ds += totalLength;
    if (ds > totalLength / 2) ds -= totalLength;
    targetS = ds > 0 ? wrappedRefS : wrappedNearestS;
  } else {
    targetS = wrapArcLength(track.worldToFrenet(position).s, totalLength);
  }

  const sample = track.sampleCenterline(targetS);
  const yaw = Math.atan2(sample.tangent.x, sample.tangent.z);
  return {
    position: {
      x: sample.position.x,
      y: sample.position.y + RECOVERY_HEIGHT_CLEARANCE_M,
      z: sample.position.z,
    },
    yaw,
    s: sample.s,
  };
}

export interface VisualAttitude {
  pitchRad: number;
  rollRad: number;
}

export interface PhysicsVehicleState extends VehicleState {
  pitchRad: number;
  rollRad: number;
}

interface WheelLocalOffset {
  id: WheelId;
  fwdOffset: number;
  rightOffset: number;
  isFront: boolean;
  isLeft: boolean;
}

function createInitialWheel(id: WheelId, loadN: number): WheelState {
  return {
    id,
    loadN,
    slipRatio: 0,
    slipAngleRad: 0,
    angularVelocityRadS: 0,
    steerAngleRad: 0,
    surface: 'asphalt',
    grounded: true,
    absActive: false,
    tcActive: false,
  };
}

export class VehicleSimulatorImpl implements VehicleSimulator {
  readonly config: VehicleConfig;

  private position: Vec3 = { x: 0, y: 0, z: 0 };
  private velocity: Vec3 = { x: 0, y: 0, z: 0 };
  private yaw = 0;
  private yawRate = 0;
  private steerSmoothed = 0;
  private appliedThrottle = 0;
  private appliedBrake = 0;
  private appliedHandbrake = 0;
  private assists: VehicleAssists = { abs: true, tc: true };
  private drivetrain: DrivetrainState;
  private wheels: Record<WheelId, WheelState>;
  private s = 0;
  private d = 0;
  private onTrack = true;
  private lastOnTrackS: number | null = null;
  private hasTrackedS = false;

  private axBody = 0;
  private ayBody = 0;
  private pitchRad = 0;
  private rollRad = 0;

  // Simcade 3-stage inward-pull drift state machine
  private driftState: DriftState = 'idle';
  private driftDir: DriftDirection = 0;
  private driftAngleDeg = 0;
  private driftAngleTargetDeg = 0;
  private driftStage: DriftStage = 'none';
  private driftAngleRad = 0;
  private driftIntensity = 0;
  private driftEntryElapsedS = 0;
  private naturalSlipTimerS = 0;

  // Edge-trigger state for discrete buttons
  private prevToggleAbs = false;
  private prevToggleTc = false;
  private prevShiftUp = false;
  private prevShiftDown = false;

  // Pre-allocated scratch buffers for zero-GC 120Hz stepping
  private readonly wheelOffsets: readonly WheelLocalOffset[];
  private readonly wheelLoads: Record<WheelId, number> = { FL: 0, FR: 0, RL: 0, RR: 0 };
  private readonly wheelSurfaces: Record<WheelId, SurfaceSample | null> = {
    FL: null,
    FR: null,
    RL: null,
    RR: null,
  };
  private readonly scratchWorldPos: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly assistInput = {
    throttle: 0,
    brake: 0,
    assists: this.assists,
    slipRatios: { FL: 0, FR: 0, RL: 0, RR: 0 },
    speedMs: 0,
    driftActive: false,
  };
  private readonly drivetrainInput = {
    throttle: 0,
    brake: 0,
    wheelAngularVelocityAvg: 0,
    forwardSpeedMs: 0,
    shiftUp: false,
    shiftDown: false,
    dt: 0,
  };
  private readonly tireInput = {
    loadN: 0,
    slipRatio: 0,
    slipAngleRad: 0,
    gripMultiplier: 1,
    rollingResistance: 0.015,
    forwardSpeedMs: 0,
  };

  constructor(config: Partial<VehicleConfig> = {}) {
    this.config = { ...DEFAULT_CAR_CONFIG, ...config };
    const lf = this.config.wheelbaseM * (1 - this.config.frontWeightBias);
    const lr = this.config.wheelbaseM * this.config.frontWeightBias;
    const halfTrack = this.config.trackWidthM * 0.5;
    this.wheelOffsets = [
      { id: 'FL', fwdOffset: lf, rightOffset: -halfTrack, isFront: true, isLeft: true },
      { id: 'FR', fwdOffset: lf, rightOffset: halfTrack, isFront: true, isLeft: false },
      { id: 'RL', fwdOffset: -lr, rightOffset: -halfTrack, isFront: false, isLeft: true },
      { id: 'RR', fwdOffset: -lr, rightOffset: halfTrack, isFront: false, isLeft: false },
    ];
    this.drivetrain = {
      gear: 1,
      rpm: this.config.idleRpm,
      shiftCooldownS: 0,
    };
    const totalWeight = this.config.massKg * GRAVITY;
    const frontWheelLoad = (totalWeight * this.config.frontWeightBias) * 0.5;
    const rearWheelLoad = (totalWeight * (1 - this.config.frontWeightBias)) * 0.5;
    this.wheels = {
      FL: createInitialWheel('FL', frontWheelLoad),
      FR: createInitialWheel('FR', frontWheelLoad),
      RL: createInitialWheel('RL', rearWheelLoad),
      RR: createInitialWheel('RR', rearWheelLoad),
    };
  }

  getVisualAttitude(): VisualAttitude {
    return {
      pitchRad: this.pitchRad,
      rollRad: this.rollRad,
    };
  }

  getState(): PhysicsVehicleState {
    const speedMs = Math.hypot(this.velocity.x, this.velocity.z);
    return {
      position: { ...this.position },
      velocity: { ...this.velocity },
      yaw: this.yaw,
      yawRate: this.yawRate,
      speedMs,
      steer: this.steerSmoothed,
      throttle: this.appliedThrottle,
      brake: this.appliedBrake,
      handbrake: this.appliedHandbrake,
      gear: this.drivetrain.gear,
      rpm: this.drivetrain.rpm,
      assists: { ...this.assists },
      wheels: {
        FL: { ...this.wheels.FL },
        FR: { ...this.wheels.FR },
        RL: { ...this.wheels.RL },
        RR: { ...this.wheels.RR },
      },
      s: this.s,
      d: this.d,
      onTrack: this.onTrack,
      driftState: this.driftState,
      driftDir: this.driftDir,
      driftAngleDeg: this.driftAngleDeg,
      driftStage: this.driftStage,
      driftAngleRad: this.driftAngleRad,
      driftIntensity: this.driftIntensity,
      pitchRad: this.pitchRad,
      rollRad: this.rollRad,
    };
  }

  reset(position: Vec3, yaw: number): void {
    this.position = { ...position };
    this.velocity = { x: 0, y: 0, z: 0 };
    this.yaw = normalizeAngle(yaw);
    this.yawRate = 0;
    this.steerSmoothed = 0;
    this.appliedThrottle = 0;
    this.appliedBrake = 0;
    this.appliedHandbrake = 0;
    this.axBody = 0;
    this.ayBody = 0;
    this.pitchRad = 0;
    this.rollRad = 0;
    this.s = 0;
    this.d = 0;
    this.onTrack = true;
    this.lastOnTrackS = null;
    this.hasTrackedS = false;
    this.driftState = 'idle';
    this.driftDir = 0;
    this.driftAngleDeg = 0;
    this.driftAngleTargetDeg = 0;
    this.driftStage = 'none';
    this.driftAngleRad = 0;
    this.driftIntensity = 0;
    this.driftEntryElapsedS = 0;
    this.naturalSlipTimerS = 0;
    this.drivetrain = {
      gear: 1,
      rpm: this.config.idleRpm,
      shiftCooldownS: 0,
    };
    const totalWeight = this.config.massKg * GRAVITY;
    const frontWheelLoad = (totalWeight * this.config.frontWeightBias) * 0.5;
    const rearWheelLoad = (totalWeight * (1 - this.config.frontWeightBias)) * 0.5;
    this.wheels = {
      FL: createInitialWheel('FL', frontWheelLoad),
      FR: createInitialWheel('FR', frontWheelLoad),
      RL: createInitialWheel('RL', rearWheelLoad),
      RR: createInitialWheel('RR', rearWheelLoad),
    };
  }

  recoverToTrack(track: TrackQuery): TrackRecoveryPose {
    const referenceS = !this.hasTrackedS
      ? null
      : this.onTrack
        ? this.s
        : (this.lastOnTrackS ?? this.s);
    const pose = computeTrackRecoveryPose(this.position, referenceS, track);
    this.reset(pose.position, pose.yaw);
    this.s = pose.s;
    this.d = 0;
    this.onTrack = true;
    this.lastOnTrackS = pose.s;
    this.hasTrackedS = true;
    return pose;
  }

  step(input: ControlInput, track: TrackQuery, dt: number): PhysicsVehicleState {
    if (dt <= 0) {
      return this.getState();
    }

    // Handle edge-triggered toggles once per external step call
    if (input.toggleAbs && !this.prevToggleAbs) {
      this.assists.abs = !this.assists.abs;
    }
    if (input.toggleTc && !this.prevToggleTc) {
      this.assists.tc = !this.assists.tc;
    }
    const shiftUpEdge = input.shiftUp && !this.prevShiftUp;
    const shiftDownEdge = input.shiftDown && !this.prevShiftDown;

    this.prevToggleAbs = input.toggleAbs;
    this.prevToggleTc = input.toggleTc;
    this.prevShiftUp = input.shiftUp;
    this.prevShiftDown = input.shiftDown;

    // Sub-step at FIXED_DT (120 Hz) for numerical stability
    const subSteps = Math.max(1, Math.min(8, Math.ceil(dt / (FIXED_DT * 1.25))));
    const subDt = dt / subSteps;

    for (let i = 0; i < subSteps; i++) {
      this.stepSingle(
        input,
        track,
        subDt,
        i === 0 ? shiftUpEdge : false,
        i === 0 ? shiftDownEdge : false,
      );
    }

    return this.getState();
  }

  private stepSingle(
    input: ControlInput,
    track: TrackQuery,
    dt: number,
    shiftUp: boolean,
    shiftDown: boolean,
  ): void {
    const cfg = this.config;
    const rawThrottle = clamp(input.throttle, 0, 1);
    const rawBrake = clamp(input.brake, 0, 1);
    const rawHandbrake = clamp(input.handbrake ?? 0, 0, 1);
    const rawSteer = clamp(input.steer, -1, 1);

    const fwd = forwardFromYaw(this.yaw);
    const right = rightFromYaw(this.yaw);

    const vFwd = this.velocity.x * fwd.x + this.velocity.z * fwd.z;
    const vRight = this.velocity.x * right.x + this.velocity.z * right.z;
    const speedMs = Math.hypot(this.velocity.x, this.velocity.z);

    // Body slip angle (vRight > 0 during left drift where nose points left of velocity)
    const slipAngleBody = speedMs > 0.5 ? Math.atan2(vRight, Math.max(4, vFwd)) : 0;
    const absSlipAngle = Math.abs(slipAngleBody);

    // Smooth steering input actuator
    const steerRate = 1 - Math.exp(-14 * dt);
    this.steerSmoothed += (rawSteer - this.steerSmoothed) * steerRate;

    // 3-stage inward-pull drift state machine: idle -> initiating -> drifting -> recovering -> idle
    const absSlipDeg = absSlipAngle * (180 / Math.PI);
    const handbrakeHeld = rawHandbrake >= DRIFT_CONTROL_RATES.HANDBRAKE_THRESHOLD;
    const manualEntryTriggered =
      vFwd > 6 &&
      speedMs >= DRIFT_CONTROL_RATES.ENTRY_MIN_SPEED_MS &&
      Math.abs(rawSteer) >= DRIFT_CONTROL_RATES.ENTRY_MIN_STEER &&
      handbrakeHeld;

    let naturalEntryTriggered = false;
    if (this.driftState === 'idle') {
      const extremeOverlimit =
        vFwd > 6 &&
        speedMs >= GRIP_STABILITY_TUNING.NATURAL_ENTRY_MIN_SPEED_MS &&
        Math.abs(rawSteer) >= GRIP_STABILITY_TUNING.NATURAL_ENTRY_MIN_STEER &&
        (rawBrake >= GRIP_STABILITY_TUNING.NATURAL_ENTRY_MIN_BRAKE ||
          absSlipDeg >= GRIP_STABILITY_TUNING.NATURAL_ENTRY_MIN_SLIP_DEG);
      this.naturalSlipTimerS = extremeOverlimit
        ? this.naturalSlipTimerS + dt
        : Math.max(0, this.naturalSlipTimerS - dt * 2.5);
      naturalEntryTriggered = this.naturalSlipTimerS >= GRIP_STABILITY_TUNING.NATURAL_ENTRY_HOLD_S;
    } else {
      this.naturalSlipTimerS = 0;
    }

    if (this.driftState === 'idle' || this.driftState === 'recovering') {
      if (manualEntryTriggered || naturalEntryTriggered) {
        const wasIdle = this.driftState === 'idle';
        this.driftState = 'initiating';
        this.driftDir = rawSteer > 0 ? 1 : -1;
        this.driftEntryElapsedS = 0;
        this.naturalSlipTimerS = 0;
        if (wasIdle) {
          this.driftAngleDeg = clamp(
            absSlipDeg,
            0,
            DRIFT_ANGLE_THRESHOLDS_DEG.INITIAL_TAP_ANGLE_DEG,
          );
        }
        this.driftAngleTargetDeg = Math.max(
          this.driftAngleDeg,
          DRIFT_ANGLE_THRESHOLDS_DEG.INITIAL_TAP_ANGLE_DEG,
        );
      } else if (this.driftState === 'recovering') {
        this.driftAngleDeg *= Math.exp(-dt / DRIFT_CONTROL_RATES.RECOVER_STRAIGHTEN_TAU_S);
        this.driftAngleTargetDeg = this.driftAngleDeg;
        this.driftStage = 'none';
        this.driftIntensity = clamp(
          this.driftAngleDeg / DRIFT_ANGLE_THRESHOLDS_DEG.OUT_OF_CONTROL_MIN_DEG,
          0,
          1,
        );
        if (this.driftAngleDeg < 0.8 && absSlipAngle < 0.05 && Math.abs(this.yawRate) < 0.35) {
          this.driftState = 'idle';
          this.driftDir = 0;
          this.driftAngleDeg = 0;
          this.driftAngleTargetDeg = 0;
          this.driftStage = 'none';
          this.driftIntensity = 0;
        }
      }
    }

    let steerControl = 0;
    let entryEaseOut = 1;
    if ((this.driftState === 'initiating' || this.driftState === 'drifting') && this.driftDir !== 0) {
      this.driftEntryElapsedS += dt;
      const entryProgress = clamp(
        this.driftEntryElapsedS / DRIFT_CONTROL_RATES.ENTRY_TRANSITION_DURATION_S,
        0,
        1,
      );
      entryEaseOut = 1 - (1 - entryProgress) ** 3;

      steerControl = clamp(
        (rawSteer * this.driftDir) / DRIFT_CONTROL_RATES.STEER_AUTHORITY_NORM,
        -1,
        1,
      );

      if (handbrakeHeld) {
        this.driftAngleTargetDeg +=
          DRIFT_CONTROL_RATES.HANDBRAKE_HOLD_ANGLE_RATE_DEG_S * rawHandbrake * dt;
        if (steerControl > 0) {
          this.driftAngleTargetDeg +=
            DRIFT_CONTROL_RATES.HANDBRAKE_WITH_STEER_BONUS_DEG_S * steerControl * dt;
        } else if (steerControl < 0) {
          this.driftAngleTargetDeg +=
            DRIFT_CONTROL_RATES.COUNTER_STEER_ANGLE_RATE_DEG_S * steerControl * dt;
        }
      } else if (steerControl > 0.08) {
        this.driftAngleTargetDeg +=
          DRIFT_CONTROL_RATES.SAME_STEER_ANGLE_RATE_DEG_S * steerControl * dt;
      } else if (steerControl < -0.08) {
        this.driftAngleTargetDeg +=
          DRIFT_CONTROL_RATES.COUNTER_STEER_ANGLE_RATE_DEG_S * steerControl * dt;
      } else {
        this.driftAngleTargetDeg -= DRIFT_CONTROL_RATES.NATURAL_RETURN_RATE_DEG_S * dt;
      }

      this.driftAngleTargetDeg = clamp(
        this.driftAngleTargetDeg,
        0,
        DRIFT_ANGLE_THRESHOLDS_DEG.MAX_ANGLE_DEG,
      );

      const angleAlpha = 1 - Math.exp(-dt / DRIFT_CONTROL_RATES.ANGLE_SMOOTH_TAU_S);
      this.driftAngleDeg += (this.driftAngleTargetDeg - this.driftAngleDeg) * angleAlpha;

      if (
        this.driftState === 'initiating' &&
        this.driftAngleDeg >= DRIFT_ANGLE_THRESHOLDS_DEG.SAFE_MIN_DEG
      ) {
        this.driftState = 'drifting';
      }

      const shouldExitToRecover =
        speedMs < DRIFT_CONTROL_RATES.EXIT_MIN_SPEED_MS ||
        (!handbrakeHeld &&
          this.driftAngleTargetDeg < DRIFT_ANGLE_THRESHOLDS_DEG.EXIT_THRESHOLD_DEG &&
          this.driftAngleDeg < DRIFT_ANGLE_THRESHOLDS_DEG.EXIT_THRESHOLD_DEG + 1.0);

      if (shouldExitToRecover) {
        this.driftState = 'recovering';
        this.driftStage = 'none';
      }
    }

    const driftActive = this.driftState === 'initiating' || this.driftState === 'drifting';
    this.assistInput.throttle = rawThrottle;
    this.assistInput.brake = rawBrake;
    this.assistInput.assists = this.assists;
    this.assistInput.slipRatios.FL = this.wheels.FL.slipRatio;
    this.assistInput.slipRatios.FR = this.wheels.FR.slipRatio;
    this.assistInput.slipRatios.RL = this.wheels.RL.slipRatio;
    this.assistInput.slipRatios.RR = this.wheels.RR.slipRatio;
    this.assistInput.speedMs = speedMs;
    this.assistInput.driftActive = driftActive;
    const assistOut = evaluateAssists(this.assistInput);

    this.appliedBrake = rawBrake;
    this.appliedHandbrake = rawHandbrake;

    const wheelOffsets = this.wheelOffsets;

    const aeroDynamicPressure = 0.5 * AIR_DENSITY * speedMs * speedMs;
    const aeroDownforceN = aeroDynamicPressure * cfg.downforceCoefficientArea;
    const aeroDragN = aeroDynamicPressure * cfg.dragCoefficientArea;
    const totalStaticN = cfg.massKg * GRAVITY;

    const frontStaticN = totalStaticN * cfg.frontWeightBias + aeroDownforceN * 0.42;
    const rearStaticN = totalStaticN * (1 - cfg.frontWeightBias) + aeroDownforceN * 0.58;
    const longTransferN = (cfg.massKg * this.axBody * cfg.cgHeightM) / cfg.wheelbaseM;
    const latTransferN = (cfg.massKg * this.ayBody * cfg.cgHeightM) / cfg.trackWidthM;
    const frontAxleLoadN = Math.max(200, frontStaticN - longTransferN);
    const rearAxleLoadN = Math.max(200, rearStaticN + longTransferN);

    const loads = this.wheelLoads;
    loads.FL = Math.max(100, frontAxleLoadN * 0.5 + latTransferN * 0.48);
    loads.FR = Math.max(100, frontAxleLoadN * 0.5 - latTransferN * 0.48);
    loads.RL = Math.max(100, rearAxleLoadN * 0.5 + latTransferN * 0.52);
    loads.RR = Math.max(100, rearAxleLoadN * 0.5 - latTransferN * 0.52);

    const isAwd = cfg.drivetrainLayout === 'awd';
    const frontSplit = isAwd ? clamp(cfg.frontTorqueSplit ?? 0.34, 0, 0.5) : 0;

    if (driftActive && this.driftDir !== 0) {
      const { dragRateS, throttleScale } = computeDriftSpeedPenalty(
        this.driftAngleDeg,
        rawHandbrake,
      );
      const driftThrottle = assistOut.appliedThrottle * throttleScale;
      this.appliedThrottle = driftThrottle;

      const frontOmegaAvg =
        0.5 * (this.wheels.FL.angularVelocityRadS + this.wheels.FR.angularVelocityRadS);
      const rearOmegaAvg =
        0.5 * (this.wheels.RL.angularVelocityRadS + this.wheels.RR.angularVelocityRadS);
      const drivenOmegaAvg = isAwd
        ? frontSplit * frontOmegaAvg + (1 - frontSplit) * rearOmegaAvg
        : rearOmegaAvg;
      this.drivetrainInput.throttle = driftThrottle;
      this.drivetrainInput.brake = rawBrake;
      this.drivetrainInput.wheelAngularVelocityAvg = drivenOmegaAvg;
      this.drivetrainInput.forwardSpeedMs = Math.max(0, vFwd);
      this.drivetrainInput.shiftUp = shiftUp;
      this.drivetrainInput.shiftDown = shiftDown;
      this.drivetrainInput.dt = dt;
      const dtOut = stepDrivetrain(this.drivetrain, this.drivetrainInput, cfg);
      this.drivetrain.gear = dtOut.gear;
      this.drivetrain.rpm = dtOut.rpm;
      this.drivetrain.shiftCooldownS = dtOut.shiftCooldownS;

      let onTrackWheels = 0;
      let avgHeight = 0;
      let avgSurfaceGrip = 0;
      let avgRollingRes = 0;

      for (let i = 0; i < wheelOffsets.length; i++) {
        const w = wheelOffsets[i];
        this.scratchWorldPos.x = this.position.x + fwd.x * w.fwdOffset + right.x * w.rightOffset;
        this.scratchWorldPos.y = this.position.y;
        this.scratchWorldPos.z = this.position.z + fwd.z * w.fwdOffset + right.z * w.rightOffset;
        const surface = track.sampleSurface(this.scratchWorldPos);
        this.wheelSurfaces[w.id] = surface;
        avgHeight += surface.height * 0.25;
        avgSurfaceGrip += surface.gripMultiplier * 0.25;
        avgRollingRes += surface.rollingResistance * 0.25;
        if (surface.surface === 'asphalt' || surface.surface === 'kerb') {
          onTrackWheels += 1;
        }
      }

      const velYaw = speedMs > 0.5 ? Math.atan2(this.velocity.x, this.velocity.z) : this.yaw;
      const inwardTurnRate = computeDriftInwardTurnRate(
        this.driftAngleDeg,
        speedMs,
        steerControl,
        avgSurfaceGrip,
        entryEaseOut,
      );
      const nextVelYaw = normalizeAngle(velYaw - this.driftDir * inwardTurnRate * dt);

      const rawDriveAccel = dtOut.driveTorqueNm / cfg.wheelRadiusM / cfg.massKg;
      const maxTractionAccel = (isAwd ? 12.8 : 11.5) * avgSurfaceGrip;
      const driveAccel = clamp(rawDriveAccel, -maxTractionAccel, maxTractionAccel);
      const brakeDecel = rawBrake * 15.5 * avgSurfaceGrip;
      const aeroAndRollDecel = (aeroDragN + avgRollingRes * totalStaticN) / cfg.massKg;
      const penaltyDecel = speedMs * dragRateS;
      const netLongAccel = driveAccel - brakeDecel - aeroAndRollDecel - penaltyDecel;
      const nextSpeed = Math.max(0, speedMs + netLongAccel * dt);

      this.velocity.x = Math.sin(nextVelYaw) * nextSpeed;
      this.velocity.z = Math.cos(nextVelYaw) * nextSpeed;
      this.position.x += this.velocity.x * dt;
      this.position.z += this.velocity.z * dt;
      this.position.y = avgHeight;

      const prevYaw = this.yaw;
      const driftRad = this.driftAngleDeg * DEG_TO_RAD;
      this.yaw = normalizeAngle(nextVelYaw - this.driftDir * driftRad);
      this.yawRate = clamp(normalizeAngle(this.yaw - prevYaw) / dt, -3.5, 3.5);
      this.driftAngleRad = -this.driftDir * driftRad;
      this.driftStage = classifyDriftStage(true, this.driftAngleDeg);
      this.driftIntensity = clamp(
        this.driftAngleDeg / DRIFT_ANGLE_THRESHOLDS_DEG.OUT_OF_CONTROL_MIN_DEG,
        0,
        1,
      );

      this.axBody = netLongAccel;
      this.ayBody = this.driftDir * inwardTurnRate * nextSpeed;

      const wheelVisualSteer = this.steerSmoothed * cfg.maxSteerRad;
      const rearSpinBoost = 1 + 0.16 * this.driftIntensity * clamp(rawThrottle, 0, 1);
      for (let i = 0; i < wheelOffsets.length; i++) {
        const w = wheelOffsets[i];
        const ws = this.wheels[w.id];
        const surface = this.wheelSurfaces[w.id]!;
        const rearSlip = clamp(
          0.14 + this.driftIntensity * 0.28 + driftThrottle * 0.14,
          0,
          0.68,
        );
        ws.loadN = loads[w.id];
        ws.slipRatio = w.isFront ? (isAwd ? rearSlip * 0.32 : -rawBrake * 0.08) : rearSlip;
        ws.slipAngleRad = this.driftAngleRad;
        ws.angularVelocityRadS =
          (nextSpeed / cfg.wheelRadiusM) * (w.isFront ? 1.0 : rearSpinBoost);
        ws.steerAngleRad = w.isFront ? wheelVisualSteer : 0;
        ws.surface = surface.surface;
        ws.grounded = true;
        ws.absActive = false;
        ws.tcActive = false;
      }

      const barrierHit = this.resolveBarrierCollision(track);
      if (barrierHit) {
        this.driftAngleTargetDeg *= 0.72;
      }

      this.updateTrackProgress(track, onTrackWheels);
      this.updateVisualAttitude(this.axBody, this.ayBody, dt);
      return;
    }

    // Normal grip & smooth exit-recovery branch
    this.driftAngleRad = slipAngleBody;
    this.driftStage = 'none';
    if (this.driftState === 'idle') {
      this.driftIntensity = 0;
    }

    const speedSteerScale = 1 / (1 + (speedMs / 32) ** 2 * 0.55);
    const frontSteerAngle = this.steerSmoothed * cfg.maxSteerRad * speedSteerScale;

    this.appliedThrottle = assistOut.appliedThrottle;

    // Step drivetrain (RWD or AWD split)
    const frontOmegaAvg =
      0.5 * (this.wheels.FL.angularVelocityRadS + this.wheels.FR.angularVelocityRadS);
    const rearOmegaAvg =
      0.5 * (this.wheels.RL.angularVelocityRadS + this.wheels.RR.angularVelocityRadS);
    const drivenOmegaAvg = isAwd
      ? frontSplit * frontOmegaAvg + (1 - frontSplit) * rearOmegaAvg
      : rearOmegaAvg;
    this.drivetrainInput.throttle = assistOut.appliedThrottle;
    this.drivetrainInput.brake = rawBrake;
    this.drivetrainInput.wheelAngularVelocityAvg = drivenOmegaAvg;
    this.drivetrainInput.forwardSpeedMs = vFwd;
    this.drivetrainInput.shiftUp = shiftUp;
    this.drivetrainInput.shiftDown = shiftDown;
    this.drivetrainInput.dt = dt;
    const dtOut = stepDrivetrain(this.drivetrain, this.drivetrainInput, cfg);
    this.drivetrain.gear = dtOut.gear;
    this.drivetrain.rpm = dtOut.rpm;
    this.drivetrain.shiftCooldownS = dtOut.shiftCooldownS;

    let totalForceFwd = 0;
    let totalForceRight = 0;
    let totalYawTorque = 0;
    let onTrackWheels = 0;
    let avgHeight = 0;

    for (let i = 0; i < wheelOffsets.length; i++) {
      const w = wheelOffsets[i];
      const wheelState = this.wheels[w.id];
      this.scratchWorldPos.x = this.position.x + fwd.x * w.fwdOffset + right.x * w.rightOffset;
      this.scratchWorldPos.y = this.position.y;
      this.scratchWorldPos.z = this.position.z + fwd.z * w.fwdOffset + right.z * w.rightOffset;

      const surface: SurfaceSample = track.sampleSurface(this.scratchWorldPos);
      avgHeight += surface.height * 0.25;
      if (surface.surface === 'asphalt' || surface.surface === 'kerb') {
        onTrackWheels += 1;
      }

      const steerAngle = w.isFront ? frontSteerAngle : 0;
      const cosS = Math.cos(steerAngle);
      const sinS = Math.sin(steerAngle);

      const vWheelFwd = vFwd + this.yawRate * w.rightOffset;
      const vWheelRight = vRight - this.yawRate * w.fwdOffset;

      const vLocalFwd = vWheelFwd * cosS + vWheelRight * sinS;
      const vLocalRight = -vWheelFwd * sinS + vWheelRight * cosS;

      const denom = Math.max(Math.abs(vLocalFwd), MIN_SLIP_SPEED_MS);
      const slipRatio = (wheelState.angularVelocityRadS * cfg.wheelRadiusM - vLocalFwd) / denom;
      const slipAngleRad = Math.atan2(vLocalRight, denom);

      const wheelGrip = !w.isFront
        ? surface.gripMultiplier *
          GRIP_STABILITY_TUNING.NORMAL_REAR_GRIP_MULTIPLIER *
          (cfg.rearGripBonus ?? 1.0)
        : surface.gripMultiplier;

      this.tireInput.loadN = loads[w.id];
      this.tireInput.slipRatio = slipRatio;
      this.tireInput.slipAngleRad = slipAngleRad;
      this.tireInput.gripMultiplier = wheelGrip;
      this.tireInput.rollingResistance = surface.rollingResistance;
      this.tireInput.forwardSpeedMs = vLocalFwd;
      const tireForces = computeTireForces(this.tireInput);

      const driveTorque = w.isFront
        ? dtOut.driveTorqueNm * (frontSplit * 0.5)
        : dtOut.driveTorqueNm * ((1 - frontSplit) * 0.5);
      const brakeBias = w.isFront ? 0.62 : 0.38;
      const handbrakeDragFactor =
        !w.isFront && rawHandbrake > 0 && this.driftState === 'idle'
          ? HANDBRAKE_STATIC_BRAKE_DRAG
          : 0;
      const handbrakeMax = !w.isFront ? cfg.maxBrakeTorqueNm * handbrakeDragFactor * rawHandbrake : 0;
      const brakeMax =
        cfg.maxBrakeTorqueNm * brakeBias * rawBrake * assistOut.wheelBrakeScales[w.id] +
        handbrakeMax;
      const brakeTorque = brakeMax * Math.tanh(wheelState.angularVelocityRadS / 1.5);

      const netWheelTorque = driveTorque - brakeTorque - tireForces.longitudinalN * cfg.wheelRadiusM;
      const tireStiffness = 12 * 1.5 * loads[w.id] * wheelGrip;
      const implicitDamping = (tireStiffness * cfg.wheelRadiusM * cfg.wheelRadiusM) / denom;
      const newOmega =
        wheelState.angularVelocityRadS + (dt * netWheelTorque) / (WHEEL_INERTIA + dt * implicitDamping);

      const wheelLongTotal = tireForces.longitudinalN + tireForces.rollingResistanceN;
      const fChassisFwd = wheelLongTotal * cosS - tireForces.lateralN * sinS;
      const fChassisRight = wheelLongTotal * sinS + tireForces.lateralN * cosS;

      totalForceFwd += fChassisFwd;
      totalForceRight += fChassisRight;
      totalYawTorque += w.rightOffset * fChassisFwd - w.fwdOffset * fChassisRight;

      wheelState.loadN = loads[w.id];
      wheelState.slipRatio = slipRatio;
      wheelState.slipAngleRad = slipAngleRad;
      wheelState.angularVelocityRadS = newOmega;
      wheelState.steerAngleRad = steerAngle;
      wheelState.surface = surface.surface;
      wheelState.grounded = true;
      wheelState.absActive = assistOut.absActive[w.id];
      wheelState.tcActive = assistOut.tcActive[w.id];
    }

    if (speedMs > 1e-4) {
      totalForceFwd -= aeroDragN * (vFwd / speedMs);
      totalForceRight -= aeroDragN * (vRight / speedMs);
    }

    const ax = totalForceFwd / cfg.massKg;
    const ay = totalForceRight / cfg.massKg;
    this.axBody = ax;
    this.ayBody = ay;

    const worldAx = fwd.x * ax + right.x * ay;
    const worldAz = fwd.z * ax + right.z * ay;

    this.velocity.x += worldAx * dt;
    this.velocity.z += worldAz * dt;

    // Gentle lateral-slip bleed while exiting drift so exit acceleration stays planted
    if (this.driftState === 'recovering' && speedMs > 1.0) {
      const currRight = this.velocity.x * right.x + this.velocity.z * right.z;
      const bleed = currRight * (1 - Math.exp(-9 * dt));
      this.velocity.x -= right.x * bleed;
      this.velocity.z -= right.z * bleed;
    }

    if (speedMs < 0.08 && rawBrake > 0.2 && rawThrottle < 0.05) {
      this.velocity.x = 0;
      this.velocity.z = 0;
    }

    this.position.x += this.velocity.x * dt;
    this.position.z += this.velocity.z * dt;
    this.position.y = avgHeight;

    const yawInertia =
      cfg.massKg *
      (cfg.wheelbaseM ** 2 + cfg.trackWidthM ** 2) *
      0.22 *
      (cfg.yawInertiaScale ?? 1.0);
    const normalYawDampTorque =
      -this.yawRate *
      GRIP_STABILITY_TUNING.NORMAL_YAW_DAMPING_S *
      clamp(speedMs / 10, 0.25, 1) *
      yawInertia;
    this.yawRate += ((totalYawTorque + normalYawDampTorque) / yawInertia) * dt;
    if (speedMs < 0.5) {
      this.yawRate *= Math.exp(-8 * dt);
    }
    if (this.driftState === 'recovering') {
      this.yawRate *= Math.exp(-5 * dt);
    }
    this.yaw = normalizeAngle(this.yaw + this.yawRate * dt);

    this.resolveBarrierCollision(track);
    this.updateTrackProgress(track, onTrackWheels);
    this.updateVisualAttitude(ax, ay, dt);
  }

  private resolveBarrierCollision(track: TrackQuery): boolean {
    const barrier = track.queryBarrier(this.position, CAR_COLLISION_RADIUS_M);
    if (!barrier.hit || barrier.penetration <= 0) {
      return false;
    }

    this.position.x += barrier.normal.x * barrier.penetration;
    this.position.z += barrier.normal.z * barrier.penetration;

    const vn = this.velocity.x * barrier.normal.x + this.velocity.z * barrier.normal.z;
    if (vn < 0) {
      const restitution = 0.15;
      const impulseN = -(1 + restitution) * vn;
      this.velocity.x += barrier.normal.x * impulseN;
      this.velocity.z += barrier.normal.z * impulseN;

      const proj = this.velocity.x * barrier.normal.x + this.velocity.z * barrier.normal.z;
      const vtx = this.velocity.x - barrier.normal.x * proj;
      const vtz = this.velocity.z - barrier.normal.z * proj;
      const tangentialRetention = 0.88;
      this.velocity.x = barrier.normal.x * proj + vtx * tangentialRetention;
      this.velocity.z = barrier.normal.z * proj + vtz * tangentialRetention;
      this.yawRate *= 0.6;
    }
    return true;
  }

  private updateTrackProgress(track: TrackQuery, onTrackWheels: number): void {
    const frenet = track.worldToFrenet(this.position);
    this.s = frenet.s;
    this.d = frenet.d;
    this.onTrack = onTrackWheels >= 2;
    this.hasTrackedS = true;
    if (this.onTrack) {
      this.lastOnTrackS = this.s;
    }
  }

  private updateVisualAttitude(ax: number, ay: number, dt: number): void {
    const targetPitch = clamp(-ax * 0.0045, -0.06, 0.06);
    const targetRoll = clamp(ay * 0.006, -0.08, 0.08);
    const attitudeAlpha = 1 - Math.exp(-10 * dt);
    this.pitchRad += (targetPitch - this.pitchRad) * attitudeAlpha;
    this.rollRad += (targetRoll - this.rollRad) * attitudeAlpha;
  }
}

export function createVehicleSimulator(config?: Partial<VehicleConfig>): VehicleSimulatorImpl {
  return new VehicleSimulatorImpl(config);
}
