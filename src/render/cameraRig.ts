import * as THREE from 'three';
import {
  clamp,
  forwardFromYaw,
  normalizeAngle,
  rightFromYaw,
  type CameraMode,
  type VehicleState,
} from '../contracts/index';

const MIN_ORBIT_PITCH = THREE.MathUtils.degToRad(6);
const MAX_ORBIT_PITCH = THREE.MathUtils.degToRad(55);
const DEFAULT_ORBIT_PITCH = THREE.MathUtils.degToRad(15);
const ORBIT_MAX_SPEED_MS = 25 / 3.6;
const FIXED_ORBIT_RADIUS_M = 5.45;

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
  private shakeTime = 0;
  private lastMode: CameraMode = 'chase';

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
  ): void {
    if (!this.initialized) {
      this.reset(vehicle);
    }
    if (mode !== this.lastMode) {
      this.resetOrbit();
      this.lastMode = mode;
    }

    const safeDt = clamp(dt, 1 / 240, 0.05);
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
    const aeroVibAmp = Math.max(0, speedRatio - 0.45) * 0.011;
    const totalShake = kerbAmp + gravelAmp + aeroVibAmp;

    const modeShakeScale = mode === 'chase' ? 1.0 : 0.65;
    const shakeY =
      (Math.sin(this.shakeTime * 54.0) * 0.6 + Math.cos(this.shakeTime * 87.0) * 0.4) *
      totalShake *
      modeShakeScale;
    const shakeX =
      (Math.cos(this.shakeTime * 43.0) * 0.55 + Math.sin(this.shakeTime * 69.0) * 0.45) *
      totalShake *
      0.7 *
      modeShakeScale;

    if (mode === 'chase') {
      // Blend trailing chase heading toward velocity vector during drifts while framing rear quarter
      const driftIntensity = clamp(vehicle.driftIntensity ?? 0, 0, 1);
      const driftAngle = clamp(vehicle.driftAngleRad ?? 0, -0.8, 0.8);
      let targetHeading = vehicle.yaw;
      if (vehicle.speedMs > 2.0 && driftIntensity > 0.001) {
        const velYaw = Math.atan2(vehicle.velocity.x, vehicle.velocity.z);
        const angleDiff = normalizeAngle(velYaw - vehicle.yaw);
        targetHeading = normalizeAngle(vehicle.yaw + angleDiff * (driftIntensity * 0.72));
      }
      const headingAlpha = 1 - Math.exp(-8.5 * safeDt);
      this.chaseHeading = normalizeAngle(
        this.chaseHeading + normalizeAngle(targetHeading - this.chaseHeading) * headingAlpha,
      );

      const chaseFwd = forwardFromYaw(this.chaseHeading);
      const chaseRight = rightFromYaw(this.chaseHeading);

      // Smooth corner look-ahead: yawRate < 0 (right turn) or steer > 0 shifts look target right
      const targetLookSide = clamp((-vehicle.yawRate * 0.85 + vehicle.steer * 0.65) * speedShakeGain, -1.55, 1.55);
      const sideAlpha = 1 - Math.exp(-6.5 * safeDt);
      this.lookAheadSide += (targetLookSide - this.lookAheadSide) * sideAlpha;

      const driftLateralLag = driftAngle * driftIntensity * 0.6;
      const dist = 5.45 + speedRatio * 0.75 + driftIntensity * 0.25;
      const height = 2.02 + speedRatio * 0.22;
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

      const targetFov = 58 + speedRatio * 14;
      if (Math.abs(camera.fov - targetFov) > 0.05) {
        camera.fov = targetFov;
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
