import * as THREE from 'three';
import { mergeGeometryParts, type GeometryPart } from './meshMergeUtils';

export interface TokyoLandmarkStats {
  landmarkTriangles: number;
  drawCalls: number;
}

export const TOKYO_SKYTREE_POS = { x: 215, z: 740 } as const;
export const TOKYO_BIG_SIGHT_POS = { x: -155, z: 710 } as const;
export const TOKYO_ARENA_POS = { x: 345, z: -445 } as const;

function countTriangles(geo: THREE.BufferGeometry): number {
  if (geo.index) return geo.index.count / 3;
  const pos = geo.getAttribute('position');
  return pos ? pos.count / 3 : 0;
}

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D | null] {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return [canvas, canvas.getContext('2d')];
}

function createBayWaterTexture(anisotropy: number): THREE.CanvasTexture {
  const size = 512;
  const [canvas, ctx] = makeCanvas(size, size);
  if (ctx) {
    ctx.fillStyle = '#071428';
    ctx.fillRect(0, 0, size, size);
    let seed = 5521;
    const rand = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    // Subtle horizontal ripples (wrap-safe: drawn within tile)
    for (let i = 0; i < 260; i++) {
      const y = rand() * size;
      const x = rand() * size;
      const len = 24 + rand() * 90;
      ctx.fillStyle = `rgba(90, 140, 210, ${0.03 + rand() * 0.05})`;
      ctx.fillRect(x, y, Math.min(len, size - x), 1 + (rand() < 0.2 ? 1 : 0));
    }
    // Faint gold / white coastal reflection bands
    for (let i = 0; i < 6; i++) {
      const y = 40 + i * 80 + rand() * 30;
      const grad = ctx.createLinearGradient(0, y - 10, 0, y + 10);
      const col = i % 3 === 0 ? '255, 255, 255' : '255, 196, 96';
      grad.addColorStop(0, `rgba(${col}, 0)`);
      grad.addColorStop(0.5, `rgba(${col}, 0.07)`);
      grad.addColorStop(1, `rgba(${col}, 0)`);
      ctx.fillStyle = grad;
      ctx.fillRect(0, y - 10, size, 20);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = anisotropy;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createSkytreeGlowTexture(anisotropy: number): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(32, 512);
  if (ctx) {
    // Canvas top = tower top (v = 1)
    const grad = ctx.createLinearGradient(0, 0, 0, 512);
    grad.addColorStop(0, '#b8e0ff');
    grad.addColorStop(0.5, '#7b52ff');
    grad.addColorStop(1, '#2a4eb8');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 32, 512);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = anisotropy;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createBeamFadeTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(128, 256);
  if (ctx) {
    // Canvas top = beam tip (transparent); bottom = base (bright)
    const grad = ctx.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0, 'rgba(255,255,255,0)');
    grad.addColorStop(0.55, 'rgba(255,255,255,0.45)');
    grad.addColorStop(1, 'rgba(255,255,255,1)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 256);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function buildSkytree(anisotropy: number, group: THREE.Group, tris: { n: number }): void {
  // Shaft: tapered 6-sided, 350m, glowing gradient (1 DC)
  const shaftGeo = new THREE.CylinderGeometry(3.4, 13, 350, 6, 1, true);
  shaftGeo.translate(0, 175, 0);
  const shaft = new THREE.Mesh(
    shaftGeo,
    new THREE.MeshBasicMaterial({
      map: createSkytreeGlowTexture(anisotropy),
      toneMapped: false,
      side: THREE.DoubleSide,
    }),
  );
  shaft.name = 'tokyo-skytree-shaft';
  shaft.position.set(TOKYO_SKYTREE_POS.x, 0, TOKYO_SKYTREE_POS.z);
  shaft.frustumCulled = false;
  tris.n += countTriangles(shaftGeo);
  group.add(shaft);

  // Decks, spire, beacon, island base: vertex-coloured unlit (1 DC)
  const deckGeoA = new THREE.CylinderGeometry(17, 15, 5, 12);
  const deckGeoB = new THREE.CylinderGeometry(11, 10, 4, 12);
  const spireGeo = new THREE.ConeGeometry(2.4, 52, 6, 1, true);
  const beaconGeo = new THREE.SphereGeometry(2.6, 8, 6);
  const baseGeo = new THREE.CylinderGeometry(46, 52, 4, 16);
  const parts: GeometryPart[] = [
    { geo: deckGeoA, matrix: new THREE.Matrix4().makeTranslation(0, 220, 0), color: 0xffd9a0 },
    { geo: deckGeoB, matrix: new THREE.Matrix4().makeTranslation(0, 285, 0), color: 0xbfe6ff },
    { geo: spireGeo, matrix: new THREE.Matrix4().makeTranslation(0, 350 + 26, 0), color: 0xe4f2ff },
    { geo: beaconGeo, matrix: new THREE.Matrix4().makeTranslation(0, 404, 0), color: 0xff2234 },
    { geo: baseGeo, matrix: new THREE.Matrix4().makeTranslation(0, -0.5, 0), color: 0x1b2230 },
  ];
  const mergedGeo = mergeGeometryParts(parts, true);
  for (const p of parts) p.geo.dispose();
  const decks = new THREE.Mesh(
    mergedGeo,
    new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }),
  );
  decks.name = 'tokyo-skytree-decks';
  decks.position.set(TOKYO_SKYTREE_POS.x, 0, TOKYO_SKYTREE_POS.z);
  decks.frustumCulled = false;
  tris.n += countTriangles(mergedGeo);
  group.add(decks);
}

function buildBigSight(group: THREE.Group, tris: { n: number }): void {
  const structParts: GeometryPart[] = [];
  const glowParts: GeometryPart[] = [];
  const m = new THREE.Matrix4();

  // Plinth rising from the bay
  structParts.push({ geo: new THREE.BoxGeometry(250, 12, 70), matrix: m.clone().makeTranslation(0, 2, 0) });

  const spacing = 56;
  for (let i = 0; i < 4; i++) {
    const x = (i - 1.5) * spacing;
    // Inverted square pyramid (apex down), square aligned with axes
    const cone = new THREE.ConeGeometry(30, 28, 4, 1);
    cone.rotateY(Math.PI / 4);
    cone.rotateX(Math.PI);
    structParts.push({ geo: cone, matrix: new THREE.Matrix4().makeTranslation(x, 38, 0) });
    // 4 support legs
    for (const [lx, lz] of [
      [-18, -18],
      [18, -18],
      [-18, 18],
      [18, 18],
    ] as const) {
      structParts.push({
        geo: new THREE.BoxGeometry(2.4, 30, 2.4),
        matrix: new THREE.Matrix4().makeTranslation(x + lx, 23, lz),
      });
    }
    // Warm base uplight panel on plinth top
    glowParts.push({
      geo: new THREE.PlaneGeometry(52, 4).rotateX(-Math.PI / 2),
      matrix: new THREE.Matrix4().makeTranslation(x, 8.3, 31),
    });
    glowParts.push({
      geo: new THREE.PlaneGeometry(52, 4).rotateX(-Math.PI / 2),
      matrix: new THREE.Matrix4().makeTranslation(x, 8.3, -31),
    });
  }
  // Glowing warm skirt along plinth front edge
  glowParts.push({
    geo: new THREE.PlaneGeometry(250, 3),
    matrix: new THREE.Matrix4().makeTranslation(0, 4, 35.2),
  });

  const structGeo = mergeGeometryParts(structParts, false);
  for (const p of structParts) p.geo.dispose();
  const glowGeo = mergeGeometryParts(glowParts, false);
  for (const p of glowParts) p.geo.dispose();

  const structure = new THREE.Mesh(
    structGeo,
    new THREE.MeshStandardMaterial({
      color: '#2a323f',
      roughness: 0.4,
      metalness: 0.7,
      emissive: new THREE.Color(0xff8e38),
      emissiveIntensity: 0.08,
    }),
  );
  structure.name = 'tokyo-bigsight-structure';
  const glow = new THREE.Mesh(
    glowGeo,
    new THREE.MeshBasicMaterial({ color: 0xff8e38, toneMapped: false, side: THREE.DoubleSide }),
  );
  glow.name = 'tokyo-bigsight-glow';
  for (const mesh of [structure, glow]) {
    mesh.position.set(TOKYO_BIG_SIGHT_POS.x, 0, TOKYO_BIG_SIGHT_POS.z);
    mesh.frustumCulled = false;
    group.add(mesh);
  }
  tris.n += countTriangles(structGeo) + countTriangles(glowGeo);
}

function buildArenaDome(group: THREE.Group, tris: { n: number }): void {
  const scale = new THREE.Matrix4().makeScale(1.25, 0.52, 0.92);
  const R = 56;
  const rimR = R * Math.sin(Math.PI * 0.42);
  const rimY = R * Math.cos(Math.PI * 0.42) * 0.52;
  const shellParts: GeometryPart[] = [
    { geo: new THREE.SphereGeometry(R, 20, 10, 0, Math.PI * 2, 0, Math.PI * 0.42), matrix: scale.clone() },
    {
      geo: new THREE.CylinderGeometry(rimR, rimR * 1.04, rimY + 1.0, 20, 1, true),
      matrix: new THREE.Matrix4().makeScale(1.25, 1, 0.92).setPosition(0, (rimY - 0.5) * 0.5, 0),
    },
  ];
  const shellGeo = mergeGeometryParts(shellParts, false);
  for (const p of shellParts) p.geo.dispose();

  const ringParts: GeometryPart[] = [];
  for (const theta of [Math.PI * 0.2, Math.PI * 0.34]) {
    const ring = new THREE.TorusGeometry(R * Math.sin(theta) * 1.012, 1.1, 4, 24);
    ring.rotateX(Math.PI / 2);
    ring.translate(0, R * Math.cos(theta) * 1.012, 0);
    ringParts.push({ geo: ring, matrix: new THREE.Matrix4().makeScale(1.25, 0.52, 0.92) });
  }
  const ringGeo = mergeGeometryParts(ringParts, false);
  for (const p of ringParts) p.geo.dispose();

  const shell = new THREE.Mesh(
    shellGeo,
    new THREE.MeshStandardMaterial({ color: '#232b38', roughness: 0.32, metalness: 0.82 }),
  );
  shell.name = 'tokyo-arena-shell';
  const rings = new THREE.Mesh(
    ringGeo,
    new THREE.MeshBasicMaterial({ color: 0x1be8ff, toneMapped: false }),
  );
  rings.name = 'tokyo-arena-neon';
  for (const mesh of [shell, rings]) {
    mesh.position.set(TOKYO_ARENA_POS.x, 0, TOKYO_ARENA_POS.z);
    mesh.frustumCulled = false;
    group.add(mesh);
  }
  tris.n += countTriangles(shellGeo) + countTriangles(ringGeo);
}

const SEARCHLIGHTS: ReadonlyArray<{ x: number; z: number; tiltX: number; tiltZ: number }> = [
  { x: 275, z: -395, tiltX: 0.24, tiltZ: -0.2 },
  { x: 385, z: -490, tiltX: -0.28, tiltZ: 0.16 },
  { x: -85, z: 675, tiltX: -0.22, tiltZ: -0.26 },
  { x: 155, z: 650, tiltX: 0.26, tiltZ: 0.18 },
];

function buildSearchlights(group: THREE.Group, tris: { n: number }, out: THREE.Mesh[]): void {
  const fade = createBeamFadeTexture();
  const mat = new THREE.MeshBasicMaterial({
    color: 0x3ba8ff,
    map: fade,
    transparent: true,
    opacity: 0.24,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  const geo = new THREE.CylinderGeometry(13, 0.9, 380, 8, 1, true);
  geo.translate(0, 190, 0);
  tris.n += countTriangles(geo) * SEARCHLIGHTS.length;
  SEARCHLIGHTS.forEach((s, i) => {
    const beam = new THREE.Mesh(geo, mat);
    beam.name = `tokyo-searchlight-${i}`;
    beam.position.set(s.x, 0, s.z);
    beam.rotation.set(s.tiltX, 0, s.tiltZ);
    beam.userData.baseTiltX = s.tiltX;
    beam.userData.baseTiltZ = s.tiltZ;
    beam.userData.phase = i * 1.9;
    beam.frustumCulled = false;
    beam.renderOrder = 5;
    group.add(beam);
    out.push(beam);
  });
}

export function buildTokyoBayAndLandmarks(anisotropy: number): {
  group: THREE.Group;
  searchlights: THREE.Mesh[];
  stats: TokyoLandmarkStats;
} {
  const group = new THREE.Group();
  group.name = 'tokyo-bay-landmarks';
  const searchlights: THREE.Mesh[] = [];
  const tris = { n: 0 };

  const waterTex = createBayWaterTexture(anisotropy);
  waterTex.repeat.set(5, 5);
  const waterGeo = new THREE.PlaneGeometry(2600, 2600);
  waterGeo.rotateX(-Math.PI / 2);
  const water = new THREE.Mesh(
    waterGeo,
    new THREE.MeshStandardMaterial({ map: waterTex, roughness: 0.24, metalness: 0.58 }),
  );
  water.name = 'tokyo-bay-water';
  water.position.set(0, 0, 0);
  water.frustumCulled = false;
  group.add(water);

  buildSkytree(anisotropy, group, tris);
  buildBigSight(group, tris);
  buildArenaDome(group, tris);
  buildSearchlights(group, tris, searchlights);

  return {
    group,
    searchlights,
    // water 1 + skytree 2 + big sight 2 + arena 2 + 4 beams
    stats: { landmarkTriangles: Math.round(tris.n), drawCalls: 11 },
  };
}

export function updateTokyoSearchlights(searchlights: readonly THREE.Mesh[], elapsedS: number): void {
  for (const beam of searchlights) {
    const ph = beam.userData.phase as number;
    beam.rotation.x = (beam.userData.baseTiltX as number) + Math.sin(elapsedS * 0.35 + ph) * 0.09;
    beam.rotation.z = (beam.userData.baseTiltZ as number) + Math.cos(elapsedS * 0.27 + ph * 1.3) * 0.09;
  }
}
