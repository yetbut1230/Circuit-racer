import * as THREE from 'three';
import type { RacingLinePoint, TrackQuery, TunnelZone } from '../contracts/index';
import { isTouchDevice } from '../input/index';
import {
  batchGroupByMaterial,
  mergeGeometryParts,
  type GeometryPart,
} from './meshMergeUtils';
import type { TrackVisual } from './types';
import { getTokyoRoadZone, getTokyoZoneSpans, isSInTokyoTunnel } from './tokyoZones';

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

function zoneSpan(startS: number, endS: number, total: number): number {
  const a = wrapS(startS, total);
  const b = wrapS(endS, total);
  return b >= a ? b - a : total - a + b;
}

export function isSInTunnelZones(
  s: number,
  zones: readonly TunnelZone[] | undefined,
  total: number,
  margin = 0,
): boolean {
  if (!zones || zones.length === 0) return false;
  const ws = wrapS(s, total);
  for (let i = 0; i < zones.length; i++) {
    const a = wrapS(zones[i].startS - margin, total);
    const b = wrapS(zones[i].endS + margin, total);
    if (a <= b) {
      if (ws >= a && ws <= b) return true;
    } else if (ws >= a || ws <= b) {
      return true;
    }
  }
  return false;
}

export interface ArcSpan {
  startS: number;
  endS: number;
}

export function computeOpenAirSpans(
  total: number,
  zones: readonly TunnelZone[] | undefined,
  margin = 0.5,
): ArcSpan[] {
  if (!zones || zones.length === 0) {
    return [{ startS: 0, endS: total }];
  }

  const blocked: Array<[number, number]> = [];
  for (const z of zones) {
    const a = wrapS(z.startS - margin, total);
    const b = wrapS(z.endS + margin, total);
    if (a <= b) {
      blocked.push([a, b]);
    } else {
      blocked.push([a, total]);
      blocked.push([0, b]);
    }
  }
  blocked.sort((u, v) => u[0] - v[0]);

  const merged: Array<[number, number]> = [];
  for (const seg of blocked) {
    const last = merged[merged.length - 1];
    if (!last || seg[0] > last[1]) {
      merged.push([seg[0], seg[1]]);
    } else {
      last[1] = Math.max(last[1], seg[1]);
    }
  }

  const open: ArcSpan[] = [];
  let cursor = 0;
  for (const [bStart, bEnd] of merged) {
    if (bStart - cursor > 1.0) {
      open.push({ startS: cursor, endS: bStart });
    }
    cursor = Math.max(cursor, bEnd);
  }
  if (total - cursor > 1.0) {
    open.push({ startS: cursor, endS: total });
  }
  return open;
}

function configureTexture(
  canvas: HTMLCanvasElement,
  isColor: boolean,
  anisotropy: number,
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
  tex.needsUpdate = true;
  return tex;
}

interface WetAsphaltTextures {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
}

/**
 * 1024x1024 wet night asphalt PBR (Albedo + Normal + Roughness) with
 * crisp Japanese 3-lane white dashed lane dividers & solid outer shoulder lines.
 */
function createWetTokyoAsphaltTextures(anisotropy: number): WetAsphaltTextures {
  const size = 1024;
  const mask = size - 1;
  const rand = createRng(9041);
  const totalPixels = size * size;
  const height = new Float32Array(totalPixels);
  const grit = new Float32Array(totalPixels);

  for (let i = 0; i < totalPixels; i++) {
    height[i] = rand() * 0.36;
    grit[i] = (rand() - 0.5) * 9;
  }

  // Fine basalt aggregate chips
  for (let i = 0; i < 64000; i++) {
    const cx = (rand() * size) | 0;
    const cy = (rand() * size) | 0;
    const radius = rand() < 0.14 ? 2 : 1;
    const bump = 0.18 + rand() * 0.42;
    const chip = (rand() - 0.45) * 14;
    const rSq = radius * radius;
    for (let dy = -radius; dy <= radius; dy++) {
      const py = (cy + dy + size) & mask;
      const rowOff = py * size;
      for (let dx = -radius; dx <= radius; dx++) {
        if (dx * dx + dy * dy <= rSq) {
          const idx = rowOff + ((cx + dx + size) & mask);
          const nh = height[idx] + bump;
          height[idx] = nh > 1 ? 1 : nh;
          grit[idx] = chip;
        }
      }
    }
  }

  // 3-lane highway tire-polish tracks (lanes centered at 1/6, 3/6, 5/6 across U)
  const wheelSheen = new Float32Array(size);
  const laneTone = new Float32Array(size);
  for (let x = 0; x < size; x++) {
    const u = x / size;
    let sheen = 0;
    for (const laneCenter of [1 / 6, 0.5, 5 / 6]) {
      const lw = Math.exp(-Math.pow((u - (laneCenter - 0.065)) / 0.036, 2));
      const rw = Math.exp(-Math.pow((u - (laneCenter + 0.065)) / 0.036, 2));
      sheen += lw + rw;
    }
    wheelSheen[x] = Math.min(1, sheen);
    laneTone[x] = Math.cos(u * Math.PI * 6) * 1.4;
  }

  // Subtle longitudinal dampness streaks (periodic in Y)
  const dampStreak = new Float32Array(size);
  for (let y = 0; y < size; y++) {
    const v = y / size;
    dampStreak[y] =
      Math.sin(v * Math.PI * 2 * 3) * 0.6 +
      Math.sin(v * Math.PI * 2 * 7 + 1.1) * 0.4;
  }

  // Lane marking mask (0..1)
  const paintMask = new Float32Array(totalPixels);
  const leftShoulder = size * 0.026;
  const rightShoulder = size * 0.974;
  const div1 = size * (1 / 3);
  const div2 = size * (2 / 3);
  const lineHalfPx = 6.5;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    // 1 dash per 14m tile (~5.6m painted, ~8.4m gap), anti-aliased longitudinally
    const dashAlpha =
      v >= 0.08 && v <= 0.48
        ? Math.min(1, (v - 0.08) * 60, (0.48 - v) * 60)
        : 0;
    const rowOff = y * size;
    for (let x = 0; x < size; x++) {
      let m = 0;
      const dLeft = Math.abs(x - leftShoulder);
      const dRight = Math.abs(x - rightShoulder);
      if (dLeft < lineHalfPx + 1.5) {
        m = Math.max(m, Math.min(1, Math.max(0, (lineHalfPx + 1.5 - dLeft) * 0.7)));
      }
      if (dRight < lineHalfPx + 1.5) {
        m = Math.max(m, Math.min(1, Math.max(0, (lineHalfPx + 1.5 - dRight) * 0.7)));
      }
      if (dashAlpha > 0) {
        const d1 = Math.abs(x - div1);
        const d2 = Math.abs(x - div2);
        if (d1 < lineHalfPx + 1.0) {
          m = Math.max(m, dashAlpha * Math.min(1, Math.max(0, (lineHalfPx + 1.0 - d1) * 0.75)));
        }
        if (d2 < lineHalfPx + 1.0) {
          m = Math.max(m, dashAlpha * Math.min(1, Math.max(0, (lineHalfPx + 1.0 - d2) * 0.75)));
        }
      }
      paintMask[rowOff + x] = m;
    }
  }

  // 1) Albedo (1024x1024)
  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = size;
  albedoCanvas.height = size;
  const aCtx = albedoCanvas.getContext('2d');
  if (aCtx) {
    const img = aCtx.createImageData(size, size);
    const data = img.data;
    for (let y = 0; y < size; y++) {
      const rowOff = y * size;
      const streak = dampStreak[y];
      for (let x = 0; x < size; x++) {
        const idx = rowOff + x;
        const h = height[idx];
        const sheen = wheelSheen[x];
        const base = 24 + h * 15 - sheen * 5.2 + grit[idx] * 0.35 + laneTone[x] + streak * 0.5;
        const ar = Math.max(12, Math.min(72, base));
        const ag = Math.max(14, Math.min(76, base + 2.2));
        const ab = Math.max(18, Math.min(84, base + 5.8));

        const pm = paintMask[idx];
        const paintWear = 212 + grit[idx] * 0.9;
        const r = Math.round(ar * (1 - pm) + paintWear * pm);
        const g = Math.round(ag * (1 - pm) + (paintWear + 4) * pm);
        const b = Math.round(ab * (1 - pm) + (paintWear + 10) * pm);

        const p = idx << 2;
        data[p] = r;
        data[p + 1] = g;
        data[p + 2] = b;
        data[p + 3] = 255;
      }
    }
    aCtx.putImageData(img, 0, 0);
  }

  // 2) Normal map (1024x1024)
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
      const rowOff = y * size;
      for (let x = 0; x < size; x++) {
        const xm = (x - 1 + size) & mask;
        const xp = (x + 1) & mask;
        const damp = 1 - wheelSheen[x] * 0.35;
        const dhx = (height[rowOff + xp] - height[rowOff + xm]) * damp;
        const dhy = (height[yp * size + x] - height[ym * size + x]) * damp;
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
    nCtx.putImageData(img, 0, 0);
  }

  // 3) Roughness map (1024x1024, wet sheen 0.32..0.52)
  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d');
  if (rCtx) {
    const img = rCtx.createImageData(size, size);
    const data = img.data;
    for (let y = 0; y < size; y++) {
      const rowOff = y * size;
      const streak = dampStreak[y];
      for (let x = 0; x < size; x++) {
        const idx = rowOff + x;
        // wet 0.22..0.38 with longitudinal specular streaks along tire tracks
        const longStreak = wheelSheen[x] * (0.5 + 0.5 * streak) * 0.07;
        const roughAsphalt = Math.max(
          0.22,
          Math.min(0.38, 0.36 - wheelSheen[x] * 0.09 - longStreak - height[idx] * 0.03 + streak * 0.02),
        );
        const rough = roughAsphalt * (1 - paintMask[idx]) + 0.54 * paintMask[idx];
        const val = Math.max(56, Math.min(150, Math.round(rough * 255)));
        const p = idx << 2;
        data[p] = val;
        data[p + 1] = val;
        data[p + 2] = val;
        data[p + 3] = 255;
      }
    }
    rCtx.putImageData(img, 0, 0);
  }

  return {
    map: configureTexture(albedoCanvas, true, anisotropy),
    normalMap: configureTexture(normalCanvas, false, anisotropy),
    roughnessMap: configureTexture(roughCanvas, false, anisotropy),
  };
}

/**
 * 512x512 warm/amber streetlamp light-pool overlay texture (aligned to 28m lamp spacing).
 */
function createStreetlampPoolTexture(anisotropy: number): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, size, size);
    const drawPool = (cx: number, cy: number, rx: number, ry: number): void => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(1, ry / rx);
      const grad = ctx.createRadialGradient(0, 0, rx * 0.06, 0, 0, rx);
      grad.addColorStop(0.0, 'rgba(255, 171, 82, 0.42)');
      grad.addColorStop(0.4, 'rgba(255, 127, 46, 0.2)');
      grad.addColorStop(0.78, 'rgba(255, 127, 46, 0.05)');
      grad.addColorStop(1.0, 'rgba(255, 127, 46, 0.0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, rx, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    };

    // Left and right overhead cantilever lamp pools at v = 0.5 (s = start + 14m, +42m...)
    drawPool(size * 0.24, size * 0.5, 155, 185);
    drawPool(size * 0.76, size * 0.5, 155, 185);
  }
  return configureTexture(canvas, true, anisotropy);
}

function createCheckeredTexture(anisotropy: number): THREE.CanvasTexture {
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
        ctx.fillStyle = (r + c) % 2 === 0 ? '#e6ebf2' : '#12161d';
        ctx.fillRect(c * cw, r * ch, cw, ch);
      }
    }
  }
  return configureTexture(canvas, true, anisotropy, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping);
}

function createTokyoGantryBannerTexture(anisotropy: number): THREE.CanvasTexture {
  const w = 1024;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#005b3c';
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = '#eef4f8';
    ctx.lineWidth = 6;
    ctx.strokeRect(8, 8, w - 16, h - 16);

    // Left C1 route shield
    ctx.fillStyle = '#16324f';
    ctx.fillRect(26, 24, 96, 80);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3;
    ctx.strokeRect(26, 24, 96, 80);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 42px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('C1', 74, 65);

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 38px sans-serif';
    ctx.fillText('TOKYO EXPRESSWAY  首都高速都心環状線', w * 0.54, h * 0.52);
  }
  return configureTexture(canvas, true, anisotropy, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping);
}

function createConcreteViaductTexture(anisotropy: number): THREE.CanvasTexture {
  const size = 512;
  const rand = createRng(4119);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#383f4a';
    ctx.fillRect(0, 0, size, size);

    for (let i = 0; i < 4800; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const shade = 44 + Math.floor(rand() * 28);
      ctx.fillStyle = `rgb(${shade}, ${shade + 3}, ${shade + 7})`;
      ctx.fillRect(x, y, 2, 2);
    }

    // Formwork panel seams
    ctx.fillStyle = 'rgba(18, 22, 28, 0.42)';
    for (let y = 0; y < size; y += 128) {
      ctx.fillRect(0, y, size, 3);
    }
    ctx.fillRect(0, 0, 3, size);
    ctx.fillRect(size / 2, 0, 2, size);
  }
  return configureTexture(canvas, true, anisotropy);
}

function createJerseyBarrierTexture(anisotropy: number): THREE.CanvasTexture {
  const size = 512;
  const rand = createRng(5203);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#4c535e';
    ctx.fillRect(0, 0, size, size);

    for (let i = 0; i < 3600; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const v = 56 + Math.floor(rand() * 34);
      ctx.fillStyle = `rgb(${v}, ${v + 2}, ${v + 5})`;
      ctx.fillRect(x, y, 2, 2);
    }

    // Concrete precast vertical expansion joints
    ctx.fillStyle = 'rgba(20, 24, 30, 0.48)';
    ctx.fillRect(0, 0, size, 4);
    ctx.fillRect(0, size / 2, size, 3);

    // Subtle reflective top-lip yellow/white highway guide stripe near barrier top (u ~ 0.55..0.62)
    ctx.fillStyle = 'rgba(218, 224, 232, 0.65)';
    ctx.fillRect(Math.floor(size * 0.54), 0, 14, size);
  }
  return configureTexture(canvas, true, anisotropy);
}

function createConcreteSoundWallTexture(anisotropy: number): THREE.CanvasTexture {
  const size = 512;
  const rand = createRng(7311);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    // x = U (bottom -> top of wall), y = V (along road)
    ctx.fillStyle = '#c6ced8';
    ctx.fillRect(0, 0, size, size);

    // Acoustic louver bands running longitudinally along road
    const bands = 12;
    const bw = size / bands;
    for (let i = 0; i < bands; i++) {
      const x = i * bw;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.28)';
      ctx.fillRect(x, 0, bw * 0.34, size);
      ctx.fillStyle = 'rgba(68, 80, 96, 0.46)';
      ctx.fillRect(x + bw * 0.34, 0, bw * 0.16, size);
      ctx.fillStyle = 'rgba(38, 46, 58, 0.82)';
      ctx.fillRect(x, 0, 2, size);
    }

    for (let i = 0; i < 1600; i++) {
      const v = 152 + Math.floor(rand() * 38);
      ctx.fillStyle = `rgba(${v}, ${v + 4}, ${v + 10}, 0.32)`;
      ctx.fillRect(rand() * size, rand() * size, 2, 2);
    }

    // Dark vertical panel seams
    ctx.fillStyle = 'rgba(26, 32, 42, 0.9)';
    ctx.fillRect(0, 0, size, 4);
    ctx.fillRect(0, size - 2, size, 2);

    // Subtle road grime at lower wall base
    const grime = ctx.createLinearGradient(0, 0, 84, 0);
    grime.addColorStop(0, 'rgba(28, 32, 38, 0.46)');
    grime.addColorStop(1, 'rgba(28, 32, 38, 0)');
    ctx.fillStyle = grime;
    ctx.fillRect(0, 0, 84, size);
  }
  return configureTexture(canvas, true, anisotropy);
}

function createKmMarkerTexture(anisotropy: number): THREE.CanvasTexture {
  const w = 256;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#0b5ab0';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 6;
    ctx.strokeRect(6, 6, w - 12, h - 12);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 48px sans-serif';
    ctx.fillText('C1', w / 2, 42);
    ctx.font = 'bold 36px sans-serif';
    ctx.fillText('3.4 km', w / 2, 92);
  }
  return configureTexture(canvas, true, anisotropy, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping);
}

function createFireCabinetTexture(anisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#cc2020';
    ctx.fillRect(0, 0, size, size);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 10;
    ctx.strokeRect(10, 10, size - 20, size - 20);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 60px sans-serif';
    ctx.fillText('消火栓', size / 2, 94);
    ctx.font = 'bold 54px sans-serif';
    ctx.fillText('SOS', size / 2, 178);
  }
  return configureTexture(canvas, true, anisotropy, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping);
}

function createPortalGlowTexture(anisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grad.addColorStop(0.0, 'rgba(42, 104, 200, 0.62)');
    grad.addColorStop(0.5, 'rgba(42, 104, 200, 0.28)');
    grad.addColorStop(1.0, 'rgba(42, 104, 200, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  return configureTexture(canvas, true, anisotropy, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping);
}

/**
 * 512x512 red-brown Japanese anti-skid asphalt overlay.
 * White shoulder & dashed lane dividers match the 1024 main asphalt UV (14m tile).
 */
function createRedAntiSkidTexture(anisotropy: number): THREE.CanvasTexture {
  const size = 512;
  const rand = createRng(4417);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#7a3326';
    ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 9500; i++) {
      const v = rand();
      ctx.fillStyle =
        v < 0.48
          ? 'rgba(144, 68, 48, 0.55)'
          : v < 0.84
            ? 'rgba(68, 24, 18, 0.55)'
            : 'rgba(182, 114, 88, 0.42)';
      ctx.fillRect(rand() * size, rand() * size, 2, 2);
    }
    ctx.fillStyle = '#e8e4de';
    const half = 3.25;
    ctx.fillRect(size * 0.026 - half, 0, half * 2, size);
    ctx.fillRect(size * 0.974 - half, 0, half * 2, size);
    const y0 = size * 0.08;
    const dashLen = size * 0.40;
    ctx.fillRect(size / 3 - half, y0, half * 2, dashLen);
    ctx.fillRect((size * 2) / 3 - half, y0, half * 2, dashLen);
  }
  return configureTexture(canvas, true, anisotropy);
}

function createTunnelWallTexture(anisotropy: number): THREE.CanvasTexture {
  const size = 512;
  const rand = createRng(6177);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    // Upper concrete wall (left side of U in profile, or mapped via U=0..1 from bottom to top)
    // We map U=0 at bottom (y=0) to U=1 at top (y=height):
    // Bottom 55% (x = 0..280) = off-white ceramic tunnel tiles; Top 45% = dark acoustic concrete
    const tileEnd = Math.floor(size * 0.62);

    ctx.fillStyle = '#dce3ec';
    ctx.fillRect(0, 0, tileEnd, size);

    // Horizontal-jointed ceramic panels: crisp grooves run along the road (const U)
    ctx.fillStyle = 'rgba(92, 104, 120, 0.55)';
    for (let x = 0; x < tileEnd; x += 36) {
      ctx.fillRect(x, 0, 3, size);
    }
    ctx.fillStyle = 'rgba(92, 104, 120, 0.25)';
    for (let y = 0; y < size; y += 128) {
      ctx.fillRect(0, y, tileEnd, 2);
    }

    // Road-level exhaust grime near bottom (x = 0..42)
    const grime = ctx.createLinearGradient(0, 0, 56, 0);
    grime.addColorStop(0.0, 'rgba(28, 32, 38, 0.45)');
    grime.addColorStop(1.0, 'rgba(28, 32, 38, 0.0)');
    ctx.fillStyle = grime;
    ctx.fillRect(0, 0, 56, size);

    // Wainscot border rail
    ctx.fillStyle = '#4f5866';
    ctx.fillRect(tileEnd - 8, 0, 14, size);

    // Upper dark acoustic concrete
    ctx.fillStyle = '#222935';
    ctx.fillRect(tileEnd + 6, 0, size - tileEnd - 6, size);
    for (let i = 0; i < 2400; i++) {
      const x = tileEnd + 6 + rand() * (size - tileEnd - 6);
      const y = rand() * size;
      const v = 32 + Math.floor(rand() * 18);
      ctx.fillStyle = `rgb(${v}, ${v + 4}, ${v + 9})`;
      ctx.fillRect(x, y, 2, 2);
    }
  }
  return configureTexture(canvas, true, anisotropy);
}

function createTunnelDelineatorTexture(anisotropy: number): THREE.CanvasTexture {
  const w = 256;
  const h = 64;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#181d24';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#ff9d2e';
    ctx.fillRect(0, 12, 108, 40);
    ctx.fillStyle = '#e8f2ff';
    ctx.fillRect(128, 12, 108, 40);
  }
  return configureTexture(canvas, true, anisotropy);
}

function createExitSignTexture(anisotropy: number): THREE.CanvasTexture {
  const w = 256;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#00964b';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#e6fff0';
    ctx.lineWidth = 6;
    ctx.strokeRect(5, 5, w - 10, h - 10);

    // White running-man icon box on left
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(18, 22, 62, 84);
    ctx.fillStyle = '#00964b';
    ctx.beginPath();
    ctx.arc(49, 38, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(42, 48, 14, 24);
    ctx.fillRect(30, 56, 16, 7);
    ctx.fillRect(54, 52, 16, 7);
    ctx.fillRect(34, 72, 10, 22);
    ctx.fillRect(52, 72, 10, 22);

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 34px sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('非常口', 96, 48);
    ctx.font = 'bold 26px sans-serif';
    ctx.fillText('EXIT', 102, 88);
  }
  return configureTexture(canvas, true, anisotropy, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping);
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
  if (count < 2) return new THREE.BufferGeometry();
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
    indices.push(a, b, next, b, next + 1, next);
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

function buildExtrudedSideProfile(
  track: TrackQuery,
  side: 'left' | 'right',
  startS: number,
  span: number,
  steps: number,
  closed: boolean,
  profile: readonly ProfilePoint[],
  vScale: number,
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

    for (let f = 0; f < facetCount; f++) {
      const pA = profile[f];
      const pB = profile[f + 1];
      const dd = pB.dOff - pA.dOff;
      const dy = pB.y - pA.y;
      const len = Math.hypot(dd, dy) || 1;
      const nOut = -dy / len;
      const nY = dd / len;
      const nx = nOut * outX;
      const nz = nOut * outZ;

      const rA = c.halfWidth + pA.dOff;
      const rB = c.halfWidth + pB.dOff;

      positions.push(
        c.position.x + outX * rA,
        c.position.y + pA.y,
        c.position.z + outZ * rA,
        c.position.x + outX * rB,
        c.position.y + pB.y,
        c.position.z + outZ * rB,
      );
      normals.push(nx, nY, nz, nx, nY, nz);
      uvs.push(pA.u, v, pB.u, v);
    }
  }

  const vertsPerStep = facetCount * 2;
  for (let i = 0; i < steps; i++) {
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

interface FullSectionPoint {
  sideSign: -1 | 1;
  dOff: number;
  y: number;
  u: number;
}

function buildFullSectionGeometry(
  track: TrackQuery,
  startS: number,
  span: number,
  steps: number,
  closed: boolean,
  profile: readonly FullSectionPoint[],
  vScale: number,
): THREE.BufferGeometry {
  const total = track.definition.totalLength;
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
    const v = dist / vScale;

    for (let f = 0; f < facetCount; f++) {
      const pA = profile[f];
      const pB = profile[f + 1];
      const dA = pA.sideSign * (c.halfWidth + pA.dOff);
      const dB = pB.sideSign * (c.halfWidth + pB.dOff);
      const dd = dB - dA;
      const dy = pB.y - pA.y;
      const len = Math.hypot(dd, dy) || 1;
      const nRight = -dy / len;
      const nY = dd / len;
      const nx = nRight * c.right.x;
      const nz = nRight * c.right.z;

      positions.push(
        c.position.x + c.right.x * dA,
        c.position.y + pA.y,
        c.position.z + c.right.z * dA,
        c.position.x + c.right.x * dB,
        c.position.y + pB.y,
        c.position.z + c.right.z * dB,
      );
      normals.push(nx, nY, nz, nx, nY, nz);
      uvs.push(pA.u, v, pB.u, v);
    }
  }

  const vertsPerStep = facetCount * 2;
  for (let i = 0; i < steps; i++) {
    const curr = i * vertsPerStep;
    const next = (closed ? (i + 1) % sampleCount : i + 1) * vertsPerStep;
    for (let f = 0; f < facetCount; f++) {
      const a0 = curr + f * 2;
      const b0 = a0 + 1;
      const a1 = next + f * 2;
      const b1 = a1 + 1;
      indices.push(a0, b0, a1, b0, b1, a1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

/**
 * Merge staggered starting grid boxes + brake-zone deceleration strips into 1 white paint draw call.
 */
function buildRoadPaintMarkings(track: TrackQuery): THREE.Mesh {
  const total = track.definition.totalLength;
  const parts: GeometryPart[] = [];
  const dummy = new THREE.Object3D();

  // 1) 8 staggered starting grid boxes behind s = 0
  const boxHalfW = 1.05;
  const frontThickness = 0.16;
  const sideLen = 1.15;
  const sideThickness = 0.14;
  const frontBarGeo = new THREE.PlaneGeometry(boxHalfW * 2, frontThickness);
  frontBarGeo.rotateX(-Math.PI / 2);
  const sideBarGeo = new THREE.PlaneGeometry(sideThickness, sideLen);
  sideBarGeo.rotateX(-Math.PI / 2);

  for (let slot = 0; slot < 8; slot++) {
    const sBack = wrapS(total - (6.0 + slot * 6.5), total);
    const c = track.sampleCenterline(sBack);
    const yaw = Math.atan2(c.tangent.x, c.tangent.z);
    const maxOffset = Math.max(0.5, c.halfWidth - boxHalfW - 0.65);
    const latOffset = (slot % 2 === 0 ? 1 : -1) * Math.min(2.0, maxOffset);

    const cx = c.position.x + c.right.x * latOffset;
    const cy = c.position.y + 0.014;
    const cz = c.position.z + c.right.z * latOffset;

    dummy.position.set(cx, cy, cz);
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    parts.push({ geo: frontBarGeo, matrix: dummy.matrix.clone() });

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
  frontBarGeo.dispose();
  sideBarGeo.dispose();

  // 2) Japanese highway deceleration warning bars leading into heavy braking zones
  const rl: readonly RacingLinePoint[] = track.definition.racingLine;
  if (rl.length >= 2) {
    const decelBarGeo = new THREE.PlaneGeometry(1.0, 0.42);
    decelBarGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < rl.length; i++) {
      const prev = rl[(i - 1 + rl.length) % rl.length];
      if (rl[i].brakeZone && !prev.brakeZone) {
        const entryS = rl[i].s;
        for (let k = 0; k < 6; k++) {
          const sBar = wrapS(entryS - 18 + k * 4.5, total);
          // Avoid overlapping start/finish grid area
          if (sBar < 14 || sBar > total - 60) continue;
          const c = track.sampleCenterline(sBar);
          const yaw = Math.atan2(c.tangent.x, c.tangent.z);
          dummy.position.set(c.position.x, c.position.y + 0.012, c.position.z);
          dummy.rotation.set(0, yaw, 0);
          dummy.scale.set((c.halfWidth - 0.45) * 2, 1, 1);
          dummy.updateMatrix();
          parts.push({ geo: decelBarGeo, matrix: dummy.matrix.clone() });
        }
      }
    }
    decelBarGeo.dispose();
  }

  const merged = mergeGeometryParts(parts, false);
  const mat = new THREE.MeshStandardMaterial({
    color: '#dce3ed',
    roughness: 0.56,
    metalness: 0.04,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const mesh = new THREE.Mesh(merged, mat);
  mesh.name = 'tokyo-road-markings';
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  return mesh;
}

function buildTokyoStartGantry(
  track: TrackQuery,
  anisotropy: number,
): { gantry: THREE.Group; lightMats: THREE.MeshStandardMaterial[] } {
  const gantry = new THREE.Group();
  gantry.name = 'tokyo-start-gantry';

  // Place truss gantry +8m ahead of s = 0 along viaduct elevation
  const c0 = track.sampleCenterline(0);
  const c8 = track.sampleCenterline(8);
  const halfSpan = c8.halfWidth + (track.definition.barrierOffset ?? 0.85) + 0.55;
  const spanWidth = halfSpan * 2;
  const yaw = Math.atan2(c8.tangent.x, c8.tangent.z);

  // Checkered start/finish line at s = 0
  const lineGeo = new THREE.PlaneGeometry(c0.halfWidth * 2, 2.1);
  lineGeo.rotateX(-Math.PI / 2);
  const lineMat = new THREE.MeshStandardMaterial({
    map: createCheckeredTexture(anisotropy),
    roughness: 0.58,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const lineMesh = new THREE.Mesh(lineGeo, lineMat);
  lineMesh.name = 'tokyo-start-finish-line';
  lineMesh.position.set(c0.position.x, c0.position.y + 0.016, c0.position.z);
  lineMesh.rotation.y = Math.atan2(c0.tangent.x, c0.tangent.z);
  lineMesh.castShadow = false;
  lineMesh.receiveShadow = true;
  gantry.add(lineMesh);

  const trussAnchor = new THREE.Group();
  trussAnchor.position.set(c8.position.x, c8.position.y, c8.position.z);
  trussAnchor.rotation.y = yaw;
  gantry.add(trussAnchor);

  const structureGroup = new THREE.Group();
  structureGroup.name = 'tokyo-gantry-structure';

  const steelMat = new THREE.MeshStandardMaterial({
    color: '#25303d',
    roughness: 0.36,
    metalness: 0.78,
  });

  const plinthGeo = new THREE.BoxGeometry(0.62, 1.15, 1.05);
  const colGeo = new THREE.BoxGeometry(0.16, 4.9, 0.16);
  const braceGeo = new THREE.BoxGeometry(0.10, 0.10, 0.78);
  for (const side of [1, -1] as const) {
    const px = side * halfSpan;
    const plinth = new THREE.Mesh(plinthGeo, steelMat);
    plinth.position.set(px, 0.575, 0);
    structureGroup.add(plinth);
    for (const zOff of [-0.34, 0.34]) {
      for (const xOff of [-0.18, 0.18]) {
        const col = new THREE.Mesh(colGeo, steelMat);
        col.position.set(px + xOff, 3.05, zOff);
        structureGroup.add(col);
      }
    }
    for (const h of [1.8, 3.1, 4.4, 5.4]) {
      for (const xOff of [-0.18, 0.18]) {
        const brace = new THREE.Mesh(braceGeo, steelMat);
        brace.position.set(px + xOff, h, 0);
        structureGroup.add(brace);
      }
    }
  }

  const lowerY = 4.35;
  const upperY = 5.45;
  const chordGeo = new THREE.BoxGeometry(spanWidth + 0.65, 0.15, 0.15);
  for (const zOff of [-0.34, 0.34]) {
    const lc = new THREE.Mesh(chordGeo, steelMat);
    lc.position.set(0, lowerY, zOff);
    const uc = new THREE.Mesh(chordGeo, steelMat);
    uc.position.set(0, upperY, zOff);
    structureGroup.add(lc, uc);
  }

  const bayCount = 10;
  const bayWidth = spanWidth / bayCount;
  const vStrutGeo = new THREE.BoxGeometry(0.08, upperY - lowerY, 0.08);
  const diagLen = Math.hypot(bayWidth, upperY - lowerY);
  const diagGeo = new THREE.BoxGeometry(0.065, diagLen, 0.065);
  const diagAngle = Math.atan2(bayWidth, upperY - lowerY);
  const crossTieGeo = new THREE.BoxGeometry(0.08, 0.08, 0.76);
  for (let i = 0; i <= bayCount; i++) {
    const bx = -halfSpan + i * bayWidth;
    for (const zOff of [-0.34, 0.34]) {
      const v = new THREE.Mesh(vStrutGeo, steelMat);
      v.position.set(bx, (lowerY + upperY) * 0.5, zOff);
      structureGroup.add(v);
    }
    const ctTop = new THREE.Mesh(crossTieGeo, steelMat);
    ctTop.position.set(bx, upperY, 0);
    const ctBot = new THREE.Mesh(crossTieGeo, steelMat);
    ctBot.position.set(bx, lowerY, 0);
    structureGroup.add(ctTop, ctBot);
    if (i < bayCount) {
      const midX = bx + bayWidth * 0.5;
      const sign = i % 2 === 0 ? 1 : -1;
      for (const zOff of [-0.34, 0.34]) {
        const d = new THREE.Mesh(diagGeo, steelMat);
        d.position.set(midX, (lowerY + upperY) * 0.5, zOff);
        d.rotation.z = sign * diagAngle;
        structureGroup.add(d);
      }
    }
  }

  // Light-pod bar shares steelMat so steel structure stays 1 DC
  const lightBar = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.56, 0.32), steelMat);
  lightBar.position.set(0, 3.74, -0.14);
  structureGroup.add(lightBar);

  const podGeo = new THREE.BoxGeometry(0.44, 0.44, 0.22);
  const visorGeo = new THREE.BoxGeometry(0.46, 0.04, 0.22);
  for (let i = 0; i < 5; i++) {
    const x = (i - 2) * 0.68;
    const pod = new THREE.Mesh(podGeo, steelMat);
    pod.position.set(x, 3.74, -0.30);
    const visor = new THREE.Mesh(visorGeo, steelMat);
    visor.position.set(x, 3.96, -0.42);
    structureGroup.add(pod, visor);
  }

  const bannerMat = new THREE.MeshStandardMaterial({
    map: createTokyoGantryBannerTexture(anisotropy),
    roughness: 0.42,
    metalness: 0.12,
  });
  const bannerGeo = new THREE.BoxGeometry(spanWidth - 0.5, 0.92, 0.06);
  const frontBanner = new THREE.Mesh(bannerGeo, bannerMat);
  frontBanner.position.set(0, (lowerY + upperY) * 0.5, -0.42);
  const rearBanner = new THREE.Mesh(bannerGeo, bannerMat);
  rearBanner.position.set(0, (lowerY + upperY) * 0.5, 0.42);
  structureGroup.add(frontBanner, rearBanner);

  batchGroupByMaterial(structureGroup, true, true);
  trussAnchor.add(structureGroup);

  // 5 red countdown bulbs (5 DCs)
  const bulbGeo = new THREE.CircleGeometry(0.14, 18);
  const lightMats: THREE.MeshStandardMaterial[] = [];
  for (let i = 0; i < 5; i++) {
    const bulbMat = new THREE.MeshStandardMaterial({
      color: '#2a0808',
      emissive: '#ff1e1e',
      emissiveIntensity: 0.0,
      roughness: 0.2,
      metalness: 0.1,
      toneMapped: false,
    });
    lightMats.push(bulbMat);
    const bulb = new THREE.Mesh(bulbGeo, bulbMat);
    bulb.name = `tokyo-gantry-bulb-${i}`;
    bulb.position.set((i - 2) * 0.68, 3.74, -0.425);
    bulb.rotation.y = Math.PI;
    bulb.castShadow = false;
    bulb.receiveShadow = false;
    trussAnchor.add(bulb);
  }

  return { gantry, lightMats };
}

function buildSoundBarrierScreens(
  track: TrackQuery,
  barrierOffset: number,
  anisotropy: number,
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'tokyo-sound-barriers';
  const total = track.definition.totalLength;
  const tunnelZones = track.definition.tunnelZones;

  // 1) Zone-aware light-gray-white concrete acoustic sound walls (1 merged DC)
  // bayfront: Jersey only; urban-canyon: BOTH sides; arena-green: inner city (right) side only; tunnel: skip
  const wallParts: GeometryPart[] = [];
  const wallProfile: ProfilePoint[] = [
    { dOff: barrierOffset + 0.14, y: 1.05, u: 0.0 },
    { dOff: barrierOffset + 0.14, y: 3.45, u: 1.0 },
  ];
  for (const span of getTokyoZoneSpans(total, tunnelZones)) {
    if (span.zone !== 'urban-canyon' && span.zone !== 'arena-green') continue;
    const len = span.endS - span.startS;
    if (len < 3) continue;
    const steps = Math.max(8, Math.ceil(len / 3));
    if (span.zone === 'urban-canyon') {
      wallParts.push({
        geo: buildExtrudedSideProfile(track, 'left', span.startS, len, steps, false, wallProfile, 5.0),
      });
    }
    wallParts.push({
      geo: buildExtrudedSideProfile(track, 'right', span.startS, len, steps, false, wallProfile, 5.0),
    });
  }
  if (wallParts.length > 0) {
    const wallGeo = mergeGeometryParts(wallParts, false);
    for (const p of wallParts) p.geo.dispose();
    const wallMat = new THREE.MeshStandardMaterial({
      map: createConcreteSoundWallTexture(anisotropy),
      roughness: 0.72,
      metalness: 0.08,
      side: THREE.DoubleSide,
    });
    const wallMesh = new THREE.Mesh(wallGeo, wallMat);
    wallMesh.name = 'tokyo-sound-walls';
    wallMesh.castShadow = false;
    wallMesh.receiveShadow = false;
    group.add(wallMesh);
  }

  // 2) Instanced H-posts every 5m (1 DC) + 3) Instanced blue km plaques every 35m on inner wall face (1 DC)
  const dummy = new THREE.Object3D();
  const postMatrices: THREE.Matrix4[] = [];
  const plaqueMatrices: THREE.Matrix4[] = [];
  const postSpacing = 5.0;
  const postCount = Math.floor(total / postSpacing);
  for (let i = 0; i < postCount; i++) {
    const s = i * postSpacing;
    if (isSInTokyoTunnel(s, tunnelZones, total, 1.0)) continue;
    const zone = getTokyoRoadZone(s, total, tunnelZones);
    if (zone !== 'urban-canyon' && zone !== 'arena-green') continue;
    const c = track.sampleCenterline(s);
    const yaw = Math.atan2(c.tangent.x, c.tangent.z);
    const sides: ReadonlyArray<-1 | 1> = zone === 'urban-canyon' ? [-1, 1] : [1];
    for (const sign of sides) {
      const d = sign * (c.halfWidth + barrierOffset + 0.14);
      dummy.position.set(
        c.position.x + c.right.x * d,
        c.position.y + 2.25,
        c.position.z + c.right.z * d,
      );
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      postMatrices.push(dummy.matrix.clone());
    }
    if (i % 7 === 0) {
      const d = c.halfWidth + barrierOffset + 0.08;
      const inwardYaw = Math.atan2(-c.right.x, -c.right.z);
      dummy.position.set(
        c.position.x + c.right.x * d,
        c.position.y + 2.55,
        c.position.z + c.right.z * d,
      );
      dummy.rotation.set(0, inwardYaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      plaqueMatrices.push(dummy.matrix.clone());
    }
  }

  const addInstanced = (
    name: string,
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    matrices: THREE.Matrix4[],
  ): void => {
    const inst = new THREE.InstancedMesh(geo, mat, matrices.length);
    inst.name = name;
    inst.castShadow = false;
    inst.receiveShadow = false;
    inst.frustumCulled = false;
    for (let i = 0; i < matrices.length; i++) {
      inst.setMatrixAt(i, matrices[i]);
    }
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);
  };

  if (postMatrices.length > 0) {
    addInstanced(
      'tokyo-sound-wall-posts',
      new THREE.BoxGeometry(0.12, 2.42, 0.12),
      new THREE.MeshStandardMaterial({
        color: '#2c3846',
        roughness: 0.42,
        metalness: 0.72,
      }),
      postMatrices,
    );
  }
  if (plaqueMatrices.length > 0) {
    addInstanced(
      'tokyo-km-plaques',
      new THREE.PlaneGeometry(1.1, 0.55),
      new THREE.MeshBasicMaterial({
        map: createKmMarkerTexture(anisotropy),
        toneMapped: false,
      }),
      plaqueMatrices,
    );
  }

  return group;
}

function buildShutoTunnels(
  track: TrackQuery,
  tunnelZones: readonly TunnelZone[],
  barrierOffset: number,
  anisotropy: number,
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'tokyo-shuto-tunnels';
  if (tunnelZones.length === 0) return group;

  const total = track.definition.totalLength;
  const wallParts: GeometryPart[] = [];
  const ceilingPortalParts: GeometryPart[] = [];
  const delineatorParts: GeometryPart[] = [];
  const steelParts: GeometryPart[] = [];
  const windowGlowParts: GeometryPart[] = [];
  const portalGlowParts: GeometryPart[] = [];
  const ledMatrices: THREE.Matrix4[] = [];
  const cabinetMatrices: THREE.Matrix4[] = [];
  const exitSignMatrices: THREE.Matrix4[] = [];

  const dummy = new THREE.Object3D();
  const yawQ = new THREE.Quaternion();
  const rollQ = new THREE.Quaternion();
  const yAxis = new THREE.Vector3(0, 1, 0);
  const zAxis = new THREE.Vector3(0, 0, 1);

  for (const zone of tunnelZones) {
    const span = zoneSpan(zone.startS, zone.endS, total);
    if (span < 4) continue;
    const height = zone.height ?? 5.8;
    const steps = Math.max(24, Math.ceil(span / 3));
    const wallOffset = barrierOffset + 0.04;

    // Semi-open section on ~65m of middle of tunnel (span frac 0.28..0.50), LEFT/outer wall y 1.35..4.8m
    const hasOpening = span >= 60;
    const openA = hasOpening ? span * 0.28 : 0;
    const openB = hasOpening ? span * 0.50 : 0;
    const winLo = 1.35;
    const winHi = 4.8;
    const stepsFor = (len: number): number => Math.max(4, Math.ceil(len / 3));

    const pushLeftWall = (from: number, len: number, y0: number, y1: number): void => {
      if (len < 0.5) return;
      wallParts.push({
        geo: buildExtrudedSideProfile(
          track,
          'left',
          zone.startS + from,
          len,
          stepsFor(len),
          false,
          [
            { dOff: wallOffset, y: y0, u: y0 / height },
            { dOff: wallOffset, y: y1, u: y1 / height },
          ],
          10.0,
        ),
      });
    };

    const pushLeftShell = (from: number, len: number, y0: number, y1: number): void => {
      if (len < 0.5) return;
      ceilingPortalParts.push({
        geo: buildFullSectionGeometry(
          track,
          zone.startS + from,
          len,
          stepsFor(len),
          false,
          [
            { sideSign: -1, dOff: wallOffset + 0.45, y: y0, u: 0.0 },
            { sideSign: -1, dOff: wallOffset + 0.45, y: y1, u: 0.3 },
          ],
          12.0,
        ),
      });
    };

    // 1) Inner tiled walls (U=0 bottom -> U=1 top)
    wallParts.push({
      geo: buildExtrudedSideProfile(
        track,
        'right',
        zone.startS,
        span,
        steps,
        false,
        [
          { dOff: wallOffset, y: 0.0, u: 0.0 },
          { dOff: wallOffset, y: height, u: 1.0 },
        ],
        10.0,
      ),
    });
    if (hasOpening) {
      pushLeftWall(0, span, 0.0, winLo);
      pushLeftWall(0, openA, winLo, height);
      pushLeftWall(openA, openB - openA, winHi, height);
      pushLeftWall(openB, span - openB, winLo, height);
    } else {
      pushLeftWall(0, span, 0.0, height);
    }

    // 2) Dark acoustic ceiling + outer roof/right shell + split left outer shell
    ceilingPortalParts.push({
      geo: buildFullSectionGeometry(
        track,
        zone.startS,
        span,
        steps,
        false,
        [
          { sideSign: 1, dOff: wallOffset + 0.35, y: height, u: 0.0 },
          { sideSign: -1, dOff: wallOffset + 0.35, y: height, u: 1.0 },
        ],
        12.0,
      ),
    });
    ceilingPortalParts.push({
      geo: buildFullSectionGeometry(
        track,
        zone.startS,
        span,
        steps,
        false,
        [
          { sideSign: -1, dOff: wallOffset + 0.45, y: height + 0.55, u: 0.3 },
          { sideSign: 1, dOff: wallOffset + 0.45, y: height + 0.55, u: 0.7 },
          { sideSign: 1, dOff: wallOffset + 0.45, y: 0.0, u: 1.0 },
        ],
        12.0,
      ),
    });
    if (hasOpening) {
      pushLeftShell(0, span, 0.0, winLo);
      pushLeftShell(0, openA, winLo, height + 0.55);
      pushLeftShell(openA, openB - openA, winHi, height + 0.55);
      pushLeftShell(openB, span - openB, winLo, height + 0.55);

      // Warm-amber glow strip behind opening (translucent so layered highway/skyline remain visible)
      windowGlowParts.push({
        geo: buildExtrudedSideProfile(
          track,
          'left',
          zone.startS + openA,
          openB - openA,
          stepsFor(openB - openA),
          false,
          [
            { dOff: wallOffset + 1.15, y: winLo, u: 0 },
            { dOff: wallOffset + 1.15, y: winLo + 1.55, u: 1 },
          ],
          10.0,
        ),
      });

      // Blue steel I-beam columns + top/bottom horizontal girders (#275285, merged 1 DC)
      const colH = winHi - winLo;
      const flangeGeo = new THREE.BoxGeometry(0.32, colH, 0.06);
      const webGeo = new THREE.BoxGeometry(0.08, colH, 0.24);
      const colCount = Math.max(2, Math.floor((openB - openA) / 7.5) + 1);
      for (let k = 0; k < colCount; k++) {
        const s = wrapS(zone.startS + openA + ((openB - openA) * k) / (colCount - 1), total);
        const c = track.sampleCenterline(s);
        const yaw = Math.atan2(c.tangent.x, c.tangent.z);
        const d = -(c.halfWidth + wallOffset + 0.16);
        const baseX = c.position.x + c.right.x * d;
        const baseY = c.position.y + (winLo + winHi) * 0.5;
        const baseZ = c.position.z + c.right.z * d;

        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(1, 1, 1);

        dummy.position.set(baseX, baseY, baseZ);
        dummy.updateMatrix();
        steelParts.push({ geo: webGeo, matrix: dummy.matrix.clone() });

        for (const zOff of [-0.14, 0.14]) {
          dummy.position.set(baseX + c.tangent.x * zOff, baseY, baseZ + c.tangent.z * zOff);
          dummy.updateMatrix();
          steelParts.push({ geo: flangeGeo, matrix: dummy.matrix.clone() });
        }
      }
      flangeGeo.dispose();
      webGeo.dispose();

      const girderSegs = Math.max(2, Math.ceil((openB - openA) / 4));
      const segLen = (openB - openA) / girderSegs;
      const topGirderGeo = new THREE.BoxGeometry(0.34, 0.36, segLen + 0.12);
      const sillGirderGeo = new THREE.BoxGeometry(0.34, 0.18, segLen + 0.12);
      for (let k = 0; k < girderSegs; k++) {
        const s = wrapS(zone.startS + openA + segLen * (k + 0.5), total);
        const c = track.sampleCenterline(s);
        const yaw = Math.atan2(c.tangent.x, c.tangent.z);
        const d = -(c.halfWidth + wallOffset + 0.16);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(1, 1, 1);

        dummy.position.set(
          c.position.x + c.right.x * d,
          c.position.y + winHi - 0.18,
          c.position.z + c.right.z * d,
        );
        dummy.updateMatrix();
        steelParts.push({ geo: topGirderGeo, matrix: dummy.matrix.clone() });

        dummy.position.set(
          c.position.x + c.right.x * d,
          c.position.y + winLo + 0.09,
          c.position.z + c.right.z * d,
        );
        dummy.updateMatrix();
        steelParts.push({ geo: sillGirderGeo, matrix: dummy.matrix.clone() });
      }
      topGirderGeo.dispose();
      sillGirderGeo.dispose();
    } else {
      pushLeftShell(0, span, 0.0, height + 0.55);
    }

    // Entry & exit portal collar frames
    for (const portalS of [zone.startS, zone.endS]) {
      const c = track.sampleCenterline(portalS);
      const yaw = Math.atan2(c.tangent.x, c.tangent.z);
      const fullW = (c.halfWidth + wallOffset + 0.55) * 2;
      const lintelGeo = new THREE.BoxGeometry(fullW, 0.95, 1.35);
      dummy.position.set(c.position.x, c.position.y + height + 0.15, c.position.z);
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      ceilingPortalParts.push({ geo: lintelGeo, matrix: dummy.matrix.clone() });
      lintelGeo.dispose();

      const colGeo = new THREE.BoxGeometry(0.65, height + 0.6, 1.35);
      for (const sign of [-1, 1] as const) {
        const d = sign * (c.halfWidth + wallOffset + 0.22);
        dummy.position.set(
          c.position.x + c.right.x * d,
          c.position.y + (height + 0.6) * 0.5,
          c.position.z + c.right.z * d,
        );
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        ceilingPortalParts.push({ geo: colGeo, matrix: dummy.matrix.clone() });
      }
      colGeo.dispose();
    }

    // Exit portal midnight-blue glow plane framing the exit portal
    {
      const c = track.sampleCenterline(zone.endS);
      const yaw = Math.atan2(c.tangent.x, c.tangent.z);
      const glowW = (c.halfWidth + wallOffset + 0.55) * 2 + 4.0;
      const glowH = height + 3.5;
      const glowGeo = new THREE.PlaneGeometry(glowW, glowH);
      dummy.position.set(
        c.position.x + c.tangent.x * 0.75,
        c.position.y + height * 0.55,
        c.position.z + c.tangent.z * 0.75,
      );
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      portalGlowParts.push({ geo: glowGeo, matrix: dummy.matrix.clone() });
      glowGeo.dispose();
    }

    // 3) Dual rows of 32deg inward-tilted cool-white LED bars at ceiling coves every 7.2m (1 DC)
    const ledCount = Math.floor(span / 7.2);
    const tiltRad = THREE.MathUtils.degToRad(32);
    for (let k = 0; k < ledCount; k++) {
      const s = wrapS(zone.startS + 3.6 + k * 7.2, total);
      const c = track.sampleCenterline(s);
      const yaw = Math.atan2(c.tangent.x, c.tangent.z);
      yawQ.setFromAxisAngle(yAxis, yaw);
      for (const sign of [-1, 1] as const) {
        const d = sign * (c.halfWidth + wallOffset - 0.55);
        rollQ.setFromAxisAngle(zAxis, sign * tiltRad);
        dummy.position.set(
          c.position.x + c.right.x * d,
          c.position.y + height - 0.35,
          c.position.z + c.right.z * d,
        );
        dummy.quaternion.copy(yawQ).multiply(rollQ);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        ledMatrices.push(dummy.matrix.clone());
      }
    }

    // 4) Reflective amber/white sidewall delineator strips at y = 1.15m
    const delinOff = wallOffset - 0.03;
    for (const side of ['left', 'right'] as const) {
      delineatorParts.push({
        geo: buildExtrudedSideProfile(
          track,
          side,
          zone.startS,
          span,
          steps,
          false,
          [
            { dOff: delinOff, y: 1.09, u: 0 },
            { dOff: delinOff, y: 1.21, u: 1 },
          ],
          6.0,
        ),
      });
    }

    // 5) Glowing green Japanese emergency exit signs (非常口 EXIT)
    const signCount = Math.max(2, Math.floor(span / 45));
    for (let k = 0; k < signCount; k++) {
      const dist = ((k + 0.5) / signCount) * span;
      const s = wrapS(zone.startS + dist, total);
      const c = track.sampleCenterline(s);
      let sideSign: -1 | 1 = k % 2 === 0 ? -1 : 1;
      if (hasOpening && sideSign === -1 && dist >= openA - 2 && dist <= openB + 2) {
        sideSign = 1;
      }
      const d = sideSign * (c.halfWidth + wallOffset - 0.05);
      const inwardX = -sideSign * c.right.x;
      const inwardZ = -sideSign * c.right.z;
      const yaw = Math.atan2(inwardX, inwardZ);
      dummy.position.set(
        c.position.x + c.right.x * d,
        c.position.y + 2.4,
        c.position.z + c.right.z * d,
      );
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      exitSignMatrices.push(dummy.matrix.clone());
    }

    // 6) Red fire hydrant / emergency cabinets every ~38m alternating sides (1 DC)
    const cabCount = Math.floor(span / 38);
    for (let k = 0; k < cabCount; k++) {
      const dist = 19 + k * 38;
      const s = wrapS(zone.startS + dist, total);
      const c = track.sampleCenterline(s);
      let sideSign: -1 | 1 = k % 2 === 0 ? 1 : -1;
      if (hasOpening && sideSign === -1 && dist >= openA - 2 && dist <= openB + 2) {
        sideSign = 1;
      }
      const yaw = Math.atan2(c.tangent.x, c.tangent.z);
      const d = sideSign * (c.halfWidth + wallOffset - 0.09);
      dummy.position.set(
        c.position.x + c.right.x * d,
        c.position.y + 1.92,
        c.position.z + c.right.z * d,
      );
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      cabinetMatrices.push(dummy.matrix.clone());
    }
  }

  const addMerged = (name: string, parts: GeometryPart[], mat: THREE.Material): void => {
    if (parts.length === 0) {
      (mat as THREE.MeshStandardMaterial).map?.dispose();
      mat.dispose();
      return;
    }
    const geo = mergeGeometryParts(parts, false);
    for (const p of parts) p.geo.dispose();
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = name;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    group.add(mesh);
  };

  const addInstanced = (
    name: string,
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    matrices: THREE.Matrix4[],
  ): void => {
    if (matrices.length === 0) {
      geo.dispose();
      (mat as THREE.MeshStandardMaterial).map?.dispose();
      mat.dispose();
      return;
    }
    const inst = new THREE.InstancedMesh(geo, mat, matrices.length);
    inst.name = name;
    inst.castShadow = false;
    inst.receiveShadow = false;
    inst.frustumCulled = false;
    for (let i = 0; i < matrices.length; i++) {
      inst.setMatrixAt(i, matrices[i]);
    }
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);
  };

  addMerged(
    'tokyo-tunnel-walls',
    wallParts,
    new THREE.MeshStandardMaterial({
      map: createTunnelWallTexture(anisotropy),
      roughness: 0.42,
      metalness: 0.08,
    }),
  );
  addMerged(
    'tokyo-tunnel-ceiling-portals',
    ceilingPortalParts,
    new THREE.MeshStandardMaterial({
      color: '#1b2029',
      roughness: 0.88,
      metalness: 0.08,
    }),
  );
  addMerged(
    'tokyo-tunnel-window-steel',
    steelParts,
    new THREE.MeshStandardMaterial({
      color: '#275285',
      roughness: 0.46,
      metalness: 0.62,
    }),
  );
  addMerged(
    'tokyo-tunnel-window-glow',
    windowGlowParts,
    new THREE.MeshBasicMaterial({
      color: 0xff9b38,
      transparent: true,
      opacity: 0.42,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    }),
  );
  addMerged(
    'tokyo-tunnel-exit-glow',
    portalGlowParts,
    new THREE.MeshBasicMaterial({
      map: createPortalGlowTexture(anisotropy),
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    }),
  );
  addMerged(
    'tokyo-tunnel-delineators',
    delineatorParts,
    new THREE.MeshBasicMaterial({
      map: createTunnelDelineatorTexture(anisotropy),
      toneMapped: false,
    }),
  );
  addInstanced(
    'tokyo-tunnel-led-bars',
    new THREE.BoxGeometry(0.18, 0.08, 4.0),
    new THREE.MeshBasicMaterial({
      color: 0xeaf6ff,
      toneMapped: false,
    }),
    ledMatrices,
  );
  addInstanced(
    'tokyo-tunnel-fire-cabinets',
    new THREE.BoxGeometry(0.18, 1.35, 0.95),
    new THREE.MeshStandardMaterial({
      map: createFireCabinetTexture(anisotropy),
      roughness: 0.35,
      metalness: 0.2,
    }),
    cabinetMatrices,
  );
  addInstanced(
    'tokyo-tunnel-exit-signs',
    new THREE.PlaneGeometry(1.35, 0.68),
    new THREE.MeshBasicMaterial({
      map: createExitSignTexture(anisotropy),
      toneMapped: false,
    }),
    exitSignMatrices,
  );

  return group;
}

export function buildTokyoTrackMesh(track: TrackQuery): TrackVisual {
  const root = new THREE.Group();
  root.name = 'tokyo-track-root';

  const isTouch = isTouchDevice();
  const anisotropy = isTouch ? 4 : 8;
  const total = track.definition.totalLength;
  const barrierOffset = track.definition.barrierOffset ?? 0.85;
  const tunnelZones = track.definition.tunnelZones ?? [];
  const openSpans = computeOpenAirSpans(total, tunnelZones, 0.5);
  const steps = Math.max(180, Math.ceil(total / 2.2));

  // 1) Wet/Reflective Night Asphalt PBR with Japanese 3-lane highway markings (1 DC)
  const asphaltSamples: RibbonSample[] = [];
  for (let i = 0; i < steps; i++) {
    const s = (i / steps) * total;
    const c = track.sampleCenterline(s);
    const hw = c.halfWidth;
    asphaltSamples.push({
      left: new THREE.Vector3(
        c.position.x - c.right.x * hw,
        c.position.y,
        c.position.z - c.right.z * hw,
      ),
      right: new THREE.Vector3(
        c.position.x + c.right.x * hw,
        c.position.y,
        c.position.z + c.right.z * hw,
      ),
      v: s / 14,
    });
  }
  const asphaltTex = createWetTokyoAsphaltTextures(anisotropy);
  const asphaltGeo = buildRibbonGeometry(asphaltSamples, true, 0);
  const asphaltMat = new THREE.MeshStandardMaterial({
    map: asphaltTex.map,
    normalMap: asphaltTex.normalMap,
    normalScale: new THREE.Vector2(0.55, 0.55),
    roughnessMap: asphaltTex.roughnessMap,
    roughness: 1.0,
    metalness: 0.20,
    envMapIntensity: 1.45,
  });
  const asphaltMesh = new THREE.Mesh(asphaltGeo, asphaltMat);
  asphaltMesh.name = 'tokyo-asphalt-surface';
  asphaltMesh.castShadow = false;
  asphaltMesh.receiveShadow = true;
  root.add(asphaltMesh);

  // 2) Repeating warm/amber overhead streetlamp pavement light-pool overlay (1 DC, skipped in tunnels)
  const poolParts: GeometryPart[] = [];
  for (const span of openSpans) {
    const len = span.endS - span.startS;
    if (len < 4) continue;
    const spanSteps = Math.max(8, Math.ceil(len / 3));
    const samples: RibbonSample[] = [];
    for (let i = 0; i <= spanSteps; i++) {
      const dist = (len * i) / spanSteps;
      const s = span.startS + dist;
      const c = track.sampleCenterline(s);
      const hw = c.halfWidth;
      samples.push({
        left: new THREE.Vector3(
          c.position.x - c.right.x * hw,
          c.position.y,
          c.position.z - c.right.z * hw,
        ),
        right: new THREE.Vector3(
          c.position.x + c.right.x * hw,
          c.position.y,
          c.position.z + c.right.z * hw,
        ),
        v: dist / 28,
      });
    }
    poolParts.push({ geo: buildRibbonGeometry(samples, false, 0.012) });
  }
  if (poolParts.length > 0) {
    const poolGeo = mergeGeometryParts(poolParts, false);
    for (const p of poolParts) p.geo.dispose();
    const poolMat = new THREE.MeshBasicMaterial({
      map: createStreetlampPoolTexture(anisotropy),
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      toneMapped: false,
    });
    const poolMesh = new THREE.Mesh(poolGeo, poolMat);
    poolMesh.name = 'tokyo-streetlamp-pools';
    poolMesh.castShadow = false;
    poolMesh.receiveShadow = false;
    root.add(poolMesh);
  }

  // 2b) Red-brown Japanese anti-skid asphalt overlays (1 merged DC, skip tunnel)
  const antiSkidFracs: ReadonlyArray<readonly [number, number]> = [
    [0.12, 0.175],
    [0.43, 0.485],
    [0.81, 0.86],
  ];
  const antiSkidParts: GeometryPart[] = [];
  for (const [f0, f1] of antiSkidFracs) {
    const zStart = f0 * total;
    const zEnd = f1 * total;
    for (const open of openSpans) {
      const a = Math.max(zStart, open.startS);
      const b = Math.min(zEnd, open.endS);
      const len = b - a;
      if (len < 3) continue;
      const segSteps = Math.max(8, Math.ceil(len / 2.2));
      const samples: RibbonSample[] = [];
      for (let i = 0; i <= segSteps; i++) {
        const s = a + (len * i) / segSteps;
        const c = track.sampleCenterline(s);
        const hw = c.halfWidth;
        samples.push({
          left: new THREE.Vector3(
            c.position.x - c.right.x * hw,
            c.position.y,
            c.position.z - c.right.z * hw,
          ),
          right: new THREE.Vector3(
            c.position.x + c.right.x * hw,
            c.position.y,
            c.position.z + c.right.z * hw,
          ),
          v: s / 14,
        });
      }
      antiSkidParts.push({ geo: buildRibbonGeometry(samples, false, 0.008) });
    }
  }
  if (antiSkidParts.length > 0) {
    const antiSkidGeo = mergeGeometryParts(antiSkidParts, false);
    for (const p of antiSkidParts) p.geo.dispose();
    const antiSkidMat = new THREE.MeshStandardMaterial({
      map: createRedAntiSkidTexture(anisotropy),
      roughness: 0.72,
      metalness: 0.06,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    const antiSkidMesh = new THREE.Mesh(antiSkidGeo, antiSkidMat);
    antiSkidMesh.name = 'tokyo-red-antiskid';
    antiSkidMesh.castShadow = false;
    antiSkidMesh.receiveShadow = true;
    root.add(antiSkidMesh);
  }

  // 3) Merged starting grid boxes + deceleration warning bars (1 DC)
  root.add(buildRoadPaintMarkings(track));

  // 4-11) Checkered start line + Steel truss gantry + 5 countdown bulbs (8 DCs)
  const { gantry, lightMats } = buildTokyoStartGantry(track, anisotropy);
  root.add(gantry);

  // 12) Continuous elevated viaduct concrete box girder slab (y - 0.05 down to y - 1.35) (1 DC)
  const girderProfile: FullSectionPoint[] = [
    { sideSign: -1, dOff: barrierOffset + 0.42, y: -0.05, u: 0.0 },
    { sideSign: 1, dOff: barrierOffset + 0.42, y: -0.05, u: 0.25 },
    { sideSign: 1, dOff: barrierOffset + 0.42, y: -0.32, u: 0.34 },
    { sideSign: 1, dOff: -0.8, y: -1.35, u: 0.50 },
    { sideSign: -1, dOff: -0.8, y: -1.35, u: 0.66 },
    { sideSign: -1, dOff: barrierOffset + 0.42, y: -0.32, u: 0.75 },
    { sideSign: -1, dOff: barrierOffset + 0.42, y: -0.05, u: 1.0 },
  ];
  const girderGeo = buildFullSectionGeometry(track, 0, total, steps, true, girderProfile, 12.0);
  const girderMat = new THREE.MeshStandardMaterial({
    map: createConcreteViaductTexture(anisotropy),
    roughness: 0.86,
    metalness: 0.08,
  });
  const girderMesh = new THREE.Mesh(girderGeo, girderMat);
  girderMesh.name = 'tokyo-viaduct-girder';
  girderMesh.castShadow = false;
  girderMesh.receiveShadow = false;
  root.add(girderMesh);

  // 13) Left & right concrete Jersey barrier walls + outer deck shoulder (1 DC)
  const jerseyProfile: ProfilePoint[] = [
    { dOff: 0.0, y: -0.05, u: 0.0 },
    { dOff: barrierOffset, y: -0.02, u: 0.16 },
    { dOff: barrierOffset, y: 0.22, u: 0.28 },
    { dOff: barrierOffset + 0.07, y: 1.05, u: 0.60 },
    { dOff: barrierOffset + 0.34, y: 1.05, u: 0.76 },
    { dOff: barrierOffset + 0.38, y: -0.05, u: 1.0 },
  ];
  const jerseyParts: GeometryPart[] = [
    { geo: buildExtrudedSideProfile(track, 'left', 0, total, steps, true, jerseyProfile, 10.0) },
    { geo: buildExtrudedSideProfile(track, 'right', 0, total, steps, true, jerseyProfile, 10.0) },
  ];
  const jerseyGeo = mergeGeometryParts(jerseyParts, false);
  for (const p of jerseyParts) p.geo.dispose();
  const jerseyMat = new THREE.MeshStandardMaterial({
    map: createJerseyBarrierTexture(anisotropy),
    roughness: 0.82,
    metalness: 0.05,
  });
  const jerseyMesh = new THREE.Mesh(jerseyGeo, jerseyMat);
  jerseyMesh.name = 'tokyo-jersey-barriers';
  jerseyMesh.castShadow = false;
  jerseyMesh.receiveShadow = true;
  root.add(jerseyMesh);

  // 14-16) Zone-aware concrete sound walls + H-posts + blue km plaques (3 DCs)
  root.add(buildSoundBarrierScreens(track, barrierOffset, anisotropy));

  // 17-25) Illuminated Shuto Tunnels with semi-open section, LED bars, fire cabinets, exit glow (9 DCs)
  if (tunnelZones.length > 0) {
    root.add(buildShutoTunnels(track, tunnelZones, barrierOffset, anisotropy));
  }

  const setCountdownLights = (litCount: number): void => {
    const clamped = Math.max(0, Math.min(lightMats.length, Math.floor(litCount)));
    for (let i = 0; i < lightMats.length; i++) {
      lightMats[i].emissiveIntensity = i < clamped ? 6.5 : 0.0;
    }
  };

  return {
    group: root,
    setCountdownLights,
    dispose(): void {
      disposeTokyoTrackMesh(root);
    },
  };
}

export function disposeTokyoTrackMesh(group: THREE.Group): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();

  group.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (mesh.geometry) geometries.add(mesh.geometry);
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mat of mats) {
      if (!mat) continue;
      materials.add(mat);
      const std = mat as THREE.MeshStandardMaterial;
      if (std.map) textures.add(std.map);
      if (std.normalMap) textures.add(std.normalMap);
      if (std.roughnessMap) textures.add(std.roughnessMap);
      if (std.metalnessMap) textures.add(std.metalnessMap);
      if (std.emissiveMap) textures.add(std.emissiveMap);
      if (std.aoMap) textures.add(std.aoMap);
      if (std.alphaMap) textures.add(std.alphaMap);
      if (std.bumpMap) textures.add(std.bumpMap);
    }
  });

  for (const tex of textures) tex.dispose();
  for (const mat of materials) mat.dispose();
  for (const geo of geometries) geo.dispose();
}
