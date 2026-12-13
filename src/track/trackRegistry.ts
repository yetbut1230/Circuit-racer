import type { StorageAdapter } from '../contracts/race';
import type { TrackQuery } from '../contracts/track';
import { loadGhostReplay } from '../race/ghostSystem';
import { createGpCircuit01 } from './presets/gpCircuit01';
import { createTokyoExpressway } from './presets/tokyoExpressway';

export type TrackId = 'gp-circuit-01' | 'tokyo-expressway';

export const DEFAULT_TRACK_ID: TrackId = 'gp-circuit-01';
export const TRACK_STORAGE_KEY = 'circuit-racer:selected-track:v1';

export interface TrackCatalogEntry {
  readonly id: TrackId;
  readonly name: string;
  readonly nameZh: string;
  readonly styleTag: string;
  readonly styleTagZh: string;
  readonly isNight: boolean;
  readonly lengthKm: number;
}

export const TRACK_REGISTRY: readonly TrackCatalogEntry[] = [
  {
    id: 'gp-circuit-01',
    name: 'GP Circuit 01',
    nameZh: '林荫大奖赛赛道',
    styleTag: 'DAY · GP',
    styleTagZh: '白天 · GP 赛道',
    isNight: false,
    lengthKm: 1.82,
  },
  {
    id: 'tokyo-expressway',
    name: 'Tokyo Expressway',
    nameZh: '东京首都高 · 夜',
    styleTag: 'NIGHT · C1',
    styleTagZh: '夜间 · 高架都市高速',
    isNight: true,
    lengthKm: 3.24,
  },
];

export function getTrackCatalogEntry(id: string): TrackCatalogEntry {
  return TRACK_REGISTRY.find((entry) => entry.id === id) ?? TRACK_REGISTRY[0];
}

export function createTrackById(id: string): TrackQuery {
  return id === 'tokyo-expressway' ? createTokyoExpressway() : createGpCircuit01();
}

export function getTrackBestLapMs(storage: StorageAdapter, trackId: string): number | null {
  return loadGhostReplay(storage, trackId)?.lapTimeMs ?? null;
}
