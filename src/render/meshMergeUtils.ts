import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export interface GeometryPart {
  geo: THREE.BufferGeometry;
  matrix?: THREE.Matrix4;
  color?: number;
}

const tmpColor = new THREE.Color();

/**
 * Normalize a BufferGeometry into non-indexed form with consistent position/normal/uv
 * (and optional vertex color) attributes so BufferGeometryUtils.mergeGeometries never fails.
 */
export function normalizeGeometryForMerge(
  geo: THREE.BufferGeometry,
  matrix?: THREE.Matrix4,
  withColors = false,
  colorHex = 0xffffff,
): THREE.BufferGeometry {
  const nonIndexed = geo.index ? geo.toNonIndexed() : geo.clone();
  if (matrix) {
    nonIndexed.applyMatrix4(matrix);
  }
  if (!nonIndexed.getAttribute('normal')) {
    nonIndexed.computeVertexNormals();
  }

  const posAttr = nonIndexed.getAttribute('position');
  const vertCount = posAttr ? posAttr.count : 0;

  if (!nonIndexed.getAttribute('uv')) {
    nonIndexed.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(vertCount * 2), 2));
  }

  // Remove any extra attributes (e.g. tangent, uv1) not shared by all geometries
  for (const attrName of Object.keys(nonIndexed.attributes)) {
    if (
      attrName !== 'position' &&
      attrName !== 'normal' &&
      attrName !== 'uv' &&
      !(withColors && attrName === 'color')
    ) {
      nonIndexed.deleteAttribute(attrName);
    }
  }

  if (withColors) {
    tmpColor.setHex(colorHex);
    const colors = new Float32Array(vertCount * 3);
    for (let i = 0; i < vertCount; i++) {
      const idx = i * 3;
      colors[idx] = tmpColor.r;
      colors[idx + 1] = tmpColor.g;
      colors[idx + 2] = tmpColor.b;
    }
    nonIndexed.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  }

  return nonIndexed;
}

/**
 * Merge multiple transformed BufferGeometries into a single BufferGeometry.
 */
export function mergeGeometryParts(
  parts: readonly GeometryPart[],
  withColors = false,
): THREE.BufferGeometry {
  if (parts.length === 0) {
    return new THREE.BufferGeometry();
  }
  const normalized = parts.map((p) =>
    normalizeGeometryForMerge(p.geo, p.matrix, withColors, p.color ?? 0xffffff),
  );
  const merged = mergeGeometries(normalized, false);
  for (const g of normalized) {
    g.dispose();
  }
  if (!merged) {
    throw new Error('Failed to merge normalized BufferGeometries.');
  }
  return merged;
}

/**
 * Merge static single-material child Mesh objects inside a Group by material reference
 * to collapse hundreds of static building/gantry sub-meshes into minimal draw calls.
 */
export function batchGroupByMaterial(
  group: THREE.Group,
  castShadow = false,
  receiveShadow = false,
): void {
  group.updateMatrixWorld(true);
  const rootInv = new THREE.Matrix4().copy(group.matrixWorld).invert();
  const byMat = new Map<THREE.Material, Array<{ mesh: THREE.Mesh; matrix: THREE.Matrix4 }>>();

  group.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || Array.isArray(mesh.material)) return;
    if ((obj as THREE.InstancedMesh).isInstancedMesh) return;

    const relMatrix = new THREE.Matrix4().multiplyMatrices(rootInv, mesh.matrixWorld);
    let bucket = byMat.get(mesh.material);
    if (!bucket) {
      bucket = [];
      byMat.set(mesh.material, bucket);
    }
    bucket.push({ mesh, matrix: relMatrix });
  });

  for (const [mat, entries] of byMat.entries()) {
    if (entries.length <= 1) {
      if (entries.length === 1) {
        entries[0].mesh.castShadow = castShadow;
        entries[0].mesh.receiveShadow = receiveShadow;
      }
      continue;
    }

    const parts: GeometryPart[] = [];
    for (const entry of entries) {
      parts.push({ geo: entry.mesh.geometry, matrix: entry.matrix });
      entry.mesh.parent?.remove(entry.mesh);
    }

    const mergedGeo = mergeGeometryParts(parts, false);
    for (const p of parts) {
      p.geo.dispose();
    }
    const mergedMesh = new THREE.Mesh(mergedGeo, mat);
    mergedMesh.castShadow = castShadow;
    mergedMesh.receiveShadow = receiveShadow;
    group.add(mergedMesh);
  }
}
