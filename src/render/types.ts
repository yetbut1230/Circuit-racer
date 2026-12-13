import type * as THREE from 'three';
import type { GhostFrame, GraphicsQuality, SurfaceType, VehicleState, WheelId } from '../contracts/index';

export interface TrackVisual {
  readonly group: THREE.Group;
  setCountdownLights(litCount: number): void;
  dispose?(): void;
}

export interface WheelContactSample {
  readonly id: WheelId;
  readonly worldPos: THREE.Vector3;
  readonly surface: SurfaceType;
  readonly slipRatio: number;
  readonly slipAngleRad: number;
  readonly speedMs: number;
}

export interface CarVisualModelSpec {
  id: string;
  modelUrl: string;
  targetLengthM: number;
  visualVariant?: string;
}

export interface CarVisual {
  readonly group: THREE.Group;
  update(
    state: VehicleState,
    dt: number,
    recoveryFlashRemainingS?: number,
  ): readonly WheelContactSample[];
  resetMotion(): void;
  setVisualVariant?(variant: string): void;
  setVehicleModel?(spec: CarVisualModelSpec): void;
  setNightMode?(enabled: boolean): void;
  dispose?(): void;
}

export interface GhostVisual {
  readonly group: THREE.Group;
  update(ghost: GhostFrame | null): void;
}

export interface VfxSystem {
  readonly group: THREE.Group;
  setQuality(quality: GraphicsQuality): void;
  update(contacts: readonly WheelContactSample[], state: VehicleState, dt: number): void;
  clear(): void;
}
