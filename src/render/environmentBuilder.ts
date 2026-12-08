import * as THREE from 'three';
import { wrapArcLength } from '../contracts/math';
import type { TrackQuery } from '../contracts/index';
import { batchGroupByMaterial } from './meshMergeUtils';

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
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
}

function createRollerShutterTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const w = 128;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#2a323d';
  ctx.fillRect(0, 0, w, h);

  // Horizontal ribbed shutter slats
  for (let y = 0; y < h; y += 8) {
    ctx.fillStyle = '#38424f';
    ctx.fillRect(0, y, w, 4);
    ctx.fillStyle = '#1b2028';
    ctx.fillRect(0, y + 6, w, 2);
  }
  // Vertical side guide tracks
  ctx.fillStyle = '#14181f';
  ctx.fillRect(0, 0, 5, h);
  ctx.fillRect(w - 5, 0, 5, h);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createArchitecturePalette(): Palette {
  const shutterTex = createRollerShutterTexture();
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
      color: '#1b3b5c',
      roughness: 0.12,
      metalness: 0.82,
      envMapIntensity: 1.45,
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
      roughness: 0.52,
      metalness: 0.48,
    }),
    darkRecess: new THREE.MeshStandardMaterial({
      color: '#12161d',
      roughness: 0.88,
      metalness: 0.12,
    }),
  };
}

/**
 * Build the pit building with recessed roller-shutter garage bays & VIP glass hospitality floor.
 */
function buildPitBuilding(palette: Palette, bayCount: number, bayWidth: number, depth: number): THREE.Group {
  const group = new THREE.Group();
  const totalWidth = bayCount * bayWidth;
  const frontZ = depth * 0.5;
  const bodyHeight = 7.4;

  // Rear structural core recessed behind front garage bay alcoves
  const rearCore = new THREE.Mesh(
    new THREE.BoxGeometry(totalWidth, bodyHeight, depth - 1.5),
    palette.white,
  );
  rearCore.position.set(0, bodyHeight * 0.5, -0.75);
  group.add(rearCore);

  // Mid-floor slab & navy architectural fascia band
  const midSlab = new THREE.Mesh(
    new THREE.BoxGeometry(totalWidth + 0.5, 0.52, depth + 1.4),
    palette.navy,
  );
  midSlab.position.set(0, 3.72, 0.45);
  group.add(midSlab);

  // VIP hospitality balcony glass balustrade along upper floor terrace
  const balconyRail = new THREE.Mesh(
    new THREE.BoxGeometry(totalWidth + 0.4, 0.95, 0.08),
    palette.balustradeGlass,
  );
  balconyRail.position.set(0, 4.45, frontZ + 1.08);
  group.add(balconyRail);

  // Upper floor VIP hospitality overhang roof & steel fascia
  const roofParapet = new THREE.Mesh(
    new THREE.BoxGeometry(totalWidth + 0.6, 0.44, depth + 0.8),
    palette.navy,
  );
  roofParapet.position.set(0, bodyHeight + 0.22, 0.15);
  group.add(roofParapet);

  const roofCap = new THREE.Mesh(
    new THREE.BoxGeometry(totalWidth + 0.68, 0.16, depth + 0.88),
    palette.white,
  );
  roofCap.position.set(0, bodyHeight + 0.52, 0.15);
  group.add(roofCap);

  // Pit apron front canopy extending over garage entrance
  const canopy = new THREE.Mesh(
    new THREE.BoxGeometry(totalWidth + 0.4, 0.16, 2.3),
    palette.white,
  );
  canopy.position.set(0, 3.48, frontZ + 0.9);
  group.add(canopy);

  // Structural columns & recessed bay divider walls
  const columnGeo = new THREE.BoxGeometry(0.48, bodyHeight, 1.35);
  const bayAlcoveBackGeo = new THREE.BoxGeometry(bayWidth - 1.0, 3.25, 0.16);
  const shutterGeo = new THREE.BoxGeometry(bayWidth - 1.5, 2.75, 0.12);
  const baySignGeo = new THREE.BoxGeometry(bayWidth - 1.3, 0.34, 0.14);
  const vipWindowGeo = new THREE.BoxGeometry(bayWidth - 0.85, 2.55, 0.18);
  const mullionGeo = new THREE.BoxGeometry(0.14, 2.65, 0.26);

  for (let i = 0; i <= bayCount; i++) {
    const x = -totalWidth * 0.5 + i * bayWidth;
    const col = new THREE.Mesh(columnGeo, palette.navy);
    col.position.set(x, bodyHeight * 0.5, frontZ - 0.45);
    group.add(col);
  }

  for (let i = 0; i < bayCount; i++) {
    const cx = -totalWidth * 0.5 + (i + 0.5) * bayWidth;

    // Dark recessed garage bay alcove + ribbed roller-shutter door (partially raised on alternating bays)
    const recessBack = new THREE.Mesh(bayAlcoveBackGeo, palette.darkRecess);
    recessBack.position.set(cx, 1.62, frontZ - 0.72);
    group.add(recessBack);

    const raised = i % 3 === 1;
    const shutter = new THREE.Mesh(shutterGeo, palette.shutter);
    shutter.position.set(cx, raised ? 2.45 : 1.4, frontZ - 0.48);
    shutter.scale.y = raised ? 0.42 : 1.0;
    group.add(shutter);

    // Bay fascia header panel above garage entrance
    const header = new THREE.Mesh(baySignGeo, palette.white);
    header.position.set(cx, 3.25, frontZ + 0.08);
    group.add(header);

    // Second-story VIP hospitality floor-to-ceiling glazing & steel mullions
    const win = new THREE.Mesh(vipWindowGeo, palette.glass);
    win.position.set(cx, 5.45, frontZ - 0.15);
    group.add(win);

    for (const mx of [-bayWidth * 0.2, bayWidth * 0.2]) {
      const mullion = new THREE.Mesh(mullionGeo, palette.steel);
      mullion.position.set(cx + mx, 5.45, frontZ - 0.12);
      group.add(mullion);
    }
  }

  // Rooftop hospitality HVAC/technical equipment housings
  const hvacGeo = new THREE.BoxGeometry(2.6, 0.85, 2.1);
  for (let i = 0; i < 4; i++) {
    const hx = -totalWidth * 0.34 + i * (totalWidth * 0.22);
    const hvac = new THREE.Mesh(hvacGeo, palette.concrete);
    hvac.position.set(hx, bodyHeight + 1.0, -0.4);
    group.add(hvac);
  }

  batchGroupByMaterial(group, false, false);
  return group;
}

/**
 * Build the Race Control Tower overlooking Start/Finish, facing local +Z.
 */
function buildRaceControlTower(palette: Palette): THREE.Group {
  const group = new THREE.Group();

  const shaft = new THREE.Mesh(new THREE.BoxGeometry(6.4, 14.2, 6.4), palette.white);
  shaft.position.set(0, 7.1, 0);
  group.add(shaft);

  // Exoskeletal steel corner columns
  const ribGeo = new THREE.BoxGeometry(0.46, 14.4, 0.46);
  for (const sx of [-3.1, 3.1]) {
    for (const sz of [-3.1, 3.1]) {
      const rib = new THREE.Mesh(ribGeo, palette.steel);
      rib.position.set(sx, 7.2, sz);
      group.add(rib);
    }
  }

  // Mid steward observation deck + main upper race-control deck
  for (const deck of [
    { y: 7.4, w: 8.2, d: 7.4, h: 2.1 },
    { y: 11.2, w: 9.8, d: 8.6, h: 2.65 },
  ]) {
    const deckBase = new THREE.Mesh(new THREE.BoxGeometry(deck.w, 0.44, deck.d), palette.navy);
    deckBase.position.set(0, deck.y, 0.5);
    group.add(deckBase);

    const deckGlass = new THREE.Mesh(
      new THREE.BoxGeometry(deck.w - 0.5, deck.h, deck.d - 0.5),
      palette.glass,
    );
    deckGlass.position.set(0, deck.y + 0.22 + deck.h * 0.5, 0.5);
    group.add(deckGlass);

    const deckRoof = new THREE.Mesh(
      new THREE.BoxGeometry(deck.w + 0.6, 0.34, deck.d + 0.6),
      palette.white,
    );
    deckRoof.position.set(0, deck.y + 0.39 + deck.h, 0.6);
    group.add(deckRoof);
  }

  // Communications mast & aviation beacon
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.16, 5.2, 8), palette.steel);
  mast.position.set(0, 16.9, 0.2);
  group.add(mast);

  const beaconMat = new THREE.MeshStandardMaterial({
    color: '#ff2b2b',
    emissive: '#ff2b2b',
    emissiveIntensity: 2.2,
  });
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 8), beaconMat);
  beacon.position.set(0, 19.6, 0.2);
  group.add(beacon);

  batchGroupByMaterial(group, false, false);
  return group;
}

/**
 * Build a pit wall segment with timing stand canopies & safety glass facing local +Z.
 */
function buildPitWall(palette: Palette, length: number): THREE.Group {
  const group = new THREE.Group();

  const wall = new THREE.Mesh(new THREE.BoxGeometry(length, 1.02, 0.58), palette.white);
  wall.position.set(0, 0.51, 0);
  group.add(wall);

  const cap = new THREE.Mesh(new THREE.BoxGeometry(length + 0.1, 0.18, 0.66), palette.navy);
  cap.position.set(0, 1.09, 0);
  group.add(cap);

  // Safety glazing barrier atop pit wall
  const glassWall = new THREE.Mesh(
    new THREE.BoxGeometry(length - 0.4, 1.1, 0.06),
    palette.balustradeGlass,
  );
  glassWall.position.set(0, 1.72, 0.15);
  group.add(glassWall);

  // 4 race-engineer timing stands with telemetry screens
  const standCount = 4;
  const postGeo = new THREE.BoxGeometry(0.11, 1.85, 0.11);
  const monitorGeo = new THREE.BoxGeometry(0.9, 0.48, 0.08);
  const monitorMat = new THREE.MeshStandardMaterial({
    color: '#0e1b2a',
    emissive: '#1e5080',
    emissiveIntensity: 0.45,
    roughness: 0.25,
  });

  for (let i = 0; i < standCount; i++) {
    const sx = ((i + 0.5) / standCount - 0.5) * (length * 0.82);
    const base = new THREE.Mesh(new THREE.BoxGeometry(4.0, 1.38, 1.35), palette.navy);
    base.position.set(sx, 0.69, -0.78);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.14, 2.0), palette.white);
    roof.position.set(sx, 2.55, -0.68);
    for (const px of [-1.9, 1.9]) {
      const post = new THREE.Mesh(postGeo, palette.steel);
      post.position.set(sx + px, 1.62, -1.35);
      group.add(post);
    }
    for (const mx of [-0.9, 0.9]) {
      const mon = new THREE.Mesh(monitorGeo, monitorMat);
      mon.position.set(sx + mx, 1.68, -0.45);
      group.add(mon);
    }
    group.add(base, roof);
  }

  batchGroupByMaterial(group, false, false);
  return group;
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
 * Build a multi-tier stepped grandstand with steel roof trusswork and collect spectator positions.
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
    new THREE.BoxGeometry(length - 0.8, 0.8, 0.06),
    palette.balustradeGlass,
  );
  frontGlass.position.set(0, 1.65, frontZ - 0.22);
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
    const seatSpacing = 0.85;
    const seatSpan = length - 2.4;
    const seatCount = Math.floor(seatSpan / seatSpacing);
    for (let sIdx = 0; sIdx < seatCount; sIdx++) {
      const lx = -seatSpan * 0.5 + (sIdx + 0.5) * seatSpacing;
      // Leave aisle gaps
      if (Math.abs((lx + 28) % 14) < 1.1) continue;
      if (rand() > 0.84) continue;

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

  // Side cheek walls & rear perforated cladding wall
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

  // Rear structural steel columns & cantilevered roof truss framework
  const trussCount = Math.max(5, Math.floor(length / 10));
  const colGeo = new THREE.BoxGeometry(0.38, height * 1.02, 0.38);
  const rafterGeo = new THREE.BoxGeometry(0.24, 0.32, depth + 2.5);
  const lowerChordGeo = new THREE.BoxGeometry(0.18, 0.18, depth + 2.2);
  const strutGeo = new THREE.BoxGeometry(0.14, 1.35, 0.14);

  const canopy = new THREE.Group();
  canopy.position.set(0, height * 0.96, 0.55);
  canopy.rotation.x = 0.085;

  const roofDeck = new THREE.Mesh(
    new THREE.BoxGeometry(length + 1.4, 0.24, depth + 2.5),
    palette.white,
  );
  roofDeck.position.y = 0.42;
  canopy.add(roofDeck);

  const fascia = new THREE.Mesh(
    new THREE.BoxGeometry(length + 1.44, 0.44, 0.34),
    palette.navy,
  );
  fascia.position.set(0, 0.26, (depth + 2.5) * 0.5 - 0.17);
  canopy.add(fascia);

  // Longitudinal steel purlins under canopy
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
    col.position.set(x, height * 0.51, backZ + 0.42);
    group.add(col);

    // Exposed steel roof truss rafter + bottom chord + web struts under canopy
    const rafter = new THREE.Mesh(rafterGeo, palette.steel);
    rafter.position.set(x, 0.18, 0);
    canopy.add(rafter);

    const chord = new THREE.Mesh(lowerChordGeo, palette.steel);
    chord.position.set(x, -0.52, -0.35);
    chord.rotation.x = -0.05;
    canopy.add(chord);

    for (const sz of [-depth * 0.3, 0, depth * 0.25]) {
      const strut = new THREE.Mesh(strutGeo, palette.steel);
      strut.position.set(x, -0.18, sz);
      strut.rotation.x = 0.42;
      canopy.add(strut);
    }
  }

  group.add(canopy);
  batchGroupByMaterial(group, false, false);
  return group;
}

function buildSpectatorPool(spectators: readonly SpectatorEntry[]): THREE.Group {
  const group = new THREE.Group();
  if (spectators.length === 0) return group;

  const torsoGeo = new THREE.BoxGeometry(0.42, 0.52, 0.24);
  const headGeo = new THREE.SphereGeometry(0.14, 6, 5);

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

function createSponsorAdTextures(): THREE.CanvasTexture[] {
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
  for (let brand = 0; brand < 4; brand++) {
    const list = byBrand[brand];
    if (list.length === 0) continue;
    const faceMat = new THREE.MeshStandardMaterial({
      map: brandTextures[brand],
      roughness: 0.42,
      metalness: 0.08,
    });
    const inst = new THREE.InstancedMesh(faceGeo, faceMat, list.length);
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
        y: c.position.y,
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
    dummy.position.set(f.x, f.y + 3.1, f.z);
    dummy.rotation.set(0, f.yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    polesMesh.setMatrixAt(i, dummy.matrix);

    const cos = Math.cos(f.yaw);
    const sin = Math.sin(f.yaw);
    dummy.position.set(f.x + cos * 0.78, f.y + 5.6, f.z - sin * 0.78);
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

    towers.push({ x: wx, y: c.position.y, z: wz, yaw });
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
    dummy.position.set(t.x, t.y + 12.0, t.z);
    dummy.rotation.set(0, t.yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    mastsMesh.setMatrixAt(i, dummy.matrix);

    const sin = Math.sin(t.yaw);
    const cos = Math.cos(t.yaw);
    dummy.position.set(t.x + sin * 0.6, t.y + 23.6, t.z + cos * 0.6);
    dummy.rotation.set(0.32, t.yaw, 0);
    dummy.updateMatrix();
    headsMesh.setMatrixAt(i, dummy.matrix);

    dummy.position.set(t.x + sin * 0.92, t.y + 23.5, t.z + cos * 0.92);
    dummy.updateMatrix();
    ledsMesh.setMatrixAt(i, dummy.matrix);
  }

  mastsMesh.instanceMatrix.needsUpdate = true;
  headsMesh.instanceMatrix.needsUpdate = true;
  ledsMesh.instanceMatrix.needsUpdate = true;
  group.add(mastsMesh, headsMesh, ledsMesh);
  return group;
}

function placeTracksideStructure(
  root: THREE.Group,
  track: TrackQuery,
  obstacles: ObstacleRect[],
  s: number,
  sideSign: 1 | -1,
  offsetOutsideBarrier: number,
  halfW: number,
  halfD: number,
  clearance: number,
  buildFn: (cx: number, cy: number, cz: number, yaw: number) => THREE.Group,
): boolean {
  const total = track.definition.totalLength;
  const barrierOffset = track.definition.barrierOffset ?? 8;
  const c = track.sampleCenterline(wrapArcLength(s, total));

  const d = sideSign * (c.halfWidth + barrierOffset + offsetOutsideBarrier);
  const cx = c.position.x + c.right.x * d;
  const cz = c.position.z + c.right.z * d;

  const inwardX = -sideSign * c.right.x;
  const inwardZ = -sideSign * c.right.z;
  const yaw = Math.atan2(inwardX, inwardZ);

  if (!canPlaceRect(track, cx, cz, yaw, halfW, halfD, barrierOffset, clearance)) {
    return false;
  }

  const struct = buildFn(cx, c.position.y, cz, yaw);
  struct.position.set(cx, c.position.y, cz);
  struct.rotation.y = yaw;
  root.add(struct);
  obstacles.push(makeObstacle(cx, cz, yaw, halfW, halfD));
  return true;
}

function buildMultiSpeciesFoliage(
  track: TrackQuery,
  obstacles: readonly ObstacleRect[],
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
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
    species: 0 | 1 | 2; // 0: pine conifer, 1: broadleaf oak, 2: slender cypress + bush
  }

  const trees: FoliageInstance[] = [];
  const targetCount = 300;
  const maxAttempts = 4200;
  const minTreeDistSq = 4.2 * 4.2;

  const spanX = maxX - minX + 380;
  const spanZ = maxZ - minZ + 380;
  const originX = minX - 190;
  const originZ = minZ - 190;

  for (let attempt = 0; attempt < maxAttempts && trees.length < targetCount; attempt++) {
    let x: number;
    let z: number;

    if (attempt % 2 === 0) {
      const s = rand() * total;
      const c = track.sampleCenterline(s);
      const side = rand() < 0.5 ? -1 : 1;
      const dist = c.halfWidth + barrierOffset + 10 + rand() * 125;
      const d = side * dist;
      x = c.position.x + c.right.x * d + (rand() - 0.5) * 16;
      z = c.position.z + c.right.z * d + (rand() - 0.5) * 16;
    } else {
      x = originX + rand() * spanX;
      z = originZ + rand() * spanZ;
    }

    const { s, d } = track.worldToFrenet({ x, y: 0, z });
    const c = track.sampleCenterline(s);
    if (Math.abs(d) <= Math.max(barrierOffset + 8, c.halfWidth + barrierOffset + 8)) {
      continue;
    }

    let hitsObstacle = false;
    for (let i = 0; i < obstacles.length; i++) {
      if (isPointNearObstacle(x, z, obstacles[i], 4.2)) {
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
    const species: 0 | 1 | 2 = rSpecies < 0.44 ? 0 : rSpecies < 0.80 ? 1 : 2;
    trees.push({
      x,
      y: c.position.y,
      z,
      scale: 0.72 + rand() * 0.72,
      heightScale: 0.84 + rand() * 0.42,
      rotY: rand() * Math.PI * 2,
      colorIdx: Math.floor(rand() * 6),
      species,
    });
  }

  if (trees.length === 0) return group;

  const pines = trees.filter((t) => t.species === 0);
  const oaks = trees.filter((t) => t.species === 1);
  const cypresses = trees.filter((t) => t.species === 2);

  const trunkGeo = new THREE.CylinderGeometry(0.20, 0.34, 2.3, 6);
  const trunkMat = new THREE.MeshStandardMaterial({
    color: '#4c382a',
    roughness: 0.92,
    metalness: 0.0,
  });
  const foliageMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    roughness: 0.86,
    metalness: 0.0,
    flatShading: true,
  });

  const greenShades = [
    new THREE.Color('#285230'),
    new THREE.Color('#34683b'),
    new THREE.Color('#204227'),
    new THREE.Color('#3f7239'),
    new THREE.Color('#4a743b'),
    new THREE.Color('#2c5838'),
  ];

  const trunkMesh = new THREE.InstancedMesh(trunkGeo, trunkMat, trees.length);
  trunkMesh.castShadow = false;
  trunkMesh.receiveShadow = false;

  const dummy = new THREE.Object3D();
  for (let i = 0; i < trees.length; i++) {
    const t = trees[i];
    dummy.position.set(t.x, t.y + 1.15 * t.scale * t.heightScale, t.z);
    dummy.rotation.set(0, t.rotY, 0);
    dummy.scale.set(t.scale, t.scale * t.heightScale, t.scale);
    dummy.updateMatrix();
    trunkMesh.setMatrixAt(i, dummy.matrix);
  }
  trunkMesh.instanceMatrix.needsUpdate = true;
  group.add(trunkMesh);

  // Species 0: 3-tier layered Pine conifers
  if (pines.length > 0) {
    const tier1Geo = new THREE.ConeGeometry(1.95, 3.6, 7);
    const tier2Geo = new THREE.ConeGeometry(1.45, 3.0, 7);
    const tier3Geo = new THREE.ConeGeometry(0.95, 2.3, 7);
    const m1 = new THREE.InstancedMesh(tier1Geo, foliageMat, pines.length);
    const m2 = new THREE.InstancedMesh(tier2Geo, foliageMat, pines.length);
    const m3 = new THREE.InstancedMesh(tier3Geo, foliageMat, pines.length);
    for (const m of [m1, m2, m3]) {
      m.castShadow = false;
      m.receiveShadow = false;
    }
    for (let i = 0; i < pines.length; i++) {
      const t = pines[i];
      const shade = greenShades[t.colorIdx];
      const hs = t.scale * t.heightScale;
      dummy.scale.set(t.scale, hs, t.scale);

      dummy.position.set(t.x, t.y + 3.4 * hs, t.z);
      dummy.rotation.set(0, t.rotY, 0);
      dummy.updateMatrix();
      m1.setMatrixAt(i, dummy.matrix);
      m1.setColorAt(i, shade);

      dummy.position.set(t.x, t.y + 5.1 * hs, t.z);
      dummy.rotation.set(0, t.rotY + 0.45, 0);
      dummy.updateMatrix();
      m2.setMatrixAt(i, dummy.matrix);
      m2.setColorAt(i, shade);

      dummy.position.set(t.x, t.y + 6.5 * hs, t.z);
      dummy.rotation.set(0, t.rotY + 0.9, 0);
      dummy.updateMatrix();
      m3.setMatrixAt(i, dummy.matrix);
      m3.setColorAt(i, shade);
    }
    for (const m of [m1, m2, m3]) {
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
    group.add(m1, m2, m3);
  }

  // Species 1: Broadleaf deciduous trees (multi-lobed billowing canopies)
  if (oaks.length > 0) {
    const crownGeo = new THREE.IcosahedronGeometry(1.75, 1);
    const oakCrowns = new THREE.InstancedMesh(crownGeo, foliageMat, oaks.length * 2);
    oakCrowns.castShadow = false;
    oakCrowns.receiveShadow = false;

    for (let i = 0; i < oaks.length; i++) {
      const t = oaks[i];
      const shade = greenShades[(t.colorIdx + 2) % greenShades.length];
      const hs = t.scale * t.heightScale;

      dummy.position.set(t.x, t.y + 3.8 * hs, t.z);
      dummy.rotation.set(0.1, t.rotY, 0);
      dummy.scale.set(t.scale * 1.15, hs * 0.92, t.scale * 1.05);
      dummy.updateMatrix();
      oakCrowns.setMatrixAt(i * 2, dummy.matrix);
      oakCrowns.setColorAt(i * 2, shade);

      dummy.position.set(
        t.x + Math.cos(t.rotY) * 0.9 * t.scale,
        t.y + 4.3 * hs,
        t.z + Math.sin(t.rotY) * 0.9 * t.scale,
      );
      dummy.rotation.set(0, t.rotY + 1.1, 0.15);
      dummy.scale.set(t.scale * 0.85, hs * 0.78, t.scale * 0.85);
      dummy.updateMatrix();
      oakCrowns.setMatrixAt(i * 2 + 1, dummy.matrix);
      oakCrowns.setColorAt(i * 2 + 1, shade);
    }
    oakCrowns.instanceMatrix.needsUpdate = true;
    if (oakCrowns.instanceColor) oakCrowns.instanceColor.needsUpdate = true;
    group.add(oakCrowns);
  }

  // Species 2: Slender cypress spires + low undergrowth shrub clusters
  if (cypresses.length > 0) {
    const cypressGeo = new THREE.ConeGeometry(0.85, 6.2, 7);
    const shrubGeo = new THREE.IcosahedronGeometry(1.15, 0);
    const cypressMesh = new THREE.InstancedMesh(cypressGeo, foliageMat, cypresses.length);
    const shrubMesh = new THREE.InstancedMesh(shrubGeo, foliageMat, cypresses.length);
    cypressMesh.castShadow = false;
    cypressMesh.receiveShadow = false;
    shrubMesh.castShadow = false;
    shrubMesh.receiveShadow = false;

    for (let i = 0; i < cypresses.length; i++) {
      const t = cypresses[i];
      const shade = greenShades[t.colorIdx];
      const hs = t.scale * t.heightScale;

      dummy.position.set(t.x, t.y + 3.6 * hs, t.z);
      dummy.rotation.set(0, t.rotY, 0);
      dummy.scale.set(t.scale, hs, t.scale);
      dummy.updateMatrix();
      cypressMesh.setMatrixAt(i, dummy.matrix);
      cypressMesh.setColorAt(i, shade);

      dummy.position.set(
        t.x + Math.cos(t.rotY) * 1.4,
        t.y + 0.65 * t.scale,
        t.z + Math.sin(t.rotY) * 1.4,
      );
      dummy.scale.set(t.scale * 1.1, t.scale * 0.65, t.scale * 0.95);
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

function buildHorizonHillsRing(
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
): THREE.Mesh {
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
      (amp2 * 0.55) * Math.sin(theta * 13 + phase * 2.1);
    const crestR = innerRadius + (outerRadius - innerRadius) * (0.45 + 0.12 * Math.sin(theta * 5 + phase));

    positions.push(centerX + cos * innerRadius, -0.5, centerZ + sin * innerRadius);
    colors.push(baseColor.r, baseColor.g, baseColor.b);

    positions.push(centerX + cos * crestR, ridgeH, centerZ + sin * crestR);
    const t = Math.min(1, Math.max(0, (ridgeH - baseHeight * 0.4) / (baseHeight + amp1 + amp2)));
    tmpColor.copy(baseColor).lerp(peakColor, t);
    colors.push(tmpColor.r, tmpColor.g, tmpColor.b);

    positions.push(centerX + cos * outerRadius, -0.5, centerZ + sin * outerRadius);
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

  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.98,
    metalness: 0.0,
    flatShading: true,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  return mesh;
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

  // Compute track bounds and center for multi-ridge horizon hills & tree scatter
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

  // Determine open side along main straight for pit complex (-1 outside loop preferred)
  const startSample = track.sampleCenterline(0);
  let pitSide: 1 | -1 = -1;
  const testD = pitSide * (startSample.halfWidth + barrierOffset + 14.5);
  const testX = startSample.position.x + startSample.right.x * testD;
  const testZ = startSample.position.z + startSample.right.z * testD;
  const testYaw = Math.atan2(-pitSide * startSample.right.x, -pitSide * startSample.right.z);
  if (!canPlaceRect(track, testX, testZ, testYaw, 48, 6.5, barrierOffset, 3.5)) {
    pitSide = 1;
  }

  // 1. Pit wall, Pit building & garages (with VIP glass hospitality floor), Race-control tower
  placeTracksideStructure(
    root,
    track,
    obstacles,
    8,
    pitSide,
    2.4,
    38,
    1.1,
    1.2,
    () => buildPitWall(palette, 76),
  );

  placeTracksideStructure(
    root,
    track,
    obstacles,
    -10,
    pitSide,
    15.0,
    52,
    7.0,
    4.0,
    () => buildPitBuilding(palette, 9, 11.5, 12.5),
  );

  placeTracksideStructure(
    root,
    track,
    obstacles,
    49,
    pitSide,
    14.0,
    5.4,
    4.8,
    4.0,
    () => buildRaceControlTower(palette),
  );

  // 2. Multi-tier stepped grandstands with roof truss steelwork & instanced spectator rows
  const oppSide: 1 | -1 = pitSide === -1 ? 1 : -1;
  placeTracksideStructure(
    root,
    track,
    obstacles,
    10,
    oppSide,
    13.5,
    36,
    7.2,
    4.0,
    (cx, cy, cz, yaw) => buildGrandstand(palette, 72, 13.5, 11.0, cx, cy, cz, yaw, spectators, crowdRand),
  );

  let t1PeakS = total * 0.22;
  let t1MaxCurv = 0;
  let t1Sign: 1 | -1 = -1;
  const searchSteps = 60;
  for (let i = 0; i <= searchSteps; i++) {
    const s = total * (0.12 + (0.3 * i) / searchSteps);
    const c = track.sampleCenterline(s);
    const absK = Math.abs(c.curvature);
    if (absK > t1MaxCurv) {
      t1MaxCurv = absK;
      t1PeakS = s;
      t1Sign = c.curvature >= 0 ? -1 : 1;
    }
  }

  placeTracksideStructure(
    root,
    track,
    obstacles,
    t1PeakS,
    t1Sign,
    14.5,
    30,
    7.0,
    4.0,
    (cx, cy, cz, yaw) => buildGrandstand(palette, 58, 13.0, 10.5, cx, cy, cz, yaw, spectators, crowdRand),
  );

  placeTracksideStructure(
    root,
    track,
    obstacles,
    Math.max(95, t1PeakS - 165),
    pitSide,
    13.5,
    28,
    6.8,
    4.0,
    (cx, cy, cz, yaw) => buildGrandstand(palette, 54, 12.5, 10.0, cx, cy, cz, yaw, spectators, crowdRand),
  );

  // Pooled InstancedMesh crowd across all grandstands (2 draw calls total)
  root.add(buildSpectatorPool(spectators));

  // 3. Instanced trackside sponsor boards, colorful flags, and stadium floodlight towers
  root.add(buildTracksideSponsorBoards(track, obstacles));
  root.add(buildTracksideFlags(track, obstacles));
  root.add(buildFloodlightTowers(track, obstacles));

  // 4. Multi-species layered foliage clusters (strictly validated outside barrierOffset + 8)
  root.add(buildMultiSpeciesFoliage(track, obstacles, minX, maxX, minZ, maxZ));

  // 5. Multi-ridge undulating horizon hill rings for rich atmospheric depth parallax
  const hillInnerR = Math.max(360, maxRadius + 75);
  const hillMidR = hillInnerR + 170;
  const hillOuterR = Math.max(760, maxRadius + 380);

  root.add(
    buildHorizonHillsRing(
      centerX,
      centerZ,
      hillInnerR,
      hillMidR,
      24,
      14,
      9,
      0.7,
      '#344b3a',
      '#4f6a56',
    ),
  );
  root.add(
    buildHorizonHillsRing(
      centerX,
      centerZ,
      hillInnerR + 120,
      hillOuterR,
      54,
      26,
      15,
      2.4,
      '#435854',
      '#728694',
    ),
  );
  root.add(
    buildHorizonHillsRing(
      centerX,
      centerZ,
      hillOuterR - 110,
      hillOuterR + 260,
      92,
      34,
      20,
      4.1,
      '#586b78',
      '#8ea1b0',
    ),
  );

  return root;
}
