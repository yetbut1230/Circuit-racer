import { clamp, wrapArcLength, type TrackQuery, type VehicleState } from '../contracts/index';

export type CalloutTier = 'green' | 'blue' | 'gold';
export type CalloutTone = CalloutTier;

export type CalloutKind =
  | 'drift'
  | 'early_drift'
  | 'racing_line'
  | 'top_speed'
  | 'corner_entry'
  | 'corner_exit'
  | 'full_speed_corner'
  | 'sector_pb';

export interface ActiveCalloutItem {
  id: number;
  kind: CalloutKind;
  title: string;
  detail: string;
  tier: CalloutTier;
  rewardCr: number;
  live: boolean;
}

export interface ActionCalloutListener {
  onPushOrUpdate(item: ActiveCalloutItem): void;
  onComplete(id: number, finalDetail: string, rewardCr: number): void;
  onCancel(id: number): void;
}

export interface ActionCalloutSummary {
  skillBonus: number;
  actionCount: number;
}

const MAX_SESSION_SKILL_BONUS_CR = 400;

const DRIFT_TRIGGER_S = 0.8;
const DRIFT_BLUE_S = 1.8;
const DRIFT_GOLD_S = 3.0;
const EARLY_DRIFT_CURVATURE = 0.012;
const EARLY_DRIFT_SPEED_MS = 26;

const TOP_SPEED_THRESHOLD_MS = 200 / 3.6;
const TOP_SPEED_RELEASE_MS = 190 / 3.6;
const TOP_SPEED_TRIGGER_S = 2.0;
const TOP_SPEED_GOLD_S = 3.5;
const TOP_SPEED_MILESTONE_S = 6.0;

const RACING_LINE_MAX_OFFSET_M = 1.25;
const RACING_LINE_MIN_SPEED_MS = 135 / 3.6;
const RACING_LINE_TRIGGER_S = 2.2;

const CORNER_ENTRY_CURVATURE = 0.0135;
const CORNER_EXIT_CURVATURE = 0.0085;
const CORNER_ENTRY_SPEED_MS = 110 / 3.6;
const CORNER_EXIT_SPEED_MS = 95 / 3.6;
const FULL_SPEED_CORNER_MS = 150 / 3.6;

export class ActionCalloutEngine {
  private nextId = 1;
  private skillBonus = 0;
  private actionCount = 0;
  private prevSpeedMs = 0;

  // Drift maneuver state
  private driftElapsedS = 0;
  private driftActiveId: number | null = null;
  private driftHighRisk = false;
  private driftLastLabel = '';
  private driftLastTier: CalloutTier = 'green';
  private driftCooldownS = 0;
  private earlyDriftCooldownS = 0;
  private earlyDriftFiredThisDrift = false;

  // Top-speed maneuver state
  private topSpeedElapsedS = 0;
  private topSpeedActiveId: number | null = null;
  private topSpeedLastLabel = '';
  private topSpeedLastTier: CalloutTier = 'blue';
  private topSpeedCooldownS = 0;

  // Clean racing line state
  private lineElapsedS = 0;
  private lineCooldownS = 0;
  private lineCursorIdx = 0;

  // Cornering maneuver state
  private inTrackedCorner = false;
  private cornerTainted = false;
  private cornerBraked = false;
  private cornerHighRiskDriftS = 0;
  private cornerCooldownS = 0;

  constructor(private readonly listener: ActionCalloutListener) {}

  private computeDriftReward(elapsedS: number, highRisk: boolean): number {
    const tier = this.getDriftTier(elapsedS).tier;
    if (tier === 'gold') {
      return clamp(Math.round(40 + (elapsedS - DRIFT_GOLD_S) * 8 + (highRisk ? 4 : 0)), 40, 50);
    }
    if (tier === 'blue') {
      return clamp(Math.round(20 + (elapsedS - DRIFT_BLUE_S) * 8 + (highRisk ? 4 : 0)), 20, 30);
    }
    return clamp(Math.round(12 + (elapsedS - DRIFT_TRIGGER_S) * 3), 12, 15);
  }

  private grantReward(rawAmount: number): number {
    if (rawAmount <= 0 || this.skillBonus >= MAX_SESSION_SKILL_BONUS_CR) return 0;
    const awarded = Math.min(rawAmount, MAX_SESSION_SKILL_BONUS_CR - this.skillBonus);
    if (awarded > 0) {
      this.skillBonus += awarded;
      this.actionCount += 1;
    }
    return awarded;
  }

  public reset(): void {
    this.nextId = 1;
    this.skillBonus = 0;
    this.actionCount = 0;
    this.prevSpeedMs = 0;

    this.driftElapsedS = 0;
    this.driftActiveId = null;
    this.driftHighRisk = false;
    this.driftLastLabel = '';
    this.driftLastTier = 'green';
    this.driftCooldownS = 0;
    this.earlyDriftCooldownS = 0;
    this.earlyDriftFiredThisDrift = false;

    this.topSpeedElapsedS = 0;
    this.topSpeedActiveId = null;
    this.topSpeedLastLabel = '';
    this.topSpeedLastTier = 'blue';
    this.topSpeedCooldownS = 0;

    this.lineElapsedS = 0;
    this.lineCooldownS = 0;
    this.lineCursorIdx = 0;

    this.inTrackedCorner = false;
    this.cornerTainted = false;
    this.cornerBraked = false;
    this.cornerHighRiskDriftS = 0;
    this.cornerCooldownS = 0;
  }

  public getSummary(): ActionCalloutSummary {
    return {
      skillBonus: this.skillBonus,
      actionCount: this.actionCount,
    };
  }

  public notifySectorPb(sector: 1 | 2 | 3, _timeMs: number): void {
    const rewardCr = this.grantReward(40);
    const id = this.nextId++;
    const detail = `S${sector} PB`;
    this.listener.onPushOrUpdate({
      id,
      kind: 'sector_pb',
      title: '刷新最佳分段',
      detail,
      tier: 'gold',
      rewardCr,
      live: false,
    });
    this.listener.onComplete(id, detail, rewardCr);
  }

  public step(vehicle: VehicleState, track: TrackQuery, dt: number): void {
    if (dt <= 0) return;

    this.driftCooldownS = Math.max(0, this.driftCooldownS - dt);
    this.earlyDriftCooldownS = Math.max(0, this.earlyDriftCooldownS - dt);
    this.topSpeedCooldownS = Math.max(0, this.topSpeedCooldownS - dt);
    this.lineCooldownS = Math.max(0, this.lineCooldownS - dt);
    this.cornerCooldownS = Math.max(0, this.cornerCooldownS - dt);

    const barrierHit =
      track.queryBarrier(vehicle.position, 1.15, vehicle.s).hit ||
      (vehicle.brake < 0.2 && this.prevSpeedMs - vehicle.speedMs > 6.5);
    this.prevSpeedMs = vehicle.speedMs;

    const center = track.sampleCenterline(vehicle.s);
    const absCurvature = Math.abs(center.curvature);

    this.updateDrift(vehicle, absCurvature, barrierHit, dt);
    this.updateTopSpeed(vehicle, barrierHit, dt);
    this.updateRacingLinePrecision(vehicle, track, barrierHit, dt);
    this.updateCornering(vehicle, absCurvature, barrierHit, dt);
  }

  private getDriftTier(elapsedS: number): { tier: CalloutTier; title: string } {
    if (elapsedS >= DRIFT_GOLD_S) {
      return { tier: 'gold', title: '极限漂移' };
    }
    if (elapsedS >= DRIFT_BLUE_S) {
      return { tier: 'blue', title: this.driftHighRisk ? '高危控漂' : '维持漂移' };
    }
    return { tier: 'green', title: '维持漂移' };
  }

  private updateDrift(
    vehicle: VehicleState,
    absCurvature: number,
    barrierHit: boolean,
    dt: number,
  ): void {
    const stage = vehicle.driftStage ?? 'none';

    if (stage === 'out_of_control' || barrierHit) {
      if (this.driftActiveId !== null) {
        this.listener.onCancel(this.driftActiveId);
        this.driftActiveId = null;
        this.driftCooldownS = 2.0;
      }
      this.driftElapsedS = 0;
      this.driftHighRisk = false;
      this.driftLastLabel = '';
      this.driftLastTier = 'green';
      this.earlyDriftFiredThisDrift = false;
      return;
    }

    const isCleanDrifting =
      (stage === 'safe' || stage === 'high_risk') && vehicle.speedMs > 10 && vehicle.onTrack;

    if (isCleanDrifting) {
      if (
        !this.earlyDriftFiredThisDrift &&
        this.earlyDriftCooldownS <= 0 &&
        this.driftElapsedS < 0.35 &&
        absCurvature >= EARLY_DRIFT_CURVATURE &&
        vehicle.speedMs >= EARLY_DRIFT_SPEED_MS
      ) {
        this.earlyDriftFiredThisDrift = true;
        this.earlyDriftCooldownS = 5.0;
        const rewardCr = this.grantReward(10);
        const id = this.nextId++;
        const speedKmh = `${Math.round(vehicle.speedMs * 3.6)} KM/H`;
        this.listener.onPushOrUpdate({
          id,
          kind: 'early_drift',
          title: '提前漂移',
          detail: speedKmh,
          tier: 'green',
          rewardCr,
          live: false,
        });
        this.listener.onComplete(id, speedKmh, rewardCr);
      }

      if (this.driftCooldownS > 0 && this.driftActiveId === null) {
        return;
      }
      this.driftElapsedS += dt;
      if (stage === 'high_risk') {
        this.driftHighRisk = true;
      }

      if (this.driftElapsedS >= DRIFT_TRIGGER_S) {
        const label = `${this.driftElapsedS.toFixed(1)}s`;
        const { tier, title } = this.getDriftTier(this.driftElapsedS);
        const estCr = Math.min(
          this.computeDriftReward(this.driftElapsedS, this.driftHighRisk),
          Math.max(0, MAX_SESSION_SKILL_BONUS_CR - this.skillBonus),
        );

        if (this.driftActiveId === null) {
          this.driftActiveId = this.nextId++;
          this.driftLastLabel = label;
          this.driftLastTier = tier;
          this.listener.onPushOrUpdate({
            id: this.driftActiveId,
            kind: 'drift',
            title,
            detail: label,
            tier,
            rewardCr: estCr,
            live: true,
          });
        } else if (label !== this.driftLastLabel || tier !== this.driftLastTier) {
          this.driftLastLabel = label;
          this.driftLastTier = tier;
          this.listener.onPushOrUpdate({
            id: this.driftActiveId,
            kind: 'drift',
            title,
            detail: label,
            tier,
            rewardCr: estCr,
            live: true,
          });
        }
      }
      return;
    }

    if (this.driftActiveId !== null) {
      const rawReward = this.computeDriftReward(this.driftElapsedS, this.driftHighRisk);
      const rewardCr = this.grantReward(rawReward);
      const finalLabel = `${this.driftElapsedS.toFixed(1)}s`;
      this.listener.onComplete(this.driftActiveId, finalLabel, rewardCr);
      this.driftActiveId = null;
      this.driftCooldownS = 2.5;
    }

    this.driftElapsedS = 0;
    this.driftHighRisk = false;
    this.driftLastLabel = '';
    this.driftLastTier = 'green';
    this.earlyDriftFiredThisDrift = false;
  }

  private updateTopSpeed(vehicle: VehicleState, barrierHit: boolean, dt: number): void {
    if (barrierHit || !vehicle.onTrack) {
      if (this.topSpeedActiveId !== null) {
        this.listener.onCancel(this.topSpeedActiveId);
        this.topSpeedActiveId = null;
        this.topSpeedCooldownS = 4.0;
      }
      this.topSpeedElapsedS = 0;
      this.topSpeedLastLabel = '';
      this.topSpeedLastTier = 'blue';
      return;
    }

    const maintaining =
      this.topSpeedActiveId !== null
        ? vehicle.speedMs >= TOP_SPEED_RELEASE_MS
        : vehicle.speedMs >= TOP_SPEED_THRESHOLD_MS;

    if (maintaining) {
      if (this.topSpeedCooldownS > 0 && this.topSpeedActiveId === null) {
        return;
      }
      this.topSpeedElapsedS += dt;

      if (this.topSpeedElapsedS >= TOP_SPEED_TRIGGER_S) {
        const label = `${this.topSpeedElapsedS.toFixed(1)}s`;
        const tier: CalloutTier = this.topSpeedElapsedS >= TOP_SPEED_GOLD_S ? 'gold' : 'blue';
        const rawEstCr =
          tier === 'gold'
            ? clamp(Math.round(40 + (this.topSpeedElapsedS - TOP_SPEED_GOLD_S) * 4), 40, 50)
            : clamp(Math.round(20 + (this.topSpeedElapsedS - TOP_SPEED_TRIGGER_S) * 6), 20, 30);
        const estCr = Math.min(rawEstCr, Math.max(0, MAX_SESSION_SKILL_BONUS_CR - this.skillBonus));

        if (this.topSpeedActiveId === null) {
          this.topSpeedActiveId = this.nextId++;
          this.topSpeedLastLabel = label;
          this.topSpeedLastTier = tier;
          this.listener.onPushOrUpdate({
            id: this.topSpeedActiveId,
            kind: 'top_speed',
            title: '极速行驶',
            detail: label,
            tier,
            rewardCr: estCr,
            live: true,
          });
        } else if (label !== this.topSpeedLastLabel || tier !== this.topSpeedLastTier) {
          this.topSpeedLastLabel = label;
          this.topSpeedLastTier = tier;
          this.listener.onPushOrUpdate({
            id: this.topSpeedActiveId,
            kind: 'top_speed',
            title: '极速行驶',
            detail: label,
            tier,
            rewardCr: estCr,
            live: true,
          });
        }

        if (this.topSpeedElapsedS >= TOP_SPEED_MILESTONE_S && this.topSpeedActiveId !== null) {
          const rewardCr = this.grantReward(45);
          this.listener.onComplete(this.topSpeedActiveId, label, rewardCr);
          this.topSpeedActiveId = null;
          this.topSpeedElapsedS = 0;
          this.topSpeedLastLabel = '';
          this.topSpeedLastTier = 'blue';
          this.topSpeedCooldownS = 6.0;
        }
      }
      return;
    }

    if (this.topSpeedActiveId !== null) {
      const tier: CalloutTier = this.topSpeedElapsedS >= TOP_SPEED_GOLD_S ? 'gold' : 'blue';
      const rawReward =
        tier === 'gold'
          ? clamp(Math.round(40 + (this.topSpeedElapsedS - TOP_SPEED_GOLD_S) * 4), 40, 50)
          : clamp(Math.round(20 + (this.topSpeedElapsedS - TOP_SPEED_TRIGGER_S) * 6), 20, 30);
      const rewardCr = this.grantReward(rawReward);
      const finalLabel = `${this.topSpeedElapsedS.toFixed(1)}s`;
      this.listener.onComplete(this.topSpeedActiveId, finalLabel, rewardCr);
      this.topSpeedActiveId = null;
      this.topSpeedCooldownS = 6.0;
    }

    this.topSpeedElapsedS = 0;
    this.topSpeedLastLabel = '';
    this.topSpeedLastTier = 'blue';
  }

  private updateRacingLinePrecision(
    vehicle: VehicleState,
    track: TrackQuery,
    barrierHit: boolean,
    dt: number,
  ): void {
    const rl = track.definition.racingLine;
    if (rl.length < 3 || barrierHit || !vehicle.onTrack || vehicle.speedMs < RACING_LINE_MIN_SPEED_MS) {
      this.lineElapsedS = 0;
      return;
    }
    if (this.lineCooldownS > 0) return;

    const totalLength = track.definition.totalLength;
    const carS = wrapArcLength(vehicle.s, totalLength);
    let idx = clamp(this.lineCursorIdx, 0, rl.length - 1);
    for (let step = 0; step < rl.length; step++) {
      const next = (idx + 1) % rl.length;
      let dCurr = Math.abs(rl[idx].s - carS);
      if (dCurr > totalLength * 0.5) dCurr = totalLength - dCurr;
      let dNext = Math.abs(rl[next].s - carS);
      if (dNext > totalLength * 0.5) dNext = totalLength - dNext;
      if (dNext <= dCurr) {
        idx = next;
      } else {
        break;
      }
    }
    this.lineCursorIdx = idx;

    if (Math.abs(vehicle.d - rl[idx].d) <= RACING_LINE_MAX_OFFSET_M) {
      this.lineElapsedS += dt;
      if (this.lineElapsedS >= RACING_LINE_TRIGGER_S) {
        this.lineElapsedS = 0;
        this.lineCooldownS = 8.0;
        const rewardCr = this.grantReward(12);
        const id = this.nextId++;
        const detail = `${this.lineElapsedS > 0 ? this.lineElapsedS.toFixed(1) : '2.2'}s`;
        this.listener.onPushOrUpdate({
          id,
          kind: 'racing_line',
          title: '精准走线',
          detail,
          tier: 'green',
          rewardCr,
          live: false,
        });
        this.listener.onComplete(id, detail, rewardCr);
      }
    } else {
      this.lineElapsedS = Math.max(0, this.lineElapsedS - dt * 1.5);
    }
  }

  private updateCornering(
    vehicle: VehicleState,
    absK: number,
    barrierHit: boolean,
    dt: number,
  ): void {
    if (!this.inTrackedCorner) {
      if (
        this.cornerCooldownS <= 0 &&
        absK >= CORNER_ENTRY_CURVATURE &&
        vehicle.speedMs >= CORNER_ENTRY_SPEED_MS &&
        vehicle.onTrack &&
        !barrierHit
      ) {
        this.inTrackedCorner = true;
        this.cornerTainted = false;
        this.cornerBraked = vehicle.brake > 0.12 || vehicle.speedMs < FULL_SPEED_CORNER_MS;
        this.cornerHighRiskDriftS = 0;
        const entryKmh = Math.round(vehicle.speedMs * 3.6);
        const rewardCr = this.grantReward(15);
        const id = this.nextId++;
        this.listener.onPushOrUpdate({
          id,
          kind: 'corner_entry',
          title: '高速入弯',
          detail: `${entryKmh} KM/H`,
          tier: 'green',
          rewardCr,
          live: false,
        });
        this.listener.onComplete(id, `${entryKmh} KM/H`, rewardCr);
      }
      return;
    }

    if (vehicle.brake > 0.12 || vehicle.speedMs < FULL_SPEED_CORNER_MS) {
      this.cornerBraked = true;
    }
    if (vehicle.driftStage === 'high_risk') {
      this.cornerHighRiskDriftS += dt;
    }
    if (barrierHit || !vehicle.onTrack || vehicle.driftStage === 'out_of_control') {
      this.cornerTainted = true;
    }

    if (absK < CORNER_EXIT_CURVATURE) {
      if (
        !this.cornerTainted &&
        vehicle.throttle >= 0.65 &&
        vehicle.speedMs >= CORNER_EXIT_SPEED_MS &&
        Math.abs(vehicle.yawRate) < 0.65
      ) {
        const id = this.nextId++;
        if (this.cornerHighRiskDriftS >= 1.5) {
          const rewardCr = this.grantReward(45);
          this.listener.onPushOrUpdate({
            id,
            kind: 'corner_exit',
            title: '高危长漂稳出弯',
            detail: `${Math.round(vehicle.speedMs * 3.6)} KM/H`,
            tier: 'gold',
            rewardCr,
            live: false,
          });
          this.listener.onComplete(id, `${Math.round(vehicle.speedMs * 3.6)} KM/H`, rewardCr);
        } else if (!this.cornerBraked) {
          const rewardCr = this.grantReward(28);
          this.listener.onPushOrUpdate({
            id,
            kind: 'full_speed_corner',
            title: '全速过弯',
            detail: `${Math.round(vehicle.speedMs * 3.6)} KM/H`,
            tier: 'blue',
            rewardCr,
            live: false,
          });
          this.listener.onComplete(id, `${Math.round(vehicle.speedMs * 3.6)} KM/H`, rewardCr);
        } else {
          const rewardCr = this.grantReward(25);
          this.listener.onPushOrUpdate({
            id,
            kind: 'corner_exit',
            title: '高速出弯',
            detail: `${Math.round(vehicle.speedMs * 3.6)} KM/H`,
            tier: 'blue',
            rewardCr,
            live: false,
          });
          this.listener.onComplete(id, `${Math.round(vehicle.speedMs * 3.6)} KM/H`, rewardCr);
        }
      }
      this.inTrackedCorner = false;
      this.cornerTainted = false;
      this.cornerBraked = false;
      this.cornerHighRiskDriftS = 0;
      this.cornerCooldownS = 5.0;
    }
  }
}
