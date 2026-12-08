import * as THREE from 'three';
import { clamp, type RacingLinePoint, type TrackQuery } from '../contracts/index';

function colorForPoint(pt: RacingLinePoint, minSpeed: number, maxSpeed: number): THREE.Color {
  if (pt.brakeZone) {
    return new THREE.Color('#e63946');
  }
  const span = Math.max(1, maxSpeed - minSpeed);
  const t = clamp((pt.targetSpeed - minSpeed) / span, 0, 1);
  if (t >= 0.65) {
    return new THREE.Color('#2ec4b6');
  }
  if (t >= 0.35) {
    return new THREE.Color('#ffb703');
  }
  return new THREE.Color('#e63946');
}

export function buildRacingLineOverlay(track: TrackQuery): THREE.Mesh {
  const points = track.definition.racingLine;
  if (points.length < 3) {
    const empty = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
    empty.visible = false;
    return empty;
  }

  let minSpeed = Infinity;
  let maxSpeed = -Infinity;
  for (const pt of points) {
    if (pt.targetSpeed < minSpeed) minSpeed = pt.targetSpeed;
    if (pt.targetSpeed > maxSpeed) maxSpeed = pt.targetSpeed;
  }

  const halfRibbon = 0.28;
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    const c = track.sampleCenterline(pt.s);
    const col = colorForPoint(pt, minSpeed, maxSpeed);

    const lx = pt.position.x - c.right.x * halfRibbon;
    const lz = pt.position.z - c.right.z * halfRibbon;
    const rx = pt.position.x + c.right.x * halfRibbon;
    const rz = pt.position.z + c.right.z * halfRibbon;
    const y = pt.position.y + 0.032;

    positions.push(lx, y, lz, rx, y, rz);
    colors.push(col.r, col.g, col.b, col.r, col.g, col.b);
  }

  const count = points.length;
  for (let i = 0; i < count; i++) {
    const a = i * 2;
    const b = i * 2 + 1;
    const next = ((i + 1) % count) * 2;
    const c = next;
    const d = next + 1;
    indices.push(a, b, c, b, d, c);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);

  const mat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'racing-line-overlay';
  return mesh;
}
