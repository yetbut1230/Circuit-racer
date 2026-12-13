import {
  clamp,
  wrapArcLength,
  type GraphicsQuality,
  type LightingPreset,
  type RaceSessionState,
  type RacingLineMode,
  type RenderFrameState,
  type TrackQuery,
} from '../contracts/index';
import {
  DEFAULT_KEY_BINDINGS,
  formatKeyCodeLabel,
  type InputManager,
  type KeyBindings,
  type TouchAction,
} from '../input/index';
import './hud.css';
import { DriftArcMeter } from './driftArcMeter';
import {
  applyGroupLayoutToElement,
  clearGroupLayoutFromElement,
  hasSavedHudLayout,
  loadHudLayout,
  measureElementBaseSize,
  measureViewportLayoutMetrics,
  resetHudLayout,
  type HudLayoutConfig,
  type ViewportLayoutMetrics,
} from './hudLayout';
import { HudLayoutEditor } from './layoutEditor';
import { MinimapRenderer } from './minimapRenderer';
import { RallyCornerSign } from './rallyCornerSign';
import { getNextTargetMedal } from '../race/index';
import { SettingsModal } from './settingsModal';
import type { TouchControlsOverlay } from './touchControls';

export type DeltaSign = 'faster' | 'slower' | 'neutral';

export interface FormattedDelta {
  text: string;
  sign: DeltaSign;
}

export interface LiveRank {
  rank: number;
  total: number;
}

export interface HudControllerOptions {
  input?: InputManager;
  touchControls?: TouchControlsOverlay;
  onResume?: () => void;
  onRestart?: () => void;
  onReturnToMenu?: () => void;
  onOpenGarage?: () => void;
  onSetRacingLineMode?: (mode: RacingLineMode) => void;
  onToggleCameraShake?: () => void;
  onLayoutEditorOpenChange?: (open: boolean) => void;
}

/**
 * Format lap or sector duration in milliseconds as MM:SS.mmm.
 * Returns '--:--.---' when null or non-finite.
 */
export function formatLapTimeMs(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '--:--.---';
  const clamped = Math.max(0, Math.round(ms));
  const minutes = Math.floor(clamped / 60000);
  const seconds = Math.floor((clamped % 60000) / 1000);
  const millis = clamped % 1000;
  return (
    String(minutes).padStart(2, '0') +
    ':' +
    String(seconds).padStart(2, '0') +
    '.' +
    String(millis).padStart(3, '0')
  );
}

/**
 * Format a signed live delta in milliseconds as +S.mmm / -S.mmm.
 */
export function formatDeltaMs(deltaMs: number | null): FormattedDelta {
  if (deltaMs === null || !Number.isFinite(deltaMs)) {
    return { text: '--.---', sign: 'neutral' };
  }
  const rounded = Math.round(deltaMs);
  if (rounded === 0) {
    return { text: '+0.000', sign: 'neutral' };
  }
  const abs = Math.abs(rounded);
  const secs = Math.floor(abs / 1000);
  const millis = abs % 1000;
  const prefix = rounded < 0 ? '-' : '+';
  return {
    text: `${prefix}${secs}.${String(millis).padStart(3, '0')}`,
    sign: rounded < 0 ? 'faster' : 'slower',
  };
}

/**
 * Compute how many RPM shift LEDs (0..totalLeds) should be lit.
 */
export function computeRpmLedCount(
  rpm: number,
  idleRpm: number,
  redlineRpm: number,
  totalLeds = 12,
): number {
  if (totalLeds <= 0 || redlineRpm <= idleRpm) return 0;
  const startRpm = idleRpm + (redlineRpm - idleRpm) * 0.45;
  const norm = clamp((rpm - startRpm) / Math.max(1, redlineRpm - startRpm), 0, 1);
  return Math.round(norm * totalLeds);
}

/**
 * Format lighting preset badge text for HUD display.
 */
export function formatLightingPreset(preset?: LightingPreset): string {
  switch (preset) {
    case 'golden':
      return 'SUN: GOLDEN';
    case 'daylight':
      return 'SUN: DAY';
    case 'overcast':
      return 'SUN: OVERCAST';
    default:
      return 'SUN: --';
  }
}

/**
 * Format graphics quality badge text for HUD display.
 */
export function formatGraphicsQuality(quality?: GraphicsQuality): string {
  switch (quality) {
    case 'high':
      return 'GFX: HIGH';
    case 'medium':
      return 'GFX: MED';
    case 'low':
      return 'GFX: LOW';
    default:
      return 'GFX: --';
  }
}

/**
 * Format live FPS readout for HUD display.
 */
export function formatFps(fps?: number): string {
  if (fps === undefined || !Number.isFinite(fps) || fps < 0) return '-- FPS';
  return `${Math.round(fps)} FPS`;
}

/**
 * Compute current lap completion percentage in [0, 100].
 */
export function computeTrackProgressPercent(s: number, totalLength: number): number {
  if (!Number.isFinite(s) || !Number.isFinite(totalLength) || totalLength <= 0) return 0;
  const wrapped = wrapArcLength(s, totalLength);
  return Math.round(clamp(wrapped / totalLength, 0, 1) * 100);
}

/**
 * Format speed in m/s as fixed 3-digit KM/H string ('000'..'999').
 */
export function formatSpeedDigits(speedMs: number): string {
  if (!Number.isFinite(speedMs)) return '000';
  const kmh = clamp(Math.round(Math.abs(speedMs) * 3.6), 0, 999);
  return String(kmh).padStart(3, '0');
}

/**
 * Compute normalized RPM fill ratio in [0, 1] between idle and redline.
 */
export function computeRpmFillRatio(
  rpm: number,
  idleRpm: number,
  redlineRpm: number,
): number {
  if (!Number.isFinite(rpm) || !Number.isFinite(idleRpm) || !Number.isFinite(redlineRpm)) {
    return 0;
  }
  if (redlineRpm <= idleRpm) return 0;
  return clamp((rpm - idleRpm) / (redlineRpm - idleRpm), 0, 1);
}

/**
 * Compute live rank against active ghost if present, otherwise 1/1 solo.
 */
export function computeLiveRank(race: RaceSessionState): LiveRank {
  if (race.ghostSample !== null) {
    const behind = race.liveDeltaMs !== null && race.liveDeltaMs > 0;
    return { rank: behind ? 2 : 1, total: 2 };
  }
  return { rank: 1, total: 1 };
}

function splitSpeedDigits(digits: string): { lead: string; active: string } {
  const firstNonZero = digits.search(/[1-9]/);
  if (firstNonZero === -1) {
    return { lead: '00', active: '0' };
  }
  return {
    lead: digits.slice(0, firstNonZero),
    active: digits.slice(firstNonZero),
  };
}

function formatTickLabel(rpm: number): string {
  return String(Math.round(rpm));
}

function createSvgIcon(paths: string, viewBox = '0 0 24 24'): string {
  return `<svg class="hud-icon-svg" viewBox="${viewBox}" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}

const ICON_RESET = createSvgIcon(
  '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
);
const ICON_CAMERA = createSvgIcon(
  '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3.2"/>',
);
const ICON_EYE_OPEN = createSvgIcon(
  '<path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="2.8"/>',
);
const ICON_EYE_OFF = createSvgIcon(
  '<path d="M9.9 4.2A10.7 10.7 0 0 1 12 4c6.5 0 10 8 10 8a17.7 17.7 0 0 1-3.1 4.2"/><path d="M6.6 6.6A17.7 17.7 0 0 0 2 12s3.5 6.5 10 6.5a9.9 9.9 0 0 0 4.4-1"/><line x1="3" y1="3" x2="21" y2="21"/>',
);
const ICON_GEAR = createSvgIcon(
  '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
);

export class HudController {
  private readonly root: HTMLDivElement;
  private readonly minimapWrap: HTMLDivElement;
  private minimap: MinimapRenderer;
  private trackId: string;
  private trackLength: number;

  // Top-center primary telemetry bar
  private readonly progressEl: HTMLSpanElement;
  private readonly topLapTimeEl: HTMLDivElement;
  private readonly gearEl: HTMLDivElement;
  private readonly speedLeadEl: HTMLSpanElement;
  private readonly speedActiveEl: HTMLSpanElement;
  private readonly lcPill: HTMLSpanElement;
  private readonly absPill: HTMLSpanElement;
  private readonly tcPill: HTMLSpanElement;
  private readonly lapCurrEl: HTMLSpanElement;
  private readonly lapTotalEl: HTMLSpanElement;

  // Angled segmented RPM sub-bar + Sector split popup
  private readonly rpmTrackEl: HTMLDivElement;
  private readonly rpmFillEl: HTMLDivElement;
  private readonly rpmTickEls: HTMLSpanElement[] = [];
  private readonly throttleMicroEl: HTMLDivElement;
  private readonly brakeMicroEl: HTMLDivElement;
  private readonly sectorSplitEl: HTMLDivElement;
  private readonly sectorSplitLabelEl: HTMLSpanElement;
  private readonly sectorSplitTimeEl: HTMLSpanElement;
  private readonly sectorSplitDeltaEl: HTMLSpanElement;
  private sectorSplitTimer: number | null = null;
  private lastSectorEventSeq = 0;

  // WRC Rally corner warning sign & car-side drift arc
  private readonly rallySign: RallyCornerSign;
  private readonly driftArc: DriftArcMeter;

  // Countdown & alerts
  private readonly gantryEl: HTMLDivElement;
  private readonly lightPods: HTMLDivElement[] = [];
  private readonly alertPillEl: HTMLDivElement;
  private readonly recoveryToastEl: HTMLDivElement;

  // Top-left borderless best/delta + minimap
  private readonly bestTimeEl: HTMLSpanElement;
  private readonly deltaEl: HTMLSpanElement;
  private readonly sectorEl: HTMLSpanElement;

  // Top-right target lap bar + rank & micro status
  private readonly targetBarEl: HTMLDivElement;
  private readonly targetMedalEl: HTMLSpanElement;
  private readonly targetTextEl: HTMLSpanElement;
  private readonly rankPosEl: HTMLSpanElement;
  private readonly rankTotalEl: HTMLSpanElement;
  private readonly microStatusEl: HTMLSpanElement;
  private readonly mutePillEl: HTMLSpanElement;
  private lastTargetKey = '';

  // Bottom-right action stack
  private readonly actionStack: HTMLDivElement;
  private readonly resetBtn: HTMLButtonElement;
  private readonly camBtn: HTMLButtonElement;
  private readonly hideBtn: HTMLButtonElement;
  private readonly hideIconWrap: HTMLSpanElement;
  private readonly settingsBtn: HTMLButtonElement;

  // Session complete modal
  private readonly finishModal: HTMLDivElement;
  private readonly finishKickerEl: HTMLDivElement;
  private readonly finishBestEl: HTMLDivElement;
  private readonly finishLapsEl: HTMLDivElement;
  private readonly finishRestartBtn: HTMLButtonElement;

  private readonly settingsModal: SettingsModal | null = null;
  private readonly layoutEditor: HudLayoutEditor | null = null;
  private activeCustomLayout: HudLayoutConfig | null = null;
  private readonly cleanupListeners: Array<() => void> = [];

  // Dirty-check caches for zero redundant DOM mutations
  private lastProgress = '';
  private lastGear = '';
  private lastSpeedDigits = '';
  private lastLcClass = '';
  private lastAbsClass = '';
  private lastTcClass = '';
  private lastLapCurr = '';
  private lastLapTotal = '';
  private lastRedline = false;
  private lastTickKey = '';
  private lastGantryVisible = false;
  private lastLitLights = -1;
  private lastAlertText = '';
  private lastAlertVisible = false;
  private lastRecoveryNotice = false;
  private lastRecoveryCooldown = false;
  private lastCurrentTime = '';
  private lastBestTime = '';
  private lastDeltaText = '';
  private lastDeltaClass = '';
  private lastDeltaSign: 'faster' | 'slower' | 'neutral' = 'neutral';
  private lastDeltaNull = true;
  private lastDeltaRenderMs = -Infinity;
  private lastSectorText = '';
  private lastRankPos = '';
  private lastRankTotal = '';
  private lastMicroStatus = '';
  private lastMuted = false;
  private lastFinishVisible = false;
  private lastFinishLapsKey = '';
  private lastHudHidden = false;
  private lastPaused = false;

  constructor(
    container: HTMLElement,
    track: TrackQuery,
    private readonly onAction?: (action: TouchAction) => void,
    private readonly options?: HudControllerOptions,
  ) {
    this.trackId = track.definition.id;
    this.trackLength = track.definition.totalLength;
    this.root = document.createElement('div');
    this.root.className = 'hud-root';

    // 1. Top-Center Slim Telemetry Bar + Segmented RPM Bar + Sector Split + Countdown/Alert
    const topCenter = document.createElement('div');
    topCenter.className = 'hud-top-center';

    const cluster = document.createElement('div');
    cluster.className = 'hud-cluster';
    cluster.innerHTML = `
      <div class="hud-cluster-glass"></div>
      <svg class="hud-cluster-frame" viewBox="0 0 468 54" preserveAspectRatio="none" aria-hidden="true">
        <path d="M 1 0 L 28 53 L 440 53 L 467 0" fill="none" stroke="rgba(202, 226, 255, 0.56)" stroke-width="1.2" vector-effect="non-scaling-stroke" />
        <path d="M 118 6 L 118 47" fill="none" stroke="rgba(202, 226, 255, 0.24)" stroke-width="1" vector-effect="non-scaling-stroke" />
        <path d="M 350 6 L 350 47" fill="none" stroke="rgba(202, 226, 255, 0.24)" stroke-width="1" vector-effect="non-scaling-stroke" />
      </svg>
      <div class="hud-cluster-content">
        <div class="hud-wing hud-wing-left">
          <div class="hud-wing-progress">
            <span class="hud-progress-val" data-progress>0</span><span class="hud-progress-unit">%</span>
          </div>
          <div class="hud-top-laptime" data-top-laptime>00:00.000</div>
        </div>
        <div class="hud-core">
          <div class="hud-gear" data-gear>1</div>
          <div class="hud-speed-block">
            <div class="hud-speed-val">
              <span class="hud-speed-lead" data-speed-lead>00</span><span class="hud-speed-active" data-speed-active>0</span>
            </div>
            <div class="hud-speed-unit">KM/H</div>
          </div>
          <div class="hud-capsules">
            <span class="hud-capsule" data-lc>LC</span>
            <span class="hud-capsule" data-abs>ABS</span>
            <span class="hud-capsule" data-tc>TC</span>
          </div>
        </div>
        <div class="hud-wing hud-wing-right">
          <span class="hud-wing-kicker">LAP</span>
          <span class="hud-lap-curr" data-lap-curr>1</span><span class="hud-lap-total" data-lap-total>/3</span>
        </div>
      </div>
    `;
    this.progressEl = cluster.querySelector('[data-progress]') as HTMLSpanElement;
    this.topLapTimeEl = cluster.querySelector('[data-top-laptime]') as HTMLDivElement;
    this.gearEl = cluster.querySelector('[data-gear]') as HTMLDivElement;
    this.speedLeadEl = cluster.querySelector('[data-speed-lead]') as HTMLSpanElement;
    this.speedActiveEl = cluster.querySelector('[data-speed-active]') as HTMLSpanElement;
    this.lcPill = cluster.querySelector('[data-lc]') as HTMLSpanElement;
    this.absPill = cluster.querySelector('[data-abs]') as HTMLSpanElement;
    this.tcPill = cluster.querySelector('[data-tc]') as HTMLSpanElement;
    this.lapCurrEl = cluster.querySelector('[data-lap-curr]') as HTMLSpanElement;
    this.lapTotalEl = cluster.querySelector('[data-lap-total]') as HTMLSpanElement;
    topCenter.appendChild(cluster);

    const rpmSubbar = document.createElement('div');
    rpmSubbar.className = 'hud-rpm-subbar';
    rpmSubbar.innerHTML = `
      <div class="hud-rpm-tag">RPM</div>
      <div class="hud-rpm-track" data-rpm-track>
        <div class="hud-rpm-fill" data-rpm-fill></div>
        <div class="hud-rpm-seg-mask" aria-hidden="true"></div>
        <div class="hud-rpm-ticks">
          <span data-tick="0">1600</span>
          <span data-tick="1">5300</span>
          <span data-tick="2">9000</span>
        </div>
        <div class="hud-pedal-micro" aria-hidden="true">
          <div class="hud-pedal-micro-fill throttle" data-throttle-micro></div>
          <div class="hud-pedal-micro-fill brake" data-brake-micro></div>
        </div>
      </div>
    `;
    this.rpmTrackEl = rpmSubbar.querySelector('[data-rpm-track]') as HTMLDivElement;
    this.rpmFillEl = rpmSubbar.querySelector('[data-rpm-fill]') as HTMLDivElement;
    for (let i = 0; i < 3; i++) {
      this.rpmTickEls.push(rpmSubbar.querySelector(`[data-tick="${i}"]`) as HTMLSpanElement);
    }
    this.throttleMicroEl = rpmSubbar.querySelector('[data-throttle-micro]') as HTMLDivElement;
    this.brakeMicroEl = rpmSubbar.querySelector('[data-brake-micro]') as HTMLDivElement;
    topCenter.appendChild(rpmSubbar);

    this.sectorSplitEl = document.createElement('div');
    this.sectorSplitEl.className = 'hud-sector-split';
    this.sectorSplitEl.setAttribute('data-status', 'green');
    this.sectorSplitEl.innerHTML = `
      <span class="hud-sector-split-label" data-sector-split-label>S1 用时</span>
      <span class="hud-sector-split-time" data-sector-split-time>00:00.000</span>
      <span class="hud-sector-split-delta" data-sector-split-delta>--.---</span>
    `;
    this.sectorSplitLabelEl = this.sectorSplitEl.querySelector('[data-sector-split-label]') as HTMLSpanElement;
    this.sectorSplitTimeEl = this.sectorSplitEl.querySelector('[data-sector-split-time]') as HTMLSpanElement;
    this.sectorSplitDeltaEl = this.sectorSplitEl.querySelector('[data-sector-split-delta]') as HTMLSpanElement;
    topCenter.appendChild(this.sectorSplitEl);

    this.gantryEl = document.createElement('div');
    this.gantryEl.className = 'hud-lights-gantry';
    this.gantryEl.style.display = 'none';
    for (let i = 0; i < 5; i++) {
      const pod = document.createElement('div');
      pod.className = 'hud-light-pod';
      this.lightPods.push(pod);
      this.gantryEl.appendChild(pod);
    }
    topCenter.appendChild(this.gantryEl);

    this.alertPillEl = document.createElement('div');
    this.alertPillEl.className = 'hud-alert-pill';
    this.alertPillEl.style.display = 'none';
    topCenter.appendChild(this.alertPillEl);

    this.recoveryToastEl = document.createElement('div');
    this.recoveryToastEl.className = 'hud-recovery-toast';
    this.recoveryToastEl.textContent = '已復位';
    this.recoveryToastEl.setAttribute('aria-live', 'polite');
    topCenter.appendChild(this.recoveryToastEl);

    this.rallySign = new RallyCornerSign(topCenter);
    this.root.appendChild(topCenter);

    this.driftArc = new DriftArcMeter(this.root);

    // 2. Top-Left Best/Delta + Floating Minimap
    const topLeft = document.createElement('div');
    topLeft.className = 'hud-top-left';
    topLeft.innerHTML = `
      <div class="hud-time-meta">
        <span class="hud-best-inline">BEST <strong data-best>--:--.---</strong></span>
        <span class="hud-delta neutral" data-delta>--.---</span>
        <span class="hud-sector-inline" data-sector>S1</span>
      </div>
    `;
    this.bestTimeEl = topLeft.querySelector('[data-best]') as HTMLSpanElement;
    this.deltaEl = topLeft.querySelector('[data-delta]') as HTMLSpanElement;
    this.sectorEl = topLeft.querySelector('[data-sector]') as HTMLSpanElement;

    this.minimapWrap = document.createElement('div');
    this.minimapWrap.className = 'hud-minimap-wrap';
    this.minimap = new MinimapRenderer(track);
    this.minimapWrap.appendChild(this.minimap.canvas);
    topLeft.appendChild(this.minimapWrap);
    this.root.appendChild(topLeft);

    // 3. Top-Right Target Lap Bar + Borderless Italic Rank & Subtle Micro Telemetry
    const topRight = document.createElement('div');
    topRight.className = 'hud-top-right';
    topRight.innerHTML = `
      <div class="hud-target-bar" data-target-bar data-tier="bronze">
        <span class="hud-target-medal" data-target-medal>铜牌</span>
        <span class="hud-target-text" data-target-text>目标 01:02.000</span>
      </div>
      <div class="hud-rank">
        <span class="hud-rank-pos" data-rank-pos>1</span><span class="hud-rank-total" data-rank-total>/1</span>
      </div>
      <div class="hud-micro-row">
        <span class="hud-mute-pill" data-mute-pill style="display:none">MUTED</span>
        <span class="hud-micro-status" data-micro-status>CHASE · 60 FPS</span>
      </div>
    `;
    this.targetBarEl = topRight.querySelector('[data-target-bar]') as HTMLDivElement;
    this.targetMedalEl = topRight.querySelector('[data-target-medal]') as HTMLSpanElement;
    this.targetTextEl = topRight.querySelector('[data-target-text]') as HTMLSpanElement;
    this.rankPosEl = topRight.querySelector('[data-rank-pos]') as HTMLSpanElement;
    this.rankTotalEl = topRight.querySelector('[data-rank-total]') as HTMLSpanElement;
    this.mutePillEl = topRight.querySelector('[data-mute-pill]') as HTMLSpanElement;
    this.microStatusEl = topRight.querySelector('[data-micro-status]') as HTMLSpanElement;
    this.root.appendChild(topRight);

    // 4. Bottom-Right Minimal Vertical Action Stack
    this.actionStack = document.createElement('div');
    this.actionStack.className = 'hud-action-stack';

    this.resetBtn = this.createActionButton(ICON_RESET, 'Recover to Track (R)', 'R', () =>
      this.triggerAction('reset'),
    );
    this.camBtn = this.createActionButton(ICON_CAMERA, 'Switch Camera (C)', 'C', () =>
      this.triggerAction('toggleCamera'),
    );
    this.hideBtn = this.createActionButton(ICON_EYE_OPEN, 'Toggle HUD (H)', 'H', () =>
      this.triggerAction('toggleHud'),
    );
    this.hideBtn.classList.add('hud-keep-visible');
    this.hideIconWrap = this.hideBtn.querySelector('.hud-action-icon') as HTMLSpanElement;

    this.settingsBtn = this.createActionButton(
      ICON_GEAR,
      'Pause & Settings (ESC)',
      'ESC',
      () => this.triggerAction('togglePause'),
    );
    this.settingsBtn.classList.add('hud-keep-visible');

    this.actionStack.append(this.resetBtn, this.camBtn, this.hideBtn, this.settingsBtn);
    this.root.appendChild(this.actionStack);

    // 5. Session Complete Results Modal
    this.finishModal = document.createElement('div');
    this.finishModal.className = 'hud-finish-modal';
    this.finishModal.style.display = 'none';
    this.finishModal.innerHTML = `
      <div class="hud-finish-kicker" data-finish-kicker>CHECKERED FLAG // ${track.definition.name}</div>
      <div class="hud-finish-title">SESSION COMPLETE</div>
      <div class="hud-finish-best" data-finish-best>BEST LAP --:--.---</div>
      <div class="hud-finish-laps" data-finish-laps></div>
      <button type="button" class="hud-finish-btn" data-finish-restart>RESTART RACE</button>
    `;
    this.finishKickerEl = this.finishModal.querySelector('[data-finish-kicker]') as HTMLDivElement;
    this.finishBestEl = this.finishModal.querySelector('[data-finish-best]') as HTMLDivElement;
    this.finishLapsEl = this.finishModal.querySelector('[data-finish-laps]') as HTMLDivElement;
    this.finishRestartBtn = this.finishModal.querySelector(
      '[data-finish-restart]',
    ) as HTMLButtonElement;
    this.bindButton(this.finishRestartBtn, () => this.options?.onRestart?.());
    this.root.appendChild(this.finishModal);

    container.appendChild(this.root);

    const initialBindings = options?.input?.getKeyBindings() ?? DEFAULT_KEY_BINDINGS;
    this.updateKeycapLabels(initialBindings);

    if (options?.input) {
      const unsub = options.input.onKeyBindingsChange((bindings) => {
        this.updateKeycapLabels(bindings);
      });
      this.cleanupListeners.push(unsub);

      if (options.touchControls) {
        const touchControls = options.touchControls;
        this.layoutEditor = new HudLayoutEditor({
          container,
          hudRoot: this.root,
          getGroupElements: () => ({
            ...touchControls.getGroupElements(),
            actionStack: this.actionStack,
          }),
          onBeforeEnter: () => {
            touchControls.setEditorMode(true);
            this.options?.onLayoutEditorOpenChange?.(true);
          },
          onAfterExit: () => {
            touchControls.setEditorMode(false);
            this.options?.onLayoutEditorOpenChange?.(false);
          },
          onLayoutApplied: (layout) => {
            this.applyLayout(layout);
            touchControls.applyLayout(layout);
          },
          onCloseToSettings: () => {
            this.settingsModal?.setOpen(true);
            this.settingsModal?.setActiveTab('touch');
            this.settingsModal?.refreshTouchStatus();
          },
        });
      }

      this.settingsModal = new SettingsModal({
        container,
        input: options.input,
        onAction: (action) => this.triggerAction(action),
        onResume: () => {
          this.options?.onResume?.();
        },
        onRestart: () => {
          this.options?.onRestart?.();
        },
        onReturnToMenu: () => {
          this.options?.onReturnToMenu?.();
        },
        onOpenGarage: () => {
          this.options?.onOpenGarage?.();
        },
        onSetRacingLineMode: (mode) => {
          this.options?.onSetRacingLineMode?.(mode);
        },
        onToggleCameraShake: () => {
          this.options?.onToggleCameraShake?.();
        },
        onOpenLayoutEditor: () => {
          this.settingsModal?.setOpen(false);
          this.layoutEditor?.openEditor();
        },
        onResetHudLayout: () => {
          resetHudLayout();
          this.applyLayout(null);
          this.options?.touchControls?.applyLayout(null);
        },
      });
    }

    if (hasSavedHudLayout()) {
      this.applyLayout(loadHudLayout());
    }

    if (typeof window !== 'undefined') {
      const onResize = (): void => {
        if (this.activeCustomLayout && !this.layoutEditor?.isOpen()) {
          this.applyLayout(this.activeCustomLayout);
        }
      };
      window.addEventListener('resize', onResize);
      window.addEventListener('orientationchange', onResize);
      this.cleanupListeners.push(() => {
        window.removeEventListener('resize', onResize);
        window.removeEventListener('orientationchange', onResize);
      });
    }
  }

  private createActionButton(
    iconSvg: string,
    label: string,
    hotkey: string,
    onClick: () => void,
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'hud-action-btn';
    btn.setAttribute('aria-label', label);
    btn.title = label;
    btn.innerHTML = `<span class="hud-action-icon">${iconSvg}</span>${
      hotkey ? `<span class="hud-keycap">${hotkey}</span>` : ''
    }`;
    this.bindButton(btn, onClick);
    return btn;
  }

  private bindButton(btn: HTMLButtonElement, onClick: () => void): void {
    const handler = (): void => {
      onClick();
      btn.blur();
    };
    btn.addEventListener('click', handler);
    this.cleanupListeners.push(() => btn.removeEventListener('click', handler));
  }

  private triggerAction(action: TouchAction): void {
    this.onAction?.(action);
  }

  public isLayoutEditorOpen(): boolean {
    return this.layoutEditor?.isOpen() ?? false;
  }

  public isListeningForKey(): boolean {
    return this.settingsModal?.isListeningForKey() ?? false;
  }

  public isSettingsOpen(): boolean {
    return this.settingsModal?.isOpen() ?? false;
  }

  public setRacingHudVisible(visible: boolean): void {
    this.root.style.display = visible ? '' : 'none';
  }

  public setTrack(track: TrackQuery): void {
    this.trackId = track.definition.id;
    this.trackLength = track.definition.totalLength;
    this.finishKickerEl.textContent = `CHECKERED FLAG // ${track.definition.name}`;

    const nextMinimap = new MinimapRenderer(track);
    this.minimapWrap.replaceChildren(nextMinimap.canvas);
    this.minimap = nextMinimap;

    if (this.sectorSplitTimer !== null) {
      window.clearTimeout(this.sectorSplitTimer);
      this.sectorSplitTimer = null;
    }
    this.sectorSplitEl.classList.remove('is-visible');
    this.lastSectorEventSeq = 0;
    this.lastTargetKey = '';
    this.lastProgress = '';
    this.lastLapCurr = '';
    this.lastLapTotal = '';
    this.lastGantryVisible = false;
    this.lastLitLights = -1;
    this.lastAlertText = '';
    this.lastAlertVisible = false;
    this.lastCurrentTime = '';
    this.lastBestTime = '';
    this.lastDeltaText = '';
    this.lastDeltaClass = '';
    this.lastDeltaSign = 'neutral';
    this.lastDeltaNull = true;
    this.lastDeltaRenderMs = -Infinity;
    this.lastSectorText = '';
    this.lastRankPos = '';
    this.lastRankTotal = '';
    this.lastFinishVisible = false;
    this.lastFinishLapsKey = '';
    this.finishModal.style.display = 'none';
    this.rallySign.update(null);
  }

  public openSettings(fromMenu: boolean, frame?: RenderFrameState): void {
    if (!this.settingsModal) return;
    this.settingsModal.setContext(fromMenu ? 'menu' : 'paused');
    if (frame) {
      this.settingsModal.syncFrame(frame);
    }
    this.settingsModal.setOpen(true);
  }

  public closeSettings(): void {
    this.settingsModal?.setOpen(false);
  }

  public applyLayout(layout: HudLayoutConfig | null, metrics?: ViewportLayoutMetrics): void {
    this.activeCustomLayout = layout;
    if (!layout) {
      clearGroupLayoutFromElement(this.actionStack);
      return;
    }
    const resolvedMetrics = metrics ?? measureViewportLayoutMetrics(this.root);
    applyGroupLayoutToElement(
      this.actionStack,
      layout.actionStack,
      measureElementBaseSize(this.actionStack),
      resolvedMetrics,
    );
  }

  private updateKeycapLabels(bindings: KeyBindings): void {
    const resetLabel = formatKeyCodeLabel(bindings.reset);
    const camLabel = formatKeyCodeLabel(bindings.toggleCamera);
    const hudLabel = formatKeyCodeLabel(bindings.toggleHud);

    this.setButtonHotkey(this.resetBtn, 'Recover to Track', resetLabel);
    this.setButtonHotkey(this.camBtn, 'Switch Camera', camLabel);
    this.setButtonHotkey(this.hideBtn, 'Toggle HUD', hudLabel);
  }

  private setButtonHotkey(btn: HTMLButtonElement, baseLabel: string, hotkey: string): void {
    const cap = btn.querySelector('.hud-keycap');
    if (cap) {
      cap.textContent = hotkey;
    }
    const full = `${baseLabel} (${hotkey})`;
    btn.setAttribute('aria-label', full);
    btn.title = full;
  }

  public update(frame: RenderFrameState, idleRpm = 1600, redlineRpm = 9000): void {
    const { vehicle, race } = frame;

    const hudHidden = Boolean(frame.hudHidden);
    if (hudHidden !== this.lastHudHidden) {
      this.lastHudHidden = hudHidden;
      this.root.classList.toggle('hud-hidden', hudHidden);
      this.hideIconWrap.innerHTML = hudHidden ? ICON_EYE_OFF : ICON_EYE_OPEN;
    }

    const paused = Boolean(frame.paused);
    if (paused !== this.lastPaused) {
      this.lastPaused = paused;
      this.settingsBtn.classList.toggle('is-open', paused);
      this.settingsBtn.setAttribute('aria-expanded', paused ? 'true' : 'false');
      if (this.settingsModal) {
        if (!paused) {
          this.settingsModal.setOpen(false);
        } else if (!this.layoutEditor?.isOpen()) {
          this.settingsModal.setContext('paused');
          this.settingsModal.setOpen(true);
        }
      }
    }
    if (paused && this.settingsModal?.isOpen()) {
      this.settingsModal.syncFrame(frame);
    }

    // Track progress & lap counter
    const progressText = String(computeTrackProgressPercent(vehicle.s, this.trackLength));
    if (progressText !== this.lastProgress) {
      this.lastProgress = progressText;
      this.progressEl.textContent = progressText;
    }

    const lapCurrText = String(race.currentLap);
    if (lapCurrText !== this.lastLapCurr) {
      this.lastLapCurr = lapCurrText;
      this.lapCurrEl.textContent = lapCurrText;
    }

    const lapTotalText = `/${race.totalLaps}`;
    if (lapTotalText !== this.lastLapTotal) {
      this.lastLapTotal = lapTotalText;
      this.lapTotalEl.textContent = lapTotalText;
    }

    // Gear & 3-digit speed
    const gearText = vehicle.gear < 0 ? 'R' : vehicle.gear === 0 ? 'N' : String(vehicle.gear);
    if (gearText !== this.lastGear) {
      this.lastGear = gearText;
      this.gearEl.textContent = gearText;
    }

    const digits = formatSpeedDigits(vehicle.speedMs);
    if (digits !== this.lastSpeedDigits) {
      this.lastSpeedDigits = digits;
      const split = splitSpeedDigits(digits);
      this.speedLeadEl.textContent = split.lead;
      this.speedActiveEl.textContent = split.active;
    }

    // Stacked LC / ABS / TC capsules
    const lcActive =
      race.phase === 'countdown' ||
      (race.phase === 'running' && race.currentLap === 1 && race.currentLapTimeMs < 1800);
    const lcClass = lcActive ? 'hud-capsule active-lc' : 'hud-capsule';
    if (lcClass !== this.lastLcClass) {
      this.lastLcClass = lcClass;
      this.lcPill.className = lcClass;
    }

    const { FL, FR, RL, RR } = vehicle.wheels;
    const absActive = FL.absActive || FR.absActive || RL.absActive || RR.absActive;
    const absClass = absActive
      ? 'hud-capsule active-warn'
      : vehicle.assists.abs
        ? 'hud-capsule armed'
        : 'hud-capsule';
    if (absClass !== this.lastAbsClass) {
      this.lastAbsClass = absClass;
      this.absPill.className = absClass;
    }

    const tcActive = FL.tcActive || FR.tcActive || RL.tcActive || RR.tcActive;
    const tcClass = tcActive
      ? 'hud-capsule active-warn'
      : vehicle.assists.tc
        ? 'hud-capsule armed'
        : 'hud-capsule';
    if (tcClass !== this.lastTcClass) {
      this.lastTcClass = tcClass;
      this.tcPill.className = tcClass;
    }

    // GPU-composited RPM bar & micro-pedals
    const rpmRatio = computeRpmFillRatio(vehicle.rpm, idleRpm, redlineRpm);
    this.rpmFillEl.style.transform = `scaleX(${rpmRatio.toFixed(4)})`;

    const isRedline = vehicle.rpm >= redlineRpm * 0.86;
    if (isRedline !== this.lastRedline) {
      this.lastRedline = isRedline;
      this.rpmFillEl.classList.toggle('redline', isRedline);
      this.rpmTrackEl.classList.toggle('is-redline-flash', isRedline);
    }

    const tickKey = `${idleRpm}:${redlineRpm}`;
    if (tickKey !== this.lastTickKey) {
      this.lastTickKey = tickKey;
      const midRpm = Math.round((idleRpm + redlineRpm) * 0.5);
      this.rpmTickEls[0].textContent = formatTickLabel(idleRpm);
      this.rpmTickEls[1].textContent = formatTickLabel(midRpm);
      this.rpmTickEls[2].textContent = formatTickLabel(redlineRpm);
    }

    const throttleRatio = clamp(vehicle.throttle, 0, 1);
    const brakeRatio = clamp(vehicle.brake, 0, 1);
    this.throttleMicroEl.style.transform = `scaleX(${throttleRatio.toFixed(4)})`;
    this.brakeMicroEl.style.transform = `scaleX(${brakeRatio.toFixed(4)})`;

    // Countdown lights
    const gantryVisible = race.phase === 'countdown';
    if (gantryVisible !== this.lastGantryVisible) {
      this.lastGantryVisible = gantryVisible;
      this.gantryEl.style.display = gantryVisible ? 'flex' : 'none';
    }
    if (race.countdownLights !== this.lastLitLights) {
      this.lastLitLights = race.countdownLights;
      for (let i = 0; i < 5; i++) {
        this.lightPods[i].classList.toggle('lit', i < race.countdownLights);
      }
    }

    // Off-track / invalid lap alert
    let alertVisible = false;
    let alertText = '';
    if (race.offTrackWarningActive) {
      alertVisible = true;
      alertText = 'OFF TRACK — LAP INVALID';
    } else if (!race.lapValid && race.phase === 'running') {
      alertVisible = true;
      alertText = 'INVALID LAP';
    }
    if (alertVisible !== this.lastAlertVisible) {
      this.lastAlertVisible = alertVisible;
      this.alertPillEl.style.display = alertVisible ? 'block' : 'none';
    }
    if (alertText !== this.lastAlertText) {
      this.lastAlertText = alertText;
      this.alertPillEl.textContent = alertText;
    }

    const recoveryNotice = Boolean(frame.recoveryNoticeActive);
    if (recoveryNotice !== this.lastRecoveryNotice) {
      this.lastRecoveryNotice = recoveryNotice;
      this.recoveryToastEl.classList.toggle('is-visible', recoveryNotice);
    }

    const recoveryCooldown = (frame.recoveryCooldownRatio ?? 0) > 0;
    if (recoveryCooldown !== this.lastRecoveryCooldown) {
      this.lastRecoveryCooldown = recoveryCooldown;
      this.resetBtn.classList.toggle('is-cooldown', recoveryCooldown);
    }

    // Car-side curved 3-stage drift arc
    this.driftArc.update(vehicle.driftStage ?? 'none', vehicle.driftAngleDeg ?? 0);

    // Top-center live lap time & top-left best/delta
    const currentTimeText = formatLapTimeMs(race.currentLapTimeMs);
    if (currentTimeText !== this.lastCurrentTime) {
      this.lastCurrentTime = currentTimeText;
      this.topLapTimeEl.textContent = currentTimeText;
    }

    // S1 / S2 / S3 2.5s split popover
    const sectorEvt = race.lastSectorEvent ?? null;
    if (!sectorEvt && this.lastSectorEventSeq !== 0) {
      this.lastSectorEventSeq = 0;
      this.sectorSplitEl.classList.remove('is-visible');
      if (this.sectorSplitTimer !== null) {
        window.clearTimeout(this.sectorSplitTimer);
        this.sectorSplitTimer = null;
      }
    } else if (sectorEvt && sectorEvt.seq !== this.lastSectorEventSeq) {
      this.lastSectorEventSeq = sectorEvt.seq;
      this.sectorSplitEl.setAttribute('data-status', sectorEvt.status);
      this.sectorSplitLabelEl.textContent = `S${sectorEvt.sector} 用时`;
      this.sectorSplitTimeEl.textContent = formatLapTimeMs(sectorEvt.timeMs);
      const formattedDelta = formatDeltaMs(sectorEvt.deltaMs);
      this.sectorSplitDeltaEl.textContent =
        sectorEvt.deltaMs === null ? (sectorEvt.status === 'purple' ? 'PB' : '--.---') : formattedDelta.text;
      this.sectorSplitEl.classList.add('is-visible');
      if (this.sectorSplitTimer !== null) {
        window.clearTimeout(this.sectorSplitTimer);
      }
      this.sectorSplitTimer = window.setTimeout(() => {
        this.sectorSplitTimer = null;
        this.sectorSplitEl.classList.remove('is-visible');
      }, 2500);
    }

    // Top-right target lap medal bar
    const nextTarget = getNextTargetMedal(this.trackId, race.bestLapTimeMs);
    const targetKey = `${nextTarget.tier}|${nextTarget.achievedGold ? '1' : '0'}`;
    if (targetKey !== this.lastTargetKey) {
      this.lastTargetKey = targetKey;
      this.targetBarEl.setAttribute('data-tier', nextTarget.tier);
      this.targetMedalEl.textContent = nextTarget.achievedGold ? '金牌达成' : nextTarget.labelZh;
      this.targetTextEl.textContent = nextTarget.achievedGold
        ? formatLapTimeMs(race.bestLapTimeMs)
        : `目标 ${formatLapTimeMs(nextTarget.targetTimeMs)}`;
    }

    const bestTimeText = formatLapTimeMs(race.bestLapTimeMs);
    if (bestTimeText !== this.lastBestTime) {
      this.lastBestTime = bestTimeText;
      this.bestTimeEl.textContent = bestTimeText;
    }

    const delta = formatDeltaMs(race.liveDeltaMs);
    const deltaIsNull = race.liveDeltaMs === null;
    const deltaSignChanged = delta.sign !== this.lastDeltaSign;
    const deltaNullChanged = deltaIsNull !== this.lastDeltaNull;
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (
      delta.text !== this.lastDeltaText &&
      (deltaSignChanged || deltaNullChanged || nowMs - this.lastDeltaRenderMs >= 65)
    ) {
      this.lastDeltaText = delta.text;
      this.lastDeltaSign = delta.sign;
      this.lastDeltaNull = deltaIsNull;
      this.lastDeltaRenderMs = nowMs;
      this.deltaEl.textContent = delta.text;
    } else if (deltaNullChanged || deltaSignChanged) {
      this.lastDeltaSign = delta.sign;
      this.lastDeltaNull = deltaIsNull;
    }
    const deltaClass = `hud-delta ${delta.sign}`;
    if (deltaClass !== this.lastDeltaClass) {
      this.lastDeltaClass = deltaClass;
      this.deltaEl.className = deltaClass;
    }

    const sectorIdx = Math.max(0, Math.min(2, race.currentSector - 1));
    const sectorTime = race.sectorTimesMs[sectorIdx] ?? null;
    const sectorText =
      sectorTime !== null ? `S${sectorIdx + 1} ${formatLapTimeMs(sectorTime)}` : `S${sectorIdx + 1}`;
    if (sectorText !== this.lastSectorText) {
      this.lastSectorText = sectorText;
      this.sectorEl.textContent = sectorText;
    }

    // Top-right borderless rank & micro status
    const liveRank = computeLiveRank(race);
    const rankPosText = String(liveRank.rank);
    if (rankPosText !== this.lastRankPos) {
      this.lastRankPos = rankPosText;
      this.rankPosEl.textContent = rankPosText;
    }
    const rankTotalText = `/${liveRank.total}`;
    if (rankTotalText !== this.lastRankTotal) {
      this.lastRankTotal = rankTotalText;
      this.rankTotalEl.textContent = rankTotalText;
    }

    if (frame.muted !== this.lastMuted) {
      this.lastMuted = frame.muted;
      this.mutePillEl.style.display = frame.muted ? 'inline-block' : 'none';
    }

    const camShort =
      frame.cameraMode === 'chase' ? 'CHASE' : frame.cameraMode === 'tcam' ? 'T-CAM' : 'HOOD';
    const sunShort =
      frame.lightingPreset === 'golden'
        ? 'GOLDEN'
        : frame.lightingPreset === 'daylight'
          ? 'DAY'
          : frame.lightingPreset === 'overcast'
            ? 'OVERCAST'
            : '--';
    const gfxShort =
      frame.graphicsQuality === 'high'
        ? 'HIGH'
        : frame.graphicsQuality === 'medium'
          ? 'MED'
          : frame.graphicsQuality === 'low'
            ? 'LOW'
            : '--';
    const microStatus = `${camShort} · ${sunShort} · ${gfxShort} · ${formatFps(frame.fps)}`;
    if (microStatus !== this.lastMicroStatus) {
      this.lastMicroStatus = microStatus;
      this.microStatusEl.textContent = microStatus;
    }

    // Session complete modal
    const finishVisible = race.phase === 'finished';
    if (finishVisible !== this.lastFinishVisible) {
      this.lastFinishVisible = finishVisible;
      this.finishModal.style.display = finishVisible ? 'flex' : 'none';
    }
    if (finishVisible) {
      const lapsKey = `${race.bestLapTimeMs ?? 'none'}|${race.lapTimesMs.join(',')}`;
      if (lapsKey !== this.lastFinishLapsKey) {
        this.lastFinishLapsKey = lapsKey;
        this.finishBestEl.textContent = `BEST LAP ${formatLapTimeMs(race.bestLapTimeMs)}`;
        this.finishLapsEl.innerHTML = race.lapTimesMs
          .map(
            (ms, idx) =>
              `<div class="hud-finish-lap-row"><span>LAP ${idx + 1}</span><strong>${formatLapTimeMs(ms)}</strong></div>`,
          )
          .join('');
      }
    }

    if (!hudHidden) {
      const alert = this.minimap.render(vehicle.position, vehicle.yaw, race.ghostSample, vehicle.s);
      this.rallySign.update(race.phase === 'running' ? alert : null);
    } else {
      this.rallySign.update(null);
    }
  }

  public destroy(): void {
    if (this.sectorSplitTimer !== null) {
      window.clearTimeout(this.sectorSplitTimer);
      this.sectorSplitTimer = null;
    }
    this.rallySign.destroy();
    this.driftArc.destroy();
    this.settingsModal?.destroy();
    this.layoutEditor?.destroy();
    for (const cleanup of this.cleanupListeners) {
      cleanup();
    }
    this.cleanupListeners.length = 0;
    this.root.remove();
  }
}
