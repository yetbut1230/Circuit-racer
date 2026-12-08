import { clamp, type ControlInput, type StorageAdapter } from '../contracts/index';
import {
  cloneKeyBindings,
  loadKeyBindings,
  resolveActionCodes,
  sanitizeKeyBindings,
  saveKeyBindings,
  type KeyBindings,
  type ResolvedActionCodes,
} from './keyBindings';

const DEFAULT_DEADZONE = 0.12;

/**
 * Remap an analog axis in [-1, 1] with a symmetric deadzone.
 * Values within [-deadzone, deadzone] become 0; outside values rescale smoothly to [-1, 1].
 */
export function applyDeadzone(value: number, deadzone = DEFAULT_DEADZONE): number {
  const abs = Math.abs(value);
  if (abs <= deadzone) return 0;
  const scaled = (abs - deadzone) / Math.max(1e-6, 1 - deadzone);
  return Math.sign(value) * clamp(scaled, 0, 1);
}

/**
 * Speed-sensitive steering authority factor in [0.42, 1.0].
 * Reduces maximum keyboard steering lock at high speed to prevent snap-oversteer.
 */
export function computeSpeedSteerAuthority(speedMs: number): number {
  const normalizedSpeed = clamp(Math.abs(speedMs) / 70, 0, 1);
  return 1 - 0.58 * Math.pow(normalizedSpeed, 0.85);
}

/**
 * Compute target steering value for digital keyboard input (-1 left, 0 center, +1 right)
 * scaled by speed-sensitive steering authority.
 */
export function computeKeyboardSteerTarget(rawSteer: number, speedMs: number): number {
  if (rawSteer === 0) return 0;
  return clamp(rawSteer, -1, 1) * computeSpeedSteerAuthority(speedMs);
}

/**
 * Smoothly interpolate current steering toward target steering using speed-sensitive rates.
 * Returning to center is faster than turning in, and high speed slows turn-in rate slightly.
 */
export function applySteeringSmoothing(
  currentSteer: number,
  targetSteer: number,
  speedMs: number,
  dt: number,
): number {
  if (dt <= 0) return clamp(currentSteer, -1, 1);

  const returningToCenter =
    Math.abs(targetSteer) < 1e-4 ||
    (Math.abs(currentSteer) > 1e-4 && Math.sign(targetSteer) !== Math.sign(currentSteer));
  const speedFactor = 1 - 0.35 * clamp(Math.abs(speedMs) / 75, 0, 1);
  const rate = returningToCenter ? 11.0 : 6.5 * speedFactor;

  const maxStep = rate * dt;
  const delta = targetSteer - currentSteer;
  if (Math.abs(delta) <= maxStep) {
    return clamp(targetSteer, -1, 1);
  }
  return clamp(currentSteer + Math.sign(delta) * maxStep, -1, 1);
}

export type TouchAction =
  | 'shiftUp'
  | 'shiftDown'
  | 'reset'
  | 'toggleCamera'
  | 'toggleRacingLine'
  | 'toggleAbs'
  | 'toggleTc'
  | 'toggleMute'
  | 'toggleLighting'
  | 'toggleQuality'
  | 'toggleHud'
  | 'togglePause';

export function isTouchDevice(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  if (navigator.maxTouchPoints > 0) return true;
  if (typeof window.matchMedia === 'function') {
    return window.matchMedia('(pointer: coarse)').matches;
  }
  return false;
}

interface PendingTriggers {
  shiftUp: boolean;
  shiftDown: boolean;
  reset: boolean;
  toggleCamera: boolean;
  toggleRacingLine: boolean;
  toggleAbs: boolean;
  toggleTc: boolean;
  toggleMute: boolean;
  toggleLighting: boolean;
  toggleQuality: boolean;
  toggleHud: boolean;
  togglePause: boolean;
}

function emptyTriggers(): PendingTriggers {
  return {
    shiftUp: false,
    shiftDown: false,
    reset: false,
    toggleCamera: false,
    toggleRacingLine: false,
    toggleAbs: false,
    toggleTc: false,
    toggleMute: false,
    toggleLighting: false,
    toggleQuality: false,
    toggleHud: false,
    togglePause: false,
  };
}

export class InputManager {
  private readonly heldKeys = new Set<string>();
  private triggers: PendingTriggers = emptyTriggers();
  private currentKeyboardSteer = 0;
  private touchThrottle = 0;
  private touchBrake = 0;
  private touchHandbrake = 0;
  private rawTouchSteer = 0;
  private currentTouchSteer = 0;
  private prevGamepadButtons: boolean[] = [];
  private attached = false;
  private suspended = false;

  private bindings: KeyBindings;
  private resolvedCodes: ResolvedActionCodes;
  private readonly storage?: StorageAdapter;
  private readonly keyBindingListeners = new Set<(bindings: KeyBindings) => void>();

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    this.handleKeyDown(e.code, e.repeat);
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    this.handleKeyUp(e.code);
  };

  private readonly onBlur = (): void => {
    this.heldKeys.clear();
    this.currentKeyboardSteer = 0;
    this.clearTouchState();
  };

  private readonly onVisibilityChange = (): void => {
    if (typeof document !== 'undefined' && document.hidden) {
      this.clearTouchState();
    }
  };

  constructor(attachListeners = true, initialBindings?: KeyBindings, storage?: StorageAdapter) {
    this.storage = storage;
    this.bindings = initialBindings
      ? sanitizeKeyBindings(initialBindings)
      : loadKeyBindings(storage);
    this.resolvedCodes = resolveActionCodes(this.bindings);

    if (attachListeners && typeof window !== 'undefined') {
      window.addEventListener('keydown', this.onKeyDown);
      window.addEventListener('keyup', this.onKeyUp);
      window.addEventListener('blur', this.onBlur);
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', this.onVisibilityChange);
      }
      this.attached = true;
    }
  }

  public getKeyBindings(): KeyBindings {
    return cloneKeyBindings(this.bindings);
  }

  public setKeyBindings(bindings: KeyBindings, persist = true): void {
    this.bindings = sanitizeKeyBindings(bindings);
    this.resolvedCodes = resolveActionCodes(this.bindings);
    if (persist) {
      saveKeyBindings(this.bindings, this.storage);
    }
    const snapshot = cloneKeyBindings(this.bindings);
    for (const listener of this.keyBindingListeners) {
      listener(snapshot);
    }
  }

  public onKeyBindingsChange(listener: (bindings: KeyBindings) => void): () => void {
    this.keyBindingListeners.add(listener);
    return () => {
      this.keyBindingListeners.delete(listener);
    };
  }

  public setSuspended(suspended: boolean): void {
    this.suspended = suspended;
    if (suspended) {
      this.heldKeys.clear();
      this.currentKeyboardSteer = 0;
      this.clearTouchState();
    }
  }

  public isSuspended(): boolean {
    return this.suspended;
  }

  public handleKeyDown(code: string, repeat = false): void {
    if (code === 'Escape') {
      if (!repeat) {
        this.triggers.togglePause = true;
      }
      return;
    }

    if (this.suspended) return;

    this.heldKeys.add(code);
    if (repeat) return;

    const { actionCodes, assignedPrimaryCodes } = this.resolvedCodes;
    if (actionCodes.shiftUp.includes(code)) {
      this.triggers.shiftUp = true;
    } else if (actionCodes.shiftDown.includes(code)) {
      this.triggers.shiftDown = true;
    } else if (actionCodes.reset.includes(code)) {
      this.triggers.reset = true;
    } else if (actionCodes.toggleCamera.includes(code)) {
      this.triggers.toggleCamera = true;
    } else if (actionCodes.toggleHud.includes(code)) {
      this.triggers.toggleHud = true;
    } else if (!assignedPrimaryCodes.has(code)) {
      switch (code) {
        case 'KeyL':
          this.triggers.toggleRacingLine = true;
          break;
        case 'KeyB':
          this.triggers.toggleAbs = true;
          break;
        case 'KeyT':
          this.triggers.toggleTc = true;
          break;
        case 'KeyM':
          this.triggers.toggleMute = true;
          break;
        case 'KeyV':
          this.triggers.toggleLighting = true;
          break;
        case 'KeyG':
          this.triggers.toggleQuality = true;
          break;
      }
    }
  }

  public handleKeyUp(code: string): void {
    this.heldKeys.delete(code);
  }

  public setTouchThrottle(value: number): void {
    this.touchThrottle = clamp(value, 0, 1);
  }

  public setTouchBrake(value: number): void {
    this.touchBrake = clamp(value, 0, 1);
  }

  public setTouchHandbrake(value: number): void {
    this.touchHandbrake = clamp(value, 0, 1);
  }

  public setTouchSteer(value: number): void {
    this.rawTouchSteer = clamp(value, -1, 1);
  }

  public triggerAction(action: TouchAction): void {
    this.triggers[action] = true;
  }

  public clearTouchState(): void {
    this.touchThrottle = 0;
    this.touchBrake = 0;
    this.touchHandbrake = 0;
    this.rawTouchSteer = 0;
    this.currentTouchSteer = 0;
  }

  private isActionHeld(codes: readonly string[]): boolean {
    if (this.suspended) return false;
    for (const code of codes) {
      if (this.heldKeys.has(code)) return true;
    }
    return false;
  }

  public poll(speedMs: number, dt: number): ControlInput {
    const { actionCodes } = this.resolvedCodes;
    const kbThrottle = this.isActionHeld(actionCodes.throttle) ? 1 : 0;
    const kbBrake = this.isActionHeld(actionCodes.brake) ? 1 : 0;
    const kbHandbrake = this.isActionHeld(actionCodes.handbrake) ? 1 : 0;

    const leftHeld = this.isActionHeld(actionCodes.steerLeft);
    const rightHeld = this.isActionHeld(actionCodes.steerRight);
    const rawKbSteer = (rightHeld ? 1 : 0) - (leftHeld ? 1 : 0);
    const targetKbSteer = computeKeyboardSteerTarget(rawKbSteer, speedMs);
    this.currentKeyboardSteer = applySteeringSmoothing(
      this.currentKeyboardSteer,
      targetKbSteer,
      speedMs,
      dt,
    );

    const targetTouchSteer = computeKeyboardSteerTarget(
      this.suspended ? 0 : this.rawTouchSteer,
      speedMs,
    );
    this.currentTouchSteer = applySteeringSmoothing(
      this.currentTouchSteer,
      targetTouchSteer,
      speedMs,
      dt,
    );

    const gp = this.suspended
      ? {
          throttle: 0,
          brake: 0,
          handbrake: 0,
          steer: 0,
          shiftUp: false,
          shiftDown: false,
          reset: false,
          toggleCamera: false,
        }
      : this.pollGamepad();

    const throttle = this.suspended
      ? 0
      : clamp(Math.max(kbThrottle, gp.throttle, this.touchThrottle), 0, 1);
    const brake = this.suspended
      ? 0
      : clamp(Math.max(kbBrake, gp.brake, this.touchBrake), 0, 1);
    const handbrake = this.suspended
      ? 0
      : clamp(Math.max(kbHandbrake, gp.handbrake, this.touchHandbrake), 0, 1);
    const steer = this.suspended
      ? 0
      : Math.abs(gp.steer) > 0.01
        ? gp.steer
        : Math.abs(this.currentKeyboardSteer) > 0.01
          ? clamp(this.currentKeyboardSteer + this.currentTouchSteer, -1, 1)
          : this.currentTouchSteer;

    const result: ControlInput = {
      throttle,
      brake,
      handbrake,
      steer,
      shiftUp: this.triggers.shiftUp || gp.shiftUp,
      shiftDown: this.triggers.shiftDown || gp.shiftDown,
      reset: this.triggers.reset || gp.reset,
      toggleCamera: this.triggers.toggleCamera || gp.toggleCamera,
      toggleRacingLine: this.triggers.toggleRacingLine,
      toggleAbs: this.triggers.toggleAbs,
      toggleTc: this.triggers.toggleTc,
      toggleMute: this.triggers.toggleMute,
      toggleLighting: this.triggers.toggleLighting,
      toggleQuality: this.triggers.toggleQuality,
      toggleHud: this.triggers.toggleHud,
      togglePause: this.triggers.togglePause,
    };

    this.triggers = emptyTriggers();
    return result;
  }

  private pollGamepad(): {
    throttle: number;
    brake: number;
    handbrake: number;
    steer: number;
    shiftUp: boolean;
    shiftDown: boolean;
    reset: boolean;
    toggleCamera: boolean;
  } {
    const empty = {
      throttle: 0,
      brake: 0,
      handbrake: 0,
      steer: 0,
      shiftUp: false,
      shiftDown: false,
      reset: false,
      toggleCamera: false,
    };

    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') {
      return empty;
    }

    const pads = navigator.getGamepads();
    const pad = pads ? Array.from(pads).find((p): p is Gamepad => p !== null && p.connected) : undefined;
    if (!pad) {
      this.prevGamepadButtons = [];
      return empty;
    }

    const steer = applyDeadzone(pad.axes[0] ?? 0, DEFAULT_DEADZONE);
    const throttle = clamp(pad.buttons[7]?.value ?? 0, 0, 1);
    const brake = clamp(pad.buttons[6]?.value ?? 0, 0, 1);
    const handbrake = pad.buttons[1]?.pressed ? 1 : 0;

    const pressedNow = pad.buttons.map((b) => b.pressed);
    const justPressed = (index: number): boolean =>
      Boolean(pressedNow[index]) && !Boolean(this.prevGamepadButtons[index]);

    const shiftUp = justPressed(5) || justPressed(0);
    const shiftDown = justPressed(4) || justPressed(2);
    const toggleCamera = justPressed(3);
    const reset = justPressed(9);

    this.prevGamepadButtons = pressedNow;
    return { throttle, brake, handbrake, steer, shiftUp, shiftDown, reset, toggleCamera };
  }

  public destroy(): void {
    this.keyBindingListeners.clear();
    if (this.attached && typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.onKeyDown);
      window.removeEventListener('keyup', this.onKeyUp);
      window.removeEventListener('blur', this.onBlur);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', this.onVisibilityChange);
      }
      this.attached = false;
    }
  }
}
