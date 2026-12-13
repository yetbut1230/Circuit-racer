import * as THREE from 'three';
import type { CameraMode, GameMode, RenderFrameState, TrackQuery } from '../contracts/index';
import { isTouchDevice } from '../input/index';
import { AtmosphereManager } from './atmosphereManager';
import { CameraRig } from './cameraRig';
import { buildCarMesh, buildGhostCarMesh } from './carMeshBuilder';
import { buildEnvironmentMesh, disposeEnvironmentMesh } from './environmentBuilder';
import { PostPipeline } from './postPipeline';
import { createDynamicRacingLine, type DynamicRacingLine } from './racingLineBuilder';
import {
  buildTokyoEnvironmentMesh,
  disposeTokyoEnvironmentMesh,
  updateTokyoEnvironmentMesh,
} from './tokyoEnvironmentBuilder';
import { buildTokyoTrackMesh, disposeTokyoTrackMesh } from './tokyoTrackBuilder';
import { buildTrackMesh } from './trackMeshBuilder';
import type { CarVisual, GhostVisual, TrackVisual, VfxSystem } from './types';
import { createVfxSystem } from './vfxSystem';

const ORBIT_LOCK_SPEED_MS = 25 / 3.6;
const ORBIT_SAFE_BUFFER_PX = 24;
const ORBIT_DEADZONE_PX = 14;
const ORBIT_BLOCKED_SELECTOR =
  '.touch-steer-pad, .pedal-btn, .pedal-drift, .hud-action-stack, .hud-action-btn, .hud-modal, .hud-finish-modal, .hud-layout-toolbar';

export class SceneManager {
  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly atmosphere: AtmosphereManager;
  private readonly postPipeline: PostPipeline;
  private environmentGroup!: THREE.Group;
  private trackVisual!: TrackVisual;
  private racingLine!: DynamicRacingLine;
  private currentIsNight = false;
  private readonly carVisual: CarVisual;
  private readonly ghostVisual: GhostVisual;
  private readonly vfxSystem: VfxSystem;
  private readonly cameraRig = new CameraRig();
  private readonly activePointerIds = new Set<number>();
  private readonly garageTouches = new Map<number, { x: number; y: number }>();
  private lastRenderMs = 0;
  private currentCameraMode: CameraMode = 'chase';
  private currentGameMode: GameMode = 'menu';
  private lastPaused = false;
  private orbitLocked = false;
  private orbitPointerId: number | null = null;
  private orbitStartX = 0;
  private orbitStartY = 0;
  private lastOrbitX = 0;
  private lastOrbitY = 0;
  private lastPinchDist = 0;
  private orbitDeadzoneCleared = false;

  private cancelOrbitDrag(): void {
    if (this.orbitPointerId !== null) {
      this.orbitPointerId = null;
      this.orbitDeadzoneCleared = false;
      this.cameraRig.endOrbit();
      this.cameraRig.endGarageOrbit();
    }
  }

  private isPointInOrbitSafeZone(x: number, y: number, pointerType: string): boolean {
    if (pointerType !== 'mouse') {
      const vh = window.innerHeight || this.container.clientHeight || 720;
      if (y < vh * 0.1 || y > vh * 0.72) {
        return false;
      }
    }

    const controls = this.container.querySelectorAll(ORBIT_BLOCKED_SELECTOR);
    for (let i = 0; i < controls.length; i++) {
      const el = controls[i] as HTMLElement;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      if (
        x >= rect.left - ORBIT_SAFE_BUFFER_PX &&
        x <= rect.right + ORBIT_SAFE_BUFFER_PX &&
        y >= rect.top - ORBIT_SAFE_BUFFER_PX &&
        y <= rect.bottom + ORBIT_SAFE_BUFFER_PX
      ) {
        return false;
      }
    }
    return true;
  }

  private readonly onGlobalPointerDown = (e: PointerEvent): void => {
    this.activePointerIds.add(e.pointerId);
    if (this.activePointerIds.size > 1) {
      this.cancelOrbitDrag();
    }
  };

  private readonly onGlobalPointerUp = (e: PointerEvent): void => {
    this.activePointerIds.delete(e.pointerId);
    this.garageTouches.delete(e.pointerId);
    if (this.garageTouches.size < 2) {
      this.lastPinchDist = 0;
    }
    if (e.pointerId === this.orbitPointerId) {
      this.cancelOrbitDrag();
    }
  };

  private getGaragePinchDist(): number {
    const pts = Array.from(this.garageTouches.values());
    if (pts.length < 2) return 0;
    return Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
  }

  private readonly onOrbitPointerDown = (e: PointerEvent): void => {
    const canvas = this.renderer.domElement;
    if (e.target !== canvas) return;

    if (this.currentGameMode === 'garage') {
      if (e.pointerType !== 'mouse') {
        this.garageTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this.garageTouches.size === 2) {
          this.cancelOrbitDrag();
          this.lastPinchDist = this.getGaragePinchDist();
          return;
        }
        if (this.garageTouches.size > 2) return;
      } else if (e.button !== 0 && e.button !== 2) {
        return;
      }

      if (this.orbitPointerId !== null) return;
      this.orbitPointerId = e.pointerId;
      this.lastOrbitX = e.clientX;
      this.lastOrbitY = e.clientY;
      this.orbitDeadzoneCleared = true;
      canvas.setPointerCapture?.(e.pointerId);
      this.cameraRig.beginGarageOrbit();
      return;
    }

    if (
      this.currentGameMode !== 'racing' ||
      this.orbitLocked ||
      this.lastPaused ||
      this.currentCameraMode !== 'chase' ||
      this.activePointerIds.size !== 1 ||
      this.orbitPointerId !== null
    ) {
      return;
    }
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 2) return;
    if (!this.isPointInOrbitSafeZone(e.clientX, e.clientY, e.pointerType)) return;

    this.orbitPointerId = e.pointerId;
    this.orbitStartX = e.clientX;
    this.orbitStartY = e.clientY;
    this.lastOrbitX = e.clientX;
    this.lastOrbitY = e.clientY;
    this.orbitDeadzoneCleared = false;
    canvas.setPointerCapture?.(e.pointerId);
  };

  private readonly onOrbitPointerMove = (e: PointerEvent): void => {
    if (this.currentGameMode === 'garage') {
      if (e.pointerType !== 'mouse' && this.garageTouches.has(e.pointerId)) {
        this.garageTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this.garageTouches.size === 2) {
          const dist = this.getGaragePinchDist();
          if (this.lastPinchDist > 0 && dist > 0) {
            this.cameraRig.zoomGarage(-(dist - this.lastPinchDist) * 0.014);
          }
          this.lastPinchDist = dist;
          return;
        }
      }
      if (e.pointerId !== this.orbitPointerId) return;
      const dx = e.clientX - this.lastOrbitX;
      const dy = e.clientY - this.lastOrbitY;
      this.lastOrbitX = e.clientX;
      this.lastOrbitY = e.clientY;
      this.cameraRig.dragGarageOrbit(dx, dy);
      return;
    }

    if (e.pointerId !== this.orbitPointerId) return;
    if (this.orbitLocked || this.activePointerIds.size !== 1 || this.currentGameMode !== 'racing') {
      this.cancelOrbitDrag();
      return;
    }

    if (!this.orbitDeadzoneCleared) {
      const moved = Math.hypot(e.clientX - this.orbitStartX, e.clientY - this.orbitStartY);
      if (moved <= ORBIT_DEADZONE_PX) return;
      this.orbitDeadzoneCleared = true;
      this.lastOrbitX = e.clientX;
      this.lastOrbitY = e.clientY;
      this.cameraRig.beginOrbit();
      return;
    }

    const dx = e.clientX - this.lastOrbitX;
    const dy = e.clientY - this.lastOrbitY;
    this.lastOrbitX = e.clientX;
    this.lastOrbitY = e.clientY;
    this.cameraRig.dragOrbit(dx, dy);
  };

  private readonly onOrbitPointerUp = (e: PointerEvent): void => {
    this.activePointerIds.delete(e.pointerId);
    this.garageTouches.delete(e.pointerId);
    if (this.garageTouches.size < 2) {
      this.lastPinchDist = 0;
    }
    if (e.pointerId === this.orbitPointerId) {
      this.cancelOrbitDrag();
    }
  };

  private readonly onOrbitDblClick = (e: MouseEvent): void => {
    if (e.target !== this.renderer.domElement) return;
    if (this.currentGameMode === 'garage') {
      this.cameraRig.resetGarageView();
      return;
    }
    if (
      this.currentGameMode !== 'racing' ||
      this.orbitLocked ||
      this.lastPaused ||
      this.currentCameraMode !== 'chase'
    ) {
      return;
    }
    this.cameraRig.resetOrbit();
  };

  private readonly onCanvasWheel = (e: WheelEvent): void => {
    if (this.currentGameMode !== 'garage') return;
    e.preventDefault();
    this.cameraRig.zoomGarage(e.deltaY * 0.0032);
  };

  private readonly onCanvasContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  private readonly onResize = (): void => {
    const parent = this.renderer.domElement.parentElement;
    const width = parent ? parent.clientWidth : window.innerWidth;
    const height = parent ? parent.clientHeight : window.innerHeight;
    if (width <= 0 || height <= 0) return;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.postPipeline.resize(width, height);
  };

  constructor(container: HTMLElement, track: TrackQuery) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = isTouchDevice() ? THREE.BasicShadowMap : THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    const domStyle = this.renderer.domElement.style as CSSStyleDeclaration & {
      webkitTouchCallout?: string;
      webkitUserSelect?: string;
    };
    domStyle.display = 'block';
    domStyle.width = '100%';
    domStyle.height = '100%';
    domStyle.touchAction = 'none';
    domStyle.userSelect = 'none';
    domStyle.webkitUserSelect = 'none';
    domStyle.webkitTouchCallout = 'none';
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();

    const width = container.clientWidth || window.innerWidth || 1280;
    const height = container.clientHeight || window.innerHeight || 720;
    this.camera = new THREE.PerspectiveCamera(60, width / height, 0.2, 1600);

    this.atmosphere = new AtmosphereManager(this.scene, this.renderer);
    this.postPipeline = new PostPipeline(this.renderer, this.scene, this.camera, width, height);

    this.carVisual = buildCarMesh();
    this.scene.add(this.carVisual.group);

    this.ghostVisual = buildGhostCarMesh();
    this.scene.add(this.ghostVisual.group);

    this.vfxSystem = createVfxSystem();
    this.scene.add(this.vfxSystem.group);

    this.mountTrack(track);

    const canvas = this.renderer.domElement;
    canvas.addEventListener('pointerdown', this.onOrbitPointerDown);
    canvas.addEventListener('pointermove', this.onOrbitPointerMove);
    canvas.addEventListener('pointerup', this.onOrbitPointerUp);
    canvas.addEventListener('pointercancel', this.onOrbitPointerUp);
    canvas.addEventListener('lostpointercapture', this.onOrbitPointerUp);
    canvas.addEventListener('dblclick', this.onOrbitDblClick);
    canvas.addEventListener('wheel', this.onCanvasWheel, { passive: false });
    canvas.addEventListener('contextmenu', this.onCanvasContextMenu);

    window.addEventListener('pointerdown', this.onGlobalPointerDown, { capture: true, passive: true });
    window.addEventListener('pointerup', this.onGlobalPointerUp, { capture: true, passive: true });
    window.addEventListener('pointercancel', this.onGlobalPointerUp, { capture: true, passive: true });
    window.addEventListener('resize', this.onResize);
  }

  public render(frame: RenderFrameState): void {
    const now = performance.now();
    const dt =
      this.lastRenderMs === 0 ? 1 / 60 : Math.min(0.05, (now - this.lastRenderMs) / 1000);
    this.lastRenderMs = now;

    this.currentCameraMode = frame.cameraMode;
    this.currentGameMode = frame.gameMode ?? 'racing';
    this.lastPaused = Boolean(frame.paused);
    this.orbitLocked =
      this.currentGameMode !== 'racing' ||
      this.lastPaused ||
      this.currentCameraMode !== 'chase' ||
      frame.vehicle.speedMs > ORBIT_LOCK_SPEED_MS ||
      Boolean(frame.drivingInputActive);

    if (this.currentGameMode !== 'garage' && this.garageTouches.size > 0) {
      this.garageTouches.clear();
      this.lastPinchDist = 0;
    }
    if (this.orbitLocked && this.currentGameMode !== 'garage') {
      this.cancelOrbitDrag();
    }

    const lightingPreset = frame.lightingPreset ?? 'golden';
    const graphicsQuality = frame.graphicsQuality ?? 'high';

    this.atmosphere.applyPreset(lightingPreset);
    this.atmosphere.setShadowQuality(graphicsQuality);
    this.postPipeline.setQuality(graphicsQuality);

    const racingLineMode = frame.racingLineMode ?? (frame.showRacingLine ? 'full' : 'off');
    this.racingLine.update(frame.vehicle, racingLineMode, this.currentGameMode === 'racing');
    this.trackVisual.setCountdownLights(
      this.currentGameMode === 'racing' ? frame.race.countdownLights : 0,
    );

    const contacts = this.carVisual.update(frame.vehicle, dt, frame.recoveryFlashRemainingS ?? 0);
    this.vfxSystem.setQuality(graphicsQuality);
    this.vfxSystem.update(contacts, frame.vehicle, dt);

    this.ghostVisual.update(this.currentGameMode === 'racing' ? frame.race.ghostSample : null);
    const shakeEnabled = (frame.cameraShakeEnabled ?? true) && graphicsQuality !== 'low';
    this.cameraRig.update(
      this.camera,
      frame.vehicle,
      frame.cameraMode,
      dt,
      this.orbitLocked,
      this.currentGameMode,
      shakeEnabled,
    );

    this.atmosphere.updateSunTarget(
      frame.vehicle.position.x,
      frame.vehicle.position.z,
      frame.vehicle.position.y,
    );
    if (this.currentIsNight) {
      updateTokyoEnvironmentMesh(this.environmentGroup, now * 0.001);
    }
    this.postPipeline.render();
  }

  private unmountTrack(): void {
    this.vfxSystem.clear();
    this.scene.remove(this.racingLine.mesh);
    this.racingLine.dispose();
    this.scene.remove(this.trackVisual.group);
    if (this.trackVisual.dispose) {
      this.trackVisual.dispose();
    } else if (this.currentIsNight) {
      disposeTokyoTrackMesh(this.trackVisual.group);
    }
    this.scene.remove(this.environmentGroup);
    if (this.currentIsNight) {
      disposeTokyoEnvironmentMesh(this.environmentGroup);
    } else {
      disposeEnvironmentMesh(this.environmentGroup);
    }
  }

  private mountTrack(track: TrackQuery): void {
    const isNight = track.definition.theme === 'tokyo-night';
    this.currentIsNight = isNight;
    this.atmosphere.setNightMode(isNight);
    this.carVisual.setNightMode?.(isNight);

    this.trackVisual = isNight ? buildTokyoTrackMesh(track) : buildTrackMesh(track);
    this.scene.add(this.trackVisual.group);

    this.environmentGroup = isNight
      ? buildTokyoEnvironmentMesh(track)
      : buildEnvironmentMesh(track);
    this.scene.add(this.environmentGroup);

    this.racingLine = createDynamicRacingLine(track);
    this.scene.add(this.racingLine.mesh);
  }

  public setTrack(track: TrackQuery): void {
    this.unmountTrack();
    this.mountTrack(track);
  }

  public setCarVisualVariant(variant: string): void {
    this.carVisual.setVisualVariant?.(variant);
  }

  public setVehicleModel(spec: {
    id: string;
    modelUrl: string;
    targetLengthM: number;
    visualVariant?: string;
  }): void {
    this.carVisual.setVehicleModel?.(spec);
  }

  public resetGarageCamera(): void {
    this.cameraRig.resetGarageView();
  }

  public onVehicleRecovered(vehicle: RenderFrameState['vehicle']): void {
    this.carVisual.resetMotion();
    this.cameraRig.reset(vehicle);
  }

  public clearVfx(): void {
    this.vfxSystem.clear();
  }

  public destroy(): void {
    const canvas = this.renderer.domElement;
    canvas.removeEventListener('pointerdown', this.onOrbitPointerDown);
    canvas.removeEventListener('pointermove', this.onOrbitPointerMove);
    canvas.removeEventListener('pointerup', this.onOrbitPointerUp);
    canvas.removeEventListener('pointercancel', this.onOrbitPointerUp);
    canvas.removeEventListener('lostpointercapture', this.onOrbitPointerUp);
    canvas.removeEventListener('dblclick', this.onOrbitDblClick);
    canvas.removeEventListener('wheel', this.onCanvasWheel);
    canvas.removeEventListener('contextmenu', this.onCanvasContextMenu);
    window.removeEventListener('pointerdown', this.onGlobalPointerDown, true);
    window.removeEventListener('pointerup', this.onGlobalPointerUp, true);
    window.removeEventListener('pointercancel', this.onGlobalPointerUp, true);
    window.removeEventListener('resize', this.onResize);
    this.unmountTrack();
    this.carVisual.dispose?.();
    this.atmosphere.dispose();
    this.postPipeline.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
