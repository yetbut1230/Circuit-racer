import * as THREE from 'three';
import type {
  BrakeBoardPose,
  GravelZone,
  RacingLinePoint,
  TrackQuery,
} from '../contracts/index';
import {
  batchGroupByMaterial,
  mergeGeometryParts,
  type GeometryPart,
} from './meshMergeUtils';
import type { TrackVisual } from './types';

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function wrapS(s: number, total: number): number {
  return ((s % total) + total) % total;
}

function isSInZone(s: number, startS: number, endS: number, total: number, margin = 0): boolean {
  const ws = wrapS(s, total);
  const a = wrapS(startS - margin, total);
  const b = wrapS(endS + margin, total);
  if (a <= b) {
    return ws >= a && ws <= b;
  }
  return ws >= a || ws <= b;
}

function zoneSpan(startS: number, endS: number, total: number): number {
  const a = wrapS(startS, total);
  const b = wrapS(endS, total);
  return b >= a ? b - a : total - a + b;
}

interface PBRTextureSet {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
}

function configureTexture(
  canvas: HTMLCanvasElement,
  isColor: boolean,
  anisotropy = 8,
  wrapSMode: THREE.Wrapping = THREE.RepeatWrapping,
  wrapTMode: THREE.Wrapping = THREE.RepeatWrapping,
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = wrapSMode;
  tex.wrapT = wrapTMode;
  tex.anisotropy = anisotropy;
  if (isColor) {
    tex.colorSpace = THREE.SRGBColorSpace;
  }
  return tex;
}

/**
 * 1024x1024 seamless tileable PBR Asphalt (Albedo + Normal + Roughness).
 * Pure Canvas textures, anisotropy = 8, strictly periodic across tile edges to prevent seams.
 */
function createAsphaltTextures(): PBRTextureSet {
  const size = 1024;
  const mask = size - 1;
  const rand = createRng(1337);
  const totalPixels = size * size;
  const height = new Float32Array(totalPixels);
  const gritTone = new Float32Array(totalPixels);

  // Fine mineral grain base heightfield + subtle aggregate tonal variation
  for (let i = 0; i < totalPixels; i++) {
    height[i] = rand() * 0.42;
    gritTone[i] = (rand() - 0.5) * 12;
  }

  // Multi-scale crushed granite/basalt aggregate chips & occasional quartz mineral flecks
  for (let i = 0; i < 72000; i++) {
    const cx = (rand() * size) | 0;
    const cy = (rand() * size) | 0;
    const rRoll = rand();
    const radius = rRoll < 0.14 ? 2 : 1;
    const bump = 0.22 + rand() * 0.50;
    const chipShade = rand() < 0.12 ? 15 : (rand() - 0.46) * 17;
    const rSq = radius * radius;
    for (let dy = -radius; dy <= radius; dy++) {
      const py = (cy + dy + size) & mask;
      const rowOff = py * size;
      for (let dx = -radius; dx <= radius; dx++) {
        if (dx * dx + dy * dy <= rSq) {
          const idx = rowOff + ((cx + dx + size) & mask);
          const nh = height[idx] + bump;
          height[idx] = nh > 1 ? 1 : nh;
          gritTone[idx] = chipShade;
        }
      }
    }
  }

  // Precompute periodic lateral groove / lane / paving-seam profiles (seamless in X)
  const grooveProfile = new Float32Array(size);
  const wheelBandProfile = new Float32Array(size);
  const laneSeamProfile = new Float32Array(size);
  const laneToneProfile = new Float32Array(size);

  for (let x = 0; x < size; x++) {
    const u = x / size;
    grooveProfile[x] = Math.exp(-Math.pow((u - 0.5) / 0.26, 2));
    const leftWheel = Math.exp(-Math.pow((u - 0.37) / 0.085, 2));
    const rightWheel = Math.exp(-Math.pow((u - 0.63) / 0.085, 2));
    wheelBandProfile[x] = leftWheel + rightWheel;

    // Subtle longitudinal paving-machine screed joint near center & outer quarter-lanes
    const distMid = Math.abs(x - size * 0.5);
    const distQ1 = Math.abs(x - size * 0.25);
    const distQ3 = Math.abs(x - size * 0.75);
    let seam = 0;
    if (distMid < 1.6) seam = -0.16 * (1 - distMid / 1.6);
    else if (distQ1 < 1.1) seam = -0.08 * (1 - distQ1 / 1.1);
    else if (distQ3 < 1.1) seam = -0.08 * (1 - distQ3 / 1.1);
    laneSeamProfile[x] = seam;

    // Gentle seamless lateral paving tonal shift
    laneToneProfile[x] = Math.sin(u * Math.PI * 2) * 1.4 + Math.cos(u * Math.PI * 4) * 1.1;
  }

  // Precompute seamless periodic longitudinal wear streaks (integer harmonics in Y)
  const longStreak = new Float32Array(size);
  for (let y = 0; y < size; y++) {
    const v = y / size;
    const wave =
      Math.sin(v * Math.PI * 2 * 3) * 0.5 +
      Math.sin(v * Math.PI * 2 * 7 + 1.3) * 0.3 +
      Math.cos(v * Math.PI * 2 * 13 + 0.6) * 0.2;
    longStreak[y] = wave * 2.2;
  }

  // Apply seams to heightfield
  for (let y = 0; y < size; y++) {
    const rowOff = y * size;
    for (let x = 0; x < size; x++) {
      const seam = laneSeamProfile[x];
      if (seam !== 0) {
        const idx = rowOff + x;
        const h = height[idx] + seam;
        height[idx] = h < 0 ? 0 : h > 1 ? 1 : h;
      }
    }
  }

  // 1) Albedo canvas (1024x1024)
  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = size;
  albedoCanvas.height = size;
  const albedoCtx = albedoCanvas.getContext('2d');
  if (albedoCtx) {
    const img = albedoCtx.createImageData(size, size);
    const data = img.data;
    for (let y = 0; y < size; y++) {
      const rowOff = y * size;
      const streak = longStreak[y];
      for (let x = 0; x < size; x++) {
        const idx = rowOff + x;
        const h = height[idx];
        const groove = grooveProfile[x];
        const wheel = wheelBandProfile[x];
        const base =
          41 +
          h * 21 -
          groove * 7.5 -
          wheel * 4.5 +
          gritTone[idx] * 0.42 +
          laneToneProfile[x] +
          streak * 0.45;
        const p = idx << 2;
        const r = Math.max(14, Math.min(255, Math.round(base)));
        const g = Math.max(15, Math.min(255, Math.round(base + 1.8)));
        const b = Math.max(18, Math.min(255, Math.round(base + 4.4)));
        data[p] = r;
        data[p + 1] = g;
        data[p + 2] = b;
        data[p + 3] = 255;
      }
    }
    albedoCtx.putImageData(img, 0, 0);
  }

  // 2) Normal map canvas (1024x1024, wrapped central differences for crisp aggregate relief)
  const normalCanvas = document.createElement('canvas');
  normalCanvas.width = size;
  normalCanvas.height = size;
  const normalCtx = normalCanvas.getContext('2d');
  if (normalCtx) {
    const img = normalCtx.createImageData(size, size);
    const data = img.data;
    const strength = 2.35;
    for (let y = 0; y < size; y++) {
      const rowOff = y * size;
      const ymOff = ((y - 1 + size) & mask) * size;
      const ypOff = ((y + 1) & mask) * size;
      for (let x = 0; x < size; x++) {
        const xm = (x - 1 + size) & mask;
        const xp = (x + 1) & mask;
        const dhx = height[rowOff + xp] - height[rowOff + xm];
        const dhy = height[ypOff + x] - height[ymOff + x];
        const nx = -dhx * strength;
        const ny = -dhy * strength;
        const invLen = 1 / Math.sqrt(nx * nx + ny * ny + 1);
        const p = (rowOff + x) << 2;
        data[p] = Math.round((nx * invLen * 0.5 + 0.5) * 255);
        data[p + 1] = Math.round((ny * invLen * 0.5 + 0.5) * 255);
        data[p + 2] = Math.round((invLen * 0.5 + 0.5) * 255);
        data[p + 3] = 255;
      }
    }
    normalCtx.putImageData(img, 0, 0);
  }

  // 3) Roughness map canvas (1024x1024, realistic contrast: polished racing groove vs rough edges)
  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const roughCtx = roughCanvas.getContext('2d');
  if (roughCtx) {
    const img = roughCtx.createImageData(size, size);
    const data = img.data;
    for (let y = 0; y < size; y++) {
      const rowOff = y * size;
      const streak = longStreak[y] * 0.012;
      for (let x = 0; x < size; x++) {
        const idx = rowOff + x;
        const groove = grooveProfile[x];
        const wheel = wheelBandProfile[x];
        const roughness =
          0.93 -
          groove * 0.30 -
          wheel * 0.14 +
          (0.48 - height[idx]) * 0.15 +
          streak;
        const val = Math.max(92, Math.min(248, Math.round(roughness * 255)));
        const p = idx << 2;
        data[p] = val;
        data[p + 1] = val;
        data[p + 2] = val;
        data[p + 3] = 255;
      }
    }
    roughCtx.putImageData(img, 0, 0);
  }

  return {
    map: configureTexture(albedoCanvas, true, 8),
    normalMap: configureTexture(normalCanvas, false, 8),
    roughnessMap: configureTexture(roughCanvas, false, 8),
  };
}

function createContinuousRubberTexture(): THREE.CanvasTexture {
  const w = 256;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const img = ctx.createImageData(w, h);
    const data = img.data;
    const rand = createRng(8842);
    for (let y = 0; y < h; y++) {
      const v = y / h;
      const longMod = 0.90 + 0.10 * Math.sin(v * Math.PI * 2 * 2);
      for (let x = 0; x < w; x++) {
        const u = x / (w - 1);
        const centerBand = Math.exp(-Math.pow((u - 0.5) / 0.31, 2));
        const leftTrack = Math.exp(-Math.pow((u - 0.27) / 0.105, 2));
        const rightTrack = Math.exp(-Math.pow((u - 0.73) / 0.105, 2));
        const edgeFade = Math.sin(u * Math.PI);
        const grain = 0.84 + rand() * 0.16;
        const alpha = Math.min(
          1,
          (centerBand * 0.34 + (leftTrack + rightTrack) * 0.48) * edgeFade * grain * longMod,
        );
        const p = (y * w + x) << 2;
        data[p] = 11;
        data[p + 1] = 13;
        data[p + 2] = 16;
        data[p + 3] = Math.round(alpha * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
  }
  return configureTexture(canvas, true, 8, THREE.ClampToEdgeWrapping, THREE.RepeatWrapping);
}

function createRubberMarkTexture(): THREE.CanvasTexture {
  const w = 256;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const img = ctx.createImageData(w, h);
    const data = img.data;
    const rand = createRng(5501);
    for (let y = 0; y < h; y++) {
      const v = y / (h - 1);
      const longFade = v < 0.18 ? v / 0.18 : v > 0.82 ? (1 - v) / 0.18 : 1.0;
      const peakBrake = 0.72 + 0.28 * Math.sin(v * Math.PI);
      for (let x = 0; x < w; x++) {
        const u = x / (w - 1);
        const leftTrack = Math.exp(-Math.pow((u - 0.23) / 0.085, 2));
        const rightTrack = Math.exp(-Math.pow((u - 0.77) / 0.085, 2));
        const innerDust = Math.exp(-Math.pow((u - 0.5) / 0.28, 2)) * 0.16;
        const streak = 0.78 + rand() * 0.22;
        const alpha = Math.min(
          1,
          (leftTrack + rightTrack + innerDust) * longFade * peakBrake * streak * 0.82,
        );
        const p = (y * w + x) << 2;
        data[p] = 12;
        data[p + 1] = 13;
        data[p + 2] = 17;
        data[p + 3] = Math.round(alpha * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
  }
  return configureTexture(canvas, true, 8, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping);
}

function createGravelTextures(): {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
} {
  const size = 256;
  const mask = size - 1;
  const rand = createRng(7711);
  const height = new Float32Array(size * size);

  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = size;
  albedoCanvas.height = size;
  const ctx = albedoCanvas.getContext('2d');

  if (ctx) {
    ctx.fillStyle = '#bfa275';
    ctx.fillRect(0, 0, size, size);

    for (let i = 0; i < 6500; i++) {
      const cx = rand() * size;
      const cy = rand() * size;
      const r = 1.1 + rand() * 2.4;
      const shade = rand();
      const red = Math.round(145 + shade * 68);
      const green = Math.round(118 + shade * 58);
      const blue = Math.round(78 + shade * 42);
      ctx.fillStyle = `rgb(${red},${green},${blue})`;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();

      const ri = Math.ceil(r);
      const ix = Math.floor(cx);
      const iy = Math.floor(cy);
      const peak = 0.45 + shade * 0.55;
      for (let dy = -ri; dy <= ri; dy++) {
        for (let dx = -ri; dx <= ri; dx++) {
          const dist = Math.hypot(dx, dy);
          if (dist <= r) {
            const px = (ix + dx + size) & mask;
            const py = (iy + dy + size) & mask;
            const dome = peak * (1 - (dist / r) * 0.7);
            const idx = py * size + px;
            if (dome > height[idx]) {
              height[idx] = dome;
            }
          }
        }
      }
    }
  }

  const normalCanvas = document.createElement('canvas');
  normalCanvas.width = size;
  normalCanvas.height = size;
  const normalCtx = normalCanvas.getContext('2d');
  if (normalCtx) {
    const img = normalCtx.createImageData(size, size);
    const data = img.data;
    const strength = 3.0;
    for (let y = 0; y < size; y++) {
      const ym = (y - 1 + size) & mask;
      const yp = (y + 1) & mask;
      for (let x = 0; x < size; x++) {
        const xm = (x - 1 + size) & mask;
        const xp = (x + 1) & mask;
        const dhx = height[y * size + xp] - height[y * size + xm];
        const dhy = height[yp * size + x] - height[ym * size + x];
        const nx = -dhx * strength;
        const ny = -dhy * strength;
        const invLen = 1 / Math.sqrt(nx * nx + ny * ny + 1);
        const p = (y * size + x) << 2;
        data[p] = Math.round((nx * invLen * 0.5 + 0.5) * 255);
        data[p + 1] = Math.round((ny * invLen * 0.5 + 0.5) * 255);
        data[p + 2] = Math.round((invLen * 0.5 + 0.5) * 255);
        data[p + 3] = 255;
      }
    }
    normalCtx.putImageData(img, 0, 0);
  }

  return {
    map: configureTexture(albedoCanvas, true, 8),
    normalMap: configureTexture(normalCanvas, false, 8),
  };
}

function createGrassTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#2d4b2a';
    ctx.fillRect(0, 0, size, size);
    const rand = createRng(4242);
    for (let i = 0; i < 4800; i++) {
      const x = Math.floor(rand() * size);
      const y = Math.floor(rand() * size);
      const g = 56 + Math.floor(rand() * 34);
      ctx.fillStyle = `rgb(${Math.floor(g * 0.58)},${g},${Math.floor(g * 0.52)})`;
      ctx.fillRect(x, y, 2, 2);
    }
  }
  return configureTexture(canvas, true, 8);
}

/**
 * Crisp alternating Red/White FIA Curb PBR Texture Set (Albedo + Normal + Roughness)
 * with concrete rumble drainage grooves and subtle tire scuffing.
 */
function createKerbTextures(): PBRTextureSet {
  const size = 256;
  const mask = size - 1;
  const rand = createRng(6123);
  const height = new Float32Array(size * size);

  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = size;
  albedoCanvas.height = size;
  const ctx = albedoCanvas.getContext('2d');

  if (ctx) {
    // Upper half FIA red (#d62828), lower half crisp FIA white (#e8edf2)
    ctx.fillStyle = '#d62828';
    ctx.fillRect(0, 0, size, size / 2);
    ctx.fillStyle = '#e8edf2';
    ctx.fillRect(0, size / 2, size, size / 2);

    // Subtle longitudinal edge wear & concrete micro-speckle
    for (let i = 0; i < 3600; i++) {
      const x = Math.floor(rand() * size);
      const y = Math.floor(rand() * size);
      const dark = rand() < 0.55;
      ctx.fillStyle = dark ? 'rgba(18,22,28,0.08)' : 'rgba(255,255,255,0.07)';
      ctx.fillRect(x, y, 2, 2);
    }

    // Crisp transverse expansion joints & FIA sawtooth drainage grooves
    ctx.fillStyle = 'rgba(14,18,24,0.34)';
    ctx.fillRect(0, 0, size, 4);
    ctx.fillRect(0, size / 2 - 2, size, 4);
    ctx.fillRect(0, size - 3, size, 3);

    // Subtle transverse rumble ribs inside each block (outer 65% of curb)
    ctx.fillStyle = 'rgba(15,20,28,0.12)';
    for (let gy = 16; gy < size; gy += 32) {
      ctx.fillRect(Math.floor(size * 0.24), gy, Math.floor(size * 0.68), 5);
    }

    // Subtle rubber scuffing near inner edge
    const grad = ctx.createLinearGradient(0, 0, size * 0.35, 0);
    grad.addColorStop(0, 'rgba(18,20,24,0.22)');
    grad.addColorStop(1, 'rgba(18,20,24,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size * 0.35, size);
  }

  // Heightfield for normal + roughness
  for (let y = 0; y < size; y++) {
    const seamDist = Math.min(
      Math.min(y, size - y),
      Math.abs(y - size / 2),
    );
    const ribPhase = y % 32;
    for (let x = 0; x < size; x++) {
      let h = 0.65 + (rand() - 0.5) * 0.10;
      if (seamDist < 3) {
        h -= (3 - seamDist) * 0.18;
      }
      if (x > size * 0.24 && x < size * 0.92 && ribPhase >= 14 && ribPhase <= 20) {
        h -= 0.18 * Math.sin(((ribPhase - 14) / 6) * Math.PI);
      }
      height[y * size + x] = Math.max(0, Math.min(1, h));
    }
  }

  const normalCanvas = document.createElement('canvas');
  normalCanvas.width = size;
  normalCanvas.height = size;
  const nCtx = normalCanvas.getContext('2d');
  if (nCtx) {
    const img = nCtx.createImageData(size, size);
    const data = img.data;
    const strength = 2.6;
    for (let y = 0; y < size; y++) {
      const ym = (y - 1 + size) & mask;
      const yp = (y + 1) & mask;
      for (let x = 0; x < size; x++) {
        const xm = (x - 1 + size) & mask;
        const xp = (x + 1) & mask;
        const dhx = height[y * size + xp] - height[y * size + xm];
        const dhy = height[yp * size + x] - height[ym * size + x];
        const nx = -dhx * strength;
        const ny = -dhy * strength;
        const invLen = 1 / Math.sqrt(nx * nx + ny * ny + 1);
        const p = (y * size + x) << 2;
        data[p] = Math.round((nx * invLen * 0.5 + 0.5) * 255);
        data[p + 1] = Math.round((ny * invLen * 0.5 + 0.5) * 255);
        data[p + 2] = Math.round((invLen * 0.5 + 0.5) * 255);
        data[p + 3] = 255;
      }
    }
    nCtx.putImageData(img, 0, 0);
  }

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d');
  if (rCtx) {
    const img = rCtx.createImageData(size, size);
    const data = img.data;
    for (let i = 0; i < size * size; i++) {
      // Grooves rougher, painted concrete blocks slightly satin
      const rVal = Math.max(120, Math.min(242, Math.round((0.88 - height[i] * 0.34) * 255)));
      const p = i << 2;
      data[p] = rVal;
      data[p + 1] = rVal;
      data[p + 2] = rVal;
      data[p + 3] = 255;
    }
    rCtx.putImageData(img, 0, 0);
  }

  return {
    map: configureTexture(albedoCanvas, true, 8),
    normalMap: configureTexture(normalCanvas, false, 8),
    roughnessMap: configureTexture(roughCanvas, false, 8),
  };
}

function createRunoffApronTexture(variant: 'green' | 'grey'): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const rand = createRng(variant === 'green' ? 3041 : 3089);
    ctx.fillStyle = variant === 'green' ? '#245c38' : '#313740';
    ctx.fillRect(0, 0, size, size);

    // Fine painted-asphalt micro aggregate grain
    for (let i = 0; i < 6000; i++) {
      const x = Math.floor(rand() * size);
      const y = Math.floor(rand() * size);
      const delta = (rand() - 0.5) * 24;
      if (variant === 'green') {
        const r = Math.max(18, Math.min(80, Math.round(36 + delta * 0.6)));
        const g = Math.max(58, Math.min(130, Math.round(92 + delta)));
        const b = Math.max(32, Math.min(90, Math.round(56 + delta * 0.6)));
        ctx.fillStyle = `rgb(${r},${g},${b})`;
      } else {
        const v = Math.max(28, Math.min(84, Math.round(50 + delta)));
        ctx.fillStyle = `rgb(${v},${v + 4},${v + 9})`;
      }
      ctx.fillRect(x, y, 2, 2);
    }

    if (variant === 'green') {
      // Subtle FIA runoff chevron grip stripes
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
      ctx.lineWidth = 6;
      for (let off = -size; off < size * 2; off += 48) {
        ctx.beginPath();
        ctx.moveTo(0, off);
        ctx.lineTo(size, off + size * 0.5);
        ctx.stroke();
      }
    } else {
      // Subtle dark-grey FIA tarmac runoff seams
      ctx.fillStyle = 'rgba(18, 22, 28, 0.18)';
      ctx.fillRect(0, Math.floor(size * 0.5), size, 2);
    }
  }
  return configureTexture(canvas, true, 8);
}

/**
 * Concrete Jersey Base Barrier texture (precast concrete joints & bottom grime).
 */
function createConcreteBarrierTexture(): THREE.CanvasTexture {
  const w = 256;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const rand = createRng(9102);
    ctx.fillStyle = '#c4cad2';
    ctx.fillRect(0, 0, w, h);

    // Subtle concrete speckle
    for (let i = 0; i < 4200; i++) {
      const x = Math.floor(rand() * w);
      const y = Math.floor(rand() * h);
      const v = 172 + Math.floor(rand() * 44);
      ctx.fillStyle = `rgb(${v},${v + 2},${v + 5})`;
      ctx.fillRect(x, y, 2, 2);
    }

    // Lower track-dust weathering gradient (u = 0 is bottom of wall)
    const dirt = ctx.createLinearGradient(0, 0, w * 0.25, 0);
    dirt.addColorStop(0, 'rgba(58, 62, 68, 0.35)');
    dirt.addColorStop(1, 'rgba(58, 62, 68, 0)');
    ctx.fillStyle = dirt;
    ctx.fillRect(0, 0, w * 0.25, h);

    // Vertical precast block expansion joints along V
    ctx.fillStyle = 'rgba(42, 48, 56, 0.32)';
    ctx.fillRect(0, 0, w, 3);
    ctx.fillRect(0, h / 2, w, 2);
  }
  return configureTexture(canvas, true, 8);
}

/**
 * Corrugated Metallic Armco W-Beam Guardrail (Albedo + Normal Map).
 * U spans vertical profile across the beam face; V tiles along track length.
 */
function createArmcoTextures(): {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
} {
  const size = 256;
  const mask = size - 1;
  const rand = createRng(7321);
  const height = new Float32Array(size * size);

  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = size;
  albedoCanvas.height = size;
  const ctx = albedoCanvas.getContext('2d');

  // Build W-beam horizontal corrugation profile across U (0..1)
  const wProfile = new Float32Array(size);
  for (let x = 0; x < size; x++) {
    const u = x / (size - 1);
    // Double-wave W-beam steel corrugation: two ridges + central valley + rolled lips
    const wave = Math.sin(u * Math.PI * 4) * 0.5 + 0.5;
    const lip = Math.sin(u * Math.PI);
    wProfile[x] = wave * 0.78 * lip + 0.14;
  }

  if (ctx) {
    const img = ctx.createImageData(size, size);
    const data = img.data;
    for (let y = 0; y < size; y++) {
      const isBoltSeam = y < 4 || y > size - 4 || Math.abs(y - size * 0.5) < 2;
      for (let x = 0; x < size; x++) {
        const wv = wProfile[x];
        const grain = (rand() - 0.5) * 10;
        const seamDrop = isBoltSeam ? -34 : 0;
        const metal = 158 + wv * 56 + grain + seamDrop;
        const p = (y * size + x) << 2;
        data[p] = Math.max(40, Math.min(242, Math.round(metal - 4)));
        data[p + 1] = Math.max(44, Math.min(246, Math.round(metal + 1)));
        data[p + 2] = Math.max(50, Math.min(252, Math.round(metal + 8)));
        data[p + 3] = 255;

        height[y * size + x] = Math.max(0, Math.min(1, wv + (isBoltSeam ? -0.22 : 0)));
      }
    }
    ctx.putImageData(img, 0, 0);

    // Subtle FIA navy/red safety delineator bolt tabs along rail
    ctx.fillStyle = '#16324f';
    ctx.fillRect(Math.floor(size * 0.44), Math.floor(size * 0.46), Math.floor(size * 0.12), 16);
    ctx.fillStyle = '#e0e6ee';
    ctx.fillRect(Math.floor(size * 0.46), Math.floor(size * 0.48), Math.floor(size * 0.08), 6);
    ctx.fillStyle = '#d62828';
    ctx.fillRect(Math.floor(size * 0.46), Math.floor(size * 0.51), Math.floor(size * 0.08), 5);
  }

  const normalCanvas = document.createElement('canvas');
  normalCanvas.width = size;
  normalCanvas.height = size;
  const nCtx = normalCanvas.getContext('2d');
  if (nCtx) {
    const img = nCtx.createImageData(size, size);
    const data = img.data;
    const strength = 5.2;
    for (let y = 0; y < size; y++) {
      const ym = (y - 1 + size) & mask;
      const yp = (y + 1) & mask;
      for (let x = 0; x < size; x++) {
        const xm = Math.max(0, x - 1);
        const xp = Math.min(size - 1, x + 1);
        const dhx = height[y * size + xp] - height[y * size + xm];
        const dhy = height[yp * size + x] - height[ym * size + x];
        const nx = -dhx * strength;
        const ny = -dhy * strength;
        const invLen = 1 / Math.sqrt(nx * nx + ny * ny + 1);
        const p = (y * size + x) << 2;
        data[p] = Math.round((nx * invLen * 0.5 + 0.5) * 255);
        data[p + 1] = Math.round((ny * invLen * 0.5 + 0.5) * 255);
        data[p + 2] = Math.round((invLen * 0.5 + 0.5) * 255);
        data[p + 3] = 255;
      }
    }
    nCtx.putImageData(img, 0, 0);
  }

  return {
    map: configureTexture(albedoCanvas, true, 8),
    normalMap: configureTexture(normalCanvas, false, 8),
  };
}

function createCatchFenceTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, size, size);

    // Crisp FIA chain-link diagonal debris mesh
    ctx.strokeStyle = 'rgba(186, 200, 216, 0.78)';
    ctx.lineWidth = 2.6;
    const step = 24;
    for (let offset = -size; offset <= size * 2; offset += step) {
      ctx.beginPath();
      ctx.moveTo(offset, 0);
      ctx.lineTo(offset + size, size);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(offset, size);
      ctx.lineTo(offset + size, 0);
      ctx.stroke();
    }

    // 5 heavy horizontal FIA steel tension cables
    ctx.fillStyle = 'rgba(78, 92, 110, 0.96)';
    ctx.fillRect(0, 3, size, 6);
    ctx.fillRect(0, Math.floor(size * 0.25) - 2, size, 5);
    ctx.fillRect(0, Math.floor(size * 0.50) - 2, size, 5);
    ctx.fillRect(0, Math.floor(size * 0.75) - 2, size, 5);
    ctx.fillRect(0, size - 8, size, 6);
  }
  const tex = configureTexture(canvas, true, 4);
  tex.repeat.set(3, 1);
  return tex;
}

function createGantryBannerTexture(): THREE.CanvasTexture {
  const w = 1024;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#16324f';
    ctx.fillRect(0, 0, w, h);

    // Crisp white outer border & red racing accent stripe
    ctx.fillStyle = '#e8edf4';
    ctx.fillRect(0, 0, w, 10);
    ctx.fillRect(0, h - 10, w, 10);
    ctx.fillStyle = '#d62828';
    ctx.fillRect(0, 10, w, 4);
    ctx.fillRect(0, h - 14, w, 4);

    // Checkered accent blocks on left and right ends
    const sq = 16;
    for (let row = 0; row < 6; row++) {
      for (let col = 0; col < 5; col++) {
        ctx.fillStyle = (row + col) % 2 === 0 ? '#e8edf4' : '#d62828';
        ctx.fillRect(18 + col * sq, 16 + row * sq, sq, sq);
        ctx.fillRect(w - 18 - (col + 1) * sq, 16 + row * sq, sq, sq);
      }
    }

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 46px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('INFINITY GT3 CHAMPIONSHIP', w * 0.5, h * 0.5 + 2);
  }
  return configureTexture(canvas, true, 8, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping);
}

function createCheckeredTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const cols = 16;
    const rows = 4;
    const cw = canvas.width / cols;
    const ch = canvas.height / rows;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        ctx.fillStyle = (r + c) % 2 === 0 ? '#e2e7ee' : '#14171c';
        ctx.fillRect(c * cw, r * ch, cw, ch);
      }
    }
  }
  return configureTexture(canvas, true, 8, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping);
}

function createBrakeBoardTexture(distanceMeters: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#e8edf4';
    ctx.fillRect(0, 0, 256, 256);

    // High-visibility red top & bottom warning strips
    ctx.fillStyle = '#d62828';
    ctx.fillRect(0, 0, 256, 26);
    ctx.fillRect(0, 230, 256, 26);

    ctx.strokeStyle = '#16324f';
    ctx.lineWidth = 14;
    ctx.strokeRect(7, 7, 242, 242);

    ctx.fillStyle = '#16324f';
    ctx.font = 'bold 108px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(distanceMeters), 128, 124);

    ctx.font = 'bold 28px sans-serif';
    ctx.fillStyle = '#2d4663';
    ctx.fillText('METERS', 128, 198);
  }
  return configureTexture(canvas, true, 8, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping);
}

function createBollardTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    // High-visibility FIA fluorescent orange body
    ctx.fillStyle = '#ff5a14';
    ctx.fillRect(0, 0, 64, 128);

    // Twin reflective white collar stripes (top = y:0 in canvas = v:1 in Three.js)
    ctx.fillStyle = '#f2f5f8';
    ctx.fillRect(0, 22, 64, 18);
    ctx.fillRect(0, 56, 64, 16);

    // Heavy black flexible rubber base collar at bottom
    ctx.fillStyle = '#1c2026';
    ctx.fillRect(0, 108, 64, 20);
  }
  return configureTexture(canvas, true, 4, THREE.RepeatWrapping, THREE.ClampToEdgeWrapping);
}

interface RibbonSample {
  left: THREE.Vector3;
  right: THREE.Vector3;
  v: number;
}

function buildRibbonGeometry(
  samples: RibbonSample[],
  closed: boolean,
  yOffset: number,
  uSpan = 1,
): THREE.BufferGeometry {
  const count = samples.length;
  const segCount = closed ? count : count - 1;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i < count; i++) {
    const s = samples[i];
    positions.push(s.left.x, s.left.y + yOffset, s.left.z);
    positions.push(s.right.x, s.right.y + yOffset, s.right.z);
    normals.push(0, 1, 0, 0, 1, 0);
    uvs.push(0, s.v, uSpan, s.v);
  }

  for (let i = 0; i < segCount; i++) {
    const a = i * 2;
    const b = i * 2 + 1;
    const next = ((i + 1) % count) * 2;
    const c = next;
    const d = next + 1;
    indices.push(a, b, c, b, d, c);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

interface ProfilePoint {
  dOff: number;
  y: number;
  u: number;
}

/**
 * Extrude a multi-point 3D cross-section profile along a track arc-length span or closed loop.
 * Emits crisp per-facet outward normals and correct winding for both left and right sides.
 */
function buildExtrudedProfileGeometry(
  track: TrackQuery,
  side: 'left' | 'right',
  startS: number,
  span: number,
  steps: number,
  closed: boolean,
  profile: readonly ProfilePoint[],
  vScale: number,
  rampLengthMeters = 0,
): THREE.BufferGeometry {
  const total = track.definition.totalLength;
  const sign = side === 'right' ? 1 : -1;
  const facetCount = profile.length - 1;
  const sampleCount = closed ? steps : steps + 1;

  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i < sampleCount; i++) {
    const dist = (span * i) / steps;
    const s = wrapS(startS + dist, total);
    const c = track.sampleCenterline(s);
    const outX = sign * c.right.x;
    const outZ = sign * c.right.z;
    const v = dist / vScale;

    let yScale = 1;
    if (!closed && rampLengthMeters > 0) {
      const fromEnd = Math.min(dist, span - dist);
      if (fromEnd < rampLengthMeters) {
        const t = Math.max(0, Math.min(1, fromEnd / rampLengthMeters));
        yScale = t * t * (3 - 2 * t);
      }
    }

    for (let f = 0; f < facetCount; f++) {
      const pA = profile[f];
      const pB = profile[f + 1];
      const yA = pA.y > 0 ? pA.y * yScale : pA.y;
      const yB = pB.y > 0 ? pB.y * yScale : pB.y;

      const dd = pB.dOff - pA.dOff;
      const dy = yB - yA;
      const len = Math.hypot(dd, dy) || 1;
      const nOut = -dy / len;
      const nY = dd / len;
      const nx = nOut * outX;
      const nz = nOut * outZ;

      const rA = c.halfWidth + pA.dOff;
      const rB = c.halfWidth + pB.dOff;

      positions.push(
        c.position.x + outX * rA,
        c.position.y + yA,
        c.position.z + outZ * rA,
        c.position.x + outX * rB,
        c.position.y + yB,
        c.position.z + outZ * rB,
      );
      normals.push(nx, nY, nz, nx, nY, nz);
      uvs.push(pA.u, v, pB.u, v);
    }
  }

  const vertsPerStep = facetCount * 2;
  const segCount = steps;
  for (let i = 0; i < segCount; i++) {
    const curr = i * vertsPerStep;
    const next = (closed ? (i + 1) % sampleCount : i + 1) * vertsPerStep;
    for (let f = 0; f < facetCount; f++) {
      const a0 = curr + f * 2;
      const b0 = a0 + 1;
      const a1 = next + f * 2;
      const b1 = a1 + 1;
      if (side === 'right') {
        indices.push(a0, b0, a1, b0, b1, a1);
      } else {
        indices.push(a0, a1, b0, b0, a1, b1);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

function buildContinuousRacingLineRubber(track: TrackQuery): THREE.Mesh | null {
  const rl = track.definition.racingLine;
  if (rl.length < 3) return null;

  const halfRibbon = 1.32;
  const samples: RibbonSample[] = [];
  for (let i = 0; i < rl.length; i++) {
    const pt = rl[i];
    const c = track.sampleCenterline(pt.s);
    const maxD = Math.max(0.5, c.halfWidth - halfRibbon - 0.25);
    const d = Math.max(-maxD, Math.min(maxD, pt.d));
    samples.push({
      left: new THREE.Vector3(
        c.position.x + c.right.x * (d - halfRibbon),
        c.position.y,
        c.position.z + c.right.z * (d - halfRibbon),
      ),
      right: new THREE.Vector3(
        c.position.x + c.right.x * (d + halfRibbon),
        c.position.y,
        c.position.z + c.right.z * (d + halfRibbon),
      ),
      v: pt.s / 11,
    });
  }

  const mat = new THREE.MeshStandardMaterial({
    map: createContinuousRubberTexture(),
    transparent: true,
    opacity: 0.56,
    roughness: 0.42,
    metalness: 0.04,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });

  const mesh = new THREE.Mesh(buildRibbonGeometry(samples, true, 0.004), mat);
  mesh.name = 'racing-line-rubber';
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  return mesh;
}

/**
 * Merge all heavy braking-zone rubber marks into 1 single BufferGeometry (1 draw call).
 */
function buildBrakingRubberMarks(track: TrackQuery): THREE.Mesh | null {
  const rl = track.definition.racingLine;
  if (rl.length < 2) return null;

  const total = track.definition.totalLength;
  const n = rl.length;
  const segments: RacingLinePoint[][] = [];
  const visited = new Uint8Array(n);

  for (let i = 0; i < n; i++) {
    const prevIdx = (i - 1 + n) % n;
    if (rl[i].brakeZone && !rl[prevIdx].brakeZone && !visited[i]) {
      const seg: RacingLinePoint[] = [];
      let cur = i;
      while (rl[cur].brakeZone && !visited[cur]) {
        visited[cur] = 1;
        seg.push(rl[cur]);
        cur = (cur + 1) % n;
      }
      if (seg.length >= 2) {
        segments.push(seg);
      }
    }
  }

  if (segments.length === 0) return null;

  const leadInMeters = 26;
  const halfRibbon = 0.98;
  const parts: GeometryPart[] = [];

  for (const seg of segments) {
    const first = seg[0];
    const startS = wrapS(first.s - leadInMeters, total);
    const samples: RibbonSample[] = [];

    const leadSteps = 4;
    for (let k = 0; k < leadSteps; k++) {
      const frac = k / leadSteps;
      const s = wrapS(startS + leadInMeters * frac, total);
      const c = track.sampleCenterline(s);
      const maxD = Math.max(0.5, c.halfWidth - halfRibbon - 0.35);
      const d = Math.max(-maxD, Math.min(maxD, first.d * (0.4 + 0.6 * frac)));
      samples.push({
        left: new THREE.Vector3(
          c.position.x + c.right.x * (d - halfRibbon),
          c.position.y,
          c.position.z + c.right.z * (d - halfRibbon),
        ),
        right: new THREE.Vector3(
          c.position.x + c.right.x * (d + halfRibbon),
          c.position.y,
          c.position.z + c.right.z * (d + halfRibbon),
        ),
        v: 0,
      });
    }

    for (let k = 0; k < seg.length; k++) {
      const pt = seg[k];
      const c = track.sampleCenterline(pt.s);
      const maxD = Math.max(0.5, c.halfWidth - halfRibbon - 0.35);
      const d = Math.max(-maxD, Math.min(maxD, pt.d));
      samples.push({
        left: new THREE.Vector3(
          c.position.x + c.right.x * (d - halfRibbon),
          c.position.y,
          c.position.z + c.right.z * (d - halfRibbon),
        ),
        right: new THREE.Vector3(
          c.position.x + c.right.x * (d + halfRibbon),
          c.position.y,
          c.position.z + c.right.z * (d + halfRibbon),
        ),
        v: 0,
      });
    }

    const lastIdx = samples.length - 1;
    for (let i = 0; i < samples.length; i++) {
      samples[i].v = lastIdx > 0 ? i / lastIdx : 0;
    }

    parts.push({ geo: buildRibbonGeometry(samples, false, 0.007) });
  }

  const mergedGeo = mergeGeometryParts(parts, false);
  for (const p of parts) {
    p.geo.dispose();
  }

  const rubberMat = new THREE.MeshStandardMaterial({
    map: createRubberMarkTexture(),
    transparent: true,
    opacity: 0.74,
    roughness: 0.48,
    metalness: 0.0,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  const mesh = new THREE.Mesh(mergedGeo, rubberMat);
  mesh.name = 'braking-rubber-marks';
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  return mesh;
}

/**
 * Merge all gravel traps into 1 single Mesh (1 draw call).
 */
function buildMergedGravelMesh(track: TrackQuery): THREE.Mesh | null {
  const gravelZones = track.definition.gravelZones ?? [];
  if (gravelZones.length === 0) return null;

  const total = track.definition.totalLength;
  const parts: GeometryPart[] = [];

  for (const gravel of gravelZones) {
    const span = zoneSpan(gravel.startS, gravel.endS, total);
    const steps = Math.max(4, Math.ceil(span / 2));
    const samples: RibbonSample[] = [];
    const sign = gravel.side === 'right' ? 1 : -1;
    const width = Math.abs(gravel.outerOffset - gravel.innerOffset);
    const uSpan = Math.max(1, width / 3.5);

    for (let i = 0; i <= steps; i++) {
      const dist = (span * i) / steps;
      const s = wrapS(gravel.startS + dist, total);
      const c = track.sampleCenterline(s);
      const innerD = sign * (c.halfWidth + gravel.innerOffset);
      const outerD = sign * (c.halfWidth + gravel.outerOffset);
      const dMin = Math.min(innerD, outerD);
      const dMax = Math.max(innerD, outerD);

      samples.push({
        left: new THREE.Vector3(
          c.position.x + c.right.x * dMin,
          c.position.y,
          c.position.z + c.right.z * dMin,
        ),
        right: new THREE.Vector3(
          c.position.x + c.right.x * dMax,
          c.position.y,
          c.position.z + c.right.z * dMax,
        ),
        v: dist / 3.5,
      });
    }

    parts.push({ geo: buildRibbonGeometry(samples, false, -0.008, uSpan) });
  }

  const mergedGeo = mergeGeometryParts(parts, false);
  for (const p of parts) {
    p.geo.dispose();
  }

  const gravelTex = createGravelTextures();
  const gravelMat = new THREE.MeshStandardMaterial({
    map: gravelTex.map,
    normalMap: gravelTex.normalMap,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughness: 0.96,
    metalness: 0.0,
  });

  const mesh = new THREE.Mesh(mergedGeo, gravelMat);
  mesh.name = 'gravel-zones';
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  return mesh;
}

/**
 * 3D Beveled Red/White FIA Curbs (sloped inner bevel 0 -> +0.068m crest -> grooved outer bevel -> -0.005m).
 * All kerb zones merged into 1 single Mesh (1 draw call).
 */
function buildMergedBeveledKerbsMesh(track: TrackQuery): THREE.Mesh | null {
  const kerbs = track.definition.kerbZones;
  if (kerbs.length === 0) return null;

  const total = track.definition.totalLength;
  const parts: GeometryPart[] = [];

  for (const kerb of kerbs) {
    const span = zoneSpan(kerb.startS, kerb.endS, total);
    const steps = Math.max(8, Math.ceil(span / 1.4));
    const w = kerb.width;
    const baseOff = -0.10;
    const profile: ProfilePoint[] = [
      { dOff: baseOff, y: 0.0, u: 0.0 },
      { dOff: baseOff + w * 0.22, y: 0.068, u: 0.22 },
      { dOff: baseOff + w * 0.66, y: 0.068, u: 0.66 },
      { dOff: baseOff + w * 0.85, y: 0.032, u: 0.85 },
      { dOff: baseOff + w, y: -0.005, u: 1.0 },
    ];

    parts.push({
      geo: buildExtrudedProfileGeometry(
        track,
        kerb.side,
        kerb.startS,
        span,
        steps,
        false,
        profile,
        2.0,
        1.8,
      ),
    });
  }

  const mergedGeo = mergeGeometryParts(parts, false);
  for (const p of parts) {
    p.geo.dispose();
  }

  const kerbTex = createKerbTextures();
  const kerbMat = new THREE.MeshStandardMaterial({
    map: kerbTex.map,
    normalMap: kerbTex.normalMap,
    normalScale: new THREE.Vector2(0.75, 0.75),
    roughnessMap: kerbTex.roughnessMap,
    roughness: 1.0,
    metalness: 0.04,
  });

  const mesh = new THREE.Mesh(mergedGeo, kerbMat);
  mesh.name = 'fia-kerbs-3d';
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  return mesh;
}

/**
 * FIA Painted Green (#245c38) & Dark-Grey Asphalt Runoff Aprons strictly outside corner kerb edges
 * (|d| >= halfWidth + kerb.width - 0.10 up to gravel/barrier margin, zero asphalt intrusion).
 * Merged into 1 mesh per material (2 draw calls total).
 */
function buildRunoffAprons(track: TrackQuery): THREE.Mesh[] {
  const kerbs = track.definition.kerbZones;
  if (kerbs.length === 0) return [];

  const total = track.definition.totalLength;
  const barrierOffset = track.definition.barrierOffset ?? 8;
  const gravelZones = track.definition.gravelZones ?? [];

  const greenParts: GeometryPart[] = [];
  const greyParts: GeometryPart[] = [];

  const findGravelAt = (side: 'left' | 'right', s: number): GravelZone | null => {
    for (const g of gravelZones) {
      if (g.side === side && isSInZone(s, g.startS, g.endS, total, 1.5)) {
        return g;
      }
    }
    return null;
  };

  for (const kerb of kerbs) {
    const padS = 3.0;
    const startS = wrapS(kerb.startS - padS, total);
    const span = zoneSpan(kerb.startS, kerb.endS, total) + padS * 2;
    const steps = Math.max(8, Math.ceil(span / 2.2));
    const sign = kerb.side === 'right' ? 1 : -1;
    const kerbOuter = Math.max(1.05, kerb.width - 0.10);

    // 1) FIA painted green verge immediately outside the kerb
    const greenSamples: RibbonSample[] = [];
    for (let i = 0; i <= steps; i++) {
      const dist = (span * i) / steps;
      const s = wrapS(startS + dist, total);
      const c = track.sampleCenterline(s);
      const gravel = findGravelAt(kerb.side, s);
      const outerOff = gravel
        ? Math.max(kerbOuter + 0.35, Math.min(gravel.innerOffset + 0.15, kerbOuter + 2.1))
        : Math.min(barrierOffset - 0.55, kerbOuter + 2.1);

      const d0 = sign * (c.halfWidth + kerbOuter);
      const d1 = sign * (c.halfWidth + outerOff);
      const dMin = Math.min(d0, d1);
      const dMax = Math.max(d0, d1);

      greenSamples.push({
        left: new THREE.Vector3(
          c.position.x + c.right.x * dMin,
          c.position.y,
          c.position.z + c.right.z * dMin,
        ),
        right: new THREE.Vector3(
          c.position.x + c.right.x * dMax,
          c.position.y,
          c.position.z + c.right.z * dMax,
        ),
        v: dist / 4.0,
      });
    }
    greenParts.push({ geo: buildRibbonGeometry(greenSamples, false, -0.006, 1.5) });

    // 2) Dark-grey tarmac runoff apron outside the green verge up to barrier perimeter
    // Skip any sub-steps already occupied by a gravel trap on the same side
    let greyRun: RibbonSample[] = [];
    const flushGrey = (): void => {
      if (greyRun.length >= 2) {
        greyParts.push({ geo: buildRibbonGeometry(greyRun, false, -0.011, 2.2) });
      }
      greyRun = [];
    };

    const greyInner = kerbOuter + 1.95;
    const greyOuter = barrierOffset - 0.42;
    if (greyOuter - greyInner > 0.8) {
      for (let i = 0; i <= steps; i++) {
        const dist = (span * i) / steps;
        const s = wrapS(startS + dist, total);
        if (findGravelAt(kerb.side, s)) {
          flushGrey();
          continue;
        }
        const c = track.sampleCenterline(s);
        const d0 = sign * (c.halfWidth + greyInner);
        const d1 = sign * (c.halfWidth + greyOuter);
        const dMin = Math.min(d0, d1);
        const dMax = Math.max(d0, d1);

        greyRun.push({
          left: new THREE.Vector3(
            c.position.x + c.right.x * dMin,
            c.position.y,
            c.position.z + c.right.z * dMin,
          ),
          right: new THREE.Vector3(
            c.position.x + c.right.x * dMax,
            c.position.y,
            c.position.z + c.right.z * dMax,
          ),
          v: dist / 5.0,
        });
      }
      flushGrey();
    }
  }

  const meshes: THREE.Mesh[] = [];

  if (greenParts.length > 0) {
    const mergedGreen = mergeGeometryParts(greenParts, false);
    for (const p of greenParts) p.geo.dispose();
    const greenMat = new THREE.MeshStandardMaterial({
      map: createRunoffApronTexture('green'),
      roughness: 0.86,
      metalness: 0.02,
    });
    const greenMesh = new THREE.Mesh(mergedGreen, greenMat);
    greenMesh.name = 'runoff-apron-green';
    greenMesh.castShadow = false;
    greenMesh.receiveShadow = true;
    meshes.push(greenMesh);
  }

  if (greyParts.length > 0) {
    const mergedGrey = mergeGeometryParts(greyParts, false);
    for (const p of greyParts) p.geo.dispose();
    const greyMat = new THREE.MeshStandardMaterial({
      map: createRunoffApronTexture('grey'),
      roughness: 0.88,
      metalness: 0.03,
    });
    const greyMesh = new THREE.Mesh(mergedGrey, greyMat);
    greyMesh.name = 'runoff-apron-grey';
    greyMesh.castShadow = false;
    greyMesh.receiveShadow = true;
    meshes.push(greyMesh);
  }

  return meshes;
}

/**
 * Create a single merged geometry for a 3-tire vertical FIA barrier stack
 * via LatheGeometry (128 tris per 3-tire stack, crisp sidewalls + recessed top well).
 */
function createTireStackGeometry(): THREE.BufferGeometry {
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(0.32, 0.00),
    new THREE.Vector2(0.38, 0.11),
    new THREE.Vector2(0.28, 0.23),
    new THREE.Vector2(0.38, 0.35),
    new THREE.Vector2(0.28, 0.47),
    new THREE.Vector2(0.38, 0.60),
    new THREE.Vector2(0.22, 0.70),
    new THREE.Vector2(0.15, 0.56),
    new THREE.Vector2(0.00, 0.56),
  ];
  const geo = new THREE.LatheGeometry(pts, 8);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Corrugated Armco W-Beam Guardrail, Chamfered Concrete Jersey Base, Instanced Steel Posts,
 * Strengthened FIA Catch Fence (taller/denser along main straight & grandstand/gravel zones),
 * and Dual-Color FIA Tire Barriers (red/white along gravel zones + black/yellow at outer corners).
 * ALL meshes strictly have castShadow = false.
 */
function buildLayeredBarriers(track: TrackQuery, steps: number): THREE.Group {
  const group = new THREE.Group();
  group.name = 'track-barriers';
  const total = track.definition.totalLength;
  const barrierOffset = track.definition.barrierOffset ?? 8;
  const gravelZones = track.definition.gravelZones ?? [];

  // 1) Chamfered Concrete Jersey Base Barrier (left + right merged into 1 draw call)
  const jerseyProfile: ProfilePoint[] = [
    { dOff: barrierOffset - 0.04, y: 0.0, u: 0.0 },
    { dOff: barrierOffset + 0.02, y: 0.20, u: 0.22 },
    { dOff: barrierOffset + 0.09, y: 0.62, u: 0.55 },
    { dOff: barrierOffset + 0.34, y: 0.62, u: 0.78 },
    { dOff: barrierOffset + 0.40, y: 0.0, u: 1.0 },
  ];
  const concreteParts: GeometryPart[] = [
    { geo: buildExtrudedProfileGeometry(track, 'left', 0, total, steps, true, jerseyProfile, 10) },
    { geo: buildExtrudedProfileGeometry(track, 'right', 0, total, steps, true, jerseyProfile, 10) },
  ];
  const concreteGeo = mergeGeometryParts(concreteParts, false);
  for (const p of concreteParts) p.geo.dispose();

  const concreteMat = new THREE.MeshStandardMaterial({
    map: createConcreteBarrierTexture(),
    roughness: 0.88,
    metalness: 0.04,
  });
  const concreteMesh = new THREE.Mesh(concreteGeo, concreteMat);
  concreteMesh.name = 'barrier-concrete-base';
  concreteMesh.castShadow = false;
  concreteMesh.receiveShadow = false;
  group.add(concreteMesh);

  // 2) Corrugated Metallic Armco W-Beam Guardrail (left + right merged into 1 draw call)
  const armcoProfile: ProfilePoint[] = [
    { dOff: barrierOffset + 0.01, y: 0.66, u: 0.0 },
    { dOff: barrierOffset + 0.01, y: 1.16, u: 1.0 },
    { dOff: barrierOffset + 0.14, y: 1.16, u: 0.92 },
    { dOff: barrierOffset + 0.14, y: 0.66, u: 0.08 },
  ];
  const armcoParts: GeometryPart[] = [
    { geo: buildExtrudedProfileGeometry(track, 'left', 0, total, steps, true, armcoProfile, 5.5) },
    { geo: buildExtrudedProfileGeometry(track, 'right', 0, total, steps, true, armcoProfile, 5.5) },
  ];
  const armcoGeo = mergeGeometryParts(armcoParts, false);
  for (const p of armcoParts) p.geo.dispose();

  const armcoTex = createArmcoTextures();
  const armcoMat = new THREE.MeshStandardMaterial({
    map: armcoTex.map,
    normalMap: armcoTex.normalMap,
    normalScale: new THREE.Vector2(1.45, 1.45),
    roughness: 0.34,
    metalness: 0.78,
  });
  const armcoMesh = new THREE.Mesh(armcoGeo, armcoMat);
  armcoMesh.name = 'barrier-armco-rail';
  armcoMesh.castShadow = false;
  armcoMesh.receiveShadow = false;
  group.add(armcoMesh);

  // 3) Instanced Galvanized Steel Armco Support Posts (1 draw call)
  const armcoPostsPerSide = Math.max(40, Math.floor(total / 5.5));
  const armcoPostGeo = new THREE.BoxGeometry(0.09, 1.14, 0.08);
  const armcoPostMat = new THREE.MeshStandardMaterial({
    color: '#6b7785',
    roughness: 0.42,
    metalness: 0.78,
  });
  const armcoPostsMesh = new THREE.InstancedMesh(armcoPostGeo, armcoPostMat, armcoPostsPerSide * 2);
  armcoPostsMesh.name = 'barrier-armco-posts';
  armcoPostsMesh.castShadow = false;
  armcoPostsMesh.receiveShadow = false;

  const dummy = new THREE.Object3D();
  let armcoPostIdx = 0;
  for (const side of ['left', 'right'] as const) {
    const sign = side === 'right' ? 1 : -1;
    for (let i = 0; i < armcoPostsPerSide; i++) {
      const s = (i / armcoPostsPerSide) * total;
      const c = track.sampleCenterline(s);
      const d = sign * (c.halfWidth + barrierOffset + 0.19);
      const yaw = Math.atan2(c.tangent.x, c.tangent.z);
      dummy.position.set(
        c.position.x + c.right.x * d,
        c.position.y + 0.57,
        c.position.z + c.right.z * d,
      );
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      armcoPostsMesh.setMatrixAt(armcoPostIdx++, dummy.matrix);
    }
  }
  armcoPostsMesh.instanceMatrix.needsUpdate = true;
  group.add(armcoPostsMesh);

  // 4) FIA Catch Fence: Merged Post + Inward Overhang Arm (1 DC) + AlphaTest Wire Panels (1 DC)
  // Extra dense & tall along main straight and outer grandstand / gravel-trap zones.
  const isTallDenseZone = (side: 'left' | 'right', s: number): boolean => {
    // Main straight (both pit & grandstand sides)
    if (s < 285 || s > total - 175) return true;
    // Gravel-trap & spectator outer corner zones
    for (const g of gravelZones) {
      if (g.side === side && isSInZone(s, g.startS, g.endS, total, 18)) {
        return true;
      }
    }
    return false;
  };

  // Single unit catch-fence post + inward-angled top arm geometry (local +X points inward when yaw faces +tangent on right side)
  const postVertical = new THREE.BoxGeometry(0.11, 2.35, 0.11);
  postVertical.translate(0, 1.175, 0);
  const postArm = new THREE.BoxGeometry(0.46, 0.08, 0.08);
  const armMat4 = new THREE.Matrix4()
    .makeTranslation(0.17, 2.42, 0)
    .multiply(new THREE.Matrix4().makeRotationZ(0.48));
  const catchPostGeo = mergeGeometryParts(
    [
      { geo: postVertical },
      { geo: postArm, matrix: armMat4 },
    ],
    false,
  );
  postVertical.dispose();
  postArm.dispose();

  const fenceBaseHeight = 1.22;
  const panelGeo = new THREE.PlaneGeometry(1, fenceBaseHeight);
  panelGeo.rotateY(Math.PI / 2);

  const postMat = new THREE.MeshStandardMaterial({
    color: '#34404e',
    roughness: 0.42,
    metalness: 0.74,
  });
  const fenceMat = new THREE.MeshStandardMaterial({
    map: createCatchFenceTexture(),
    transparent: false,
    alphaTest: 0.42,
    roughness: 0.36,
    metalness: 0.58,
    side: THREE.DoubleSide,
    depthWrite: true,
  });

  const postMatrices: THREE.Matrix4[] = [];
  const panelMatrices: THREE.Matrix4[] = [];

  for (const side of ['left', 'right'] as const) {
    const sign = side === 'right' ? 1 : -1;
    const pts: Array<{ x: number; y: number; z: number; scaleY: number }> = [];

    let curS = 0;
    while (curS < total - 2.5) {
      const tall = isTallDenseZone(side, curS);
      const step = tall ? 5.6 : 8.6;
      const c = track.sampleCenterline(curS);
      const d = sign * (c.halfWidth + barrierOffset + 0.28);
      const wx = c.position.x + c.right.x * d;
      const wy = c.position.y;
      const wz = c.position.z + c.right.z * d;
      const yaw = Math.atan2(c.tangent.x, c.tangent.z);
      const scaleY = tall ? 1.32 : 1.0;

      pts.push({ x: wx, y: wy, z: wz, scaleY });

      // On right side (+right = -localX for yaw), +localX points inward toward track (-c.right).
      // On left side, rotating yaw by +PI flips +localX to point inward toward track (+c.right).
      dummy.position.set(wx, wy, wz);
      dummy.rotation.set(0, side === 'right' ? yaw : yaw + Math.PI, 0);
      dummy.scale.set(1, scaleY, 1);
      dummy.updateMatrix();
      postMatrices.push(dummy.matrix.clone());

      curS += step;
    }

    const ptCount = pts.length;
    for (let i = 0; i < ptCount; i++) {
      const p0 = pts[i];
      const p1 = pts[(i + 1) % ptCount];
      const dx = p1.x - p0.x;
      const dy = p1.y - p0.y;
      const dz = p1.z - p0.z;
      const segLen = Math.hypot(dx, dz);
      const segYaw = Math.atan2(dx, dz);
      const pitch = -Math.atan2(dy, Math.max(0.01, segLen));
      const panelScaleY = Math.min(p0.scaleY, p1.scaleY);
      const panelH = fenceBaseHeight * panelScaleY;

      dummy.position.set(
        (p0.x + p1.x) * 0.5,
        (p0.y + p1.y) * 0.5 + 1.15 + panelH * 0.5,
        (p0.z + p1.z) * 0.5,
      );
      dummy.rotation.set(pitch, segYaw, 0);
      dummy.scale.set(1, panelScaleY, Math.max(0.2, segLen));
      dummy.updateMatrix();
      panelMatrices.push(dummy.matrix.clone());
    }
  }

  const postsMesh = new THREE.InstancedMesh(catchPostGeo, postMat, postMatrices.length);
  postsMesh.name = 'catch-fence-posts';
  postsMesh.castShadow = false;
  postsMesh.receiveShadow = false;
  for (let i = 0; i < postMatrices.length; i++) {
    postsMesh.setMatrixAt(i, postMatrices[i]);
  }
  postsMesh.instanceMatrix.needsUpdate = true;

  const panelsMesh = new THREE.InstancedMesh(panelGeo, fenceMat, panelMatrices.length);
  panelsMesh.name = 'catch-fence-panels';
  panelsMesh.castShadow = false;
  panelsMesh.receiveShadow = false;
  for (let i = 0; i < panelMatrices.length; i++) {
    panelsMesh.setMatrixAt(i, panelMatrices[i]);
  }
  panelsMesh.instanceMatrix.needsUpdate = true;
  group.add(postsMesh, panelsMesh);

  // 5) Dual-Color FIA Tire Barriers (1 InstancedMesh via instanceColor, castShadow = false):
  //    - Red / White alternating stacks along gravel trap outer perimeters
  //    - Black / FIA Yellow alternating stacks along heavy-braking / hairpin / corner outer walls
  interface TirePlacement {
    matrix: THREE.Matrix4;
    colorHex: number;
  }
  const tirePlacements: TirePlacement[] = [];

  const isCoveredByGravel = (side: 'left' | 'right', s: number): boolean => {
    for (const g of gravelZones) {
      if (g.side === side && isSInZone(s, g.startS, g.endS, total, 4.0)) {
        return true;
      }
    }
    return false;
  };

  // 5a) Red/White tire walls along all gravel zones
  for (const gravel of gravelZones) {
    const span = zoneSpan(gravel.startS, gravel.endS, total);
    const stackCount = Math.max(4, Math.floor(span / 1.15));
    const sign = gravel.side === 'right' ? 1 : -1;
    const radialOffset = Math.max(gravel.outerOffset + 0.10, barrierOffset - 0.45);

    for (let i = 0; i <= stackCount; i++) {
      const s = wrapS(gravel.startS + (span * i) / stackCount, total);
      const c = track.sampleCenterline(s);
      const d = sign * (c.halfWidth + radialOffset);
      dummy.position.set(
        c.position.x + c.right.x * d,
        c.position.y,
        c.position.z + c.right.z * d,
      );
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      const colorHex = Math.floor(i / 2) % 2 === 0 ? 0xd62828 : 0xe2e7ee;
      tirePlacements.push({ matrix: dummy.matrix.clone(), colorHex });
    }
  }

  // 5b) Black/Yellow FIA tire walls along outer heavy-braking & high-curvature corners
  const rl = track.definition.racingLine;
  const isBrakingNear = (s: number): boolean => {
    for (let i = 0; i < rl.length; i++) {
      if (!rl[i].brakeZone) continue;
      let ds = Math.abs(rl[i].s - s);
      if (ds > total * 0.5) ds = total - ds;
      if (ds < 14) return true;
    }
    return false;
  };

  for (const side of ['left', 'right'] as const) {
    const sign = side === 'right' ? 1 : -1;
    const outerRadius = barrierOffset - 0.45;
    let blockIdx = 0;
    let inRun = false;

    for (let s = 0; s < total - 0.5; s += 1.25) {
      if (isCoveredByGravel(side, s)) {
        inRun = false;
        continue;
      }
      const c = track.sampleCenterline(s);
      // Outer side of turn: right turn (curvature > 0) has outer wall on left; left turn (< 0) has outer wall on right
      const isOuterOfCorner =
        (side === 'left' && c.curvature > 0.0105) ||
        (side === 'right' && c.curvature < -0.0105);
      const isOuterOfBraking =
        isBrakingNear(s) &&
        ((side === 'left' && c.curvature > 0.0045) ||
          (side === 'right' && c.curvature < -0.0045));

      if (isOuterOfCorner || isOuterOfBraking) {
        if (!inRun) {
          inRun = true;
          blockIdx = 0;
        }
        const d = sign * (c.halfWidth + outerRadius);
        dummy.position.set(
          c.position.x + c.right.x * d,
          c.position.y,
          c.position.z + c.right.z * d,
        );
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        const colorHex = Math.floor(blockIdx / 2) % 2 === 0 ? 0x1e232a : 0xf2be1a;
        tirePlacements.push({ matrix: dummy.matrix.clone(), colorHex });
        blockIdx++;
      } else {
        inRun = false;
      }
    }
  }

  if (tirePlacements.length > 0) {
    const tireStackGeo = createTireStackGeometry();
    const tireMat = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      roughness: 0.80,
      metalness: 0.04,
    });
    const tireWallMesh = new THREE.InstancedMesh(tireStackGeo, tireMat, tirePlacements.length);
    tireWallMesh.name = 'tire-barriers';
    tireWallMesh.castShadow = false;
    tireWallMesh.receiveShadow = false;

    const colorTmp = new THREE.Color();
    for (let i = 0; i < tirePlacements.length; i++) {
      tireWallMesh.setMatrixAt(i, tirePlacements[i].matrix);
      colorTmp.setHex(tirePlacements[i].colorHex);
      tireWallMesh.setColorAt(i, colorTmp);
    }
    tireWallMesh.instanceMatrix.needsUpdate = true;
    if (tireWallMesh.instanceColor) {
      tireWallMesh.instanceColor.needsUpdate = true;
    }
    group.add(tireWallMesh);
  }

  return group;
}

/**
 * Build 8 staggered FIA U-shaped starting grid boxes behind s = 0 merged into 1 BufferGeometry.
 */
function buildStartingGridBoxes(track: TrackQuery): THREE.Mesh {
  const total = track.definition.totalLength;
  const parts: GeometryPart[] = [];

  const boxHalfW = 1.12;
  const frontThickness = 0.18;
  const sideLen = 1.25;
  const sideThickness = 0.15;

  const frontBarGeo = new THREE.PlaneGeometry(boxHalfW * 2, frontThickness);
  frontBarGeo.rotateX(-Math.PI / 2);
  const sideBarGeo = new THREE.PlaneGeometry(sideThickness, sideLen);
  sideBarGeo.rotateX(-Math.PI / 2);

  const dummy = new THREE.Object3D();

  for (let slot = 0; slot < 8; slot++) {
    const sBack = wrapS(total - (6.0 + slot * 6.5), total);
    const c = track.sampleCenterline(sBack);
    const yaw = Math.atan2(c.tangent.x, c.tangent.z);
    const maxOffset = Math.max(0.5, c.halfWidth - boxHalfW - 0.65);
    const latOffset = (slot % 2 === 0 ? 1 : -1) * Math.min(2.15, maxOffset);

    const cx = c.position.x + c.right.x * latOffset;
    const cy = c.position.y + 0.015;
    const cz = c.position.z + c.right.z * latOffset;

    // Front stop bar
    dummy.position.set(cx, cy, cz);
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    parts.push({ geo: frontBarGeo, matrix: dummy.matrix.clone() });

    // Left & right side bracket lines extending backward from front bar ends
    const backHalf = sideLen * 0.5 + frontThickness * 0.5 - 0.02;
    for (const sideSign of [-1, 1] as const) {
      const sideLat = sideSign * (boxHalfW - sideThickness * 0.5);
      dummy.position.set(
        cx + c.right.x * sideLat - c.tangent.x * backHalf,
        cy,
        cz + c.right.z * sideLat - c.tangent.z * backHalf,
      );
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      parts.push({ geo: sideBarGeo, matrix: dummy.matrix.clone() });
    }
  }

  const mergedGeo = mergeGeometryParts(parts, false);
  frontBarGeo.dispose();
  sideBarGeo.dispose();

  const gridMat = new THREE.MeshStandardMaterial({
    color: '#e4e9f0',
    roughness: 0.62,
    metalness: 0.02,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });

  const mesh = new THREE.Mesh(mergedGeo, gridMat);
  mesh.name = 'starting-grid-boxes';
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  return mesh;
}

/**
 * Start/Finish Steel Space-Frame Truss Gantry with live 5-light FIA countdown pods,
 * checkered start line, and 8 staggered FIA U-shaped starting grid boxes.
 * CRITICAL SHADOW RULE: Structural steel truss, plinths, banners, and light-bar/pod housings
 * castShadow = true; checkered line, starting grid, and emissive bulbs castShadow = false.
 */
function buildStartGantry(track: TrackQuery): {
  gantry: THREE.Group;
  lightMats: THREE.MeshStandardMaterial[];
} {
  const gantry = new THREE.Group();
  gantry.name = 'start-gantry';
  const c = track.sampleCenterline(0);
  const halfSpan = c.halfWidth + 2.4;
  const spanWidth = halfSpan * 2;
  const yaw = Math.atan2(c.tangent.x, c.tangent.z);

  gantry.position.set(c.position.x, c.position.y, c.position.z);
  gantry.rotation.y = yaw;

  // Checkered start/finish line (castShadow = false, receiveShadow = true)
  const lineGeo = new THREE.PlaneGeometry(c.halfWidth * 2, 2.2);
  lineGeo.rotateX(-Math.PI / 2);
  const lineMat = new THREE.MeshStandardMaterial({
    map: createCheckeredTexture(),
    roughness: 0.68,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const lineMesh = new THREE.Mesh(lineGeo, lineMat);
  lineMesh.name = 'start-finish-line';
  lineMesh.position.y = 0.018;
  lineMesh.castShadow = false;
  lineMesh.receiveShadow = true;
  gantry.add(lineMesh);

  // Separate opaque shadow-casting structural group so batchGroupByMaterial enables castShadow = true
  const structureGroup = new THREE.Group();
  structureGroup.name = 'gantry-structure';

  // Truss bridge placed +8m ahead of s=0 so 5 red bulbs stay well inside Chase camera frustum
  const gantryZ = 8.0;
  const steelMat = new THREE.MeshStandardMaterial({
    color: '#2b3948',
    roughness: 0.34,
    metalness: 0.80,
  });
  const navyMat = new THREE.MeshStandardMaterial({
    color: '#16324f',
    roughness: 0.36,
    metalness: 0.55,
  });

  // Left & right twin-column steel truss towers with concrete/navy plinths
  const plinthGeo = new THREE.BoxGeometry(1.05, 0.58, 1.45);
  const colGeo = new THREE.BoxGeometry(0.14, 5.25, 0.14);
  const towerBraceGeo = new THREE.BoxGeometry(0.10, 0.10, 0.96);
  const towerDiagLen = Math.hypot(0.84, 1.2);
  const towerDiagGeo = new THREE.BoxGeometry(0.07, towerDiagLen, 0.07);
  const towerDiagAngle = Math.atan2(0.84, 1.2);

  for (const side of [1, -1] as const) {
    const px = side * halfSpan;
    const plinth = new THREE.Mesh(plinthGeo, navyMat);
    plinth.position.set(px, 0.29, gantryZ);
    structureGroup.add(plinth);

    for (const zOff of [-0.42, 0.42]) {
      for (const xOff of [-0.25, 0.25]) {
        const col = new THREE.Mesh(colGeo, steelMat);
        col.position.set(px + xOff, 2.88, gantryZ + zOff);
        structureGroup.add(col);
      }
    }

    const levels = [1.4, 2.6, 3.8, 5.0];
    for (let li = 0; li < levels.length; li++) {
      const h = levels[li];
      for (const xOff of [-0.25, 0.25]) {
        const brace = new THREE.Mesh(towerBraceGeo, steelMat);
        brace.position.set(px + xOff, h, gantryZ);
        structureGroup.add(brace);

        if (li < levels.length - 1) {
          const diag = new THREE.Mesh(towerDiagGeo, steelMat);
          diag.position.set(px + xOff, h + 0.6, gantryZ);
          diag.rotation.x = (li % 2 === 0 ? 1 : -1) * towerDiagAngle;
          structureGroup.add(diag);
        }
      }
    }
  }

  // Space-frame overhead truss bridge (upper + lower chords + diagonal web members + cross-ties)
  const chordGeo = new THREE.BoxGeometry(spanWidth + 0.85, 0.14, 0.14);
  const lowerY = 4.25;
  const upperY = 5.38;
  for (const zOff of [-0.42, 0.42]) {
    const lowerChord = new THREE.Mesh(chordGeo, steelMat);
    lowerChord.position.set(0, lowerY, gantryZ + zOff);
    const upperChord = new THREE.Mesh(chordGeo, steelMat);
    upperChord.position.set(0, upperY, gantryZ + zOff);
    structureGroup.add(lowerChord, upperChord);
  }

  const bayCount = 12;
  const bayWidth = spanWidth / bayCount;
  const vStrutGeo = new THREE.BoxGeometry(0.08, upperY - lowerY, 0.08);
  const diagLen = Math.hypot(bayWidth, upperY - lowerY);
  const diagGeo = new THREE.BoxGeometry(0.07, diagLen, 0.07);
  const diagAngle = Math.atan2(bayWidth, upperY - lowerY);
  const crossTieGeo = new THREE.BoxGeometry(0.08, 0.08, 0.92);

  for (let i = 0; i <= bayCount; i++) {
    const bx = -halfSpan + i * bayWidth;
    for (const zOff of [-0.42, 0.42]) {
      const vStrut = new THREE.Mesh(vStrutGeo, steelMat);
      vStrut.position.set(bx, (lowerY + upperY) * 0.5, gantryZ + zOff);
      structureGroup.add(vStrut);
    }
    const crossTieTop = new THREE.Mesh(crossTieGeo, steelMat);
    crossTieTop.position.set(bx, upperY, gantryZ);
    const crossTieBot = new THREE.Mesh(crossTieGeo, steelMat);
    crossTieBot.position.set(bx, lowerY, gantryZ);
    structureGroup.add(crossTieTop, crossTieBot);

    if (i < bayCount) {
      const midX = bx + bayWidth * 0.5;
      const sign = i % 2 === 0 ? 1 : -1;
      for (const zOff of [-0.42, 0.42]) {
        const diag = new THREE.Mesh(diagGeo, steelMat);
        diag.position.set(midX, (lowerY + upperY) * 0.5, gantryZ + zOff);
        diag.rotation.z = sign * diagAngle;
        structureGroup.add(diag);
      }
    }
  }

  // Overhead series banners mounted on front & rear truss faces (<= 1024px)
  const bannerMat = new THREE.MeshStandardMaterial({
    map: createGantryBannerTexture(),
    roughness: 0.40,
    metalness: 0.14,
  });
  const bannerGeo = new THREE.BoxGeometry(spanWidth - 0.6, 0.90, 0.06);
  const frontBanner = new THREE.Mesh(bannerGeo, bannerMat);
  frontBanner.position.set(0, (lowerY + upperY) * 0.5, gantryZ - 0.48);
  const rearBanner = new THREE.Mesh(bannerGeo, bannerMat);
  rearBanner.position.set(0, (lowerY + upperY) * 0.5, gantryZ + 0.48);
  structureGroup.add(frontBanner, rearBanner);

  // 5-light FIA starting light bar & pods with sun visors facing approaching cars (-Z)
  const lightBar = new THREE.Mesh(new THREE.BoxGeometry(3.65, 0.60, 0.36), steelMat);
  lightBar.position.set(0, 3.68, gantryZ - 0.16);
  structureGroup.add(lightBar);

  const podGeo = new THREE.BoxGeometry(0.46, 0.46, 0.25);
  const visorGeo = new THREE.BoxGeometry(0.48, 0.045, 0.24);
  const podMat = new THREE.MeshStandardMaterial({
    color: '#161a20',
    roughness: 0.36,
    metalness: 0.48,
  });
  const bulbGeo = new THREE.CircleGeometry(0.145, 20);
  const lightMats: THREE.MeshStandardMaterial[] = [];

  for (let i = 0; i < 5; i++) {
    const x = (i - 2) * 0.68;
    const pod = new THREE.Mesh(podGeo, podMat);
    pod.position.set(x, 3.66, gantryZ - 0.32);

    const visor = new THREE.Mesh(visorGeo, podMat);
    visor.position.set(x, 3.90, gantryZ - 0.45);
    structureGroup.add(pod, visor);

    const bulbMat = new THREE.MeshStandardMaterial({
      color: '#2a0808',
      emissive: '#ff1e1e',
      emissiveIntensity: 0.0,
      roughness: 0.20,
      metalness: 0.10,
    });
    lightMats.push(bulbMat);

    const bulb = new THREE.Mesh(bulbGeo, bulbMat);
    bulb.name = `gantry-light-bulb-${i}`;
    bulb.position.set(x, 3.66, gantryZ - 0.452);
    bulb.rotation.y = Math.PI;
    bulb.castShadow = false;
    bulb.receiveShadow = false;
    gantry.add(bulb);
  }

  // Batch all opaque structural gantry elements into 4 shadow-casting draw calls (castShadow = true!)
  batchGroupByMaterial(structureGroup, true, true);
  gantry.add(structureGroup);

  return { gantry, lightMats };
}

/**
 * Instanced 150m / 100m / 50m Brake Marker Boards (posts + frames + per-distance faces).
 * Slashes draw calls from ~3*N down to 5 InstancedMeshes total. ALL castShadow = false.
 */
function buildInstancedBrakeBoards(boards: readonly BrakeBoardPose[]): THREE.Group {
  const group = new THREE.Group();
  group.name = 'brake-boards';
  if (boards.length === 0) return group;

  const dummy = new THREE.Object3D();

  // 1) Twin steel support posts merged into 1 unit geometry -> 1 InstancedMesh
  const leftPost = new THREE.BoxGeometry(0.065, 1.38, 0.065);
  leftPost.translate(-0.34, 0.69, 0);
  const rightPost = new THREE.BoxGeometry(0.065, 1.38, 0.065);
  rightPost.translate(0.34, 0.69, 0);
  const twinPostGeo = mergeGeometryParts([{ geo: leftPost }, { geo: rightPost }], false);
  leftPost.dispose();
  rightPost.dispose();

  const postMat = new THREE.MeshStandardMaterial({
    color: '#2b3948',
    roughness: 0.44,
    metalness: 0.65,
  });
  const postsInst = new THREE.InstancedMesh(twinPostGeo, postMat, boards.length);
  postsInst.name = 'brake-board-posts';
  postsInst.castShadow = false;
  postsInst.receiveShadow = false;

  // 2) Navy steel frame backing -> 1 InstancedMesh
  const frameGeo = new THREE.BoxGeometry(1.04, 1.04, 0.055);
  frameGeo.translate(0, 1.48, 0);
  const frameMat = new THREE.MeshStandardMaterial({
    color: '#16324f',
    roughness: 0.48,
    metalness: 0.35,
  });
  const framesInst = new THREE.InstancedMesh(frameGeo, frameMat, boards.length);
  framesInst.name = 'brake-board-frames';
  framesInst.castShadow = false;
  framesInst.receiveShadow = false;

  // Group board transforms by distanceMeters for per-distance face InstancedMeshes
  const byDistance = new Map<number, THREE.Matrix4[]>();

  for (let i = 0; i < boards.length; i++) {
    const b = boards[i];
    dummy.position.set(b.position.x, b.position.y, b.position.z);
    dummy.rotation.set(0, b.yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();

    postsInst.setMatrixAt(i, dummy.matrix);
    framesInst.setMatrixAt(i, dummy.matrix);

    let list = byDistance.get(b.distanceMeters);
    if (!list) {
      list = [];
      byDistance.set(b.distanceMeters, list);
    }
    list.push(dummy.matrix.clone());
  }

  postsInst.instanceMatrix.needsUpdate = true;
  framesInst.instanceMatrix.needsUpdate = true;
  group.add(postsInst, framesInst);

  // 3) Double-sided front+rear distance face planes -> 1 InstancedMesh per unique distance (150/100/50m)
  const frontPlane = new THREE.PlaneGeometry(1.0, 1.0);
  frontPlane.translate(0, 1.48, 0.031);
  const backPlane = new THREE.PlaneGeometry(1.0, 1.0);
  backPlane.rotateY(Math.PI);
  backPlane.translate(0, 1.48, -0.031);
  const dualFaceGeo = mergeGeometryParts([{ geo: frontPlane }, { geo: backPlane }], false);
  frontPlane.dispose();
  backPlane.dispose();

  for (const [dist, matrices] of byDistance.entries()) {
    const faceMat = new THREE.MeshStandardMaterial({
      map: createBrakeBoardTexture(dist),
      roughness: 0.36,
      metalness: 0.06,
    });
    const faceInst = new THREE.InstancedMesh(dualFaceGeo, faceMat, matrices.length);
    faceInst.name = `brake-board-faces-${dist}`;
    faceInst.castShadow = false;
    faceInst.receiveShadow = false;
    for (let i = 0; i < matrices.length; i++) {
      faceInst.setMatrixAt(i, matrices[i]);
    }
    faceInst.instanceMatrix.needsUpdate = true;
    group.add(faceInst);
  }

  return group;
}

/**
 * Low Anti-Cut Apex Warning Bollards (~0.42m tall bright orange/white flexible FIA bollards)
 * along inner corner kerb outer edges (|d| >= halfWidth + 0.65 so cars on asphalt never clip them).
 * 1 InstancedMesh draw call, castShadow = false.
 */
function buildApexBollards(track: TrackQuery): THREE.InstancedMesh | null {
  const kerbs = track.definition.kerbZones;
  if (kerbs.length === 0) return null;

  const total = track.definition.totalLength;
  const dummy = new THREE.Object3D();
  const matrices: THREE.Matrix4[] = [];

  for (const kerb of kerbs) {
    const span = zoneSpan(kerb.startS, kerb.endS, total);
    const sign = kerb.side === 'right' ? 1 : -1;

    // Sample along kerb to check if it sits on the inside apex of a corner and find peak curvature
    const probes = Math.max(8, Math.ceil(span / 4));
    let peakCurv = 0;
    let peakDist = span * 0.5;
    for (let i = 0; i <= probes; i++) {
      const dist = (span * i) / probes;
      const c = track.sampleCenterline(wrapS(kerb.startS + dist, total));
      const signedInsideCurv = sign * c.curvature;
      if (signedInsideCurv > peakCurv) {
        peakCurv = signedInsideCurv;
        peakDist = dist;
      }
    }

    // Only place anti-cut bollards along genuine inner corner apex kerbs
    if (peakCurv < 0.0025) continue;

    const bollardCount = span > 55 ? 5 : 3;
    const spacing = Math.min(7.5, Math.max(4.5, (span * 0.42) / Math.max(1, bollardCount - 1)));
    const halfSpread = ((bollardCount - 1) * spacing) * 0.5;

    for (let k = 0; k < bollardCount; k++) {
      const dist = Math.max(2.0, Math.min(span - 2.0, peakDist - halfSpread + k * spacing));
      const s = wrapS(kerb.startS + dist, total);
      const c = track.sampleCenterline(s);
      // Strictly outside inner kerb edge (|d| >= halfWidth + 0.65, typically halfWidth + 1.35)
      const lateralD = sign * (c.halfWidth + Math.max(0.85, kerb.width + 0.05));
      dummy.position.set(
        c.position.x + c.right.x * lateralD,
        c.position.y,
        c.position.z + c.right.z * lateralD,
      );
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      matrices.push(dummy.matrix.clone());
    }
  }

  if (matrices.length === 0) return null;

  // Tapered 0.42m flexible bollard shaft + wider low rubber anchor disc
  const shaftGeo = new THREE.CylinderGeometry(0.042, 0.052, 0.42, 8);
  shaftGeo.translate(0, 0.21, 0);
  const baseGeo = new THREE.CylinderGeometry(0.095, 0.105, 0.035, 8);
  baseGeo.translate(0, 0.0175, 0);
  const baseUv = baseGeo.getAttribute('uv');
  if (baseUv) {
    for (let i = 0; i < baseUv.count; i++) {
      baseUv.setY(i, 0.05);
    }
    baseUv.needsUpdate = true;
  }
  const bollardGeo = mergeGeometryParts([{ geo: shaftGeo }, { geo: baseGeo }], false);
  shaftGeo.dispose();
  baseGeo.dispose();

  const bollardMat = new THREE.MeshStandardMaterial({
    map: createBollardTexture(),
    roughness: 0.36,
    metalness: 0.08,
  });

  const inst = new THREE.InstancedMesh(bollardGeo, bollardMat, matrices.length);
  inst.name = 'apex-bollards';
  inst.castShadow = false;
  inst.receiveShadow = false;
  for (let i = 0; i < matrices.length; i++) {
    inst.setMatrixAt(i, matrices[i]);
  }
  inst.instanceMatrix.needsUpdate = true;
  return inst;
}

export function buildTrackMesh(track: TrackQuery): TrackVisual {
  const root = new THREE.Group();
  root.name = 'track-root';

  const total = track.definition.totalLength;
  const barrierOffset = track.definition.barrierOffset ?? 8;
  const grassShoulderWidth = Math.max(18, barrierOffset + 11);
  const steps = Math.max(120, Math.ceil(total / 2));

  const asphaltSamples: RibbonSample[] = [];
  const leftLineSamples: RibbonSample[] = [];
  const rightLineSamples: RibbonSample[] = [];
  const leftGrassSamples: RibbonSample[] = [];
  const rightGrassSamples: RibbonSample[] = [];

  for (let i = 0; i < steps; i++) {
    const s = (i / steps) * total;
    const c = track.sampleCenterline(s);
    const hw = c.halfWidth;
    const vAsphalt = s / 14;
    const vGrass = s / 16;

    const pt = (d: number): THREE.Vector3 =>
      new THREE.Vector3(
        c.position.x + c.right.x * d,
        c.position.y,
        c.position.z + c.right.z * d,
      );

    asphaltSamples.push({ left: pt(-hw), right: pt(hw), v: vAsphalt });
    leftLineSamples.push({ left: pt(-hw + 0.05), right: pt(-hw + 0.24), v: vAsphalt });
    rightLineSamples.push({ left: pt(hw - 0.24), right: pt(hw - 0.05), v: vAsphalt });
    leftGrassSamples.push({ left: pt(-hw - grassShoulderWidth), right: pt(-hw), v: vGrass });
    rightGrassSamples.push({ left: pt(hw), right: pt(hw + grassShoulderWidth), v: vGrass });
  }

  // 1) 1024x1024 Seamless PBR Asphalt (1 DC)
  const asphaltTex = createAsphaltTextures();
  const asphaltGeo = buildRibbonGeometry(asphaltSamples, true, 0);
  const asphaltMat = new THREE.MeshStandardMaterial({
    map: asphaltTex.map,
    normalMap: asphaltTex.normalMap,
    normalScale: new THREE.Vector2(0.75, 0.75),
    roughnessMap: asphaltTex.roughnessMap,
    roughness: 1.0,
    metalness: 0.05,
    envMapIntensity: 0.9,
  });
  const asphaltMesh = new THREE.Mesh(asphaltGeo, asphaltMat);
  asphaltMesh.name = 'asphalt-surface';
  asphaltMesh.castShadow = false;
  asphaltMesh.receiveShadow = true;
  root.add(asphaltMesh);

  // 2) Continuous dark rubbered-in racing line (1 DC)
  const continuousRubber = buildContinuousRacingLineRubber(track);
  if (continuousRubber) {
    root.add(continuousRubber);
  }

  // 3) Merged heavy braking-zone rubber marks (1 DC)
  const brakingRubber = buildBrakingRubberMarks(track);
  if (brakingRubber) {
    root.add(brakingRubber);
  }

  // 4) Merged white track-limit lines (1 DC)
  const leftLineGeo = buildRibbonGeometry(leftLineSamples, true, 0.012);
  const rightLineGeo = buildRibbonGeometry(rightLineSamples, true, 0.012);
  const mergedLinesGeo = mergeGeometryParts([{ geo: leftLineGeo }, { geo: rightLineGeo }], false);
  leftLineGeo.dispose();
  rightLineGeo.dispose();

  const lineMat = new THREE.MeshStandardMaterial({
    color: '#e0e6ee',
    roughness: 0.62,
  });
  const trackLinesMesh = new THREE.Mesh(mergedLinesGeo, lineMat);
  trackLinesMesh.name = 'track-limit-lines';
  trackLinesMesh.castShadow = false;
  trackLinesMesh.receiveShadow = true;
  root.add(trackLinesMesh);

  // 5) Merged trackside grass shoulders (1 DC)
  const leftGrassGeo = buildRibbonGeometry(leftGrassSamples, true, -0.02);
  const rightGrassGeo = buildRibbonGeometry(rightGrassSamples, true, -0.02);
  const mergedGrassGeo = mergeGeometryParts([{ geo: leftGrassGeo }, { geo: rightGrassGeo }], false);
  leftGrassGeo.dispose();
  rightGrassGeo.dispose();

  const grassMat = new THREE.MeshStandardMaterial({
    map: createGrassTexture(),
    roughness: 0.95,
    metalness: 0.0,
  });
  const grassMesh = new THREE.Mesh(mergedGrassGeo, grassMat);
  grassMesh.name = 'track-grass-shoulders';
  grassMesh.castShadow = false;
  grassMesh.receiveShadow = true;
  root.add(grassMesh);

  // 6) Merged physics-aligned gravel traps (1 DC)
  const gravelMesh = buildMergedGravelMesh(track);
  if (gravelMesh) {
    root.add(gravelMesh);
  }

  // 7) Merged 3D Beveled Red/White FIA Curbs (1 DC)
  const kerbsMesh = buildMergedBeveledKerbsMesh(track);
  if (kerbsMesh) {
    root.add(kerbsMesh);
  }

  // 8-9) Merged FIA Green & Dark-Grey Runoff Aprons (2 DCs)
  for (const apron of buildRunoffAprons(track)) {
    root.add(apron);
  }

  // 10-15) Corrugated Armco, Jersey Concrete Base, Catch Fence & Dual-Color Tire Walls (6 DCs)
  root.add(buildLayeredBarriers(track, steps));

  // 16) 8 Staggered FIA U-shaped Starting Grid Boxes (1 DC)
  root.add(buildStartingGridBoxes(track));

  // 17-26) Start Truss Gantry (castShadow = true), Checkered Line & 5 Countdown Bulbs (10 DCs)
  const { gantry, lightMats } = buildStartGantry(track);
  root.add(gantry);

  // 27-31) Instanced 150/100/50m Brake Marker Boards (5 DCs)
  root.add(buildInstancedBrakeBoards(track.definition.brakeBoards));

  // 32) Low Anti-Cut Apex Warning Bollards (1 DC)
  const apexBollards = buildApexBollards(track);
  if (apexBollards) {
    root.add(apexBollards);
  }

  const setCountdownLights = (litCount: number): void => {
    const clamped = Math.max(0, Math.min(lightMats.length, Math.floor(litCount)));
    for (let i = 0; i < lightMats.length; i++) {
      lightMats[i].emissiveIntensity = i < clamped ? 6.5 : 0.0;
    }
  };

  const dispose = (): void => {
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    const textures = new Set<THREE.Texture>();

    root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      if (mesh.geometry) geometries.add(mesh.geometry);
      const matList = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const mat of matList) {
        if (!mat) continue;
        materials.add(mat);
        const std = mat as THREE.MeshStandardMaterial;
        if (std.map) textures.add(std.map);
        if (std.normalMap) textures.add(std.normalMap);
        if (std.roughnessMap) textures.add(std.roughnessMap);
        if (std.metalnessMap) textures.add(std.metalnessMap);
        if (std.alphaMap) textures.add(std.alphaMap);
        if (std.emissiveMap) textures.add(std.emissiveMap);
        if (std.aoMap) textures.add(std.aoMap);
        if (std.bumpMap) textures.add(std.bumpMap);
      }
    });

    for (const tex of textures) tex.dispose();
    for (const mat of materials) mat.dispose();
    for (const geo of geometries) geo.dispose();
  };

  return {
    group: root,
    setCountdownLights,
    dispose,
  };
}
