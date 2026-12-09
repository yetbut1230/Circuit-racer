import * as THREE from 'three';
import { wrapArcLength } from '../contracts/math';
import type { TrackQuery } from '../contracts/index';
import { batchGroupByMaterial, mergeGeometryParts, type GeometryPart } from './meshMergeUtils';

const BASE_TERRAIN_Y = -0.05;

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

interface ObstacleRect {
  cx: number;
  cz: number;
  cos: number;
  sin: number;
  halfW: number;
  halfD: number;
}

function isPointNearObstacle(
  x: number,
  z: number,
  obs: ObstacleRect,
  margin: number,
): boolean {
  const dx = x - obs.cx;
  const dz = z - obs.cz;
  const localX = dx * obs.cos - dz * obs.sin;
  const localZ = dx * obs.sin + dz * obs.cos;
  return (
    Math.abs(localX) < obs.halfW + margin &&
    Math.abs(localZ) < obs.halfD + margin
  );
}

function distanceOutsideObstacle(
  x: number,
  z: number,
  obs: ObstacleRect,
  margin: number,
): number {
  const dx = x - obs.cx;
  const dz = z - obs.cz;
  const lx = Math.abs(dx * obs.cos - dz * obs.sin) - (obs.halfW + margin);
  const lz = Math.abs(dx * obs.sin + dz * obs.cos) - (obs.halfD + margin);
  const ox = lx > 0 ? lx : 0;
  const oz = lz > 0 ? lz : 0;
  return Math.hypot(ox, oz);
}

function canPlaceRect(
  track: TrackQuery,
  cx: number,
  cz: number,
  yaw: number,
  halfW: number,
  halfD: number,
  barrierOffset: number,
  clearance: number,
): boolean {
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  const checkPoints: ReadonlyArray<[number, number]> = [
    [0, 0],
    [-halfW, -halfD],
    [halfW, -halfD],
    [-halfW, halfD],
    [halfW, halfD],
    [0, -halfD],
    [0, halfD],
    [-halfW, 0],
    [halfW, 0],
  ];

  for (const [lx, lz] of checkPoints) {
    const wx = cx + lx * cos + lz * sin;
    const wz = cz - lx * sin + lz * cos;
    const { s, d } = track.worldToFrenet({ x: wx, y: 0, z: wz });
    const c = track.sampleCenterline(s);
    if (Math.abs(d) <= c.halfWidth + barrierOffset + clearance) {
      return false;
    }
  }
  return true;
}

function overlapsExistingObstacles(
  cx: number,
  cz: number,
  yaw: number,
  halfW: number,
  halfD: number,
  obstacles: readonly ObstacleRect[],
  margin: number,
): boolean {
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  const probes: ReadonlyArray<[number, number]> = [
    [0, 0],
    [-halfW, -halfD],
    [halfW, -halfD],
    [-halfW, halfD],
    [halfW, halfD],
  ];
  for (const [lx, lz] of probes) {
    const wx = cx + lx * cos + lz * sin;
    const wz = cz - lx * sin + lz * cos;
    for (let i = 0; i < obstacles.length; i++) {
      if (isPointNearObstacle(wx, wz, obstacles[i], margin)) {
        return true;
      }
    }
  }
  return false;
}

function makeObstacle(
  cx: number,
  cz: number,
  yaw: number,
  halfW: number,
  halfD: number,
): ObstacleRect {
  return {
    cx,
    cz,
    cos: Math.cos(yaw),
    sin: Math.sin(yaw),
    halfW,
    halfD,
  };
}

interface Palette {
  navy: THREE.MeshStandardMaterial;
  steel: THREE.MeshStandardMaterial;
  white: THREE.MeshStandardMaterial;
  concrete: THREE.MeshStandardMaterial;
  glass: THREE.MeshStandardMaterial;
  balustradeGlass: THREE.MeshStandardMaterial;
  shutter: THREE.MeshStandardMaterial;
  darkRecess: THREE.MeshStandardMaterial;
  catchFence: THREE.MeshStandardMaterial;
  monitor: THREE.MeshStandardMaterial;
  beacon: THREE.MeshStandardMaterial;
}

function createRollerShutterTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const w = 256;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#2b3440';
  ctx.fillRect(0, 0, w, h);

  // Horizontal ribbed metallic shutter slats with top highlight & underside shadow
  for (let y = 0; y < h; y += 12) {
    ctx.fillStyle = '#3d4856';
    ctx.fillRect(0, y, w, 4);
    ctx.fillStyle = '#2d3642';
    ctx.fillRect(0, y + 4, w, 5);
    ctx.fillStyle = '#181e26';
    ctx.fillRect(0, y + 9, w, 3);
  }
  // Vertical side guide tracks & bottom rubber seal bar
  ctx.fillStyle = '#12161d';
  ctx.fillRect(0, 0, 10, h);
  ctx.fillRect(w - 10, 0, 10, h);
  ctx.fillStyle = '#161b22';
  ctx.fillRect(0, h - 14, w, 14);
  ctx.fillStyle = '#5a6675';
  ctx.fillRect(10, h - 16, w - 20, 2);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function createCatchFenceTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.clearRect(0, 0, size, size);

  // Crisp FIA vertical & horizontal welded wire grid
  const step = 16;
  ctx.strokeStyle = 'rgba(185, 198, 212, 0.92)';
  ctx.lineWidth = 2.2;
  for (let x = 0; x <= size; x += step) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, size);
    ctx.stroke();
  }
  for (let y = 0; y <= size; y += step) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(size, y);
    ctx.stroke();
  }

  // Heavier horizontal steel tension cables every 64px
  ctx.strokeStyle = 'rgba(72, 86, 102, 0.98)';
  ctx.lineWidth = 4;
  for (let y = 32; y < size; y += 64) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(size, y);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

function createPitApronTexture(bayCount: number): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const w = 1024;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const rand = createRng(4119);

  // Dark pit-lane tarmac base
  ctx.fillStyle = '#2a3038';
  ctx.fillRect(0, 0, w, h);

  // Concrete garage threshold apron along local -Z (canvas top y = 0..48)
  ctx.fillStyle = '#9aa3ae';
  ctx.fillRect(0, 0, w, 46);
  ctx.fillStyle = '#757f8b';
  ctx.fillRect(0, 44, w, 4);

  // Subtle tarmac mineral speckle across pit working & fast lanes
  for (let i = 0; i < 6500; i++) {
    const px = rand() * w;
    const py = 48 + rand() * (h - 48);
    const shade = 34 + Math.floor(rand() * 24);
    ctx.fillStyle = `rgb(${shade},${shade + 4},${shade + 8})`;
    ctx.fillRect(px, py, 2, 2);
  }

  // Subtle rubbered fast-lane groove (canvas y = 182..236, near pit wall)
  const fastGrad = ctx.createLinearGradient(0, 178, 0, 244);
  fastGrad.addColorStop(0, 'rgba(14, 17, 22, 0)');
  fastGrad.addColorStop(0.5, 'rgba(14, 17, 22, 0.34)');
  fastGrad.addColorStop(1, 'rgba(14, 17, 22, 0)');
  ctx.fillStyle = fastGrad;
  ctx.fillRect(0, 178, w, 66);

  // FIA working-lane / fast-lane separator: crisp white + alternating red/white safety stripe
  ctx.fillStyle = '#e8edf2';
  ctx.fillRect(0, 168, w, 5);
  for (let x = 0; x < w; x += 32) {
    ctx.fillStyle = (x / 32) % 2 === 0 ? '#cc2929' : '#e8edf2';
    ctx.fillRect(x, 175, 24, 4);
  }

  // Track-side pit-wall edge line (canvas bottom y = 246..252)
  ctx.fillStyle = '#dfe5ed';
  ctx.fillRect(0, 246, w, 5);

  // 9 crisp painted FIA pit-box bays aligned with garage bays
  const padX = 56;
  const usableW = w - padX * 2;
  const bayW = usableW / bayCount;

  for (let i = 0; i < bayCount; i++) {
    const bx = padX + i * bayW;
    const cx = bx + bayW * 0.5;

    // Subtle dark rubber stop patch inside each pit box
    ctx.fillStyle = 'rgba(15, 18, 23, 0.32)';
    ctx.fillRect(bx + 14, 78, bayW - 28, 66);

    // Bay divider line on concrete threshold
    ctx.fillStyle = '#5e6874';
    ctx.fillRect(bx, 0, 2, 46);

    // Painted white pit-box perimeter frame with open entry/exit corners
    const left = bx + 10;
    const right = bx + bayW - 10;
    const top = 64;
    const bot = 152;
    ctx.strokeStyle = '#eef3f8';
    ctx.lineWidth = 3;
    ctx.beginPath();
    // Top & bottom long rails
    ctx.moveTo(left + 12, top);
    ctx.lineTo(right - 12, top);
    ctx.moveTo(left + 12, bot);
    ctx.lineTo(right - 12, bot);
    // Corner L-brackets
    ctx.moveTo(left, top + 16);
    ctx.lineTo(left, top);
    ctx.lineTo(left + 16, top);
    ctx.moveTo(right, top + 16);
    ctx.lineTo(right, top);
    ctx.lineTo(right - 16, top);
    ctx.moveTo(left, bot - 16);
    ctx.lineTo(left, bot);
    ctx.lineTo(left + 16, bot);
    ctx.moveTo(right, bot - 16);
    ctx.lineTo(right, bot);
    ctx.lineTo(right - 16, bot);
    ctx.stroke();

    // Yellow FIA front-wheel stop mark inside box
    ctx.fillStyle = '#e5a91a';
    ctx.fillRect(right - 22, top + 12, 5, bot - top - 24);

    // Bay number painted on apron
    ctx.fillStyle = 'rgba(232, 238, 245, 0.78)';
    ctx.font = 'bold 20px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`0${i + 1}`, cx - 6, (top + bot) * 0.5);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function createGrassTerrainTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const rand = createRng(8821);

  // Sunlit natural motorsport meadow base
  ctx.fillStyle = '#4e753b';
  ctx.fillRect(0, 0, size, size);

  // Seamless periodic subtle mown-turf stripe bands (4 full cycles per 1024px)
  for (let y = 0; y < size; y += 4) {
    const wave = Math.sin((y / size) * Math.PI * 8);
    if (wave > 0) {
      ctx.fillStyle = `rgba(148, 184, 96, ${(wave * 0.065).toFixed(3)})`;
    } else {
      ctx.fillStyle = `rgba(28, 54, 24, ${(-wave * 0.06).toFixed(3)})`;
    }
    ctx.fillRect(0, y, size, 4);
  }

  // Helper to paint seamlessly wrapped circles across tile edges
  const drawWrappedDisc = (
    cx: number,
    cy: number,
    r: number,
    color: string,
  ): void => {
    ctx.fillStyle = color;
    for (let ox = -size; ox <= size; ox += size) {
      for (let oy = -size; oy <= size; oy += size) {
        const px = cx + ox;
        const py = cy + oy;
        if (px + r < 0 || px - r > size || py + r < 0 || py - r > size) continue;
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  };

  // Large soft organic meadow tonal blotches (warm olive + deep clover)
  for (let i = 0; i < 110; i++) {
    const cx = rand() * size;
    const cy = rand() * size;
    const r = 38 + rand() * 88;
    const warm = rand() > 0.48;
    const alpha = (0.045 + rand() * 0.055).toFixed(3);
    drawWrappedDisc(
      cx,
      cy,
      r,
      warm ? `rgba(138, 162, 74, ${alpha})` : `rgba(34, 68, 30, ${alpha})`,
    );
  }

  // Medium turf patches
  for (let i = 0; i < 360; i++) {
    const cx = rand() * size;
    const cy = rand() * size;
    const r = 10 + rand() * 26;
    const light = rand() > 0.5;
    const alpha = (0.05 + rand() * 0.06).toFixed(3);
    drawWrappedDisc(
      cx,
      cy,
      r,
      light ? `rgba(124, 158, 76, ${alpha})` : `rgba(40, 74, 34, ${alpha})`,
    );
  }

  // Fine directional grass-blade texture grain (wrapped)
  for (let i = 0; i < 14000; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const len = 3 + rand() * 7;
    const dx = (rand() - 0.5) * 3;
    const pick = rand();
    if (pick < 0.35) {
      ctx.fillStyle = 'rgba(154, 184, 92, 0.19)';
    } else if (pick < 0.72) {
      ctx.fillStyle = 'rgba(42, 76, 33, 0.22)';
    } else {
      ctx.fillStyle = 'rgba(116, 146, 68, 0.16)';
    }
    ctx.fillRect(x, y, 1.6 + Math.abs(dx) * 0.4, len);
    if (y + len > size) {
      ctx.fillRect(x, y - size, 1.6 + Math.abs(dx) * 0.4, len);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

function createArchitecturePalette(): Palette {
  const shutterTex = createRollerShutterTexture();
  const catchFenceTex = createCatchFenceTexture();
  return {
    navy: new THREE.MeshStandardMaterial({
      color: '#16324f',
      roughness: 0.42,
      metalness: 0.28,
    }),
    steel: new THREE.MeshStandardMaterial({
      color: '#2e3a48',
      roughness: 0.36,
      metalness: 0.78,
    }),
    white: new THREE.MeshStandardMaterial({
      color: '#dfe5ed',
      roughness: 0.56,
      metalness: 0.08,
    }),
    concrete: new THREE.MeshStandardMaterial({
      color: '#c9d0d9',
      roughness: 0.86,
      metalness: 0.04,
    }),
    glass: new THREE.MeshStandardMaterial({
      color: '#1a3a5c',
      roughness: 0.10,
      metalness: 0.86,
      envMapIntensity: 1.55,
    }),
    balustradeGlass: new THREE.MeshStandardMaterial({
      color: '#6ca4d8',
      roughness: 0.12,
      metalness: 0.4,
      transparent: true,
      opacity: 0.38,
      side: THREE.DoubleSide,
    }),
    shutter: new THREE.MeshStandardMaterial({
      color: shutterTex ? '#ffffff' : '#2a323d',
      map: shutterTex,
      roughness: 0.50,
      metalness: 0.52,
    }),
    darkRecess: new THREE.MeshStandardMaterial({
      color: '#10141b',
      roughness: 0.90,
      metalness: 0.10,
    }),
    catchFence: new THREE.MeshStandardMaterial({
      color: catchFenceTex ? '#d4dde6' : '#5e6b78',
      map: catchFenceTex,
      alphaTest: catchFenceTex ? 0.35 : 0,
      roughness: 0.45,
      metalness: 0.72,
      side: THREE.DoubleSide,
    }),
    monitor: new THREE.MeshStandardMaterial({
      color: '#0e1b2a',
      emissive: '#1e5080',
      emissiveIntensity: 0.48,
      roughness: 0.25,
    }),
    beacon: new THREE.MeshStandardMaterial({
      color: '#ff2b2b',
      emissive: '#ff2b2b',
      emissiveIntensity: 2.2,
    }),
  };
}

/**
 * Build the Pit Building: recessed garage bays with ribbed roller shutters, overhanging
 * cantilevered roof eaves, reflective VIP glass curtain wall, and rooftop technical units.
 * Main opaque structure goes into `shadowGroup`; transparent balcony glass goes into `nonShadowGroup`.
 */
function buildPitBuilding(
  palette: Palette,
  bayCount: number,
  bayWidth: number,
  depth: number,
): { shadowPart: THREE.Group; nonShadowPart: THREE.Group } {
  const shadowPart = new THREE.Group();
  const nonShadowPart = new THREE.Group();

  const totalWidth = bayCount * bayWidth;
  const frontZ = depth * 0.5;
  const bodyHeight = 8.0;

  // Rear structural core recessed behind garage bay alcoves
  const rearCore = new THREE.Mesh(
    new THREE.BoxGeometry(totalWidth, bodyHeight, depth - 1.8),
    palette.white,
  );
  rearCore.position.set(0, bodyHeight * 0.5, -0.9);
  shadowPart.add(rearCore);

  // Mid-floor architectural fascia slab + overhanging pit-apron entrance canopy
  const midSlab = new THREE.Mesh(
    new THREE.BoxGeometry(totalWidth + 0.6, 0.56, depth + 2.0),
    palette.navy,
  );
  midSlab.position.set(0, 3.82, 0.72);
  shadowPart.add(midSlab);

  const apronCanopy = new THREE.Mesh(
    new THREE.BoxGeometry(totalWidth + 0.5, 0.18, 2.9),
    palette.white,
  );
  apronCanopy.position.set(0, 3.50, frontZ + 1.15);
  shadowPart.add(apronCanopy);

  // Transparent VIP hospitality balcony glass balustrade (MUST stay castShadow = false)
  const balconyRail = new THREE.Mesh(
    new THREE.BoxGeometry(totalWidth + 0.4, 0.98, 0.08),
    palette.balustradeGlass,
  );
  balconyRail.position.set(0, 4.58, frontZ + 1.56);
  nonShadowPart.add(balconyRail);

  // Cantilevered overhanging roof eaves extending over the VIP terrace
  const roofEavesDeck = new THREE.Mesh(
    new THREE.BoxGeometry(totalWidth + 1.6, 0.24, depth + 3.4),
    palette.white,
  );
  roofEavesDeck.position.set(0, bodyHeight + 0.42, 1.15);
  shadowPart.add(roofEavesDeck);

  const roofFascia = new THREE.Mesh(
    new THREE.BoxGeometry(totalWidth + 1.68, 0.52, depth + 3.46),
    palette.navy,
  );
  roofFascia.position.set(0, bodyHeight + 0.14, 1.15);
  shadowPart.add(roofFascia);

  // Recessed bay divider piers, roller shutters, VIP glass curtain wall, steel mullions & eaves beams
  const columnGeo = new THREE.BoxGeometry(0.52, bodyHeight, 1.55);
  const eavesBeamGeo = new THREE.BoxGeometry(0.24, 0.30, 3.3);
  const canopyStrutGeo = new THREE.BoxGeometry(0.12, 1.55, 0.12);
  const bayAlcoveBackGeo = new THREE.BoxGeometry(bayWidth - 1.0, 3.35, 0.18);
  const shutterGeo = new THREE.BoxGeometry(bayWidth - 1.45, 2.85, 0.14);
  const baySignGeo = new THREE.BoxGeometry(bayWidth - 1.2, 0.36, 0.16);
  const vipWindowGeo = new THREE.BoxGeometry(bayWidth - 0.72, 3.15, 0.20);
  const mullionGeo = new THREE.BoxGeometry(0.15, 3.25, 0.28);
  const transomGeo = new THREE.BoxGeometry(bayWidth - 0.7, 0.14, 0.26);

  for (let i = 0; i <= bayCount; i++) {
    const x = -totalWidth * 0.5 + i * bayWidth;
    const col = new THREE.Mesh(columnGeo, palette.navy);
    col.position.set(x, bodyHeight * 0.5, frontZ - 0.55);
    shadowPart.add(col);

    // Cantilevered steel eaves support beam under roof overhang
    const beam = new THREE.Mesh(eavesBeamGeo, palette.steel);
    beam.position.set(x, bodyHeight - 0.16, frontZ + 1.1);
    shadowPart.add(beam);

    // Diagonal canopy tie-back strut
    const strut = new THREE.Mesh(canopyStrutGeo, palette.steel);
    strut.position.set(x, 4.18, frontZ + 1.05);
    strut.rotation.x = 0.72;
    shadowPart.add(strut);
  }

  for (let i = 0; i < bayCount; i++) {
    const cx = -totalWidth * 0.5 + (i + 0.5) * bayWidth;

    // Deep recessed garage bay alcove + ribbed roller-shutter door
    const recessBack = new THREE.Mesh(bayAlcoveBackGeo, palette.darkRecess);
    recessBack.position.set(cx, 1.68, frontZ - 0.92);
    shadowPart.add(recessBack);

    const mode = i % 3;
    const shutter = new THREE.Mesh(shutterGeo, palette.shutter);
    if (mode === 1) {
      shutter.position.set(cx, 2.68, frontZ - 0.54);
      shutter.scale.y = 0.32;
    } else if (mode === 2) {
      shutter.position.set(cx, 2.25, frontZ - 0.54);
      shutter.scale.y = 0.62;
    } else {
      shutter.position.set(cx, 1.44, frontZ - 0.54);
    }
    shadowPart.add(shutter);

    // Garage entrance header fascia
    const header = new THREE.Mesh(baySignGeo, palette.white);
    header.position.set(cx, 3.34, frontZ + 0.08);
    shadowPart.add(header);

    // Upper floor reflective VIP glass curtain wall + steel mullions & transom
    const win = new THREE.Mesh(vipWindowGeo, palette.glass);
    win.position.set(cx, 5.82, frontZ - 0.16);
    shadowPart.add(win);

    const transom = new THREE.Mesh(transomGeo, palette.steel);
    transom.position.set(cx, 6.28, frontZ - 0.10);
    shadowPart.add(transom);

    for (const mx of [-bayWidth * 0.22, 0, bayWidth * 0.22]) {
      const mullion = new THREE.Mesh(mullionGeo, palette.steel);
      mullion.position.set(cx + mx, 5.82, frontZ - 0.10);
      shadowPart.add(mullion);
    }
  }

  // Rooftop HVAC units, louvered plant screen, and telemetry equipment housings
  const hvacGeo = new THREE.BoxGeometry(3.1, 1.05, 2.4);
  const ventGeo = new THREE.BoxGeometry(1.1, 0.36, 1.1);
  for (let i = 0; i < 5; i++) {
    const hx = -totalWidth * 0.38 + i * (totalWidth * 0.19);
    const hvac = new THREE.Mesh(hvacGeo, palette.concrete);
    hvac.position.set(hx, bodyHeight + 1.06, -0.8);
    shadowPart.add(hvac);

    const vent = new THREE.Mesh(ventGeo, palette.steel);
    vent.position.set(hx, bodyHeight + 1.72, -0.8);
    shadowPart.add(vent);
  }

  const plantScreen = new THREE.Mesh(
    new THREE.BoxGeometry(totalWidth * 0.72, 1.35, 0.22),
    palette.steel,
  );
  plantScreen.position.set(0, bodyHeight + 1.22, 0.95);
  shadowPart.add(plantScreen);

  return { shadowPart, nonShadowPart };
}

/**
 * Build the Race Control Tower overlooking Start/Finish, facing local +Z.
 * Main opaque structure goes into `shadowPart`; aviation beacon into `nonShadowPart`.
 */
function buildRaceControlTower(
  palette: Palette,
): { shadowPart: THREE.Group; nonShadowPart: THREE.Group } {
  const shadowPart = new THREE.Group();
  const nonShadowPart = new THREE.Group();

  const plinth = new THREE.Mesh(new THREE.BoxGeometry(8.2, 1.1, 8.2), palette.concrete);
  plinth.position.set(0, 0.55, 0);
  shadowPart.add(plinth);

  const shaft = new THREE.Mesh(new THREE.BoxGeometry(6.6, 14.6, 6.6), palette.white);
  shaft.position.set(0, 7.3, 0);
  shadowPart.add(shaft);

  // Exoskeletal steel corner columns & architectural cross-bands
  const ribGeo = new THREE.BoxGeometry(0.48, 15.0, 0.48);
  for (const sx of [-3.2, 3.2]) {
    for (const sz of [-3.2, 3.2]) {
      const rib = new THREE.Mesh(ribGeo, palette.steel);
      rib.position.set(sx, 7.5, sz);
      shadowPart.add(rib);
    }
  }

  // Mid steward observation deck + main cantilevered upper race-control deck
  for (const deck of [
    { y: 7.4, w: 8.6, d: 7.8, h: 2.2, overhang: 0.7 },
    { y: 11.4, w: 10.6, d: 9.2, h: 2.75, overhang: 1.2 },
  ]) {
    const deckBase = new THREE.Mesh(new THREE.BoxGeometry(deck.w, 0.48, deck.d), palette.navy);
    deckBase.position.set(0, deck.y, 0.6);
    shadowPart.add(deckBase);

    const deckGlass = new THREE.Mesh(
      new THREE.BoxGeometry(deck.w - 0.5, deck.h, deck.d - 0.5),
      palette.glass,
    );
    deckGlass.position.set(0, deck.y + 0.24 + deck.h * 0.5, 0.6);
    shadowPart.add(deckGlass);

    // Vertical window mullions along front panoramic glass
    const mullionGeo = new THREE.BoxGeometry(0.16, deck.h + 0.1, 0.24);
    for (const mx of [-deck.w * 0.3, 0, deck.w * 0.3]) {
      const mul = new THREE.Mesh(mullionGeo, palette.steel);
      mul.position.set(mx, deck.y + 0.24 + deck.h * 0.5, 0.6 + (deck.d - 0.4) * 0.5);
      shadowPart.add(mul);
    }

    const deckRoof = new THREE.Mesh(
      new THREE.BoxGeometry(deck.w + deck.overhang, 0.38, deck.d + deck.overhang),
      palette.white,
    );
    deckRoof.position.set(0, deck.y + 0.42 + deck.h, 0.85);
    shadowPart.add(deckRoof);

    const deckRoofTrim = new THREE.Mesh(
      new THREE.BoxGeometry(deck.w + deck.overhang + 0.1, 0.18, deck.d + deck.overhang + 0.1),
      palette.navy,
    );
    deckRoofTrim.position.set(0, deck.y + 0.66 + deck.h, 0.85);
    shadowPart.add(deckRoofTrim);
  }

  // Rooftop telemetry unit + communications mast
  const commsBox = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.95, 2.6), palette.concrete);
  commsBox.position.set(0, 15.4, 0.3);
  shadowPart.add(commsBox);

  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.18, 5.4, 8), palette.steel);
  mast.position.set(0, 18.0, 0.3);
  shadowPart.add(mast);

  const crossArm = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.10, 0.10), palette.steel);
  crossArm.position.set(0, 19.2, 0.3);
  shadowPart.add(crossArm);

  // Glowing aviation beacon (non-shadow)
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.18, 8, 6), palette.beacon);
  beacon.position.set(0, 20.8, 0.3);
  nonShadowPart.add(beacon);

  return { shadowPart, nonShadowPart };
}

/**
 * Build a pit wall segment with concrete barrier, FIA catch-fence wire-mesh section atop,
 * and 4 race-engineer timing stands facing local +Z. All castShadow = false.
 */
function buildPitWall(palette: Palette, length: number): THREE.Group {
  const group = new THREE.Group();

  const wall = new THREE.Mesh(new THREE.BoxGeometry(length, 1.04, 0.62), palette.white);
  wall.position.set(0, 0.52, 0);
  group.add(wall);

  const cap = new THREE.Mesh(new THREE.BoxGeometry(length + 0.12, 0.18, 0.70), palette.navy);
  cap.position.set(0, 1.11, 0);
  group.add(cap);

  // FIA catch-fence wire-mesh section atop the concrete pit wall
  const fenceHeight = 1.9;
  const fenceGeo = new THREE.PlaneGeometry(length - 0.6, fenceHeight);
  const uv = fenceGeo.getAttribute('uv');
  const repeatU = Math.max(12, Math.round(length / 2.2));
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) * repeatU, uv.getY(i) * 1.6);
  }
  const fencePanel = new THREE.Mesh(fenceGeo, palette.catchFence);
  fencePanel.position.set(0, 1.20 + fenceHeight * 0.5, 0.14);
  group.add(fencePanel);

  // Galvanized steel catch-fence stanchions & top/mid tension rails
  const postCount = Math.max(12, Math.floor(length / 4.2));
  const fencePostGeo = new THREE.BoxGeometry(0.09, fenceHeight + 0.15, 0.09);
  const overhangArmGeo = new THREE.BoxGeometry(0.08, 0.08, 0.52);
  for (let i = 0; i <= postCount; i++) {
    const px = -length * 0.5 + 0.35 + (i / postCount) * (length - 0.7);
    const post = new THREE.Mesh(fencePostGeo, palette.steel);
    post.position.set(px, 1.20 + fenceHeight * 0.5, 0.14);
    group.add(post);

    const arm = new THREE.Mesh(overhangArmGeo, palette.steel);
    arm.position.set(px, 1.20 + fenceHeight + 0.04, 0.32);
    arm.rotation.x = -0.32;
    group.add(arm);
  }

  for (const ry of [1.26, 2.15, 1.20 + fenceHeight]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(length - 0.4, 0.07, 0.07), palette.steel);
    rail.position.set(0, ry, 0.14);
    group.add(rail);
  }

  // 4 race-engineer timing stands behind pit wall with telemetry screens & canopies
  const standCount = 4;
  const postGeo = new THREE.BoxGeometry(0.11, 1.9, 0.11);
  const monitorGeo = new THREE.BoxGeometry(0.92, 0.48, 0.08);
  const deskGeo = new THREE.BoxGeometry(4.2, 1.36, 1.42);
  const roofGeo = new THREE.BoxGeometry(4.6, 0.16, 2.2);

  for (let i = 0; i < standCount; i++) {
    const sx = ((i + 0.5) / standCount - 0.5) * (length * 0.82);
    const base = new THREE.Mesh(deskGeo, palette.navy);
    base.position.set(sx, 0.68, -0.84);
    const roof = new THREE.Mesh(roofGeo, palette.white);
    roof.position.set(sx, 2.58, -0.74);

    for (const px of [-2.0, 2.0]) {
      const post = new THREE.Mesh(postGeo, palette.steel);
      post.position.set(sx + px, 1.64, -1.42);
      group.add(post);
    }
    for (const mx of [-1.15, 0, 1.15]) {
      const mon = new THREE.Mesh(monitorGeo, palette.monitor);
      mon.position.set(sx + mx, 1.66, -0.46);
      mon.rotation.x = -0.14;
      group.add(mon);
    }
    group.add(base, roof);
  }

  return group;
}

/**
 * Build the paved Pit Lane Asphalt Apron with painted FIA pit-box bays.
 * Strictly 1 draw call, receiveShadow = true, castShadow = false.
 */
function buildPitApron(length: number, width: number, bayCount: number): THREE.Mesh {
  const tex = createPitApronTexture(bayCount);
  const geo = new THREE.PlaneGeometry(length, width);
  geo.rotateX(-Math.PI / 2);

  const mat = new THREE.MeshStandardMaterial({
    color: tex ? '#ffffff' : '#2a3038',
    map: tex,
    roughness: 0.82,
    metalness: 0.06,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'pit-lane-apron';
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  return mesh;
}

interface SpectatorEntry {
  x: number;
  y: number;
  z: number;
  yaw: number;
  colorIdx: number;
  scaleY: number;
}

/**
 * Build a multi-tier stepped grandstand with cantilevered angled sun-shade canopy & steel trusses.
 * Caller merges all grandstands together into nonShadowGroup (castShadow = false).
 */
function buildGrandstand(
  palette: Palette,
  length: number,
  depth: number,
  height: number,
  worldCx: number,
  worldCy: number,
  worldCz: number,
  worldYaw: number,
  spectatorsOut: SpectatorEntry[],
  rand: () => number,
): THREE.Group {
  const group = new THREE.Group();
  const tiers = 9;
  const frontZ = depth * 0.5;
  const backZ = -depth * 0.5;

  // Front concrete retaining wall + clear safety balustrade
  const frontWall = new THREE.Mesh(new THREE.BoxGeometry(length, 1.25, 0.45), palette.concrete);
  frontWall.position.set(0, 0.625, frontZ - 0.22);
  group.add(frontWall);

  const frontGlass = new THREE.Mesh(
    new THREE.BoxGeometry(length - 0.8, 0.82, 0.06),
    palette.balustradeGlass,
  );
  frontGlass.position.set(0, 1.66, frontZ - 0.22);
  group.add(frontGlass);

  // Multi-tier stepped seating decks rising from front (+Z) to back (-Z)
  const tierDepth = (depth - 1.3) / tiers;
  const tierRise = (height * 0.62) / tiers;
  const cosYaw = Math.cos(worldYaw);
  const sinYaw = Math.sin(worldYaw);

  for (let t = 0; t < tiers; t++) {
    const z = frontZ - 0.72 - (t + 0.5) * tierDepth;
    const h = 1.2 + (t + 1) * tierRise;
    const riser = new THREE.Mesh(
      new THREE.BoxGeometry(length - 0.4, h, tierDepth + 0.05),
      t % 2 === 0 ? palette.navy : palette.concrete,
    );
    riser.position.set(0, h * 0.5, z);
    group.add(riser);

    // Populate spectator seats along tier (leaving vertical staircase aisles every 14m)
    const seatSpacing = 0.88;
    const seatSpan = length - 2.4;
    const seatCount = Math.floor(seatSpan / seatSpacing);
    for (let sIdx = 0; sIdx < seatCount; sIdx++) {
      const lx = -seatSpan * 0.5 + (sIdx + 0.5) * seatSpacing;
      if (Math.abs((lx + 28) % 14) < 1.1) continue;
      if (rand() > 0.82) continue;

      const wx = worldCx + lx * cosYaw + z * sinYaw;
      const wz = worldCz - lx * sinYaw + z * cosYaw;
      spectatorsOut.push({
        x: wx,
        y: worldCy + h,
        z: wz,
        yaw: worldYaw + (rand() - 0.5) * 0.25,
        colorIdx: Math.floor(rand() * 6),
        scaleY: 0.88 + rand() * 0.24,
      });
    }
  }

  // Side cheek walls & rear cladding wall
  const cheekGeo = new THREE.BoxGeometry(0.45, height * 0.82, depth);
  const leftCheek = new THREE.Mesh(cheekGeo, palette.navy);
  leftCheek.position.set(-length * 0.5 + 0.22, height * 0.41, 0);
  const rightCheek = new THREE.Mesh(cheekGeo, palette.navy);
  rightCheek.position.set(length * 0.5 - 0.22, height * 0.41, 0);
  group.add(leftCheek, rightCheek);

  const rearWall = new THREE.Mesh(
    new THREE.BoxGeometry(length, height * 0.86, 0.45),
    palette.white,
  );
  rearWall.position.set(0, height * 0.43, backZ + 0.22);
  group.add(rearWall);

  // Rear steel stanchions & cantilevered angled sun-shade roof canopy with steel trusses
  const trussCount = Math.max(5, Math.floor(length / 10));
  const colGeo = new THREE.BoxGeometry(0.40, height * 1.04, 0.40);
  const rafterGeo = new THREE.BoxGeometry(0.24, 0.34, depth + 3.0);
  const lowerChordGeo = new THREE.BoxGeometry(0.18, 0.18, depth + 2.6);
  const strutGeo = new THREE.BoxGeometry(0.14, 1.4, 0.14);

  const canopy = new THREE.Group();
  canopy.position.set(0, height * 0.98, 0.72);
  canopy.rotation.x = 0.095;

  const roofDeck = new THREE.Mesh(
    new THREE.BoxGeometry(length + 1.6, 0.24, depth + 3.0),
    palette.white,
  );
  roofDeck.position.y = 0.44;
  canopy.add(roofDeck);

  const fascia = new THREE.Mesh(
    new THREE.BoxGeometry(length + 1.66, 0.46, 0.34),
    palette.navy,
  );
  fascia.position.set(0, 0.26, (depth + 3.0) * 0.5 - 0.17);
  canopy.add(fascia);

  for (const pz of [-depth * 0.28, 0, depth * 0.28]) {
    const purlin = new THREE.Mesh(
      new THREE.BoxGeometry(length + 0.8, 0.14, 0.14),
      palette.steel,
    );
    purlin.position.set(0, 0.18, pz);
    canopy.add(purlin);
  }

  for (let i = 0; i < trussCount; i++) {
    const x = -length * 0.46 + (i / (trussCount - 1)) * (length * 0.92);
    const col = new THREE.Mesh(colGeo, palette.steel);
    col.position.set(x, height * 0.52, backZ + 0.44);
    group.add(col);

    const rafter = new THREE.Mesh(rafterGeo, palette.steel);
    rafter.position.set(x, 0.18, 0);
    canopy.add(rafter);

    const chord = new THREE.Mesh(lowerChordGeo, palette.steel);
    chord.position.set(x, -0.54, -0.35);
    chord.rotation.x = -0.055;
    canopy.add(chord);

    for (const sz of [-depth * 0.3, 0, depth * 0.25]) {
      const strut = new THREE.Mesh(strutGeo, palette.steel);
      strut.position.set(x, -0.18, sz);
      strut.rotation.x = 0.42;
      canopy.add(strut);
    }
  }

  group.add(canopy);
  return group;
}

function buildSpectatorPool(spectators: readonly SpectatorEntry[]): THREE.Group {
  const group = new THREE.Group();
  if (spectators.length === 0) return group;

  const torsoGeo = new THREE.BoxGeometry(0.42, 0.52, 0.24);
  const headGeo = new THREE.IcosahedronGeometry(0.14, 0);

  const crowdMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    roughness: 0.84,
    metalness: 0.04,
  });
  const headMat = new THREE.MeshStandardMaterial({
    color: '#d8b49a',
    roughness: 0.78,
    metalness: 0.0,
  });

  const torsoMesh = new THREE.InstancedMesh(torsoGeo, crowdMat, spectators.length);
  const headMesh = new THREE.InstancedMesh(headGeo, headMat, spectators.length);
  torsoMesh.castShadow = false;
  torsoMesh.receiveShadow = false;
  headMesh.castShadow = false;
  headMesh.receiveShadow = false;

  const shirtPalette = [
    new THREE.Color('#16324f'),
    new THREE.Color('#e2e8f0'),
    new THREE.Color('#d62828'),
    new THREE.Color('#e09f1f'),
    new THREE.Color('#2b6cb0'),
    new THREE.Color('#475569'),
  ];

  const dummy = new THREE.Object3D();
  for (let i = 0; i < spectators.length; i++) {
    const sp = spectators[i];
    dummy.position.set(sp.x, sp.y + 0.26 * sp.scaleY, sp.z);
    dummy.rotation.set(0, sp.yaw, 0);
    dummy.scale.set(1, sp.scaleY, 1);
    dummy.updateMatrix();
    torsoMesh.setMatrixAt(i, dummy.matrix);
    torsoMesh.setColorAt(i, shirtPalette[sp.colorIdx]);

    dummy.position.set(sp.x, sp.y + 0.64 * sp.scaleY, sp.z);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    headMesh.setMatrixAt(i, dummy.matrix);
  }

  torsoMesh.instanceMatrix.needsUpdate = true;
  headMesh.instanceMatrix.needsUpdate = true;
  if (torsoMesh.instanceColor) torsoMesh.instanceColor.needsUpdate = true;

  group.add(torsoMesh, headMesh);
  return group;
}

function createSponsorAdTextures(): Array<THREE.CanvasTexture | null> {
  if (typeof document === 'undefined') return [null, null, null, null];
  const specs = [
    { bg: '#16324f', fg: '#ffffff', accent: '#d62828', label: 'INFINITY RACING' },
    { bg: '#dfe5ed', fg: '#16324f', accent: '#16324f', label: 'APEX MOTORSPORT' },
    { bg: '#141922', fg: '#f8fafc', accent: '#38bdf8', label: 'AERO LAB GT3' },
    { bg: '#9b1c1c', fg: '#ffffff', accent: '#f59e0b', label: 'CARBON TECH' },
  ];

  return specs.map((sp) => {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = sp.bg;
      ctx.fillRect(0, 0, 512, 128);
      ctx.fillStyle = sp.accent;
      ctx.fillRect(0, 0, 26, 128);
      ctx.fillRect(486, 0, 26, 128);
      ctx.strokeStyle = sp.fg;
      ctx.lineWidth = 4;
      ctx.strokeRect(6, 6, 500, 116);
      ctx.fillStyle = sp.fg;
      ctx.font = 'bold 44px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(sp.label, 256, 66);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
  });
}

function buildTracksideSponsorBoards(
  track: TrackQuery,
  obstacles: readonly ObstacleRect[],
): THREE.Group {
  const group = new THREE.Group();
  const total = track.definition.totalLength;
  const barrierOffset = track.definition.barrierOffset ?? 8;

  interface BoardPlacement {
    x: number;
    y: number;
    z: number;
    yaw: number;
    brandIdx: number;
  }

  const boards: BoardPlacement[] = [];
  const count = 28;
  for (let i = 0; i < count; i++) {
    const s = ((i + 0.35) / count) * total;
    const c = track.sampleCenterline(s);
    const side: 1 | -1 = i % 2 === 0 ? 1 : -1;
    const d = side * (c.halfWidth + barrierOffset + 2.4);
    const wx = c.position.x + c.right.x * d;
    const wz = c.position.z + c.right.z * d;
    const yaw = Math.atan2(-side * c.right.x, -side * c.right.z);

    if (!canPlaceRect(track, wx, wz, yaw, 3.4, 0.6, barrierOffset, 1.2)) continue;
    let hitsObs = false;
    for (let k = 0; k < obstacles.length; k++) {
      if (isPointNearObstacle(wx, wz, obstacles[k], 2.2)) {
        hitsObs = true;
        break;
      }
    }
    if (hitsObs) continue;

    boards.push({ x: wx, y: c.position.y, z: wz, yaw, brandIdx: i % 4 });
  }

  if (boards.length === 0) return group;

  const frameGeo = new THREE.BoxGeometry(6.2, 1.55, 0.22);
  const frameMat = new THREE.MeshStandardMaterial({
    color: '#222c38',
    roughness: 0.45,
    metalness: 0.65,
  });
  const framesMesh = new THREE.InstancedMesh(frameGeo, frameMat, boards.length);
  framesMesh.castShadow = false;
  framesMesh.receiveShadow = false;

  const dummy = new THREE.Object3D();
  const byBrand: BoardPlacement[][] = [[], [], [], []];

  for (let i = 0; i < boards.length; i++) {
    const b = boards[i];
    dummy.position.set(b.x, b.y + 1.1, b.z);
    dummy.rotation.set(0, b.yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    framesMesh.setMatrixAt(i, dummy.matrix);
    byBrand[b.brandIdx].push(b);
  }
  framesMesh.instanceMatrix.needsUpdate = true;
  group.add(framesMesh);

  const faceGeo = new THREE.PlaneGeometry(5.9, 1.32);
  const brandTextures = createSponsorAdTextures();
  const fallbackColors = ['#16324f', '#dfe5ed', '#141922', '#9b1c1c'];
  for (let brand = 0; brand < 4; brand++) {
    const list = byBrand[brand];
    if (list.length === 0) continue;
    const tex = brandTextures[brand];
    const faceMat = new THREE.MeshStandardMaterial({
      color: tex ? '#ffffff' : fallbackColors[brand],
      map: tex,
      roughness: 0.42,
      metalness: 0.08,
    });
    const inst = new THREE.InstancedMesh(faceGeo, faceMat, list.length);
    inst.castShadow = false;
    inst.receiveShadow = false;
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      const cos = Math.cos(b.yaw);
      const sin = Math.sin(b.yaw);
      dummy.position.set(b.x + sin * 0.13, b.y + 1.1, b.z + cos * 0.13);
      dummy.rotation.set(0, b.yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);
  }

  return group;
}

function buildTracksideFlags(
  track: TrackQuery,
  obstacles: readonly ObstacleRect[],
  sampleTerrainHeight: (x: number, z: number) => number,
): THREE.Group {
  const group = new THREE.Group();
  const total = track.definition.totalLength;
  const barrierOffset = track.definition.barrierOffset ?? 8;
  const rand = createRng(3319);

  interface FlagEntry {
    x: number;
    y: number;
    z: number;
    yaw: number;
    colorIdx: number;
  }

  const flags: FlagEntry[] = [];
  const clusterCount = 10;
  for (let cIdx = 0; cIdx < clusterCount; cIdx++) {
    const baseS = (cIdx / clusterCount) * total + 25;
    const side: 1 | -1 = cIdx % 2 === 0 ? -1 : 1;
    for (let k = 0; k < 4; k++) {
      const s = wrapArcLength(baseS + k * 6.5, total);
      const c = track.sampleCenterline(s);
      const d = side * (c.halfWidth + barrierOffset + 6.5);
      const wx = c.position.x + c.right.x * d;
      const wz = c.position.z + c.right.z * d;

      if (!canPlaceRect(track, wx, wz, 0, 1.2, 1.2, barrierOffset, 4.5)) continue;
      let hitsObs = false;
      for (let o = 0; o < obstacles.length; o++) {
        if (isPointNearObstacle(wx, wz, obstacles[o], 2.5)) {
          hitsObs = true;
          break;
        }
      }
      if (hitsObs) continue;

      flags.push({
        x: wx,
        y: sampleTerrainHeight(wx, wz),
        z: wz,
        yaw: rand() * Math.PI * 2,
        colorIdx: (cIdx + k) % 5,
      });
    }
  }

  if (flags.length === 0) return group;

  const poleGeo = new THREE.CylinderGeometry(0.05, 0.08, 6.2, 6);
  const poleMat = new THREE.MeshStandardMaterial({
    color: '#cdd6e0',
    roughness: 0.35,
    metalness: 0.8,
  });
  const bannerGeo = new THREE.BoxGeometry(1.5, 0.9, 0.04);
  const bannerMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    roughness: 0.68,
    metalness: 0.05,
  });

  const polesMesh = new THREE.InstancedMesh(poleGeo, poleMat, flags.length);
  const bannersMesh = new THREE.InstancedMesh(bannerGeo, bannerMat, flags.length);
  polesMesh.castShadow = false;
  polesMesh.receiveShadow = false;
  bannersMesh.castShadow = false;
  bannersMesh.receiveShadow = false;

  const flagColors = [
    new THREE.Color('#16324f'),
    new THREE.Color('#d62828'),
    new THREE.Color('#e6edf5'),
    new THREE.Color('#f59e0b'),
    new THREE.Color('#0284c7'),
  ];

  const dummy = new THREE.Object3D();
  for (let i = 0; i < flags.length; i++) {
    const f = flags[i];
    dummy.position.set(f.x, f.y + 3.05, f.z);
    dummy.rotation.set(0, f.yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    polesMesh.setMatrixAt(i, dummy.matrix);

    const cos = Math.cos(f.yaw);
    const sin = Math.sin(f.yaw);
    dummy.position.set(f.x + cos * 0.78, f.y + 5.55, f.z - sin * 0.78);
    dummy.rotation.set(0.06, f.yaw, 0.05);
    dummy.updateMatrix();
    bannersMesh.setMatrixAt(i, dummy.matrix);
    bannersMesh.setColorAt(i, flagColors[f.colorIdx]);
  }

  polesMesh.instanceMatrix.needsUpdate = true;
  bannersMesh.instanceMatrix.needsUpdate = true;
  if (bannersMesh.instanceColor) bannersMesh.instanceColor.needsUpdate = true;

  group.add(polesMesh, bannersMesh);
  return group;
}

function buildFloodlightTowers(
  track: TrackQuery,
  obstacles: readonly ObstacleRect[],
  sampleTerrainHeight: (x: number, z: number) => number,
): THREE.Group {
  const group = new THREE.Group();
  const total = track.definition.totalLength;
  const barrierOffset = track.definition.barrierOffset ?? 8;

  interface TowerEntry {
    x: number;
    y: number;
    z: number;
    yaw: number;
  }

  const towers: TowerEntry[] = [];
  const towerCount = 12;
  for (let i = 0; i < towerCount; i++) {
    const s = ((i + 0.5) / towerCount) * total;
    const c = track.sampleCenterline(s);
    const side: 1 | -1 = i % 2 === 0 ? -1 : 1;
    const d = side * (c.halfWidth + barrierOffset + 10.5);
    const wx = c.position.x + c.right.x * d;
    const wz = c.position.z + c.right.z * d;
    const yaw = Math.atan2(-side * c.right.x, -side * c.right.z);

    if (!canPlaceRect(track, wx, wz, yaw, 2.2, 2.2, barrierOffset, 5.5)) continue;
    let hitsObs = false;
    for (let k = 0; k < obstacles.length; k++) {
      if (isPointNearObstacle(wx, wz, obstacles[k], 3.5)) {
        hitsObs = true;
        break;
      }
    }
    if (hitsObs) continue;

    towers.push({ x: wx, y: sampleTerrainHeight(wx, wz), z: wz, yaw });
  }

  if (towers.length === 0) return group;

  const mastGeo = new THREE.CylinderGeometry(0.24, 0.54, 24.0, 8);
  const headGeo = new THREE.BoxGeometry(5.6, 1.5, 0.55);
  const ledBankGeo = new THREE.PlaneGeometry(5.2, 1.25);

  const steelMat = new THREE.MeshStandardMaterial({
    color: '#323f4e',
    roughness: 0.4,
    metalness: 0.78,
  });
  const ledMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    emissive: '#fff4de',
    emissiveIntensity: 1.85,
    roughness: 0.2,
  });

  const mastsMesh = new THREE.InstancedMesh(mastGeo, steelMat, towers.length);
  const headsMesh = new THREE.InstancedMesh(headGeo, steelMat, towers.length);
  const ledsMesh = new THREE.InstancedMesh(ledBankGeo, ledMat, towers.length);
  mastsMesh.castShadow = false;
  mastsMesh.receiveShadow = false;
  headsMesh.castShadow = false;
  headsMesh.receiveShadow = false;
  ledsMesh.castShadow = false;
  ledsMesh.receiveShadow = false;

  const dummy = new THREE.Object3D();
  for (let i = 0; i < towers.length; i++) {
    const t = towers[i];
    dummy.position.set(t.x, t.y + 11.9, t.z);
    dummy.rotation.set(0, t.yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    mastsMesh.setMatrixAt(i, dummy.matrix);

    const sin = Math.sin(t.yaw);
    const cos = Math.cos(t.yaw);
    dummy.position.set(t.x + sin * 0.6, t.y + 23.5, t.z + cos * 0.6);
    dummy.rotation.set(0.32, t.yaw, 0);
    dummy.updateMatrix();
    headsMesh.setMatrixAt(i, dummy.matrix);

    dummy.position.set(t.x + sin * 0.92, t.y + 23.4, t.z + cos * 0.92);
    dummy.updateMatrix();
    ledsMesh.setMatrixAt(i, dummy.matrix);
  }

  mastsMesh.instanceMatrix.needsUpdate = true;
  headsMesh.instanceMatrix.needsUpdate = true;
  ledsMesh.instanceMatrix.needsUpdate = true;
  group.add(mastsMesh, headsMesh, ledsMesh);
  return group;
}

/**
 * Deterministic terrain height function using `track.worldToFrenet` + `obstacles`:
 * - Flat at y = -0.05 across the track corridor (|d| <= halfWidth + barrierOffset + 12)
 *   and across all placed building/grandstand/pit-apron footprints, with smooth hermite blend over ~22m.
 * - Gently undulates into natural 2m–24m rolling grass hillsides outside the circuit.
 */
function createTerrainHeightSampler(
  track: TrackQuery,
  obstacles: readonly ObstacleRect[],
  centerX: number,
  centerZ: number,
  maxRadius: number,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
): (x: number, z: number) => number {
  const barrierOffset = track.definition.barrierOffset ?? 8;
  const maxTrackClear = track.definition.defaultHalfWidth + barrierOffset + 48;
  const bboxMinX = minX - maxTrackClear;
  const bboxMaxX = maxX + maxTrackClear;
  const bboxMinZ = minZ - maxTrackClear;
  const bboxMaxZ = maxZ + maxTrackClear;

  return (x: number, z: number): number => {
    // 1. Track corridor flat mask (global nearest via track.worldToFrenet — never hint-locked onto wrong hairpin leg)
    let trackBlend = 1;
    if (x >= bboxMinX && x <= bboxMaxX && z >= bboxMinZ && z <= bboxMaxZ) {
      const frenet = track.worldToFrenet({ x, y: 0, z });
      const c = track.sampleCenterline(frenet.s);
      const distToTrack = Math.hypot(x - c.position.x, z - c.position.z);
      const flatCorridor = c.halfWidth + barrierOffset + 12.0;
      const excess = distToTrack - flatCorridor;
      if (excess <= 0) {
        return BASE_TERRAIN_Y;
      }
      trackBlend = smoothstep(0, 22.0, excess);
    }

    // 2. Building / grandstand / pit-apron footprint flat mask
    let minObsBlend = 1;
    for (let i = 0; i < obstacles.length; i++) {
      const distOut = distanceOutsideObstacle(x, z, obstacles[i], 6.0);
      if (distOut <= 0) {
        return BASE_TERRAIN_Y;
      }
      if (distOut < 22.0) {
        const b = smoothstep(0, 22.0, distOut);
        if (b < minObsBlend) minObsBlend = b;
      }
    }

    const flatMask = trackBlend < minObsBlend ? trackBlend : minObsBlend;
    if (flatMask <= 0) return BASE_TERRAIN_Y;

    // 3. Layered deterministic rolling meadow hillside waves (2m–24m)
    const nx = (x - centerX) * 0.0044;
    const nz = (z - centerZ) * 0.0044;
    const w1 = 0.5 + 0.5 * Math.sin(nx * 1.85 + 0.55) * Math.cos(nz * 1.65 - 0.35);
    const w2 = 0.5 + 0.5 * Math.sin(nx * 3.6 - nz * 2.85 + 1.25);
    const w3 = 0.5 + 0.5 * Math.cos(nx * 6.4 + nz * 5.2 - 0.75);
    const w4 = 0.5 + 0.5 * Math.sin(nx * 11.0 - nz * 9.2 + 2.0);
    const hillShape = w1 * 0.46 + w2 * 0.28 + w3 * 0.17 + w4 * 0.09;

    const radialDist = Math.hypot(x - centerX, z - centerZ);
    const outerFactor = smoothstep(maxRadius * 0.42, maxRadius * 1.38, radialDist);
    // Infield gentle mounds (~2–9m); outfield lush rolling hills (~4–24m)
    const maxAmp = 7.4 + outerFactor * 14.8;
    const rawHeight = 1.9 + hillShape * maxAmp;

    return BASE_TERRAIN_Y + flatMask * rawHeight;
  };
}

/**
 * Build the undulating grass hillside terrain replacing the flat ground plane.
 * 2400×2400 non-uniform concentrated grid (108×108 = 23,328 tris), 1 draw call,
 * receiveShadow = true, castShadow = false.
 */
function buildUndulatingTerrain(
  centerX: number,
  centerZ: number,
  sampleTerrainHeight: (x: number, z: number) => number,
): THREE.Mesh {
  const segs = 108;
  const halfExtent = 1200;
  const vertCount = (segs + 1) * (segs + 1);

  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const colors = new Float32Array(vertCount * 3);
  const indices = new Uint32Array(segs * segs * 6);

  const lawnColor = new THREE.Color('#d8e6c7');
  const valleyColor = new THREE.Color('#bfd6ad');
  const slopeOliveColor = new THREE.Color('#e4dfba');
  const shadowPatchColor = new THREE.Color('#adc69b');
  const tmpColor = new THREE.Color();

  // Non-uniform cubic spacing: ~11.5m quads near track, ~42m quads near far horizon
  const mapCoord = (u: number): number => (0.52 * u + 0.48 * u * u * u) * halfExtent;

  let vIdx = 0;
  for (let iz = 0; iz <= segs; iz++) {
    const vz = (iz / segs) * 2 - 1;
    const wz = centerZ + mapCoord(vz);

    for (let ix = 0; ix <= segs; ix++) {
      const vx = (ix / segs) * 2 - 1;
      const wx = centerX + mapCoord(vx);
      const wy = sampleTerrainHeight(wx, wz);

      const p3 = vIdx * 3;
      positions[p3] = wx;
      positions[p3 + 1] = wy;
      positions[p3 + 2] = wz;

      // World-space uniform UV tiling (26m per 1024px tile)
      const p2 = vIdx * 2;
      uvs[p2] = wx / 26;
      uvs[p2 + 1] = wz / 26;

      // Soft organic vertex color variation (lawn -> lush valleys -> sunlit olive ridges)
      const hAboveBase = Math.max(0, wy - BASE_TERRAIN_Y);
      const patch = 0.5 + 0.5 * Math.sin(wx * 0.017 + wz * 0.013) * Math.cos(wx * 0.009 - wz * 0.019);
      if (hAboveBase < 0.35) {
        tmpColor.copy(lawnColor).lerp(valleyColor, patch * 0.28);
      } else {
        const slopeT = smoothstep(1.2, 16.5, hAboveBase);
        tmpColor.copy(valleyColor).lerp(slopeOliveColor, slopeT);
        tmpColor.lerp(shadowPatchColor, (1 - patch) * 0.22);
      }

      colors[p3] = tmpColor.r;
      colors[p3 + 1] = tmpColor.g;
      colors[p3 + 2] = tmpColor.b;
      vIdx++;
    }
  }

  let idxPtr = 0;
  const rowStride = segs + 1;
  for (let iz = 0; iz < segs; iz++) {
    for (let ix = 0; ix < segs; ix++) {
      const a = iz * rowStride + ix;
      const b = a + 1;
      const c = a + rowStride;
      const d = c + 1;
      indices[idxPtr++] = a;
      indices[idxPtr++] = c;
      indices[idxPtr++] = b;
      indices[idxPtr++] = b;
      indices[idxPtr++] = c;
      indices[idxPtr++] = d;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeVertexNormals();

  const grassTex = createGrassTerrainTexture();
  const mat = new THREE.MeshStandardMaterial({
    color: grassTex ? '#ffffff' : '#4e753b',
    map: grassTex,
    vertexColors: true,
    roughness: 0.94,
    metalness: 0.0,
  });

  const terrain = new THREE.Mesh(geo, mat);
  terrain.name = 'undulating-grass-terrain';
  terrain.castShadow = false;
  terrain.receiveShadow = true;
  return terrain;
}

/**
 * Build merged multi-species foliage (~390 trees in natural groves + hillside scatter).
 * Every tree & shrub anchors at y = sampleTerrainHeight(x, z) - 0.12.
 * All InstancedMesh strictly castShadow = false.
 */
function buildMultiSpeciesFoliage(
  track: TrackQuery,
  obstacles: readonly ObstacleRect[],
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  sampleTerrainHeight: (x: number, z: number) => number,
): THREE.Group {
  const group = new THREE.Group();
  const total = track.definition.totalLength;
  const barrierOffset = track.definition.barrierOffset ?? 8;
  const rand = createRng(9001);

  interface FoliageInstance {
    x: number;
    y: number;
    z: number;
    scale: number;
    heightScale: number;
    rotY: number;
    colorIdx: number;
    species: 0 | 1 | 2; // 0: 3-tier pine, 1: multi-lobed broadleaf oak, 2: slender cypress + shrub
  }

  // Generate ~20 natural hillside grove centers outside the track corridor
  const groveCenters: Array<{ x: number; z: number; radius: number }> = [];
  for (let g = 0; g < 22; g++) {
    const s = ((g + rand() * 0.7) / 22) * total;
    const c = track.sampleCenterline(s);
    const side: 1 | -1 = g % 2 === 0 ? -1 : 1;
    const dist = c.halfWidth + barrierOffset + 24 + rand() * 95;
    groveCenters.push({
      x: c.position.x + c.right.x * side * dist,
      z: c.position.z + c.right.z * side * dist,
      radius: 18 + rand() * 26,
    });
  }

  const trees: FoliageInstance[] = [];
  const targetCount = 396;
  const maxAttempts = 6400;
  const minTreeDistSq = 3.8 * 3.8;

  const spanX = maxX - minX + 440;
  const spanZ = maxZ - minZ + 440;
  const originX = minX - 220;
  const originZ = minZ - 220;

  for (let attempt = 0; attempt < maxAttempts && trees.length < targetCount; attempt++) {
    let x: number;
    let z: number;

    const mode = attempt % 5;
    if (mode < 2 && groveCenters.length > 0) {
      // Natural grove cluster
      const grove = groveCenters[Math.floor(rand() * groveCenters.length)];
      const angle = rand() * Math.PI * 2;
      const r = Math.sqrt(rand()) * grove.radius;
      x = grove.x + Math.cos(angle) * r;
      z = grove.z + Math.sin(angle) * r;
    } else if (mode < 4) {
      // Trackside hillside backdrop band
      const s = rand() * total;
      const c = track.sampleCenterline(s);
      const side = rand() < 0.5 ? -1 : 1;
      const dist = c.halfWidth + barrierOffset + 12 + rand() * 145;
      const d = side * dist;
      x = c.position.x + c.right.x * d + (rand() - 0.5) * 18;
      z = c.position.z + c.right.z * d + (rand() - 0.5) * 18;
    } else {
      // Broad outer hillside scatter
      x = originX + rand() * spanX;
      z = originZ + rand() * spanZ;
    }

    const { s, d } = track.worldToFrenet({ x, y: 0, z });
    const c = track.sampleCenterline(s);
    if (Math.abs(d) <= Math.max(barrierOffset + 9.5, c.halfWidth + barrierOffset + 9.5)) {
      continue;
    }

    let hitsObstacle = false;
    for (let i = 0; i < obstacles.length; i++) {
      if (isPointNearObstacle(x, z, obstacles[i], 5.0)) {
        hitsObstacle = true;
        break;
      }
    }
    if (hitsObstacle) continue;

    let tooClose = false;
    for (let i = 0; i < trees.length; i++) {
      const dx = x - trees[i].x;
      const dz = z - trees[i].z;
      if (dx * dx + dz * dz < minTreeDistSq) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;

    const rSpecies = rand();
    const species: 0 | 1 | 2 = rSpecies < 0.44 ? 0 : rSpecies < 0.78 ? 1 : 2;
    trees.push({
      x,
      y: sampleTerrainHeight(x, z) - 0.12,
      z,
      scale: 0.74 + rand() * 0.72,
      heightScale: 0.85 + rand() * 0.42,
      rotY: rand() * Math.PI * 2,
      colorIdx: Math.floor(rand() * 6),
      species,
    });
  }

  if (trees.length === 0) return group;

  const pines = trees.filter((t) => t.species === 0);
  const oaks = trees.filter((t) => t.species === 1);
  const cypresses = trees.filter((t) => t.species === 2);

  // Open-ended tapered trunk extended slightly downward to anchor into slopes
  const trunkGeo = new THREE.CylinderGeometry(0.19, 0.35, 2.7, 6, 1, true);
  trunkGeo.translate(0, 1.05, 0);
  const trunkMat = new THREE.MeshStandardMaterial({
    color: '#4c382a',
    roughness: 0.92,
    metalness: 0.0,
  });

  // Shared flat-shaded foliage material (multiplies vertex color vertical AO × instanceColor)
  const foliageMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    vertexColors: true,
    roughness: 0.86,
    metalness: 0.0,
    flatShading: true,
  });

  const greenShades = [
    new THREE.Color('#285230'),
    new THREE.Color('#34683b'),
    new THREE.Color('#224529'),
    new THREE.Color('#3f7239'),
    new THREE.Color('#4a743b'),
    new THREE.Color('#2d5a39'),
  ];

  const trunkMesh = new THREE.InstancedMesh(trunkGeo, trunkMat, trees.length);
  trunkMesh.castShadow = false;
  trunkMesh.receiveShadow = false;

  const dummy = new THREE.Object3D();
  for (let i = 0; i < trees.length; i++) {
    const t = trees[i];
    dummy.position.set(t.x, t.y, t.z);
    dummy.rotation.set(0, t.rotY, 0);
    dummy.scale.set(t.scale, t.scale * t.heightScale, t.scale);
    dummy.updateMatrix();
    trunkMesh.setMatrixAt(i, dummy.matrix);
  }
  trunkMesh.instanceMatrix.needsUpdate = true;
  group.add(trunkMesh);

  // Species 0: Merged 3-tier layered Pine conifers (1 draw call)
  if (pines.length > 0) {
    const c1 = new THREE.ConeGeometry(2.0, 3.5, 6);
    const c2 = new THREE.ConeGeometry(1.48, 3.0, 6);
    const c3 = new THREE.ConeGeometry(0.96, 2.35, 6);
    const pineParts: GeometryPart[] = [
      { geo: c1, matrix: new THREE.Matrix4().makeTranslation(0, 3.3, 0), color: 0xcfd6cf },
      {
        geo: c2,
        matrix: new THREE.Matrix4()
          .makeTranslation(0, 5.0, 0)
          .multiply(new THREE.Matrix4().makeRotationY(0.45)),
        color: 0xe8efe6,
      },
      {
        geo: c3,
        matrix: new THREE.Matrix4()
          .makeTranslation(0, 6.45, 0)
          .multiply(new THREE.Matrix4().makeRotationY(0.92)),
        color: 0xffffff,
      },
    ];
    const pineGeo = mergeGeometryParts(pineParts, true);
    c1.dispose();
    c2.dispose();
    c3.dispose();

    const pineMesh = new THREE.InstancedMesh(pineGeo, foliageMat, pines.length);
    pineMesh.castShadow = false;
    pineMesh.receiveShadow = false;
    for (let i = 0; i < pines.length; i++) {
      const t = pines[i];
      dummy.position.set(t.x, t.y, t.z);
      dummy.rotation.set(0, t.rotY, 0);
      dummy.scale.set(t.scale, t.scale * t.heightScale, t.scale);
      dummy.updateMatrix();
      pineMesh.setMatrixAt(i, dummy.matrix);
      pineMesh.setColorAt(i, greenShades[t.colorIdx]);
    }
    pineMesh.instanceMatrix.needsUpdate = true;
    if (pineMesh.instanceColor) pineMesh.instanceColor.needsUpdate = true;
    group.add(pineMesh);
  }

  // Species 1: Merged 3-lobe Broadleaf Oaks (1 draw call)
  if (oaks.length > 0) {
    const l1 = new THREE.IcosahedronGeometry(1.78, 0);
    const l2 = new THREE.IcosahedronGeometry(1.38, 0);
    const l3 = new THREE.IcosahedronGeometry(1.22, 0);
    const oakParts: GeometryPart[] = [
      {
        geo: l1,
        matrix: new THREE.Matrix4()
          .makeTranslation(0, 3.85, 0)
          .multiply(new THREE.Matrix4().makeScale(1.18, 0.92, 1.08)),
        color: 0xd8e0d6,
      },
      {
        geo: l2,
        matrix: new THREE.Matrix4()
          .makeTranslation(0.95, 4.45, 0.45)
          .multiply(new THREE.Matrix4().makeScale(0.96, 0.86, 0.94)),
        color: 0xf6fbf2,
      },
      {
        geo: l3,
        matrix: new THREE.Matrix4()
          .makeTranslation(-0.82, 4.2, -0.52)
          .multiply(new THREE.Matrix4().makeScale(0.92, 0.82, 0.92)),
        color: 0xe4ece0,
      },
    ];
    const oakGeo = mergeGeometryParts(oakParts, true);
    l1.dispose();
    l2.dispose();
    l3.dispose();

    const oakMesh = new THREE.InstancedMesh(oakGeo, foliageMat, oaks.length);
    oakMesh.castShadow = false;
    oakMesh.receiveShadow = false;
    for (let i = 0; i < oaks.length; i++) {
      const t = oaks[i];
      dummy.position.set(t.x, t.y, t.z);
      dummy.rotation.set(0, t.rotY, 0);
      dummy.scale.set(t.scale, t.scale * t.heightScale, t.scale);
      dummy.updateMatrix();
      oakMesh.setMatrixAt(i, dummy.matrix);
      oakMesh.setColorAt(i, greenShades[(t.colorIdx + 2) % greenShades.length]);
    }
    oakMesh.instanceMatrix.needsUpdate = true;
    if (oakMesh.instanceColor) oakMesh.instanceColor.needsUpdate = true;
    group.add(oakMesh);
  }

  // Species 2: Slender Cypress spires + terrain-aligned undergrowth Shrub clusters (2 draw calls)
  if (cypresses.length > 0) {
    const rawCypress = new THREE.ConeGeometry(0.86, 6.2, 6);
    const cypressGeo = mergeGeometryParts(
      [{ geo: rawCypress, matrix: new THREE.Matrix4().makeTranslation(0, 3.55, 0), color: 0xeaf0e6 }],
      true,
    );
    rawCypress.dispose();

    const rawShrub = new THREE.IcosahedronGeometry(1.12, 0);
    const shrubGeo = mergeGeometryParts(
      [{ geo: rawShrub, matrix: new THREE.Matrix4().makeTranslation(0, 0.58, 0), color: 0xe6eee0 }],
      true,
    );
    rawShrub.dispose();

    const cypressMesh = new THREE.InstancedMesh(cypressGeo, foliageMat, cypresses.length);
    const shrubMesh = new THREE.InstancedMesh(shrubGeo, foliageMat, cypresses.length);
    cypressMesh.castShadow = false;
    cypressMesh.receiveShadow = false;
    shrubMesh.castShadow = false;
    shrubMesh.receiveShadow = false;

    for (let i = 0; i < cypresses.length; i++) {
      const t = cypresses[i];
      const hs = t.scale * t.heightScale;

      dummy.position.set(t.x, t.y, t.z);
      dummy.rotation.set(0, t.rotY, 0);
      dummy.scale.set(t.scale, hs, t.scale);
      dummy.updateMatrix();
      cypressMesh.setMatrixAt(i, dummy.matrix);
      cypressMesh.setColorAt(i, greenShades[t.colorIdx]);

      const sx = t.x + Math.cos(t.rotY) * 1.65;
      const sz = t.z + Math.sin(t.rotY) * 1.65;
      const sy = sampleTerrainHeight(sx, sz) - 0.12;
      dummy.position.set(sx, sy, sz);
      dummy.rotation.set(0, t.rotY * 1.7, 0);
      dummy.scale.set(t.scale * 1.12, t.scale * 0.68, t.scale * 0.96);
      dummy.updateMatrix();
      shrubMesh.setMatrixAt(i, dummy.matrix);
      shrubMesh.setColorAt(i, greenShades[(t.colorIdx + 3) % greenShades.length]);
    }
    cypressMesh.instanceMatrix.needsUpdate = true;
    shrubMesh.instanceMatrix.needsUpdate = true;
    if (cypressMesh.instanceColor) cypressMesh.instanceColor.needsUpdate = true;
    if (shrubMesh.instanceColor) shrubMesh.instanceColor.needsUpdate = true;
    group.add(cypressMesh, shrubMesh);
  }

  return group;
}

function buildHorizonHillsRingGeometry(
  centerX: number,
  centerZ: number,
  innerRadius: number,
  outerRadius: number,
  baseHeight: number,
  amp1: number,
  amp2: number,
  phase: number,
  baseHex: string,
  peakHex: string,
): THREE.BufferGeometry {
  const segments = 72;
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const baseColor = new THREE.Color(baseHex);
  const peakColor = new THREE.Color(peakHex);
  const tmpColor = new THREE.Color();

  for (let i = 0; i < segments; i++) {
    const theta = (i / segments) * Math.PI * 2;
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);

    const ridgeH =
      baseHeight +
      amp1 * Math.sin(theta * 3 + phase) +
      amp2 * Math.cos(theta * 7 - phase * 1.4) +
      amp2 * 0.55 * Math.sin(theta * 13 + phase * 2.1);
    const crestR =
      innerRadius + (outerRadius - innerRadius) * (0.45 + 0.12 * Math.sin(theta * 5 + phase));

    // Tuck inner & outer feet below the rolling terrain so no gap ever appears
    positions.push(centerX + cos * innerRadius, -2.5, centerZ + sin * innerRadius);
    colors.push(baseColor.r, baseColor.g, baseColor.b);

    positions.push(centerX + cos * crestR, ridgeH, centerZ + sin * crestR);
    const t = Math.min(1, Math.max(0, (ridgeH - baseHeight * 0.4) / (baseHeight + amp1 + amp2)));
    tmpColor.copy(baseColor).lerp(peakColor, t);
    colors.push(tmpColor.r, tmpColor.g, tmpColor.b);

    positions.push(centerX + cos * outerRadius, -2.5, centerZ + sin * outerRadius);
    colors.push(baseColor.r, baseColor.g, baseColor.b);
  }

  for (let i = 0; i < segments; i++) {
    const a = i * 3;
    const b = ((i + 1) % segments) * 3;
    indices.push(a, b, a + 1, b, b + 1, a + 1);
    indices.push(a + 1, b + 1, a + 2, b + 1, b + 2, a + 2);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Merge all 3 distant atmospheric horizon mountain rings into 1 single draw call.
 */
function buildMergedHorizonHills(
  centerX: number,
  centerZ: number,
  maxRadius: number,
): THREE.Mesh {
  const hillInnerR = Math.max(390, maxRadius + 95);
  const hillMidR = hillInnerR + 175;
  const hillOuterR = Math.max(780, maxRadius + 390);

  const ringGeos = [
    buildHorizonHillsRingGeometry(
      centerX,
      centerZ,
      hillInnerR,
      hillMidR,
      26,
      14,
      9,
      0.7,
      '#39543e',
      '#55725b',
    ),
    buildHorizonHillsRingGeometry(
      centerX,
      centerZ,
      hillInnerR + 125,
      hillOuterR,
      56,
      26,
      15,
      2.4,
      '#465d58',
      '#748896',
    ),
    buildHorizonHillsRingGeometry(
      centerX,
      centerZ,
      hillOuterR - 115,
      hillOuterR + 265,
      94,
      34,
      20,
      4.1,
      '#586c7a',
      '#8ea1b0',
    ),
  ];

  // Combine indexed vertex-colored rings directly to preserve exact per-vertex colors
  let totalVerts = 0;
  let totalIndices = 0;
  for (const g of ringGeos) {
    totalVerts += g.getAttribute('position').count;
    totalIndices += g.getIndex()!.count;
  }

  const pos = new Float32Array(totalVerts * 3);
  const col = new Float32Array(totalVerts * 3);
  const idx = new Uint32Array(totalIndices);

  let vOffset = 0;
  let iOffset = 0;
  for (const g of ringGeos) {
    const gPos = g.getAttribute('position') as THREE.BufferAttribute;
    const gCol = g.getAttribute('color') as THREE.BufferAttribute;
    const gIdx = g.getIndex()!;
    pos.set(gPos.array as Float32Array, vOffset * 3);
    col.set(gCol.array as Float32Array, vOffset * 3);
    for (let k = 0; k < gIdx.count; k++) {
      idx[iOffset + k] = gIdx.getX(k) + vOffset;
    }
    vOffset += gPos.count;
    iOffset += gIdx.count;
    g.dispose();
  }

  const mergedGeo = new THREE.BufferGeometry();
  mergedGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  mergedGeo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  mergedGeo.setIndex(new THREE.BufferAttribute(idx, 1));
  mergedGeo.computeVertexNormals();

  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.98,
    metalness: 0.0,
    flatShading: true,
  });

  const mesh = new THREE.Mesh(mergedGeo, mat);
  mesh.name = 'horizon-hills-rings';
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  return mesh;
}

function resolveTracksidePose(
  track: TrackQuery,
  s: number,
  sideSign: 1 | -1,
  offsetOutsideBarrier: number,
): { cx: number; cy: number; cz: number; yaw: number } {
  const total = track.definition.totalLength;
  const barrierOffset = track.definition.barrierOffset ?? 8;
  const c = track.sampleCenterline(wrapArcLength(s, total));
  const d = sideSign * (c.halfWidth + barrierOffset + offsetOutsideBarrier);
  const cx = c.position.x + c.right.x * d;
  const cz = c.position.z + c.right.z * d;
  const inwardX = -sideSign * c.right.x;
  const inwardZ = -sideSign * c.right.z;
  const yaw = Math.atan2(inwardX, inwardZ);
  return { cx, cy: c.position.y, cz, yaw };
}

export function buildEnvironmentMesh(track: TrackQuery): THREE.Group {
  const root = new THREE.Group();
  root.name = 'environment-root';

  const palette = createArchitecturePalette();
  const obstacles: ObstacleRect[] = [];
  const spectators: SpectatorEntry[] = [];
  const crowdRand = createRng(7411);
  const total = track.definition.totalLength;
  const barrierOffset = track.definition.barrierOffset ?? 8;

  // Compute track bounds and center for undulating terrain, horizon hills & foliage scatter
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  const boundSamples = 96;
  for (let i = 0; i < boundSamples; i++) {
    const c = track.sampleCenterline((i / boundSamples) * total);
    if (c.position.x < minX) minX = c.position.x;
    if (c.position.x > maxX) maxX = c.position.x;
    if (c.position.z < minZ) minZ = c.position.z;
    if (c.position.z > maxZ) maxZ = c.position.z;
  }
  const centerX = (minX + maxX) * 0.5;
  const centerZ = (minZ + maxZ) * 0.5;
  let maxRadius = 0;
  for (let i = 0; i < boundSamples; i++) {
    const c = track.sampleCenterline((i / boundSamples) * total);
    const r = Math.hypot(c.position.x - centerX, c.position.z - centerZ);
    if (r > maxRadius) maxRadius = r;
  }

  // Batched architecture buckets:
  // - pitShadowCasters: ONLY Pit Building & Race Control Tower main opaque structures (castShadow = true)
  // - staticNonShadowArch: Pit Wall + catch fence + timing stands + 3 Grandstands + glass balustrades + beacon (castShadow = false)
  const pitShadowCasters = new THREE.Group();
  pitShadowCasters.name = 'pit-shadow-casters';
  const staticNonShadowArch = new THREE.Group();
  staticNonShadowArch.name = 'static-nonshadow-arch';

  // Determine open side along main straight for pit complex (-1 outside loop preferred)
  const startSample = track.sampleCenterline(0);
  let pitSide: 1 | -1 = -1;
  const testD = pitSide * (startSample.halfWidth + barrierOffset + 19.6);
  const testX = startSample.position.x + startSample.right.x * testD;
  const testZ = startSample.position.z + startSample.right.z * testD;
  const testYaw = Math.atan2(-pitSide * startSample.right.x, -pitSide * startSample.right.z);
  if (!canPlaceRect(track, testX, testZ, testYaw, 51, 6.5, barrierOffset, 4.0)) {
    pitSide = 1;
  }

  // 1a. Pit Wall with FIA catch-fence wire-mesh + 4 engineer timing stands (castShadow = false)
  {
    const pose = resolveTracksidePose(track, 6, pitSide, 2.2);
    if (canPlaceRect(track, pose.cx, pose.cz, pose.yaw, 39, 1.1, barrierOffset, 1.0)) {
      const pitWall = buildPitWall(palette, 78);
      pitWall.position.set(pose.cx, pose.cy, pose.cz);
      pitWall.rotation.y = pose.yaw;
      staticNonShadowArch.add(pitWall);
      obstacles.push(makeObstacle(pose.cx, pose.cz, pose.yaw, 39, 1.4));
    }
  }

  // 1b. Paved Pit Lane Asphalt Apron with painted pit-box bays (1 draw call, receiveShadow = true, castShadow = false)
  {
    const pose = resolveTracksidePose(track, -4, pitSide, 11.2);
    if (canPlaceRect(track, pose.cx, pose.cz, pose.yaw, 57, 8.8, barrierOffset, 1.2)) {
      const apron = buildPitApron(114, 17.6, 9);
      apron.position.set(pose.cx, pose.cy + 0.015, pose.cz);
      apron.rotation.y = pose.yaw;
      root.add(apron);
      obstacles.push(makeObstacle(pose.cx, pose.cz, pose.yaw, 57, 8.8));
    }
  }

  // 1c. Pit Building (main opaque structure casts shadows; transparent balcony glass does not)
  {
    const pose = resolveTracksidePose(track, -4, pitSide, 19.6);
    if (canPlaceRect(track, pose.cx, pose.cz, pose.yaw, 51, 6.5, barrierOffset, 4.0)) {
      const { shadowPart, nonShadowPart } = buildPitBuilding(palette, 9, 11.2, 12.6);
      shadowPart.position.set(pose.cx, pose.cy, pose.cz);
      shadowPart.rotation.y = pose.yaw;
      nonShadowPart.position.set(pose.cx, pose.cy, pose.cz);
      nonShadowPart.rotation.y = pose.yaw;
      pitShadowCasters.add(shadowPart);
      staticNonShadowArch.add(nonShadowPart);
      obstacles.push(makeObstacle(pose.cx, pose.cz, pose.yaw, 51.5, 7.2));
    }
  }

  // 1d. Race Control Tower (main opaque structure casts shadows; aviation beacon does not)
  {
    const pose = resolveTracksidePose(track, 53, pitSide, 17.5);
    if (canPlaceRect(track, pose.cx, pose.cz, pose.yaw, 5.6, 5.2, barrierOffset, 4.0)) {
      const { shadowPart, nonShadowPart } = buildRaceControlTower(palette);
      shadowPart.position.set(pose.cx, pose.cy, pose.cz);
      shadowPart.rotation.y = pose.yaw;
      nonShadowPart.position.set(pose.cx, pose.cy, pose.cz);
      nonShadowPart.rotation.y = pose.yaw;
      pitShadowCasters.add(shadowPart);
      staticNonShadowArch.add(nonShadowPart);
      obstacles.push(makeObstacle(pose.cx, pose.cz, pose.yaw, 5.8, 5.4));
    }
  }

  // 2. Three multi-tier stepped grandstands (strictly zero track intrusion, castShadow = false)
  const tryPlaceGrandstand = (
    s: number,
    side: 1 | -1,
    offset: number,
    length: number,
    depth: number,
    height: number,
  ): boolean => {
    const halfW = length * 0.5 + 1.0;
    const halfD = depth * 0.5 + 0.8;
    const pose = resolveTracksidePose(track, s, side, offset);
    if (!canPlaceRect(track, pose.cx, pose.cz, pose.yaw, halfW, halfD, barrierOffset, 4.2)) {
      return false;
    }
    if (overlapsExistingObstacles(pose.cx, pose.cz, pose.yaw, halfW, halfD, obstacles, 3.0)) {
      return false;
    }
    const stand = buildGrandstand(
      palette,
      length,
      depth,
      height,
      pose.cx,
      pose.cy,
      pose.cz,
      pose.yaw,
      spectators,
      crowdRand,
    );
    stand.position.set(pose.cx, pose.cy, pose.cz);
    stand.rotation.y = pose.yaw;
    staticNonShadowArch.add(stand);
    obstacles.push(makeObstacle(pose.cx, pose.cz, pose.yaw, halfW, halfD));
    return true;
  };

  // Grandstand 1: Main straight opposite Pit Building
  const oppSide: 1 | -1 = pitSide === -1 ? 1 : -1;
  tryPlaceGrandstand(10, oppSide, 14.0, 72, 13.5, 11.2);

  // Grandstand 2: Major T1 outer corner
  let t1PeakS = total * 0.22;
  let t1MaxCurv = 0;
  let t1Sign: 1 | -1 = -1;
  const searchSteps = 60;
  for (let i = 0; i <= searchSteps; i++) {
    const s = total * (0.12 + (0.30 * i) / searchSteps);
    const c = track.sampleCenterline(s);
    const absK = Math.abs(c.curvature);
    if (absK > t1MaxCurv) {
      t1MaxCurv = absK;
      t1PeakS = s;
      t1Sign = c.curvature >= 0 ? -1 : 1;
    }
  }
  tryPlaceGrandstand(t1PeakS, t1Sign, 14.8, 58, 13.0, 10.5);

  // Grandstand 3: Major Sector 2/3 outer sweeper corner (fallback along braking straight if tight)
  let c2PeakS = total * 0.68;
  let c2MaxCurv = 0;
  let c2Sign: 1 | -1 = -1;
  for (let i = 0; i <= searchSteps; i++) {
    const s = total * (0.50 + (0.36 * i) / searchSteps);
    const c = track.sampleCenterline(s);
    const absK = Math.abs(c.curvature);
    if (absK > c2MaxCurv) {
      c2MaxCurv = absK;
      c2PeakS = s;
      c2Sign = c.curvature >= 0 ? -1 : 1;
    }
  }
  if (!tryPlaceGrandstand(c2PeakS, c2Sign, 15.2, 54, 12.5, 10.0)) {
    tryPlaceGrandstand(Math.max(95, t1PeakS - 165), pitSide, 14.0, 54, 12.5, 10.0);
  }

  // Batch Pit Building + Race Control opaque structural meshes -> castShadow = true, receiveShadow = true
  batchGroupByMaterial(pitShadowCasters, true, true);
  root.add(pitShadowCasters);

  // Batch Pit Wall + Catch Fence + 3 Grandstands + Glass Balustrades + Beacon -> castShadow = false
  batchGroupByMaterial(staticNonShadowArch, false, true);
  const nonReceivingMats = new Set<THREE.Material>([
    palette.balustradeGlass,
    palette.catchFence,
    palette.monitor,
    palette.beacon,
  ]);
  staticNonShadowArch.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = false;
    if (!Array.isArray(mesh.material) && nonReceivingMats.has(mesh.material)) {
      mesh.receiveShadow = false;
    }
  });
  root.add(staticNonShadowArch);

  // 3. Undulating grass hillside terrain (1 draw call, flat across track + all obstacles)
  const sampleTerrainHeight = createTerrainHeightSampler(
    track,
    obstacles,
    centerX,
    centerZ,
    maxRadius,
    minX,
    maxX,
    minZ,
    maxZ,
  );
  root.add(buildUndulatingTerrain(centerX, centerZ, sampleTerrainHeight));

  // 4. Pooled InstancedMesh crowd across all 3 grandstands (2 draw calls, castShadow = false)
  root.add(buildSpectatorPool(spectators));

  // 5. Instanced trackside sponsor boards, flags, and floodlight towers (all castShadow = false)
  root.add(buildTracksideSponsorBoards(track, obstacles));
  root.add(buildTracksideFlags(track, obstacles, sampleTerrainHeight));
  root.add(buildFloodlightTowers(track, obstacles, sampleTerrainHeight));

  // 6. Terrain-aligned layered multi-species foliage (~396 trees + shrubs, castShadow = false)
  root.add(
    buildMultiSpeciesFoliage(
      track,
      obstacles,
      minX,
      maxX,
      minZ,
      maxZ,
      sampleTerrainHeight,
    ),
  );

  // 7. Merged multi-ridge distant horizon hills rings (1 draw call, castShadow = false)
  root.add(buildMergedHorizonHills(centerX, centerZ, maxRadius));

  return root;
}

/**
 * Cleanly dispose all BufferGeometries, Materials, and CanvasTextures inside environment-root.
 */
export function disposeEnvironmentMesh(group: THREE.Group): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();

  group.traverse((obj) => {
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
      if (std.alphaMap) textures.add(std.alphaMap);
    }
  });

  for (const tex of textures) tex.dispose();
  for (const mat of materials) mat.dispose();
  for (const geo of geometries) geo.dispose();
}
