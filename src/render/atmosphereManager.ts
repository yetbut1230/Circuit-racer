import * as THREE from 'three';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';
import type { GraphicsQuality, LightingPreset } from '../contracts/index';
import { isTouchDevice } from '../input/index';

const HDR_ENV_URL = '/env/sky_cloudy_1k.hdr';
const SKY_CANVAS_WIDTH = 1024;
const SKY_CANVAS_HEIGHT = 512;
const SHADOW_FRUSTUM_RADIUS = 32;
const SUN_DISTANCE = 95;
// Sun azimuth angle (atan2(z, x)) of kloofendal_48d_partly_cloudy_puresky_1k.hdr (u ≈ 609 / 1024)
const HDR_SUN_THETA = (609 / 1024 - 0.5) * Math.PI * 2;

interface SkyPalette {
  zenith: string;
  upperSky: string;
  midSky: string;
  horizon: string;
  groundHorizon: string;
  groundMid: string;
  groundNadir: string;
  sunCore: string;
  sunGlow: string;
  cloudLit: string;
  cloudShade: string;
  cloudDensity: number;
  cloudSoftness: number;
  overcastDeck: boolean;
}

interface PresetConfig {
  elevationDeg: number;
  azimuthDeg: number;
  toneMappingExposure: number;
  sunColor: string;
  sunIntensity: number;
  fillColor: string;
  fillIntensity: number;
  hemiSkyColor: string;
  hemiGroundColor: string;
  hemiIntensity: number;
  fogColor: string;
  fogDensity: number;
  procEnvIntensity: number;
  procBackgroundIntensity: number;
  hdrEnvIntensity: number;
  hdrBackgroundIntensity: number;
  sky: SkyPalette;
}

const PRESETS: Record<LightingPreset, PresetConfig> = {
  golden: {
    elevationDeg: 15,
    azimuthDeg: 132,
    toneMappingExposure: 1.06,
    sunColor: '#ffd29a',
    sunIntensity: 3.15,
    fillColor: '#7ca7d9',
    fillIntensity: 0.55,
    hemiSkyColor: '#8bb4e2',
    hemiGroundColor: '#3e352c',
    hemiIntensity: 0.72,
    fogColor: '#d9b895',
    fogDensity: 0.00095,
    procEnvIntensity: 1.05,
    procBackgroundIntensity: 1.0,
    hdrEnvIntensity: 0.98,
    hdrBackgroundIntensity: 0.84,
    sky: {
      zenith: '#214876',
      upperSky: '#4373a8',
      midSky: '#98a4bc',
      horizon: '#f0be88',
      groundHorizon: '#8a735c',
      groundMid: '#3a3a2f',
      groundNadir: '#1e241d',
      sunCore: 'rgba(255, 248, 224, 0.98)',
      sunGlow: 'rgba(255, 194, 122, 0.55)',
      cloudLit: 'rgba(255, 228, 192, 0.88)',
      cloudShade: 'rgba(134, 130, 146, 0.55)',
      cloudDensity: 24,
      cloudSoftness: 1.0,
      overcastDeck: false,
    },
  },
  daylight: {
    elevationDeg: 48,
    azimuthDeg: 145,
    toneMappingExposure: 1.12,
    sunColor: '#fff9f0',
    sunIntensity: 2.9,
    fillColor: '#a4cbf2',
    fillIntensity: 0.52,
    hemiSkyColor: '#bedcf8',
    hemiGroundColor: '#424b3d',
    hemiIntensity: 0.88,
    fogColor: '#cde1f4',
    fogDensity: 0.00072,
    procEnvIntensity: 1.12,
    procBackgroundIntensity: 1.02,
    hdrEnvIntensity: 1.12,
    hdrBackgroundIntensity: 1.04,
    sky: {
      zenith: '#1d56a0',
      upperSky: '#3f82cf',
      midSky: '#7fb5e7',
      horizon: '#d8e9f8',
      groundHorizon: '#7b9485',
      groundMid: '#3a4f38',
      groundNadir: '#213020',
      sunCore: 'rgba(255, 254, 246, 0.98)',
      sunGlow: 'rgba(255, 248, 225, 0.45)',
      cloudLit: 'rgba(255, 255, 255, 0.92)',
      cloudShade: 'rgba(164, 186, 212, 0.52)',
      cloudDensity: 28,
      cloudSoftness: 0.95,
      overcastDeck: false,
    },
  },
  overcast: {
    elevationDeg: 34,
    azimuthDeg: 150,
    toneMappingExposure: 1.05,
    sunColor: '#e4edf6',
    sunIntensity: 1.35,
    fillColor: '#c4d1de',
    fillIntensity: 0.65,
    hemiSkyColor: '#cfdbe6',
    hemiGroundColor: '#4d545a',
    hemiIntensity: 1.38,
    fogColor: '#c5d0db',
    fogDensity: 0.0013,
    procEnvIntensity: 0.92,
    procBackgroundIntensity: 0.95,
    hdrEnvIntensity: 0.84,
    hdrBackgroundIntensity: 0.74,
    sky: {
      zenith: '#6d7c8c',
      upperSky: '#8c9ba9',
      midSky: '#adb9c4',
      horizon: '#cfd8e0',
      groundHorizon: '#7e868d',
      groundMid: '#43494e',
      groundNadir: '#282d31',
      sunCore: 'rgba(244, 248, 252, 0.45)',
      sunGlow: 'rgba(225, 234, 242, 0.28)',
      cloudLit: 'rgba(232, 238, 244, 0.72)',
      cloudShade: 'rgba(130, 142, 154, 0.56)',
      cloudDensity: 44,
      cloudSoftness: 1.35,
      overcastDeck: true,
    },
  },
};

function computeSunDirection(elevationDeg: number, azimuthDeg: number, out: THREE.Vector3): THREE.Vector3 {
  const phi = THREE.MathUtils.degToRad(90 - elevationDeg);
  const theta = THREE.MathUtils.degToRad(azimuthDeg);
  return out.setFromSphericalCoords(1, phi, theta).normalize();
}

function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function drawWrappedRadial(
  ctx: CanvasRenderingContext2D,
  width: number,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  innerColor: string,
  outerColor: string,
): void {
  for (let offset = -width; offset <= width; offset += width) {
    const x = cx + offset;
    if (x + rx < 0 || x - rx > width) continue;
    ctx.save();
    ctx.translate(x, cy);
    ctx.scale(1, ry / rx);
    const grad = ctx.createRadialGradient(0, 0, rx * 0.08, 0, 0, rx);
    grad.addColorStop(0, innerColor);
    grad.addColorStop(0.55, innerColor);
    grad.addColorStop(1, outerColor);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

function createProceduralCloudySky(
  preset: LightingPreset,
  cfg: PresetConfig,
  sunDir: THREE.Vector3,
): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;

  const canvas = document.createElement('canvas');
  canvas.width = SKY_CANVAS_WIDTH;
  canvas.height = SKY_CANVAS_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const w = SKY_CANVAS_WIDTH;
  const h = SKY_CANVAS_HEIGHT;
  const horizonY = h * 0.5;
  const pal = cfg.sky;

  // 1. Upper-hemisphere zenith-to-horizon sky gradient + lower-hemisphere ground bounce
  const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
  bgGrad.addColorStop(0.0, pal.zenith);
  bgGrad.addColorStop(0.2, pal.upperSky);
  bgGrad.addColorStop(0.39, pal.midSky);
  bgGrad.addColorStop(0.5, pal.horizon);
  bgGrad.addColorStop(0.53, pal.groundHorizon);
  bgGrad.addColorStop(0.68, pal.groundMid);
  bgGrad.addColorStop(1.0, pal.groundNadir);
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, w, h);

  // 2. Directional solar glow and disc aligned to equirectangular coordinates
  const sunU = (((Math.atan2(sunDir.z, sunDir.x) / (Math.PI * 2)) + 0.5) % 1 + 1) % 1;
  const sunV = 0.5 - Math.asin(THREE.MathUtils.clamp(sunDir.y, -1, 1)) / Math.PI;
  const sunX = sunU * w;
  const sunY = sunV * h;

  drawWrappedRadial(ctx, w, sunX, sunY, pal.overcastDeck ? 210 : 185, pal.overcastDeck ? 120 : 115, pal.sunGlow, 'rgba(255,255,255,0)');
  drawWrappedRadial(ctx, w, sunX, sunY, pal.overcastDeck ? 90 : 38, pal.overcastDeck ? 60 : 38, pal.sunCore, 'rgba(255,255,255,0)');

  // 3. Layered sunlit cumulus clouds (wrapped horizontally to eliminate seam)
  const seedBase = preset === 'golden' ? 1107 : preset === 'daylight' ? 2311 : 3529;
  const rand = createSeededRandom(seedBase);

  if (pal.overcastDeck) {
    // Broad stratocumulus ceiling bands across upper hemisphere
    for (let i = 0; i < 18; i++) {
      const cx = rand() * w;
      const cy = h * (0.06 + rand() * 0.41);
      const rx = 120 + rand() * 190;
      const ry = 22 + rand() * 34;
      drawWrappedRadial(ctx, w, cx, cy, rx, ry, pal.cloudShade, 'rgba(130,142,154,0)');
    }
  }

  for (let i = 0; i < pal.cloudDensity; i++) {
    const band = rand();
    // Concentrate fair-weather cumulus in natural mid-to-low sky elevation (above horizon haze)
    const cy = h * (0.14 + Math.pow(band, 0.72) * 0.31);
    const cx = rand() * w;
    // Perspective foreshortening near horizon makes lower clouds wider and flatter
    const horizonFactor = THREE.MathUtils.clamp((cy - h * 0.12) / (h * 0.35), 0.15, 1.0);
    const bankWidth = (42 + rand() * 78) * (0.75 + horizonFactor * 0.6) * pal.cloudSoftness;
    const bankHeight = (13 + rand() * 20) * (1.15 - horizonFactor * 0.45) * pal.cloudSoftness;
    const puffCount = 4 + Math.floor(rand() * 4);

    // Shaded cloud base pass
    for (let p = 0; p < puffCount; p++) {
      const t = (p / Math.max(1, puffCount - 1)) - 0.5;
      const px = cx + t * bankWidth * 1.15 + (rand() - 0.5) * 14;
      const py = cy + bankHeight * 0.24 + (rand() - 0.5) * bankHeight * 0.28;
      const rx = bankWidth * (0.34 + rand() * 0.24);
      const ry = bankHeight * (0.48 + rand() * 0.32);
      drawWrappedRadial(ctx, w, px, py, rx, ry, pal.cloudShade, 'rgba(140,160,185,0)');
    }

    // Sunlit cumulus crown pass
    for (let p = 0; p < puffCount; p++) {
      const t = (p / Math.max(1, puffCount - 1)) - 0.5;
      const arch = Math.cos(t * Math.PI);
      const px = cx + t * bankWidth + (rand() - 0.5) * 12;
      const py = cy - arch * bankHeight * 0.36 + (rand() - 0.5) * bankHeight * 0.22;
      const rx = bankWidth * (0.28 + arch * 0.2 + rand() * 0.14);
      const ry = bankHeight * (0.42 + arch * 0.28 + rand() * 0.18);
      drawWrappedRadial(ctx, w, px, py, rx, ry, pal.cloudLit, 'rgba(255,255,255,0)');
    }
  }

  // 4. Soft horizon atmospheric veil blending cloud bases into fog color
  const hazeGrad = ctx.createLinearGradient(0, horizonY - 34, 0, horizonY + 26);
  const fogCol = new THREE.Color(cfg.fogColor);
  const fr = Math.round(fogCol.r * 255);
  const fg = Math.round(fogCol.g * 255);
  const fb = Math.round(fogCol.b * 255);
  hazeGrad.addColorStop(0.0, `rgba(${fr},${fg},${fb},0)`);
  hazeGrad.addColorStop(0.55, `rgba(${fr},${fg},${fb},0.78)`);
  hazeGrad.addColorStop(1.0, `rgba(${fr},${fg},${fb},0)`);
  ctx.fillStyle = hazeGrad;
  ctx.fillRect(0, horizonY - 34, w, 60);

  const texture = new THREE.CanvasTexture(canvas);
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

function createTokyoNightSkyTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;

  const w = SKY_CANVAS_WIDTH;
  const h = SKY_CANVAS_HEIGHT;
  const horizonY = h * 0.5;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // 1. Midnight blue-purple zenith to indigo sky & dark urban lower hemisphere
  const skyGrad = ctx.createLinearGradient(0, 0, 0, h);
  skyGrad.addColorStop(0.0, '#061124');
  skyGrad.addColorStop(0.2, '#091936');
  skyGrad.addColorStop(0.38, '#0e244a');
  skyGrad.addColorStop(0.5, '#142e57');
  skyGrad.addColorStop(0.56, '#0b1830');
  skyGrad.addColorStop(0.78, '#081225');
  skyGrad.addColorStop(1.0, '#050a16');
  ctx.fillStyle = skyGrad;
  ctx.fillRect(0, 0, w, h);

  // 2. Subtle warm/magenta/cyan Tokyo horizon city skyglow lobes
  const rand = createSeededRandom(8842);
  const glowColors = [
    'rgba(255, 164, 84, 0.22)',
    'rgba(72, 174, 255, 0.20)',
    'rgba(255, 164, 84, 0.22)',
    'rgba(72, 174, 255, 0.20)',
  ];
  for (let i = 0; i < 14; i++) {
    const cx = rand() * w;
    const cy = horizonY - 12 + (rand() - 0.5) * 32;
    const rx = 85 + rand() * 145;
    const ry = 22 + rand() * 34;
    drawWrappedRadial(ctx, w, cx, cy, rx, ry, glowColors[i % glowColors.length], 'rgba(20,46,87,0)');
  }

  // 3. Faint crisp stars in upper midnight dome
  for (let i = 0; i < 180; i++) {
    const sx = rand() * w;
    const sy = rand() * horizonY * 0.78;
    const alpha = 0.18 + rand() * 0.55;
    const size = rand() < 0.14 ? 2 : 1;
    ctx.fillStyle = rand() < 0.25 ? `rgba(190, 215, 255, ${alpha})` : `rgba(255, 250, 244, ${alpha})`;
    ctx.fillRect(sx, sy, size, size);
  }

  // 4. Distant dark Tokyo skyline silhouette & vivid horizon specular light strips for PMREM car-paint highlights
  ctx.fillStyle = '#060d1c';
  for (let x = 0; x < w; x += 14) {
    const bh = 8 + rand() * 34;
    ctx.fillRect(x, horizonY - bh, 12, bh + 6);
  }

  const stripPalette = [
    'rgba(255, 240, 210, 0.92)',
    'rgba(120, 224, 255, 0.88)',
    'rgba(255, 118, 200, 0.85)',
    'rgba(255, 178, 92, 0.90)',
  ];
  for (let i = 0; i < 64; i++) {
    const lx = rand() * w;
    const ly = horizonY - 26 + rand() * 36;
    const lw = 6 + rand() * 32;
    const lh = 1.5 + rand() * 3.0;
    ctx.fillStyle = stripPalette[i % stripPalette.length];
    ctx.fillRect(lx, ly, lw, lh);
    if (lx + lw > w) {
      ctx.fillRect(lx - w, ly, lw, lh);
    }
  }

  // Soft horizon atmospheric blend matching night fog (#0d2140)
  const fogVeil = ctx.createLinearGradient(0, horizonY - 22, 0, horizonY + 28);
  fogVeil.addColorStop(0.0, 'rgba(13, 33, 64, 0)');
  fogVeil.addColorStop(0.58, 'rgba(13, 33, 64, 0.42)');
  fogVeil.addColorStop(1.0, 'rgba(13, 33, 64, 0)');
  ctx.fillStyle = fogVeil;
  ctx.fillRect(0, horizonY - 22, w, 50);

  const texture = new THREE.CanvasTexture(canvas);
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

export class AtmosphereManager {
  private readonly scene: THREE.Scene;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly fillLight: THREE.DirectionalLight;
  private readonly fog: THREE.FogExp2;
  private readonly procSkyCache = new Map<LightingPreset, THREE.CanvasTexture>();
  private readonly procEnvCache = new Map<LightingPreset, THREE.WebGLRenderTarget>();
  private readonly sunDir = new THREE.Vector3();
  private readonly isTouch = isTouchDevice();

  private hdrTexture: THREE.DataTexture | null = null;
  private hdrEnvTarget: THREE.WebGLRenderTarget | null = null;
  private nightMode = false;
  private nightSkyTex: THREE.CanvasTexture | null = null;
  private nightEnvTarget: THREE.WebGLRenderTarget | null = null;
  private currentPreset: LightingPreset | null = null;
  private currentShadowQuality: GraphicsQuality | null = null;
  private lastTargetX = 0;
  private lastTargetY = 0;
  private lastTargetZ = 0;
  private disposed = false;

  constructor(scene: THREE.Scene, renderer: THREE.WebGLRenderer) {
    this.scene = scene;
    this.renderer = renderer;

    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = PRESETS.golden.toneMappingExposure;

    this.fog = new THREE.FogExp2(PRESETS.golden.fogColor, PRESETS.golden.fogDensity);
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

    this.bakeProceduralEnvironments();
    this.applyPreset('golden');
    this.setShadowQuality(this.isTouch ? 'medium' : 'high');
    this.loadCloudyHdriAsync();
  }

  private bakeProceduralEnvironments(): void {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    pmrem.compileEquirectangularShader();

    const dir = new THREE.Vector3();
    for (const preset of ['golden', 'daylight', 'overcast'] as const) {
      const cfg = PRESETS[preset];
      computeSunDirection(cfg.elevationDeg, cfg.azimuthDeg, dir);
      const skyTex = createProceduralCloudySky(preset, cfg, dir);
      if (!skyTex) continue;
      this.procSkyCache.set(preset, skyTex);
      const envRt = pmrem.fromEquirectangular(skyTex);
      this.procEnvCache.set(preset, envRt);
    }

    pmrem.dispose();
  }

  private loadCloudyHdriAsync(): void {
    const loader = new RGBELoader();
    loader.load(
      HDR_ENV_URL,
      (hdrTex) => {
        if (this.disposed) {
          hdrTex.dispose();
          return;
        }

        hdrTex.mapping = THREE.EquirectangularReflectionMapping;
        hdrTex.minFilter = THREE.LinearFilter;
        hdrTex.magFilter = THREE.LinearFilter;
        hdrTex.needsUpdate = true;

        const pmrem = new THREE.PMREMGenerator(this.renderer);
        pmrem.compileEquirectangularShader();
        const envRt = pmrem.fromEquirectangular(hdrTex);
        pmrem.dispose();

        this.hdrTexture = hdrTex;
        this.hdrEnvTarget = envRt;

        // Upgrade active scene sky + IBL to real HDRI, then free procedural VRAM
        if (this.currentPreset && !this.nightMode) {
          this.applyEnvironmentForPreset(this.currentPreset);
        }
        this.disposeProceduralCaches();
      },
      undefined,
      (err) => {
        if (!this.disposed) {
          console.warn(`[AtmosphereManager] Could not load ${HDR_ENV_URL}, using procedural cloudy sky:`, err);
        }
      },
    );
  }

  private disposeProceduralCaches(): void {
    for (const rt of this.procEnvCache.values()) {
      rt.dispose();
    }
    this.procEnvCache.clear();

    for (const tex of this.procSkyCache.values()) {
      tex.dispose();
    }
    this.procSkyCache.clear();
  }

  private applyEnvironmentForPreset(preset: LightingPreset): void {
    const cfg = PRESETS[preset];

    if (this.hdrTexture && this.hdrEnvTarget) {
      const sunTheta = Math.atan2(this.sunDir.z, this.sunDir.x);
      const yaw = sunTheta - HDR_SUN_THETA;
      this.scene.background = this.hdrTexture;
      this.scene.backgroundIntensity = cfg.hdrBackgroundIntensity;
      this.scene.backgroundBlurriness = 0;
      this.scene.backgroundRotation.set(0, yaw, 0);

      this.scene.environment = this.hdrEnvTarget.texture;
      this.scene.environmentIntensity = cfg.hdrEnvIntensity;
      this.scene.environmentRotation.set(0, yaw, 0);
      return;
    }

    const skyTex = this.procSkyCache.get(preset) ?? null;
    const envTarget = this.procEnvCache.get(preset) ?? null;
    this.scene.background = skyTex;
    this.scene.backgroundIntensity = cfg.procBackgroundIntensity;
    this.scene.backgroundBlurriness = 0;
    this.scene.backgroundRotation.set(0, 0, 0);

    this.scene.environment = envTarget ? envTarget.texture : null;
    this.scene.environmentIntensity = cfg.procEnvIntensity;
    this.scene.environmentRotation.set(0, 0, 0);
  }

  private ensureNightEnvironment(): void {
    if (this.nightSkyTex && this.nightEnvTarget) return;
    const skyTex = this.nightSkyTex ?? createTokyoNightSkyTexture();
    if (!skyTex) return;
    this.nightSkyTex = skyTex;
    if (!this.nightEnvTarget) {
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      pmrem.compileEquirectangularShader();
      this.nightEnvTarget = pmrem.fromEquirectangular(skyTex);
      pmrem.dispose();
    }
  }

  public setNightMode(enabled: boolean): void {
    if (enabled) {
      this.nightMode = true;
      this.ensureNightEnvironment();

      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.14;

      this.scene.background = this.nightSkyTex;
      this.scene.backgroundIntensity = 1.0;
      this.scene.backgroundBlurriness = 0;
      this.scene.backgroundRotation.set(0, 0, 0);

      this.scene.environment = this.nightEnvTarget ? this.nightEnvTarget.texture : null;
      this.scene.environmentIntensity = 0.96;
      this.scene.environmentRotation.set(0, 0, 0);

      this.fog.color.setHex(0x0d2140);
      this.fog.density = 0.00145;

      this.hemiLight.color.setHex(0x4270b8);
      this.hemiLight.groundColor.setHex(0x2b221c);
      this.hemiLight.intensity = 0.72;

      computeSunDirection(32, 138, this.sunDir);
      this.sunLight.color.setHex(0x90baf8);
      this.sunLight.intensity = 0.90;

      this.fillLight.color.setHex(0xe89858);
      this.fillLight.intensity = 0.46;

      this.updateSunTarget(this.lastTargetX, this.lastTargetZ, this.lastTargetY);
      return;
    }

    if (!this.nightMode) return;
    this.nightMode = false;
    const restorePreset = this.currentPreset ?? 'golden';
    this.currentPreset = null;
    this.applyPreset(restorePreset);
  }

  public applyPreset(preset: LightingPreset): void {
    if (this.nightMode) {
      this.currentPreset = preset;
      return;
    }
    if (this.currentPreset === preset) return;
    this.currentPreset = preset;

    const cfg = PRESETS[preset];
    computeSunDirection(cfg.elevationDeg, cfg.azimuthDeg, this.sunDir);

    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = cfg.toneMappingExposure;

    this.sunLight.color.set(cfg.sunColor);
    this.sunLight.intensity = cfg.sunIntensity;

    this.fillLight.color.set(cfg.fillColor);
    this.fillLight.intensity = cfg.fillIntensity;

    this.hemiLight.color.set(cfg.hemiSkyColor);
    this.hemiLight.groundColor.set(cfg.hemiGroundColor);
    this.hemiLight.intensity = cfg.hemiIntensity;

    this.fog.color.set(cfg.fogColor);
    this.fog.density = cfg.fogDensity;

    this.applyEnvironmentForPreset(preset);
    this.updateSunTarget(this.lastTargetX, this.lastTargetZ, this.lastTargetY);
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

  public updateSunTarget(x: number, z: number, y = 0): void {
    this.lastTargetX = x;
    this.lastTargetY = y;
    this.lastTargetZ = z;
    this.sunLight.position.set(
      x + this.sunDir.x * SUN_DISTANCE,
      y + this.sunDir.y * SUN_DISTANCE,
      z + this.sunDir.z * SUN_DISTANCE,
    );
    this.sunLight.target.position.set(x, y, z);
    this.sunLight.target.updateMatrixWorld();

    // Opposite sky fill light keeps shadowed car flanks & aero vanes readable
    this.fillLight.position.set(
      x - this.sunDir.x * SUN_DISTANCE,
      y + Math.max(24, this.sunDir.y * SUN_DISTANCE * 0.65),
      z - this.sunDir.z * SUN_DISTANCE,
    );
    this.fillLight.target.position.set(x, y, z);
    this.fillLight.target.updateMatrixWorld();
  }

  public dispose(): void {
    this.disposed = true;

    this.disposeProceduralCaches();

    if (this.nightEnvTarget) {
      this.nightEnvTarget.dispose();
      this.nightEnvTarget = null;
    }
    if (this.nightSkyTex) {
      this.nightSkyTex.dispose();
      this.nightSkyTex = null;
    }

    if (this.hdrEnvTarget) {
      this.hdrEnvTarget.dispose();
      this.hdrEnvTarget = null;
    }
    if (this.hdrTexture) {
      this.hdrTexture.dispose();
      this.hdrTexture = null;
    }

    this.scene.background = null;
    this.scene.environment = null;
    this.scene.fog = null;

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
