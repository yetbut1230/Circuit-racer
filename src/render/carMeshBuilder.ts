import * as THREE from 'three';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clamp, forwardFromYaw, type GhostFrame, type VehicleState, type WheelId } from '../contracts/index';
import { mergeGeometryParts, type GeometryPart } from './meshMergeUtils';
import type { CarVisual, CarVisualModelSpec, GhostVisual, WheelContactSample } from './types';

export type { CarVisual, CarVisualModelSpec, GhostVisual } from './types';

const DEFAULT_CAR_MODEL_SPEC: CarVisualModelSpec = {
  id: 'porsche-992-gt3-r',
  modelUrl: '/models/car.glb',
  targetLengthM: 4.55,
  visualVariant: 'glb-992-gt3r',
};
const DRACO_DECODER_PATH = '/draco/';
const GLB_WHEEL_NODES = ['WHEEL_LF', 'WHEEL_RF', 'WHEEL_LR', 'WHEEL_RR'] as const;
const GLB_DISC_NODES = ['DISC_LF', 'DISC_RF', 'DISC_LR', 'DISC_RR'] as const;
const GLB_SUSP_NODES = ['SUSP_LF', 'SUSP_RF', 'SUSP_LR', 'SUSP_RR'] as const;

// Porsche 911 GT3 RS (992) staggered 20" front / 21" rear chassis dimensions
const FRONT_Z = 1.46;
const REAR_Z = -1.24;
const FRONT_WHEEL_RADIUS = 0.325;
const REAR_WHEEL_RADIUS = 0.342;
const FRONT_HALF_TRACK = 0.85;
const REAR_HALF_TRACK = 0.88;

const BASE_TIRE_RADIUS = 0.33;
const BASE_TIRE_WIDTH = 0.28;
const BASE_RIM_RADIUS = 0.235;

interface WheelSpec {
  id: WheelId;
  x: number;
  z: number;
  radius: number;
  width: number;
  rimRatio: number;
  steerable: boolean;
  isFront: boolean;
  isLeft: boolean;
}

const WHEEL_SPECS: readonly WheelSpec[] = [
  {
    id: 'FL',
    x: FRONT_HALF_TRACK,
    z: FRONT_Z,
    radius: FRONT_WHEEL_RADIUS,
    width: 0.275,
    rimRatio: 0.715,
    steerable: true,
    isFront: true,
    isLeft: true,
  },
  {
    id: 'FR',
    x: -FRONT_HALF_TRACK,
    z: FRONT_Z,
    radius: FRONT_WHEEL_RADIUS,
    width: 0.275,
    rimRatio: 0.715,
    steerable: true,
    isFront: true,
    isLeft: false,
  },
  {
    id: 'RL',
    x: REAR_HALF_TRACK,
    z: REAR_Z,
    radius: REAR_WHEEL_RADIUS,
    width: 0.335,
    rimRatio: 0.735,
    steerable: false,
    isFront: false,
    isLeft: true,
  },
  {
    id: 'RR',
    x: -REAR_HALF_TRACK,
    z: REAR_Z,
    radius: REAR_WHEEL_RADIUS,
    width: 0.335,
    rimRatio: 0.735,
    steerable: false,
    isFront: false,
    isLeft: false,
  },
];

interface MutableWheelContactSample {
  id: WheelId;
  worldPos: THREE.Vector3;
  surface: VehicleState['wheels']['FL']['surface'];
  slipRatio: number;
  slipAngleRad: number;
  speedMs: number;
}

function makeTransformMatrix(
  px: number,
  py: number,
  pz: number,
  rx = 0,
  ry = 0,
  rz = 0,
  sx = 1,
  sy = 1,
  sz = 1,
): THREE.Matrix4 {
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'XYZ'));
  return m.compose(new THREE.Vector3(px, py, pz), q, new THREE.Vector3(sx, sy, sz));
}

function createCarbonTextures(): {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
} | null {
  if (typeof document === 'undefined') return null;

  const size = 128;
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const cCtx = colorCanvas.getContext('2d');

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d');

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bCtx = bumpCanvas.getContext('2d');

  if (!cCtx || !rCtx || !bCtx) return null;

  const cell = 8;
  for (let y = 0; y < size; y += cell) {
    for (let x = 0; x < size; x += cell) {
      const diag = (x / cell + y / cell) % 4;
      const bright = diag < 2;
      cCtx.fillStyle = bright ? '#282f3a' : '#12161c';
      cCtx.fillRect(x, y, cell, cell);
      cCtx.fillStyle = bright ? '#343c4b' : '#191e26';
      cCtx.fillRect(x + 1, y + 1, cell - 2, cell - 2);

      rCtx.fillStyle = bright ? '#525252' : '#a6a6a6';
      rCtx.fillRect(x, y, cell, cell);

      bCtx.fillStyle = bright ? '#bdbdbd' : '#464646';
      bCtx.fillRect(x, y, cell, cell);
    }
  }

  const configure = (canvas: HTMLCanvasElement, isColor: boolean): THREE.CanvasTexture => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(16, 16);
    if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  };

  return {
    map: configure(colorCanvas, true),
    roughnessMap: configure(roughCanvas, false),
    bumpMap: configure(bumpCanvas, false),
  };
}

function createBrakeDiscTexture(): {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
} | null {
  if (typeof document === 'undefined') return null;

  const size = 256;
  const half = size * 0.5;
  const cCanvas = document.createElement('canvas');
  cCanvas.width = size;
  cCanvas.height = size;
  const cCtx = cCanvas.getContext('2d');

  const rCanvas = document.createElement('canvas');
  rCanvas.width = size;
  rCanvas.height = size;
  const rCtx = rCanvas.getContext('2d');

  if (!cCtx || !rCtx) return null;

  cCtx.fillStyle = '#585f6a';
  cCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#686868';
  rCtx.fillRect(0, 0, size, size);

  for (let r = 46; r <= 122; r += 3) {
    const tone = 80 + ((r * 17) % 24);
    cCtx.strokeStyle = `rgb(${tone},${tone + 4},${tone + 9})`;
    cCtx.lineWidth = 1.4;
    cCtx.beginPath();
    cCtx.arc(half, half, r, 0, Math.PI * 2);
    cCtx.stroke();
  }

  cCtx.fillStyle = '#181c24';
  cCtx.beginPath();
  cCtx.arc(half, half, 45, 0, Math.PI * 2);
  cCtx.fill();
  rCtx.fillStyle = '#484848';
  rCtx.beginPath();
  rCtx.arc(half, half, 45, 0, Math.PI * 2);
  rCtx.fill();

  const holeSpokes = 20;
  for (let s = 0; s < holeSpokes; s++) {
    const a = (s / holeSpokes) * Math.PI * 2;
    for (let ring = 0; ring < 3; ring++) {
      const r = 64 + ring * 20;
      const ra = a + ring * 0.085;
      const hx = half + Math.cos(ra) * r;
      const hy = half + Math.sin(ra) * r;
      cCtx.fillStyle = '#111419';
      cCtx.beginPath();
      cCtx.arc(hx, hy, 2.8, 0, Math.PI * 2);
      cCtx.fill();
    }
  }

  const map = new THREE.CanvasTexture(cCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  const roughnessMap = new THREE.CanvasTexture(rCanvas);
  return { map, roughnessMap };
}

function extrudeProfileZ(
  shape: THREE.Shape,
  width: number,
  bevelThickness = 0.04,
  bevelSize = 0.04,
  bevelSegments = 3,
): THREE.BufferGeometry {
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: width,
    bevelEnabled: bevelThickness > 0 && bevelSize > 0,
    bevelThickness,
    bevelSize,
    bevelSegments,
    curveSegments: 16,
  });
  geo.translate(0, 0, -width * 0.5);
  geo.rotateY(-Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

interface BodyStation {
  z: number;
  yBot: number;
  wBot: number;
  yLower: number;
  wLower: number;
  yBelt: number;
  wBelt: number;
  yShoulder: number;
  wShoulder: number;
  yCrown: number;
  hoodDip?: number;
}

function buildLoftedGeometry(
  stations: readonly BodyStation[],
  closeCaps = true,
): THREE.BufferGeometry {
  const ringPointsPerStation = 16;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const zMax = stations[0].z;
  const zMin = stations[stations.length - 1].z;
  const zSpan = Math.max(0.01, zMax - zMin);

  for (let i = 0; i < stations.length; i++) {
    const st = stations[i];
    const v = (zMax - st.z) / zSpan;
    const dip = st.hoodDip ?? 0;

    const yPeak = st.yCrown + dip;
    const half: Array<[number, number]> = [
      [0, st.yBot],
      [st.wBot * 0.72, st.yBot + 0.004],
      [st.wBot, st.yBot + 0.016],
      [st.wLower, st.yLower],
      [st.wBelt, st.yBelt],
      [st.wShoulder, st.yShoulder],
      [st.wShoulder * 0.76, st.yShoulder + (yPeak - st.yShoulder) * 0.56],
      [st.wShoulder * 0.38, st.yShoulder + (yPeak - st.yShoulder) * 0.88],
      [0, yPeak],
    ];

    for (let k = 0; k < half.length; k++) {
      positions.push(half[k][0], half[k][1], st.z);
      uvs.push(k / ringPointsPerStation, v);
    }
    for (let k = half.length - 2; k >= 1; k--) {
      positions.push(-half[k][0], half[k][1], st.z);
      uvs.push((ringPointsPerStation - k) / ringPointsPerStation, v);
    }
  }

  for (let i = 0; i < stations.length - 1; i++) {
    const row0 = i * ringPointsPerStation;
    const row1 = (i + 1) * ringPointsPerStation;
    for (let j = 0; j < ringPointsPerStation; j++) {
      const nextJ = (j + 1) % ringPointsPerStation;
      const a = row0 + j;
      const b = row0 + nextJ;
      const c = row1 + j;
      const d = row1 + nextJ;
      indices.push(a, c, b, b, c, d);
    }
  }

  if (closeCaps) {
    const front = stations[0];
    const frontCenterIdx = positions.length / 3;
    positions.push(0, (front.yBot + front.yCrown) * 0.5, front.z + 0.012);
    uvs.push(0.5, 0);
    for (let j = 0; j < ringPointsPerStation; j++) {
      const nextJ = (j + 1) % ringPointsPerStation;
      indices.push(frontCenterIdx, j, nextJ);
    }

    const rear = stations[stations.length - 1];
    const rearRow = (stations.length - 1) * ringPointsPerStation;
    const rearCenterIdx = positions.length / 3;
    positions.push(0, (rear.yBot + rear.yCrown) * 0.5, rear.z - 0.012);
    uvs.push(0.5, 1);
    for (let j = 0; j < ringPointsPerStation; j++) {
      const nextJ = (j + 1) % ringPointsPerStation;
      indices.push(rearCenterIdx, rearRow + nextJ, rearRow + j);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function create992BodyGeometry(): THREE.BufferGeometry {
  const stations: BodyStation[] = [
    { z: 2.21, yBot: 0.13, wBot: 0.44, yLower: 0.21, wLower: 0.54, yBelt: 0.30, wBelt: 0.50, yShoulder: 0.35, wShoulder: 0.40, yCrown: 0.37 },
    { z: 2.02, yBot: 0.13, wBot: 0.54, yLower: 0.26, wLower: 0.58, yBelt: 0.39, wBelt: 0.56, yShoulder: 0.46, wShoulder: 0.50, yCrown: 0.48, hoodDip: -0.018 },
    { z: 1.72, yBot: 0.13, wBot: 0.56, yLower: 0.30, wLower: 0.58, yBelt: 0.47, wBelt: 0.57, yShoulder: 0.55, wShoulder: 0.54, yCrown: 0.57, hoodDip: -0.028 },
    { z: 1.38, yBot: 0.13, wBot: 0.56, yLower: 0.32, wLower: 0.58, yBelt: 0.52, wBelt: 0.57, yShoulder: 0.61, wShoulder: 0.56, yCrown: 0.63, hoodDip: -0.022 },
    { z: 0.96, yBot: 0.13, wBot: 0.62, yLower: 0.35, wLower: 0.66, yBelt: 0.59, wBelt: 0.65, yShoulder: 0.68, wShoulder: 0.61, yCrown: 0.70 },
    { z: 0.64, yBot: 0.13, wBot: 0.69, yLower: 0.38, wLower: 0.74, yBelt: 0.66, wBelt: 0.72, yShoulder: 0.72, wShoulder: 0.65, yCrown: 0.74 },
    { z: 0.16, yBot: 0.13, wBot: 0.68, yLower: 0.38, wLower: 0.72, yBelt: 0.67, wBelt: 0.69, yShoulder: 0.73, wShoulder: 0.64, yCrown: 0.75 },
    { z: -0.38, yBot: 0.13, wBot: 0.68, yLower: 0.40, wLower: 0.74, yBelt: 0.68, wBelt: 0.71, yShoulder: 0.75, wShoulder: 0.65, yCrown: 0.77 },
    { z: -0.82, yBot: 0.135, wBot: 0.62, yLower: 0.42, wLower: 0.65, yBelt: 0.70, wBelt: 0.64, yShoulder: 0.78, wShoulder: 0.61, yCrown: 0.80 },
    { z: -1.24, yBot: 0.145, wBot: 0.58, yLower: 0.44, wLower: 0.62, yBelt: 0.72, wBelt: 0.62, yShoulder: 0.80, wShoulder: 0.59, yCrown: 0.83 },
    { z: -1.72, yBot: 0.175, wBot: 0.64, yLower: 0.46, wLower: 0.72, yBelt: 0.73, wBelt: 0.72, yShoulder: 0.80, wShoulder: 0.67, yCrown: 0.82 },
    { z: -2.07, yBot: 0.25, wBot: 0.72, yLower: 0.48, wLower: 0.84, yBelt: 0.70, wBelt: 0.82, yShoulder: 0.76, wShoulder: 0.74, yCrown: 0.78 },
  ];
  return buildLoftedGeometry(stations, true);
}

function create992GreenhouseGeometry(): THREE.BufferGeometry {
  const stations: BodyStation[] = [
    { z: 0.76, yBot: 0.70, wBot: 0.62, yLower: 0.72, wLower: 0.63, yBelt: 0.73, wBelt: 0.62, yShoulder: 0.74, wShoulder: 0.59, yCrown: 0.755 },
    { z: 0.42, yBot: 0.70, wBot: 0.67, yLower: 0.78, wLower: 0.65, yBelt: 0.87, wBelt: 0.60, yShoulder: 0.96, wShoulder: 0.54, yCrown: 1.02 },
    { z: 0.08, yBot: 0.70, wBot: 0.68, yLower: 0.80, wLower: 0.65, yBelt: 0.96, wBelt: 0.58, yShoulder: 1.10, wShoulder: 0.49, yCrown: 1.19 },
    { z: -0.32, yBot: 0.70, wBot: 0.68, yLower: 0.80, wLower: 0.64, yBelt: 0.97, wBelt: 0.57, yShoulder: 1.11, wShoulder: 0.48, yCrown: 1.205 },
    { z: -0.78, yBot: 0.70, wBot: 0.67, yLower: 0.79, wLower: 0.62, yBelt: 0.93, wBelt: 0.54, yShoulder: 1.03, wShoulder: 0.46, yCrown: 1.095 },
    { z: -1.28, yBot: 0.71, wBot: 0.64, yLower: 0.77, wLower: 0.58, yBelt: 0.85, wBelt: 0.50, yShoulder: 0.91, wShoulder: 0.43, yCrown: 0.945 },
    { z: -1.72, yBot: 0.73, wBot: 0.58, yLower: 0.76, wLower: 0.53, yBelt: 0.79, wBelt: 0.47, yShoulder: 0.81, wShoulder: 0.40, yCrown: 0.83 },
  ];
  return buildLoftedGeometry(stations, true);
}

function create992SideFenderGeometry(): THREE.BufferGeometry {
  const s = new THREE.Shape();
  const frontArchR = 0.402;
  const rearArchR = 0.425;
  const archAngle = 0.46;

  s.moveTo(2.08, 0.13);
  s.lineTo(FRONT_Z + Math.cos(archAngle) * frontArchR, 0.13);
  s.absarc(FRONT_Z, FRONT_WHEEL_RADIUS, frontArchR, -archAngle, Math.PI + archAngle, false);
  s.lineTo(REAR_Z + Math.cos(archAngle) * rearArchR, 0.13);
  s.absarc(REAR_Z, REAR_WHEEL_RADIUS, rearArchR, -archAngle, Math.PI + archAngle, false);
  s.lineTo(-2.05, 0.24);
  s.lineTo(-2.05, 0.74);
  s.bezierCurveTo(-1.66, 0.86, -1.18, 0.88, -0.74, 0.74);
  s.bezierCurveTo(-0.28, 0.66, 0.34, 0.66, 0.86, 0.73);
  s.bezierCurveTo(1.26, 0.81, 1.72, 0.77, 1.98, 0.52);
  s.quadraticCurveTo(2.09, 0.36, 2.08, 0.13);
  s.closePath();

  return extrudeProfileZ(s, 0.255, 0.06, 0.05, 3);
}

function createWingAirfoilGeometry(span: number, chord = 0.34, camber = 0.042): THREE.BufferGeometry {
  const s = new THREE.Shape();
  const half = chord * 0.5;
  s.moveTo(half, 0.012);
  s.bezierCurveTo(half * 0.45, 0.025, -half * 0.35, 0.022, -half, camber);
  s.lineTo(-half - 0.008, camber - 0.018);
  s.bezierCurveTo(-half * 0.35, -0.008, half * 0.45, -0.015, half - 0.005, -0.004);
  s.quadraticCurveTo(half + 0.015, 0.004, half, 0.012);
  s.closePath();

  return extrudeProfileZ(s, span, 0.008, 0.006, 2);
}

function create992SwanNeckPylonGeometry(): THREE.BufferGeometry {
  const s = new THREE.Shape();
  s.moveTo(-1.66, 0.79);
  s.bezierCurveTo(-1.74, 1.14, -1.78, 1.41, -1.97, 1.44);
  s.bezierCurveTo(-2.08, 1.45, -2.14, 1.38, -2.14, 1.28);
  s.lineTo(-2.06, 1.275);
  s.bezierCurveTo(-2.03, 1.34, -1.96, 1.36, -1.89, 1.28);
  s.bezierCurveTo(-1.82, 1.12, -1.79, 0.94, -1.76, 0.78);
  s.closePath();
  return extrudeProfileZ(s, 0.028, 0.005, 0.005, 2);
}

function create992EndplateGeometry(): THREE.BufferGeometry {
  const s = new THREE.Shape();
  s.moveTo(-1.79, 1.42);
  s.lineTo(-2.27, 1.39);
  s.lineTo(-2.31, 0.94);
  s.bezierCurveTo(-2.16, 0.96, -2.01, 1.02, -1.91, 1.14);
  s.lineTo(-1.81, 1.27);
  s.closePath();
  return extrudeProfileZ(s, 0.024, 0.005, 0.005, 2);
}

function createCaliperGeometry(rimR: number): THREE.BufferGeometry {
  const s = new THREE.Shape();
  const inner = rimR * 0.56;
  const outer = rimR * 0.89;
  const startA = -0.46;
  const endA = 0.58;
  s.absarc(0, 0, outer, startA, endA, false);
  s.absarc(0, 0, inner, endA, startA, true);
  s.closePath();
  return extrudeProfileZ(s, 0.072, 0.008, 0.008, 2);
}

function createTireProfileGeometry(radius: number, width: number): THREE.LatheGeometry {
  const hw = width * 0.5;
  const innerR = radius * 0.68;
  const shoulderR = radius * 0.968;
  const pts = [
    new THREE.Vector2(innerR, -hw * 0.90),
    new THREE.Vector2(radius * 0.85, -hw),
    new THREE.Vector2(shoulderR, -hw * 0.87),
    new THREE.Vector2(radius, -hw * 0.54),
    new THREE.Vector2(radius, hw * 0.54),
    new THREE.Vector2(shoulderR, hw * 0.87),
    new THREE.Vector2(radius * 0.85, hw),
    new THREE.Vector2(innerR, hw * 0.90),
  ];
  const geo = new THREE.LatheGeometry(pts, 24);
  geo.rotateZ(Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

function createConcaveRimBarrelGeometry(rimR: number, width: number): THREE.LatheGeometry {
  const hw = width * 0.44;
  const lip = hw;
  const inner = -hw;
  const pts = [
    new THREE.Vector2(rimR * 0.98, inner),
    new THREE.Vector2(rimR * 0.92, inner * 0.45),
    new THREE.Vector2(rimR * 0.93, lip * 0.65),
    new THREE.Vector2(rimR * 1.01, lip),
    new THREE.Vector2(rimR * 1.03, lip * 0.96),
    new THREE.Vector2(rimR * 0.95, lip * 0.86),
    new THREE.Vector2(rimR * 0.91, inner * 0.86),
  ];
  const geo = new THREE.LatheGeometry(pts, 24);
  geo.rotateZ(Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

function createUnitRimGeometry(): THREE.BufferGeometry {
  const rimR = BASE_RIM_RADIUS;
  const width = BASE_TIRE_WIDTH;
  const parts: GeometryPart[] = [];

  const barrelGeo = createConcaveRimBarrelGeometry(rimR, width);
  parts.push({ geo: barrelGeo, color: 0xc5cdd8 });

  const outerX = width * 0.35;
  const hubX = width * 0.13;
  const dishAngle = Math.atan2(outerX - hubX, rimR * 0.72);
  const spokeLen = Math.hypot(rimR * 0.81, outerX - hubX);
  const spokeGeo = new THREE.BoxGeometry(0.017, spokeLen, 0.014);
  const midR = rimR * 0.56;
  const midX = (hubX + outerX) * 0.5;
  const spokeEuler = new THREE.Euler(0, 0, 0, 'ZYX');
  const spokeQuat = new THREE.Quaternion();
  const unitScale = new THREE.Vector3(1, 1, 1);

  for (let i = 0; i < 5; i++) {
    const baseAngle = (i / 5) * Math.PI * 2;
    for (const pairOffset of [-0.22, 0.22]) {
      const a = baseAngle + pairOffset;
      spokeEuler.set(-a + pairOffset * 0.40, dishAngle * Math.sin(a), -dishAngle * Math.cos(a), 'ZYX');
      spokeQuat.setFromEuler(spokeEuler);
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(midX, Math.cos(a) * midR, Math.sin(a) * midR),
        spokeQuat,
        unitScale,
      );
      parts.push({ geo: spokeGeo, matrix: m, color: 0xc5cdd8 });
    }
  }

  const hubGeo = new THREE.CylinderGeometry(0.068, 0.075, 0.044, 16);
  hubGeo.rotateZ(Math.PI / 2);
  parts.push({ geo: hubGeo, matrix: makeTransformMatrix(hubX, 0, 0), color: 0x141820 });

  const lockRingGeo = new THREE.TorusGeometry(0.045, 0.006, 8, 18);
  lockRingGeo.rotateY(Math.PI / 2);
  parts.push({ geo: lockRingGeo, matrix: makeTransformMatrix(hubX + 0.020, 0, 0), color: 0xd91e2a });

  const lockNutGeo = new THREE.CylinderGeometry(0.032, 0.039, 0.032, 6);
  lockNutGeo.rotateZ(Math.PI / 2);
  parts.push({ geo: lockNutGeo, matrix: makeTransformMatrix(hubX + 0.025, 0, 0), color: 0x141820 });

  const merged = mergeGeometryParts(parts, true);
  barrelGeo.dispose();
  spokeGeo.dispose();
  hubGeo.dispose();
  lockRingGeo.dispose();
  lockNutGeo.dispose();
  return merged;
}

interface GlbWheelRig {
  steerPivot: THREE.Group;
  spinPivot: THREE.Group;
  steerable: boolean;
}

interface WheelCoords {
  x: number;
  z: number;
  radius: number;
}

interface FlashTarget {
  mat: THREE.Material;
  baseTransparent: boolean;
  baseOpacity: number;
}

interface GlbCarRefs {
  glbActive: boolean;
  glbLoaded: boolean;
  wheelRigs: GlbWheelRig[];
  wheelCoords: WheelCoords[];
  brakeLightMats: THREE.MeshStandardMaterial[];
  frontLightMats: THREE.MeshStandardMaterial[];
  brakeDiscMats: THREE.MeshStandardMaterial[];
  flashEmissiveMats: THREE.MeshStandardMaterial[];
}

function createBackfireTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, 64, 128);
    const flameGrad = ctx.createLinearGradient(0, 128, 0, 0);
    flameGrad.addColorStop(0.0, 'rgba(130, 228, 255, 0.96)');
    flameGrad.addColorStop(0.28, 'rgba(255, 224, 110, 0.95)');
    flameGrad.addColorStop(0.62, 'rgba(255, 146, 36, 0.78)');
    flameGrad.addColorStop(1.0, 'rgba(255, 84, 18, 0.0)');
    ctx.fillStyle = flameGrad;
    ctx.fillRect(0, 0, 64, 128);

    const core = ctx.createRadialGradient(32, 108, 2, 32, 84, 28);
    core.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
    core.addColorStop(0.45, 'rgba(180, 240, 255, 0.45)');
    core.addColorStop(1, 'rgba(255, 160, 48, 0)');
    ctx.fillStyle = core;
    ctx.fillRect(0, 0, 64, 128);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createHeadlightBeamTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, 64, 128);
    // In ConeGeometry (rotated +X by PI/2 so tip is at z=0, open base at +Z), v=1 is near lamp, v=0 is far end
    const grad = ctx.createLinearGradient(0, 0, 0, 128);
    grad.addColorStop(0.0, 'rgba(255, 244, 224, 0.24)');
    grad.addColorStop(0.35, 'rgba(255, 240, 212, 0.11)');
    grad.addColorStop(0.75, 'rgba(220, 232, 255, 0.03)');
    grad.addColorStop(1.0, 'rgba(200, 220, 255, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 128);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createHeadlightGlowTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, 64, 64);
    const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 31);
    grad.addColorStop(0.0, 'rgba(255, 250, 238, 0.92)');
    grad.addColorStop(0.32, 'rgba(255, 242, 214, 0.45)');
    grad.addColorStop(0.7, 'rgba(215, 232, 255, 0.10)');
    grad.addColorStop(1.0, 'rgba(200, 224, 255, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 64);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createExhaustFlameRig(): {
  group: THREE.Group;
  leftFlame: THREE.Mesh;
  rightFlame: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  geometry: THREE.ConeGeometry;
  texture: THREE.CanvasTexture | null;
} {
  const flameGroup = new THREE.Group();
  flameGroup.name = 'exhaust-backfire-flames';
  flameGroup.visible = false;

  const flameGeo = new THREE.ConeGeometry(0.048, 0.34, 10, 1, true);
  flameGeo.rotateX(-Math.PI / 2);
  flameGeo.translate(0, 0, -0.17);

  const texture = createBackfireTexture();
  const material = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    map: texture,
    transparent: true,
    opacity: 0.9,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });

  const leftFlame = new THREE.Mesh(flameGeo, material);
  leftFlame.position.set(0.095, 0.225, -2.14);
  leftFlame.castShadow = false;
  leftFlame.receiveShadow = false;

  const rightFlame = new THREE.Mesh(flameGeo, material);
  rightFlame.position.set(-0.095, 0.225, -2.14);
  rightFlame.castShadow = false;
  rightFlame.receiveShadow = false;

  flameGroup.add(leftFlame, rightFlame);
  return { group: flameGroup, leftFlame, rightFlame, material, geometry: flameGeo, texture };
}

function disposeMaterialAndTextures(mat: THREE.Material, disposedTextures: Set<THREE.Texture>): void {
  const rec = mat as unknown as Record<string, unknown>;
  for (const key of [
    'map',
    'normalMap',
    'roughnessMap',
    'metalnessMap',
    'emissiveMap',
    'aoMap',
    'alphaMap',
    'bumpMap',
  ]) {
    const tex = rec[key];
    if (tex && (tex as THREE.Texture).isTexture && !disposedTextures.has(tex as THREE.Texture)) {
      disposedTextures.add(tex as THREE.Texture);
      (tex as THREE.Texture).dispose();
    }
  }
  mat.dispose();
}

function disposeObjectTree(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (mesh.geometry) {
      geometries.add(mesh.geometry);
    }
    if (mesh.material) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        materials.add(m);
      }
    }
  });

  for (const geo of geometries) {
    geo.dispose();
  }
  for (const mat of materials) {
    disposeMaterialAndTextures(mat, textures);
  }
  while (root.children.length > 0) {
    root.remove(root.children[0]);
  }
}

function styleGlbSceneAndCollectRefs(
  root: THREE.Object3D,
  refs: GlbCarRefs,
  flashTargets: FlashTarget[],
  flashSeen: Set<THREE.Material>,
): void {
  const styledMaterials = new Set<THREE.Material>();

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.material) return;

    const meshName = mesh.name || '';
    const isBlurOverlay = /RIM_BLUR|GEO_RIM_STATIC/i.test(meshName);
    if (isBlurOverlay) {
      mesh.visible = false;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      return;
    }

    // Strict iPad 60fps shadow policy: only exterior car body shell casts shadow
    const isMainBodyShell =
      /exterior_SUB0|GEO_DOOR_L_EXT_Carpaint|GEO_DOOR_R_EXT_Carpaint/i.test(meshName) ||
      /LOD_A_(BODY|HOOD|BOOT|DOOR_LEFT|DOOR_RIGHT|FRONTBUMPER|REARBUMPER)_mm_ext/i.test(meshName) ||
      /^(Body|Door-left|Door-right|spoiler)_(Body|Darker[_ ]Parts|Carbon|Silver)_0$/i.test(meshName);
    mesh.castShadow = isMainBodyShell;
    mesh.receiveShadow = isMainBodyShell;

    const isSvjRearLight = /LOD_A_BRAKES_|LOD_A_REARBUMPER_mm_lights/i.test(meshName);
    const isSvjFrontLight = /LOD_A_FRONTBUMPER_mm_lights/i.test(meshName);

    const origMats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const nextMats: THREE.Material[] = [];

    for (let mi = 0; mi < origMats.length; mi++) {
      let mat = origMats[mi];
      let std = mat as THREE.MeshStandardMaterial;
      const mName = std.name || '';
      const combined = `${meshName} ${mName}`;

      // Clone SVJ shared lights material per front/rear cluster so brake glow does not light up headlights
      if (isSvjRearLight && /svj_lights/i.test(mName)) {
        const cloned = std.clone();
        if (cloned.map) {
          cloned.map.colorSpace = THREE.SRGBColorSpace;
          cloned.map.needsUpdate = true;
        }
        cloned.emissive = new THREE.Color(0xff1420);
        cloned.emissiveIntensity = 0.85;
        cloned.toneMapped = false;
        cloned.envMapIntensity = 1.0;
        mat = cloned;
        std = cloned;
        styledMaterials.add(mat);
        if (!refs.brakeLightMats.includes(std)) {
          refs.brakeLightMats.push(std);
        }
      } else if (isSvjFrontLight && /svj_lights/i.test(mName)) {
        const cloned = std.clone();
        if (cloned.map) {
          cloned.map.colorSpace = THREE.SRGBColorSpace;
          cloned.map.needsUpdate = true;
        }
        cloned.emissive = new THREE.Color(0xeef6ff);
        cloned.emissiveIntensity = 1.6;
        cloned.toneMapped = false;
        cloned.envMapIntensity = 1.0;
        mat = cloned;
        std = cloned;
        styledMaterials.add(mat);
        if (!refs.frontLightMats.includes(std)) {
          refs.frontLightMats.push(std);
        }
      } else if (!styledMaterials.has(mat)) {
        styledMaterials.add(mat);

        // Ensure color textures decode in sRGB without ever replacing original materials or maps
        if (std.map) {
          std.map.colorSpace = THREE.SRGBColorSpace;
          std.map.needsUpdate = true;
        }
        if (std.emissiveMap) {
          std.emissiveMap.colorSpace = THREE.SRGBColorSpace;
          std.emissiveMap.needsUpdate = true;
        }

        if (/Carpaint|svj_ext|^Body$|^Darker[_ ]Parts$|^Silver$/i.test(combined)) {
          std.envMapIntensity = 1.45;
        } else if (/Windows|Windshield|INT_Glass|Glass_Emissive|car_windows|^Glass$|^Headlight_glass$|^Tail-light-glass/i.test(combined)) {
          std.envMapIntensity = 1.55;
        } else if (/EXT_RIM|GEO_RIM|svj_wheel|^Rims$/i.test(combined)) {
          std.envMapIntensity = 1.35;
        } else if (/TIRE|Tyre|tyre_tread|^Tire$/i.test(combined)) {
          std.envMapIntensity = 0.35;
        } else if (/Emissive_Light_Front|AUX_LIGHT|^L0_|^L1_|ST_FRONT|Headlights-light|Headlights-Lights/i.test(combined)) {
          std.emissiveIntensity = /Headlights-/i.test(combined) ? 2.0 : 2.4;
          std.toneMapped = false;
          std.envMapIntensity = 1.0;
          if (!refs.frontLightMats.includes(std)) {
            refs.frontLightMats.push(std);
          }
        } else if (/Emissive_Light_Rear|RAIN_LIGHTS|^B0_|ST_REAR|Brake-lights|Tail-light-LIGHT/i.test(combined)) {
          if (/Brake-lights|Tail-light-LIGHT/i.test(combined) && std.emissive && std.emissive.getHex() === 0) {
            std.emissive.setHex(0xff1420);
          }
          std.emissiveIntensity = 0.85;
          std.toneMapped = false;
          std.envMapIntensity = 1.0;
          if (!refs.brakeLightMats.includes(std)) {
            refs.brakeLightMats.push(std);
          }
        } else if (/DISC|EXT_Disc|car_rotor|Brake_rotor/i.test(combined)) {
          std.emissive = new THREE.Color(0xff4210);
          std.emissiveIntensity = 0;
          std.envMapIntensity = 1.05;
          if (!refs.brakeDiscMats.includes(std)) {
            refs.brakeDiscMats.push(std);
          }
        } else if (/CALIPER|EXALTS|EXALST|svj_misc/i.test(combined)) {
          std.envMapIntensity = 1.15;
        } else if (/Carbon/i.test(combined)) {
          std.envMapIntensity = 1.25;
        } else if (/COCKPIT|Steer|BELT|NET|WIPER|INT_|svj_cab|car_chassis|Interior/i.test(combined)) {
          std.envMapIntensity = 0.5;
        } else {
          std.envMapIntensity = 0.95;
        }
      }

      nextMats.push(mat);

      if (mat.transparent) continue;
      if (!flashSeen.has(mat)) {
        flashSeen.add(mat);
        flashTargets.push({
          mat,
          baseTransparent: mat.transparent,
          baseOpacity: mat.opacity,
        });
      }
      if (
        std.isMeshStandardMaterial &&
        !refs.brakeLightMats.includes(std) &&
        !refs.brakeDiscMats.includes(std) &&
        !refs.frontLightMats.includes(std) &&
        !refs.flashEmissiveMats.includes(std)
      ) {
        refs.flashEmissiveMats.push(std);
      }
    }

    if (Array.isArray(mesh.material)) {
      mesh.material = nextMats;
    } else if (nextMats[0] !== mesh.material) {
      mesh.material = nextMats[0];
    }
  });
}

function extractSvjWheelRigs(
  modelRoot: THREE.Object3D,
  calibrationRoot: THREE.Object3D,
  wheelAnchor: THREE.Group,
  refs: GlbCarRefs,
): GlbWheelRig[] {
  const candidates: THREE.Object3D[] = [];
  const seenRoots = new Set<THREE.Object3D>();
  modelRoot.traverse((obj) => {
    if (obj === modelRoot) return;
    if (!/BRAKE_CALIPER_FRONT_LEFT_mm_misc/i.test(obj.name || '')) return;
    // Skip child primitives if parent group already matched
    let p = obj.parent;
    while (p && p !== modelRoot) {
      if (seenRoots.has(p)) return;
      p = p.parent;
    }
    seenRoots.add(obj);
    candidates.push(obj);
  });

  if (candidates.length < 4) return [];

  const wheelBox = new THREE.Box3();
  const wheelCenter = new THREE.Vector3();
  const wheelSize = new THREE.Vector3();

  // Classify 4 assemblies into [FL (x>=0,z>=0), FR (x<0,z>=0), RL (x>=0,z<0), RR (x<0,z<0)]
  const slotted: Array<{ node: THREE.Object3D; center: THREE.Vector3; size: THREE.Vector3 } | null> = [
    null,
    null,
    null,
    null,
  ];
  for (const node of candidates) {
    wheelBox.setFromObject(node);
    wheelBox.getCenter(wheelCenter);
    wheelBox.getSize(wheelSize);
    const isFront = wheelCenter.z >= 0;
    const isLeft = wheelCenter.x >= 0;
    const slotIdx = (isFront ? 0 : 2) + (isLeft ? 0 : 1);
    if (!slotted[slotIdx]) {
      slotted[slotIdx] = { node, center: wheelCenter.clone(), size: wheelSize.clone() };
    }
  }

  if (slotted.some((s) => s === null)) return [];

  const wheelRigs: GlbWheelRig[] = [];
  for (let i = 0; i < 4; i++) {
    const item = slotted[i]!;
    const steerPivot = new THREE.Group();
    steerPivot.name = `svj-wheel-steer-${i}`;
    steerPivot.position.copy(item.center);
    wheelAnchor.add(steerPivot);

    const spinPivot = new THREE.Group();
    spinPivot.name = `svj-wheel-spin-${i}`;
    steerPivot.add(spinPivot);

    wheelAnchor.updateMatrixWorld(true);
    calibrationRoot.updateMatrixWorld(true);

    const childMeshes = [...item.node.children];
    if (childMeshes.length > 0) {
      for (const child of childMeshes) {
        const mesh = child as THREE.Mesh;
        const matName = !Array.isArray(mesh.material) && mesh.material ? mesh.material.name || '' : '';
        if (/svj_misc/i.test(matName)) {
          steerPivot.attach(child);
        } else {
          spinPivot.attach(child);
        }
      }
    } else {
      spinPivot.attach(item.node);
    }

    wheelRigs.push({
      steerPivot,
      spinPivot,
      steerable: i < 2,
    });
    refs.wheelCoords[i] = {
      x: item.center.x,
      z: item.center.z,
      radius: clamp(item.size.y * 0.5, 0.24, 0.45),
    };
  }

  return wheelRigs;
}

function extractChironWheelRigs(
  modelRoot: THREE.Object3D,
  calibrationRoot: THREE.Object3D,
  wheelAnchor: THREE.Group,
  refs: GlbCarRefs,
): GlbWheelRig[] {
  const wheelNames = ['Wheel-FL', 'Wheel-FR', 'Wheel-BL', 'Wheel-BR'] as const;
  const wheelBox = new THREE.Box3();
  const wheelCenter = new THREE.Vector3();
  const wheelSize = new THREE.Vector3();

  // Classify 4 wheels by calibrated position into [FL (x>=0,z>=0), FR (x<0,z>=0), RL (x>=0,z<0), RR (x<0,z<0)]
  const slotted: Array<{ node: THREE.Object3D; center: THREE.Vector3; size: THREE.Vector3 } | null> = [
    null,
    null,
    null,
    null,
  ];
  for (const name of wheelNames) {
    const node = modelRoot.getObjectByName(name);
    if (!node) continue;
    wheelBox.setFromObject(node);
    wheelBox.getCenter(wheelCenter);
    wheelBox.getSize(wheelSize);
    const isFront = wheelCenter.z >= 0;
    const isLeft = wheelCenter.x >= 0;
    const slotIdx = (isFront ? 0 : 2) + (isLeft ? 0 : 1);
    if (!slotted[slotIdx]) {
      slotted[slotIdx] = { node, center: wheelCenter.clone(), size: wheelSize.clone() };
    }
  }

  if (slotted.some((s) => s === null)) return [];

  // Collect 4 brake/caliper groups and match each to nearest wheel in XZ
  const brakeGroups: THREE.Object3D[] = [];
  const seenBrake = new Set<THREE.Object3D>();
  modelRoot.traverse((obj) => {
    if (obj === modelRoot) return;
    if (!/^Brake_rotor_/i.test(obj.name || '')) return;
    let p = obj.parent;
    while (p && p !== modelRoot) {
      if (seenBrake.has(p)) return;
      p = p.parent;
    }
    seenBrake.add(obj);
    brakeGroups.push(obj);
  });

  const matchedBrakeBySlot: Array<THREE.Object3D | null> = [null, null, null, null];
  const tmpCenter = new THREE.Vector3();
  for (const bg of brakeGroups) {
    wheelBox.setFromObject(bg);
    wheelBox.getCenter(tmpCenter);
    let bestSlot = -1;
    let bestDistSq = Infinity;
    for (let i = 0; i < 4; i++) {
      if (matchedBrakeBySlot[i]) continue;
      const wc = slotted[i]!.center;
      const dx = tmpCenter.x - wc.x;
      const dz = tmpCenter.z - wc.z;
      const distSq = dx * dx + dz * dz;
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        bestSlot = i;
      }
    }
    if (bestSlot >= 0) {
      matchedBrakeBySlot[bestSlot] = bg;
    }
  }

  const wheelRigs: GlbWheelRig[] = [];
  for (let i = 0; i < 4; i++) {
    const item = slotted[i]!;
    const steerPivot = new THREE.Group();
    steerPivot.name = `chiron-wheel-steer-${i}`;
    steerPivot.position.copy(item.center);
    wheelAnchor.add(steerPivot);

    const spinPivot = new THREE.Group();
    spinPivot.name = `chiron-wheel-spin-${i}`;
    steerPivot.add(spinPivot);

    wheelAnchor.updateMatrixWorld(true);
    calibrationRoot.updateMatrixWorld(true);

    spinPivot.attach(item.node);

    const brakeGroup = matchedBrakeBySlot[i];
    if (brakeGroup) {
      const children = [...brakeGroup.children];
      if (children.length > 0) {
        for (const child of children) {
          const mesh = child as THREE.Mesh;
          const matName =
            !Array.isArray(mesh.material) && mesh.material ? mesh.material.name || '' : '';
          if (/Caliper/i.test(child.name || '') || /Caliper/i.test(matName)) {
            steerPivot.attach(child);
          } else {
            spinPivot.attach(child);
          }
        }
      } else {
        steerPivot.attach(brakeGroup);
      }
    }

    wheelRigs.push({
      steerPivot,
      spinPivot,
      steerable: i < 2,
    });
    refs.wheelCoords[i] = {
      x: item.center.x,
      z: item.center.z,
      radius: clamp(item.size.y * 0.5, 0.24, 0.45),
    };
  }

  return wheelRigs;
}

function loadAndIntegrateCarGlb(
  spec: CarVisualModelSpec,
  loadToken: number,
  isCurrentToken: (token: number) => boolean,
  glbChassisGroup: THREE.Group,
  glbWheelsGroup: THREE.Group,
  exhaustGroup: THREE.Group,
  exhaustFlames: { leftFlame: THREE.Mesh; rightFlame: THREE.Mesh },
  refs: GlbCarRefs,
  baseFlashCount: number,
  flashTargets: FlashTarget[],
  flashSeen: Set<THREE.Material>,
  onLoaded: () => void,
): void {
  if (typeof window === 'undefined') return;

  const dracoLoader = new DRACOLoader();
  dracoLoader.setDecoderPath(DRACO_DECODER_PATH);
  const loader = new GLTFLoader();
  loader.setDRACOLoader(dracoLoader);

  loader.load(
    spec.modelUrl,
    (gltf) => {
      try {
        const modelRoot = gltf.scene;
        if (!isCurrentToken(loadToken)) {
          disposeObjectTree(modelRoot);
          return;
        }

        // Dispose any previously loaded GLB vehicle and reset GLB refs/flash entries cleanly
        disposeObjectTree(glbChassisGroup);
        disposeObjectTree(glbWheelsGroup);
        flashTargets.length = baseFlashCount;
        flashSeen.clear();
        for (const t of flashTargets) {
          flashSeen.add(t.mat);
        }
        refs.wheelRigs = [];
        refs.brakeLightMats = [];
        refs.frontLightMats = [];
        refs.brakeDiscMats = [];
        refs.flashEmissiveMats = [];
        refs.glbLoaded = false;

        // Calibrate inside an origin-aligned root before attaching to moving car groups
        const calibrationRoot = new THREE.Group();
        calibrationRoot.add(modelRoot);
        calibrationRoot.updateMatrixWorld(true);

        const initialBox = new THREE.Box3().setFromObject(modelRoot);
        const initialSize = new THREE.Vector3();
        initialBox.getSize(initialSize);

        if (initialSize.x > initialSize.z) {
          modelRoot.rotation.y = Math.PI / 2;
          calibrationRoot.updateMatrixWorld(true);
          initialBox.setFromObject(modelRoot);
          initialBox.getSize(initialSize);
        }

        // Ensure front faces +Z by checking front/rear wheels or front/rear bumpers/lights
        const wfCheck =
          modelRoot.getObjectByName(GLB_WHEEL_NODES[0]) ??
          modelRoot.getObjectByName('LOD_A_FRONTBUMPER_mm_ext') ??
          modelRoot.getObjectByName('Headlight') ??
          modelRoot.getObjectByName('Wheel-FL');
        const wrCheck =
          modelRoot.getObjectByName(GLB_WHEEL_NODES[2]) ??
          modelRoot.getObjectByName('LOD_A_REARBUMPER_mm_ext') ??
          modelRoot.getObjectByName('Tail-light') ??
          modelRoot.getObjectByName('Wheel-BL');
        if (wfCheck && wrCheck) {
          const wfBox = new THREE.Box3().setFromObject(wfCheck);
          const wrBox = new THREE.Box3().setFromObject(wrCheck);
          const wfZ = (wfBox.min.z + wfBox.max.z) * 0.5;
          const wrZ = (wrBox.min.z + wrBox.max.z) * 0.5;
          if (wfZ < wrZ) {
            modelRoot.rotation.y += Math.PI;
            calibrationRoot.updateMatrixWorld(true);
            initialBox.setFromObject(modelRoot);
            initialBox.getSize(initialSize);
          }
        }

        const targetLen = spec.targetLengthM > 1 ? spec.targetLengthM : 4.55;
        const scaleFactor = targetLen / Math.max(initialSize.z, 0.001);
        modelRoot.scale.multiplyScalar(scaleFactor);
        calibrationRoot.updateMatrixWorld(true);

        const scaledBox = new THREE.Box3().setFromObject(modelRoot);
        modelRoot.position.set(
          -(scaledBox.min.x + scaledBox.max.x) * 0.5,
          -scaledBox.min.y,
          -(scaledBox.min.z + scaledBox.max.z) * 0.5,
        );
        calibrationRoot.updateMatrixWorld(true);

        // Hide AC blur-rim overlays before measuring wheel bounding boxes
        modelRoot.traverse((obj) => {
          if (/RIM_BLUR|GEO_RIM_STATIC/i.test(obj.name)) {
            obj.visible = false;
          }
        });

        // Build detached origin anchor for wheel pivots so attach() keeps calibrated positions
        const wheelAnchor = new THREE.Group();
        let wheelRigs: GlbWheelRig[] = [];
        const wheelBox = new THREE.Box3();
        const wheelCenter = new THREE.Vector3();
        const wheelSize = new THREE.Vector3();

        for (let i = 0; i < GLB_WHEEL_NODES.length; i++) {
          const wheelNode = modelRoot.getObjectByName(GLB_WHEEL_NODES[i]);
          if (!wheelNode) continue;

          const discNode = modelRoot.getObjectByName(GLB_DISC_NODES[i]);
          const suspNode = modelRoot.getObjectByName(GLB_SUSP_NODES[i]);

          wheelBox.setFromObject(wheelNode);
          wheelBox.getCenter(wheelCenter);
          wheelBox.getSize(wheelSize);

          const steerPivot = new THREE.Group();
          steerPivot.name = `glb-wheel-steer-${GLB_WHEEL_NODES[i]}`;
          steerPivot.position.copy(wheelCenter);
          wheelAnchor.add(steerPivot);

          const spinPivot = new THREE.Group();
          spinPivot.name = `glb-wheel-spin-${GLB_WHEEL_NODES[i]}`;
          steerPivot.add(spinPivot);

          wheelAnchor.updateMatrixWorld(true);
          calibrationRoot.updateMatrixWorld(true);

          spinPivot.attach(wheelNode);
          if (discNode) spinPivot.attach(discNode);
          if (suspNode) steerPivot.attach(suspNode);

          wheelRigs.push({
            steerPivot,
            spinPivot,
            steerable: i < 2,
          });
          refs.wheelCoords[i] = {
            x: wheelCenter.x,
            z: wheelCenter.z,
            radius: clamp(wheelSize.y * 0.5, 0.24, 0.45),
          };
        }

        if (wheelRigs.length === 0) {
          wheelRigs = extractSvjWheelRigs(modelRoot, calibrationRoot, wheelAnchor, refs);
        }
        if (wheelRigs.length === 0) {
          wheelRigs = extractChironWheelRigs(modelRoot, calibrationRoot, wheelAnchor, refs);
        }

        // Calibrate exhaust backfire flame placement across Porsche / SVJ / Chiron
        const exhaustNode =
          modelRoot.getObjectByName('GEO_EXALST') ??
          modelRoot.getObjectByName('LOD_A_EXHAUST_mm_ext') ??
          modelRoot.getObjectByName('Plastic-parts_exhaust_0');
        if (exhaustNode) {
          const exBox = new THREE.Box3().setFromObject(exhaustNode);
          const exCenter = new THREE.Vector3();
          const exSize = new THREE.Vector3();
          exBox.getCenter(exCenter);
          exBox.getSize(exSize);
          const tipZ = exBox.min.z - 0.02;
          const tipY =
            exhaustNode.name === 'Plastic-parts_exhaust_0'
              ? exBox.min.y + 0.08
              : exBox.min.y + Math.min(0.14, exSize.y * 0.35);
          const pipeSpread =
            exhaustNode.name === 'Plastic-parts_exhaust_0'
              ? 0.16
              : exhaustNode.name === 'LOD_A_EXHAUST_mm_ext'
                ? 0.14
                : 0.11;
          exhaustFlames.leftFlame.position.set(exCenter.x + pipeSpread, tipY, tipZ);
          exhaustFlames.rightFlame.position.set(exCenter.x - pipeSpread, tipY, tipZ);
        } else {
          exhaustFlames.leftFlame.position.set(0.14, 0.24, scaledBox.min.z - 0.03);
          exhaustFlames.rightFlame.position.set(-0.14, 0.24, scaledBox.min.z - 0.03);
        }

        styleGlbSceneAndCollectRefs(modelRoot, refs, flashTargets, flashSeen);
        styleGlbSceneAndCollectRefs(wheelAnchor, refs, flashTargets, flashSeen);

        // Move calibrated body and wheels into live car rig
        glbChassisGroup.add(modelRoot);
        while (wheelAnchor.children.length > 0) {
          glbWheelsGroup.add(wheelAnchor.children[0]);
        }

        refs.wheelRigs = wheelRigs;
        refs.glbLoaded = true;
        exhaustGroup.visible = false;
        onLoaded();
      } catch (err) {
        console.warn(`[carMeshBuilder] Failed to integrate ${spec.modelUrl}, keeping procedural fallback:`, err);
      } finally {
        dracoLoader.dispose();
      }
    },
    undefined,
    (err) => {
      console.warn(`[carMeshBuilder] Failed to load ${spec.modelUrl}, keeping procedural fallback:`, err);
      dracoLoader.dispose();
    },
  );
}

export function buildCarMesh(): CarVisual {
  const group = new THREE.Group();
  group.name = 'player-car-992-gt3rs';

  const chassisGroup = new THREE.Group();
  chassisGroup.name = 'gt3rs-chassis';
  group.add(chassisGroup);

  const fallbackChassisGroup = new THREE.Group();
  fallbackChassisGroup.name = 'gt3rs-fallback-chassis';
  chassisGroup.add(fallbackChassisGroup);

  const fallbackWheelsGroup = new THREE.Group();
  fallbackWheelsGroup.name = 'gt3rs-fallback-wheels';
  group.add(fallbackWheelsGroup);

  const glbChassisGroup = new THREE.Group();
  glbChassisGroup.name = 'gt3rs-glb-chassis';
  glbChassisGroup.visible = false;
  chassisGroup.add(glbChassisGroup);

  const glbWheelsGroup = new THREE.Group();
  glbWheelsGroup.name = 'gt3rs-glb-wheels';
  glbWheelsGroup.visible = false;
  group.add(glbWheelsGroup);

  const exhaustRig = createExhaustFlameRig();
  chassisGroup.add(exhaustRig.group);

  const carbonTextures = createCarbonTextures();
  const discTextures = createBrakeDiscTexture();

  // Weissach Ice Grey Metallic paint + clearcoat reflections
  const iceGreyMat = new THREE.MeshPhysicalMaterial({
    color: 0xd6dce3,
    metalness: 0.42,
    roughness: 0.14,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    envMapIntensity: 1.55,
  });

  const carbonMat = new THREE.MeshPhysicalMaterial({
    color: carbonTextures ? 0xffffff : 0x181c24,
    map: carbonTextures?.map ?? null,
    roughnessMap: carbonTextures?.roughnessMap ?? null,
    bumpMap: carbonTextures?.bumpMap ?? null,
    bumpScale: 0.004,
    roughness: 0.38,
    metalness: 0.24,
    clearcoat: 0.65,
    clearcoatRoughness: 0.12,
    envMapIntensity: 1.25,
  });

  const darkAccentTrimMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.34,
    metalness: 0.45,
    envMapIntensity: 1.2,
  });

  const canopyGlassMat = new THREE.MeshPhysicalMaterial({
    color: 0x091320,
    metalness: 0.12,
    roughness: 0.04,
    clearcoat: 1.0,
    clearcoatRoughness: 0.03,
    reflectivity: 0.96,
    envMapIntensity: 1.6,
  });

  const headlightLensMat = new THREE.MeshPhysicalMaterial({
    color: 0xf0f6ff,
    transparent: true,
    opacity: 0.26,
    roughness: 0.04,
    metalness: 0.05,
    clearcoat: 1.0,
    clearcoatRoughness: 0.02,
    depthWrite: false,
    envMapIntensity: 1.45,
  });

  const tireMat = new THREE.MeshStandardMaterial({
    color: 0x14171d,
    roughness: 0.88,
    metalness: 0.04,
  });

  const forgedWheelMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.22,
    metalness: 0.86,
    envMapIntensity: 1.35,
  });

  const brakeDiscMat = new THREE.MeshStandardMaterial({
    color: discTextures ? 0xffffff : 0x5c636e,
    map: discTextures?.map ?? null,
    roughnessMap: discTextures?.roughnessMap ?? null,
    roughness: 0.34,
    metalness: 0.78,
    emissive: new THREE.Color(0xff4210),
    emissiveIntensity: 0,
  });

  const yellowCaliperMat = new THREE.MeshPhysicalMaterial({
    color: 0xffd000,
    roughness: 0.20,
    metalness: 0.22,
    clearcoat: 0.9,
    clearcoatRoughness: 0.10,
  });

  const drlMat = new THREE.MeshStandardMaterial({
    color: 0xf4f9ff,
    emissive: new THREE.Color(0xdcefff),
    emissiveIntensity: 3.4,
    roughness: 0.1,
    toneMapped: false,
  });

  const tailLightMat = new THREE.MeshStandardMaterial({
    color: 0xff1c2d,
    emissive: new THREE.Color(0xff1124),
    emissiveIntensity: 0.85,
    roughness: 0.12,
    toneMapped: false,
  });

  // --- Batched Chassis Geometry Groups (9 draw calls total; only 2 shadow-casting) ---
  const bodyGeo = create992BodyGeometry();
  const fenderGeo = create992SideFenderGeometry();
  const rearHipGeo = new THREE.SphereGeometry(0.46, 16, 10);
  rearHipGeo.scale(0.42, 0.62, 1.52);
  const mirrorPodGeo = new THREE.SphereGeometry(0.068, 12, 8);
  mirrorPodGeo.scale(1.24, 0.70, 1.56);

  const paintParts: GeometryPart[] = [
    { geo: bodyGeo },
    { geo: fenderGeo, matrix: makeTransformMatrix(0.755, 0, 0) },
    { geo: fenderGeo, matrix: makeTransformMatrix(-0.755, 0, 0) },
  ];
  for (const side of [1, -1] as const) {
    paintParts.push({
      geo: rearHipGeo,
      matrix: makeTransformMatrix(side * 0.81, 0.59, -1.24, 0, side * 0.06, 0),
    });
    paintParts.push({
      geo: mirrorPodGeo,
      matrix: makeTransformMatrix(side * 0.862, 0.776, 0.54, 0, side * -0.16, 0),
    });
  }
  const bodyPaintMesh = new THREE.Mesh(mergeGeometryParts(paintParts, false), iceGreyMat);
  bodyPaintMesh.castShadow = true;
  bodyPaintMesh.receiveShadow = true;
  fallbackChassisGroup.add(bodyPaintMesh);
  bodyGeo.dispose();
  fenderGeo.dispose();
  rearHipGeo.dispose();
  mirrorPodGeo.dispose();

  // Wing mainplane + pylons + endplates (merged shadow caster #2)
  const mainWingGeo = createWingAirfoilGeometry(1.88, 0.30, 0.035);
  const pylonGeo = create992SwanNeckPylonGeometry();
  const endplateGeo = create992EndplateGeometry();
  const wingShadowMesh = new THREE.Mesh(
    mergeGeometryParts([
      { geo: mainWingGeo, matrix: makeTransformMatrix(0, 1.245, -1.96, 0.06, 0, 0) },
      { geo: pylonGeo, matrix: makeTransformMatrix(0.36, 0, 0) },
      { geo: pylonGeo, matrix: makeTransformMatrix(-0.36, 0, 0) },
      { geo: endplateGeo, matrix: makeTransformMatrix(0.955, 0, 0) },
      { geo: endplateGeo, matrix: makeTransformMatrix(-0.955, 0, 0) },
    ]),
    carbonMat,
  );
  wingShadowMesh.castShadow = true;
  wingShadowMesh.receiveShadow = false;
  fallbackChassisGroup.add(wingShadowMesh);
  mainWingGeo.dispose();
  pylonGeo.dispose();
  endplateGeo.dispose();

  // Dynamic upper active wing flap (DRS / Airbrake)
  const activeWingFlapGroup = new THREE.Group();
  activeWingFlapGroup.position.set(0, 1.34, -2.07);
  const upperFlapGeo = createWingAirfoilGeometry(1.86, 0.22, 0.025);
  const drsPodGeo = new THREE.BoxGeometry(0.06, 0.038, 0.12);
  const activeWingFlapMesh = new THREE.Mesh(
    mergeGeometryParts([
      { geo: upperFlapGeo, matrix: makeTransformMatrix(0, 0, -0.055) },
      { geo: drsPodGeo, matrix: makeTransformMatrix(0, -0.025, 0.01) },
    ]),
    carbonMat,
  );
  activeWingFlapMesh.castShadow = false;
  activeWingFlapMesh.receiveShadow = false;
  activeWingFlapGroup.add(activeWingFlapMesh);
  fallbackChassisGroup.add(activeWingFlapGroup);
  upperFlapGeo.dispose();
  drsPodGeo.dispose();

  // Static carbon trim (hood, roof, fins, splitter, canards, louvers, skirts, stalks, diffuser)
  const carbonHoodGeo = new THREE.BoxGeometry(0.92, 0.025, 0.96);
  const sDuctSpineGeo = new THREE.BoxGeometry(0.055, 0.038, 0.34);
  const carbonRoofGeo = new THREE.BoxGeometry(0.90, 0.026, 0.96);
  const roofFinGeo = new THREE.BoxGeometry(0.024, 0.044, 0.86);
  const splitterGeo = new THREE.BoxGeometry(1.94, 0.032, 0.62);
  const wingletGeo = new THREE.BoxGeometry(0.034, 0.095, 0.44);
  const canardGeo = new THREE.BoxGeometry(0.14, 0.016, 0.24);
  const louverGeo = new THREE.BoxGeometry(0.16, 0.014, 0.032);
  const skirtGeo = new THREE.BoxGeometry(0.13, 0.032, 1.98);
  const stalkGeo = new THREE.BoxGeometry(0.145, 0.022, 0.048);
  const diffuserFloorGeo = new THREE.BoxGeometry(1.48, 0.04, 0.48);
  const finGeo = new THREE.BoxGeometry(0.022, 0.14, 0.44);

  const carbonParts: GeometryPart[] = [
    { geo: carbonHoodGeo, matrix: makeTransformMatrix(0, 0.565, 1.44, 0.215, 0, 0) },
    { geo: sDuctSpineGeo, matrix: makeTransformMatrix(0, 0.584, 1.48, 0.22, 0, 0) },
    { geo: carbonRoofGeo, matrix: makeTransformMatrix(0, 1.198, -0.22, -0.055, 0, 0) },
    { geo: splitterGeo, matrix: makeTransformMatrix(0, 0.105, 1.98) },
    { geo: diffuserFloorGeo, matrix: makeTransformMatrix(0, 0.165, -1.94, 0.25, 0, 0) },
  ];
  for (let i = 0; i < 6; i++) {
    carbonParts.push({ geo: finGeo, matrix: makeTransformMatrix(-0.60 + i * 0.24, 0.17, -1.97) });
  }
  for (const side of [1, -1] as const) {
    carbonParts.push({ geo: roofFinGeo, matrix: makeTransformMatrix(side * 0.33, 1.216, -0.24, -0.055, 0, 0) });
    carbonParts.push({ geo: wingletGeo, matrix: makeTransformMatrix(side * 0.96, 0.145, 1.93, 0, 0, side * -0.08) });
    carbonParts.push({ geo: canardGeo, matrix: makeTransformMatrix(side * 0.86, 0.27, 2.02, 0.12, side * 0.24, side * 0.22) });
    carbonParts.push({ geo: skirtGeo, matrix: makeTransformMatrix(side * 0.85, 0.115, 0.08) });
    carbonParts.push({ geo: stalkGeo, matrix: makeTransformMatrix(side * 0.782, 0.755, 0.56, 0, side * -0.18, side * 0.24) });
    for (let k = 0; k < 6; k++) {
      carbonParts.push({
        geo: louverGeo,
        matrix: makeTransformMatrix(side * 0.785, 0.722 - k * 0.008, 1.56 - k * 0.068, 0.38, 0, side * -0.14),
      });
    }
  }
  const carbonTrimMesh = new THREE.Mesh(mergeGeometryParts(carbonParts, false), carbonMat);
  carbonTrimMesh.castShadow = false;
  carbonTrimMesh.receiveShadow = false;
  fallbackChassisGroup.add(carbonTrimMesh);
  for (const g of [
    carbonHoodGeo,
    sDuctSpineGeo,
    carbonRoofGeo,
    roofFinGeo,
    splitterGeo,
    wingletGeo,
    canardGeo,
    louverGeo,
    skirtGeo,
    stalkGeo,
    diffuserFloorGeo,
    finGeo,
  ]) {
    g.dispose();
  }

  // Dark accent trim + titanium dual exhausts + crimson Weissach stripes (1 vertex-colored draw call)
  const sDuctVentGeo = new THREE.BoxGeometry(0.28, 0.032, 0.30);
  const centerGrilleGeo = new THREE.BoxGeometry(0.84, 0.12, 0.10);
  const sideIntakeGeo = new THREE.BoxGeometry(0.32, 0.13, 0.10);
  const sideBladeGeo = new THREE.BoxGeometry(0.036, 0.44, 0.13);
  const doorIntakeGeo = new THREE.BoxGeometry(0.04, 0.26, 0.42);
  const bowlGeo = new THREE.CylinderGeometry(0.125, 0.115, 0.045, 16);
  const rearBarTroughGeo = new THREE.BoxGeometry(1.68, 0.064, 0.04);
  const deckSlatGeo = new THREE.BoxGeometry(0.016, 0.022, 0.34);
  const rearGrilleGeo = new THREE.BoxGeometry(0.46, 0.16, 0.05);
  const epStripeGeo = new THREE.BoxGeometry(0.014, 0.028, 0.38);
  const exhaustOuterGeo = new THREE.CylinderGeometry(0.058, 0.058, 0.18, 16);
  exhaustOuterGeo.rotateX(Math.PI / 2);
  const exhaustInnerGeo = new THREE.CylinderGeometry(0.046, 0.046, 0.04, 14);
  exhaustInnerGeo.rotateX(Math.PI / 2);
  const frontWellGeo = new THREE.CylinderGeometry(
    FRONT_WHEEL_RADIUS + 0.068,
    FRONT_WHEEL_RADIUS + 0.068,
    0.385,
    18,
    1,
    true,
    0,
    Math.PI,
  );
  frontWellGeo.rotateZ(Math.PI / 2);
  const rearWellGeo = new THREE.CylinderGeometry(
    REAR_WHEEL_RADIUS + 0.068,
    REAR_WHEEL_RADIUS + 0.068,
    0.445,
    18,
    1,
    true,
    0,
    Math.PI,
  );
  rearWellGeo.rotateZ(Math.PI / 2);
  const frontFlareGeo = new THREE.TorusGeometry(FRONT_WHEEL_RADIUS + 0.088, 0.026, 8, 20, Math.PI * 1.08);
  frontFlareGeo.rotateY(Math.PI / 2);
  const rearFlareGeo = new THREE.TorusGeometry(REAR_WHEEL_RADIUS + 0.088, 0.026, 8, 20, Math.PI * 1.08);
  rearFlareGeo.rotateY(Math.PI / 2);

  const trimParts: GeometryPart[] = [
    { geo: centerGrilleGeo, matrix: makeTransformMatrix(0, 0.21, 2.18), color: 0x0a0d12 },
    { geo: rearBarTroughGeo, matrix: makeTransformMatrix(0, 0.695, -2.075), color: 0x10141b },
  ];
  for (let i = -4; i <= 4; i++) {
    if (i === 0) continue;
    trimParts.push({ geo: deckSlatGeo, matrix: makeTransformMatrix(i * 0.072, 0.832, -1.60), color: 0x10141b });
  }
  for (const side of [1, -1] as const) {
    trimParts.push({ geo: sDuctVentGeo, matrix: makeTransformMatrix(side * 0.19, 0.578, 1.48, 0.22, 0, 0), color: 0x080a0e });
    trimParts.push({ geo: sideIntakeGeo, matrix: makeTransformMatrix(side * 0.64, 0.22, 2.09, 0, side * 0.24, 0), color: 0x080a0e });
    trimParts.push({ geo: sideBladeGeo, matrix: makeTransformMatrix(side * 0.935, 0.38, 0.92, 0, side * 0.08, 0), color: 0x10141b });
    trimParts.push({ geo: doorIntakeGeo, matrix: makeTransformMatrix(side * 0.875, 0.42, -0.58), color: 0x080a0e });
    trimParts.push({
      geo: bowlGeo,
      matrix: makeTransformMatrix(side * 0.65, 0.56, 1.76, 0.56, side * 0.24, side * -0.14, 0.84, 1.0, 1.18),
      color: 0x10141b,
    });
    trimParts.push({ geo: rearGrilleGeo, matrix: makeTransformMatrix(side * 0.60, 0.45, -2.06, 0, side * -0.14, 0), color: 0x080a0e });
    trimParts.push({ geo: epStripeGeo, matrix: makeTransformMatrix(side * 0.968, 1.385, -2.03), color: 0xd91e2a });
    trimParts.push({ geo: exhaustOuterGeo, matrix: makeTransformMatrix(side * 0.095, 0.225, -2.06), color: 0xd0d6df });
    trimParts.push({ geo: exhaustInnerGeo, matrix: makeTransformMatrix(side * 0.095, 0.225, -2.135), color: 0x080a0e });
  }
  for (const spec of WHEEL_SPECS) {
    trimParts.push({
      geo: spec.isFront ? frontWellGeo : rearWellGeo,
      matrix: makeTransformMatrix(spec.x, spec.radius, spec.z),
      color: 0x080a0e,
    });
    trimParts.push({
      geo: spec.isFront ? frontFlareGeo : rearFlareGeo,
      matrix: makeTransformMatrix(
        spec.x + (spec.isLeft ? spec.width * 0.5 + 0.028 : -(spec.width * 0.5 + 0.028)),
        spec.radius,
        spec.z,
        -0.04,
        0,
        0,
      ),
      color: 0x10141b,
    });
  }
  const darkAccentTrimMesh = new THREE.Mesh(mergeGeometryParts(trimParts, true), darkAccentTrimMat);
  darkAccentTrimMesh.castShadow = false;
  darkAccentTrimMesh.receiveShadow = false;
  fallbackChassisGroup.add(darkAccentTrimMesh);
  for (const g of [
    sDuctVentGeo,
    centerGrilleGeo,
    sideIntakeGeo,
    sideBladeGeo,
    doorIntakeGeo,
    bowlGeo,
    rearBarTroughGeo,
    deckSlatGeo,
    rearGrilleGeo,
    epStripeGeo,
    exhaustOuterGeo,
    exhaustInnerGeo,
    frontWellGeo,
    rearWellGeo,
    frontFlareGeo,
    rearFlareGeo,
  ]) {
    g.dispose();
  }

  // Canopy glass + mirror faces (1 draw call)
  const greenhouseGeo = create992GreenhouseGeometry();
  const mirrorGlassGeo = new THREE.PlaneGeometry(0.125, 0.066);
  const canopyGlassMesh = new THREE.Mesh(
    mergeGeometryParts([
      { geo: greenhouseGeo },
      { geo: mirrorGlassGeo, matrix: makeTransformMatrix(0.862, 0.776, 0.445, 0, Math.PI - 0.16, 0) },
      { geo: mirrorGlassGeo, matrix: makeTransformMatrix(-0.862, 0.776, 0.445, 0, Math.PI + 0.16, 0) },
    ]),
    canopyGlassMat,
  );
  canopyGlassMesh.castShadow = false;
  canopyGlassMesh.receiveShadow = false;
  fallbackChassisGroup.add(canopyGlassMesh);
  greenhouseGeo.dispose();
  mirrorGlassGeo.dispose();

  // Headlight covers (1 draw call)
  const coverGeo = new THREE.SphereGeometry(0.128, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.45);
  coverGeo.scale(0.84, 0.36, 1.18);
  const headlightLensMesh = new THREE.Mesh(
    mergeGeometryParts([
      { geo: coverGeo, matrix: makeTransformMatrix(0.65, 0.575, 1.76, 0.56, 0.24, -0.14) },
      { geo: coverGeo, matrix: makeTransformMatrix(-0.65, 0.575, 1.76, 0.56, -0.24, 0.14) },
    ]),
    headlightLensMat,
  );
  headlightLensMesh.castShadow = false;
  headlightLensMesh.receiveShadow = false;
  fallbackChassisGroup.add(headlightLensMesh);
  coverGeo.dispose();

  // 4-Point LED DRLs + Projectors (1 draw call)
  const projGeo = new THREE.SphereGeometry(0.042, 10, 8);
  const drlPodGeo = new THREE.BoxGeometry(0.022, 0.014, 0.026);
  const drlParts: GeometryPart[] = [];
  const drlOffsets: Array<[number, number]> = [
    [-0.056, 0.068],
    [0.056, 0.068],
    [-0.056, -0.068],
    [0.056, -0.068],
  ];
  for (const side of [1, -1] as const) {
    const lampMat = makeTransformMatrix(side * 0.65, 0.56, 1.76, 0.56, side * 0.24, side * -0.14);
    drlParts.push({ geo: projGeo, matrix: new THREE.Matrix4().multiplyMatrices(lampMat, makeTransformMatrix(0, 0.018, 0)) });
    for (const [ox, oz] of drlOffsets) {
      drlParts.push({
        geo: drlPodGeo,
        matrix: new THREE.Matrix4().multiplyMatrices(lampMat, makeTransformMatrix(ox, 0.024, oz)),
      });
    }
  }
  const drlMesh = new THREE.Mesh(mergeGeometryParts(drlParts, false), drlMat);
  drlMesh.castShadow = false;
  drlMesh.receiveShadow = false;
  fallbackChassisGroup.add(drlMesh);
  projGeo.dispose();
  drlPodGeo.dispose();

  // 992 Full-Width Taillight Bar + Deck 3rd Brake Light (1 draw call)
  const barGeo = new THREE.BoxGeometry(1.62, 0.022, 0.048);
  const deckBrakeGeo = new THREE.BoxGeometry(0.045, 0.022, 0.14);
  const tailLightMesh = new THREE.Mesh(
    mergeGeometryParts([
      { geo: barGeo, matrix: makeTransformMatrix(0, 0.695, -2.082) },
      { geo: deckBrakeGeo, matrix: makeTransformMatrix(0, 0.84, -1.62) },
    ]),
    tailLightMat,
  );
  tailLightMesh.castShadow = false;
  tailLightMesh.receiveShadow = false;
  fallbackChassisGroup.add(tailLightMesh);
  barGeo.dispose();
  deckBrakeGeo.dispose();

  // --- Batched Wheels: 4 InstancedMeshes = 4 draw calls ---
  const tireUnitGeo = createTireProfileGeometry(BASE_TIRE_RADIUS, BASE_TIRE_WIDTH);
  const rimUnitGeo = createUnitRimGeometry();
  const discUnitGeo = new THREE.CylinderGeometry(BASE_RIM_RADIUS * 0.87, BASE_RIM_RADIUS * 0.87, 0.024, 24);
  discUnitGeo.rotateZ(Math.PI / 2);
  const caliperUnitGeo = createCaliperGeometry(BASE_RIM_RADIUS);

  const tiresInstanced = new THREE.InstancedMesh(tireUnitGeo, tireMat, 4);
  const rimsInstanced = new THREE.InstancedMesh(rimUnitGeo, forgedWheelMat, 4);
  const discsInstanced = new THREE.InstancedMesh(discUnitGeo, brakeDiscMat, 4);
  const calipersInstanced = new THREE.InstancedMesh(caliperUnitGeo, yellowCaliperMat, 4);
  for (const inst of [tiresInstanced, rimsInstanced, discsInstanced, calipersInstanced]) {
    inst.castShadow = false;
    inst.receiveShadow = false;
    inst.frustumCulled = false;
    inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    fallbackWheelsGroup.add(inst);
  }

  const glbRefs: GlbCarRefs = {
    glbActive: false,
    glbLoaded: false,
    wheelRigs: [],
    wheelCoords: WHEEL_SPECS.map((spec) => ({
      x: spec.x,
      z: spec.z,
      radius: spec.radius,
    })),
    brakeLightMats: [],
    frontLightMats: [],
    brakeDiscMats: [],
    flashEmissiveMats: [],
  };

  let desiredVariant = 'glb-992-gt3r';
  let nightMode = false;

  // Night lighting rig attached to chassisGroup (disabled by default for day tracks)
  const nightLightGroup = new THREE.Group();
  nightLightGroup.name = 'car-night-lights';
  nightLightGroup.visible = false;
  chassisGroup.add(nightLightGroup);

  const headlightSpot = new THREE.SpotLight(0xfff4e2, 46, 95, 0.54, 0.60, 1.3);
  headlightSpot.castShadow = false;
  headlightSpot.position.set(0, 0.62, 2.05);
  headlightSpot.target.position.set(0, -0.35, 26);
  nightLightGroup.add(headlightSpot);
  nightLightGroup.add(headlightSpot.target);

  const beamTexture = createHeadlightBeamTexture();
  const beamGeo = new THREE.ConeGeometry(0.72, 6.2, 14, 1, true);
  // Tip at origin, open cone flaring forward along +Z
  beamGeo.translate(0, -3.1, 0);
  beamGeo.rotateX(-Math.PI / 2);
  const beamMat = new THREE.MeshBasicMaterial({
    color: 0xfff4e2,
    map: beamTexture,
    transparent: true,
    opacity: 0.55,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });

  const glowTexture = createHeadlightGlowTexture();
  const glowGeo = new THREE.PlaneGeometry(0.36, 0.24);
  const glowMat = new THREE.MeshBasicMaterial({
    color: 0xfff6e6,
    map: glowTexture,
    transparent: true,
    opacity: 0.85,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });

  for (const side of [1, -1] as const) {
    const beam = new THREE.Mesh(beamGeo, beamMat);
    beam.position.set(side * 0.66, 0.56, 2.08);
    beam.rotation.x = 0.05;
    beam.castShadow = false;
    beam.receiveShadow = false;
    nightLightGroup.add(beam);

    const glow = new THREE.Mesh(glowGeo, glowMat);
    glow.position.set(side * 0.66, 0.56, 2.08);
    glow.castShadow = false;
    glow.receiveShadow = false;
    nightLightGroup.add(glow);
  }

  const nightTailFallbackGeo = new THREE.BoxGeometry(1.52, 0.028, 0.045);
  const nightTailFallbackMat = new THREE.MeshStandardMaterial({
    color: 0xff1c2d,
    emissive: new THREE.Color(0xff1124),
    emissiveIntensity: 2.6,
    roughness: 0.14,
    toneMapped: false,
  });
  const nightTailFallbackMesh = new THREE.Mesh(nightTailFallbackGeo, nightTailFallbackMat);
  nightTailFallbackMesh.position.set(0, 0.695, -2.09);
  nightTailFallbackMesh.castShadow = false;
  nightTailFallbackMesh.receiveShadow = false;
  nightTailFallbackMesh.visible = false;
  nightLightGroup.add(nightTailFallbackMesh);

  const syncNightTailFallback = (): void => {
    nightTailFallbackMesh.visible =
      nightMode && (!glbRefs.glbActive || glbRefs.brakeLightMats.length === 0);
  };

  const applyVisualVariant = (): void => {
    const useProcedural = desiredVariant === 'procedural-992-weissach' || !glbRefs.glbLoaded;
    glbRefs.glbActive = !useProcedural;
    glbChassisGroup.visible = !useProcedural;
    glbWheelsGroup.visible = !useProcedural && glbRefs.wheelRigs.length === 4;
    fallbackChassisGroup.visible = useProcedural;
    fallbackWheelsGroup.visible = useProcedural;

    // Endurance Evo swaps headlamp DRL tint to GTLM endurance amber-gold
    const isEvo = desiredVariant === 'glb-992-gt3r-evo';
    for (const mat of glbRefs.frontLightMats) {
      mat.emissive.setHex(isEvo ? 0xffc83b : 0xdcefff);
    }
    syncNightTailFallback();
  };

  // Pre-allocated contact samples, wheel spin state, and zero-GC scratch transform objects
  const contacts: MutableWheelContactSample[] = WHEEL_SPECS.map((spec) => ({
    id: spec.id,
    worldPos: new THREE.Vector3(),
    surface: 'asphalt',
    slipRatio: 0,
    slipAngleRad: 0,
    speedMs: 0,
  }));
  const wheelSpinAngle = [0, 0, 0, 0];
  const scratchMatrix = new THREE.Matrix4();
  const scratchPos = new THREE.Vector3();
  const scratchQuat = new THREE.Quaternion();
  const scratchScale = new THREE.Vector3();
  const scratchEuler = new THREE.Euler(0, 0, 0, 'YXZ');

  let hasPrevState = false;
  let prevVx = 0;
  let prevVz = 0;
  let prevGear = 1;
  let prevThrottle = 0;
  let backfireRemainingS = 0;
  let backfireCooldownS = 0;
  let pitch = 0;
  let pitchVel = 0;
  let roll = 0;
  let rollVel = 0;
  let brakeHeat = 0;
  let activeFlapAngle = 0.06;
  let recoveryFlashActive = false;

  const flashSeen = new Set<THREE.Material>();
  const flashTargets: FlashTarget[] = [];
  group.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.material) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mat of mats) {
      if (mat === headlightLensMat || flashSeen.has(mat)) continue;
      flashSeen.add(mat);
      flashTargets.push({
        mat,
        baseTransparent: mat.transparent,
        baseOpacity: mat.opacity,
      });
    }
  });

  const baseFlashCount = flashTargets.length;
  let activeModelSpec: CarVisualModelSpec = { ...DEFAULT_CAR_MODEL_SPEC };
  let activeLoadToken = 0;

  const startLoadModel = (spec: CarVisualModelSpec): void => {
    activeModelSpec = { ...spec };
    if (spec.visualVariant) {
      desiredVariant = spec.visualVariant;
    }
    const token = ++activeLoadToken;
    glbRefs.glbActive = false;
    glbRefs.glbLoaded = false;
    glbChassisGroup.visible = false;
    glbWheelsGroup.visible = false;
    fallbackChassisGroup.visible = true;
    fallbackWheelsGroup.visible = true;

    loadAndIntegrateCarGlb(
      spec,
      token,
      (t) => t === activeLoadToken,
      glbChassisGroup,
      glbWheelsGroup,
      exhaustRig.group,
      exhaustRig,
      glbRefs,
      baseFlashCount,
      flashTargets,
      flashSeen,
      applyVisualVariant,
    );
  };

  startLoadModel(activeModelSpec);

  return {
    group,
    setVisualVariant(variant: string): void {
      desiredVariant = variant;
      applyVisualVariant();
    },
    setVehicleModel(spec: CarVisualModelSpec): void {
      if (
        spec.modelUrl === activeModelSpec.modelUrl &&
        Math.abs(spec.targetLengthM - activeModelSpec.targetLengthM) < 0.01 &&
        glbRefs.glbLoaded
      ) {
        if (spec.visualVariant) {
          desiredVariant = spec.visualVariant;
          applyVisualVariant();
        }
        return;
      }
      startLoadModel(spec);
    },
    dispose(): void {
      activeLoadToken += 1;
      headlightSpot.dispose();
      disposeObjectTree(group);
      exhaustRig.geometry.dispose();
      exhaustRig.material.dispose();
      exhaustRig.texture?.dispose();
    },
    setNightMode(enabled: boolean): void {
      nightMode = enabled;
      nightLightGroup.visible = enabled;
      syncNightTailFallback();
      const baseTail = enabled ? 2.6 : 0.72;
      tailLightMat.emissiveIntensity = baseTail;
      nightTailFallbackMat.emissiveIntensity = baseTail;
      for (const mat of glbRefs.brakeLightMats) {
        mat.emissiveIntensity = baseTail;
      }
    },
    resetMotion(): void {
      hasPrevState = false;
      prevVx = 0;
      prevVz = 0;
      prevGear = 1;
      prevThrottle = 0;
      backfireRemainingS = 0;
      backfireCooldownS = 0;
      exhaustRig.group.visible = false;
      pitch = 0;
      pitchVel = 0;
      roll = 0;
      rollVel = 0;
      chassisGroup.rotation.x = 0;
      chassisGroup.rotation.z = 0;
    },
    update(
      state: VehicleState,
      dt: number,
      recoveryFlashRemainingS = 0,
    ): readonly WheelContactSample[] {
      group.position.set(state.position.x, state.position.y, state.position.z);
      group.rotation.y = state.yaw;

      if (recoveryFlashRemainingS > 0) {
        const pulse = 0.5 + 0.5 * Math.sin(recoveryFlashRemainingS * Math.PI * 10);
        const opacityScale = 0.52 + 0.44 * pulse;
        const needsFlagUpdate = !recoveryFlashActive;
        for (const target of flashTargets) {
          if (needsFlagUpdate) {
            target.mat.transparent = true;
            target.mat.needsUpdate = true;
          }
          target.mat.opacity = target.baseOpacity * opacityScale;
        }
        iceGreyMat.emissive.setHex(0x6ec1ff);
        iceGreyMat.emissiveIntensity = 0.25 * (1 - pulse);
        carbonMat.emissive.setHex(0x6ec1ff);
        carbonMat.emissiveIntensity = 0.22 * (1 - pulse);
        const glbPulseIntensity = 0.24 * (1 - pulse);
        for (const mat of glbRefs.flashEmissiveMats) {
          mat.emissive.setHex(0x6ec1ff);
          mat.emissiveIntensity = glbPulseIntensity;
        }
        recoveryFlashActive = true;
      } else if (recoveryFlashActive) {
        for (const target of flashTargets) {
          target.mat.transparent = target.baseTransparent;
          target.mat.opacity = target.baseOpacity;
          target.mat.needsUpdate = true;
        }
        iceGreyMat.emissive.setHex(0x000000);
        iceGreyMat.emissiveIntensity = 0;
        carbonMat.emissive.setHex(0x000000);
        carbonMat.emissiveIntensity = 0;
        for (const mat of glbRefs.flashEmissiveMats) {
          mat.emissive.setHex(0x000000);
          mat.emissiveIntensity = 0;
        }
        recoveryFlashActive = false;
      }

      const safeDt = clamp(dt, 1 / 240, 0.05);
      const fwd = forwardFromYaw(state.yaw);

      let targetPitch = 0;
      let targetRoll = 0;
      if (hasPrevState && dt > 0 && dt < 0.2) {
        const axWorld = (state.velocity.x - prevVx) / safeDt;
        const azWorld = (state.velocity.z - prevVz) / safeDt;
        const aLong = clamp(axWorld * fwd.x + azWorld * fwd.z, -24, 24);
        const aLat = clamp(state.speedMs * state.yawRate, -26, 26);

        targetPitch = clamp(-aLong * 0.0018, -0.036, 0.044);
        targetRoll = clamp(aLat * 0.0020, -0.048, 0.048);

        backfireCooldownS = Math.max(0, backfireCooldownS - safeDt);
        const downshifted = state.gear > 0 && state.gear < prevGear && state.speedMs > 12;
        const heavyBraking =
          state.brake > 0.72 && state.speedMs > 28 && state.rpm > 4500 && backfireCooldownS <= 0;
        const liftOff =
          prevThrottle > 0.65 && state.throttle < 0.2 && state.rpm > 5600 && backfireCooldownS <= 0;
        if (downshifted || heavyBraking || liftOff) {
          backfireRemainingS = downshifted ? 0.17 : 0.14;
          backfireCooldownS = downshifted ? 0.18 : 0.28 + (Math.round(state.rpm) % 17) * 0.01;
        }
      }
      prevVx = state.velocity.x;
      prevVz = state.velocity.z;
      prevGear = state.gear;
      prevThrottle = state.throttle;
      hasPrevState = true;

      if (backfireRemainingS > 0) {
        backfireRemainingS = Math.max(0, backfireRemainingS - safeDt);
        const flicker = 0.72 + 0.28 * Math.sin(backfireRemainingS * 195);
        exhaustRig.group.visible = backfireRemainingS > 0;
        exhaustRig.material.opacity = 0.92 * flicker;
        exhaustRig.leftFlame.scale.set(flicker, flicker, 0.7 + 0.85 * flicker);
        exhaustRig.rightFlame.scale.set(flicker, flicker, 0.7 + 0.85 * flicker);
      } else if (exhaustRig.group.visible) {
        exhaustRig.group.visible = false;
      }

      const omega = 13.0;
      const zeta = 0.82;
      const pitchAccel = omega * omega * (targetPitch - pitch) - 2 * zeta * omega * pitchVel;
      pitchVel += pitchAccel * safeDt;
      pitch = clamp(pitch + pitchVel * safeDt, -0.048, 0.052);

      const rollAccel = omega * omega * (targetRoll - roll) - 2 * zeta * omega * rollVel;
      rollVel += rollAccel * safeDt;
      roll = clamp(roll + rollVel * safeDt, -0.055, 0.055);

      chassisGroup.rotation.x = pitch;
      chassisGroup.rotation.z = roll;

      const brakeLevel = clamp(state.brake, 0, 1);
      if (!glbRefs.glbActive) {
        // Active 992 GT3 RS DRS / Airbrake rear wing upper element on procedural fallback
        const isDrsStraight =
          state.throttle > 0.7 &&
          brakeLevel < 0.05 &&
          state.speedMs > 42 &&
          Math.abs(state.steer) < 0.16 &&
          (state.driftState ?? 'idle') === 'idle';
        const targetFlapAngle =
          brakeLevel > 0.35 && state.speedMs > 18 ? 0.52 : isDrsStraight ? -0.22 : 0.06;
        activeFlapAngle += (targetFlapAngle - activeFlapAngle) * (1 - Math.exp(-14 * safeDt));
        activeWingFlapGroup.rotation.x = activeFlapAngle;
      }

      // Taillight bar / rear brake lights flare brightly under braking
      const targetTailIntensity =
        (nightMode ? 2.6 : 0.72) + brakeLevel * (nightMode ? 7.2 : 7.0);
      tailLightMat.emissiveIntensity +=
        (targetTailIntensity - tailLightMat.emissiveIntensity) * Math.min(1, safeDt * 22);
      nightTailFallbackMat.emissiveIntensity = tailLightMat.emissiveIntensity;
      for (const mat of glbRefs.brakeLightMats) {
        mat.emissiveIntensity = tailLightMat.emissiveIntensity;
      }

      if (brakeLevel > 0.25 && state.speedMs > 10) {
        brakeHeat = clamp(brakeHeat + safeDt * (0.45 + brakeLevel * 0.65), 0, 1);
      } else {
        brakeHeat = clamp(brakeHeat - safeDt * 0.42, 0, 1);
      }
      brakeDiscMat.emissiveIntensity = brakeHeat * 2.4;
      for (const mat of glbRefs.brakeDiscMats) {
        mat.emissiveIntensity = brakeDiscMat.emissiveIntensity;
      }

      // Update wheels + contact patches (zero allocations)
      const steerVisual = -state.steer * 0.42;
      const cosYaw = Math.cos(state.yaw);
      const sinYaw = Math.sin(state.yaw);
      const useGlbWheels = glbRefs.glbActive && glbRefs.wheelRigs.length === WHEEL_SPECS.length;

      for (let i = 0; i < WHEEL_SPECS.length; i++) {
        const spec = WHEEL_SPECS[i];
        const coords = glbRefs.glbActive ? glbRefs.wheelCoords[i] : spec;
        const ws = state.wheels[spec.id];
        const omegaWheel =
          Math.abs(ws.angularVelocityRadS) > 0.01
            ? ws.angularVelocityRadS
            : state.speedMs / coords.radius;
        wheelSpinAngle[i] += omegaWheel * dt;

        if (useGlbWheels) {
          const rig = glbRefs.wheelRigs[i];
          rig.steerPivot.rotation.y = rig.steerable ? steerVisual : 0;
          rig.spinPivot.rotation.x = wheelSpinAngle[i];
        } else {
          const baseYaw = spec.isLeft ? 0 : Math.PI;
          const wheelYaw = baseYaw + (spec.steerable ? steerVisual : 0);
          const spinSign = spec.isLeft ? 1 : -1;
          const outboardSign = spec.isLeft ? 1 : -1;

          scratchPos.set(spec.x, spec.radius, spec.z);

          // Tire & rim spin together
          scratchEuler.set(spinSign * wheelSpinAngle[i], wheelYaw, 0, 'YXZ');
          scratchQuat.setFromEuler(scratchEuler);

          const tireRScale = spec.radius / BASE_TIRE_RADIUS;
          scratchScale.set(spec.width / BASE_TIRE_WIDTH, tireRScale, tireRScale);
          scratchMatrix.compose(scratchPos, scratchQuat, scratchScale);
          tiresInstanced.setMatrixAt(i, scratchMatrix);

          const rimRScale = (spec.radius * spec.rimRatio) / BASE_RIM_RADIUS;
          scratchScale.set(spec.width / BASE_TIRE_WIDTH, rimRScale, rimRScale);
          scratchMatrix.compose(scratchPos, scratchQuat, scratchScale);
          rimsInstanced.setMatrixAt(i, scratchMatrix);

          // Disc spins with slight outboard offset
          scratchPos.set(spec.x + outboardSign * 0.015, spec.radius, spec.z);
          scratchScale.set(1, rimRScale, rimRScale);
          scratchMatrix.compose(scratchPos, scratchQuat, scratchScale);
          discsInstanced.setMatrixAt(i, scratchMatrix);

          // Caliper is non-spinning in pivot frame
          const caliperPitch = spec.isFront ? 0.10 : Math.PI - 0.12;
          scratchEuler.set(caliperPitch, wheelYaw, 0, 'YXZ');
          scratchQuat.setFromEuler(scratchEuler);
          scratchPos.set(spec.x + outboardSign * 0.022, spec.radius, spec.z);
          scratchScale.set(1, rimRScale, rimRScale);
          scratchMatrix.compose(scratchPos, scratchQuat, scratchScale);
          calipersInstanced.setMatrixAt(i, scratchMatrix);
        }

        const wx = state.position.x + coords.x * cosYaw + coords.z * sinYaw;
        const wz = state.position.z - coords.x * sinYaw + coords.z * cosYaw;

        const sample = contacts[i];
        sample.worldPos.set(wx, state.position.y, wz);
        sample.surface = ws.surface;
        sample.slipRatio = ws.slipRatio;
        sample.slipAngleRad = ws.slipAngleRad;
        sample.speedMs = state.speedMs;
      }

      if (!useGlbWheels) {
        tiresInstanced.instanceMatrix.needsUpdate = true;
        rimsInstanced.instanceMatrix.needsUpdate = true;
        discsInstanced.instanceMatrix.needsUpdate = true;
        calipersInstanced.instanceMatrix.needsUpdate = true;
      }

      return contacts;
    },
  };
}

export function buildGhostCarMesh(): GhostVisual {
  const group = new THREE.Group();
  group.name = 'ghost-car-992-gt3rs';
  group.visible = false;

  const ghostMat = new THREE.MeshStandardMaterial({
    color: 0x6ec1ff,
    transparent: true,
    opacity: 0.30,
    depthWrite: false,
    roughness: 0.22,
    metalness: 0.20,
  });

  const bodyGeo = create992BodyGeometry();
  const fenderGeo = create992SideFenderGeometry();
  const canopyGeo = create992GreenhouseGeometry();
  const mainWingGeo = createWingAirfoilGeometry(1.88, 0.30, 0.035);
  const upperWingGeo = createWingAirfoilGeometry(1.86, 0.22, 0.025);
  const pylonGeo = create992SwanNeckPylonGeometry();
  const endplateGeo = create992EndplateGeometry();
  const splitterGeo = new THREE.BoxGeometry(1.94, 0.032, 0.62);
  const diffuserGeo = new THREE.BoxGeometry(1.48, 0.04, 0.48);

  const mergedGhostGeo = mergeGeometryParts([
    { geo: bodyGeo },
    { geo: fenderGeo, matrix: makeTransformMatrix(0.755, 0, 0) },
    { geo: fenderGeo, matrix: makeTransformMatrix(-0.755, 0, 0) },
    { geo: canopyGeo },
    { geo: mainWingGeo, matrix: makeTransformMatrix(0, 1.245, -1.96, 0.06, 0, 0) },
    { geo: upperWingGeo, matrix: makeTransformMatrix(0, 1.34, -2.125, 0.06, 0, 0) },
    { geo: pylonGeo, matrix: makeTransformMatrix(0.36, 0, 0) },
    { geo: pylonGeo, matrix: makeTransformMatrix(-0.36, 0, 0) },
    { geo: endplateGeo, matrix: makeTransformMatrix(0.955, 0, 0) },
    { geo: endplateGeo, matrix: makeTransformMatrix(-0.955, 0, 0) },
    { geo: splitterGeo, matrix: makeTransformMatrix(0, 0.105, 1.98) },
    { geo: diffuserGeo, matrix: makeTransformMatrix(0, 0.165, -1.94, 0.25, 0, 0) },
  ]);
  for (const g of [
    bodyGeo,
    fenderGeo,
    canopyGeo,
    mainWingGeo,
    upperWingGeo,
    pylonGeo,
    endplateGeo,
    splitterGeo,
    diffuserGeo,
  ]) {
    g.dispose();
  }

  const ghostMesh = new THREE.Mesh(mergedGhostGeo, ghostMat);
  ghostMesh.castShadow = false;
  ghostMesh.receiveShadow = false;
  group.add(ghostMesh);

  return {
    group,
    update(ghost: GhostFrame | null): void {
      if (!ghost) {
        group.visible = false;
        return;
      }
      group.visible = true;
      group.position.set(ghost.position.x, ghost.position.y, ghost.position.z);
      group.rotation.y = ghost.yaw;
    },
  };
}
