export type MedalTier = 'gold' | 'silver' | 'bronze' | 'none';

export interface MedalTierConfig {
  readonly tier: Exclude<MedalTier, 'none'>;
  readonly targetTimeMs: number;
  readonly bonusCr: number;
  readonly labelZh: string;
  readonly labelEn: string;
}

export interface TrackMedalTargets {
  readonly gold: MedalTierConfig;
  readonly silver: MedalTierConfig;
  readonly bronze: MedalTierConfig;
}

export interface MedalEvaluation {
  readonly tier: MedalTier;
  readonly labelZh: string;
  readonly labelEn: string;
  readonly bonusCr: number;
}

export const GP_CIRCUIT_01_MEDALS: TrackMedalTargets = {
  gold: {
    tier: 'gold',
    targetTimeMs: 48_000,
    bonusCr: 150,
    labelZh: '金牌',
    labelEn: 'GOLD',
  },
  silver: {
    tier: 'silver',
    targetTimeMs: 54_000,
    bonusCr: 90,
    labelZh: '银牌',
    labelEn: 'SILVER',
  },
  bronze: {
    tier: 'bronze',
    targetTimeMs: 62_000,
    bonusCr: 45,
    labelZh: '铜牌',
    labelEn: 'BRONZE',
  },
};

export const TOKYO_EXPRESSWAY_MEDALS: TrackMedalTargets = {
  gold: {
    tier: 'gold',
    targetTimeMs: 64_000,
    bonusCr: 220,
    labelZh: '金牌',
    labelEn: 'GOLD',
  },
  silver: {
    tier: 'silver',
    targetTimeMs: 72_000,
    bonusCr: 130,
    labelZh: '银牌',
    labelEn: 'SILVER',
  },
  bronze: {
    tier: 'bronze',
    targetTimeMs: 82_000,
    bonusCr: 65,
    labelZh: '铜牌',
    labelEn: 'BRONZE',
  },
};

export function getTrackMedalTargets(trackId: string): TrackMedalTargets {
  return trackId === 'tokyo-expressway' ? TOKYO_EXPRESSWAY_MEDALS : GP_CIRCUIT_01_MEDALS;
}

export function evaluateMedal(trackId: string, bestLapMs: number | null): MedalEvaluation {
  if (bestLapMs === null || !Number.isFinite(bestLapMs) || bestLapMs <= 0) {
    return { tier: 'none', labelZh: '未达标', labelEn: 'NO MEDAL', bonusCr: 0 };
  }
  const targets = getTrackMedalTargets(trackId);
  if (bestLapMs <= targets.gold.targetTimeMs) {
    return targets.gold;
  }
  if (bestLapMs <= targets.silver.targetTimeMs) {
    return targets.silver;
  }
  if (bestLapMs <= targets.bronze.targetTimeMs) {
    return targets.bronze;
  }
  return { tier: 'none', labelZh: '完赛', labelEn: 'FINISHER', bonusCr: 0 };
}

export interface NextTargetMedalInfo {
  readonly tier: Exclude<MedalTier, 'none'>;
  readonly targetTimeMs: number;
  readonly labelZh: string;
  readonly achievedGold: boolean;
}

export function getNextTargetMedal(
  trackId: string,
  bestLapMs: number | null,
): NextTargetMedalInfo {
  const targets = getTrackMedalTargets(trackId);
  if (bestLapMs === null || !Number.isFinite(bestLapMs) || bestLapMs > targets.bronze.targetTimeMs) {
    return {
      tier: 'bronze',
      targetTimeMs: targets.bronze.targetTimeMs,
      labelZh: targets.bronze.labelZh,
      achievedGold: false,
    };
  }
  if (bestLapMs > targets.silver.targetTimeMs) {
    return {
      tier: 'silver',
      targetTimeMs: targets.silver.targetTimeMs,
      labelZh: targets.silver.labelZh,
      achievedGold: false,
    };
  }
  return {
    tier: 'gold',
    targetTimeMs: targets.gold.targetTimeMs,
    labelZh: targets.gold.labelZh,
    achievedGold: bestLapMs <= targets.gold.targetTimeMs,
  };
}
