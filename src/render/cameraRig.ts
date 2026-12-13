import * as THREE from 'three';
import {
  clamp,
  forwardFromYaw,
  normalizeAngle,
  rightFromYaw,
  type CameraMode,
  type GameMode,
  type VehicleState,
} from '../contracts/index';

const MIN_ORBIT_PITCH = THREE.MathUtils.degToRad(6);
const MAX_ORBIT_PITCH = THREE.MathUtils.degToRad(55);
const DEFAULT_ORBIT_PITCH = THREE.MathUtils.degToRad(15);
const ORBIT_MAX_SPEED_MS = 25 / 3.6;
const FIXED_ORBIT_RADIUS_M = 5.45;

const GARAGE_MIN_PITCH = THREE.MathUtils.degToRad(6);
const GARAGE_MAX_PITCH = THREE.MathUtils.degToRad(52);
const GARAGE_DEFAULT_PITCH = THREE.MathUtils.degToRad(16);
const GARAGE_MIN_RADIUS = 3.2;
const GARAGE_MAX_RADIUS = 8.2;
const GARAGE_DEFAULT_RADIUS = 5.1;
const GARAGE_AUTO_ORBIT_DELAY_S = 3.0;
const GARAGE_AUTO_ORBIT_SPEED = 0.22;

const MENU_ORBIT_RADIUS = 5.65;
const MENU_ORBIT_PITCH = THREE.MathUtils.degToRad(13);
const MENU_ORBIT_SPEED = 0.14;

const RESULTS_ORBIT_RADIUS = 5.35;
const RESULTS_ORBIT_PITCH = THREE.MathUtils.degToRad(14);
const RESULTS_ORBIT_SPEED = 0.2;

export class CameraRig {
  private readonly currentPos = new THREE.Vector3(0, 3, -6);
  private readonly currentLook = new THREE.Vector3(0, 0.8, 4);
  private readonly targetPos = new THREE.Vector3();
  private readonly targetLook = new THREE.Vector3();
  private readonly orbitPos = new THREE.Vector3();
  private readonly orbitLook = new THREE.Vector3();
  private initialized = false;
  private lookAheadSide = 0;
  private chaseHeading = 0;
  private currentFov = 58;
  private driftSwingYaw = 0;
  private shakeTime = 0;
  private lastMode: CameraMode = 'chase';
  private lastGameMode: GameMode = 'menu';

  private menuYaw = 0.62;
  private resultsYaw = 0.55;
  private garageYaw = 0.72;
  private garagePitch = GARAGE_DEFAULT_PITCH;
  private garageRadius = GARAGE_DEFAULT_RADIUS;
  private garageDragging = false;
  private garageIdleS = 0;

  private orbitActive = false;
  private orbitDragging = false;
  private orbitYaw = 0;
  private orbitPitch = DEFAULT_ORBIT_PITCH;
  private orbitBlend = 0;

  public beginOrbit(): void {
    if (!this.orbitActive) {
      this.orbitActive = true;
      this.orbitYaw = 0;
      this.orbitPitch = DEFAULT_ORBIT_PITCH;
      this.orbitBlend = 1;
    }
    this.orbitDragging = true;
  }

  public dragOrbit(deltaX: number, deltaY: number): void {
    if (!this.orbitActive) {
      this.beginOrbit();
    }
    this.orbitYaw -= deltaX * 0.0065;
    this.orbitPitch = clamp(this.orbitPitch + deltaY * 0.0052, MIN_ORBIT_PITCH, MAX_ORBIT_PITCH);
    this.orbitBlend = 1;
  }

  public endOrbit(): void {
    this.orbitDragging = false;
  }

  public resetOrbit(): void {
    this.orbitActive = false;
    this.orbitDragging = false;
    this.orbitYaw = 0;
    this.orbitPitch = DEFAULT_ORBIT_PITCH;
    this.orbitBlend = 0;
  }

  public beginGarageOrbit(): void {
    this.garageDragging = true;
    this.garageIdleS = 0;
  }

  public dragGarageOrbit(deltaX: number, deltaY: number): void {
    this.garageYaw -= deltaX * 0.0072;
    this.garagePitch = clamp(this.garagePitch + deltaY * 0.0056, GARAGE_MIN_PITCH, GARAGE_MAX_PITCH);
    this.garageIdleS = 0;
  }

  public endGarageOrbit(): void {
    this.garageDragging = false;
  }

  public zoomGarage(deltaRadius: number): void {
    this.garageRadius = clamp(this.garageRadius + deltaRadius, GARAGE_MIN_RADIUS, GARAGE_MAX_RADIUS);
    this.garageIdleS = 0;
  }

  public resetGarageView(): void {
    this.garageYaw = 0.72;
    this.garagePitch = GARAGE_DEFAULT_PITCH;
    this.garageRadius = GARAGE_DEFAULT_RADIUS;
    this.garageDragging = false;
    this.garageIdleS = 0;
  }

  public reset(vehicle: VehicleState): void {
    const fwd = forwardFromYaw(vehicle.yaw);
    this.currentPos.set(
      vehicle.position.x - fwd.x * 5.6,
      vehicle.position.y + 2.05,
      vehicle.position.z - fwd.z * 5.6,
    );
    this.currentLook.set(
      vehicle.position.x + fwd.x * 8.5,
      vehicle.position.y + 0.88,
      vehicle.position.z + fwd.z * 8.5,
    );
    this.lookAheadSide = 0;
    this.chaseHeading = vehicle.yaw;
    this.currentFov = 58;
    this.driftSwingYaw = 0;
    this.shakeTime = 0;
    this.resetOrbit();
    this.initialized = true;
  }

  public update(
    camera: THREE.PerspectiveCamera,
    vehicle: VehicleState,
    mode: CameraMode,
    dt: number,
    orbitLocked = false,
    gameMode: GameMode = 'racing',
    cameraShakeEnabled = true,
  ): void {
    const safeDt = clamp(dt, 1 / 240, 0.05);

    if (gameMode !== this.lastGameMode) {
      if (gameMode === 'racing') {
        this.reset(vehicle);
      } else if (gameMode === 'garage') {
        this.garageDragging = false;
        this.garageIdleS = 0;
      } else if (gameMode === 'results') {
        this.resultsYaw = 0.55;
        this.resetOrbit();
      }
      this.lastGameMode = gameMode;
    }

    if (gameMode === 'menu') {
      this.menuYaw += MENU_ORBIT_SPEED * safeDt;
      const theta = vehicle.yaw + this.menuYaw;
      const horiz = MENU_ORBIT_RADIUS * Math.cos(MENU_ORBIT_PITCH);
      const sideRight = rightFromYaw(theta);
      // Offset look slightly left so the car frames gracefully to the right of the left-side menu column
      this.targetPos.set(
        vehicle.position.x - Math.sin(theta) * horiz - sideRight.x * 0.95,
        vehicle.position.y + 0.65 + Math.sin(MENU_ORBIT_PITCH) * MENU_ORBIT_RADIUS,
        vehicle.position.z - Math.cos(theta) * horiz - sideRight.z * 0.95,
      );
      this.targetLook.set(
        vehicle.position.x - sideRight.x * 0.95,
        vehicle.position.y + 0.62,
        vehicle.position.z - sideRight.z * 0.95,
      );
      if (!this.initialized) {
        this.currentPos.copy(this.targetPos);
        this.currentLook.copy(this.targetLook);
        this.initialized = true;
      } else {
        const alpha = 1 - Math.exp(-6.5 * safeDt);
        this.currentPos.lerp(this.targetPos, alpha);
        this.currentLook.lerp(this.targetLook, alpha);
      }
      camera.position.copy(this.currentPos);
      camera.lookAt(this.currentLook);
      if (Math.abs(camera.fov - 48) > 0.05) {
        camera.fov = 48;
        camera.updateProjectionMatrix();
      }
      return;
    }

    if (gameMode === 'garage') {
      if (!this.garageDragging) {
        this.garageIdleS += safeDt;
        if (this.garageIdleS >= GARAGE_AUTO_ORBIT_DELAY_S) {
          const ramp = clamp((this.garageIdleS - GARAGE_AUTO_ORBIT_DELAY_S) / 1.5, 0, 1);
          this.garageYaw += GARAGE_AUTO_ORBIT_SPEED * ramp * safeDt;
        }
      }

      const theta = vehicle.yaw + this.garageYaw;
      const horiz = this.garageRadius * Math.cos(this.garagePitch);
      this.targetPos.set(
        vehicle.position.x - Math.sin(theta) * horiz,
        Math.max(
          vehicle.position.y + 0.32,
          vehicle.position.y + 0.68 + Math.sin(this.garagePitch) * this.garageRadius,
        ),
        vehicle.position.z - Math.cos(theta) * horiz,
      );
      this.targetLook.set(vehicle.position.x, vehicle.position.y + 0.68, vehicle.position.z);

      const damp = 1 - Math.exp(-(this.garageDragging ? 24.0 : 8.5) * safeDt);
      if (!this.initialized) {
        this.currentPos.copy(this.targetPos);
        this.currentLook.copy(this.targetLook);
        this.initialized = true;
      } else {
        this.currentPos.lerp(this.targetPos, damp);
        this.currentLook.lerp(this.targetLook, damp);
      }
      camera.position.copy(this.currentPos);
      camera.lookAt(this.currentLook);
      if (Math.abs(camera.fov - 45) > 0.05) {
        camera.fov = 45;
        camera.updateProjectionMatrix();
      }
      return;
    }

    if (gameMode === 'results') {
      this.resultsYaw += RESULTS_ORBIT_SPEED * safeDt;
      const theta = vehicle.yaw + this.resultsYaw;
      const horiz = RESULTS_ORBIT_RADIUS * Math.cos(RESULTS_ORBIT_PITCH);
      const sideRight = rightFromYaw(theta);
      this.targetPos.set(
        vehicle.position.x - Math.sin(theta) * horiz - sideRight.x * 0.75,
        vehicle.position.y + 0.68 + Math.sin(RESULTS_ORBIT_PITCH) * RESULTS_ORBIT_RADIUS,
        vehicle.position.z - Math.cos(theta) * horiz - sideRight.z * 0.75,
      );
      this.targetLook.set(
        vehicle.position.x - sideRight.x * 0.75,
        vehicle.position.y + 0.66,
        vehicle.position.z - sideRight.z * 0.75,
      );
      if (!this.initialized) {
        this.currentPos.copy(this.targetPos);
        this.currentLook.copy(this.targetLook);
        this.initialized = true;
      } else {
        const alpha = 1 - Math.exp(-4.5 * safeDt);
        this.currentPos.lerp(this.targetPos, alpha);
        this.currentLook.lerp(this.targetLook, alpha);
      }
      camera.position.copy(this.currentPos);
      camera.lookAt(this.currentLook);
      if (Math.abs(camera.fov - 46) > 0.05) {
        camera.fov = 46;
        camera.updateProjectionMatrix();
      }
      return;
    }

    if (!this.initialized) {
      this.reset(vehicle);
    }
    if (mode !== this.lastMode) {
      this.resetOrbit();
      this.lastMode = mode;
    }

    const fwd = forwardFromYaw(vehicle.yaw);
    const right = rightFromYaw(vehicle.yaw);
    const speedRatio = clamp(vehicle.speedMs / 75, 0, 1);

    this.shakeTime += safeDt;

    // Surface & high-speed micro-shake
    const { FL, FR, RL, RR } = vehicle.wheels;
    const kerbWheels =
      (FL.surface === 'kerb' ? 1 : 0) +
      (FR.surface === 'kerb' ? 1 : 0) +
      (RL.surface === 'kerb' ? 1 : 0) +
      (RR.surface === 'kerb' ? 1 : 0);
    const gravelWheels =
      (FL.surface === 'gravel' ? 1 : 0) +
      (FR.surface === 'gravel' ? 1 : 0) +
      (RL.surface === 'gravel' ? 1 : 0) +
      (RR.surface === 'gravel' ? 1 : 0);

    const speedShakeGain = clamp(vehicle.speedMs / 18, 0, 1);
    const kerbAmp = (kerbWheels * 0.25) * speedShakeGain * 0.022;
    const gravelAmp = (gravelWheels * 0.25) * speedShakeGain * 0.042;
    const highSpeedVibAmp = clamp((vehicle.speedMs - 33) / 36, 0, 1) * 0.013;
    const totalShake = cameraShakeEnabled ? kerbAmp + gravelAmp + highSpeedVibAmp : 0;

    const modeShakeScale = mode === 'chase' ? 1.0 : 0.65;
    const shakeY =
      totalShake > 0
        ? (Math.sin(this.shakeTime * 54.0) * 0.6 + Math.cos(this.shakeTime * 87.0) * 0.4) *
          totalShake *
          modeShakeScale
        : 0;
    const shakeX =
      totalShake > 0
        ? (Math.cos(this.shakeTime * 43.0) * 0.55 + Math.sin(this.shakeTime * 69.0) * 0.45) *
          totalShake *
          0.7 *
          modeShakeScale
        : 0;

    if (mode === 'chase') {
      // Blend trailing chase heading toward velocity vector during drifts while framing rear quarter
      const driftIntensity = clamp(vehicle.driftIntensity ?? 0, 0, 1);
      const driftAngle = clamp(vehicle.driftAngleRad ?? 0, -0.8, 0.8);
      const driftStage = vehicle.driftStage ?? 'none';
      const isActiveDrift = (driftStage === 'safe' || driftStage === 'high_risk') && vehicle.speedMs > 8;
      let targetHeading = vehicle.yaw;
      let targetDriftSwing = 0;

      if (vehicle.speedMs > 2.0 && driftIntensity > 0.001) {
        const velYaw = Math.atan2(vehicle.velocity.x, vehicle.velocity.z);
        const angleDiff = normalizeAngle(velYaw - vehicle.yaw);
        targetHeading = normalizeAngle(vehicle.yaw + angleDiff * (driftIntensity * 0.68));
        if (isActiveDrift && !this.orbitActive) {
          const swingMag = THREE.MathUtils.degToRad(
            driftStage === 'high_risk'
              ? 6.5 + driftIntensity * 3.2
              : 4.0 + driftIntensity * 2.5,
          );
          const sign =
            Math.abs(angleDiff) > 0.02 ? Math.sign(angleDiff) : (vehicle.driftDir ?? 0);
          targetDriftSwing = sign * swingMag;
        }
      }
      const headingAlpha = 1 - Math.exp(-8.5 * safeDt);
      this.chaseHeading = normalizeAngle(
        this.chaseHeading + normalizeAngle(targetHeading - this.chaseHeading) * headingAlpha,
      );

      const swingRate = targetDriftSwing !== 0 ? 4.8 : 3.6;
      this.driftSwingYaw += (targetDriftSwing - this.driftSwingYaw) * (1 - Math.exp(-swingRate * safeDt));

      const camHeading = normalizeAngle(this.chaseHeading + (this.orbitActive ? 0 : this.driftSwingYaw));
      const chaseFwd = forwardFromYaw(camHeading);
      const chaseRight = rightFromYaw(camHeading);

      // Smooth corner look-ahead: yawRate < 0 (right turn) or steer > 0 shifts look target right
      const targetLookSide = clamp((-vehicle.yawRate * 0.85 + vehicle.steer * 0.65) * speedShakeGain, -1.55, 1.55);
      const sideAlpha = 1 - Math.exp(-6.5 * safeDt);
      this.lookAheadSide += (targetLookSide - this.lookAheadSide) * sideAlpha;

      const driftLateralLag = driftAngle * driftIntensity * 0.55;
      const dist = 5.45 + speedRatio * 0.72 + driftIntensity * 0.25;
      const height = 2.02 + speedRatio * 0.2;
      this.targetPos.set(
        vehicle.position.x - chaseFwd.x * dist + chaseRight.x * (-this.lookAheadSide * 0.22 + driftLateralLag),
        vehicle.position.y + height,
        vehicle.position.z - chaseFwd.z * dist + chaseRight.z * (-this.lookAheadSide * 0.22 + driftLateralLag),
      );
      this.targetLook.set(
        vehicle.position.x + chaseFwd.x * 8.5 + chaseRight.x * this.lookAheadSide,
        vehicle.position.y + 0.88,
        vehicle.position.z + chaseFwd.z * 8.5 + chaseRight.z * this.lookAheadSide,
      );

      if (this.orbitActive) {
        if (orbitLocked || vehicle.speedMs > ORBIT_MAX_SPEED_MS) {
          this.orbitDragging = false;
          this.orbitYaw = normalizeAngle(this.orbitYaw) * Math.exp(-6.0 * safeDt);
          this.orbitPitch += (DEFAULT_ORBIT_PITCH - this.orbitPitch) * (1 - Math.exp(-6.0 * safeDt));
          this.orbitBlend *= Math.exp(-6.0 * safeDt);
          if (Math.abs(this.orbitYaw) < 0.006 && this.orbitBlend < 0.015) {
            this.resetOrbit();
          }
        }

        if (this.orbitActive) {
          const horizDist = FIXED_ORBIT_RADIUS_M * Math.cos(this.orbitPitch);
          const theta = this.chaseHeading + this.orbitYaw;
          this.orbitPos.set(
            vehicle.position.x - Math.sin(theta) * horizDist,
            Math.max(
              vehicle.position.y + 0.35,
              vehicle.position.y + 0.78 + Math.sin(this.orbitPitch) * FIXED_ORBIT_RADIUS_M,
            ),
            vehicle.position.z - Math.cos(theta) * horizDist,
          );
          this.orbitLook.set(vehicle.position.x, vehicle.position.y + 0.78, vehicle.position.z);
          this.targetPos.lerp(this.orbitPos, this.orbitBlend);
          this.targetLook.lerp(this.orbitLook, this.orbitBlend);
        }
      }

      const posAlpha = 1 - Math.exp(-(this.orbitDragging ? 26.0 : 10.5) * safeDt);
      const lookAlpha = 1 - Math.exp(-(this.orbitDragging ? 26.0 : 14.0) * safeDt);
      this.currentPos.lerp(this.targetPos, posAlpha);
      this.currentLook.lerp(this.targetLook, lookAlpha);

      camera.position.set(
        this.currentPos.x + chaseRight.x * shakeX,
        this.currentPos.y + shakeY,
        this.currentPos.z + chaseRight.z * shakeX,
      );
      camera.lookAt(this.currentLook);

      const speedT = clamp((vehicle.speedMs * 3.6) / 280, 0, 1);
      const driveTargetFov = 58 + (73.5 - 58) * Math.pow(speedT, 1.15);
      const targetFov = THREE.MathUtils.lerp(driveTargetFov, 58, this.orbitBlend);
      const fovRate = targetFov < this.currentFov ? 6.8 : 4.6;
      this.currentFov += (targetFov - this.currentFov) * (1 - Math.exp(-fovRate * safeDt));
      if (Math.abs(camera.fov - this.currentFov) > 0.02) {
        camera.fov = this.currentFov;
        camera.updateProjectionMatrix();
      }
      return;
    }

    if (mode === 'tcam') {
      // Calibrated GT3 roof-cam perched just behind roof air scoop looking over the hood
      this.targetPos.set(
        vehicle.position.x - fwd.x * 0.18 + right.x * shakeX,
        vehicle.position.y + 1.32 + shakeY,
        vehicle.position.z - fwd.z * 0.18 + right.z * shakeX,
      );
      this.targetLook.set(
        vehicle.position.x + fwd.x * 20,
        vehicle.position.y + 0.78,
        vehicle.position.z + fwd.z * 20,
      );
      camera.position.copy(this.targetPos);
      camera.lookAt(this.targetLook);
      if (Math.abs(camera.fov - 66) > 0.05) {
        camera.fov = 66;
        camera.updateProjectionMatrix();
      }
      return;
    }

    // 'hood' mode: calibrated sculpted GT3 bonnet cam cleanly ahead of windshield
    this.targetPos.set(
      vehicle.position.x + fwd.x * 1.18 + right.x * shakeX,
      vehicle.position.y + 0.88 + shakeY,
      vehicle.position.z + fwd.z * 1.18 + right.z * shakeX,
    );
    this.targetLook.set(
      vehicle.position.x + fwd.x * 24,
      vehicle.position.y + 0.65,
      vehicle.position.z + fwd.z * 24,
    );
    camera.position.copy(this.targetPos);
    camera.lookAt(this.targetLook);
    if (Math.abs(camera.fov - 64) > 0.05) {
      camera.fov = 64;
      camera.updateProjectionMatrix();
    }
  }
}
