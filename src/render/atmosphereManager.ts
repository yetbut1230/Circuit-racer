import * as THREE from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import type { GraphicsQuality, LightingPreset } from '../contracts/index';
import { isTouchDevice } from '../input/index';

interface PresetConfig {
  elevationDeg: number;
  azimuthDeg: number;
  turbidity: number;
  rayleigh: number;
  mieCoefficient: number;
  mieDirectionalG: number;
  sunColor: string;
  sunIntensity: number;
  fillColor: string;
  fillIntensity: number;
  hemiSkyColor: string;
  hemiGroundColor: string;
  hemiIntensity: number;
  bakeGroundColor: string;
  bakeHorizonColor: string;
  fogColor: string;
  fogNear: number;
  fogFar: number;
  envIntensity: number;
}

const PRESETS: Record<LightingPreset, PresetConfig> = {
  golden: {
    elevationDeg: 14,
    azimuthDeg: 132,
    turbidity: 6.8,
    rayleigh: 2.55,
    mieCoefficient: 0.0085,
    mieDirectionalG: 0.85,
    sunColor: '#ffd4a0',
    sunIntensity: 3.1,
    fillColor: '#7ca7d9',
    fillIntensity: 0.55,
    hemiSkyColor: '#88b2e2',
    hemiGroundColor: '#3b332b',
    hemiIntensity: 0.72,
    bakeGroundColor: '#242b23',
    bakeHorizonColor: '#c99c72',
    fogColor: '#d9b895',
    fogNear: 200,
    fogFar: 980,
    envIntensity: 1.05,
  },
  daylight: {
    elevationDeg: 48,
    azimuthDeg: 145,
    turbidity: 2.1,
    rayleigh: 1.15,
    mieCoefficient: 0.004,
    mieDirectionalG: 0.80,
    sunColor: '#fff9f0',
    sunIntensity: 2.85,
    fillColor: '#a6cbf0',
    fillIntensity: 0.50,
    hemiSkyColor: '#bedcf8',
    hemiGroundColor: '#424b3d',
    hemiIntensity: 0.90,
    bakeGroundColor: '#293827',
    bakeHorizonColor: '#b9d6ee',
    fogColor: '#cde1f4',
    fogNear: 270,
    fogFar: 1200,
    envIntensity: 1.12,
  },
  overcast: {
    elevationDeg: 34,
    azimuthDeg: 150,
    turbidity: 14.5,
    rayleigh: 0.38,
    mieCoefficient: 0.036,
    mieDirectionalG: 0.56,
    sunColor: '#e6eef7',
    sunIntensity: 1.4,
    fillColor: '#c6d3e0',
    fillIntensity: 0.62,
    hemiSkyColor: '#d1dce7',
    hemiGroundColor: '#4e555b',
    hemiIntensity: 1.42,
    bakeGroundColor: '#33383c',
    bakeHorizonColor: '#aeb9c4',
    fogColor: '#c7d2dc',
    fogNear: 150,
    fogFar: 760,
    envIntensity: 0.92,
  },
};

const SHADOW_FRUSTUM_RADIUS = 32;
const SUN_DISTANCE = 95;

function computeSunDirection(elevationDeg: number, azimuthDeg: number, out: THREE.Vector3): THREE.Vector3 {
  const phi = THREE.MathUtils.degToRad(90 - elevationDeg);
  const theta = THREE.MathUtils.degToRad(azimuthDeg);
  return out.setFromSphericalCoords(1, phi, theta).normalize();
}

function applySkyUniforms(sky: Sky, cfg: PresetConfig, sunDir: THREE.Vector3): void {
  const uniforms = sky.material.uniforms;
  uniforms['turbidity'].value = cfg.turbidity;
  uniforms['rayleigh'].value = cfg.rayleigh;
  uniforms['mieCoefficient'].value = cfg.mieCoefficient;
  uniforms['mieDirectionalG'].value = cfg.mieDirectionalG;
  (uniforms['sunPosition'].value as THREE.Vector3).copy(sunDir);
}

export class AtmosphereManager {
  private readonly scene: THREE.Scene;
  private readonly sky: Sky;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly fillLight: THREE.DirectionalLight;
  private readonly fog: THREE.Fog;
  private readonly envCache = new Map<LightingPreset, THREE.WebGLRenderTarget>();
  private readonly sunDir = new THREE.Vector3();
  private readonly isTouch = isTouchDevice();

  private currentPreset: LightingPreset | null = null;
  private currentShadowQuality: GraphicsQuality | null = null;
  private lastTargetX = 0;
  private lastTargetZ = 0;

  constructor(scene: THREE.Scene, renderer: THREE.WebGLRenderer) {
    this.scene = scene;

    this.sky = new Sky();
    this.sky.scale.setScalar(450000);
    this.sky.name = 'atmosphere-sky';
    this.scene.add(this.sky);

    this.fog = new THREE.Fog(PRESETS.golden.fogColor, PRESETS.golden.fogNear, PRESETS.golden.fogFar);
    this.scene.fog = this.fog;

    this.hemiLight = new THREE.HemisphereLight(
      PRESETS.golden.hemiSkyColor,
      PRESETS.golden.hemiGroundColor,
      PRESETS.golden.hemiIntensity,
    );
    this.scene.add(this.hemiLight);

    const initialShadowSize = this.isTouch ? 512 : 1024;
    this.sunLight = new THREE.DirectionalLight(PRESETS.golden.sunColor, PRESETS.golden.sunIntensity);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(initialShadowSize, initialShadowSize);
    this.sunLight.shadow.camera.near = 18;
    this.sunLight.shadow.camera.far = 195;
    this.sunLight.shadow.camera.left = -SHADOW_FRUSTUM_RADIUS;
    this.sunLight.shadow.camera.right = SHADOW_FRUSTUM_RADIUS;
    this.sunLight.shadow.camera.top = SHADOW_FRUSTUM_RADIUS;
    this.sunLight.shadow.camera.bottom = -SHADOW_FRUSTUM_RADIUS;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.02;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    // Subtle cool sky fill/rim directional light on opposite hemisphere (non-shadow-casting)
    this.fillLight = new THREE.DirectionalLight(PRESETS.golden.fillColor, PRESETS.golden.fillIntensity);
    this.fillLight.castShadow = false;
    this.scene.add(this.fillLight);
    this.scene.add(this.fillLight.target);

    this.bakeAllEnvironments(renderer);
    this.applyPreset('golden');
    this.setShadowQuality(this.isTouch ? 'medium' : 'high');
  }

  private bakeAllEnvironments(renderer: THREE.WebGLRenderer): void {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const bakeScene = new THREE.Scene();
    const bakeSky = new Sky();
    bakeSky.scale.setScalar(10000);
    bakeScene.add(bakeSky);

    // Lower-hemisphere ground bounce disc & horizon ring so car side panels reflect realistic road/terrain tones
    const groundGeo = new THREE.CircleGeometry(6000, 32);
    groundGeo.rotateX(-Math.PI / 2);
    const groundMat = new THREE.MeshBasicMaterial({ color: '#242b23', side: THREE.DoubleSide });
    const groundMesh = new THREE.Mesh(groundGeo, groundMat);
    groundMesh.position.y = -40;
    bakeScene.add(groundMesh);

    const horizonGeo = new THREE.CylinderGeometry(5800, 5800, 320, 32, 1, true);
    const horizonMat = new THREE.MeshBasicMaterial({
      color: '#c99c72',
      side: THREE.BackSide,
      transparent: true,
      opacity: 0.45,
    });
    const horizonMesh = new THREE.Mesh(horizonGeo, horizonMat);
    horizonMesh.position.y = 80;
    bakeScene.add(horizonMesh);

    const dir = new THREE.Vector3();
    for (const preset of ['golden', 'daylight', 'overcast'] as const) {
      const cfg = PRESETS[preset];
      computeSunDirection(cfg.elevationDeg, cfg.azimuthDeg, dir);
      applySkyUniforms(bakeSky, cfg, dir);
      groundMat.color.set(cfg.bakeGroundColor);
      horizonMat.color.set(cfg.bakeHorizonColor);
      const rt = pmrem.fromScene(bakeScene, 0.018);
      this.envCache.set(preset, rt);
    }

    horizonGeo.dispose();
    horizonMat.dispose();
    groundGeo.dispose();
    groundMat.dispose();
    bakeSky.geometry.dispose();
    bakeSky.material.dispose();
    pmrem.dispose();
  }

  public applyPreset(preset: LightingPreset): void {
    if (this.currentPreset === preset) return;
    this.currentPreset = preset;

    const cfg = PRESETS[preset];
    computeSunDirection(cfg.elevationDeg, cfg.azimuthDeg, this.sunDir);
    applySkyUniforms(this.sky, cfg, this.sunDir);

    this.sunLight.color.set(cfg.sunColor);
    this.sunLight.intensity = cfg.sunIntensity;

    this.fillLight.color.set(cfg.fillColor);
    this.fillLight.intensity = cfg.fillIntensity;

    this.hemiLight.color.set(cfg.hemiSkyColor);
    this.hemiLight.groundColor.set(cfg.hemiGroundColor);
    this.hemiLight.intensity = cfg.hemiIntensity;

    this.fog.color.set(cfg.fogColor);
    this.fog.near = cfg.fogNear;
    this.fog.far = cfg.fogFar;

    const envTarget = this.envCache.get(preset);
    this.scene.environment = envTarget ? envTarget.texture : null;
    this.scene.environmentIntensity = cfg.envIntensity;

    this.updateSunTarget(this.lastTargetX, this.lastTargetZ);
  }

  public setShadowQuality(quality: GraphicsQuality): void {
    if (this.currentShadowQuality === quality) return;
    this.currentShadowQuality = quality;

    const size = !this.isTouch && quality === 'high' ? 1024 : 512;
    if (this.sunLight.shadow.mapSize.width !== size || this.sunLight.shadow.mapSize.height !== size) {
      this.sunLight.shadow.mapSize.set(size, size);
      if (this.sunLight.shadow.map) {
        this.sunLight.shadow.map.dispose();
        this.sunLight.shadow.map = null;
      }
      this.sunLight.shadow.needsUpdate = true;
    }
  }

  public updateSunTarget(x: number, z: number): void {
    this.lastTargetX = x;
    this.lastTargetZ = z;
    this.sunLight.position.set(
      x + this.sunDir.x * SUN_DISTANCE,
      this.sunDir.y * SUN_DISTANCE,
      z + this.sunDir.z * SUN_DISTANCE,
    );
    this.sunLight.target.position.set(x, 0, z);
    this.sunLight.target.updateMatrixWorld();

    // Opposite sky fill light keeps shadowed car flanks & aero vanes readable
    this.fillLight.position.set(
      x - this.sunDir.x * SUN_DISTANCE,
      Math.max(24, this.sunDir.y * SUN_DISTANCE * 0.65),
      z - this.sunDir.z * SUN_DISTANCE,
    );
    this.fillLight.target.position.set(x, 0, z);
    this.fillLight.target.updateMatrixWorld();
  }

  public dispose(): void {
    for (const rt of this.envCache.values()) {
      rt.dispose();
    }
    this.envCache.clear();

    this.scene.environment = null;
    this.scene.fog = null;

    this.scene.remove(this.sky);
    this.sky.geometry.dispose();
    this.sky.material.dispose();

    this.scene.remove(this.hemiLight);
    this.hemiLight.dispose();

    if (this.sunLight.shadow.map) {
      this.sunLight.shadow.map.dispose();
      this.sunLight.shadow.map = null;
    }
    this.scene.remove(this.sunLight.target);
    this.scene.remove(this.sunLight);
    this.sunLight.dispose();

    this.scene.remove(this.fillLight.target);
    this.scene.remove(this.fillLight);
    this.fillLight.dispose();
  }
}
