import type { StorageAdapter } from '../contracts/index';

export const KEYBINDS_STORAGE_KEY = 'circuit-racer:keybinds:v1';

export type RebindableAction =
  | 'throttle'
  | 'brake'
  | 'steerLeft'
  | 'steerRight'
  | 'handbrake'
  | 'shiftUp'
  | 'shiftDown'
  | 'reset'
  | 'toggleCamera'
  | 'toggleHud';

export type KeyBindings = Record<RebindableAction, string>;

export type ConflictResolution = 'swap' | 'overwrite';

export interface KeyBindActionMeta {
  action: RebindableAction;
  labelZh: string;
  labelEn: string;
  defaultCode: string;
}

export interface RebindResult {
  bindings: KeyBindings;
  conflictAction: RebindableAction | null;
  changed: boolean;
}

export interface ResolvedActionCodes {
  actionCodes: Record<RebindableAction, readonly string[]>;
  assignedPrimaryCodes: ReadonlySet<string>;
}

export const REBINDABLE_ACTIONS: readonly RebindableAction[] = [
  'throttle',
  'brake',
  'steerLeft',
  'steerRight',
  'handbrake',
  'shiftUp',
  'shiftDown',
  'reset',
  'toggleCamera',
  'toggleHud',
];

export const DEFAULT_KEY_BINDINGS: Readonly<KeyBindings> = {
  throttle: 'KeyW',
  brake: 'KeyS',
  steerLeft: 'KeyA',
  steerRight: 'KeyD',
  handbrake: 'Space',
  shiftUp: 'KeyE',
  shiftDown: 'KeyQ',
  reset: 'KeyR',
  toggleCamera: 'KeyC',
  toggleHud: 'KeyH',
};

export const KEYBIND_ACTION_META: readonly KeyBindActionMeta[] = [
  { action: 'throttle', labelZh: '油門', labelEn: 'Throttle', defaultCode: 'KeyW' },
  { action: 'brake', labelZh: '煞車 / 倒車', labelEn: 'Brake / Reverse', defaultCode: 'KeyS' },
  { action: 'steerLeft', labelZh: '左轉', labelEn: 'Steer Left', defaultCode: 'KeyA' },
  { action: 'steerRight', labelZh: '右轉', labelEn: 'Steer Right', defaultCode: 'KeyD' },
  { action: 'handbrake', labelZh: '手煞車 / 甩尾', labelEn: 'Handbrake / Drift', defaultCode: 'Space' },
  { action: 'shiftUp', labelZh: '升檔', labelEn: 'Shift Up', defaultCode: 'KeyE' },
  { action: 'shiftDown', labelZh: '降檔', labelEn: 'Shift Down', defaultCode: 'KeyQ' },
  { action: 'reset', labelZh: '賽道復位', labelEn: 'Recover to Track', defaultCode: 'KeyR' },
  { action: 'toggleCamera', labelZh: '切換視角', labelEn: 'Camera View', defaultCode: 'KeyC' },
  { action: 'toggleHud', labelZh: '隱藏介面', labelEn: 'Toggle HUD', defaultCode: 'KeyH' },
];

const SECONDARY_FALLBACK_CODES: Partial<Record<RebindableAction, readonly string[]>> = {
  throttle: ['ArrowUp'],
  brake: ['ArrowDown'],
  steerLeft: ['ArrowLeft'],
  steerRight: ['ArrowRight'],
  shiftUp: ['ShiftLeft', 'ShiftRight'],
  shiftDown: ['ControlLeft', 'ControlRight'],
};

const SPECIAL_KEY_LABELS: Record<string, string> = {
  '': '--',
  Space: 'SPACE',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  ShiftLeft: 'L-SHIFT',
  ShiftRight: 'R-SHIFT',
  ControlLeft: 'L-CTRL',
  ControlRight: 'R-CTRL',
  AltLeft: 'L-ALT',
  AltRight: 'R-ALT',
  Enter: 'ENTER',
  NumpadEnter: 'NUM-ENT',
  Tab: 'TAB',
  Backspace: 'BKSP',
  CapsLock: 'CAPS',
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
};

function getBrowserStorage(): StorageAdapter | undefined {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore restricted storage access
  }
  return undefined;
}

export function isReservedKeyCode(code: string): boolean {
  return code === 'Escape' || code === 'OSLeft' || code === 'OSRight' || code === 'MetaLeft' || code === 'MetaRight';
}

export function formatKeyCodeLabel(code: string): string {
  if (!code) return '--';
  if (SPECIAL_KEY_LABELS[code]) return SPECIAL_KEY_LABELS[code];
  if (code.startsWith('Key') && code.length === 4) {
    return code.slice(3).toUpperCase();
  }
  if (code.startsWith('Digit') && code.length === 6) {
    return code.slice(5);
  }
  if (code.startsWith('Numpad')) {
    return `NUM-${code.slice(6).toUpperCase()}`;
  }
  return code.toUpperCase();
}

export function cloneKeyBindings(bindings: Readonly<KeyBindings>): KeyBindings {
  return { ...bindings };
}

export function sanitizeKeyBindings(raw: unknown): KeyBindings {
  const result = cloneKeyBindings(DEFAULT_KEY_BINDINGS);
  if (!raw || typeof raw !== 'object') {
    return result;
  }

  const record = raw as Record<string, unknown>;
  const seen = new Set<string>();

  for (const action of REBINDABLE_ACTIONS) {
    const candidate = record[action];
    if (typeof candidate === 'string') {
      if (candidate === '') {
        result[action] = '';
      } else if (!isReservedKeyCode(candidate) && !seen.has(candidate)) {
        result[action] = candidate;
        seen.add(candidate);
      }
    } else if (!seen.has(result[action])) {
      seen.add(result[action]);
    }
  }

  // Ensure default entries that weren't overridden don't collide with explicit overrides
  const used = new Set<string>();
  for (const action of REBINDABLE_ACTIONS) {
    const code = result[action];
    if (!code) continue;
    if (used.has(code)) {
      result[action] = '';
    } else {
      used.add(code);
    }
  }

  return result;
}

export function loadKeyBindings(storage: StorageAdapter | undefined = getBrowserStorage()): KeyBindings {
  if (!storage) return cloneKeyBindings(DEFAULT_KEY_BINDINGS);
  try {
    const raw = storage.getItem(KEYBINDS_STORAGE_KEY);
    if (!raw) return cloneKeyBindings(DEFAULT_KEY_BINDINGS);
    return sanitizeKeyBindings(JSON.parse(raw));
  } catch {
    return cloneKeyBindings(DEFAULT_KEY_BINDINGS);
  }
}

export function saveKeyBindings(
  bindings: Readonly<KeyBindings>,
  storage: StorageAdapter | undefined = getBrowserStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(KEYBINDS_STORAGE_KEY, JSON.stringify(sanitizeKeyBindings(bindings)));
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}

export function resetKeyBindings(storage: StorageAdapter | undefined = getBrowserStorage()): KeyBindings {
  const defaults = cloneKeyBindings(DEFAULT_KEY_BINDINGS);
  saveKeyBindings(defaults, storage);
  return defaults;
}

export function findKeyConflict(
  bindings: Readonly<KeyBindings>,
  targetAction: RebindableAction,
  newCode: string,
): RebindableAction | null {
  if (!newCode) return null;
  for (const action of REBINDABLE_ACTIONS) {
    if (action !== targetAction && bindings[action] === newCode) {
      return action;
    }
  }
  return null;
}

export function applyKeyRebind(
  bindings: Readonly<KeyBindings>,
  targetAction: RebindableAction,
  newCode: string,
  resolution?: ConflictResolution,
): RebindResult {
  if (!newCode || isReservedKeyCode(newCode)) {
    return { bindings: cloneKeyBindings(bindings), conflictAction: null, changed: false };
  }

  if (bindings[targetAction] === newCode) {
    return { bindings: cloneKeyBindings(bindings), conflictAction: null, changed: false };
  }

  const conflictAction = findKeyConflict(bindings, targetAction, newCode);
  if (conflictAction !== null && !resolution) {
    return { bindings: cloneKeyBindings(bindings), conflictAction, changed: false };
  }

  const next = cloneKeyBindings(bindings);
  if (conflictAction !== null) {
    if (resolution === 'swap') {
      next[conflictAction] = bindings[targetAction];
    } else {
      next[conflictAction] = '';
    }
  }
  next[targetAction] = newCode;

  return { bindings: next, conflictAction: null, changed: true };
}

export function resolveActionCodes(bindings: Readonly<KeyBindings>): ResolvedActionCodes {
  const assignedPrimaryCodes = new Set<string>();
  for (const action of REBINDABLE_ACTIONS) {
    const code = bindings[action];
    if (code) assignedPrimaryCodes.add(code);
  }

  const actionCodes = {} as Record<RebindableAction, readonly string[]>;
  for (const action of REBINDABLE_ACTIONS) {
    const codes: string[] = [];
    const primary = bindings[action];
    if (primary) {
      codes.push(primary);
    }
    const fallbacks = SECONDARY_FALLBACK_CODES[action];
    if (fallbacks) {
      for (const fb of fallbacks) {
        if (!assignedPrimaryCodes.has(fb) && !codes.includes(fb)) {
          codes.push(fb);
        }
      }
    }
    actionCodes[action] = codes;
  }

  return { actionCodes, assignedPrimaryCodes };
}
