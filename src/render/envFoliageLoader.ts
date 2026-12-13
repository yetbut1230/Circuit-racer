import * as THREE from 'three';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { wrapArcLength, type TrackQuery } from '../contracts/index';

export interface EnvObstacleRect {
  cx: number;
  cz: number;
  cos: number;
  sin: number;
  halfW: number;
  halfD: number;
}

export interface EnvBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface EnvFoliageStats {
  tree1: number;
  tree2: number;
  tree3: number;
  grass: number;
  rock: number;
}

type AssetKey = 'tree1' | 'tree2' | 'tree3' | 'grass' | 'rock';

interface EnvAssetSpec {
  key: AssetKey;
  url: string;
  targetHeightM: number;
}

interface PlacedInstance {
  x: number;
  y: number;
  z: number;
  matrix: THREE.Matrix4;
  color: THREE.Color;
}

const DRACO_DECODER_PATH = '/draco/';

const ENV_ASSETS: readonly EnvAssetSpec[] = [
  { key: 'tree1', url: '/models/env/tree_1.glb', targetHeightM: 9.6 },
  { key: 'tree2', url: '/models/env/tree_2.glb', targetHeightM: 10.6 },
  { key: 'tree3', url: '/models/env/tree_3.glb', targetHeightM: 8.6 },
  { key: 'grass', url: '/models/env/grass.glb', targetHeightM: 0.56 },
  { key: 'rock', url: '/models/env/rock.glb', targetHeightM: 1.05 },
];

const FOLIAGE_DISPOSED_KEY = '__envFoliageDisposed';

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function isPointNearObstacle(
  x: number,
  z: number,
  obs: EnvObstacleRect,
  margin: number,
): boolean {
  const dx = x - obs.cx;
  const dz = z - obs.cz;
  const localX = dx * obs.cos - dz * obs.sin;
  const localZ = dx * obs.sin + dz * obs.cos;
  return Math.abs(localX) < obs.halfW + margin && Math.abs(localZ) < obs.halfD + margin;
}

function isInWrappedRange(
  s: number,
  startS: number,
  endS: number,
  total: number,
  pad = 0,
): boolean {
  const ws = wrapArcLength(s, total);
  const a = wrapArcLength(startS - pad, total);
  const b = wrapArcLength(endS + pad, total);
  if (a <= b) {
    return ws >= a && ws <= b;
  }
  return ws >= a || ws <= b;
}

function isNearGantryPillar(
  s: number,
  total: number,
  absD: number,
  halfWidth: number,
  barrierOffset: number,
): boolean {
  const nearStart = s < 5.5 || s > total - 5.5;
  return nearStart && absD < halfWidth + barrierOffset + 4.5;
}

function isInsideKerbRunoffApron(
  s: number,
  side: 'left' | 'right',
  track: TrackQuery,
): boolean {
  const kerbs = track.definition.kerbZones;
  const total = track.definition.totalLength;
  for (let i = 0; i < kerbs.length; i++) {
    const k = kerbs[i];
    if (k.side === side && isInWrappedRange(s, k.startS, k.endS, total, 3.5)) {
      return true;
    }
  }
  return false;
}

class SpatialHash2D {
  private readonly invCell: number;
  private readonly cells = new Map<string, Array<{ x: number; z: number }>>();

  constructor(cellSize = 6) {
    this.invCell = 1 / cellSize;
  }

  hasNeighborWithin(x: number, z: number, minDist: number): boolean {
    const cx = Math.floor(x * this.invCell);
    const cz = Math.floor(z * this.invCell);
    const minDistSq = minDist * minDist;
    const span = Math.ceil(minDist * this.invCell);
    for (let dx = -span; dx <= span; dx++) {
      for (let dz = -span; dz <= span; dz++) {
        const list = this.cells.get(`${cx + dx},${cz + dz}`);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const pt = list[i];
          const px = x - pt.x;
          const pz = z - pt.z;
          if (px * px + pz * pz < minDistSq) {
            return true;
          }
        }
      }
    }
    return false;
  }

  insert(x: number, z: number): void {
    const key = `${Math.floor(x * this.invCell)},${Math.floor(z * this.invCell)}`;
    let list = this.cells.get(key);
    if (!list) {
      list = [];
      this.cells.set(key, list);
    }
    list.push({ x, z });
  }
}

function isFoliageCutoutMaterial(mat: THREE.Material, assetKey: AssetKey): boolean {
  if (assetKey === 'grass') return true;
  if (mat.transparent) return true;
  return /leaf|leaves|foliage|tree_1|grass/i.test(mat.name || '');
}

function configureAssetMaterial(mat: THREE.Material, assetKey: AssetKey): void {
  const std = mat as THREE.MeshStandardMaterial;
  if (std.map) {
    std.map.colorSpace = THREE.SRGBColorSpace;
    std.map.anisotropy = 4;
    std.map.needsUpdate = true;
  }
  if (std.emissiveMap) {
    std.emissiveMap.colorSpace = THREE.SRGBColorSpace;
    std.emissiveMap.needsUpdate = true;
  }

  if (isFoliageCutoutMaterial(mat, assetKey)) {
    std.alphaTest = 0.45;
    std.transparent = false;
    std.depthWrite = true;
    std.side = THREE.DoubleSide;
    if (typeof std.roughness === 'number') {
      std.roughness = Math.max(std.roughness, 0.82);
    }
    if (typeof std.metalness === 'number') {
      std.metalness = Math.min(std.metalness, 0.04);
    }
  } else if (assetKey === 'rock') {
    if (typeof std.roughness === 'number') {
      std.roughness = Math.max(std.roughness, 0.84);
    }
    if (typeof std.metalness === 'number') {
      std.metalness = Math.min(std.metalness, 0.05);
    }
  }
  mat.needsUpdate = true;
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
        mats.add(m);
        const std = m as THREE.MeshStandardMaterial;
        if (std.map) texs.add(std.map);
        if (std.normalMap) texs.add(std.normalMap);
        if (std.roughnessMap) texs.add(std.roughnessMap);
        if (std.metalnessMap) texs.add(std.metalnessMap);
        if (std.aoMap) texs.add(std.aoMap);
        if (std.emissiveMap) texs.add(std.emissiveMap);
      }
    }
  });

  for (const t of texs) t.dispose();
  for (const m of mats) m.dispose();
  for (const g of geos) g.dispose();
}

function generateInstances(
  track: TrackQuery,
  obstacles: readonly EnvObstacleRect[],
  _bounds: EnvBounds,
  sampleTerrainHeight: (x: number, z: number) => number,
): Record<AssetKey, PlacedInstance[]> {
  const rand = createRng(9047);
  const total = track.definition.totalLength;
  const barrierOffset = track.definition.barrierOffset ?? 8;

  const result: Record<AssetKey, PlacedInstance[]> = {
    tree1: [],
    tree2: [],
    tree3: [],
    grass: [],
    rock: [],
  };

  const dummy = new THREE.Object3D();
  const treeTints = [
    new THREE.Color('#ffffff'),
    new THREE.Color('#f4f9ec'),
    new THREE.Color('#e8f2df'),
    new THREE.Color('#faf3de'),
    new THREE.Color('#e2ecdc'),
  ];
  const rockTints = [
    new THREE.Color('#ffffff'),
    new THREE.Color('#edece6'),
    new THREE.Color('#dfe3e6'),
    new THREE.Color('#f2ede2'),
  ];
  const grassTints = [
    new THREE.Color('#ffffff'),
    new THREE.Color('#eaf4dc'),
    new THREE.Color('#dceac9'),
    new THREE.Color('#f4f2d6'),
  ];

  const isBlockedByObstacle = (x: number, z: number, margin: number): boolean => {
    for (let i = 0; i < obstacles.length; i++) {
      if (isPointNearObstacle(x, z, obstacles[i], margin)) {
        return true;
      }
    }
    return false;
  };

  const pickTreeSpecies = (dominant: AssetKey | null): AssetKey => {
    if (dominant && rand() < 0.58) return dominant;
    const roll = rand();
    return roll < 0.36 ? 'tree1' : roll < 0.70 ? 'tree2' : 'tree3';
  };

  // --- Layer 2: Spline-hugging Multi-tier Trees (500–750 trees total) ---
  // Tier A: Front trackside tree belt hugging guardrails/tire barriers (2.5m - 12m outside barrier)
  // Tier B: Mid/back forest depth (12m - 42m) + light hillside backdrop (up to 58m)
  const treeTargetMax = 650;
  const frontTreeTarget = 305;
  const placedTrees: Array<{ x: number; y: number; z: number; nearTrack: boolean }> = [];
  const treeHash = new SpatialHash2D(6);

  const tryPlaceTree = (
    x: number,
    z: number,
    minTrunkDist: number,
    minBarrierDist: number,
    dominant: AssetKey | null,
    nearTrack: boolean,
  ): boolean => {
    if (placedTrees.length >= treeTargetMax) return false;
    const { s, d } = track.worldToFrenet({ x, y: 0, z });
    const c = track.sampleCenterline(s);
    const absD = Math.abs(d);
    if (absD < c.halfWidth + barrierOffset + minBarrierDist) return false;
    if (isNearGantryPillar(s, total, absD, c.halfWidth, barrierOffset)) return false;
    if (isBlockedByObstacle(x, z, 3.5)) return false;
    if (treeHash.hasNeighborWithin(x, z, minTrunkDist)) return false;

    const kind = pickTreeSpecies(dominant);
    const groundY = sampleTerrainHeight(x, z);
    const scale = 0.85 + rand() * 0.6;
    const scaleY = scale * (0.92 + rand() * 0.16);

    dummy.position.set(x, groundY - 0.14, z);
    dummy.rotation.set((rand() - 0.5) * 0.04, rand() * Math.PI * 2, (rand() - 0.5) * 0.04);
    dummy.scale.set(scale, scaleY, scale);
    dummy.updateMatrix();

    treeHash.insert(x, z);
    placedTrees.push({ x, y: groundY, z, nearTrack });
    result[kind].push({
      x,
      y: groundY,
      z,
      matrix: dummy.matrix.clone(),
      color: treeTints[Math.floor(rand() * treeTints.length)].clone(),
    });
    return true;
  };

  // Tier A: Continuous dense tree belt along both sides of spline (2.5m - 12.0m outside barrier)
  const frontStepS = 10.5;
  const frontSlots = Math.floor(total / frontStepS);
  const speciesCycle: readonly AssetKey[] = ['tree1', 'tree2', 'tree3'];
  for (let i = 0; i < frontSlots && placedTrees.length < frontTreeTarget; i++) {
    for (const side of [-1, 1] as const) {
      if (placedTrees.length >= frontTreeTarget) break;
      const dominant = speciesCycle[(Math.floor(i / 4) + (side === 1 ? 1 : 0)) % 3];
      const countInSlot = rand() < 0.38 ? 2 : 1;
      for (let sub = 0; sub < countInSlot; sub++) {
        if (placedTrees.length >= frontTreeTarget) break;
        const s = wrapArcLength(i * frontStepS + (rand() - 0.5) * 4.5, total);
        const c = track.sampleCenterline(s);
        const outerOff = 2.6 + rand() * 9.2;
        const dSigned = side * (c.halfWidth + barrierOffset + outerOff);
        const tx = c.position.x + c.right.x * dSigned;
        const tz = c.position.z + c.right.z * dSigned;
        tryPlaceTree(tx, tz, 3.9, 2.5, dominant, true);
      }
    }
  }

  // Tier B: Multi-layer forest depth behind front line (12m - 42m + hillside depth up to 58m)
  const clusterStepS = 28;
  const clusterCount = Math.floor(total / clusterStepS);
  for (let i = 0; i < clusterCount && placedTrees.length < treeTargetMax; i++) {
    for (const side of [-1, 1] as const) {
      if (placedTrees.length >= treeTargetMax) break;
      const sCenter = wrapArcLength(i * clusterStepS + rand() * 14, total);
      const cc = track.sampleCenterline(sCenter);
      const midDist = 13.5 + rand() * 26.5;
      const anchorD = side * (cc.halfWidth + barrierOffset + midDist);
      const ax = cc.position.x + cc.right.x * anchorD;
      const az = cc.position.z + cc.right.z * anchorD;
      const dominant = speciesCycle[(i + (side === 1 ? 2 : 0)) % 3];
      const clusterRadius = 8 + rand() * 11;
      const treesInCluster = 3 + Math.floor(rand() * 4);

      for (let t = 0; t < treesInCluster && placedTrees.length < treeTargetMax; t++) {
        const ang = rand() * Math.PI * 2;
        const r = Math.sqrt(rand()) * clusterRadius;
        tryPlaceTree(ax + Math.cos(ang) * r, az + Math.sin(ang) * r, 4.3, 2.5, dominant, false);
      }
    }
  }

  // Top up forest depth smoothly if tight infield corners rejected clusters
  for (let attempt = 0; attempt < 2400 && placedTrees.length < 580; attempt++) {
    const s = rand() * total;
    const c = track.sampleCenterline(s);
    const side: 1 | -1 = rand() < 0.5 ? -1 : 1;
    const outerOff = attempt % 3 === 0 ? 2.8 + rand() * 9.0 : 12.0 + rand() * 44.0;
    const dSigned = side * (c.halfWidth + barrierOffset + outerOff);
    const tx = c.position.x + c.right.x * dSigned + (rand() - 0.5) * 6;
    const tz = c.position.z + c.right.z * dSigned + (rand() - 0.5) * 6;
    tryPlaceTree(tx, tz, 4.0, 2.5, null, outerOff <= 12);
  }

  // --- Layer 3: Near-track Rocks along barrier outer foot & tree roots (120–200 boulders) ---
  const rockTarget = 165;
  const rockTargetHeight = 1.05;
  const rockHash = new SpatialHash2D(4);
  const tryPlaceRock = (x: number, z: number): boolean => {
    if (result.rock.length >= rockTarget) return false;
    const { s, d } = track.worldToFrenet({ x, y: 0, z });
    const c = track.sampleCenterline(s);
    const absD = Math.abs(d);
    if (absD < c.halfWidth + barrierOffset + 2.4) return false;
    if (isNearGantryPillar(s, total, absD, c.halfWidth, barrierOffset)) return false;
    if (isBlockedByObstacle(x, z, 3.0)) return false;
    if (rockHash.hasNeighborWithin(x, z, 1.75)) return false;

    const groundY = sampleTerrainHeight(x, z);
    const baseScale = 0.68 + rand() * 1.25;
    const sx = baseScale * (0.86 + rand() * 0.28);
    const sy = baseScale * (0.76 + rand() * 0.34);
    const sz = baseScale * (0.86 + rand() * 0.28);
    const sinkDepth = rockTargetHeight * sy * 0.13;

    dummy.position.set(x, groundY - sinkDepth, z);
    dummy.rotation.set((rand() - 0.5) * 0.16, rand() * Math.PI * 2, (rand() - 0.5) * 0.16);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();

    rockHash.insert(x, z);
    result.rock.push({
      x,
      y: groundY,
      z,
      matrix: dummy.matrix.clone(),
      color: rockTints[Math.floor(rand() * rockTints.length)].clone(),
    });
    return true;
  };

  // Place boulder clusters along guardrail slope foot & around near-track trees
  const rockClusters = 56;
  for (let i = 0; i < rockClusters && result.rock.length < rockTarget; i++) {
    const s = wrapArcLength(((i + rand() * 0.85) / rockClusters) * total, total);
    const c = track.sampleCenterline(s);
    const side: 1 | -1 = i % 2 === 0 ? 1 : -1;
    const outerOff = 2.6 + rand() * 15.0;
    const dSigned = side * (c.halfWidth + barrierOffset + outerOff);
    const ax = c.position.x + c.right.x * dSigned;
    const az = c.position.z + c.right.z * dSigned;
    const rocksInCluster = 2 + Math.floor(rand() * 3);
    for (let r = 0; r < rocksInCluster; r++) {
      const ang = rand() * Math.PI * 2;
      const rad = Math.sqrt(rand()) * 3.8;
      tryPlaceRock(ax + Math.cos(ang) * rad, az + Math.sin(ang) * rad);
    }
  }
  for (let attempt = 0; attempt < 900 && result.rock.length < rockTarget; attempt++) {
    if (placedTrees.length > 0 && attempt % 2 === 0) {
      const tree = placedTrees[Math.floor(rand() * placedTrees.length)];
      const a = rand() * Math.PI * 2;
      const rad = 1.6 + rand() * 2.8;
      tryPlaceRock(tree.x + Math.cos(a) * rad, tree.z + Math.sin(a) * rad);
    } else {
      const s = rand() * total;
      const c = track.sampleCenterline(s);
      const side: 1 | -1 = rand() < 0.5 ? 1 : -1;
      const outerOff = 2.6 + rand() * 15.2;
      const dSigned = side * (c.halfWidth + barrierOffset + outerOff);
      tryPlaceRock(c.position.x + c.right.x * dSigned, c.position.z + c.right.z * dSigned);
    }
  }

  // --- Layer 1: Dense Trackside Grass Clumps (900–1,400 clumps) ---
  // Clustered 2m-8m from asphalt edge (inner open verge outside kerbs/aprons + outer barrier foot + tree/rock bases)
  const grassTarget = 1180;
  const tryPlaceGrass = (x: number, z: number, allowInnerVerge: boolean): boolean => {
    if (result.grass.length >= grassTarget) return false;
    const surfaceSample = track.sampleSurface({ x, y: 0, z });
    if (surfaceSample.surface !== 'grass') return false;

    const c = track.sampleCenterline(surfaceSample.s);
    const absD = Math.abs(surfaceSample.d);
    const sideStr: 'left' | 'right' = surfaceSample.d >= 0 ? 'right' : 'left';

    const innerTurfValid =
      allowInnerVerge &&
      absD >= c.halfWidth + 2.1 &&
      absD <= c.halfWidth + barrierOffset - 0.5 &&
      !isInsideKerbRunoffApron(surfaceSample.s, sideStr, track);
    const outerTurfValid = absD >= c.halfWidth + barrierOffset + 0.55;

    if (!innerTurfValid && !outerTurfValid) return false;
    if (isNearGantryPillar(surfaceSample.s, total, absD, c.halfWidth, barrierOffset)) return false;
    if (isBlockedByObstacle(x, z, 1.4)) return false;

    const groundY = sampleTerrainHeight(x, z);
    const scale = 0.7 + rand() * 0.8;
    const scaleY = scale * (0.86 + rand() * 0.3);

    dummy.position.set(x, groundY - 0.03, z);
    dummy.rotation.set(0, rand() * Math.PI * 2, 0);
    dummy.scale.set(scale, scaleY, scale);
    dummy.updateMatrix();

    result.grass.push({
      x,
      y: groundY,
      z,
      matrix: dummy.matrix.clone(),
      color: grassTints[Math.floor(rand() * grassTints.length)].clone(),
    });
    return true;
  };

  // 1a. Inner open-turf verge clusters (2.1m - 7.5m outside asphalt edge, clear of kerbs & gravel)
  const innerGrassStepS = 11.5;
  const innerSlots = Math.floor(total / innerGrassStepS);
  for (let i = 0; i < innerSlots && result.grass.length < 480; i++) {
    for (const side of [-1, 1] as const) {
      if (result.grass.length >= 480) break;
      const baseS = wrapArcLength(i * innerGrassStepS + rand() * 6, total);
      const c = track.sampleCenterline(baseS);
      const baseOff = 2.4 + rand() * Math.max(1.2, barrierOffset - 3.3);
      const anchorD = side * (c.halfWidth + baseOff);
      const ax = c.position.x + c.right.x * anchorD;
      const az = c.position.z + c.right.z * anchorD;
      const clumpCount = 3 + Math.floor(rand() * 3);
      for (let g = 0; g < clumpCount; g++) {
        const ang = rand() * Math.PI * 2;
        const rad = Math.sqrt(rand()) * 1.45;
        tryPlaceGrass(ax + Math.cos(ang) * rad, az + Math.sin(ang) * rad, true);
      }
    }
  }

  // 1b. Outer guardrail foot & near-track grass clusters (0.6m - 8.2m outside barrier)
  const outerGrassStepS = 10.5;
  const outerSlots = Math.floor(total / outerGrassStepS);
  for (let i = 0; i < outerSlots && result.grass.length < 960; i++) {
    for (const side of [-1, 1] as const) {
      if (result.grass.length >= 960) break;
      const baseS = wrapArcLength(i * outerGrassStepS + rand() * 5, total);
      const c = track.sampleCenterline(baseS);
      const outerOff = 0.7 + rand() * 7.4;
      const anchorD = side * (c.halfWidth + barrierOffset + outerOff);
      const ax = c.position.x + c.right.x * anchorD;
      const az = c.position.z + c.right.z * anchorD;
      const clumpCount = 3 + Math.floor(rand() * 4);
      for (let g = 0; g < clumpCount; g++) {
        const ang = rand() * Math.PI * 2;
        const rad = Math.sqrt(rand()) * 1.85;
        tryPlaceGrass(ax + Math.cos(ang) * rad, az + Math.sin(ang) * rad, false);
      }
    }
  }

  // 1c. Dense tufts around tree roots & boulders
  for (let attempt = 0; attempt < 1800 && result.grass.length < grassTarget; attempt++) {
    if (attempt % 3 !== 2 && placedTrees.length > 0) {
      const tree = placedTrees[Math.floor(rand() * placedTrees.length)];
      const a = rand() * Math.PI * 2;
      const r = 0.8 + rand() * 2.2;
      tryPlaceGrass(tree.x + Math.cos(a) * r, tree.z + Math.sin(a) * r, false);
    } else if (result.rock.length > 0) {
      const rock = result.rock[Math.floor(rand() * result.rock.length)];
      const a = rand() * Math.PI * 2;
      const r = 0.65 + rand() * 1.7;
      tryPlaceGrass(rock.x + Math.cos(a) * r, rock.z + Math.sin(a) * r, false);
    }
  }

  return result;
}

export function buildGlbEnvironmentFoliage(
  track: TrackQuery,
  obstacles: readonly EnvObstacleRect[],
  bounds: EnvBounds,
  sampleTerrainHeight: (x: number, z: number) => number,
): { group: THREE.Group; stats: EnvFoliageStats } {
  const group = new THREE.Group();
  group.name = 'glb-instanced-foliage';
  group.userData[FOLIAGE_DISPOSED_KEY] = false;

  const placements = generateInstances(track, obstacles, bounds, sampleTerrainHeight);
  const stats: EnvFoliageStats = {
    tree1: placements.tree1.length,
    tree2: placements.tree2.length,
    tree3: placements.tree3.length,
    grass: placements.grass.length,
    rock: placements.rock.length,
  };

  if (typeof window === 'undefined') {
    return { group, stats };
  }

  const dracoLoader = new DRACOLoader();
  dracoLoader.setDecoderPath(DRACO_DECODER_PATH);
  const loader = new GLTFLoader();
  loader.setDRACOLoader(dracoLoader);

  let settled = 0;
  const finishOne = () => {
    settled += 1;
    if (settled >= ENV_ASSETS.length) {
      dracoLoader.dispose();
    }
  };

  for (const spec of ENV_ASSETS) {
    const instances = placements[spec.key];
    if (instances.length === 0) {
      finishOne();
      continue;
    }

    loader.load(
      spec.url,
      (gltf) => {
        try {
          if (group.userData[FOLIAGE_DISPOSED_KEY]) {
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
            configureAssetMaterial(mat, spec.key);

            const isCutoutOrTintable =
              spec.key === 'grass' ||
              spec.key === 'rock' ||
              isFoliageCutoutMaterial(mat, spec.key);

            const inst = new THREE.InstancedMesh(bakedGeo, mat, instances.length);
            inst.name = `env-${spec.key}-${srcMesh.name || 'part'}`;
            inst.castShadow = false;
            inst.receiveShadow = false;
            inst.frustumCulled = false;

            for (let i = 0; i < instances.length; i++) {
              inst.setMatrixAt(i, instances[i].matrix);
              if (isCutoutOrTintable) {
                inst.setColorAt(i, instances[i].color);
              }
            }
            inst.instanceMatrix.needsUpdate = true;
            if (inst.instanceColor) inst.instanceColor.needsUpdate = true;

            group.add(inst);
            srcMesh.geometry.dispose();
          }
        } catch (err) {
          console.warn(`[envFoliageLoader] Failed integrating ${spec.url}:`, err);
        } finally {
          finishOne();
        }
      },
      undefined,
      (err) => {
        console.warn(`[envFoliageLoader] Failed loading ${spec.url}:`, err);
        finishOne();
      },
    );
  }

  return { group, stats };
}

export function disposeGlbEnvironmentFoliage(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (obj.name === 'glb-instanced-foliage') {
      obj.userData[FOLIAGE_DISPOSED_KEY] = true;
    }
  });
}
