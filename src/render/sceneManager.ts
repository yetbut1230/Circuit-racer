import * as THREE from 'three';
import type { RenderFrameState, TrackQuery } from '../contracts/index';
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

export class SceneManager {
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
  private lastRenderMs = 0;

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
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = isTouchDevice() ? THREE.BasicShadowMap : THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.touchAction = 'none';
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

    window.addEventListener('resize', this.onResize);
  }

  public render(frame: RenderFrameState): void {
    const now = performance.now();
    const dt =
      this.lastRenderMs === 0 ? 1 / 60 : Math.min(0.05, (now - this.lastRenderMs) / 1000);
    this.lastRenderMs = now;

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
    this.cameraRig.update(this.camera, frame.vehicle, frame.cameraMode, dt);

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
