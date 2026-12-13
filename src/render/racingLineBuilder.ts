import * as THREE from 'three';
import {
  clamp,
  wrapArcLength,
  type RacingLineMode,
  type TrackQuery,
  type VehicleState,
} from '../contracts/index';

export interface DynamicRacingLine {
  readonly mesh: THREE.Mesh;
  update(vehicle: VehicleState, mode: RacingLineMode, visible: boolean): void;
  dispose(): void;
}

export const RACING_LINE_THRESHOLDS = {
  safeRatioMax: 0.92,
  cautionRatioMax: 1.12,
  dangerRatioMin: 1.12,
  brakeZoneDangerRatio: 1.04,
  dangerSaturateRatio: 1.24,
  lookbehindMeters: 8,
  lookaheadMeters: 165,
  fadeStartMeters: 128,
} as const;

// Tech blue / emerald green / amber yellow / warning red (linear-friendly sRGB weights)
const SAFE_BLUE = { r: 0.11, g: 0.78, b: 1.0 };
const EXIT_GREEN = { r: 0.13, g: 0.83, b: 0.48 };
const CAUTION_AMBER = { r: 0.96, g: 0.62, b: 0.04 };
const DANGER_RED = { r: 0.94, g: 0.27, b: 0.27 };

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function createChevronTexture(): THREE.CanvasTexture {
  const width = 128;
  const height = 256;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    ctx.clearRect(0, 0, width, height);

    // Subtle soft track guide under-glow along center of ribbon without obscuring asphalt grain
    const bgGrad = ctx.createLinearGradient(0, 0, width, 0);
    bgGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
    bgGrad.addColorStop(0.18, 'rgba(255, 255, 255, 0.14)');
    bgGrad.addColorStop(0.5, 'rgba(255, 255, 255, 0.24)');
    bgGrad.addColorStop(0.82, 'rgba(255, 255, 255, 0.14)');
    bgGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, width, height);

    // Crisp forward-pointing double chevron arrows (y=0 maps to forward +V with flipY=true)
    const drawChevron = (tipY: number, alpha: number) => {
      ctx.beginPath();
      ctx.moveTo(20, tipY + 62);
      ctx.lineTo(width * 0.5, tipY);
      ctx.lineTo(width - 20, tipY + 62);
      ctx.lineTo(width - 20, tipY + 90);
      ctx.lineTo(width * 0.5, tipY + 28);
      ctx.lineTo(20, tipY + 90);
      ctx.closePath();

      const chevGrad = ctx.createLinearGradient(0, tipY, 0, tipY + 90);
      chevGrad.addColorStop(0, `rgba(255, 255, 255, ${alpha})`);
      chevGrad.addColorStop(0.75, `rgba(255, 255, 255, ${(alpha * 0.85).toFixed(2)})`);
      chevGrad.addColorStop(1, `rgba(255, 255, 255, ${(alpha * 0.35).toFixed(2)})`);
      ctx.fillStyle = chevGrad;
      ctx.fill();
    };

    drawChevron(24, 0.96);
    drawChevron(146, 0.82);

    // Feathered lateral mask so edges melt cleanly into asphalt
    ctx.globalCompositeOperation = 'destination-in';
    const edgeMask = ctx.createLinearGradient(0, 0, width, 0);
    edgeMask.addColorStop(0, 'rgba(255, 255, 255, 0)');
    edgeMask.addColorStop(0.14, 'rgba(255, 255, 255, 1)');
    edgeMask.addColorStop(0.86, 'rgba(255, 255, 255, 1)');
    edgeMask.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = edgeMask;
    ctx.fillRect(0, 0, width, height);
    ctx.globalCompositeOperation = 'source-over';
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

export function createDynamicRacingLine(track: TrackQuery): DynamicRacingLine {
  const points = track.definition.racingLine;
  const count = points.length;

  if (count < 3) {
    const emptyGeo = new THREE.BufferGeometry();
    const emptyMat = new THREE.MeshBasicMaterial();
    const emptyMesh = new THREE.Mesh(emptyGeo, emptyMat);
    emptyMesh.name = 'racing-line-overlay';
    emptyMesh.visible = false;
    return {
      mesh: emptyMesh,
      update: () => {
        emptyMesh.visible = false;
      },
      dispose: () => {
        emptyGeo.dispose();
        emptyMat.dispose();
      },
    };
  }

  const totalLength = track.definition.totalLength;
  const halfRibbon = 0.44;
  const ringCount = count + 1; // duplicate start ring for seamless UV tiling across s=0
  const vertexCount = ringCount * 2;

  const positions = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const colors = new Float32Array(vertexCount * 4);
  const indices: number[] = [];

  const sampleS = new Float32Array(count);
  const targetSpeedMs = new Float32Array(count);
  const brakeFlag = new Uint8Array(count);
  const rawCornerOrBrake = new Uint8Array(count);
  const cornerOrBrakeMask = new Float32Array(count);
  const exitAccelMask = new Float32Array(count);

  let accumArc = 0;
  for (let i = 0; i < ringCount; i++) {
    const srcIdx = i % count;
    const pt = points[srcIdx];
    const prevPt = points[(i - 1 + count) % count];
    if (i > 0) {
      accumArc += Math.hypot(pt.position.x - prevPt.position.x, pt.position.z - prevPt.position.z);
    }

    const c = track.sampleCenterline(pt.s);
    const lx = pt.position.x - c.right.x * halfRibbon;
    const lz = pt.position.z - c.right.z * halfRibbon;
    const rx = pt.position.x + c.right.x * halfRibbon;
    const rz = pt.position.z + c.right.z * halfRibbon;
    const y = pt.position.y + 0.038;

    const pBase = i * 6;
    positions[pBase] = lx;
    positions[pBase + 1] = y;
    positions[pBase + 2] = lz;
    positions[pBase + 3] = rx;
    positions[pBase + 4] = y;
    positions[pBase + 5] = rz;

    const vCoord = accumArc / 3.4;
    const uBase = i * 4;
    uvs[uBase] = 0;
    uvs[uBase + 1] = vCoord;
    uvs[uBase + 2] = 1;
    uvs[uBase + 3] = vCoord;

    if (i < count) {
      sampleS[i] = pt.s;
      targetSpeedMs[i] = Math.max(8, pt.targetSpeed);
      brakeFlag[i] = pt.brakeZone ? 1 : 0;
      rawCornerOrBrake[i] = pt.brakeZone || Math.abs(c.curvature) >= 0.0085 ? 1 : 0;

      const nextPt = points[(i + 1) % count];
      const accelDelta = nextPt.targetSpeed - pt.targetSpeed;
      exitAccelMask[i] = clamp((accelDelta - 0.15) / 1.25, 0, 1);
    }
  }

  // Feather cornerOrBrakeMask smoothly across +/-3 neighbor samples so braking-mode segments fade softly
  for (let i = 0; i < count; i++) {
    let maxWeight = 0;
    for (let k = -3; k <= 3; k++) {
      const nIdx = (i + k + count) % count;
      if (rawCornerOrBrake[nIdx] === 1) {
        const w = 1 - Math.abs(k) * 0.28;
        if (w > maxWeight) maxWeight = w;
      }
    }
    cornerOrBrakeMask[i] = clamp(maxWeight, 0, 1);
  }

  for (let i = 0; i < count; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = (i + 1) * 2;
    const d = c + 1;
    indices.push(a, b, c, b, d, c);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  const colorAttr = new THREE.BufferAttribute(colors, 4);
  colorAttr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('color', colorAttr);
  geo.setIndex(indices);
  geo.computeBoundingSphere();

  const chevronTex = createChevronTexture();
  const mat = new THREE.MeshBasicMaterial({
    map: chevronTex,
    vertexColors: true,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'racing-line-overlay';
  mesh.frustumCulled = false;

  // Track previous lit sample indices so we clear only touched vertices per frame
  const activeIndices = new Int32Array(count);
  let activeCount = 0;
  let lastCursorIdx = 0;

  const setRingColor = (ringIdx: number, r: number, g: number, b: number, a: number): void => {
    const cBase = ringIdx * 8;
    colors[cBase] = r;
    colors[cBase + 1] = g;
    colors[cBase + 2] = b;
    colors[cBase + 3] = a;
    colors[cBase + 4] = r;
    colors[cBase + 5] = g;
    colors[cBase + 6] = b;
    colors[cBase + 7] = a;
  };

  const clearPreviousWindow = (): void => {
    for (let k = 0; k < activeCount; k++) {
      const idx = activeIndices[k];
      setRingColor(idx, 0, 0, 0, 0);
      if (idx === 0) {
        setRingColor(count, 0, 0, 0, 0);
      }
    }
    activeCount = 0;
  };

  const findNearestSampleIndex = (wrappedS: number): number => {
    let bestIdx = clamp(Math.floor((wrappedS / Math.max(1, totalLength)) * count), 0, count - 1);
    let bestDiff = Math.abs(sampleS[bestIdx] - wrappedS);
    if (bestDiff > totalLength * 0.5) bestDiff = totalLength - bestDiff;

    // Refine locally from guess and last cursor
    const candidates = [bestIdx, lastCursorIdx];
    for (let c = 0; c < candidates.length; c++) {
      const base = candidates[c];
      for (let offset = -4; offset <= 4; offset++) {
        const idx = (base + offset + count) % count;
        let diff = Math.abs(sampleS[idx] - wrappedS);
        if (diff > totalLength * 0.5) diff = totalLength - diff;
        if (diff < bestDiff) {
          bestDiff = diff;
          bestIdx = idx;
        }
      }
    }
    lastCursorIdx = bestIdx;
    return bestIdx;
  };

  return {
    mesh,
    update(vehicle: VehicleState, mode: RacingLineMode, visible: boolean): void {
      if (!visible || mode === 'off') {
        if (mesh.visible) {
          mesh.visible = false;
        }
        return;
      }

      mesh.visible = true;
      clearPreviousWindow();

      const carS = wrapArcLength(vehicle.s, totalLength);
      const centerIdx = findNearestSampleIndex(carS);
      const speedMs = Math.max(0, vehicle.speedMs);

      const {
        safeRatioMax,
        cautionRatioMax,
        dangerRatioMin,
        brakeZoneDangerRatio,
        dangerSaturateRatio,
        lookbehindMeters,
        lookaheadMeters,
        fadeStartMeters,
      } = RACING_LINE_THRESHOLDS;

      // Estimate approximate samples behind and ahead based on average spacing
      const avgStep = totalLength / count;
      const behindSteps = Math.ceil(lookbehindMeters / Math.max(1, avgStep)) + 2;
      const aheadSteps = Math.ceil(lookaheadMeters / Math.max(1, avgStep)) + 2;
      const totalWindowSteps = Math.min(count, behindSteps + aheadSteps + 1);

      for (let step = -behindSteps; step < -behindSteps + totalWindowSteps; step++) {
        const idx = (centerIdx + step + count) % count;
        let deltaS = sampleS[idx] - carS;
        if (deltaS < -totalLength * 0.5) deltaS += totalLength;
        if (deltaS > totalLength * 0.5) deltaS -= totalLength;

        if (deltaS < -lookbehindMeters || deltaS > lookaheadMeters) continue;

        let distAlpha = 1.0;
        if (deltaS < 0) {
          distAlpha = clamp(1 + deltaS / lookbehindMeters, 0, 1);
        } else if (deltaS > fadeStartMeters) {
          distAlpha = clamp(
            1 - (deltaS - fadeStartMeters) / Math.max(1, lookaheadMeters - fadeStartMeters),
            0,
            1,
          );
        }

        const speedRatio = speedMs / targetSpeedMs[idx];
        const safeR = lerp(SAFE_BLUE.r, EXIT_GREEN.r, exitAccelMask[idx]);
        const safeG = lerp(SAFE_BLUE.g, EXIT_GREEN.g, exitAccelMask[idx]);
        const safeB = lerp(SAFE_BLUE.b, EXIT_GREEN.b, exitAccelMask[idx]);

        const dangerThreshold = brakeFlag[idx] === 1 ? brakeZoneDangerRatio : dangerRatioMin;
        let r = safeR;
        let g = safeG;
        let b = safeB;

        if (speedRatio > safeRatioMax) {
          if (speedRatio <= dangerThreshold) {
            const tAmber = clamp(
              (speedRatio - safeRatioMax) / Math.max(0.02, cautionRatioMax - safeRatioMax),
              0,
              1,
            );
            r = lerp(safeR, CAUTION_AMBER.r, tAmber);
            g = lerp(safeG, CAUTION_AMBER.g, tAmber);
            b = lerp(safeB, CAUTION_AMBER.b, tAmber);
          } else {
            const tRed = clamp(
              (speedRatio - dangerThreshold) / Math.max(0.02, dangerSaturateRatio - dangerThreshold),
              0,
              1,
            );
            r = lerp(CAUTION_AMBER.r, DANGER_RED.r, tRed);
            g = lerp(CAUTION_AMBER.g, DANGER_RED.g, tRed);
            b = lerp(CAUTION_AMBER.b, DANGER_RED.b, tRed);
          }
        }

        let modeAlpha = 1.0;
        if (mode === 'braking') {
          const overspeedBoost = clamp((speedRatio - 0.88) / 0.14, 0, 1);
          modeAlpha = Math.max(cornerOrBrakeMask[idx], overspeedBoost);
        }

        const alpha = distAlpha * modeAlpha;
        setRingColor(idx, r, g, b, alpha);
        if (idx === 0) {
          setRingColor(count, r, g, b, alpha);
        }
        activeIndices[activeCount++] = idx;
      }

      colorAttr.needsUpdate = true;
    },
    dispose(): void {
      geo.dispose();
      mat.dispose();
      chevronTex.dispose();
    },
  };
}
