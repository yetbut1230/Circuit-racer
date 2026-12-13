import type { RacingLineMode, RenderFrameState } from '../contracts/index';
import {
  DEFAULT_KEY_BINDINGS,
  KEYBIND_ACTION_META,
  applyKeyRebind,
  formatKeyCodeLabel,
  isReservedKeyCode,
  resetKeyBindings,
  type ConflictResolution,
  type InputManager,
  type KeyBindings,
  type RebindableAction,
  type TouchAction,
} from '../input/index';
import { formatGraphicsQuality, formatLightingPreset } from './hudController';
import { hasSavedHudLayout } from './hudLayout';

export type SettingsTab = 'keyboard' | 'touch';

export interface SettingsModalOptions {
  container: HTMLElement;
  input: InputManager;
  onAction: (action: TouchAction) => void;
  onResume: () => void;
  onRestart: () => void;
  onReturnToMenu?: () => void;
  onOpenGarage?: () => void;
  onSetRacingLineMode?: (mode: RacingLineMode) => void;
  onToggleCameraShake?: () => void;
  onOpenLayoutEditor: () => void;
  onResetHudLayout: () => void;
}

interface PendingConflict {
  targetAction: RebindableAction;
  conflictAction: RebindableAction;
  newCode: string;
}

function createSvg(paths: string, viewBox = '0 0 24 24'): string {
  return `<svg class="hud-icon-svg" viewBox="${viewBox}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}

const ICON_CLOSE = createSvg('<line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/>');
const ICON_KEYBOARD = createSvg(
  '<rect x="2" y="5" width="20" height="14" rx="2"/><line x1="6" y1="10" x2="6.01" y2="10"/><line x1="10" y1="10" x2="10.01" y2="10"/><line x1="14" y1="10" x2="14.01" y2="10"/><line x1="18" y1="10" x2="18.01" y2="10"/><line x1="7" y1="15" x2="17" y2="15"/>',
);
const ICON_LAYOUT = createSvg(
  '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 14h4"/><path d="M9 12v4"/><circle cx="16.5" cy="14.5" r="1.5"/>',
);
const ICON_PLAY = createSvg('<polygon points="6 4 20 12 6 20 6 4"/>');
const ICON_RESTART = createSvg('<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>');
const ICON_GARAGE = createSvg('<path d="M3 9.5 12 4l9 5.5V20H3V9.5Z"/><path d="M7 20v-7h10v7"/>');

export class SettingsModal {
  private readonly root: HTMLDivElement;
  private readonly dialog: HTMLDivElement;
  private readonly kickerEl: HTMLDivElement;
  private readonly titleEl: HTMLHeadingElement;
  private readonly sessionBarEl: HTMLDivElement;
  private readonly closeBtn: HTMLButtonElement;
  private readonly resumeBtn: HTMLButtonElement;
  private readonly restartBtn: HTMLButtonElement;
  private readonly menuBtn: HTMLButtonElement;
  private readonly garageBtn: HTMLButtonElement;

  private readonly chipLine: HTMLButtonElement;
  private readonly chipSky: HTMLButtonElement;
  private readonly chipGfx: HTMLButtonElement;
  private readonly chipMute: HTMLButtonElement;
  private readonly chipAbs: HTMLButtonElement;
  private readonly chipTc: HTMLButtonElement;
  private readonly chipShake: HTMLButtonElement;
  private readonly lineModeBtns: Record<RacingLineMode, HTMLButtonElement>;

  private readonly tabKeyboardBtn: HTMLButtonElement;
  private readonly tabTouchBtn: HTMLButtonElement;
  private readonly panelKeyboard: HTMLDivElement;
  private readonly panelTouch: HTMLDivElement;

  private readonly keybindListEl: HTMLDivElement;
  private readonly conflictBoxEl: HTMLDivElement;
  private readonly resetBindsBtn: HTMLButtonElement;
  private readonly customizeLayoutBtn: HTMLButtonElement;
  private readonly resetLayoutBtn: HTMLButtonElement;
  private readonly touchStatusEl: HTMLSpanElement;

  private open = false;
  private lastContext: 'menu' | 'paused' | null = null;
  private listeningAction: RebindableAction | null = null;
  private pendingConflict: PendingConflict | null = null;

  private lastLineMode: RacingLineMode | null = null;
  private lastSkyText = '';
  private lastGfxText = '';
  private lastMuted: boolean | null = null;
  private lastAbsOn: boolean | null = null;
  private lastTcOn: boolean | null = null;
  private lastShakeOn: boolean | null = null;

  private readonly unsubBindings: () => void;
  private readonly cleanupListeners: Array<() => void> = [];

  private readonly onCaptureKeyDown = (e: KeyboardEvent): void => {
    if (!this.open || this.listeningAction === null) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();

    if (e.repeat) return;

    const code = e.code;
    if (code === 'Escape') {
      this.listeningAction = null;
      this.renderKeybindRows();
      return;
    }

    if (isReservedKeyCode(code)) {
      return;
    }

    const current = this.options.input.getKeyBindings();
    const targetAction = this.listeningAction;
    const outcome = applyKeyRebind(current, targetAction, code);

    if (outcome.conflictAction !== null) {
      this.listeningAction = null;
      this.pendingConflict = {
        targetAction,
        conflictAction: outcome.conflictAction,
        newCode: code,
      };
      this.renderKeybindRows();
      this.renderConflictPrompt();
      return;
    }

    this.listeningAction = null;
    this.pendingConflict = null;
    if (outcome.changed) {
      this.options.input.setKeyBindings(outcome.bindings, true);
    }
    this.renderKeybindRows();
    this.renderConflictPrompt();
  };

  constructor(private readonly options: SettingsModalOptions) {
    this.root = document.createElement('div');
    this.root.className = 'hud-settings-backdrop';
    this.root.style.display = 'none';

    this.dialog = document.createElement('div');
    this.dialog.className = 'hud-settings-modal';
    this.dialog.setAttribute('role', 'dialog');
    this.dialog.setAttribute('aria-modal', 'true');
    this.dialog.setAttribute('aria-label', 'Race Settings and Controls');

    this.dialog.innerHTML = `
      <div class="hud-modal-header">
        <div class="hud-modal-title-group">
          <div class="hud-modal-kicker" data-modal-kicker>RACE PAUSED // SYSTEM &amp; CONTROLS</div>
          <h2 class="hud-modal-title" data-modal-title>暫停選單與操作設定</h2>
        </div>
        <button type="button" class="hud-modal-close" data-modal-close aria-label="Close Settings">
          <span class="hud-action-icon">${ICON_CLOSE}</span>
        </button>
      </div>

      <div class="hud-modal-session-bar" data-session-bar>
        <button type="button" class="hud-session-btn is-primary" data-resume>
          <span class="hud-btn-icon">${ICON_PLAY}</span>
          <span>繼續比賽 Resume</span>
        </button>
        <button type="button" class="hud-session-btn" data-restart>
          <span class="hud-btn-icon">${ICON_RESTART}</span>
          <span>重新開始 Restart</span>
        </button>
        <button type="button" class="hud-session-btn" data-go-garage>
          <span class="hud-btn-icon">${ICON_GARAGE}</span>
          <span>切换车辆 / 车库 Garage</span>
        </button>
        <button type="button" class="hud-session-btn" data-go-menu>
          <span>主選單 Menu</span>
        </button>
      </div>

      <div class="hud-modal-chips">
        <button type="button" class="hud-chip-btn" data-chip="line">走线: 全开启 · L</button>
        <button type="button" class="hud-chip-btn" data-chip="sky">SUN: GOLDEN · V</button>
        <button type="button" class="hud-chip-btn" data-chip="gfx">GFX: HIGH · G</button>
        <button type="button" class="hud-chip-btn" data-chip="mute">AUDIO ON · M</button>
        <button type="button" class="hud-chip-btn" data-chip="abs">ABS ON · B</button>
        <button type="button" class="hud-chip-btn" data-chip="tc">TC ON · T</button>
        <button type="button" class="hud-chip-btn" data-chip="shake">镜头微震: 开</button>
      </div>

      <div class="hud-line-mode-bar" aria-label="理想走线引导模式">
        <span class="hud-line-mode-label">理想走线引导 · RACING LINE (L)</span>
        <div class="hud-line-mode-group">
          <button type="button" class="hud-line-mode-btn" data-line-mode="full">全开启</button>
          <button type="button" class="hud-line-mode-btn" data-line-mode="braking">仅弯道刹车区</button>
          <button type="button" class="hud-line-mode-btn" data-line-mode="off">关闭</button>
        </div>
      </div>

      <div class="hud-modal-tabs" role="tablist">
        <button type="button" class="hud-tab-btn is-active" role="tab" aria-selected="true" data-tab="keyboard">
          <span class="hud-btn-icon">${ICON_KEYBOARD}</span>
          <span>鍵盤按鍵設定（電腦）</span>
        </button>
        <button type="button" class="hud-tab-btn" role="tab" aria-selected="false" data-tab="touch">
          <span class="hud-btn-icon">${ICON_LAYOUT}</span>
          <span>觸控按鍵佈局（手機/平板）</span>
        </button>
      </div>

      <div class="hud-modal-body">
        <div class="hud-tab-panel" data-panel="keyboard">
          <div class="hud-panel-hint">點擊任意項目即可更改按鍵；方向鍵與 Shift/Ctrl 在未衝突時仍可作輔助鍵使用。</div>
          <div class="hud-conflict-banner" data-conflict-box style="display:none"></div>
          <div class="hud-keybind-list" data-keybind-list></div>
          <div class="hud-panel-footer">
            <button type="button" class="hud-secondary-btn" data-reset-binds>恢復預設</button>
          </div>
        </div>

        <div class="hud-tab-panel" data-panel="touch" style="display:none">
          <div class="hud-touch-panel-card">
            <div class="hud-touch-card-row">
              <div>
                <div class="hud-touch-card-title">自由拖曳觸控與 HUD 按鍵位置</div>
                <div class="hud-touch-card-desc">
                  可於透明即時畫面上自由拖曳「方向控制盤」、「油門」、「煞車」、「甩尾鍵」及「右側功能鍵列」，並獨立微調縮放 (70%–140%) 與透明度 (30%–100%)。
                </div>
              </div>
              <span class="hud-layout-status-pill" data-touch-status>預設佈局</span>
            </div>
            <div class="hud-touch-card-actions">
              <button type="button" class="hud-primary-cta" data-customize-layout>
                <span class="hud-btn-icon">${ICON_LAYOUT}</span>
                <span>自訂按鍵佈局</span>
              </button>
              <button type="button" class="hud-secondary-btn" data-reset-layout>恢復預設佈局</button>
            </div>
          </div>
        </div>
      </div>
    `;

    this.kickerEl = this.dialog.querySelector('[data-modal-kicker]') as HTMLDivElement;
    this.titleEl = this.dialog.querySelector('[data-modal-title]') as HTMLHeadingElement;
    this.sessionBarEl = this.dialog.querySelector('[data-session-bar]') as HTMLDivElement;
    this.closeBtn = this.dialog.querySelector('[data-modal-close]') as HTMLButtonElement;
    this.resumeBtn = this.dialog.querySelector('[data-resume]') as HTMLButtonElement;
    this.restartBtn = this.dialog.querySelector('[data-restart]') as HTMLButtonElement;
    this.garageBtn = this.dialog.querySelector('[data-go-garage]') as HTMLButtonElement;
    this.menuBtn = this.dialog.querySelector('[data-go-menu]') as HTMLButtonElement;

    this.chipLine = this.dialog.querySelector('[data-chip="line"]') as HTMLButtonElement;
    this.chipSky = this.dialog.querySelector('[data-chip="sky"]') as HTMLButtonElement;
    this.chipGfx = this.dialog.querySelector('[data-chip="gfx"]') as HTMLButtonElement;
    this.chipMute = this.dialog.querySelector('[data-chip="mute"]') as HTMLButtonElement;
    this.chipAbs = this.dialog.querySelector('[data-chip="abs"]') as HTMLButtonElement;
    this.chipTc = this.dialog.querySelector('[data-chip="tc"]') as HTMLButtonElement;
    this.chipShake = this.dialog.querySelector('[data-chip="shake"]') as HTMLButtonElement;
    this.lineModeBtns = {
      full: this.dialog.querySelector('[data-line-mode="full"]') as HTMLButtonElement,
      braking: this.dialog.querySelector('[data-line-mode="braking"]') as HTMLButtonElement,
      off: this.dialog.querySelector('[data-line-mode="off"]') as HTMLButtonElement,
    };

    this.tabKeyboardBtn = this.dialog.querySelector('[data-tab="keyboard"]') as HTMLButtonElement;
    this.tabTouchBtn = this.dialog.querySelector('[data-tab="touch"]') as HTMLButtonElement;
    this.panelKeyboard = this.dialog.querySelector('[data-panel="keyboard"]') as HTMLDivElement;
    this.panelTouch = this.dialog.querySelector('[data-panel="touch"]') as HTMLDivElement;

    this.keybindListEl = this.dialog.querySelector('[data-keybind-list]') as HTMLDivElement;
    this.conflictBoxEl = this.dialog.querySelector('[data-conflict-box]') as HTMLDivElement;
    this.resetBindsBtn = this.dialog.querySelector('[data-reset-binds]') as HTMLButtonElement;
    this.customizeLayoutBtn = this.dialog.querySelector('[data-customize-layout]') as HTMLButtonElement;
    this.resetLayoutBtn = this.dialog.querySelector('[data-reset-layout]') as HTMLButtonElement;
    this.touchStatusEl = this.dialog.querySelector('[data-touch-status]') as HTMLSpanElement;

    this.bindButton(this.closeBtn, () => this.options.onResume());
    this.bindButton(this.resumeBtn, () => this.options.onResume());
    this.bindButton(this.restartBtn, () => this.options.onRestart());
    this.bindButton(this.garageBtn, () => this.options.onOpenGarage?.());
    this.bindButton(this.menuBtn, () => this.options.onReturnToMenu?.());

    this.bindButton(this.chipLine, () => this.options.onAction('toggleRacingLine'));
    this.bindButton(this.chipSky, () => this.options.onAction('toggleLighting'));
    this.bindButton(this.chipGfx, () => this.options.onAction('toggleQuality'));
    this.bindButton(this.chipMute, () => this.options.onAction('toggleMute'));
    this.bindButton(this.chipAbs, () => this.options.onAction('toggleAbs'));
    this.bindButton(this.chipTc, () => this.options.onAction('toggleTc'));
    this.bindButton(this.chipShake, () => this.options.onToggleCameraShake?.());
    this.bindButton(this.lineModeBtns.full, () => this.options.onSetRacingLineMode?.('full'));
    this.bindButton(this.lineModeBtns.braking, () => this.options.onSetRacingLineMode?.('braking'));
    this.bindButton(this.lineModeBtns.off, () => this.options.onSetRacingLineMode?.('off'));

    this.bindButton(this.tabKeyboardBtn, () => this.setActiveTab('keyboard'));
    this.bindButton(this.tabTouchBtn, () => this.setActiveTab('touch'));

    this.bindButton(this.resetBindsBtn, () => {
      this.listeningAction = null;
      this.pendingConflict = null;
      const defaults = resetKeyBindings();
      this.options.input.setKeyBindings(defaults, true);
      this.renderKeybindRows();
      this.renderConflictPrompt();
    });

    this.bindButton(this.customizeLayoutBtn, () => {
      this.listeningAction = null;
      this.pendingConflict = null;
      this.options.onOpenLayoutEditor();
    });

    this.bindButton(this.resetLayoutBtn, () => {
      this.options.onResetHudLayout();
      this.refreshTouchStatus();
    });

    const onBackdropClick = (e: MouseEvent): void => {
      if (e.target === this.root && this.listeningAction === null) {
        this.options.onResume();
      }
    };
    this.root.addEventListener('click', onBackdropClick);
    this.cleanupListeners.push(() => this.root.removeEventListener('click', onBackdropClick));

    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this.onCaptureKeyDown, true);
      this.cleanupListeners.push(() =>
        window.removeEventListener('keydown', this.onCaptureKeyDown, true),
      );
    }

    this.unsubBindings = this.options.input.onKeyBindingsChange(() => {
      this.renderKeybindRows();
    });

    this.root.appendChild(this.dialog);
    options.container.appendChild(this.root);
    this.renderKeybindRows();
    this.refreshTouchStatus();
  }

  private bindButton(btn: HTMLButtonElement, onClick: () => void): void {
    const handler = (): void => {
      onClick();
      btn.blur();
    };
    btn.addEventListener('click', handler);
    this.cleanupListeners.push(() => btn.removeEventListener('click', handler));
  }

  public isOpen(): boolean {
    return this.open;
  }

  public isListeningForKey(): boolean {
    return this.open && this.listeningAction !== null;
  }

  public setContext(context: 'menu' | 'paused'): void {
    if (this.lastContext === context) return;
    this.lastContext = context;
    const isMenu = context === 'menu';
    this.sessionBarEl.style.display = isMenu ? 'none' : 'grid';
    this.kickerEl.textContent = isMenu
      ? 'SYSTEM // CONTROLS & PREFERENCES'
      : 'RACE PAUSED // SYSTEM & CONTROLS';
    this.titleEl.textContent = isMenu ? '系統與操控設定' : '暫停選單與操作設定';
  }

  public setOpen(open: boolean): void {
    if (this.open === open) return;
    this.open = open;
    this.root.style.display = open ? 'flex' : 'none';
    if (!open) {
      this.listeningAction = null;
      this.pendingConflict = null;
      this.renderConflictPrompt();
      this.renderKeybindRows();
    } else {
      this.refreshTouchStatus();
      this.renderKeybindRows();
    }
  }

  public setActiveTab(tab: SettingsTab): void {
    const isKb = tab === 'keyboard';
    this.tabKeyboardBtn.classList.toggle('is-active', isKb);
    this.tabTouchBtn.classList.toggle('is-active', !isKb);
    this.tabKeyboardBtn.setAttribute('aria-selected', isKb ? 'true' : 'false');
    this.tabTouchBtn.setAttribute('aria-selected', !isKb ? 'true' : 'false');
    this.panelKeyboard.style.display = isKb ? 'flex' : 'none';
    this.panelTouch.style.display = isKb ? 'none' : 'flex';
    if (!isKb) {
      this.listeningAction = null;
      this.pendingConflict = null;
      this.renderConflictPrompt();
      this.renderKeybindRows();
      this.refreshTouchStatus();
    }
  }

  public refreshTouchStatus(): void {
    const custom = hasSavedHudLayout();
    this.touchStatusEl.textContent = custom ? '已自訂佈局' : '預設佈局';
    this.touchStatusEl.classList.toggle('is-custom', custom);
  }

  public syncFrame(frame: RenderFrameState): void {
    const lineMode: RacingLineMode =
      frame.racingLineMode ?? (frame.showRacingLine ? 'full' : 'off');
    if (lineMode !== this.lastLineMode) {
      this.lastLineMode = lineMode;
      this.chipLine.textContent =
        lineMode === 'full'
          ? '走线: 全开启 · L'
          : lineMode === 'braking'
            ? '走线: 仅弯道 · L'
            : '走线: 关闭 · L';
      this.chipLine.classList.toggle('is-active', lineMode !== 'off');
      this.lineModeBtns.full.classList.toggle('is-active', lineMode === 'full');
      this.lineModeBtns.braking.classList.toggle('is-active', lineMode === 'braking');
      this.lineModeBtns.off.classList.toggle('is-active', lineMode === 'off');
    }

    const skyText = `${formatLightingPreset(frame.lightingPreset)} · V`;
    if (skyText !== this.lastSkyText) {
      this.lastSkyText = skyText;
      this.chipSky.textContent = skyText;
    }

    const gfxText = `${formatGraphicsQuality(frame.graphicsQuality)} · G`;
    if (gfxText !== this.lastGfxText) {
      this.lastGfxText = gfxText;
      this.chipGfx.textContent = gfxText;
    }

    if (frame.muted !== this.lastMuted) {
      this.lastMuted = frame.muted;
      this.chipMute.textContent = frame.muted ? 'MUTED · M' : 'AUDIO ON · M';
      this.chipMute.classList.toggle('is-active', !frame.muted);
    }

    if (frame.vehicle.assists.abs !== this.lastAbsOn) {
      this.lastAbsOn = frame.vehicle.assists.abs;
      this.chipAbs.textContent = frame.vehicle.assists.abs ? 'ABS ON · B' : 'ABS OFF · B';
      this.chipAbs.classList.toggle('is-active', frame.vehicle.assists.abs);
    }

    if (frame.vehicle.assists.tc !== this.lastTcOn) {
      this.lastTcOn = frame.vehicle.assists.tc;
      this.chipTc.textContent = frame.vehicle.assists.tc ? 'TC ON · T' : 'TC OFF · T';
      this.chipTc.classList.toggle('is-active', frame.vehicle.assists.tc);
    }

    const shakeOn = frame.cameraShakeEnabled ?? true;
    if (shakeOn !== this.lastShakeOn) {
      this.lastShakeOn = shakeOn;
      this.chipShake.textContent = shakeOn ? '镜头微震: 开' : '镜头微震: 关';
      this.chipShake.classList.toggle('is-active', shakeOn);
    }
  }

  private renderKeybindRows(): void {
    const bindings: KeyBindings = this.options.input.getKeyBindings();
    this.keybindListEl.innerHTML = '';

    for (const meta of KEYBIND_ACTION_META) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'hud-keybind-row';
      row.dataset.action = meta.action;

      const isListening = this.listeningAction === meta.action;
      if (isListening) {
        row.classList.add('is-listening');
      }

      const code = bindings[meta.action];
      const isDefault = code === DEFAULT_KEY_BINDINGS[meta.action];
      const keyLabel = isListening ? '請按下新按鍵…' : formatKeyCodeLabel(code);

      row.innerHTML = `
        <span class="hud-keybind-info">
          <span class="hud-keybind-zh">${meta.labelZh}</span>
          <span class="hud-keybind-en">${meta.labelEn}</span>
        </span>
        <span class="hud-keybind-cap ${isListening ? 'is-listening' : ''} ${!code ? 'is-unbound' : ''} ${!isDefault && !isListening ? 'is-modified' : ''}">${keyLabel}</span>
      `;

      row.addEventListener('click', () => {
        this.pendingConflict = null;
        this.renderConflictPrompt();
        this.listeningAction = this.listeningAction === meta.action ? null : meta.action;
        this.renderKeybindRows();
        row.blur();
      });

      this.keybindListEl.appendChild(row);
    }
  }

  private resolvePendingConflict(resolution: ConflictResolution | 'cancel'): void {
    const conflict = this.pendingConflict;
    this.pendingConflict = null;

    if (conflict && resolution !== 'cancel') {
      const current = this.options.input.getKeyBindings();
      const outcome = applyKeyRebind(
        current,
        conflict.targetAction,
        conflict.newCode,
        resolution,
      );
      if (outcome.changed) {
        this.options.input.setKeyBindings(outcome.bindings, true);
      }
    }

    this.renderConflictPrompt();
    this.renderKeybindRows();
  }

  private renderConflictPrompt(): void {
    const conflict = this.pendingConflict;
    if (!conflict) {
      this.conflictBoxEl.style.display = 'none';
      this.conflictBoxEl.innerHTML = '';
      return;
    }

    const targetMeta = KEYBIND_ACTION_META.find((m) => m.action === conflict.targetAction);
    const conflictMeta = KEYBIND_ACTION_META.find((m) => m.action === conflict.conflictAction);
    const keyText = formatKeyCodeLabel(conflict.newCode);

    this.conflictBoxEl.style.display = 'flex';
    this.conflictBoxEl.innerHTML = `
      <div class="hud-conflict-msg">
        按鍵 <strong>${keyText}</strong> 已指派給「${conflictMeta?.labelZh ?? conflict.conflictAction}」（欲變更為「${targetMeta?.labelZh ?? conflict.targetAction}」）。
      </div>
      <div class="hud-conflict-actions">
        <button type="button" class="hud-conflict-btn is-swap" data-conflict-swap>交換（Swap）</button>
        <button type="button" class="hud-conflict-btn is-overwrite" data-conflict-overwrite>覆寫（Overwrite）</button>
        <button type="button" class="hud-conflict-btn" data-conflict-cancel>取消</button>
      </div>
    `;

    this.conflictBoxEl
      .querySelector('[data-conflict-swap]')
      ?.addEventListener('click', () => this.resolvePendingConflict('swap'));
    this.conflictBoxEl
      .querySelector('[data-conflict-overwrite]')
      ?.addEventListener('click', () => this.resolvePendingConflict('overwrite'));
    this.conflictBoxEl
      .querySelector('[data-conflict-cancel]')
      ?.addEventListener('click', () => this.resolvePendingConflict('cancel'));
  }

  public destroy(): void {
    this.unsubBindings();
    for (const cleanup of this.cleanupListeners) {
      cleanup();
    }
    this.cleanupListeners.length = 0;
    this.root.remove();
  }
}
