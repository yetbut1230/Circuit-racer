import * as THREE from 'three';
import { clamp, type GraphicsQuality, type SurfaceType, type VehicleState } from '../contracts/index';
import type { VfxSystem, WheelContactSample } from './types';

const MAX_SKID_QUADS = 400;
const SKID_Y_OFFSET = 0.018;
const SMOKE_Y_OFFSET = 0.11;
const SKID_MIN_STEP_SQ = 0.04; // 0.20m minimum quad length
const SKID_MAX_STEP_SQ = 9.0;  // 3.0m teleport cutoff

const MAX_PARTICLES = 240;
const QUALITY_BUDGET: Record<GraphicsQuality, { count: number; rateScale: number }> = {
  high: { count: 240, rateScale: 1.0 },
  medium: { count: 120, rateScale: 0.55 },
  low: { count: 48, rateScale: 0.28 },
};

const COLOR_SMOKE = new THREE.Color(0xd8dde3);
const COLOR_DRIFT_SMOKE = new THREE.Color(0xdce3ec);
const COLOR_DRIFT_SMOKE_CORE = new THREE.Color(0xf6f9fc);
const COLOR_GRAVEL = new THREE.Color(0xc4ab82);
const COLOR_GRASS = new THREE.Color(0x6b6f44);

export function createVfxSystem(): VfxSystem {
  const group = new THREE.Group();
  group.name = 'vfx-system';

  // --- 1. Ring-buffered Tire Skid Marks (fixed BufferGeometry pool) ---
  const vertCount = MAX_SKID_QUADS * 4;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const colors = new Float32Array(vertCount * 4);
  const indices = new Uint16Array(MAX_SKID_QUADS * 6);

  for (let i = 0; i < vertCount; i++) {
    normals[i * 3 + 1] = 1;
  }
  for (let q = 0; q < MAX_SKID_QUADS; q++) {
    const v = q * 4;
    const idx = q * 6;
    indices[idx] = v;
    indices[idx + 1] = v + 1;
    indices[idx + 2] = v + 2;
    indices[idx + 3] = v;
    indices[idx + 4] = v + 2;
    indices[idx + 5] = v + 3;
  }

  const skidGeo = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  const colAttr = new THREE.BufferAttribute(colors, 4);
  colAttr.setUsage(THREE.DynamicDrawUsage);

  skidGeo.setAttribute('position', posAttr);
  skidGeo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  skidGeo.setAttribute('color', colAttr);
  skidGeo.setIndex(new THREE.BufferAttribute(indices, 1));

  const skidMat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    side: THREE.DoubleSide,
  });

  const skidMesh = new THREE.Mesh(skidGeo, skidMat);
  skidMesh.name = 'tire-skid-marks';
  skidMesh.frustumCulled = false;
  skidMesh.renderOrder = 2;
  group.add(skidMesh);

  let skidHead = 0;
  const prevContacts = [
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
  ];
  const hasPrevContact = [false, false, false, false];

  function writeSkidQuad(
    p0x: number,
    p0y: number,
    p0z: number,
    p1x: number,
    p1y: number,
    p1z: number,
    latX: number,
    latZ: number,
    alpha: number,
  ): void {
    const vBase = skidHead * 4;
    const pBase = vBase * 3;
    const cBase = vBase * 4;

    // v0: prev - lat, v1: prev + lat, v2: curr + lat, v3: curr - lat
    positions[pBase] = p0x - latX;
    positions[pBase + 1] = p0y;
    positions[pBase + 2] = p0z - latZ;

    positions[pBase + 3] = p0x + latX;
    positions[pBase + 4] = p0y;
    positions[pBase + 5] = p0z + latZ;

    positions[pBase + 6] = p1x + latX;
    positions[pBase + 7] = p1y;
    positions[pBase + 8] = p1z + latZ;

    positions[pBase + 9] = p1x - latX;
    positions[pBase + 10] = p1y;
    positions[pBase + 11] = p1z - latZ;

    for (let k = 0; k < 4; k++) {
      const ci = cBase + k * 4;
      colors[ci] = 0.05;
      colors[ci + 1] = 0.055;
      colors[ci + 2] = 0.065;
      colors[ci + 3] = alpha;
    }

    skidHead = (skidHead + 1) % MAX_SKID_QUADS;
  }

  // --- 2. Pooled Surface Particles (InstancedMesh) ---
  const puffGeo = new THREE.IcosahedronGeometry(0.42, 1);
  const puffMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.96,
    metalness: 0.0,
    transparent: true,
    opacity: 0.30,
    depthWrite: false,
  });

  const particleMesh = new THREE.InstancedMesh(puffGeo, puffMat, MAX_PARTICLES);
  particleMesh.name = 'surface-particles';
  particleMesh.frustumCulled = false;
  particleMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  group.add(particleMesh);

  const px = new Float32Array(MAX_PARTICLES);
  const py = new Float32Array(MAX_PARTICLES);
  const pz = new Float32Array(MAX_PARTICLES);
  const pvx = new Float32Array(MAX_PARTICLES);
  const pvy = new Float32Array(MAX_PARTICLES);
  const pvz = new Float32Array(MAX_PARTICLES);
  const pAge = new Float32Array(MAX_PARTICLES);
  const pLife = new Float32Array(MAX_PARTICLES);
  const pBaseScale = new Float32Array(MAX_PARTICLES);
  const pGrowRate = new Float32Array(MAX_PARTICLES);

  const zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
  const scratchMatrix = new THREE.Matrix4();
  const scratchPos = new THREE.Vector3();
  const scratchQuat = new THREE.Quaternion();
  const scratchScale = new THREE.Vector3();

  for (let i = 0; i < MAX_PARTICLES; i++) {
    pAge[i] = 1;
    pLife[i] = 1;
    particleMesh.setColorAt(i, COLOR_SMOKE);
    particleMesh.setMatrixAt(i, zeroMatrix);
  }
  particleMesh.instanceMatrix.needsUpdate = true;
  if (particleMesh.instanceColor) {
    particleMesh.instanceColor.needsUpdate = true;
  }

  let maxActiveParticles = QUALITY_BUDGET.high.count;
  let emissionRateScale = QUALITY_BUDGET.high.rateScale;
  let particleCursor = 0;
  const emitAccum = [0, 0, 0, 0];

  // Deterministic lightweight pseudo-random generator for zero-alloc puff jitter
  let rngState = 0x9e3779b9;
  function nextRand(): number {
    rngState ^= rngState << 13;
    rngState ^= rngState >>> 17;
    rngState ^= rngState << 5;
    return (rngState >>> 0) / 4294967296;
  }

  function spawnParticle(
    wx: number,
    wy: number,
    wz: number,
    vxCar: number,
    vzCar: number,
    surface: SurfaceType,
    isDriftSmoke = false,
  ): void {
    if (maxActiveParticles <= 0) return;

    const slot = particleCursor % maxActiveParticles;
    particleCursor = (particleCursor + 1) % maxActiveParticles;

    px[slot] = wx + (nextRand() - 0.5) * 0.24;
    py[slot] = wy + SMOKE_Y_OFFSET + nextRand() * 0.08;
    pz[slot] = wz + (nextRand() - 0.5) * 0.24;

    // Kick slightly behind wheel motion and upward
    pvx[slot] = -vxCar * 0.14 + (nextRand() - 0.5) * 1.4;
    pvy[slot] = 0.75 + nextRand() * 1.15;
    pvz[slot] = -vzCar * 0.14 + (nextRand() - 0.5) * 1.4;

    pAge[slot] = 0;
    if (surface === 'asphalt') {
      if (isDriftSmoke) {
        const denseCore = (slot & 1) === 0;
        pLife[slot] = (denseCore ? 0.72 : 0.92) + nextRand() * 0.26;
        pBaseScale[slot] = (denseCore ? 0.22 : 0.16) + nextRand() * 0.08;
        pGrowRate[slot] = (denseCore ? 0.62 : 0.94) + nextRand() * 0.34;
        pvy[slot] = (denseCore ? 0.55 : 0.92) + nextRand() * 0.75;
        particleMesh.setColorAt(slot, denseCore ? COLOR_DRIFT_SMOKE_CORE : COLOR_DRIFT_SMOKE);
      } else {
        pLife[slot] = 0.55 + nextRand() * 0.35;
        pBaseScale[slot] = 0.14 + nextRand() * 0.09;
        pGrowRate[slot] = 0.55 + nextRand() * 0.38;
        particleMesh.setColorAt(slot, COLOR_SMOKE);
      }
    } else if (surface === 'gravel') {
      pLife[slot] = 0.50 + nextRand() * 0.35;
      pBaseScale[slot] = 0.13 + nextRand() * 0.08;
      pGrowRate[slot] = 0.48 + nextRand() * 0.30;
      particleMesh.setColorAt(slot, COLOR_GRAVEL);
    } else {
      pLife[slot] = 0.42 + nextRand() * 0.28;
      pBaseScale[slot] = 0.10 + nextRand() * 0.06;
      pGrowRate[slot] = 0.36 + nextRand() * 0.24;
      particleMesh.setColorAt(slot, COLOR_GRASS);
    }

    if (particleMesh.instanceColor) {
      particleMesh.instanceColor.needsUpdate = true;
    }
  }

  return {
    group,
    setQuality(quality: GraphicsQuality): void {
      const cfg = QUALITY_BUDGET[quality];
      maxActiveParticles = cfg.count;
      emissionRateScale = cfg.rateScale;
      particleMesh.count = maxActiveParticles;

      for (let i = maxActiveParticles; i < MAX_PARTICLES; i++) {
        pAge[i] = pLife[i];
        particleMesh.setMatrixAt(i, zeroMatrix);
      }
      particleMesh.instanceMatrix.needsUpdate = true;
    },

    update(contacts: readonly WheelContactSample[], state: VehicleState, dt: number): void {
      const safeDt = clamp(dt, 0, 0.05);
      let dirtyStartQuad = -1;
      let dirtyQuadCount = 0;
      const isDrifting = state.driftState === 'initiating' || state.driftState === 'drifting';
      const driftIntensity = clamp(state.driftIntensity ?? 0, 0, 1);
      const driftStage = state.driftStage ?? 'none';
      const stageAlphaBoost =
        driftStage === 'out_of_control' ? 0.16 : driftStage === 'high_risk' ? 0.09 : 0;
      const stageSmokeBoost =
        driftStage === 'out_of_control' ? 1.5 : driftStage === 'high_risk' ? 1.25 : 1.0;

      const count = Math.min(4, contacts.length);
      for (let i = 0; i < count; i++) {
        const c = contacts[i];
        const isRear = c.id === 'RL' || c.id === 'RR';
        const isRearDrift = isDrifting && isRear;
        const absSlipRatio = Math.abs(c.slipRatio);
        const absSlipAngle = Math.abs(c.slipAngleRad);
        const isSlidingAsphalt =
          c.surface === 'asphalt' &&
          c.speedMs > 5 &&
          (absSlipRatio > 0.15 || absSlipAngle > 0.14 || isRearDrift);

        if (isSlidingAsphalt) {
          if (hasPrevContact[i]) {
            const prev = prevContacts[i];
            const dx = c.worldPos.x - prev.x;
            const dz = c.worldPos.z - prev.z;
            const distSq = dx * dx + dz * dz;

            if (distSq >= SKID_MAX_STEP_SQ) {
              prev.copy(c.worldPos);
            } else if (distSq >= SKID_MIN_STEP_SQ) {
              const dist = Math.sqrt(distSq);
              const halfW = isRear ? (isRearDrift ? 0.17 : 0.15) : 0.125;
              const latX = (-dz / dist) * halfW;
              const latZ = (dx / dist) * halfW;
              const slipIntensity = isRearDrift
                ? Math.max(absSlipRatio, absSlipAngle, 0.28 + driftIntensity * 0.25)
                : Math.max(absSlipRatio, absSlipAngle);
              const alpha = clamp((slipIntensity - 0.13) * 2.1 + (isRearDrift ? stageAlphaBoost : 0), 0.18, 0.85);

              if (dirtyQuadCount === 0) {
                dirtyStartQuad = skidHead;
              }
              dirtyQuadCount++;
              writeSkidQuad(
                prev.x,
                prev.y + SKID_Y_OFFSET,
                prev.z,
                c.worldPos.x,
                c.worldPos.y + SKID_Y_OFFSET,
                c.worldPos.z,
                latX,
                latZ,
                alpha,
              );
              prev.copy(c.worldPos);
            }
          } else {
            prevContacts[i].copy(c.worldPos);
            hasPrevContact[i] = true;
          }
        } else {
          hasPrevContact[i] = false;
        }

        // Particle emission check
        let emitRate = 0;
        const driftSmoke = isRearDrift && c.surface === 'asphalt';
        if (c.surface === 'asphalt' && c.speedMs > 6 && (absSlipRatio > 0.28 || absSlipAngle > 0.26 || driftSmoke)) {
          const severity = clamp(Math.max(absSlipRatio, absSlipAngle) * 1.3, 0.25, 1.0);
          if (driftSmoke) {
            const driftBoost = (1.6 + driftIntensity * 1.4) * stageSmokeBoost;
            emitRate = 24 * Math.max(severity, 0.45 + driftIntensity * 0.55) * driftBoost;
          } else {
            emitRate = 20 * severity;
          }
        } else if (c.surface === 'gravel' && c.speedMs > 3.5) {
          emitRate = clamp(c.speedMs * 1.3, 6, 30);
        } else if (c.surface === 'grass' && c.speedMs > 4.5) {
          emitRate = clamp(c.speedMs * 1.0, 5, 22);
        }

        if (emitRate > 0 && safeDt > 0) {
          emitAccum[i] += emitRate * emissionRateScale * safeDt;
          const toSpawn = Math.min(3, Math.floor(emitAccum[i]));
          if (toSpawn > 0) {
            emitAccum[i] -= toSpawn;
            for (let s = 0; s < toSpawn; s++) {
              spawnParticle(
                c.worldPos.x,
                c.worldPos.y,
                c.worldPos.z,
                state.velocity.x,
                state.velocity.z,
                c.surface,
                driftSmoke,
              );
            }
          }
        } else {
          emitAccum[i] = 0;
        }
      }

      if (dirtyQuadCount > 0 && dirtyStartQuad >= 0) {
        const count = Math.min(dirtyQuadCount, MAX_SKID_QUADS);
        const tailQuads = Math.min(count, MAX_SKID_QUADS - dirtyStartQuad);
        const wrapQuads = count - tailQuads;

        posAttr.clearUpdateRanges();
        colAttr.clearUpdateRanges();
        posAttr.addUpdateRange(dirtyStartQuad * 12, tailQuads * 12);
        colAttr.addUpdateRange(dirtyStartQuad * 16, tailQuads * 16);
        if (wrapQuads > 0) {
          posAttr.addUpdateRange(0, wrapQuads * 12);
          colAttr.addUpdateRange(0, wrapQuads * 16);
        }
        posAttr.needsUpdate = true;
        colAttr.needsUpdate = true;
      }

      // Integrate active particles
      const drag = Math.exp(-2.8 * safeDt);
      let anyMatrixUpdate = false;
      for (let i = 0; i < maxActiveParticles; i++) {
        const life = pLife[i];
        const age = pAge[i];
        if (age >= life) continue;

        const nextAge = age + safeDt;
        pAge[i] = nextAge;
        anyMatrixUpdate = true;

        if (nextAge >= life) {
          particleMesh.setMatrixAt(i, zeroMatrix);
          continue;
        }

        pvx[i] *= drag;
        pvy[i] = pvy[i] * drag + 0.35 * safeDt;
        pvz[i] *= drag;

        px[i] += pvx[i] * safeDt;
        py[i] += pvy[i] * safeDt;
        pz[i] += pvz[i] * safeDt;

        const t = nextAge / life;
        const fade = t < 0.15 ? t / 0.15 : 1 - (t - 0.15) / 0.85;
        const scale = Math.max(0.001, (pBaseScale[i] + nextAge * pGrowRate[i]) * fade);

        scratchPos.set(px[i], py[i], pz[i]);
        scratchScale.set(scale, scale * 0.78, scale);
        scratchMatrix.compose(scratchPos, scratchQuat, scratchScale);
        particleMesh.setMatrixAt(i, scratchMatrix);
      }

      if (anyMatrixUpdate) {
        particleMesh.instanceMatrix.needsUpdate = true;
      }
    },

    clear(): void {
      skidHead = 0;
      positions.fill(0);
      colors.fill(0);
      posAttr.clearUpdateRanges();
      colAttr.clearUpdateRanges();
      posAttr.needsUpdate = true;
      colAttr.needsUpdate = true;

      for (let i = 0; i < 4; i++) {
        hasPrevContact[i] = false;
        emitAccum[i] = 0;
      }

      for (let i = 0; i < MAX_PARTICLES; i++) {
        pAge[i] = pLife[i];
        particleMesh.setMatrixAt(i, zeroMatrix);
      }
      particleMesh.instanceMatrix.needsUpdate = true;
    },
  };
}
