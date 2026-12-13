import { formatCredits } from '../progression/index';
import type { MedalTier } from '../race/index';
import { CreditsBadgeController } from './creditsBadge';
import { formatLapTimeMs } from './hudController';

export interface RaceResultsSummary {
  trackName: string;
  carName: string;
  totalTimeMs: number;
  sessionBestLapMs: number | null;
  isNewBest: boolean;
  lapTimesMs: readonly number[];
  driftCount: number;
  driftTimeS: number;
  maxDriftAngleDeg: number;
  startBalance: number;
  finishReward: number;
  newBestBonus: number;
  driftBonus: number;
  skillBonus: number;
  skillActionCount: number;
  medalTier: MedalTier;
  medalLabel: string;
  medalBonus: number;
  totalEarned: number;
}

export interface ResultsOverlayOptions {
  container: HTMLElement;
  onRestart: () => void;
  onOpenGarage: () => void;
  onReturnToMenu: () => void;
  onTickSound?: (isFinal: boolean) => void;
}

const ICON_REPLAY =
  '<svg class="hud-icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>';
const ICON_GARAGE =
  '<svg class="hud-icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square" aria-hidden="true"><path d="M3 9.5 12 4l9 5.5V20H3V9.5Z"/><path d="M7 20v-7h10v7"/></svg>';
const ICON_MENU =
  '<svg class="hud-icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>';

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export class ResultsOverlay {
  private readonly root: HTMLDivElement;
  private readonly badge: CreditsBadgeController;
  private readonly kickerEl: HTMLSpanElement;
  private readonly carEl: HTMLSpanElement;
  private readonly lapsTagEl: HTMLSpanElement;
  private readonly medalPillEl: HTMLSpanElement;
  private readonly totalTimeEl: HTMLDivElement;
  private readonly bestLapEl: HTMLDivElement;
  private readonly newBestTagEl: HTMLSpanElement;
  private readonly lapListEl: HTMLDivElement;
  private readonly driftCountEl: HTMLElement;
  private readonly driftTimeEl: HTMLElement;
  private readonly driftAngleEl: HTMLElement;
  private readonly rewardListEl: HTMLDivElement;
  private readonly transferBoxEl: HTMLDivElement;
  private readonly earnedStaticEl: HTMLDivElement;
  private readonly pendingCounterEl: HTMLSpanElement;
  private readonly pendingStatusEl: HTMLSpanElement;
  private readonly cleanup: Array<() => void> = [];

  constructor(private readonly options: ResultsOverlayOptions) {
    this.root = document.createElement('div');
    this.root.className = 'results-overlay';
    this.root.style.display = 'none';
    this.root.innerHTML = `
      <div class="results-scrim" aria-hidden="true"></div>

      <header class="results-topbar">
        <div class="results-top-meta">
          <span class="results-kicker" data-results-kicker>CHECKERED FLAG // GP CIRCUIT 01</span>
          <span class="results-car-pill" data-results-car>911 GT3 R #91</span>
        </div>
        <div class="cr-badge" data-results-badge aria-label="Credits Balance">
          <img class="cr-badge-icon" src="/icons/credits.svg" alt="" aria-hidden="true" />
          <span class="cr-badge-value">0</span>
          <span class="cr-badge-unit">CR</span>
        </div>
      </header>

      <section class="results-panel" aria-label="Race Finish Results">
        <div class="results-panel-head">
          <div>
            <div class="results-panel-sub">RACE TELEMETRY &amp; PAYOUT</div>
            <h2 class="results-panel-title">完赛结算 // RACE RESULTS</h2>
          </div>
          <div class="results-head-badges">
            <span class="results-medal-pill" data-results-medal data-tier="none">完赛</span>
            <span class="results-laps-tag" data-results-laps-tag>3 / 3 LAPS</span>
          </div>
        </div>

        <div class="results-grid">
          <div class="results-col">
            <div class="results-metrics">
              <div class="results-metric-card">
                <span class="results-metric-label">比赛总用时 · TOTAL TIME</span>
                <div class="results-metric-val" data-results-total-time>--:--.---</div>
              </div>
              <div class="results-metric-card">
                <div class="results-metric-head">
                  <span class="results-metric-label">最快单圈 · FASTEST LAP</span>
                  <span class="results-new-best" data-results-new-best hidden>NEW BEST</span>
                </div>
                <div class="results-metric-val is-accent" data-results-best-lap>--:--.---</div>
              </div>
            </div>

            <div class="results-section-label">各圈圈速明细 · LAP BREAKDOWN</div>
            <div class="results-lap-list" data-results-lap-list></div>

            <div class="results-section-label">漂移表现摘要 · DRIFT TELEMETRY</div>
            <div class="results-drift-row">
              <div class="results-drift-cell">
                <span class="results-drift-label">漂移次数</span>
                <strong class="results-drift-val" data-results-drift-count>0</strong>
              </div>
              <div class="results-drift-cell">
                <span class="results-drift-label">累计时长</span>
                <strong class="results-drift-val" data-results-drift-time>0.0s</strong>
              </div>
              <div class="results-drift-cell">
                <span class="results-drift-label">峰值角度</span>
                <strong class="results-drift-val" data-results-drift-angle>0°</strong>
              </div>
            </div>
          </div>

          <div class="results-col results-col-rewards">
            <div class="results-section-label">奖励明细 · CREDITS BREAKDOWN</div>
            <div class="results-rewards" data-results-reward-list></div>

            <div class="results-transfer-box" data-results-transfer-box>
              <div class="results-transfer-left">
                <span class="results-transfer-title">本次总获得 Credit</span>
                <div class="results-transfer-static" data-results-earned-static>本场已获 +150 CR</div>
              </div>
              <div class="results-transfer-right">
                <span class="results-pending-pill">
                  <img class="cr-badge-icon" src="/icons/credits.svg" alt="" aria-hidden="true" />
                  <span class="results-pending-val" data-results-pending>+150</span>
                </span>
                <span class="results-pending-status" data-results-pending-status>待入账</span>
              </div>
            </div>
          </div>
        </div>

        <footer class="results-actions">
          <button type="button" class="results-btn is-primary" data-results-restart>
            <span class="hud-btn-icon">${ICON_REPLAY}</span>
            <span>再来一局</span>
          </button>
          <button type="button" class="results-btn" data-results-garage>
            <span class="hud-btn-icon">${ICON_GARAGE}</span>
            <span>前往车库</span>
          </button>
          <button type="button" class="results-btn" data-results-menu>
            <span class="hud-btn-icon">${ICON_MENU}</span>
            <span>返回主菜单</span>
          </button>
        </footer>
      </section>
    `;

    const badgeEl = this.root.querySelector('[data-results-badge]') as HTMLElement;
    this.badge = new CreditsBadgeController(badgeEl);

    this.kickerEl = this.root.querySelector('[data-results-kicker]') as HTMLSpanElement;
    this.carEl = this.root.querySelector('[data-results-car]') as HTMLSpanElement;
    this.lapsTagEl = this.root.querySelector('[data-results-laps-tag]') as HTMLSpanElement;
    this.medalPillEl = this.root.querySelector('[data-results-medal]') as HTMLSpanElement;
    this.totalTimeEl = this.root.querySelector('[data-results-total-time]') as HTMLDivElement;
    this.bestLapEl = this.root.querySelector('[data-results-best-lap]') as HTMLDivElement;
    this.newBestTagEl = this.root.querySelector('[data-results-new-best]') as HTMLSpanElement;
    this.lapListEl = this.root.querySelector('[data-results-lap-list]') as HTMLDivElement;
    this.driftCountEl = this.root.querySelector('[data-results-drift-count]') as HTMLElement;
    this.driftTimeEl = this.root.querySelector('[data-results-drift-time]') as HTMLElement;
    this.driftAngleEl = this.root.querySelector('[data-results-drift-angle]') as HTMLElement;
    this.rewardListEl = this.root.querySelector('[data-results-reward-list]') as HTMLDivElement;
    this.transferBoxEl = this.root.querySelector('[data-results-transfer-box]') as HTMLDivElement;
    this.earnedStaticEl = this.root.querySelector('[data-results-earned-static]') as HTMLDivElement;
    this.pendingCounterEl = this.root.querySelector('[data-results-pending]') as HTMLSpanElement;
    this.pendingStatusEl = this.root.querySelector(
      '[data-results-pending-status]',
    ) as HTMLSpanElement;

    const bindBtn = (selector: string, fn: () => void) => {
      const btn = this.root.querySelector(selector) as HTMLButtonElement;
      const onClick = () => {
        btn.blur();
        this.badge.finishImmediately();
        fn();
      };
      btn.addEventListener('click', onClick);
      this.cleanup.push(() => btn.removeEventListener('click', onClick));
    };

    bindBtn('[data-results-restart]', () => this.options.onRestart());
    bindBtn('[data-results-garage]', () => this.options.onOpenGarage());
    bindBtn('[data-results-menu]', () => this.options.onReturnToMenu());

    options.container.appendChild(this.root);
  }

  public show(summary: RaceResultsSummary): void {
    this.kickerEl.textContent = `CHECKERED FLAG // ${summary.trackName.toUpperCase()}`;
    this.carEl.textContent = summary.carName;
    this.lapsTagEl.textContent = `${summary.lapTimesMs.length} / ${summary.lapTimesMs.length} LAPS COMPLETED`;
    this.medalPillEl.setAttribute('data-tier', summary.medalTier);
    this.medalPillEl.textContent = summary.medalLabel;
    this.totalTimeEl.textContent = formatLapTimeMs(summary.totalTimeMs);
    this.bestLapEl.textContent = formatLapTimeMs(summary.sessionBestLapMs);
    this.newBestTagEl.hidden = !summary.isNewBest;

    this.lapListEl.innerHTML = summary.lapTimesMs
      .map((lapMs, idx) => {
        const isFastest =
          summary.sessionBestLapMs !== null && Math.abs(lapMs - summary.sessionBestLapMs) < 1;
        return `
          <div class="results-lap-row${isFastest ? ' is-fastest' : ''}">
            <span class="results-lap-num">LAP ${idx + 1}</span>
            <span class="results-lap-tag">${isFastest ? 'FASTEST' : 'COMPLETED'}</span>
            <strong class="results-lap-time">${formatLapTimeMs(lapMs)}</strong>
          </div>
        `;
      })
      .join('');

    this.driftCountEl.textContent = String(summary.driftCount);
    this.driftTimeEl.textContent = `${summary.driftTimeS.toFixed(1)}s`;
    this.driftAngleEl.textContent = `${Math.round(summary.maxDriftAngleDeg)}°`;

    const rewardLines: Array<{ label: string; sub: string; amount: number }> = [
      { label: '完成比赛奖励', sub: 'RACE COMPLETION', amount: summary.finishReward },
    ];
    if (summary.newBestBonus > 0) {
      rewardLines.push({
        label: '刷新最佳单圈奖励',
        sub: 'NEW TRACK RECORD',
        amount: summary.newBestBonus,
      });
    }
    if (summary.driftBonus > 0) {
      rewardLines.push({
        label: '漂移表现奖励',
        sub: 'DRIFT TELEMETRY BONUS',
        amount: summary.driftBonus,
      });
    }
    if (summary.skillBonus > 0) {
      rewardLines.push({
        label: '技巧动作奖励',
        sub: `DRIVING CALLOUTS ×${summary.skillActionCount}`,
        amount: summary.skillBonus,
      });
    }
    if (summary.medalBonus > 0) {
      rewardLines.push({
        label: `${summary.medalLabel}目标达成奖励`,
        sub: 'TARGET LAP MEDAL',
        amount: summary.medalBonus,
      });
    }

    this.rewardListEl.innerHTML = rewardLines
      .map(
        (line) => `
        <div class="results-reward-row">
          <div class="results-reward-info">
            <span class="results-reward-label">${escapeHtml(line.label)}</span>
            <span class="results-reward-sub">${escapeHtml(line.sub)}</span>
          </div>
          <span class="results-reward-amt">
            <img class="cr-badge-icon" src="/icons/credits.svg" alt="" aria-hidden="true" />
            <strong>+${formatCredits(line.amount)}</strong>
          </span>
        </div>
      `,
      )
      .join('');

    this.earnedStaticEl.textContent = `本场已获 +${formatCredits(summary.totalEarned)} CR`;
    this.pendingCounterEl.textContent = `+${formatCredits(summary.totalEarned)}`;
    this.pendingCounterEl.classList.remove('is-settled');
    this.pendingStatusEl.textContent = '待入账';
    this.pendingStatusEl.classList.remove('is-settled');

    this.root.style.display = 'flex';
    this.badge.setBalance(summary.startBalance);

    this.badge.animateCreditsGain({
      startBalance: summary.startBalance,
      amount: summary.totalEarned,
      delayMs: 450,
      durationMs: 1200,
      sourceElement: this.transferBoxEl,
      onProgress: (_added, remaining) => {
        this.pendingCounterEl.textContent = remaining > 0 ? `+${formatCredits(remaining)}` : '0';
        if (remaining > 0) {
          this.pendingStatusEl.textContent = '入账中';
        }
      },
      onTickSound: this.options.onTickSound,
      onComplete: () => {
        this.pendingCounterEl.textContent = '0';
        this.pendingCounterEl.classList.add('is-settled');
        this.pendingStatusEl.textContent = '已入账';
        this.pendingStatusEl.classList.add('is-settled');
      },
    });
  }

  public hide(): void {
    this.badge.finishImmediately();
    this.root.style.display = 'none';
  }

  public destroy(): void {
    this.badge.destroy();
    for (const fn of this.cleanup) fn();
    this.cleanup.length = 0;
    this.root.remove();
  }
}
