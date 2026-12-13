import * as THREE from 'three';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { BrakeBoardPose, TrackQuery } from '../contracts/index';
import { isTouchDevice } from '../input/index';
import { mergeGeometryParts, type GeometryPart } from './meshMergeUtils';
import {
  buildTokyoBayAndLandmarks,
  TOKYO_ARENA_POS,
  TOKYO_BIG_SIGHT_POS,
  TOKYO_SKYTREE_POS,
  updateTokyoSearchlights,
} from './tokyoLandmarks';
import { computeOpenAirSpans } from './tokyoTrackBuilder';
import { getTokyoRoadZone, isSInTokyoTunnel } from './tokyoZones';

const TOKYO_TREES_DISPOSED_KEY = '__tokyoTreesDisposed';
const URBAN_GROUND_Y = 0.25;

// Urban L-shaped landmass: main western/southern city (x -1250..16, z -1050..350)
// + compact southern peninsula around hairpin & Arena Dome (x 16..450, z -1050..-325).
// Keeps x > 30 (north of -325) and z > 360 open as Tokyo Bay water.
function isOnUrbanLand(x: number, z: number, margin = 0): boolean {
  if (x < -1250 + margin || z < -1050 + margin) return false;
  const onWestSlab = x <= 16 - margin && z <= 350 - margin;
  const onSouthPeninsula = x <= 450 - margin && z <= -325 - margin;
  return onWestSlab || onSouthPeninsula;
}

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

function createUrbanGroundTexture(anisotropy: number): THREE.CanvasTexture {
  const size = 1024;
  const rand = createRng(7013);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#070a12';
    ctx.fillRect(0, 0, size, size);

    // Subtle dark Tokyo urban street grid (8x8 city blocks per tile)
    const block = size / 8;
    for (let gx = 0; gx < 8; gx++) {
      for (let gy = 0; gy < 8; gy++) {
        const bx = gx * block;
        const by = gy * block;
        const pad = 12;
        const shade = 10 + Math.floor(rand() * 8);
        ctx.fillStyle = `rgb(${shade}, ${shade + 3}, ${shade + 9})`;
        ctx.fillRect(bx + pad, by + pad, block - pad * 2, block - pad * 2);

        // Faint avenue lane markings & distant warm/cool streetlamp dots
        ctx.fillStyle = 'rgba(42, 54, 78, 0.35)';
        ctx.fillRect(bx + block * 0.5 - 1, by, 2, block);
        ctx.fillRect(bx, by + block * 0.5 - 1, block, 2);

        if (rand() < 0.7) {
          ctx.fillStyle = rand() < 0.6 ? 'rgba(255, 180, 96, 0.36)' : 'rgba(110, 210, 255, 0.30)';
          ctx.fillRect(bx + 6, by + 6, 4, 4);
          ctx.fillRect(bx + block - 10, by + block - 10, 4, 4);
        }
      }
    }

    // Major arterial avenues along tile edges
    ctx.fillStyle = '#121826';
    ctx.fillRect(0, 0, size, 18);
    ctx.fillRect(0, size * 0.5 - 9, size, 18);
    ctx.fillRect(0, 0, 18, size);
    ctx.fillRect(size * 0.5 - 9, 0, 18, size);
  }
  return configureTexture(canvas, true, anisotropy);
}

interface HighwaySignSpec {
  route: string;
  jp: string;
  en: string;
}

const HIGHWAY_SIGNS: readonly HighwaySignSpec[] = [
  { route: 'C1', jp: '銀座', en: 'GINZA' },
  { route: '3', jp: '渋谷', en: 'SHIBUYA' },
  { route: 'B', jp: '湾岸', en: 'WANGAN' },
  { route: '1', jp: '芝浦', en: 'SHIBAURA' },
];

function createExpresswaySignTexture(
  spec: HighwaySignSpec,
  anisotropy: number,
): THREE.CanvasTexture {
  const w = 512;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    // Classic Japanese Metropolitan Expressway Dark Green (#006B46) multi-panel layout
    ctx.fillStyle = '#006B46';
    ctx.fillRect(0, 0, w, h);

    // Subtle upper panel gloss band
    ctx.fillStyle = 'rgba(255, 255, 255, 0.04)';
    ctx.fillRect(10, 10, w - 20, 126);

    // Outer double crisp white highway border
    ctx.strokeStyle = '#f4f8fc';
    ctx.lineWidth = 8;
    ctx.strokeRect(8, 8, w - 16, h - 16);

    // Multi-panel vertical divider (left route shield panel | right destination panel)
    ctx.fillStyle = '#e8f1f8';
    ctx.fillRect(138, 16, 4, 134);
    // Horizontal lane-arrow strip divider
    ctx.fillRect(16, 152, w - 32, 4);

    // Left route shield panel
    ctx.fillStyle = '#12314e';
    ctx.fillRect(26, 28, 96, 82);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 4;
    ctx.strokeRect(26, 28, 96, 82);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 46px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(spec.route, 74, 70);
    ctx.font = 'bold 16px sans-serif';
    ctx.fillStyle = '#d4e8de';
    ctx.fillText('首都高', 74, 130);

    // Right destination panel (Japanese + crisp English)
    ctx.textAlign = 'left';
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 62px sans-serif';
    ctx.fillText(spec.jp, 158, 66);
    ctx.font = 'bold 30px sans-serif';
    ctx.fillStyle = '#e4f2ec';
    ctx.fillText(spec.en, 160, 122);

    // 3 crisp downward lane arrows along bottom panel
    ctx.fillStyle = '#ffffff';
    for (const ax of [118, 256, 394]) {
      ctx.fillRect(ax - 7, 174, 14, 34);
      ctx.beginPath();
      ctx.moveTo(ax - 22, 204);
      ctx.lineTo(ax + 22, 204);
      ctx.lineTo(ax, 234);
      ctx.closePath();
      ctx.fill();
    }
  }
  return configureTexture(canvas, true, anisotropy, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping);
}

function createVmsSignTexture(anisotropy: number): THREE.CanvasTexture {
  const w = 512;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    // Dark LED matrix housing background
    ctx.fillStyle = '#090b0f';
    ctx.fillRect(0, 0, w, h);

    // Faint LED grid backplane
    ctx.fillStyle = 'rgba(255, 156, 36, 0.08)';
    for (let y = 8; y < h - 8; y += 6) {
      for (let x = 10; x < w - 10; x += 6) {
        ctx.fillRect(x, y, 2, 2);
      }
    }

    // Amber-orange LED frame accents
    ctx.strokeStyle = '#ff9c24';
    ctx.lineWidth = 4;
    ctx.strokeRect(10, 10, w - 20, h - 20);

    // Glowing amber dot-matrix message
    ctx.fillStyle = '#ff9c24';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 42px sans-serif';
    ctx.fillText('湾岸線 走行注意', w * 0.5, 48);
    ctx.font = 'bold 26px monospace';
    ctx.fillStyle = '#ffb84d';
    ctx.fillText('WANGAN CLEAR · 80KM/H', w * 0.5, 94);

    // Scanline/dot-matrix mask so text reads like discrete amber LEDs
    ctx.fillStyle = 'rgba(9, 11, 15, 0.42)';
    for (let y = 0; y < h; y += 4) {
      ctx.fillRect(0, y, w, 1);
    }
    for (let x = 0; x < w; x += 4) {
      ctx.fillRect(x, 0, 1, h);
    }
  }
  return configureTexture(canvas, true, anisotropy, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping);
}

function createUnderpassBlueSignTexture(anisotropy: number): THREE.CanvasTexture {
  const w = 512;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    // Classic Japanese National / Urban Highway Blue (#0b58a8)
    ctx.fillStyle = '#0b58a8';
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 6;
    ctx.strokeRect(7, 7, w - 14, h - 14);

    // Left route badge
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(24, 24, 78, 80);
    ctx.fillStyle = '#0b58a8';
    ctx.font = 'bold 40px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('C1', 63, 64);

    // Japanese & English highway text
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.font = 'bold 40px sans-serif';
    ctx.fillText('首都高 湾岸・銀座方面', 120, 48);
    ctx.font = 'bold 24px sans-serif';
    ctx.fillStyle = '#dbeeff';
    ctx.fillText('WANGAN / GINZA  CLEARANCE 6.6m', 122, 92);
  }
  return configureTexture(canvas, true, anisotropy, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping);
}

function createChevronTexture(anisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#141820';
    ctx.fillRect(0, 0, size, size);

    ctx.strokeStyle = '#ffd228';
    ctx.lineWidth = 8;
    ctx.strokeRect(6, 6, size - 12, size - 12);

    // Bold bright red-orange / yellow chevron >>> pointing right (+U)
    const drawChevron = (cx: number, color: string): void => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(cx - 32, 34);
      ctx.lineTo(cx + 8, 34);
      ctx.lineTo(cx + 54, 128);
      ctx.lineTo(cx + 8, 222);
      ctx.lineTo(cx - 32, 222);
      ctx.lineTo(cx + 14, 128);
      ctx.closePath();
      ctx.fill();
    };
    drawChevron(72, '#ff3b2f');
    drawChevron(142, '#ffd228');
    drawChevron(208, '#ff3b2f');
  }
  return configureTexture(canvas, true, anisotropy, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping);
}

function createNightBrakeBoardTexture(
  distanceMeters: number,
  anisotropy: number,
): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#101824';
    ctx.fillRect(0, 0, size, size);

    ctx.fillStyle = '#e62c2c';
    ctx.fillRect(0, 0, size, 24);
    ctx.fillRect(0, size - 24, size, 24);

    ctx.strokeStyle = '#e8f0f8';
    ctx.lineWidth = 10;
    ctx.strokeRect(6, 6, size - 12, size - 12);

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 112px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(distanceMeters), 128, 122);

    ctx.font = 'bold 28px sans-serif';
    ctx.fillStyle = '#9ac0e8';
    ctx.fillText('METERS', 128, 198);
  }
  return configureTexture(canvas, true, anisotropy, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping);
}

function createSkyscraperFacadeTextures(
  seed: number,
  anisotropy: number,
): { map: THREE.CanvasTexture; emissiveMap: THREE.CanvasTexture } {
  const w = 512;
  const h = 1024;
  const rand = createRng(seed);

  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = w;
  albedoCanvas.height = h;
  const aCtx = albedoCanvas.getContext('2d');

  const emissiveCanvas = document.createElement('canvas');
  emissiveCanvas.width = w;
  emissiveCanvas.height = h;
  const eCtx = emissiveCanvas.getContext('2d');

  if (aCtx && eCtx) {
    aCtx.fillStyle = '#0e131e';
    aCtx.fillRect(0, 0, w, h);

    eCtx.fillStyle = '#000000';
    eCtx.fillRect(0, 0, w, h);

    const cols = 16;
    const rows = 44;
    const colW = w / cols;
    const rowH = h / rows;

    const palette = [
      '#ffd57a', // warm gold
      '#fff4dc', // warm white
      '#eef7ff', // crisp white
      '#6ce4ff', // cool cyan
    ];

    for (let r = 1; r < rows - 1; r++) {
      // Dark mechanical / structural floor every 11 stories
      if (r % 11 === 0) {
        aCtx.fillStyle = '#090c14';
        aCtx.fillRect(0, r * rowH, w, rowH);
        continue;
      }

      // Horizontal curtain-wall spandrel band
      aCtx.fillStyle = '#111827';
      aCtx.fillRect(0, r * rowH, w, 4);

      const floorTint = palette[Math.floor(rand() * palette.length)];
      // Continuous horizontal glowing ribbon-window strip on ~34% of floors
      const isRibbonFloor = rand() < 0.34;
      if (isRibbonFloor) {
        const wy = r * rowH + 5;
        const wh = rowH - 9;
        const stripDim = 0.72 + rand() * 0.28;
        aCtx.fillStyle = '#3b4f6b';
        aCtx.fillRect(6, wy, w - 12, wh);
        eCtx.globalAlpha = stripDim;
        eCtx.fillStyle = floorTint;
        eCtx.fillRect(6, wy, w - 12, wh);
        eCtx.globalAlpha = 1.0;

        // Crisp dark vertical curtain-wall mullions cutting the glowing strip
        aCtx.fillStyle = '#0c111b';
        eCtx.fillStyle = '#000000';
        for (let c = 1; c < cols; c++) {
          const mx = c * colW - 1.5;
          aCtx.fillRect(mx, wy, 3, wh);
          eCtx.fillRect(mx, wy, 3, wh);
        }
        // Occasional dark office gap within ribbon floor for realism
        if (rand() < 0.45) {
          const gapCol = Math.floor(rand() * (cols - 3));
          const gapLen = 1 + Math.floor(rand() * 3);
          eCtx.fillRect(gapCol * colW, wy, gapLen * colW, wh);
          aCtx.fillStyle = '#141c2c';
          aCtx.fillRect(gapCol * colW, wy, gapLen * colW, wh);
        }
        continue;
      }

      const floorLitChance = 0.24 + rand() * 0.54;
      let officeRun = 0;
      let runLit = false;

      for (let c = 0; c < cols; c++) {
        if (officeRun <= 0) {
          officeRun = 2 + Math.floor(rand() * 5);
          runLit = rand() < floorLitChance;
        }
        officeRun--;

        const wx = c * colW + 3;
        const wy = r * rowH + 5;
        const ww = colW - 6;
        const wh = rowH - 9;

        aCtx.fillStyle = '#182132';
        aCtx.fillRect(wx, wy, ww, wh);

        if (runLit && rand() < 0.88) {
          const dim = 0.58 + rand() * 0.42;
          eCtx.globalAlpha = dim;
          eCtx.fillStyle = rand() < 0.14 ? palette[Math.floor(rand() * palette.length)] : floorTint;
          eCtx.fillRect(wx, wy, ww, wh);
          eCtx.globalAlpha = 1.0;

          aCtx.fillStyle = '#4c5e78';
          aCtx.fillRect(wx, wy, ww, wh);
        }
      }
    }
  }

  return {
    map: configureTexture(albedoCanvas, true, anisotropy),
    emissiveMap: configureTexture(emissiveCanvas, true, anisotropy),
  };
}

function createNeonLightboxTexture(anisotropy: number): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#090d16';
    ctx.fillRect(0, 0, size, size);

    // 2x2 grid of crisp Japanese metropolitan commercial lightboxes
    const panels = [
      { x: 0, y: 0, bg: '#071c2c', border: '#2ee6ff', title: 'GINZA', sub: '東京中央通り' },
      { x: 256, y: 0, bg: '#260824', border: '#ff3eb5', title: 'AKIBA', sub: '秋葉原電気街' },
      { x: 0, y: 256, bg: '#241404', border: '#ffaa2b', title: 'SHIBUYA', sub: '渋谷スクエア' },
      { x: 256, y: 256, bg: '#0b1c36', border: '#e8f4ff', title: 'WANGAN', sub: '湾岸タワー' },
    ];

    for (const p of panels) {
      ctx.fillStyle = p.bg;
      ctx.fillRect(p.x + 8, p.y + 8, 240, 240);
      ctx.strokeStyle = p.border;
      ctx.lineWidth = 8;
      ctx.strokeRect(p.x + 14, p.y + 14, 228, 228);

      // Clean accent bar
      ctx.fillStyle = p.border;
      ctx.fillRect(p.x + 28, p.y + 38, 200, 12);
      ctx.fillRect(p.x + 28, p.y + 206, 200, 8);

      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 42px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(p.title, p.x + 128, p.y + 108);

      ctx.fillStyle = p.border;
      ctx.font = 'bold 28px sans-serif';
      ctx.fillText(p.sub, p.x + 128, p.y + 162);
    }
  }
  return configureTexture(canvas, true, anisotropy, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping);
}

function buildViaductTPiers(
  track: TrackQuery,
  anisotropy: number,
): { mesh: THREE.InstancedMesh; waterPiers: Array<{ x: number; z: number }> } {
  const total = track.definition.totalLength;
  const dummy = new THREE.Object3D();
  const matrices: THREE.Matrix4[] = [];
  const waterPiers: Array<{ x: number; z: number }> = [];
  const spacing = 32;
  const count = Math.max(12, Math.floor(total / spacing));

  for (let i = 0; i < count; i++) {
    const s = (i + 0.5) * (total / count);
    const c = track.sampleCenterline(s);
    if (c.position.y < 1.5) continue;
    const yaw = Math.atan2(c.tangent.x, c.tangent.z);
    dummy.position.set(c.position.x, c.position.y - 1.25, c.position.z);
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    matrices.push(dummy.matrix.clone());
    if (!isOnUrbanLand(c.position.x, c.position.z, 1.5)) {
      waterPiers.push({ x: c.position.x, z: c.position.z });
    }
  }

  // Hammerhead T-pier: y = 0 sits flush under girder at (position.y - 1.25); shaft reaches down -14m to ground
  const capWidth = (track.definition.defaultHalfWidth + (track.definition.barrierOffset ?? 0.85)) * 1.65;
  const capGeo = new THREE.BoxGeometry(capWidth, 1.1, 2.2);
  capGeo.translate(0, -0.55, 0);
  const haunchGeo = new THREE.BoxGeometry(capWidth * 0.56, 1.1, 2.0);
  haunchGeo.translate(0, -1.55, 0);
  const shaftGeo = new THREE.CylinderGeometry(1.15, 1.32, 13.0, 8);
  shaftGeo.translate(0, -7.8, 0);

  const pierGeo = mergeGeometryParts(
    [{ geo: capGeo }, { geo: haunchGeo }, { geo: shaftGeo }],
    false,
  );
  capGeo.dispose();
  haunchGeo.dispose();
  shaftGeo.dispose();

  const pierMat = new THREE.MeshStandardMaterial({
    color: '#3e4652',
    roughness: 0.88,
    metalness: 0.06,
  });
  // Keep anisotropy parameter used cleanly if needed later
  void anisotropy;

  const inst = new THREE.InstancedMesh(pierGeo, pierMat, Math.max(1, matrices.length));
  inst.name = 'tokyo-viaduct-piers';
  inst.castShadow = false;
  inst.receiveShadow = false;
  inst.frustumCulled = false;
  for (let i = 0; i < matrices.length; i++) {
    inst.setMatrixAt(i, matrices[i]);
  }
  inst.instanceMatrix.needsUpdate = true;
  return { mesh: inst, waterPiers };
}

function buildCantileverStreetlamps(track: TrackQuery): THREE.Group {
  const group = new THREE.Group();
  group.name = 'tokyo-streetlamps';
  const total = track.definition.totalLength;
  const barrierOffset = track.definition.barrierOffset ?? 0.85;
  const openSpans = computeOpenAirSpans(total, track.definition.tunnelZones, 0.5);

  const matrices: THREE.Matrix4[] = [];
  const dummy = new THREE.Object3D();

  for (const span of openSpans) {
    const len = span.endS - span.startS;
    if (len < 16) continue;
    // Align with pavement light pools at dist = 14 + k * 28
    for (let dist = 14; dist < len - 5; dist += 28) {
      const s = span.startS + dist;
      const c = track.sampleCenterline(s);
      for (const sign of [-1, 1] as const) {
        const d = sign * (c.halfWidth + barrierOffset + 0.42);
        // Orient local +X inward toward road centerline
        const inwardX = -sign * c.right.x;
        const inwardZ = -sign * c.right.z;
        const yaw = Math.atan2(-inwardZ, inwardX);
        dummy.position.set(
          c.position.x + c.right.x * d,
          c.position.y + 0.95,
          c.position.z + c.right.z * d,
        );
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        matrices.push(dummy.matrix.clone());
      }
    }
  }

  if (matrices.length === 0) return group;

  // Pole geometry (+X inward arm)
  const mastGeo = new THREE.CylinderGeometry(0.06, 0.10, 5.2, 7);
  mastGeo.translate(0, 2.6, 0);
  const elbowGeo = new THREE.CylinderGeometry(0.055, 0.065, 1.35, 7);
  elbowGeo.rotateZ(-Math.PI * 0.30);
  elbowGeo.translate(0.55, 5.45, 0);
  const armGeo = new THREE.CylinderGeometry(0.045, 0.055, 1.45, 7);
  armGeo.rotateZ(-Math.PI * 0.47);
  armGeo.translate(1.65, 5.82, 0);
  const housingGeo = new THREE.BoxGeometry(0.68, 0.12, 0.28);
  housingGeo.translate(2.28, 5.86, 0);

  const poleGeo = mergeGeometryParts(
    [{ geo: mastGeo }, { geo: elbowGeo }, { geo: armGeo }, { geo: housingGeo }],
    false,
  );
  mastGeo.dispose();
  elbowGeo.dispose();
  armGeo.dispose();
  housingGeo.dispose();

  const poleMat = new THREE.MeshStandardMaterial({
    color: '#2e3846',
    roughness: 0.44,
    metalness: 0.72,
  });
  const polesInst = new THREE.InstancedMesh(poleGeo, poleMat, matrices.length);
  polesInst.name = 'tokyo-streetlamp-poles';
  polesInst.castShadow = false;
  polesInst.receiveShadow = false;
  polesInst.frustumCulled = false;

  // Emissive warm-amber lamp heads (0 PointLights!)
  const headGeo = new THREE.BoxGeometry(0.56, 0.07, 0.22);
  headGeo.translate(2.28, 5.79, 0);
  const headMat = new THREE.MeshBasicMaterial({
    color: 0xffd188,
    toneMapped: false,
  });
  const headsInst = new THREE.InstancedMesh(headGeo, headMat, matrices.length);
  headsInst.name = 'tokyo-streetlamp-heads';
  headsInst.castShadow = false;
  headsInst.receiveShadow = false;
  headsInst.frustumCulled = false;

  for (let i = 0; i < matrices.length; i++) {
    polesInst.setMatrixAt(i, matrices[i]);
    headsInst.setMatrixAt(i, matrices[i]);
  }
  polesInst.instanceMatrix.needsUpdate = true;
  headsInst.instanceMatrix.needsUpdate = true;

  group.add(polesInst, headsInst);
  return group;
}

function buildHighwayGantries(track: TrackQuery, anisotropy: number): THREE.Group {
  const group = new THREE.Group();
  group.name = 'tokyo-highway-gantries';

  const total = track.definition.totalLength;
  const barrierOffset = track.definition.barrierOffset ?? 0.85;
  const tunnelZones = track.definition.tunnelZones;

  // Pick 5 well-spaced straight/low-curvature spots for green expressway signs
  const gantryS: number[] = [];
  const candidateFracs = [0.14, 0.30, 0.46, 0.62, 0.84, 0.92];
  for (const frac of candidateFracs) {
    if (gantryS.length >= 5) break;
    const baseS = frac * total;
    let bestS = -1;
    let bestCurv = 0.0032;
    for (let offset = -60; offset <= 60; offset += 15) {
      const s = wrapS(baseS + offset, total);
      if (s < 90 || s > total - 90) continue;
      if (isSInTokyoTunnel(s, tunnelZones, total, 18)) continue;
      const c = track.sampleCenterline(s);
      if (Math.abs(c.curvature) < bestCurv) {
        bestCurv = Math.abs(c.curvature);
        bestS = s;
      }
    }
    if (bestS >= 0 && gantryS.every((prev) => Math.abs(prev - bestS) > 220)) {
      gantryS.push(bestS);
    }
  }

  // Pick 2 amber-orange LED VMS gantry spots (frac ~0.08 and ~0.77, outside tunnels)
  const vmsS: number[] = [];
  for (const frac of [0.08, 0.77]) {
    const baseS = frac * total;
    let bestS = -1;
    let bestCurv = 0.006;
    for (let offset = -45; offset <= 45; offset += 15) {
      const s = wrapS(baseS + offset, total);
      if (s < 75 || s > total - 75) continue;
      if (isSInTokyoTunnel(s, tunnelZones, total, 18)) continue;
      if (gantryS.some((g) => Math.abs(g - s) < 70)) continue;
      const c = track.sampleCenterline(s);
      if (Math.abs(c.curvature) < bestCurv) {
        bestCurv = Math.abs(c.curvature);
        bestS = s;
      }
    }
    if (bestS >= 0) vmsS.push(bestS);
  }

  const totalTrusses = gantryS.length + vmsS.length;
  if (totalTrusses === 0) return group;

  const halfSpan = track.definition.defaultHalfWidth + barrierOffset + 0.55;
  const spanW = halfSpan * 2;
  const legGeo = new THREE.BoxGeometry(0.32, 6.2, 0.36);
  const beamLowerGeo = new THREE.BoxGeometry(spanW + 0.5, 0.22, 0.32);
  const beamUpperGeo = new THREE.BoxGeometry(spanW + 0.5, 0.22, 0.32);
  const trussGeo = mergeGeometryParts(
    [
      { geo: legGeo, matrix: new THREE.Matrix4().makeTranslation(-halfSpan, 3.1, 0) },
      { geo: legGeo, matrix: new THREE.Matrix4().makeTranslation(halfSpan, 3.1, 0) },
      { geo: beamLowerGeo, matrix: new THREE.Matrix4().makeTranslation(0, 5.2, 0) },
      { geo: beamUpperGeo, matrix: new THREE.Matrix4().makeTranslation(0, 6.05, 0) },
    ],
    false,
  );
  legGeo.dispose();
  beamLowerGeo.dispose();
  beamUpperGeo.dispose();

  const trussMat = new THREE.MeshStandardMaterial({
    color: '#293442',
    roughness: 0.42,
    metalness: 0.72,
  });
  const trussInst = new THREE.InstancedMesh(trussGeo, trussMat, totalTrusses);
  trussInst.name = 'tokyo-gantry-trusses';
  trussInst.castShadow = false;
  trussInst.receiveShadow = false;
  trussInst.frustumCulled = false;

  const dummy = new THREE.Object3D();
  const bySignType = new Map<number, THREE.Matrix4[]>();
  const vmsMatrices: THREE.Matrix4[] = [];

  for (let i = 0; i < gantryS.length; i++) {
    const c = track.sampleCenterline(gantryS[i]);
    const yaw = Math.atan2(c.tangent.x, c.tangent.z);
    dummy.position.set(c.position.x, c.position.y, c.position.z);
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    trussInst.setMatrixAt(i, dummy.matrix);

    const signIdx = i % HIGHWAY_SIGNS.length;
    const list = bySignType.get(signIdx) ?? [];
    list.push(dummy.matrix.clone());
    bySignType.set(signIdx, list);
  }
  for (let i = 0; i < vmsS.length; i++) {
    const c = track.sampleCenterline(vmsS[i]);
    const yaw = Math.atan2(c.tangent.x, c.tangent.z);
    dummy.position.set(c.position.x, c.position.y, c.position.z);
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    trussInst.setMatrixAt(gantryS.length + i, dummy.matrix);
    vmsMatrices.push(dummy.matrix.clone());
  }
  trussInst.instanceMatrix.needsUpdate = true;
  group.add(trussInst);

  // Double-sided green expressway destination panels (<= 4 InstancedMeshes total)
  if (gantryS.length > 0) {
    const frontPanel = new THREE.PlaneGeometry(5.6, 2.35);
    frontPanel.rotateY(Math.PI);
    frontPanel.translate(0, 5.62, -0.22);
    const backPanel = new THREE.PlaneGeometry(5.6, 2.35);
    backPanel.translate(0, 5.62, 0.22);
    const panelGeo = mergeGeometryParts([{ geo: frontPanel }, { geo: backPanel }], false);
    frontPanel.dispose();
    backPanel.dispose();

    for (const [signIdx, mats] of bySignType.entries()) {
      const tex = createExpresswaySignTexture(HIGHWAY_SIGNS[signIdx], anisotropy);
      const mat = new THREE.MeshStandardMaterial({
        map: tex,
        emissiveMap: tex,
        emissive: new THREE.Color(0xffffff),
        emissiveIntensity: 0.62,
        roughness: 0.34,
        metalness: 0.08,
      });
      const inst = new THREE.InstancedMesh(panelGeo, mat, mats.length);
      inst.name = `tokyo-gantry-sign-${signIdx}`;
      inst.castShadow = false;
      inst.receiveShadow = false;
      inst.frustumCulled = false;
      for (let j = 0; j < mats.length; j++) {
        inst.setMatrixAt(j, mats[j]);
      }
      inst.instanceMatrix.needsUpdate = true;
      group.add(inst);
    }
  }

  // Amber-orange LED VMS gantries (2 extra DCs: dark aluminum housing + glowing dot-matrix LED face)
  if (vmsMatrices.length > 0) {
    const housingGeo = new THREE.BoxGeometry(6.8, 1.75, 0.44);
    housingGeo.translate(0, 5.64, 0);
    const housingMat = new THREE.MeshStandardMaterial({
      color: '#1c222b',
      roughness: 0.4,
      metalness: 0.78,
    });
    const housingInst = new THREE.InstancedMesh(housingGeo, housingMat, vmsMatrices.length);
    housingInst.name = 'tokyo-vms-housing';
    housingInst.castShadow = false;
    housingInst.receiveShadow = false;
    housingInst.frustumCulled = false;

    const vmsFront = new THREE.PlaneGeometry(6.35, 1.48);
    vmsFront.rotateY(Math.PI);
    vmsFront.translate(0, 5.64, -0.24);
    const vmsBack = new THREE.PlaneGeometry(6.35, 1.48);
    vmsBack.translate(0, 5.64, 0.24);
    const vmsFaceGeo = mergeGeometryParts([{ geo: vmsFront }, { geo: vmsBack }], false);
    vmsFront.dispose();
    vmsBack.dispose();

    const vmsTex = createVmsSignTexture(anisotropy);
    const vmsFaceMat = new THREE.MeshStandardMaterial({
      map: vmsTex,
      emissiveMap: vmsTex,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 1.35,
      roughness: 0.28,
      metalness: 0.05,
      toneMapped: false,
    });
    const vmsFaceInst = new THREE.InstancedMesh(vmsFaceGeo, vmsFaceMat, vmsMatrices.length);
    vmsFaceInst.name = 'tokyo-vms-led';
    vmsFaceInst.castShadow = false;
    vmsFaceInst.receiveShadow = false;
    vmsFaceInst.frustumCulled = false;

    for (let j = 0; j < vmsMatrices.length; j++) {
      housingInst.setMatrixAt(j, vmsMatrices[j]);
      vmsFaceInst.setMatrixAt(j, vmsMatrices[j]);
    }
    housingInst.instanceMatrix.needsUpdate = true;
    vmsFaceInst.instanceMatrix.needsUpdate = true;
    group.add(housingInst, vmsFaceInst);
  }

  return group;
}

function buildCornerChevrons(track: TrackQuery, anisotropy: number): THREE.Group {
  const group = new THREE.Group();
  group.name = 'tokyo-corner-chevrons';
  const total = track.definition.totalLength;
  const barrierOffset = track.definition.barrierOffset ?? 0.85;
  const tunnelZones = track.definition.tunnelZones;

  const postMatrices: THREE.Matrix4[] = [];
  const faceMatrices: THREE.Matrix4[] = [];
  const dummy = new THREE.Object3D();

  let lastPlacedS = -100;
  for (let s = 10; s < total - 10; s += 10) {
    if (s - lastPlacedS < 14) continue;
    if (isSInTokyoTunnel(s, tunnelZones, total, 2.0)) continue;
    const c = track.sampleCenterline(s);
    if (Math.abs(c.curvature) <= 0.0085) continue;

    // Positive curvature curves right -> outside is left (-1); negative curvature curves left -> outside is right (+1)
    const outsideSign = c.curvature >= 0 ? -1 : 1;
    const d = outsideSign * (c.halfWidth + barrierOffset + 0.24);
    const wx = c.position.x + c.right.x * d;
    const wy = c.position.y + 1.15;
    const wz = c.position.z + c.right.z * d;
    const yaw = Math.atan2(-c.tangent.x, -c.tangent.z);

    dummy.position.set(wx, wy, wz);
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    postMatrices.push(dummy.matrix.clone());

    // Flip >>> to <<< when turning left (c.curvature < 0)
    dummy.rotation.set(0, yaw, c.curvature < 0 ? Math.PI : 0, 'YXZ');
    dummy.position.set(wx, wy + 0.42, wz);
    dummy.updateMatrix();
    faceMatrices.push(dummy.matrix.clone());

    lastPlacedS = s;
  }

  if (faceMatrices.length === 0) return group;

  const postGeo = new THREE.BoxGeometry(0.10, 0.72, 0.10);
  postGeo.translate(0, 0.12, 0);
  const postMat = new THREE.MeshStandardMaterial({
    color: '#2b3644',
    roughness: 0.48,
    metalness: 0.65,
  });
  const postsInst = new THREE.InstancedMesh(postGeo, postMat, postMatrices.length);
  postsInst.name = 'tokyo-chevron-posts';
  postsInst.castShadow = false;
  postsInst.receiveShadow = false;
  postsInst.frustumCulled = false;
  for (let i = 0; i < postMatrices.length; i++) {
    postsInst.setMatrixAt(i, postMatrices[i]);
  }
  postsInst.instanceMatrix.needsUpdate = true;

  const faceGeo = new THREE.PlaneGeometry(1.15, 0.88);
  const tex = createChevronTexture(anisotropy);
  const faceMat = new THREE.MeshBasicMaterial({
    map: tex,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  const facesInst = new THREE.InstancedMesh(faceGeo, faceMat, faceMatrices.length);
  facesInst.name = 'tokyo-chevron-faces';
  facesInst.castShadow = false;
  facesInst.receiveShadow = false;
  facesInst.frustumCulled = false;
  for (let i = 0; i < faceMatrices.length; i++) {
    facesInst.setMatrixAt(i, faceMatrices[i]);
  }
  facesInst.instanceMatrix.needsUpdate = true;

  group.add(postsInst, facesInst);
  return group;
}

function buildNightBrakeBoards(
  boards: readonly BrakeBoardPose[],
  anisotropy: number,
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'tokyo-brake-boards';
  if (boards.length === 0) return group;

  const dummy = new THREE.Object3D();

  const leftPost = new THREE.BoxGeometry(0.06, 1.45, 0.06);
  leftPost.translate(-0.32, 0.725, 0);
  const rightPost = new THREE.BoxGeometry(0.06, 1.45, 0.06);
  rightPost.translate(0.32, 0.725, 0);
  const frameBox = new THREE.BoxGeometry(1.02, 1.02, 0.055);
  frameBox.translate(0, 1.62, 0);
  const postFrameGeo = mergeGeometryParts(
    [{ geo: leftPost }, { geo: rightPost }, { geo: frameBox }],
    false,
  );
  leftPost.dispose();
  rightPost.dispose();
  frameBox.dispose();

  const postMat = new THREE.MeshStandardMaterial({
    color: '#253140',
    roughness: 0.44,
    metalness: 0.68,
  });
  const postsInst = new THREE.InstancedMesh(postFrameGeo, postMat, boards.length);
  postsInst.name = 'tokyo-brake-board-frames';
  postsInst.castShadow = false;
  postsInst.receiveShadow = false;
  postsInst.frustumCulled = false;

  const byDistance = new Map<number, THREE.Matrix4[]>();
  for (let i = 0; i < boards.length; i++) {
    const b = boards[i];
    dummy.position.set(b.position.x, b.position.y, b.position.z);
    dummy.rotation.set(0, b.yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    postsInst.setMatrixAt(i, dummy.matrix);

    const list = byDistance.get(b.distanceMeters) ?? [];
    list.push(dummy.matrix.clone());
    byDistance.set(b.distanceMeters, list);
  }
  postsInst.instanceMatrix.needsUpdate = true;
  group.add(postsInst);

  const frontPlane = new THREE.PlaneGeometry(0.96, 0.96);
  frontPlane.translate(0, 1.62, 0.032);
  const backPlane = new THREE.PlaneGeometry(0.96, 0.96);
  backPlane.rotateY(Math.PI);
  backPlane.translate(0, 1.62, -0.032);
  const dualFaceGeo = mergeGeometryParts([{ geo: frontPlane }, { geo: backPlane }], false);
  frontPlane.dispose();
  backPlane.dispose();

  for (const [dist, matrices] of byDistance.entries()) {
    const tex = createNightBrakeBoardTexture(dist, anisotropy);
    const mat = new THREE.MeshStandardMaterial({
      map: tex,
      emissiveMap: tex,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 0.62,
      roughness: 0.35,
      metalness: 0.08,
    });
    const inst = new THREE.InstancedMesh(dualFaceGeo, mat, matrices.length);
    inst.name = `tokyo-brake-faces-${dist}`;
    inst.castShadow = false;
    inst.receiveShadow = false;
    inst.frustumCulled = false;
    for (let i = 0; i < matrices.length; i++) {
      inst.setMatrixAt(i, matrices[i]);
    }
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);
  }

  return group;
}

interface PlacedBuilding {
  cx: number;
  cz: number;
  radius: number;
  width: number;
  depth: number;
  height: number;
  yaw: number;
  style: 0 | 1;
  tintHex: number;
  nearestTx: number;
  nearestTz: number;
  nearestTrackDist: number;
}

function buildSkylineAndNeon(track: TrackQuery, anisotropy: number): THREE.Group {
  const group = new THREE.Group();
  group.name = 'tokyo-skyline';

  const total = track.definition.totalLength;
  const sampleCount = Math.ceil(total / 6);
  const trackX = new Float32Array(sampleCount);
  const trackZ = new Float32Array(sampleCount);
  const trackHalfW = new Float32Array(sampleCount);
  const trackRightX = new Float32Array(sampleCount);
  const trackRightZ = new Float32Array(sampleCount);

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < sampleCount; i++) {
    const s = (i / sampleCount) * total;
    const c = track.sampleCenterline(s);
    trackX[i] = c.position.x;
    trackZ[i] = c.position.z;
    trackHalfW[i] = c.halfWidth;
    trackRightX[i] = c.right.x;
    trackRightZ[i] = c.right.z;
    if (c.position.x < minX) minX = c.position.x;
    if (c.position.x > maxX) maxX = c.position.x;
    if (c.position.z < minZ) minZ = c.position.z;
    if (c.position.z > maxZ) maxZ = c.position.z;
  }

  const rand = createRng(202611);
  const placed: PlacedBuilding[] = [];
  const tints = [0x9eb4d4, 0x8ca2bf, 0xb8c4d8, 0x7d8ea8, 0xc2b8cf];
  const landmarkClearances = [TOKYO_SKYTREE_POS, TOKYO_BIG_SIGHT_POS, TOKYO_ARENA_POS];

  const tryPlaceBuilding = (
    cx: number,
    cz: number,
    width: number,
    depth: number,
    height: number,
    yaw: number,
    minTrackClearance = 16.0,
  ): boolean => {
    const r = Math.hypot(width * 0.5, depth * 0.5);

    // Forbid bay water areas and keep all buildings cleanly on urban ground slab
    if ((cx > 25 && cz > -330) || cz > 525 || !isOnUrbanLand(cx, cz, r + 2)) {
      return false;
    }

    // Keep >= 90m clearance around major landmarks (Skytree, Big Sight, Arena Dome)
    for (const lm of landmarkClearances) {
      if (Math.hypot(cx - lm.x, cz - lm.z) < 90 + r) {
        return false;
      }
    }

    let minDist = Infinity;
    let nearestIdx = 0;

    for (let i = 0; i < sampleCount; i++) {
      const dist = Math.hypot(cx - trackX[i], cz - trackZ[i]);
      if (dist <= trackHalfW[i] + minTrackClearance + r) {
        return false;
      }
      if (dist < minDist) {
        minDist = dist;
        nearestIdx = i;
      }
    }

    for (let i = 0; i < placed.length; i++) {
      const ob = placed[i];
      if (Math.hypot(cx - ob.cx, cz - ob.cz) < r + ob.radius + 3.5) {
        return false;
      }
    }

    placed.push({
      cx,
      cz,
      radius: r,
      width,
      depth,
      height,
      yaw,
      style: placed.length % 2 === 0 ? 0 : 1,
      tintHex: tints[placed.length % tints.length],
      nearestTx: trackX[nearestIdx],
      nearestTz: trackZ[nearestIdx],
      nearestTrackDist: minDist,
    });
    return true;
  };

  // Pass 0 (Urban Canyon): tall sleek towers flanking both sides along frac 0.34..0.63
  const canyonStartIdx = Math.floor(0.34 * sampleCount);
  const canyonEndIdx = Math.ceil(0.63 * sampleCount);
  const tunnelZones = track.definition.tunnelZones;
  for (let idx = canyonStartIdx; idx < canyonEndIdx; idx += 3) {
    const s = (idx / sampleCount) * total;
    if (getTokyoRoadZone(s, total, tunnelZones) !== 'urban-canyon') continue;
    for (const side of [-1, 1] as const) {
      const width = 14 + rand() * 11;
      const depth = 14 + rand() * 11;
      const r = Math.hypot(width * 0.5, depth * 0.5);
      // Edge clearance 11..24m outside halfWidth
      const edgeGap = 11 + rand() * 13;
      const offset = trackHalfW[idx] + edgeGap + r;
      const cx = trackX[idx] + trackRightX[idx] * side * offset + (rand() - 0.5) * 4;
      const cz = trackZ[idx] + trackRightZ[idx] * side * offset + (rand() - 0.5) * 4;
      const height = 55 + rand() * 75;
      const yaw = Math.atan2(trackRightX[idx], trackRightZ[idx]);
      tryPlaceBuilding(cx, cz, width, depth, height, yaw, 10.5);
    }
  }

  // Pass 1: Foreground expressway corridor towers (26..58m off centerline)
  for (let attempt = 0; attempt < 380 && placed.length < 135; attempt++) {
    const idx = Math.floor(rand() * sampleCount);
    const side = rand() < 0.5 ? 1 : -1;
    const width = 16 + rand() * 14;
    const depth = 16 + rand() * 14;
    const r = Math.hypot(width * 0.5, depth * 0.5);
    const offset = trackHalfW[idx] + 18 + r + rand() * 34;
    const cx = trackX[idx] + trackRightX[idx] * side * offset + (rand() - 0.5) * 14;
    const cz = trackZ[idx] + trackRightZ[idx] * side * offset + (rand() - 0.5) * 14;
    const height = 42 + rand() * 68;
    const yaw = Math.atan2(trackRightX[idx], trackRightZ[idx]) + (rand() < 0.5 ? 0 : Math.PI * 0.5);
    tryPlaceBuilding(cx, cz, width, depth, height, yaw);
  }

  // Pass 2: Mid & outer Tokyo metropolitan skyline towers
  const spanX = maxX - minX + 460;
  const spanZ = maxZ - minZ + 460;
  const baseMinX = minX - 230;
  const baseMinZ = minZ - 230;
  for (let attempt = 0; attempt < 900 && placed.length < 255; attempt++) {
    const cx = baseMinX + rand() * spanX;
    const cz = baseMinZ + rand() * spanZ;
    const width = 20 + rand() * 22;
    const depth = 20 + rand() * 22;
    const height = 58 + rand() * 115;
    const yaw = (Math.floor(rand() * 4) * Math.PI) / 4;
    tryPlaceBuilding(cx, cz, width, depth, height, yaw);
  }

  // Build 2 facade styles as InstancedMeshes (2 DCs)
  const unitTowerGeo = new THREE.BoxGeometry(1, 1, 1);
  unitTowerGeo.translate(0, 0.5, 0);

  const dummy = new THREE.Object3D();
  const colorTmp = new THREE.Color();
  const beaconMatrices: THREE.Matrix4[] = [];
  const lightboxMatrices: THREE.Matrix4[] = [];
  const styleBuckets: [PlacedBuilding[], PlacedBuilding[]] = [[], []];

  for (const b of placed) {
    styleBuckets[b.style].push(b);

    // Red rooftop aviation beacons on tall towers
    if (b.height > 72) {
      dummy.position.set(b.cx, b.height + 0.65, b.cz);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      beaconMatrices.push(dummy.matrix.clone());
    }

    // Tasteful LED/neon lightboxes flush on track-facing facade of foreground towers
    if (b.nearestTrackDist < 72 && lightboxMatrices.length < 56 && rand() < 0.65) {
      const toTrackX = b.nearestTx - b.cx;
      const toTrackZ = b.nearestTz - b.cz;
      // Transform vector-to-track into building local space (rotation.y = b.yaw)
      const cosY = Math.cos(b.yaw);
      const sinY = Math.sin(b.yaw);
      const localX = toTrackX * cosY - toTrackZ * sinY;
      const localZ = toTrackX * sinY + toTrackZ * cosY;

      let nxLocal = 0;
      let nzLocal = 0;
      let faceDist = 0;
      let faceYawLocal = 0;
      if (Math.abs(localX) / b.width > Math.abs(localZ) / b.depth) {
        nxLocal = localX >= 0 ? 1 : -1;
        faceDist = b.width * 0.5 + 0.18;
        faceYawLocal = nxLocal > 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
      } else {
        nzLocal = localZ >= 0 ? 1 : -1;
        faceDist = b.depth * 0.5 + 0.18;
        faceYawLocal = nzLocal > 0 ? 0 : Math.PI;
      }
      const wx = b.cx + (nxLocal * cosY + nzLocal * sinY) * faceDist;
      const wz = b.cz + (-nxLocal * sinY + nzLocal * cosY) * faceDist;
      const boxH = 14 + rand() * Math.min(24, b.height - 20);
      dummy.position.set(wx, boxH, wz);
      dummy.rotation.set(0, b.yaw + faceYawLocal, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      lightboxMatrices.push(dummy.matrix.clone());
    }
  }

  for (let styleIdx = 0; styleIdx < 2; styleIdx++) {
    const list = styleBuckets[styleIdx];
    if (list.length === 0) continue;
    const tex = createSkyscraperFacadeTextures(styleIdx === 0 ? 3109 : 4481, anisotropy);
    const mat = new THREE.MeshStandardMaterial({
      map: tex.map,
      emissiveMap: tex.emissiveMap,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 1.25,
      roughness: 0.36,
      metalness: 0.42,
    });
    const inst = new THREE.InstancedMesh(unitTowerGeo, mat, list.length);
    inst.name = `tokyo-skyscrapers-${styleIdx}`;
    inst.castShadow = false;
    inst.receiveShadow = false;
    inst.frustumCulled = false;

    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      dummy.position.set(b.cx, URBAN_GROUND_Y, b.cz);
      dummy.rotation.set(0, b.yaw, 0);
      dummy.scale.set(b.width, b.height, b.depth);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
      colorTmp.setHex(b.tintHex);
      inst.setColorAt(i, colorTmp);
    }
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    group.add(inst);
  }

  // Rooftop red aviation beacons (1 DC)
  if (beaconMatrices.length > 0) {
    const beaconGeo = new THREE.SphereGeometry(0.65, 8, 6);
    const beaconMat = new THREE.MeshBasicMaterial({
      color: 0xff2234,
      toneMapped: false,
    });
    const beaconsInst = new THREE.InstancedMesh(beaconGeo, beaconMat, beaconMatrices.length);
    beaconsInst.name = 'tokyo-rooftop-beacons';
    beaconsInst.castShadow = false;
    beaconsInst.receiveShadow = false;
    beaconsInst.frustumCulled = false;
    for (let i = 0; i < beaconMatrices.length; i++) {
      beaconsInst.setMatrixAt(i, beaconMatrices[i]);
    }
    beaconsInst.instanceMatrix.needsUpdate = true;
    group.add(beaconsInst);
  }

  // Commercial neon lightboxes (1 DC using 2x2 UV quadrants via 1 merged geometry? Better: 1 crisp panel per lightbox)
  if (lightboxMatrices.length > 0) {
    const neonGeo = new THREE.PlaneGeometry(8.5, 4.4);
    const neonTex = createNeonLightboxTexture(anisotropy);
    const neonMat = new THREE.MeshBasicMaterial({
      map: neonTex,
      toneMapped: false,
    });
    const neonInst = new THREE.InstancedMesh(neonGeo, neonMat, lightboxMatrices.length);
    neonInst.name = 'tokyo-neon-lightboxes';
    neonInst.castShadow = false;
    neonInst.receiveShadow = false;
    neonInst.frustumCulled = false;
    for (let i = 0; i < lightboxMatrices.length; i++) {
      neonInst.setMatrixAt(i, lightboxMatrices[i]);
    }
    neonInst.instanceMatrix.needsUpdate = true;
    group.add(neonInst);
  }

  return group;
}


function createScaledGroundPlane(
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  tileMeters: number,
): THREE.BufferGeometry {
  const width = maxX - minX;
  const depth = maxZ - minZ;
  const geo = new THREE.PlaneGeometry(width, depth);
  geo.rotateX(-Math.PI / 2);
  geo.translate((minX + maxX) * 0.5, URBAN_GROUND_Y, (minZ + maxZ) * 0.5);
  // Assign world-space UVs so both L-shaped land slabs share identical city-block scale
  const pos = geo.getAttribute('position');
  const uv = geo.getAttribute('uv');
  for (let i = 0; i < pos.count; i++) {
    uv.setXY(i, pos.getX(i) / tileMeters, pos.getZ(i) / tileMeters);
  }
  uv.needsUpdate = true;
  return geo;
}

function buildUrbanGroundAndSeawall(
  waterPiers: ReadonlyArray<{ x: number; z: number }>,
  anisotropy: number,
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'tokyo-urban-ground-group';

  // 1) Dark Urban Ground Slab at y = 0.25 (non-overlapping L-shape: 1 DC, zero z-fighting with y=0 bay)
  const westSlab = createScaledGroundPlane(-1250, 16, -1050, 350, 120);
  const southPeninsula = createScaledGroundPlane(16, 450, -1050, -325, 120);
  const groundGeo = mergeGeometryParts([{ geo: westSlab }, { geo: southPeninsula }], false);
  westSlab.dispose();
  southPeninsula.dispose();

  const groundTex = createUrbanGroundTexture(anisotropy);
  const groundMat = new THREE.MeshStandardMaterial({
    map: groundTex,
    roughness: 0.92,
    metalness: 0.05,
  });
  const groundMesh = new THREE.Mesh(groundGeo, groundMat);
  groundMesh.name = 'tokyo-urban-ground';
  groundMesh.castShadow = false;
  groundMesh.receiveShadow = false;
  groundMesh.frustumCulled = false;
  group.add(groundMesh);

  // 2) Concrete Seawall Curb along bay edges + marine pier caissons for bay-crossing viaduct piers (1 DC)
  const curbH = 1.45;
  const curbY = 0.28;
  const curbParts: GeometryPart[] = [
    // East seawall along Wangan waterfront (x = 16, z = -325..350)
    { geo: new THREE.BoxGeometry(2.8, curbH, 678), matrix: new THREE.Matrix4().makeTranslation(16, curbY, 12.5) },
    // North seawall along west urban slab (z = 350, x = -1250..16)
    { geo: new THREE.BoxGeometry(1269, curbH, 2.8), matrix: new THREE.Matrix4().makeTranslation(-617, curbY, 350) },
    // North seawall along hairpin/arena peninsula (z = -325, x = 16..450)
    { geo: new THREE.BoxGeometry(437, curbH, 2.8), matrix: new THREE.Matrix4().makeTranslation(233, curbY, -325) },
    // East seawall along peninsula (x = 450, z = -1050..-325)
    { geo: new THREE.BoxGeometry(2.8, curbH, 728), matrix: new THREE.Matrix4().makeTranslation(450, curbY, -687.5) },
  ];

  // Add concrete marine caisson footings around any bay-crossing JCT viaduct piers so none sit bare in water
  if (waterPiers.length > 0) {
    const caissonGeo = new THREE.CylinderGeometry(2.5, 3.0, 1.5, 8);
    for (const p of waterPiers) {
      curbParts.push({
        geo: caissonGeo,
        matrix: new THREE.Matrix4().makeTranslation(p.x, 0.35, p.z),
      });
    }
    const seawallGeo = mergeGeometryParts(curbParts, false);
    caissonGeo.dispose();
    for (let i = 0; i < 4; i++) curbParts[i].geo.dispose();

    const seawallMesh = new THREE.Mesh(
      seawallGeo,
      new THREE.MeshStandardMaterial({ color: '#47515e', roughness: 0.86, metalness: 0.08 }),
    );
    seawallMesh.name = 'tokyo-seawall-curb';
    seawallMesh.castShadow = false;
    seawallMesh.receiveShadow = false;
    seawallMesh.frustumCulled = false;
    group.add(seawallMesh);
  } else {
    const seawallGeo = mergeGeometryParts(curbParts, false);
    for (const p of curbParts) p.geo.dispose();
    const seawallMesh = new THREE.Mesh(
      seawallGeo,
      new THREE.MeshStandardMaterial({ color: '#47515e', roughness: 0.86, metalness: 0.08 }),
    );
    seawallMesh.name = 'tokyo-seawall-curb';
    seawallMesh.castShadow = false;
    seawallMesh.receiveShadow = false;
    seawallMesh.frustumCulled = false;
    group.add(seawallMesh);
  }

  return group;
}

function buildParallelViaducts(track: TrackQuery): THREE.Group {
  const group = new THREE.Group();
  group.name = 'tokyo-parallel-viaducts';

  const total = track.definition.totalLength;
  const tunnelZones = track.definition.tunnelZones;

  // Pre-sample main track centerline for collision guard
  const probeCount = 240;
  const trackX = new Float32Array(probeCount);
  const trackZ = new Float32Array(probeCount);
  for (let i = 0; i < probeCount; i++) {
    const c = track.sampleCenterline((i / probeCount) * total);
    trackX[i] = c.position.x;
    trackZ[i] = c.position.z;
  }

  const segments: ReadonlyArray<{
    startFrac: number;
    endFrac: number;
    side: 1 | -1;
    lateralOffset: number;
    dy: number;
  }> = [
    // Wangan straight west/inland elevated upper deck
    { startFrac: 0.91, endFrac: 0.99, side: 1, lateralOffset: 19.5, dy: 3.2 },
    // C1 urban corridor staggered upper deck
    { startFrac: 0.36, endFrac: 0.44, side: 1, lateralOffset: 18.5, dy: 3.1 },
    // Descending JCT inner lower deck
    { startFrac: 0.19, endFrac: 0.27, side: 1, lateralOffset: 18.5, dy: -3.2 },
  ];

  const concreteParts: GeometryPart[] = [];
  const lightStripParts: GeometryPart[] = [];
  const stepM = 12;
  const deckW = 7.6;
  const deckH = 1.1;

  const baseGirderGeo = new THREE.BoxGeometry(deckW, deckH, 1);
  const baseParapetGeo = new THREE.BoxGeometry(0.36, 0.92, 1);
  const baseStripGeo = new THREE.BoxGeometry(0.18, 0.16, 1);
  const basePierGeo = new THREE.CylinderGeometry(0.85, 1.0, 1, 8);
  const dummy = new THREE.Object3D();

  for (const seg of segments) {
    const startS = seg.startFrac * total;
    const endS = seg.endFrac * total;
    const pts: Array<{ x: number; y: number; z: number }> = [];

    for (let s = startS; s <= endS; s += stepM) {
      if (isSInTokyoTunnel(s, tunnelZones, total, 12)) continue;
      const c = track.sampleCenterline(s);
      const vx = c.position.x + c.right.x * seg.side * seg.lateralOffset;
      const vy = Math.max(3.6, c.position.y + seg.dy);
      const vz = c.position.z + c.right.z * seg.side * seg.lateralOffset;

      // Ensure parallel viaduct sits on land and never clips another track branch
      if (!isOnUrbanLand(vx, vz, 4.5)) continue;
      let tooClose = false;
      for (let p = 0; p < probeCount; p++) {
        if (Math.hypot(vx - trackX[p], vz - trackZ[p]) < 13.5) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;
      pts.push({ x: vx, y: vy, z: vz });
    }

    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dz = b.z - a.z;
      const segLen = Math.hypot(dx, dy, dz);
      if (segLen < 1 || segLen > stepM * 2.2) continue;

      const mx = (a.x + b.x) * 0.5;
      const my = (a.y + b.y) * 0.5;
      const mz = (a.z + b.z) * 0.5;
      const yaw = Math.atan2(dx, dz);
      const pitch = -Math.asin(Math.max(-0.5, Math.min(0.5, dy / segLen)));
      const overlapLen = segLen + 0.65;

      // Box girder
      dummy.position.set(mx, my - deckH * 0.5, mz);
      dummy.rotation.set(pitch, yaw, 0, 'YXZ');
      dummy.scale.set(1, 1, overlapLen);
      dummy.updateMatrix();
      concreteParts.push({ geo: baseGirderGeo, matrix: dummy.matrix.clone() });

      // Side parapets & warm deck light strip on track-facing inner parapet
      const rightX = Math.cos(yaw);
      const rightZ = -Math.sin(yaw);
      for (const pSide of [-1, 1] as const) {
        const px = mx + rightX * pSide * (deckW * 0.5 - 0.18);
        const pz = mz + rightZ * pSide * (deckW * 0.5 - 0.18);
        dummy.position.set(px, my + 0.44, pz);
        dummy.rotation.set(pitch, yaw, 0, 'YXZ');
        dummy.scale.set(1, 1, overlapLen);
        dummy.updateMatrix();
        concreteParts.push({ geo: baseParapetGeo, matrix: dummy.matrix.clone() });
      }

      // Warm sodium deck accent strip facing main expressway
      const innerSign = -seg.side;
      const sx = mx + rightX * innerSign * (deckW * 0.5 + 0.04);
      const sz = mz + rightZ * innerSign * (deckW * 0.5 + 0.04);
      dummy.position.set(sx, my + 0.78, sz);
      dummy.rotation.set(pitch, yaw, 0, 'YXZ');
      dummy.scale.set(1, 1, overlapLen);
      dummy.updateMatrix();
      lightStripParts.push({ geo: baseStripGeo, matrix: dummy.matrix.clone() });

      // Periodic viaduct support pier down to ground
      if (i % 3 === 1) {
        const pierH = Math.max(2.0, my - deckH - URBAN_GROUND_Y + 0.4);
        dummy.position.set(mx, URBAN_GROUND_Y + pierH * 0.5 - 0.2, mz);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(1, pierH, 1);
        dummy.updateMatrix();
        concreteParts.push({ geo: basePierGeo, matrix: dummy.matrix.clone() });
      }
    }
  }

  if (concreteParts.length > 0) {
    const concreteGeo = mergeGeometryParts(concreteParts, false);
    const concreteMesh = new THREE.Mesh(
      concreteGeo,
      new THREE.MeshStandardMaterial({ color: '#3b434f', roughness: 0.86, metalness: 0.08 }),
    );
    concreteMesh.name = 'tokyo-parallel-viaducts-concrete';
    concreteMesh.castShadow = false;
    concreteMesh.receiveShadow = false;
    concreteMesh.frustumCulled = false;
    group.add(concreteMesh);
  }

  if (lightStripParts.length > 0) {
    const stripGeo = mergeGeometryParts(lightStripParts, false);
    const stripMesh = new THREE.Mesh(
      stripGeo,
      new THREE.MeshBasicMaterial({ color: 0xffc670, toneMapped: false }),
    );
    stripMesh.name = 'tokyo-parallel-viaducts-lights';
    stripMesh.castShadow = false;
    stripMesh.receiveShadow = false;
    stripMesh.frustumCulled = false;
    group.add(stripMesh);
  }

  baseGirderGeo.dispose();
  baseParapetGeo.dispose();
  baseStripGeo.dispose();
  basePierGeo.dispose();
  return group;
}

function buildCrossTrackOverpasses(track: TrackQuery, anisotropy: number): THREE.Group {
  const group = new THREE.Group();
  group.name = 'tokyo-cross-overpasses';

  const total = track.definition.totalLength;
  const barrierOffset = track.definition.barrierOffset ?? 0.85;
  const tunnelZones = track.definition.tunnelZones;

  const concreteParts: GeometryPart[] = [];
  const signParts: GeometryPart[] = [];

  const unitBox = new THREE.BoxGeometry(1, 1, 1);
  const frontSignGeo = new THREE.PlaneGeometry(6.8, 1.55);
  frontSignGeo.rotateY(Math.PI);
  const backSignGeo = new THREE.PlaneGeometry(6.8, 1.55);

  const rootMat = new THREE.Matrix4();
  const localMat = new THREE.Matrix4();
  const dummy = new THREE.Object3D();

  for (const frac of [0.27, 0.54, 0.94]) {
    let targetS = -1;
    const baseS = frac * total;
    for (const offset of [0, 15, -15, 30, -30]) {
      const s = wrapS(baseS + offset, total);
      if (s < 90 || s > total - 90) continue;
      if (isSInTokyoTunnel(s, tunnelZones, total, 22)) continue;
      targetS = s;
      break;
    }
    if (targetS < 0) continue;

    const c = track.sampleCenterline(targetS);
    const yaw = Math.atan2(c.tangent.x, c.tangent.z);
    dummy.position.set(c.position.x, c.position.y, c.position.z);
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    rootMat.copy(dummy.matrix);

    const clearanceY = 6.6;
    const girderH = 1.45;
    const deckDepth = 9.0;
    const pierOffset = c.halfWidth + barrierOffset + 2.8;
    const deckSpanW = pierOffset * 2 + 24;

    // Overhead bridge concrete box girder
    localMat.compose(
      new THREE.Vector3(0, clearanceY + girderH * 0.5, 0),
      new THREE.Quaternion(),
      new THREE.Vector3(deckSpanW, girderH, deckDepth),
    );
    concreteParts.push({ geo: unitBox, matrix: rootMat.clone().multiply(localMat) });

    // Parapet walls on top of overpass deck
    for (const zSide of [-1, 1] as const) {
      localMat.compose(
        new THREE.Vector3(0, clearanceY + girderH + 0.48, zSide * (deckDepth * 0.5 - 0.22)),
        new THREE.Quaternion(),
        new THREE.Vector3(deckSpanW, 0.96, 0.42),
      );
      concreteParts.push({ geo: unitBox, matrix: rootMat.clone().multiply(localMat) });
    }

    // Support piers strictly outside halfWidth + barrierOffset + 1.8m, reaching down to ground
    const pierBottomRelY = URBAN_GROUND_Y - c.position.y - 0.5;
    const pierH = clearanceY + 0.1 - pierBottomRelY;
    for (const side of [-1, 1] as const) {
      localMat.compose(
        new THREE.Vector3(side * pierOffset, pierBottomRelY + pierH * 0.5, 0),
        new THREE.Quaternion(),
        new THREE.Vector3(1.55, pierH, 4.4),
      );
      concreteParts.push({ geo: unitBox, matrix: rootMat.clone().multiply(localMat) });
    }

    // Illuminated Japanese blue highway sign on both front & rear girder faces
    const signCenterY = clearanceY + girderH * 0.52;
    signParts.push({
      geo: frontSignGeo,
      matrix: rootMat.clone().multiply(new THREE.Matrix4().makeTranslation(0, signCenterY, -deckDepth * 0.5 - 0.08)),
    });
    signParts.push({
      geo: backSignGeo,
      matrix: rootMat.clone().multiply(new THREE.Matrix4().makeTranslation(0, signCenterY, deckDepth * 0.5 + 0.08)),
    });
  }

  if (concreteParts.length > 0) {
    const concreteGeo = mergeGeometryParts(concreteParts, false);
    const concreteMesh = new THREE.Mesh(
      concreteGeo,
      new THREE.MeshStandardMaterial({ color: '#404854', roughness: 0.85, metalness: 0.08 }),
    );
    concreteMesh.name = 'tokyo-overpasses-concrete';
    concreteMesh.castShadow = false;
    concreteMesh.receiveShadow = false;
    concreteMesh.frustumCulled = false;
    group.add(concreteMesh);
  }

  if (signParts.length > 0) {
    const signGeo = mergeGeometryParts(signParts, false);
    const blueTex = createUnderpassBlueSignTexture(anisotropy);
    const signMat = new THREE.MeshStandardMaterial({
      map: blueTex,
      emissiveMap: blueTex,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 0.72,
      roughness: 0.32,
      metalness: 0.06,
    });
    const signMesh = new THREE.Mesh(signGeo, signMat);
    signMesh.name = 'tokyo-overpasses-blue-signs';
    signMesh.castShadow = false;
    signMesh.receiveShadow = false;
    signMesh.frustumCulled = false;
    group.add(signMesh);
  }

  unitBox.dispose();
  frontSignGeo.dispose();
  backSignGeo.dispose();
  return group;
}

function disposeObjectSubtree(root: THREE.Object3D): void {
  const geos = new Set<THREE.BufferGeometry>();
  const mats = new Set<THREE.Material>();
  const texs = new Set<THREE.Texture>();

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (mesh.geometry) geos.add(mesh.geometry);
    if (mesh.material) {
      const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of list) {
        if (!m) continue;
        mats.add(m);
        const std = m as THREE.MeshStandardMaterial;
        if (std.map) texs.add(std.map);
        if (std.normalMap) texs.add(std.normalMap);
        if (std.roughnessMap) texs.add(std.roughnessMap);
        if (std.metalnessMap) texs.add(std.metalnessMap);
        if (std.aoMap) texs.add(std.aoMap);
        if (std.emissiveMap) texs.add(std.emissiveMap);
        if (std.alphaMap) texs.add(std.alphaMap);
        if (std.bumpMap) texs.add(std.bumpMap);
      }
    }
  });

  for (const t of texs) t.dispose();
  for (const m of mats) m.dispose();
  for (const g of geos) g.dispose();
}

function loadTokyoRoadsideTrees(track: TrackQuery, anisotropy: number): THREE.Group {
  const group = new THREE.Group();
  group.name = 'tokyo-roadside-trees';
  group.userData[TOKYO_TREES_DISPOSED_KEY] = false;

  const total = track.definition.totalLength;
  const barrierOffset = track.definition.barrierOffset ?? 0.85;
  const tunnelZones = track.definition.tunnelZones;
  const rand = createRng(90817);

  // Pre-sample track centerline to keep trees clear of all asphalt & sightlines
  const probeCount = 260;
  const trackX = new Float32Array(probeCount);
  const trackZ = new Float32Array(probeCount);
  const trackClear = new Float32Array(probeCount);
  for (let i = 0; i < probeCount; i++) {
    const c = track.sampleCenterline((i / probeCount) * total);
    trackX[i] = c.position.x;
    trackZ[i] = c.position.z;
    trackClear[i] = c.halfWidth + barrierOffset + 4.2;
  }

  const placedCoords: Array<{ x: number; z: number }> = [];
  const treeBuckets: [THREE.Matrix4[], THREE.Matrix4[]] = [[], []];
  const dummy = new THREE.Object3D();
  const landmarkClearances = [TOKYO_SKYTREE_POS, TOKYO_BIG_SIGHT_POS, TOKYO_ARENA_POS];

  // Collect ~36-52 sparse trees along arena-green and bayfront verges
  for (let s = 22; s < total - 22 && placedCoords.length < 48; s += 26) {
    const zone = getTokyoRoadZone(s, total, tunnelZones);
    if (zone !== 'arena-green' && zone !== 'bayfront') continue;
    if (isSInTokyoTunnel(s, tunnelZones, total, 16)) continue;

    const c = track.sampleCenterline(s);
    const sides: readonly (1 | -1)[] = rand() < 0.5 ? [1, -1] : [-1, 1];
    for (const side of sides) {
      if (placedCoords.length >= 48) break;
      const offset = c.halfWidth + barrierOffset + 5.0 + rand() * 5.5;
      const wx = c.position.x + c.right.x * side * offset + (rand() - 0.5) * 3.0;
      const wz = c.position.z + c.right.z * side * offset + (rand() - 0.5) * 3.0;

      if (!isOnUrbanLand(wx, wz, 3.0)) continue;

      let blocked = false;
      for (let p = 0; p < probeCount; p++) {
        if (Math.hypot(wx - trackX[p], wz - trackZ[p]) < trackClear[p]) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;

      for (const lm of landmarkClearances) {
        if (Math.hypot(wx - lm.x, wz - lm.z) < 80) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;

      for (const prev of placedCoords) {
        if (Math.hypot(wx - prev.x, wz - prev.z) < 11.5) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;

      const scale = 0.9 + rand() * 0.28;
      dummy.position.set(wx, URBAN_GROUND_Y, wz);
      dummy.rotation.set(0, rand() * Math.PI * 2, 0);
      dummy.scale.set(scale, scale * (0.95 + rand() * 0.2), scale);
      dummy.updateMatrix();

      const bucketIdx = placedCoords.length % 2;
      treeBuckets[bucketIdx].push(dummy.matrix.clone());
      placedCoords.push({ x: wx, z: wz });
    }
  }

  if (typeof window === 'undefined' || placedCoords.length === 0) {
    return group;
  }

  const assets: ReadonlyArray<{ url: string; targetHeightM: number; matrices: THREE.Matrix4[]; label: string }> = [
    { url: '/models/env/tree_1.glb', targetHeightM: 12.2, matrices: treeBuckets[0], label: 'tree1' },
    { url: '/models/env/tree_2.glb', targetHeightM: 13.0, matrices: treeBuckets[1], label: 'tree2' },
  ];

  const dracoLoader = new DRACOLoader();
  dracoLoader.setDecoderPath('/draco/');
  const loader = new GLTFLoader();
  loader.setDRACOLoader(dracoLoader);

  let settled = 0;
  const finishOne = (): void => {
    settled += 1;
    if (settled >= assets.length) {
      dracoLoader.dispose();
    }
  };

  const nightTint = new THREE.Color('#243842');

  for (const spec of assets) {
    if (spec.matrices.length === 0) {
      finishOne();
      continue;
    }

    loader.load(
      spec.url,
      (gltf) => {
        try {
          if (group.userData[TOKYO_TREES_DISPOSED_KEY]) {
            disposeObjectSubtree(gltf.scene);
            return;
          }

          gltf.scene.updateMatrixWorld(true);
          const box = new THREE.Box3().setFromObject(gltf.scene);
          const size = new THREE.Vector3();
          const center = new THREE.Vector3();
          box.getSize(size);
          box.getCenter(center);

          const normScale = spec.targetHeightM / Math.max(size.y, 0.001);
          const normMatrix = new THREE.Matrix4()
            .makeScale(normScale, normScale, normScale)
            .multiply(new THREE.Matrix4().makeTranslation(-center.x, -box.min.y, -center.z));

          const bakedMatrix = new THREE.Matrix4();
          const subMeshes: THREE.Mesh[] = [];
          gltf.scene.traverse((obj) => {
            const mesh = obj as THREE.Mesh;
            if (mesh.isMesh && mesh.geometry && mesh.material) {
              subMeshes.push(mesh);
            }
          });

          for (const srcMesh of subMeshes) {
            const bakedGeo = srcMesh.geometry.clone();
            bakedMatrix.multiplyMatrices(normMatrix, srcMesh.matrixWorld);
            bakedGeo.applyMatrix4(bakedMatrix);
            bakedGeo.computeBoundingBox();
            bakedGeo.computeBoundingSphere();

            const mat = Array.isArray(srcMesh.material) ? srcMesh.material[0] : srcMesh.material;
            const std = mat as THREE.MeshStandardMaterial;
            if (std.map) {
              std.map.colorSpace = THREE.SRGBColorSpace;
              std.map.anisotropy = anisotropy;
              std.map.needsUpdate = true;
            }
            // Night-darkened roadside foliage: scale albedo ~0.31 + blend #243842 tint, low env reflection
            if (std.color) {
              std.color.multiplyScalar(0.31).lerp(nightTint, 0.45);
            }
            if (typeof std.envMapIntensity === 'number') {
              std.envMapIntensity = 0.35;
            }
            if (typeof std.roughness === 'number') {
              std.roughness = 0.9;
            }
            if (typeof std.metalness === 'number') {
              std.metalness = 0.02;
            }
            if (std.alphaMap || std.transparent || (std.alphaTest ?? 0) > 0) {
              std.alphaTest = 0.45;
              std.transparent = false;
              std.depthWrite = true;
              std.side = THREE.DoubleSide;
            }

            const inst = new THREE.InstancedMesh(bakedGeo, mat, spec.matrices.length);
            inst.name = `tokyo-${spec.label}-${srcMesh.name || 'part'}`;
            inst.castShadow = false;
            inst.receiveShadow = false;
            inst.frustumCulled = false;

            for (let i = 0; i < spec.matrices.length; i++) {
              inst.setMatrixAt(i, spec.matrices[i]);
            }
            inst.instanceMatrix.needsUpdate = true;
            group.add(inst);
            srcMesh.geometry.dispose();
          }
        } catch (err) {
          console.warn(`[tokyoEnvironmentBuilder] Failed integrating ${spec.url}:`, err);
        } finally {
          finishOne();
        }
      },
      undefined,
      (err) => {
        console.warn(`[tokyoEnvironmentBuilder] Failed loading ${spec.url}:`, err);
        finishOne();
      },
    );
  }

  return group;
}

export function buildTokyoEnvironmentMesh(track: TrackQuery): THREE.Group {
  const root = new THREE.Group();
  root.name = 'tokyo-environment-root';

  const anisotropy = isTouchDevice() ? 4 : 8;

  // 1) Tokyo Bay Water + Iconic Landmarks & Animated Searchlights (11 DCs)
  const landmarks = buildTokyoBayAndLandmarks(anisotropy);
  root.add(landmarks.group);
  root.userData.tokyoSearchlights = landmarks.searchlights;

  // 2) Concrete Viaduct T-Piers (1 DC)
  const piers = buildViaductTPiers(track, anisotropy);
  root.add(piers.mesh);

  // 3) Dark Urban Ground Slab (y = 0.25) + Concrete Seawall Curb & Marine Caissons (2 DCs)
  root.add(buildUrbanGroundAndSeawall(piers.waterPiers, anisotropy));

  // 4) Curved Cantilever Highway Streetlamps (2 DCs: poles + emissive heads)
  root.add(buildCantileverStreetlamps(track));

  // 5) Classic Dark-Green Japanese Overhead Highway Gantries + 2 Amber LED VMS Gantries (<= 7 DCs)
  root.add(buildHighwayGantries(track, anisotropy));

  // 6) Parallel Staggered Elevated Viaduct Segments (2 DCs: concrete + warm deck strip)
  root.add(buildParallelViaducts(track));

  // 7) Cross-Track Concrete Overpasses with Illuminated Blue Highway Signs (2 DCs)
  root.add(buildCrossTrackOverpasses(track, anisotropy));

  // 8) Glowing Outside Corner Chevrons (>>>) (2 DCs)
  root.add(buildCornerChevrons(track, anisotropy));

  // 9) Braking Distance Boards (<= 4 DCs)
  root.add(buildNightBrakeBoards(track.definition.brakeBoards, anisotropy));

  // 10) Tokyo Skyscraper Skyline (with Urban Canyon pass), Aviation Beacons & Neon Lightboxes (4 DCs)
  root.add(buildSkylineAndNeon(track, anisotropy));

  // 11) Sparse Night-Darkened Roadside Trees along arena-green & bayfront (async GLB, ~4 DCs)
  root.add(loadTokyoRoadsideTrees(track, anisotropy));

  return root;
}

export function updateTokyoEnvironmentMesh(group: THREE.Group, elapsedS: number): void {
  const searchlights = group.userData.tokyoSearchlights as THREE.Mesh[] | undefined;
  if (searchlights && searchlights.length > 0) {
    updateTokyoSearchlights(searchlights, elapsedS);
  }
}

export function disposeTokyoEnvironmentMesh(group: THREE.Group): void {
  // Cancel any in-flight async tree GLB callbacks before disposing GPU resources
  group.userData[TOKYO_TREES_DISPOSED_KEY] = true;
  group.traverse((obj) => {
    if (obj.name === 'tokyo-roadside-trees') {
      obj.userData[TOKYO_TREES_DISPOSED_KEY] = true;
    }
  });
  group.userData.tokyoSearchlights = undefined;

  disposeObjectSubtree(group);
}
