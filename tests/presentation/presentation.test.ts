import { describe, expect, it } from 'vitest';
import {
  DEFAULT_KEY_BINDINGS,
  InputManager,
  KEYBINDS_STORAGE_KEY,
  applyDeadzone,
  applyKeyRebind,
  applySteeringSmoothing,
  computeKeyboardSteerTarget,
  computeSpeedSteerAuthority,
  findKeyConflict,
  formatKeyCodeLabel,
  isTouchDevice,
  loadKeyBindings,
  resetKeyBindings,
  saveKeyBindings,
} from '../../src/input/index';
import {
  DEFAULT_HUD_LAYOUT,
  HUD_CONTROL_GROUP_IDS,
  HUD_LAYOUT_STORAGE_KEY,
  clampGroupOpacity,
  clampGroupPositionPct,
  clampGroupScale,
  computeLiveRank,
  computeRpmFillRatio,
  computeRpmLedCount,
  computeTrackProgressPercent,
  formatDeltaMs,
  formatLapTimeMs,
  formatSpeedDigits,
  hasSavedHudLayout,
  loadHudLayout,
  resetHudLayout,
  sanitizeHudLayout,
  saveHudLayout,
} from '../../src/hud/index';
import type { RaceSessionState, StorageAdapter } from '../../src/contracts/index';
import {
  formatFps,
  formatGraphicsQuality,
  formatLightingPreset,
} from '../../src/hud/hudController';

function createMemoryStorage(): StorageAdapter {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

describe('input pure helpers', () => {
  it('applies symmetric deadzone and rescales remaining range', () => {
    expect(applyDeadzone(0.05, 0.12)).toBe(0);
    expect(applyDeadzone(-0.12, 0.12)).toBe(0);
    expect(applyDeadzone(1, 0.12)).toBeCloseTo(1, 5);
    expect(applyDeadzone(-1, 0.12)).toBeCloseTo(-1, 5);
    const mid = applyDeadzone(0.56, 0.12);
    expect(mid).toBeCloseTo(0.5, 4);
  });

  it('reduces keyboard steering authority at higher speeds', () => {
    const low = computeSpeedSteerAuthority(0);
    const mid = computeSpeedSteerAuthority(35);
    const high = computeSpeedSteerAuthority(70);
    expect(low).toBeCloseTo(1, 5);
    expect(mid).toBeLessThan(low);
    expect(high).toBeLessThan(mid);
    expect(high).toBeGreaterThanOrEqual(0.4);
  });

  it('computes signed keyboard steer target', () => {
    expect(computeKeyboardSteerTarget(0, 50)).toBe(0);
    expect(computeKeyboardSteerTarget(-1, 0)).toBeCloseTo(-1, 5);
    expect(computeKeyboardSteerTarget(1, 60)).toBeGreaterThan(0);
    expect(computeKeyboardSteerTarget(1, 60)).toBeLessThan(1);
  });

  it('smooths steering and returns to center faster than turning in', () => {
    const turnIn = applySteeringSmoothing(0, 1, 20, 0.02);
    expect(turnIn).toBeGreaterThan(0);
    expect(turnIn).toBeLessThan(1);

    const turnOut = applySteeringSmoothing(0.8, 0, 20, 0.02);
    const turnInDelta = turnIn - 0;
    const turnOutDelta = 0.8 - turnOut;
    expect(turnOutDelta).toBeGreaterThan(turnInDelta);
  });

  it('supports touch pedals, smoothed touch steering, actions, and reset safely in Node', () => {
    expect(isTouchDevice()).toBe(false);
    const input = new InputManager(false);
    input.setTouchThrottle(1.4);
    input.setTouchBrake(0.6);
    input.setTouchHandbrake(0.9);
    input.setTouchSteer(-1);
    input.triggerAction('toggleCamera');
    input.triggerAction('toggleLighting');
    input.triggerAction('toggleHud');

    const polled = input.poll(0, 0.05);
    expect(polled.throttle).toBe(1);
    expect(polled.brake).toBe(0.6);
    expect(polled.handbrake).toBeCloseTo(0.9, 5);
    expect(polled.steer).toBeLessThan(0);
    expect(polled.toggleCamera).toBe(true);
    expect(polled.toggleLighting).toBe(true);
    expect(polled.toggleHud).toBe(true);

    // Edge-triggered actions clear after poll
    const nextPoll = input.poll(0, 0.05);
    expect(nextPoll.toggleCamera).toBe(false);
    expect(nextPoll.toggleLighting).toBe(false);
    expect(nextPoll.toggleHud).toBe(false);

    input.clearTouchState();
    const cleared = input.poll(0, 0.05);
    expect(cleared.throttle).toBe(0);
    expect(cleared.brake).toBe(0);
    expect(cleared.handbrake).toBe(0);
    expect(cleared.steer).toBe(0);
  });
});

describe('hud pure formatting helpers', () => {
  it('formats lap times as MM:SS.mmm', () => {
    expect(formatLapTimeMs(null)).toBe('--:--.---');
    expect(formatLapTimeMs(0)).toBe('00:00.000');
    expect(formatLapTimeMs(-250)).toBe('00:00.000');
    expect(formatLapTimeMs(65432)).toBe('01:05.432');
    expect(formatLapTimeMs(125009)).toBe('02:05.009');
  });

  it('formats signed live delta with faster/slower/neutral sign', () => {
    expect(formatDeltaMs(null)).toEqual({ text: '--.---', sign: 'neutral' });
    expect(formatDeltaMs(0)).toEqual({ text: '+0.000', sign: 'neutral' });
    expect(formatDeltaMs(-342)).toEqual({ text: '-0.342', sign: 'faster' });
    expect(formatDeltaMs(1250)).toEqual({ text: '+1.250', sign: 'slower' });
  });

  it('computes RPM shift LED count within [0, totalLeds]', () => {
    expect(computeRpmLedCount(2000, 2000, 8500, 12)).toBe(0);
    expect(computeRpmLedCount(8500, 2000, 8500, 12)).toBe(12);
    const mid = computeRpmLedCount(6712.5, 2000, 8500, 12);
    expect(mid).toBe(6);
  });

  it('formats lighting preset badges', () => {
    expect(formatLightingPreset('golden')).toBe('SUN: GOLDEN');
    expect(formatLightingPreset('daylight')).toBe('SUN: DAY');
    expect(formatLightingPreset('overcast')).toBe('SUN: OVERCAST');
    expect(formatLightingPreset(undefined)).toBe('SUN: --');
  });

  it('formats graphics quality badges', () => {
    expect(formatGraphicsQuality('high')).toBe('GFX: HIGH');
    expect(formatGraphicsQuality('medium')).toBe('GFX: MED');
    expect(formatGraphicsQuality('low')).toBe('GFX: LOW');
    expect(formatGraphicsQuality(undefined)).toBe('GFX: --');
  });

  it('formats live FPS readouts safely', () => {
    expect(formatFps(60)).toBe('60 FPS');
    expect(formatFps(59.6)).toBe('60 FPS');
    expect(formatFps(0)).toBe('0 FPS');
    expect(formatFps(undefined)).toBe('-- FPS');
    expect(formatFps(Number.NaN)).toBe('-- FPS');
    expect(formatFps(-10)).toBe('-- FPS');
  });

  it('computes wrapped track completion percentage', () => {
    expect(computeTrackProgressPercent(0, 1800)).toBe(0);
    expect(computeTrackProgressPercent(486, 1800)).toBe(27);
    expect(computeTrackProgressPercent(2286, 1800)).toBe(27);
    expect(computeTrackProgressPercent(100, 0)).toBe(0);
  });

  it('formats 3-digit KM/H speed safely', () => {
    expect(formatSpeedDigits(0)).toBe('000');
    expect(formatSpeedDigits(12.5)).toBe('045');
    expect(formatSpeedDigits(60)).toBe('216');
    expect(formatSpeedDigits(400)).toBe('999');
    expect(formatSpeedDigits(Number.NaN)).toBe('000');
  });

  it('computes normalized RPM fill ratio between idle and redline', () => {
    expect(computeRpmFillRatio(1600, 1600, 8500)).toBe(0);
    expect(computeRpmFillRatio(8500, 1600, 8500)).toBe(1);
    expect(computeRpmFillRatio(5050, 1600, 8500)).toBeCloseTo(0.5, 5);
    expect(computeRpmFillRatio(9500, 1600, 8500)).toBe(1);
  });

  it('computes live rank solo and against ghost', () => {
    const baseRace: RaceSessionState = {
      phase: 'running',
      countdownSeconds: 0,
      countdownLights: 0,
      currentLap: 1,
      totalLaps: 3,
      currentLapTimeMs: 12000,
      lastLapTimeMs: null,
      bestLapTimeMs: null,
      liveDeltaMs: null,
      lapTimesMs: [],
      currentSector: 1,
      sectorTimesMs: [null, null, null],
      lapValid: true,
      offTrackWarningActive: false,
      ghostSample: null,
    };
    expect(computeLiveRank(baseRace)).toEqual({ rank: 1, total: 1 });
    expect(
      computeLiveRank({
        ...baseRace,
        liveDeltaMs: -250,
        ghostSample: { timeS: 12, position: { x: 0, y: 0, z: 0 }, yaw: 0, steer: 0, speedMs: 40 },
      }),
    ).toEqual({ rank: 1, total: 2 });
    expect(
      computeLiveRank({
        ...baseRace,
        liveDeltaMs: 320,
        ghostSample: { timeS: 12, position: { x: 0, y: 0, z: 0 }, yaw: 0, steer: 0, speedMs: 40 },
      }),
    ).toEqual({ rank: 2, total: 2 });
  });
});

describe('keyboard rebinding & live InputManager', () => {
  it('detects conflicts and supports swap, overwrite, escape guard, and persistence', () => {
    const storage = createMemoryStorage();
    expect(loadKeyBindings(storage)).toEqual(DEFAULT_KEY_BINDINGS);
    expect(formatKeyCodeLabel('KeyR')).toBe('R');
    expect(formatKeyCodeLabel('Space')).toBe('SPACE');
    expect(formatKeyCodeLabel('ArrowUp')).toBe('↑');

    // Escape is reserved and cannot be bound
    const escRes = applyKeyRebind(DEFAULT_KEY_BINDINGS, 'throttle', 'Escape');
    expect(escRes.changed).toBe(false);
    expect(escRes.conflictAction).toBeNull();

    // Binding throttle to Space conflicts with handbrake
    expect(findKeyConflict(DEFAULT_KEY_BINDINGS, 'throttle', 'Space')).toBe('handbrake');
    const promptRes = applyKeyRebind(DEFAULT_KEY_BINDINGS, 'throttle', 'Space');
    expect(promptRes.changed).toBe(false);
    expect(promptRes.conflictAction).toBe('handbrake');

    // Swap exchanges Space <-> KeyW
    const swapRes = applyKeyRebind(DEFAULT_KEY_BINDINGS, 'throttle', 'Space', 'swap');
    expect(swapRes.changed).toBe(true);
    expect(swapRes.conflictAction).toBeNull();
    expect(swapRes.bindings.throttle).toBe('Space');
    expect(swapRes.bindings.handbrake).toBe('KeyW');

    // Overwrite assigns KeyC to throttle and unbinds toggleCamera
    const overwriteRes = applyKeyRebind(swapRes.bindings, 'throttle', 'KeyC', 'overwrite');
    expect(overwriteRes.changed).toBe(true);
    expect(overwriteRes.bindings.throttle).toBe('KeyC');
    expect(overwriteRes.bindings.toggleCamera).toBe('');

    saveKeyBindings(overwriteRes.bindings, storage);
    expect(storage.getItem(KEYBINDS_STORAGE_KEY)).toBeTruthy();
    const reloaded = loadKeyBindings(storage);
    expect(reloaded.throttle).toBe('KeyC');
    expect(reloaded.toggleCamera).toBe('');

    const reset = resetKeyBindings(storage);
    expect(reset).toEqual(DEFAULT_KEY_BINDINGS);
    expect(loadKeyBindings(storage)).toEqual(DEFAULT_KEY_BINDINGS);
  });

  it('applies live rebinds immediately in InputManager and respects secondary fallback overrides', () => {
    const storage = createMemoryStorage();
    const input = new InputManager(false, undefined, storage);
    const changes: string[] = [];
    input.onKeyBindingsChange((b) => changes.push(b.throttle));

    // Rebind throttle from KeyW to KeyI, and handbrake to ArrowUp (overriding ArrowUp throttle fallback)
    const next = {
      ...DEFAULT_KEY_BINDINGS,
      throttle: 'KeyI',
      handbrake: 'ArrowUp',
    };
    input.setKeyBindings(next, true);
    expect(changes).toEqual(['KeyI']);

    // Old KeyW no longer drives throttle; KeyI does; ArrowUp triggers handbrake instead of throttle
    input.handleKeyDown('KeyW');
    let polled = input.poll(0, 0.05);
    expect(polled.throttle).toBe(0);
    input.handleKeyUp('KeyW');

    input.handleKeyDown('KeyI');
    input.handleKeyDown('ArrowUp');
    polled = input.poll(0, 0.05);
    expect(polled.throttle).toBe(1);
    expect(polled.handbrake).toBe(1);
    input.handleKeyUp('KeyI');
    input.handleKeyUp('ArrowUp');

    // Suspending blocks gameplay keys while still allowing Escape -> togglePause
    input.setSuspended(true);
    input.handleKeyDown('KeyI');
    input.handleKeyDown('Escape');
    polled = input.poll(0, 0.05);
    expect(polled.throttle).toBe(0);
    expect(polled.togglePause).toBe(true);
  });
});

describe('hudLayout clamping & persistence', () => {
  it('clamps scale, opacity, safe-area insets, and top-cluster exclusion zone', () => {
    expect(clampGroupScale(0.2)).toBe(0.7);
    expect(clampGroupScale(2.5)).toBe(1.4);
    expect(clampGroupOpacity(0.1)).toBe(0.3);
    expect(clampGroupOpacity(1.8)).toBe(1);

    const metrics = {
      viewportWidth: 844,
      viewportHeight: 390,
      safeArea: { top: 0, right: 34, bottom: 21, left: 34 },
      topExclusionPx: 88,
    };
    const groupSize = { width: 80, height: 100 };

    // Dragging into top-left corner must stay inside left safe-area + below topExclusionPx
    const topLeftClamped = clampGroupPositionPct(0, 0, 1.2, groupSize, metrics);
    const leftEdgePx = (topLeftClamped.xPct * 0.01 * metrics.viewportWidth) - (groupSize.width * 1.2) / 2;
    const topEdgePx = (topLeftClamped.yPct * 0.01 * metrics.viewportHeight) - (groupSize.height * 1.2) / 2;
    expect(leftEdgePx).toBeGreaterThanOrEqual(metrics.safeArea.left + 8 - 0.5);
    expect(topEdgePx).toBeGreaterThanOrEqual(metrics.topExclusionPx - 0.5);

    // Dragging into bottom-right corner must stay inside right/bottom safe-area
    const bottomRightClamped = clampGroupPositionPct(100, 100, 1.2, groupSize, metrics);
    const rightEdgePx = (bottomRightClamped.xPct * 0.01 * metrics.viewportWidth) + (groupSize.width * 1.2) / 2;
    const bottomEdgePx = (bottomRightClamped.yPct * 0.01 * metrics.viewportHeight) + (groupSize.height * 1.2) / 2;
    expect(rightEdgePx).toBeLessThanOrEqual(metrics.viewportWidth - metrics.safeArea.right - 8 + 0.5);
    expect(bottomEdgePx).toBeLessThanOrEqual(metrics.viewportHeight - metrics.safeArea.bottom - 8 + 0.5);
  });

  it('persists, sanitizes, and resets all 5 control groups in StorageAdapter', () => {
    const storage = createMemoryStorage();
    expect(hasSavedHudLayout(storage)).toBe(false);
    expect(loadHudLayout(storage)).toEqual(DEFAULT_HUD_LAYOUT);

    const custom = {
      ...DEFAULT_HUD_LAYOUT,
      gasPedal: { xPct: 88, yPct: 76, scale: 1.25, opacity: 0.65 },
      actionStack: { xPct: 92, yPct: 45, scale: 0.85, opacity: 0.8 },
    };
    saveHudLayout(custom, storage);
    expect(hasSavedHudLayout(storage)).toBe(true);
    expect(storage.getItem(HUD_LAYOUT_STORAGE_KEY)).toBeTruthy();

    const loaded = loadHudLayout(storage);
    for (const id of HUD_CONTROL_GROUP_IDS) {
      expect(loaded[id]).toBeDefined();
    }
    expect(loaded.gasPedal).toEqual({ xPct: 88, yPct: 76, scale: 1.25, opacity: 0.65 });
    expect(loaded.actionStack).toEqual({ xPct: 92, yPct: 45, scale: 0.85, opacity: 0.8 });

    const sanitized = sanitizeHudLayout({
      gasPedal: { xPct: 140, yPct: -20, scale: 3.0, opacity: 0.05 },
    });
    expect(sanitized.gasPedal).toEqual({ xPct: 100, yPct: 0, scale: 1.4, opacity: 0.3 });

    const reset = resetHudLayout(storage);
    expect(hasSavedHudLayout(storage)).toBe(false);
    expect(reset).toEqual(DEFAULT_HUD_LAYOUT);
  });
});
