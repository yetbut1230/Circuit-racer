import * as THREE from 'three';
import type { TrackQuery } from '../contracts/index';
import { createDynamicRacingLine } from './racingLineBuilder';

export {
  createDynamicRacingLine,
  RACING_LINE_THRESHOLDS,
  type DynamicRacingLine,
} from './racingLineBuilder';

export function buildRacingLineOverlay(track: TrackQuery): THREE.Mesh {
  return createDynamicRacingLine(track).mesh;
}
