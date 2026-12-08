import * as THREE from 'three';
import type { CameraMode, RenderFrameState, TrackQuery } from '../contracts/index';
import { isTouchDevice } from '../input/index';
import { AtmosphereManager } from './atmosphereManager';
import { CameraRig } from './cameraRig';
import { buildCarMesh, buildGhostCarMesh } from './carMeshBuilder';
import { buildEnvironmentMesh } from './environmentBuilder';
import { PostPipeline } from './postPipeline';
import { buildRacingLineOverlay } from './racingLineOverlay';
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
  private readonly groundMesh: THREE.Mesh;
  private readonly trackVisual: TrackVisual;
  private readonly racingLineMesh: THREE.Mesh;
  private readonly carVisual: CarVisual;
  private readonly ghostVisual: GhostVisual;
  private readonly vfxSystem: VfxSystem;
  private readonly cameraRig = new CameraRig();
  private readonly activePointerIds = new Set<number>();
  private lastRenderMs = 0;
  private currentCameraMode: CameraMode = 'chase';
  private lastPaused = false;
  private orbitLocked = false;
  private orbitPointerId: number | null = null;
  private orbitStartX = 0;
  private orbitStartY = 0;
  private lastOrbitX = 0;
  private lastOrbitY = 0;
  private orbitDeadzoneCleared = false;

  private cancelOrbitDrag(): void {
    if (this.orbitPointerId !== null) {
      this.orbitPointerId = null;
      this.orbitDeadzoneCleared = false;
      this.cameraRig.endOrbit();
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
    if (e.pointerId === this.orbitPointerId) {
      this.cancelOrbitDrag();
    }
  };

  private readonly onOrbitPointerDown = (e: PointerEvent): void => {
    const canvas = this.renderer.domElement;
    if (
      e.target !== canvas ||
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
    if (e.pointerId !== this.orbitPointerId) return;
    if (this.orbitLocked || this.activePointerIds.size !== 1) {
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
    if (e.pointerId === this.orbitPointerId) {
      this.cancelOrbitDrag();
    }
  };

  private readonly onOrbitDblClick = (e: MouseEvent): void => {
    if (
      e.target !== this.renderer.domElement ||
      this.orbitLocked ||
      this.lastPaused ||
      this.currentCameraMode !== 'chase'
    ) {
      return;
    }
    this.cameraRig.resetOrbit();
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

    // Far ground plane so no void is ever visible beyond horizon hills
    const groundGeo = new THREE.PlaneGeometry(4000, 4000);
    groundGeo.rotateX(-Math.PI / 2);
    const groundMat = new THREE.MeshStandardMaterial({
      color: '#2b4429',
      roughness: 1.0,
    });
    this.groundMesh = new THREE.Mesh(groundGeo, groundMat);
    this.groundMesh.position.y = -0.05;
    this.groundMesh.receiveShadow = true;
    this.scene.add(this.groundMesh);

    this.trackVisual = buildTrackMesh(track);
    this.scene.add(this.trackVisual.group);

    this.scene.add(buildEnvironmentMesh(track));

    this.racingLineMesh = buildRacingLineOverlay(track);
    this.scene.add(this.racingLineMesh);

    this.carVisual = buildCarMesh();
    this.scene.add(this.carVisual.group);

    this.ghostVisual = buildGhostCarMesh();
    this.scene.add(this.ghostVisual.group);

    this.vfxSystem = createVfxSystem();
    this.scene.add(this.vfxSystem.group);

    const canvas = this.renderer.domElement;
    canvas.addEventListener('pointerdown', this.onOrbitPointerDown);
    canvas.addEventListener('pointermove', this.onOrbitPointerMove);
    canvas.addEventListener('pointerup', this.onOrbitPointerUp);
    canvas.addEventListener('pointercancel', this.onOrbitPointerUp);
    canvas.addEventListener('lostpointercapture', this.onOrbitPointerUp);
    canvas.addEventListener('dblclick', this.onOrbitDblClick);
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
    this.lastPaused = Boolean(frame.paused);
    this.orbitLocked =
      this.lastPaused ||
      this.currentCameraMode !== 'chase' ||
      frame.vehicle.speedMs > ORBIT_LOCK_SPEED_MS ||
      Boolean(frame.drivingInputActive);

    if (this.orbitLocked) {
      this.cancelOrbitDrag();
    }

    const lightingPreset = frame.lightingPreset ?? 'golden';
    const graphicsQuality = frame.graphicsQuality ?? 'high';

    this.atmosphere.applyPreset(lightingPreset);
    this.atmosphere.setShadowQuality(graphicsQuality);
    this.postPipeline.setQuality(graphicsQuality);

    this.racingLineMesh.visible = frame.showRacingLine;
    this.trackVisual.setCountdownLights(frame.race.countdownLights);

    const contacts = this.carVisual.update(frame.vehicle, dt, frame.recoveryFlashRemainingS ?? 0);
    this.vfxSystem.setQuality(graphicsQuality);
    this.vfxSystem.update(contacts, frame.vehicle, dt);

    this.ghostVisual.update(frame.race.ghostSample);
    this.cameraRig.update(this.camera, frame.vehicle, frame.cameraMode, dt, this.orbitLocked);

    this.atmosphere.updateSunTarget(frame.vehicle.position.x, frame.vehicle.position.z);
    this.postPipeline.render();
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
    canvas.removeEventListener('contextmenu', this.onCanvasContextMenu);
    window.removeEventListener('pointerdown', this.onGlobalPointerDown, true);
    window.removeEventListener('pointerup', this.onGlobalPointerUp, true);
    window.removeEventListener('pointercancel', this.onGlobalPointerUp, true);
    window.removeEventListener('resize', this.onResize);
    this.vfxSystem.clear();
    this.atmosphere.dispose();
    this.postPipeline.dispose();
    this.groundMesh.geometry.dispose();
    (this.groundMesh.material as THREE.Material).dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
