import * as THREE from 'three';
import type {
  BrakeBoardPose,
  GravelZone,
  KerbZone,
  RacingLinePoint,
  TrackQuery,
} from '../contracts/index';
import { batchGroupByMaterial } from './meshMergeUtils';
import type { TrackVisual } from './types';

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

interface AsphaltTextures {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
}

function createAsphaltTextures(): AsphaltTextures {
  const size = 512;
  const rand = createRng(1337);
  const height = new Float32Array(size * size);
  const gritTone = new Float32Array(size * size);

  // Fine mineral grain base heightfield + subtle aggregate tonal variation
  for (let i = 0; i < size * size; i++) {
    height[i] = rand() * 0.55;
    gritTone[i] = (rand() - 0.5) * 14;
  }

  // Multi-scale pebble aggregate chips + occasional bright quartz mineral flecks
  for (let i = 0; i < 24000; i++) {
    const cx = Math.floor(rand() * size);
    const cy = Math.floor(rand() * size);
    const radius = rand() < 0.22 ? 2 : 1;
    const bump = 0.22 + rand() * 0.52;
    const chipShade = rand() < 0.14 ? 14 : (rand() - 0.45) * 16;
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        if (dx * dx + dy * dy <= radius * radius) {
          const px = (cx + dx + size) & (size - 1);
          const py = (cy + dy + size) & (size - 1);
          const idx = py * size + px;
          height[idx] = Math.min(1, height[idx] + bump);
          gritTone[idx] = chipShade;
        }
      }
    }
  }

  // Subtle longitudinal paving-lane micro-joint & tire wear streaks
  for (let y = 0; y < size; y++) {
    const streak = (Math.sin(y * 0.08) * 0.5 + 0.5) * 2.5;
    for (let x = 0; x < size; x++) {
      const idx = y * size + x;
      const seam = Math.abs(x - size * 0.5) < 1.2 ? -0.18 : 0;
      height[idx] = Math.max(0, Math.min(1, height[idx] + seam));
      gritTone[idx] += streak;
    }
  }

  // Albedo canvas
  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = size;
  albedoCanvas.height = size;
  const albedoCtx = albedoCanvas.getContext('2d');
  if (albedoCtx) {
    const img = albedoCtx.createImageData(size, size);
    const data = img.data;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const idx = y * size + x;
        const h = height[idx];
        const u = x / size;
        const groove = Math.exp(-Math.pow((u - 0.5) / 0.24, 2));
        const base = 37 + h * 20 - groove * 9 + gritTone[idx] * 0.45;
        const p = idx * 4;
        data[p] = Math.max(12, Math.min(255, Math.round(base)));
        data[p + 1] = Math.max(12, Math.min(255, Math.round(base + 2)));
        data[p + 2] = Math.max(14, Math.min(255, Math.round(base + 5)));
        data[p + 3] = 255;
      }
    }
    albedoCtx.putImageData(img, 0, 0);
  }

  // Normal map canvas (wrapped central differences)
  const normalCanvas = document.createElement('canvas');
  normalCanvas.width = size;
  normalCanvas.height = size;
  const normalCtx = normalCanvas.getContext('2d');
  if (normalCtx) {
    const img = normalCtx.createImageData(size, size);
    const data = img.data;
    const strength = 2.8;
    for (let y = 0; y < size; y++) {
      const ym = (y - 1 + size) & (size - 1);
      const yp = (y + 1) & (size - 1);
      for (let x = 0; x < size; x++) {
        const xm = (x - 1 + size) & (size - 1);
        const xp = (x + 1) & (size - 1);
        const dhx = height[y * size + xp] - height[y * size + xm];
        const dhy = height[yp * size + x] - height[ym * size + x];
        let nx = -dhx * strength;
        let ny = -dhy * strength;
        let nz = 1.0;
        const invLen = 1 / Math.hypot(nx, ny, nz);
        nx *= invLen;
        ny *= invLen;
        nz *= invLen;

        const p = (y * size + x) * 4;
        data[p] = Math.round((nx * 0.5 + 0.5) * 255);
        data[p + 1] = Math.round((ny * 0.5 + 0.5) * 255);
        data[p + 2] = Math.round((nz * 0.5 + 0.5) * 255);
        data[p + 3] = 255;
      }
    }
    normalCtx.putImageData(img, 0, 0);
  }

  // Roughness map canvas (smoother center polished track, rougher textured shoulders)
  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const roughCtx = roughCanvas.getContext('2d');
  if (roughCtx) {
    const img = roughCtx.createImageData(size, size);
    const data = img.data;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const idx = y * size + x;
        const u = x / size;
        const groove = Math.exp(-Math.pow((u - 0.5) / 0.22, 2));
        const roughness = 0.90 - groove * 0.40 + (0.5 - height[idx]) * 0.16;
        const val = Math.max(72, Math.min(248, Math.round(roughness * 255)));
        const p = idx * 4;
        data[p] = val;
        data[p + 1] = val;
        data[p + 2] = val;
        data[p + 3] = 255;
      }
    }
    roughCtx.putImageData(img, 0, 0);
  }

  const configure = (canvas: HTMLCanvasElement, isColor: boolean): THREE.CanvasTexture => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 8;
    if (isColor) {
      tex.colorSpace = THREE.SRGBColorSpace;
    }
    return tex;
  };

  return {
    map: configure(albedoCanvas, true),
    normalMap: configure(normalCanvas, false),
    roughnessMap: configure(roughCanvas, false),
  };
}

function createContinuousRubberTexture(): THREE.CanvasTexture {
  const w = 128;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const img = ctx.createImageData(w, h);
    const data = img.data;
    const rand = createRng(8842);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const u = x / (w - 1);
        const centerBand = Math.exp(-Math.pow((u - 0.5) / 0.30, 2));
        const leftTrack = Math.exp(-Math.pow((u - 0.28) / 0.10, 2));
        const rightTrack = Math.exp(-Math.pow((u - 0.72) / 0.10, 2));
        const edgeFade = Math.sin(u * Math.PI);
        const grain = 0.85 + rand() * 0.15;
        const alpha = Math.min(
          1,
          (centerBand * 0.36 + (leftTrack + rightTrack) * 0.44) * edgeFade * grain,
        );
        const p = (y * w + x) * 4;
        data[p] = 12;
        data[p + 1] = 14;
        data[p + 2] = 18;
        data[p + 3] = Math.round(alpha * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function createGravelTextures(): {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
} {
  const size = 256;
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
            const px = (ix + dx + size) & (size - 1);
            const py = (iy + dy + size) & (size - 1);
            const dome = peak * (1 - (dist / r) * 0.7);
            if (dome > height[py * size + px]) {
              height[py * size + px] = dome;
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
      const ym = (y - 1 + size) & (size - 1);
      const yp = (y + 1) & (size - 1);
      for (let x = 0; x < size; x++) {
        const xm = (x - 1 + size) & (size - 1);
        const xp = (x + 1) & (size - 1);
        const dhx = height[y * size + xp] - height[y * size + xm];
        const dhy = height[yp * size + x] - height[ym * size + x];
        let nx = -dhx * strength;
        let ny = -dhy * strength;
        let nz = 1.0;
        const invLen = 1 / Math.hypot(nx, ny, nz);
        nx *= invLen;
        ny *= invLen;
        nz *= invLen;

        const p = (y * size + x) * 4;
        data[p] = Math.round((nx * 0.5 + 0.5) * 255);
        data[p + 1] = Math.round((ny * 0.5 + 0.5) * 255);
        data[p + 2] = Math.round((nz * 0.5 + 0.5) * 255);
        data[p + 3] = 255;
      }
    }
    normalCtx.putImageData(img, 0, 0);
  }

  const map = new THREE.CanvasTexture(albedoCanvas);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;

  const normalMap = new THREE.CanvasTexture(normalCanvas);
  normalMap.wrapS = THREE.RepeatWrapping;
  normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.anisotropy = 8;

  return { map, normalMap };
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
    for (let i = 0; i < 4500; i++) {
      const x = Math.floor(rand() * size);
      const y = Math.floor(rand() * size);
      const g = 56 + Math.floor(rand() * 34);
      ctx.fillStyle = `rgb(${Math.floor(g * 0.58)},${g},${Math.floor(g * 0.52)})`;
      ctx.fillRect(x, y, 2, 2);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function createKerbTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#d62828';
    ctx.fillRect(0, 0, 64, 64);
    ctx.fillStyle = '#e0e5ec';
    ctx.fillRect(0, 64, 64, 64);
    ctx.fillStyle = 'rgba(0,0,0,0.12)';
    ctx.fillRect(0, 0, 4, 128);
    ctx.fillRect(60, 0, 4, 128);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function createRubberMarkTexture(): THREE.CanvasTexture {
  const w = 128;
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
      const longFade = v < 0.2 ? v / 0.2 : v > 0.8 ? (1 - v) / 0.2 : 1.0;
      for (let x = 0; x < w; x++) {
        const u = x / (w - 1);
        const leftTrack = Math.exp(-Math.pow((u - 0.24) / 0.085, 2));
        const rightTrack = Math.exp(-Math.pow((u - 0.76) / 0.085, 2));
        const streak = 0.8 + rand() * 0.2;
        const alpha = Math.min(1, (leftTrack + rightTrack) * longFade * streak * 0.78);
        const p = (y * w + x) * 4;
        data[p] = 14;
        data[p + 1] = 16;
        data[p + 2] = 20;
        data[p + 3] = Math.round(alpha * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function createBarrierRailTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#16324f';
    ctx.fillRect(0, 0, 64, 64);
    ctx.fillStyle = '#dce2ea';
    ctx.fillRect(0, 64, 64, 64);
    ctx.fillStyle = 'rgba(0,0,0,0.18)';
    ctx.fillRect(20, 0, 6, 128);
    ctx.fillRect(42, 0, 6, 128);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function createCatchFenceTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, size, size);

    // Fine diagonal chain-link wire mesh
    ctx.strokeStyle = 'rgba(182, 196, 212, 0.72)';
    ctx.lineWidth = 2;
    const step = 16;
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

    // Horizontal steel tension cables
    ctx.fillStyle = 'rgba(92, 108, 128, 0.92)';
    ctx.fillRect(0, 2, size, 4);
    ctx.fillRect(0, Math.floor(size * 0.5) - 1, size, 3);
    ctx.fillRect(0, size - 5, size, 4);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 1);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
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

    // Crisp white outer border & racing stripe
    ctx.fillStyle = '#e4eaf2';
    ctx.fillRect(0, 0, w, 10);
    ctx.fillRect(0, h - 10, w, 10);

    // Checkered accent blocks on left and right ends
    const sq = 18;
    for (let row = 0; row < 6; row++) {
      for (let col = 0; col < 5; col++) {
        ctx.fillStyle = (row + col) % 2 === 0 ? '#e4eaf2' : '#d62828';
        ctx.fillRect(16 + col * sq, 10 + row * sq, sq, sq);
        ctx.fillRect(w - 16 - (col + 1) * sq, 10 + row * sq, sq, sq);
      }
    }

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 48px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('INFINITY GT3 CHAMPIONSHIP', w * 0.5, h * 0.5 + 2);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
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
        ctx.fillStyle = (r + c) % 2 === 0 ? '#e0e5ec' : '#14171c';
        ctx.fillRect(c * cw, r * ch, cw, ch);
      }
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function createBrakeBoardTexture(distanceMeters: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#e4e9f0';
    ctx.fillRect(0, 0, 256, 256);

    // High-visibility red/navy top & bottom warning strips
    ctx.fillStyle = '#d62828';
    ctx.fillRect(0, 0, 256, 26);
    ctx.fillRect(0, 230, 256, 26);

    ctx.strokeStyle = '#16324f';
    ctx.lineWidth = 14;
    ctx.strokeRect(7, 7, 242, 242);

    ctx.fillStyle = '#16324f';
    ctx.font = 'bold 104px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(distanceMeters), 128, 126);

    ctx.font = 'bold 28px sans-serif';
    ctx.fillStyle = '#2d4663';
    ctx.fillText('METERS', 128, 200);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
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

function buildContinuousRacingLineRubber(track: TrackQuery): THREE.Mesh | null {
  const rl = track.definition.racingLine;
  if (rl.length < 3) return null;

  const halfRibbon = 1.25;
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
      v: pt.s / 10,
    });
  }

  const mat = new THREE.MeshStandardMaterial({
    map: createContinuousRubberTexture(),
    transparent: true,
    opacity: 0.52,
    roughness: 0.44,
    metalness: 0.04,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });

  const mesh = new THREE.Mesh(buildRibbonGeometry(samples, true, 0.004), mat);
  mesh.name = 'racing-line-rubber';
  mesh.receiveShadow = true;
  return mesh;
}

function buildBrakingRubberMarks(track: TrackQuery): THREE.Group {
  const group = new THREE.Group();
  const rl = track.definition.racingLine;
  if (rl.length < 2) return group;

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

  if (segments.length === 0) return group;

  const rubberMat = new THREE.MeshStandardMaterial({
    map: createRubberMarkTexture(),
    transparent: true,
    opacity: 0.72,
    roughness: 0.50,
    metalness: 0.0,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  const leadInMeters = 24;
  const halfRibbon = 0.95;

  for (const seg of segments) {
    const first = seg[0];
    const startS = ((first.s - leadInMeters) % total + total) % total;
    const samples: RibbonSample[] = [];

    const leadSteps = 4;
    for (let k = 0; k < leadSteps; k++) {
      const frac = k / leadSteps;
      const s = (startS + leadInMeters * frac) % total;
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

    const mesh = new THREE.Mesh(buildRibbonGeometry(samples, false, 0.007), rubberMat);
    mesh.receiveShadow = true;
    group.add(mesh);
  }

  return group;
}

function buildGravelMesh(
  track: TrackQuery,
  gravel: GravelZone,
  mat: THREE.MeshStandardMaterial,
): THREE.Mesh {
  const total = track.definition.totalLength;
  const span =
    gravel.endS >= gravel.startS
      ? gravel.endS - gravel.startS
      : total - gravel.startS + gravel.endS;
  const steps = Math.max(4, Math.ceil(span / 2));
  const samples: RibbonSample[] = [];
  const sign = gravel.side === 'right' ? 1 : -1;
  const width = Math.abs(gravel.outerOffset - gravel.innerOffset);
  const uSpan = Math.max(1, width / 3.5);

  for (let i = 0; i <= steps; i++) {
    const dist = (span * i) / steps;
    const s = (gravel.startS + dist) % total;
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

  const geo = buildRibbonGeometry(samples, false, -0.008, uSpan);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  return mesh;
}

function buildKerbMesh(
  track: TrackQuery,
  kerb: KerbZone,
  mat: THREE.MeshStandardMaterial,
): THREE.Mesh {
  const total = track.definition.totalLength;
  const span =
    kerb.endS >= kerb.startS
      ? kerb.endS - kerb.startS
      : total - kerb.startS + kerb.endS;
  const steps = Math.max(4, Math.ceil(span / 1.5));
  const samples: RibbonSample[] = [];
  const sign = kerb.side === 'right' ? 1 : -1;

  for (let i = 0; i <= steps; i++) {
    const dist = (span * i) / steps;
    const s = (kerb.startS + dist) % total;
    const c = track.sampleCenterline(s);
    const innerD = sign * (c.halfWidth - 0.12);
    const outerD = sign * (c.halfWidth + kerb.width - 0.12);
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
      v: dist / 2.0,
    });
  }

  const geo = buildRibbonGeometry(samples, false, 0.022);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  return mesh;
}

function buildExtrudedWallLoop(
  track: TrackQuery,
  side: 'left' | 'right',
  steps: number,
  innerOffsetFromEdge: number,
  thickness: number,
  yBottom: number,
  yTop: number,
  vScale: number,
): THREE.BufferGeometry {
  const total = track.definition.totalLength;
  const sign = side === 'right' ? 1 : -1;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i < steps; i++) {
    const s = (i / steps) * total;
    const c = track.sampleCenterline(s);
    const dIn = sign * (c.halfWidth + innerOffsetFromEdge);
    const dOut = sign * (c.halfWidth + innerOffsetFromEdge + thickness);

    const ix = c.position.x + c.right.x * dIn;
    const iy = c.position.y;
    const iz = c.position.z + c.right.z * dIn;

    const ox = c.position.x + c.right.x * dOut;
    const oz = c.position.z + c.right.z * dOut;

    const inNx = -sign * c.right.x;
    const inNz = -sign * c.right.z;
    const outNx = sign * c.right.x;
    const outNz = sign * c.right.z;
    const v = s / vScale;

    positions.push(ix, iy + yBottom, iz, ix, iy + yTop, iz);
    normals.push(inNx, 0, inNz, inNx, 0, inNz);
    uvs.push(0, v, 1, v);

    positions.push(ix, iy + yTop, iz, ox, iy + yTop, oz);
    normals.push(0, 1, 0, 0, 1, 0);
    uvs.push(0, v, 1, v);

    positions.push(ox, iy + yTop, oz, ox, iy + yBottom, oz);
    normals.push(outNx, 0, outNz, outNx, 0, outNz);
    uvs.push(1, v, 0, v);
  }

  for (let i = 0; i < steps; i++) {
    const curr = i * 6;
    const next = ((i + 1) % steps) * 6;

    for (let f = 0; f < 3; f++) {
      const a = curr + f * 2;
      const b = curr + f * 2 + 1;
      const c = next + f * 2;
      const d = next + f * 2 + 1;
      if (side === 'right') {
        indices.push(a, b, c, b, d, c);
      } else {
        indices.push(a, c, b, b, c, d);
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

function buildLayeredBarriers(track: TrackQuery, steps: number): THREE.Group {
  const group = new THREE.Group();
  const total = track.definition.totalLength;
  const barrierOffset = track.definition.barrierOffset ?? 8;

  const concreteMat = new THREE.MeshStandardMaterial({
    color: '#c4cad2',
    roughness: 0.88,
    metalness: 0.04,
  });

  const railMat = new THREE.MeshStandardMaterial({
    map: createBarrierRailTexture(),
    roughness: 0.42,
    metalness: 0.35,
  });

  for (const side of ['left', 'right'] as const) {
    const baseWall = new THREE.Mesh(
      buildExtrudedWallLoop(track, side, steps, barrierOffset, 0.36, 0, 0.65, 10),
      concreteMat,
    );
    baseWall.castShadow = false;
    baseWall.receiveShadow = false;
    group.add(baseWall);

    const topRail = new THREE.Mesh(
      buildExtrudedWallLoop(track, side, steps, barrierOffset, 0.14, 0.70, 1.14, 12),
      railMat,
    );
    topRail.castShadow = false;
    topRail.receiveShadow = false;
    group.add(topRail);
  }

  // InstancedMesh catch-fencing posts, inward-angled top arms, and cutout wire-mesh panels
  const postsPerSide = Math.max(24, Math.floor(total / 9.0));
  const totalPosts = postsPerSide * 2;

  const postGeo = new THREE.BoxGeometry(0.11, 2.30, 0.11);
  const armGeo = new THREE.BoxGeometry(0.38, 0.075, 0.075);
  const fenceHeight = 1.05;
  const panelGeo = new THREE.PlaneGeometry(1, fenceHeight);
  panelGeo.rotateY(Math.PI / 2);

  const postMat = new THREE.MeshStandardMaterial({
    color: '#34404e',
    roughness: 0.42,
    metalness: 0.72,
  });
  const fenceMat = new THREE.MeshStandardMaterial({
    map: createCatchFenceTexture(),
    transparent: false,
    alphaTest: 0.42,
    roughness: 0.38,
    metalness: 0.55,
    side: THREE.DoubleSide,
    depthWrite: true,
  });

  const postsMesh = new THREE.InstancedMesh(postGeo, postMat, totalPosts);
  const armsMesh = new THREE.InstancedMesh(armGeo, postMat, totalPosts);
  const panelsMesh = new THREE.InstancedMesh(panelGeo, fenceMat, totalPosts);

  postsMesh.castShadow = false;
  postsMesh.receiveShadow = false;
  armsMesh.castShadow = false;
  armsMesh.receiveShadow = false;
  panelsMesh.castShadow = false;
  panelsMesh.receiveShadow = false;

  const dummy = new THREE.Object3D();
  let postIdx = 0;
  let panelIdx = 0;

  for (const side of ['left', 'right'] as const) {
    const sign = side === 'right' ? 1 : -1;
    const pts: Array<{ x: number; y: number; z: number; yaw: number }> = [];

    for (let i = 0; i < postsPerSide; i++) {
      const s = (i / postsPerSide) * total;
      const c = track.sampleCenterline(s);
      const d = sign * (c.halfWidth + barrierOffset + 0.24);
      const wx = c.position.x + c.right.x * d;
      const wy = c.position.y;
      const wz = c.position.z + c.right.z * d;
      const yaw = Math.atan2(c.tangent.x, c.tangent.z);
      pts.push({ x: wx, y: wy, z: wz, yaw });

      // Vertical post
      dummy.position.set(wx, wy + 1.15, wz);
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      postsMesh.setMatrixAt(postIdx, dummy.matrix);

      // Inward-angled debris-catch overhang arm at top of post
      const inwardX = -sign * c.right.x;
      const inwardZ = -sign * c.right.z;
      dummy.position.set(wx + inwardX * 0.14, wy + 2.34, wz + inwardZ * 0.14);
      dummy.rotation.set(0, yaw, sign * 0.45);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      armsMesh.setMatrixAt(postIdx, dummy.matrix);
      postIdx++;
    }

    // Translucent catch-fencing mesh panels spanning directly between consecutive posts
    for (let i = 0; i < postsPerSide; i++) {
      const p0 = pts[i];
      const p1 = pts[(i + 1) % postsPerSide];
      const dx = p1.x - p0.x;
      const dy = p1.y - p0.y;
      const dz = p1.z - p0.z;
      const segLen = Math.hypot(dx, dz);
      const segYaw = Math.atan2(dx, dz);
      const pitch = -Math.atan2(dy, Math.max(0.01, segLen));

      dummy.position.set((p0.x + p1.x) * 0.5, (p0.y + p1.y) * 0.5 + 1.14 + fenceHeight * 0.5, (p0.z + p1.z) * 0.5);
      dummy.rotation.set(pitch, segYaw, 0);
      dummy.scale.set(1, 1, Math.max(0.2, segLen));
      dummy.updateMatrix();
      panelsMesh.setMatrixAt(panelIdx++, dummy.matrix);
    }
  }

  postsMesh.instanceMatrix.needsUpdate = true;
  armsMesh.instanceMatrix.needsUpdate = true;
  panelsMesh.instanceMatrix.needsUpdate = true;
  group.add(postsMesh, armsMesh, panelsMesh);

  // Red/white tire barrier stacks along outer corner runoff perimeters near gravel zones
  const gravelZones = track.definition.gravelZones ?? [];
  if (gravelZones.length > 0) {
    const redTransforms: THREE.Matrix4[] = [];
    const whiteTransforms: THREE.Matrix4[] = [];

    for (const gravel of gravelZones) {
      const span =
        gravel.endS >= gravel.startS
          ? gravel.endS - gravel.startS
          : total - gravel.startS + gravel.endS;
      const stackCount = Math.max(4, Math.floor(span / 0.92));
      const sign = gravel.side === 'right' ? 1 : -1;
      const radialOffset = Math.max(gravel.outerOffset + 0.25, barrierOffset - 0.4);

      for (let i = 0; i <= stackCount; i++) {
        const s = (gravel.startS + (span * i) / stackCount) % total;
        const c = track.sampleCenterline(s);
        const d = sign * (c.halfWidth + radialOffset);
        const wx = c.position.x + c.right.x * d;
        const wy = c.position.y;
        const wz = c.position.z + c.right.z * d;
        const isRed = Math.floor(i / 2) % 2 === 0;
        const targetList = isRed ? redTransforms : whiteTransforms;

        for (let layer = 0; layer < 3; layer++) {
          dummy.position.set(wx, wy + 0.12 + layer * 0.22, wz);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          targetList.push(dummy.matrix.clone());
        }
      }
    }

    const tireGeo = new THREE.TorusGeometry(0.24, 0.11, 8, 14);
    tireGeo.rotateX(Math.PI / 2);

    if (redTransforms.length > 0) {
      const redTireMat = new THREE.MeshStandardMaterial({
        color: '#d62828',
        roughness: 0.82,
        metalness: 0.04,
      });
      const redTires = new THREE.InstancedMesh(tireGeo, redTireMat, redTransforms.length);
      redTires.castShadow = false;
      redTires.receiveShadow = false;
      for (let i = 0; i < redTransforms.length; i++) {
        redTires.setMatrixAt(i, redTransforms[i]);
      }
      redTires.instanceMatrix.needsUpdate = true;
      group.add(redTires);
    }

    if (whiteTransforms.length > 0) {
      const whiteTireMat = new THREE.MeshStandardMaterial({
        color: '#dce2ea',
        roughness: 0.78,
        metalness: 0.04,
      });
      const whiteTires = new THREE.InstancedMesh(tireGeo, whiteTireMat, whiteTransforms.length);
      whiteTires.castShadow = false;
      whiteTires.receiveShadow = false;
      for (let i = 0; i < whiteTransforms.length; i++) {
        whiteTires.setMatrixAt(i, whiteTransforms[i]);
      }
      whiteTires.instanceMatrix.needsUpdate = true;
      group.add(whiteTires);
    }
  }

  return group;
}

function buildStartGantry(track: TrackQuery): {
  gantry: THREE.Group;
  lightMats: THREE.MeshStandardMaterial[];
} {
  const gantry = new THREE.Group();
  const c = track.sampleCenterline(0);
  const halfSpan = c.halfWidth + 2.4;
  const spanWidth = halfSpan * 2;
  const yaw = Math.atan2(c.tangent.x, c.tangent.z);

  gantry.position.set(c.position.x, c.position.y, c.position.z);
  gantry.rotation.y = yaw;

  // Checkered start/finish line
  const lineGeo = new THREE.PlaneGeometry(c.halfWidth * 2, 2.2);
  lineGeo.rotateX(-Math.PI / 2);
  const lineMat = new THREE.MeshStandardMaterial({
    map: createCheckeredTexture(),
    roughness: 0.7,
  });
  const lineMesh = new THREE.Mesh(lineGeo, lineMat);
  lineMesh.position.y = 0.018;
  lineMesh.receiveShadow = true;
  gantry.add(lineMesh);

  // Truss bridge placed +8m ahead of s=0 so 5 red bulbs stay well inside Chase camera frustum
  const gantryZ = 8.0;
  const steelMat = new THREE.MeshStandardMaterial({
    color: '#2b3948',
    roughness: 0.36,
    metalness: 0.78,
  });
  const navyMat = new THREE.MeshStandardMaterial({
    color: '#16324f',
    roughness: 0.35,
    metalness: 0.55,
  });

  // Left & right twin-column steel truss towers with concrete plinths
  const plinthGeo = new THREE.BoxGeometry(0.95, 0.55, 1.35);
  const colGeo = new THREE.BoxGeometry(0.14, 5.2, 0.14);
  const towerBraceGeo = new THREE.BoxGeometry(0.10, 0.10, 0.95);

  for (const side of [1, -1] as const) {
    const px = side * halfSpan;
    const plinth = new THREE.Mesh(plinthGeo, navyMat);
    plinth.position.set(px, 0.275, gantryZ);
    plinth.castShadow = true;
    plinth.receiveShadow = true;
    gantry.add(plinth);

    for (const zOff of [-0.42, 0.42]) {
      for (const xOff of [-0.24, 0.24]) {
        const col = new THREE.Mesh(colGeo, steelMat);
        col.position.set(px + xOff, 2.85, gantryZ + zOff);
        col.castShadow = true;
        gantry.add(col);
      }
    }

    for (const h of [1.4, 2.6, 3.8, 5.0]) {
      for (const xOff of [-0.24, 0.24]) {
        const brace = new THREE.Mesh(towerBraceGeo, steelMat);
        brace.position.set(px + xOff, h, gantryZ);
        gantry.add(brace);
      }
    }
  }

  // Space-frame overhead truss bridge (upper + lower chords + diagonal web members)
  const chordGeo = new THREE.BoxGeometry(spanWidth + 0.8, 0.13, 0.13);
  const lowerY = 4.25;
  const upperY = 5.35;
  for (const zOff of [-0.42, 0.42]) {
    const lowerChord = new THREE.Mesh(chordGeo, steelMat);
    lowerChord.position.set(0, lowerY, gantryZ + zOff);
    lowerChord.castShadow = true;
    const upperChord = new THREE.Mesh(chordGeo, steelMat);
    upperChord.position.set(0, upperY, gantryZ + zOff);
    upperChord.castShadow = true;
    gantry.add(lowerChord, upperChord);
  }

  const bayCount = 12;
  const bayWidth = spanWidth / bayCount;
  const vStrutGeo = new THREE.BoxGeometry(0.08, upperY - lowerY, 0.08);
  const diagLen = Math.hypot(bayWidth, upperY - lowerY);
  const diagGeo = new THREE.BoxGeometry(0.07, diagLen, 0.07);
  const diagAngle = Math.atan2(bayWidth, upperY - lowerY);
  const crossTieGeo = new THREE.BoxGeometry(0.08, 0.08, 0.90);

  for (let i = 0; i <= bayCount; i++) {
    const bx = -halfSpan + i * bayWidth;
    for (const zOff of [-0.42, 0.42]) {
      const vStrut = new THREE.Mesh(vStrutGeo, steelMat);
      vStrut.position.set(bx, (lowerY + upperY) * 0.5, gantryZ + zOff);
      gantry.add(vStrut);
    }
    const crossTie = new THREE.Mesh(crossTieGeo, steelMat);
    crossTie.position.set(bx, upperY, gantryZ);
    gantry.add(crossTie);

    if (i < bayCount) {
      const midX = bx + bayWidth * 0.5;
      const sign = i % 2 === 0 ? 1 : -1;
      for (const zOff of [-0.42, 0.42]) {
        const diag = new THREE.Mesh(diagGeo, steelMat);
        diag.position.set(midX, (lowerY + upperY) * 0.5, gantryZ + zOff);
        diag.rotation.z = sign * diagAngle;
        gantry.add(diag);
      }
    }
  }

  // Overhead series banner mounted on front & rear truss faces
  const bannerMat = new THREE.MeshStandardMaterial({
    map: createGantryBannerTexture(),
    roughness: 0.42,
    metalness: 0.12,
  });
  const bannerGeo = new THREE.BoxGeometry(spanWidth - 0.6, 0.88, 0.06);
  const frontBanner = new THREE.Mesh(bannerGeo, bannerMat);
  frontBanner.position.set(0, (lowerY + upperY) * 0.5, gantryZ - 0.48);
  frontBanner.castShadow = true;
  const rearBanner = new THREE.Mesh(bannerGeo, bannerMat);
  rearBanner.position.set(0, (lowerY + upperY) * 0.5, gantryZ + 0.48);
  rearBanner.castShadow = true;
  gantry.add(frontBanner, rearBanner);

  // 5-light FIA starting light pods with sun visors facing approaching cars (-Z)
  const lightBar = new THREE.Mesh(new THREE.BoxGeometry(3.55, 0.58, 0.34), steelMat);
  lightBar.position.set(0, 3.68, gantryZ - 0.16);
  lightBar.castShadow = true;
  gantry.add(lightBar);

  const podGeo = new THREE.BoxGeometry(0.44, 0.44, 0.24);
  const visorGeo = new THREE.BoxGeometry(0.46, 0.04, 0.22);
  const podMat = new THREE.MeshStandardMaterial({
    color: '#161a20',
    roughness: 0.38,
    metalness: 0.45,
  });
  const bulbGeo = new THREE.CircleGeometry(0.14, 20);
  const lightMats: THREE.MeshStandardMaterial[] = [];

  for (let i = 0; i < 5; i++) {
    const x = (i - 2) * 0.68;
    const pod = new THREE.Mesh(podGeo, podMat);
    pod.position.set(x, 3.66, gantryZ - 0.32);
    pod.castShadow = true;

    const visor = new THREE.Mesh(visorGeo, podMat);
    visor.position.set(x, 3.89, gantryZ - 0.44);

    const bulbMat = new THREE.MeshStandardMaterial({
      color: '#2a0808',
      emissive: '#ff1e1e',
      emissiveIntensity: 0.0,
      roughness: 0.22,
      metalness: 0.1,
    });
    lightMats.push(bulbMat);

    const bulb = new THREE.Mesh(bulbGeo, bulbMat);
    bulb.position.set(x, 3.66, gantryZ - 0.445);
    bulb.rotation.y = Math.PI;
    gantry.add(pod, visor, bulb);
  }

  // Starting grid boxes behind s = 0
  const boxMat = new THREE.MeshStandardMaterial({
    color: '#dce2ea',
    roughness: 0.65,
  });
  const boxBarGeo = new THREE.PlaneGeometry(2.0, 0.14);
  boxBarGeo.rotateX(-Math.PI / 2);
  for (let slot = 0; slot < 4; slot++) {
    const zOffset = -6 - slot * 5;
    const xOffset = slot % 2 === 0 ? 1.8 : -1.8;
    const barFront = new THREE.Mesh(boxBarGeo, boxMat);
    barFront.position.set(xOffset, 0.015, zOffset);
    barFront.receiveShadow = true;
    gantry.add(barFront);
  }

  batchGroupByMaterial(gantry, false, false);
  lineMesh.receiveShadow = true;
  return { gantry, lightMats };
}

function buildBrakeBoard(
  board: BrakeBoardPose,
  postMat: THREE.MeshStandardMaterial,
  sideMat: THREE.MeshStandardMaterial,
  faceMatCache: Map<number, THREE.MeshStandardMaterial>,
): THREE.Group {
  const group = new THREE.Group();
  group.position.set(board.position.x, board.position.y, board.position.z);
  group.rotation.y = board.yaw;

  const postGeo = new THREE.BoxGeometry(0.065, 1.35, 0.065);
  for (const px of [-0.34, 0.34]) {
    const post = new THREE.Mesh(postGeo, postMat);
    post.position.set(px, 0.675, 0);
    post.castShadow = false;
    post.receiveShadow = false;
    group.add(post);
  }

  let faceMat = faceMatCache.get(board.distanceMeters);
  if (!faceMat) {
    faceMat = new THREE.MeshStandardMaterial({
      map: createBrakeBoardTexture(board.distanceMeters),
      roughness: 0.38,
    });
    faceMatCache.set(board.distanceMeters, faceMat);
  }

  const panelGeo = new THREE.BoxGeometry(1.02, 1.02, 0.06);
  const panel = new THREE.Mesh(panelGeo, [
    sideMat,
    sideMat,
    sideMat,
    sideMat,
    faceMat,
    faceMat,
  ]);
  panel.position.y = 1.46;
  panel.castShadow = false;
  panel.receiveShadow = false;
  group.add(panel);

  return group;
}

export function buildTrackMesh(track: TrackQuery): TrackVisual {
  const root = new THREE.Group();
  root.name = 'track-root';

  const total = track.definition.totalLength;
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
    const vAsphalt = s / 12;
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
    leftGrassSamples.push({ left: pt(-hw - 26), right: pt(-hw), v: vGrass });
    rightGrassSamples.push({ left: pt(hw), right: pt(hw + 26), v: vGrass });
  }

  // Enhanced micro-aggregate procedural PBR Asphalt
  const asphaltTex = createAsphaltTextures();
  const asphaltGeo = buildRibbonGeometry(asphaltSamples, true, 0);
  const asphaltMat = new THREE.MeshStandardMaterial({
    map: asphaltTex.map,
    normalMap: asphaltTex.normalMap,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap: asphaltTex.roughnessMap,
    roughness: 1.0,
    metalness: 0.06,
    envMapIntensity: 0.9,
  });
  const asphaltMesh = new THREE.Mesh(asphaltGeo, asphaltMat);
  asphaltMesh.receiveShadow = true;
  root.add(asphaltMesh);

  // Continuous dark rubbered-in racing-line ribbon along track.definition.racingLine
  const continuousRubber = buildContinuousRacingLineRubber(track);
  if (continuousRubber) {
    root.add(continuousRubber);
  }

  // Heavy braking-zone rubber marks
  root.add(buildBrakingRubberMarks(track));

  // White track-limit lines
  const lineMat = new THREE.MeshStandardMaterial({
    color: '#dde3eb',
    roughness: 0.65,
  });
  const leftLine = new THREE.Mesh(buildRibbonGeometry(leftLineSamples, true, 0.012), lineMat);
  const rightLine = new THREE.Mesh(buildRibbonGeometry(rightLineSamples, true, 0.012), lineMat);
  leftLine.receiveShadow = true;
  rightLine.receiveShadow = true;
  root.add(leftLine, rightLine);

  // Grass runoffs
  const grassTex = createGrassTexture();
  const grassMat = new THREE.MeshStandardMaterial({
    map: grassTex,
    roughness: 0.95,
    metalness: 0.0,
  });
  const leftGrass = new THREE.Mesh(buildRibbonGeometry(leftGrassSamples, true, -0.02), grassMat);
  const rightGrass = new THREE.Mesh(buildRibbonGeometry(rightGrassSamples, true, -0.02), grassMat);
  leftGrass.receiveShadow = true;
  rightGrass.receiveShadow = true;
  root.add(leftGrass, rightGrass);

  // Physics-aligned gravel traps
  const gravelZones = track.definition.gravelZones ?? [];
  if (gravelZones.length > 0) {
    const gravelTex = createGravelTextures();
    const gravelMat = new THREE.MeshStandardMaterial({
      map: gravelTex.map,
      normalMap: gravelTex.normalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughness: 0.96,
      metalness: 0.0,
    });
    for (const gravel of gravelZones) {
      root.add(buildGravelMesh(track, gravel, gravelMat));
    }
  }

  // Alternating red/white kerbs
  if (track.definition.kerbZones.length > 0) {
    const kerbMat = new THREE.MeshStandardMaterial({
      map: createKerbTexture(),
      roughness: 0.72,
      metalness: 0.05,
    });
    for (const kerb of track.definition.kerbZones) {
      root.add(buildKerbMesh(track, kerb, kerbMat));
    }
  }

  // Layered barriers + instanced catch-fencing posts & mesh panels + corner tire stacks
  root.add(buildLayeredBarriers(track, steps));

  // Start truss gantry & live 5-light countdown pods
  const { gantry, lightMats } = buildStartGantry(track);
  root.add(gantry);

  // 150 / 100 / 50m brake boards
  const postMat = new THREE.MeshStandardMaterial({ color: '#2b3948', roughness: 0.45, metalness: 0.6 });
  const sideMat = new THREE.MeshStandardMaterial({ color: '#16324f', roughness: 0.5 });
  const faceMatCache = new Map<number, THREE.MeshStandardMaterial>();
  for (const board of track.definition.brakeBoards) {
    root.add(buildBrakeBoard(board, postMat, sideMat, faceMatCache));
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
  };
}
