import * as THREE from 'three';
import type { BrakeBoardPose, TrackQuery } from '../contracts/index';
import { isTouchDevice } from '../input/index';
import { mergeGeometryParts } from './meshMergeUtils';
import { computeOpenAirSpans, isSInTunnelZones } from './tokyoTrackBuilder';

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
    // Classic Japanese Metropolitan Expressway Green (#006B46)
    ctx.fillStyle = '#006B46';
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = '#f2f6fa';
    ctx.lineWidth = 10;
    ctx.strokeRect(8, 8, w - 16, h - 16);

    // Route shield badge (left)
    ctx.fillStyle = '#16324f';
    ctx.fillRect(30, 32, 92, 76);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 4;
    ctx.strokeRect(30, 32, 92, 76);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 46px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(spec.route, 76, 72);

    // Japanese destination + English subtitle
    ctx.textAlign = 'left';
    ctx.font = 'bold 64px sans-serif';
    ctx.fillText(spec.jp, 148, 76);
    ctx.font = 'bold 34px sans-serif';
    ctx.fillStyle = '#e4eef6';
    ctx.fillText(spec.en, 150, 134);

    // 3 downward lane arrows along bottom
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
      '#ffe5a8', // warm office yellow
      '#fff4dc', // warm white
      '#d8f0ff', // cool white
      '#8cd8ff', // icy cyan-blue
    ];

    for (let r = 1; r < rows - 1; r++) {
      // Dark mechanical / structural floor every 11 stories
      if (r % 11 === 0) {
        aCtx.fillStyle = '#090c14';
        aCtx.fillRect(0, r * rowH, w, rowH);
        continue;
      }

      const floorLitChance = 0.22 + rand() * 0.56;
      const floorTint = palette[Math.floor(rand() * palette.length)];
      let officeRun = 0;
      let runLit = false;

      for (let c = 0; c < cols; c++) {
        if (officeRun <= 0) {
          officeRun = 2 + Math.floor(rand() * 4);
          runLit = rand() < floorLitChance;
        }
        officeRun--;

        const wx = c * colW + 4;
        const wy = r * rowH + 4;
        const ww = colW - 8;
        const wh = rowH - 8;

        aCtx.fillStyle = '#182132';
        aCtx.fillRect(wx, wy, ww, wh);

        if (runLit && rand() < 0.88) {
          const dim = 0.55 + rand() * 0.45;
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

function buildViaductTPiers(track: TrackQuery, anisotropy: number): THREE.InstancedMesh {
  const total = track.definition.totalLength;
  const dummy = new THREE.Object3D();
  const matrices: THREE.Matrix4[] = [];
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
  return inst;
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

  // Pick 5 well-spaced straight/low-curvature spots outside tunnels and clear of s = 0 start gantry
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
      if (isSInTunnelZones(s, tunnelZones, total, 18)) continue;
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

  if (gantryS.length === 0) return group;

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
  const trussInst = new THREE.InstancedMesh(trussGeo, trussMat, gantryS.length);
  trussInst.name = 'tokyo-gantry-trusses';
  trussInst.castShadow = false;
  trussInst.receiveShadow = false;
  trussInst.frustumCulled = false;

  const dummy = new THREE.Object3D();
  const bySignType = new Map<number, THREE.Matrix4[]>();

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
  trussInst.instanceMatrix.needsUpdate = true;
  group.add(trussInst);

  // Double-sided green expressway destination panels (<= 4 InstancedMeshes total)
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
      emissiveIntensity: 0.55,
      roughness: 0.36,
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
    if (isSInTunnelZones(s, tunnelZones, total, 2.0)) continue;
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

  const tryPlaceBuilding = (
    cx: number,
    cz: number,
    width: number,
    depth: number,
    height: number,
    yaw: number,
  ): boolean => {
    const r = Math.hypot(width * 0.5, depth * 0.5);
    let minDist = Infinity;
    let nearestIdx = 0;

    for (let i = 0; i < sampleCount; i++) {
      const dist = Math.hypot(cx - trackX[i], cz - trackZ[i]);
      if (dist <= trackHalfW[i] + 16.0 + r) {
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

  // Pass 1: Foreground expressway corridor towers (26..58m off centerline)
  for (let attempt = 0; attempt < 380 && placed.length < 105; attempt++) {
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
  for (let attempt = 0; attempt < 900 && placed.length < 235; attempt++) {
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
      dummy.position.set(b.cx, 0, b.cz);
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

export function buildTokyoEnvironmentMesh(track: TrackQuery): THREE.Group {
  const root = new THREE.Group();
  root.name = 'tokyo-environment-root';

  const anisotropy = isTouchDevice() ? 4 : 8;

  // Compute track world bounds for dark urban ground plane (y = 0)
  const total = track.definition.totalLength;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  const boundProbes = 120;
  for (let i = 0; i < boundProbes; i++) {
    const c = track.sampleCenterline((i / boundProbes) * total);
    if (c.position.x < minX) minX = c.position.x;
    if (c.position.x > maxX) maxX = c.position.x;
    if (c.position.z < minZ) minZ = c.position.z;
    if (c.position.z > maxZ) maxZ = c.position.z;
  }
  const cx = (minX + maxX) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const groundSize = Math.max(maxX - minX, maxZ - minZ) + 1800;

  // 1) Dark Urban Ground Plane (y = 0) (1 DC)
  const groundTex = createUrbanGroundTexture(anisotropy);
  const tiles = Math.max(8, Math.round(groundSize / 120));
  groundTex.repeat.set(tiles, tiles);
  const groundGeo = new THREE.PlaneGeometry(groundSize, groundSize);
  groundGeo.rotateX(-Math.PI / 2);
  const groundMat = new THREE.MeshStandardMaterial({
    map: groundTex,
    roughness: 0.92,
    metalness: 0.05,
  });
  const groundMesh = new THREE.Mesh(groundGeo, groundMat);
  groundMesh.name = 'tokyo-urban-ground';
  groundMesh.position.set(cx, 0, cz);
  groundMesh.castShadow = false;
  groundMesh.receiveShadow = false;
  root.add(groundMesh);

  // 2) Concrete Viaduct T-Piers (1 DC)
  root.add(buildViaductTPiers(track, anisotropy));

  // 3-4) Curved Cantilever Highway Streetlamps (2 DCs: poles + emissive heads)
  root.add(buildCantileverStreetlamps(track));

  // 5-9) Classic Dark-Green Japanese Overhead Highway Gantries (<= 5 DCs)
  root.add(buildHighwayGantries(track, anisotropy));

  // 10-11) Glowing Outside Corner Chevrons (>>>) (2 DCs)
  root.add(buildCornerChevrons(track, anisotropy));

  // 12-15) Braking Distance Boards (<= 4 DCs)
  root.add(buildNightBrakeBoards(track.definition.brakeBoards, anisotropy));

  // 16-19) Tokyo Skyscraper Skyline, Aviation Beacons & Neon Lightboxes (4 DCs)
  root.add(buildSkylineAndNeon(track, anisotropy));

  return root;
}

export function disposeTokyoEnvironmentMesh(group: THREE.Group): void {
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
