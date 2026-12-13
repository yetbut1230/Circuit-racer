import { wrapArcLength, type TunnelZone } from '../contracts/index';

export type TokyoRoadZone = 'bayfront' | 'urban-canyon' | 'tunnel' | 'arena-green';

export interface TokyoZoneSpan {
  readonly startS: number;
  readonly endS: number;
  readonly zone: TokyoRoadZone;
}

export function isSInTokyoTunnel(
  s: number,
  tunnelZones: readonly TunnelZone[] | undefined,
  totalLength: number,
  marginM = 0,
): boolean {
  if (!tunnelZones || tunnelZones.length === 0) return false;
  const ws = wrapArcLength(s, totalLength);
  for (const z of tunnelZones) {
    const a = wrapArcLength(z.startS - marginM, totalLength);
    const b = wrapArcLength(z.endS + marginM, totalLength);
    if (a <= b ? ws >= a && ws <= b : ws >= a || ws <= b) return true;
  }
  return false;
}

export function getTokyoRoadZone(
  s: number,
  totalLength: number,
  tunnelZones?: readonly TunnelZone[],
): TokyoRoadZone {
  if (isSInTokyoTunnel(s, tunnelZones, totalLength)) return 'tunnel';
  const frac = wrapArcLength(s, totalLength) / totalLength;
  if (frac < 0.34 || frac >= 0.9) return 'bayfront';
  if (frac < 0.63) return 'urban-canyon';
  return 'arena-green';
}

/** Contiguous spans covering [0,total), split at zone boundaries and tunnel edges. */
export function getTokyoZoneSpans(
  totalLength: number,
  tunnelZones?: readonly TunnelZone[],
): TokyoZoneSpan[] {
  const cuts = new Set<number>([0, totalLength, 0.34 * totalLength, 0.63 * totalLength, 0.9 * totalLength]);
  for (const z of tunnelZones ?? []) {
    cuts.add(wrapArcLength(z.startS, totalLength));
    cuts.add(wrapArcLength(z.endS, totalLength));
  }
  const pts = [...cuts].sort((a, b) => a - b);
  const spans: TokyoZoneSpan[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const startS = pts[i];
    const endS = pts[i + 1];
    if (endS - startS < 1e-6) continue;
    const zone = getTokyoRoadZone((startS + endS) / 2, totalLength, tunnelZones);
    const last = spans[spans.length - 1];
    if (last && last.zone === zone && last.endS === startS) {
      spans[spans.length - 1] = { startS: last.startS, endS, zone };
    } else {
      spans.push({ startS, endS, zone });
    }
  }
  return spans;
}
