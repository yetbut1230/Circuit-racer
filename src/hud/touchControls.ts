import { clamp } from '../contracts/index';
import {
  formatKeyCodeLabel,
  isTouchDevice,
  type InputManager,
  type KeyBindings,
} from '../input/index';
import {
  applyGroupLayoutToElement,
  clearGroupLayoutFromElement,
  hasSavedHudLayout,
  loadHudLayout,
  measureElementBaseSize,
  measureViewportLayoutMetrics,
  type HudLayoutConfig,
  type ViewportLayoutMetrics,
} from './hudLayout';

const CHEVRON_LEFT_SVG =
  '<svg class="touch-steer-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>';
const CHEVRON_RIGHT_SVG =
  '<svg class="touch-steer-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>';

const GAS_PEDAL_SVG = `
<svg class="pedal-svg pedal-gas-svg" viewBox="0 0 76 132" fill="none" aria-hidden="true">
  <defs>
    <clipPath id="cr-gas-clip">
      <path d="M 26 4 L 63 4 Q 69 4 68 10 L 53 122 Q 52 128 46 128 L 12 128 Q 7 128 8 122 L 21 10 Q 22 4 26 4 Z" />
    </clipPath>
    <linearGradient id="cr-gas-grad" x1="0" y1="1" x2="0" y2="0">
      <stop offset="0%" stop-color="#38A8FF" stop-opacity="0.82" />
      <stop offset="58%" stop-color="#8CE0FF" stop-opacity="0.90" />
      <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0.96" />
    </linearGradient>
  </defs>
  <g clip-path="url(#cr-gas-clip)">
    <rect x="0" y="0" width="76" height="132" fill="rgba(255, 255, 255, 0.08)" />
    <rect class="pedal-energy-fill" x="0" y="0" width="76" height="132" fill="url(#cr-gas-grad)" />
    <g transform="rotate(6.9 38 66)" fill="rgba(8, 16, 28, 0.34)" stroke="rgba(255, 255, 255, 0.24)" stroke-width="0.9">
      <rect x="24" y="22" width="28" height="8" rx="3" />
      <rect x="24" y="42" width="28" height="8" rx="3" />
      <rect x="24" y="62" width="28" height="8" rx="3" />
      <rect x="24" y="82" width="28" height="8" rx="3" />
    </g>
  </g>
  <path
    class="pedal-stroke"
    d="M 26 4 L 63 4 Q 69 4 68 10 L 53 122 Q 52 128 46 128 L 12 128 Q 7 128 8 122 L 21 10 Q 22 4 26 4 Z"
    stroke="rgba(255, 255, 255, 0.30)"
    stroke-width="1.1"
  />
</svg>`;

const BRAKE_PEDAL_SVG = `
<svg class="pedal-svg pedal-brake-svg" viewBox="0 0 88 92" fill="none" aria-hidden="true">
  <defs>
    <clipPath id="cr-brake-clip">
      <path d="M 12 6 L 76 6 L 83 13 L 76 80 L 70 86 L 18 86 L 12 80 L 5 13 Z" />
    </clipPath>
    <linearGradient id="cr-brake-grad" x1="0" y1="1" x2="0" y2="0">
      <stop offset="0%" stop-color="#B81D24" stop-opacity="0.86" />
      <stop offset="62%" stop-color="#FF3B30" stop-opacity="0.92" />
      <stop offset="100%" stop-color="#FF857D" stop-opacity="0.96" />
    </linearGradient>
  </defs>
  <g clip-path="url(#cr-brake-clip)">
    <rect x="0" y="0" width="88" height="92" fill="rgba(255, 255, 255, 0.08)" />
    <rect class="pedal-energy-fill" x="0" y="0" width="88" height="92" fill="url(#cr-brake-grad)" />
    <rect x="18" y="24" width="52" height="5" rx="2.5" fill="rgba(8, 16, 28, 0.32)" stroke="rgba(255, 255, 255, 0.22)" stroke-width="0.9" />
    <rect x="20" y="37" width="48" height="5" rx="2.5" fill="rgba(8, 16, 28, 0.32)" stroke="rgba(255, 255, 255, 0.22)" stroke-width="0.9" />
    <g fill="rgba(255, 255, 255, 0.26)">
      <circle cx="28" cy="54" r="1.6" /><circle cx="38" cy="54" r="1.6" /><circle cx="50" cy="54" r="1.6" /><circle cx="60" cy="54" r="1.6" />
      <circle cx="32" cy="64" r="1.6" /><circle cx="44" cy="64" r="1.6" /><circle cx="56" cy="64" r="1.6" />
    </g>
  </g>
  <path
    class="pedal-stroke"
    d="M 12 6 L 76 6 L 83 13 L 76 80 L 70 86 L 18 86 L 12 80 L 5 13 Z"
    stroke="rgba(255, 255, 255, 0.30)"
    stroke-width="1.1"
  />
</svg>`;

const DRIFT_ICON_SVG = `
<svg class="pedal-drift-svg" viewBox="0 0 36 36" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M 7 28 C 11 26.5, 14.5 24, 17 21.5" opacity="0.72" />
  <path d="M 13 30.5 C 17 29, 20.5 26.5, 23 24" opacity="0.52" />
  <g transform="translate(19.5 14) rotate(-24)">
    <rect x="-7.5" y="-4" width="15" height="8" rx="2.4" />
    <path d="M -3.5 -4 L -1.5 -1.4 M 3.5 -4 L 1.5 -1.4" stroke-width="1.2" opacity="0.75" />
    <line x1="-5" y1="5.2" x2="-1.5" y2="5.2" />
    <line x1="2" y1="5.2" x2="5.5" y2="5.2" />
  </g>
</svg>`;

export class TouchControlsOverlay {
  private readonly root: HTMLDivElement;
  private readonly steerPad: HTMLDivElement;
  private readonly leftBtn: HTMLButtonElement;
  private readonly rightBtn: HTMLButtonElement;
  private readonly brakeBtn: HTMLButtonElement;
  private readonly gasBtn: HTMLButtonElement;
  private readonly driftBtn: HTMLButtonElement;

  private readonly gasHintEl: HTMLSpanElement;
  private readonly brakeHintEl: HTMLSpanElement;
  private readonly driftHintEl: HTMLSpanElement;

  private steerPointerId: number | null = null;
  private gasPointerId: number | null = null;
  private brakePointerId: number | null = null;
  private driftPointerId: number | null = null;

  private lastThrottleFill = -1;
  private lastBrakeFill = -1;
  private lastThrottleActive = false;
  private lastBrakeActive = false;
  private lastDriftActive = false;

  private touchDeviceVisible = false;
  private editorMode = false;
  private activeCustomLayout: HudLayoutConfig | null = null;
  private readonly unsubBindings: () => void;

  private readonly onFirstTouch = (): void => {
    this.setActive(true);
  };

  private readonly onResize = (): void => {
    if (this.activeCustomLayout && !this.editorMode) {
      this.applyLayout(this.activeCustomLayout);
    }
  };

  private readonly onSteerDown = (e: PointerEvent): void => {
    if (this.editorMode) return;
    e.preventDefault();
    if (this.steerPointerId !== null) return;
    this.steerPointerId = e.pointerId;
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    this.updateSteerFromPoint(e.clientX);
  };

  private readonly onSteerMove = (e: PointerEvent): void => {
    if (this.editorMode || e.pointerId !== this.steerPointerId) return;
    e.preventDefault();
    this.updateSteerFromPoint(e.clientX);
  };

  private readonly onSteerUp = (e: PointerEvent): void => {
    if (e.pointerId !== this.steerPointerId) return;
    e.preventDefault();
    this.steerPointerId = null;
    this.input.setTouchSteer(0);
    this.leftBtn.classList.remove('pressed');
    this.rightBtn.classList.remove('pressed');
  };

  private readonly onBrakeDown = (e: PointerEvent): void => {
    if (this.editorMode) return;
    e.preventDefault();
    if (this.brakePointerId !== null) return;
    this.brakePointerId = e.pointerId;
    this.brakeBtn.setPointerCapture?.(e.pointerId);
    this.input.setTouchBrake(1);
    this.updateInputFeedback(
      this.gasPointerId !== null ? 1 : 0,
      1,
      this.driftPointerId !== null ? 1 : 0,
    );
  };

  private readonly onBrakeUp = (e: PointerEvent): void => {
    if (e.pointerId !== this.brakePointerId) return;
    e.preventDefault();
    this.brakePointerId = null;
    this.input.setTouchBrake(0);
    this.brakeBtn.blur();
  };

  private readonly onGasDown = (e: PointerEvent): void => {
    if (this.editorMode) return;
    e.preventDefault();
    if (this.gasPointerId !== null) return;
    this.gasPointerId = e.pointerId;
    this.gasBtn.setPointerCapture?.(e.pointerId);
    this.input.setTouchThrottle(1);
    this.updateInputFeedback(
      1,
      this.brakePointerId !== null ? 1 : 0,
      this.driftPointerId !== null ? 1 : 0,
    );
  };

  private readonly onGasUp = (e: PointerEvent): void => {
    if (e.pointerId !== this.gasPointerId) return;
    e.preventDefault();
    this.gasPointerId = null;
    this.input.setTouchThrottle(0);
    this.gasBtn.blur();
  };

  private readonly onDriftDown = (e: PointerEvent): void => {
    if (this.editorMode) return;
    e.preventDefault();
    if (this.driftPointerId !== null) return;
    this.driftPointerId = e.pointerId;
    this.driftBtn.setPointerCapture?.(e.pointerId);
    this.input.setTouchHandbrake(1);
    this.updateInputFeedback(
      this.gasPointerId !== null ? 1 : 0,
      this.brakePointerId !== null ? 1 : 0,
      1,
    );
  };

  private readonly onDriftUp = (e: PointerEvent): void => {
    if (e.pointerId !== this.driftPointerId) return;
    e.preventDefault();
    this.driftPointerId = null;
    this.input.setTouchHandbrake(0);
    this.driftBtn.blur();
  };

  constructor(
    container: HTMLElement,
    private readonly input: InputManager,
  ) {
    this.root = document.createElement('div');
    this.root.className = 'touch-root';

    // Touch-only left-thumb steering pad (hidden on desktop unless editing layout)
    this.steerPad = document.createElement('div');
    this.steerPad.className = 'touch-steer-pad';
    this.leftBtn = document.createElement('button');
    this.leftBtn.type = 'button';
    this.leftBtn.className = 'touch-btn touch-steer-btn';
    this.leftBtn.innerHTML = CHEVRON_LEFT_SVG;
    this.leftBtn.setAttribute('aria-label', 'Steer Left');

    this.rightBtn = document.createElement('button');
    this.rightBtn.type = 'button';
    this.rightBtn.className = 'touch-btn touch-steer-btn';
    this.rightBtn.innerHTML = CHEVRON_RIGHT_SVG;
    this.rightBtn.setAttribute('aria-label', 'Steer Right');

    this.steerPad.append(this.leftBtn, this.rightBtn);
    this.steerPad.addEventListener('pointerdown', this.onSteerDown);
    this.steerPad.addEventListener('pointermove', this.onSteerMove);
    this.steerPad.addEventListener('pointerup', this.onSteerUp);
    this.steerPad.addEventListener('pointercancel', this.onSteerUp);

    // Independent draggable pedals & drift button
    this.driftBtn = document.createElement('button');
    this.driftBtn.type = 'button';
    this.driftBtn.className = 'pedal-btn pedal-drift';
    this.driftBtn.setAttribute('aria-label', 'Drift / Handbrake (SPACE)');
    this.driftBtn.innerHTML = `<span class="pedal-drift-ring">${DRIFT_ICON_SVG}</span><span class="pedal-key-hint">SPACE</span>`;
    this.driftHintEl = this.driftBtn.querySelector('.pedal-key-hint') as HTMLSpanElement;
    this.driftBtn.addEventListener('pointerdown', this.onDriftDown);
    this.driftBtn.addEventListener('pointerup', this.onDriftUp);
    this.driftBtn.addEventListener('pointercancel', this.onDriftUp);

    this.brakeBtn = document.createElement('button');
    this.brakeBtn.type = 'button';
    this.brakeBtn.className = 'pedal-btn pedal-brake';
    this.brakeBtn.setAttribute('aria-label', 'Brake (S)');
    this.brakeBtn.innerHTML = `<span class="pedal-glass"></span>${BRAKE_PEDAL_SVG}<span class="pedal-key-hint">S</span>`;
    this.brakeHintEl = this.brakeBtn.querySelector('.pedal-key-hint') as HTMLSpanElement;
    this.brakeBtn.addEventListener('pointerdown', this.onBrakeDown);
    this.brakeBtn.addEventListener('pointerup', this.onBrakeUp);
    this.brakeBtn.addEventListener('pointercancel', this.onBrakeUp);

    this.gasBtn = document.createElement('button');
    this.gasBtn.type = 'button';
    this.gasBtn.className = 'pedal-btn pedal-gas';
    this.gasBtn.setAttribute('aria-label', 'Throttle (W)');
    this.gasBtn.innerHTML = `<span class="pedal-glass"></span>${GAS_PEDAL_SVG}<span class="pedal-key-hint">W</span>`;
    this.gasHintEl = this.gasBtn.querySelector('.pedal-key-hint') as HTMLSpanElement;
    this.gasBtn.addEventListener('pointerdown', this.onGasDown);
    this.gasBtn.addEventListener('pointerup', this.onGasUp);
    this.gasBtn.addEventListener('pointercancel', this.onGasUp);

    this.root.append(this.steerPad, this.driftBtn, this.brakeBtn, this.gasBtn);
    container.appendChild(this.root);

    this.updateKeyHints(this.input.getKeyBindings());
    this.unsubBindings = this.input.onKeyBindingsChange((bindings) => {
      this.updateKeyHints(bindings);
    });

    this.setActive(isTouchDevice());
    if (hasSavedHudLayout()) {
      this.applyLayout(loadHudLayout());
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('touchstart', this.onFirstTouch, { passive: true, once: true });
      window.addEventListener('resize', this.onResize);
      window.addEventListener('orientationchange', this.onResize);
      window.visualViewport?.addEventListener('resize', this.onResize);
    }
  }

  public getGroupElements(): {
    steerPad: HTMLElement;
    gasPedal: HTMLElement;
    brakePedal: HTMLElement;
    driftBtn: HTMLElement;
  } {
    return {
      steerPad: this.steerPad,
      gasPedal: this.gasBtn,
      brakePedal: this.brakeBtn,
      driftBtn: this.driftBtn,
    };
  }

  public setEditorMode(active: boolean): void {
    this.editorMode = active;
    if (active) {
      this.steerPointerId = null;
      this.gasPointerId = null;
      this.brakePointerId = null;
      this.driftPointerId = null;
      this.leftBtn.classList.remove('pressed');
      this.rightBtn.classList.remove('pressed');
      this.input.clearTouchState();
      this.steerPad.style.display = 'flex';
    } else {
      this.steerPad.style.display = this.touchDeviceVisible ? 'flex' : 'none';
    }
  }

  public applyLayout(layout: HudLayoutConfig | null, metrics?: ViewportLayoutMetrics): void {
    this.activeCustomLayout = layout;
    const elements = this.getGroupElements();
    if (!layout) {
      clearGroupLayoutFromElement(elements.steerPad);
      clearGroupLayoutFromElement(elements.gasPedal);
      clearGroupLayoutFromElement(elements.brakePedal);
      clearGroupLayoutFromElement(elements.driftBtn);
      return;
    }

    const resolvedMetrics = metrics ?? measureViewportLayoutMetrics();
    applyGroupLayoutToElement(
      elements.steerPad,
      layout.steerPad,
      measureElementBaseSize(elements.steerPad),
      resolvedMetrics,
    );
    applyGroupLayoutToElement(
      elements.gasPedal,
      layout.gasPedal,
      measureElementBaseSize(elements.gasPedal),
      resolvedMetrics,
    );
    applyGroupLayoutToElement(
      elements.brakePedal,
      layout.brakePedal,
      measureElementBaseSize(elements.brakePedal),
      resolvedMetrics,
    );
    applyGroupLayoutToElement(
      elements.driftBtn,
      layout.driftBtn,
      measureElementBaseSize(elements.driftBtn),
      resolvedMetrics,
    );
  }

  private updateKeyHints(bindings: KeyBindings): void {
    const gasLabel = formatKeyCodeLabel(bindings.throttle);
    const brakeLabel = formatKeyCodeLabel(bindings.brake);
    const driftLabel = formatKeyCodeLabel(bindings.handbrake);

    this.gasHintEl.textContent = gasLabel;
    this.brakeHintEl.textContent = brakeLabel;
    this.driftHintEl.textContent = driftLabel;

    this.gasBtn.setAttribute('aria-label', `Throttle (${gasLabel})`);
    this.brakeBtn.setAttribute('aria-label', `Brake (${brakeLabel})`);
    this.driftBtn.setAttribute('aria-label', `Drift / Handbrake (${driftLabel})`);
  }

  private updateSteerFromPoint(clientX: number): void {
    const leftRect = this.leftBtn.getBoundingClientRect();
    const rightRect = this.rightBtn.getBoundingClientRect();
    const midX = (leftRect.right + rightRect.left) * 0.5;
    if (clientX <= midX) {
      this.input.setTouchSteer(-1);
      this.leftBtn.classList.add('pressed');
      this.rightBtn.classList.remove('pressed');
    } else {
      this.input.setTouchSteer(1);
      this.rightBtn.classList.add('pressed');
      this.leftBtn.classList.remove('pressed');
    }
  }

  /** Update live bottom-right pedal & drift energy state at 60fps via direct CSS variables. */
  public updateInputFeedback(throttle: number, brake: number, handbrake: number): void {
    const tFill = Math.round(clamp(throttle, 0, 1) * 100) / 100;
    const bFill = Math.round(clamp(brake, 0, 1) * 100) / 100;
    const tActive = tFill > 0.02;
    const bActive = bFill > 0.02;
    const dActive = clamp(handbrake, 0, 1) > 0.02;

    if (tFill !== this.lastThrottleFill) {
      this.lastThrottleFill = tFill;
      this.gasBtn.style.setProperty('--pedal-fill', String(tFill));
    }
    if (tActive !== this.lastThrottleActive) {
      this.lastThrottleActive = tActive;
      this.gasBtn.classList.toggle('is-active', tActive);
    }

    if (bFill !== this.lastBrakeFill) {
      this.lastBrakeFill = bFill;
      this.brakeBtn.style.setProperty('--pedal-fill', String(bFill));
    }
    if (bActive !== this.lastBrakeActive) {
      this.lastBrakeActive = bActive;
      this.brakeBtn.classList.toggle('is-active', bActive);
    }

    if (dActive !== this.lastDriftActive) {
      this.lastDriftActive = dActive;
      this.driftBtn.classList.toggle('is-active', dActive);
    }
  }

  public setModeVisible(visible: boolean): void {
    this.root.style.display = visible ? '' : 'none';
    if (!visible) {
      this.steerPointerId = null;
      this.gasPointerId = null;
      this.brakePointerId = null;
      this.driftPointerId = null;
      this.leftBtn.classList.remove('pressed');
      this.rightBtn.classList.remove('pressed');
      this.input.clearTouchState();
    }
  }

  public setActive(visible: boolean): void {
    this.touchDeviceVisible = visible;
    if (!this.editorMode) {
      this.steerPad.style.display = visible ? 'flex' : 'none';
    }
    if (typeof document !== 'undefined') {
      document.body.classList.toggle('touch-controls-active', visible);
    }
    if (!visible) {
      this.steerPointerId = null;
      this.leftBtn.classList.remove('pressed');
      this.rightBtn.classList.remove('pressed');
      this.input.setTouchSteer(0);
    }
  }

  public destroy(): void {
    this.unsubBindings();
    if (typeof window !== 'undefined') {
      window.removeEventListener('touchstart', this.onFirstTouch);
      window.removeEventListener('resize', this.onResize);
      window.removeEventListener('orientationchange', this.onResize);
      window.visualViewport?.removeEventListener('resize', this.onResize);
    }
    if (typeof document !== 'undefined') {
      document.body.classList.remove('touch-controls-active');
    }
    this.steerPointerId = null;
    this.gasPointerId = null;
    this.brakePointerId = null;
    this.driftPointerId = null;
    this.input.clearTouchState();
    this.root.remove();
  }
}
