import { clamp, type StorageAdapter } from '../contracts/index';

export const HUD_LAYOUT_STORAGE_KEY = 'circuit-racer:hud-layout:v1';

export type HudControlGroupId =
  | 'steerPad'
  | 'gasPedal'
  | 'brakePedal'
  | 'driftBtn'
  | 'actionStack';

export const HUD_CONTROL_GROUP_IDS: readonly HudControlGroupId[] = [
  'steerPad',
  'gasPedal',
  'brakePedal',
  'driftBtn',
  'actionStack',
];

export interface HudGroupLayout {
  xPct: number;
  yPct: number;
  scale: number;
  opacity: number;
}

export type HudLayoutConfig = Record<HudControlGroupId, HudGroupLayout>;

export interface SafeAreaInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface ViewportLayoutMetrics {
  viewportWidth: number;
  viewportHeight: number;
  safeArea: SafeAreaInsets;
  topExclusionPx: number;
}

export interface GroupSizePx {
  width: number;
  height: number;
}

export interface HudGroupMeta {
  id: HudControlGroupId;
  labelZh: string;
  labelEn: string;
}

export const HUD_SCALE_MIN = 0.7;
export const HUD_SCALE_MAX = 1.4;
export const HUD_OPACITY_MIN = 0.3;
export const HUD_OPACITY_MAX = 1.0;
export const DEFAULT_TOP_EXCLUSION_PX = 96;
export const LAYOUT_EDGE_PADDING_PX = 8;

export const HUD_GROUP_META: Record<HudControlGroupId, HudGroupMeta> = {
  steerPad: { id: 'steerPad', labelZh: '方向控制盤', labelEn: 'Steering Pad' },
  gasPedal: { id: 'gasPedal', labelZh: '油門踏板', labelEn: 'Gas Pedal' },
  brakePedal: { id: 'brakePedal', labelZh: '煞車踏板', labelEn: 'Brake Pedal' },
  driftBtn: { id: 'driftBtn', labelZh: '手煞車 / 甩尾', labelEn: 'Drift / Handbrake' },
  actionStack: { id: 'actionStack', labelZh: '右側功能鍵列', labelEn: 'Action Stack' },
};

export const DEFAULT_HUD_LAYOUT: Readonly<HudLayoutConfig> = {
  steerPad: { xPct: 10, yPct: 86, scale: 1, opacity: 1 },
  gasPedal: { xPct: 94, yPct: 85, scale: 1, opacity: 1 },
  brakePedal: { xPct: 84, yPct: 88, scale: 1, opacity: 1 },
  driftBtn: { xPct: 76, yPct: 75, scale: 1, opacity: 1 },
  actionStack: { xPct: 95, yPct: 52, scale: 1, opacity: 1 },
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function getBrowserStorage(): StorageAdapter | undefined {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore storage access errors
  }
  return undefined;
}

export function clampGroupScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return round2(clamp(scale, HUD_SCALE_MIN, HUD_SCALE_MAX));
}

export function clampGroupOpacity(opacity: number): number {
  if (!Number.isFinite(opacity)) return 1;
  return round2(clamp(opacity, HUD_OPACITY_MIN, HUD_OPACITY_MAX));
}

export function cloneHudLayout(layout: Readonly<HudLayoutConfig>): HudLayoutConfig {
  return {
    steerPad: { ...layout.steerPad },
    gasPedal: { ...layout.gasPedal },
    brakePedal: { ...layout.brakePedal },
    driftBtn: { ...layout.driftBtn },
    actionStack: { ...layout.actionStack },
  };
}

/**
 * Clamp a control group's center percentage coordinates strictly inside safe-area
 * viewport bounds and below the top-center instrument cluster exclusion zone.
 */
export function clampGroupPositionPct(
  xPct: number,
  yPct: number,
  scale: number,
  groupSize: GroupSizePx,
  metrics: ViewportLayoutMetrics,
): { xPct: number; yPct: number } {
  const vw = Math.max(1, metrics.viewportWidth);
  const vh = Math.max(1, metrics.viewportHeight);
  const s = clampGroupScale(scale);

  const halfW = Math.max(0, groupSize.width * s * 0.5);
  const halfH = Math.max(0, groupSize.height * s * 0.5);

  const minX = metrics.safeArea.left + LAYOUT_EDGE_PADDING_PX + halfW;
  const maxX = vw - metrics.safeArea.right - LAYOUT_EDGE_PADDING_PX - halfW;
  const topFloor = Math.max(
    metrics.safeArea.top + LAYOUT_EDGE_PADDING_PX,
    metrics.topExclusionPx,
  );
  const minY = topFloor + halfH;
  const maxY = vh - metrics.safeArea.bottom - LAYOUT_EDGE_PADDING_PX - halfH;

  const rawX = (Number.isFinite(xPct) ? xPct : 50) * 0.01 * vw;
  const rawY = (Number.isFinite(yPct) ? yPct : 50) * 0.01 * vh;

  const clampedX = minX <= maxX ? clamp(rawX, minX, maxX) : (minX + maxX) * 0.5;
  const clampedY =
    minY <= maxY
      ? clamp(rawY, minY, maxY)
      : clamp(topFloor + halfH, metrics.safeArea.top + halfH, Math.max(metrics.safeArea.top + halfH, vh - metrics.safeArea.bottom - halfH));

  return {
    xPct: round2(clamp((clampedX / vw) * 100, 0, 100)),
    yPct: round2(clamp((clampedY / vh) * 100, 0, 100)),
  };
}

export function clampHudGroupLayout(
  group: Readonly<HudGroupLayout>,
  groupSize?: GroupSizePx,
  metrics?: ViewportLayoutMetrics,
): HudGroupLayout {
  const scale = clampGroupScale(group.scale);
  const opacity = clampGroupOpacity(group.opacity);

  if (groupSize && metrics) {
    const pos = clampGroupPositionPct(group.xPct, group.yPct, scale, groupSize, metrics);
    return {
      xPct: pos.xPct,
      yPct: pos.yPct,
      scale,
      opacity,
    };
  }

  return {
    xPct: round2(clamp(Number.isFinite(group.xPct) ? group.xPct : 50, 0, 100)),
    yPct: round2(clamp(Number.isFinite(group.yPct) ? group.yPct : 50, 0, 100)),
    scale,
    opacity,
  };
}

export function sanitizeHudLayout(raw: unknown): HudLayoutConfig {
  const result = cloneHudLayout(DEFAULT_HUD_LAYOUT);
  if (!raw || typeof raw !== 'object') {
    return result;
  }

  const record = raw as Record<string, unknown>;
  const source =
    record.groups && typeof record.groups === 'object'
      ? (record.groups as Record<string, unknown>)
      : record;

  for (const id of HUD_CONTROL_GROUP_IDS) {
    const entry = source[id];
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Partial<HudGroupLayout>;
    result[id] = clampHudGroupLayout({
      xPct: typeof item.xPct === 'number' ? item.xPct : result[id].xPct,
      yPct: typeof item.yPct === 'number' ? item.yPct : result[id].yPct,
      scale: typeof item.scale === 'number' ? item.scale : result[id].scale,
      opacity: typeof item.opacity === 'number' ? item.opacity : result[id].opacity,
    });
  }

  return result;
}

export function hasSavedHudLayout(
  storage: StorageAdapter | undefined = getBrowserStorage(),
): boolean {
  if (!storage) return false;
  try {
    return Boolean(storage.getItem(HUD_LAYOUT_STORAGE_KEY));
  } catch {
    return false;
  }
}

export function loadHudLayout(
  storage: StorageAdapter | undefined = getBrowserStorage(),
): HudLayoutConfig {
  if (!storage) return cloneHudLayout(DEFAULT_HUD_LAYOUT);
  try {
    const raw = storage.getItem(HUD_LAYOUT_STORAGE_KEY);
    if (!raw) return cloneHudLayout(DEFAULT_HUD_LAYOUT);
    return sanitizeHudLayout(JSON.parse(raw));
  } catch {
    return cloneHudLayout(DEFAULT_HUD_LAYOUT);
  }
}

export function saveHudLayout(
  layout: Readonly<HudLayoutConfig>,
  storage: StorageAdapter | undefined = getBrowserStorage(),
): void {
  if (!storage) return;
  try {
    const sanitized = sanitizeHudLayout(layout);
    storage.setItem(
      HUD_LAYOUT_STORAGE_KEY,
      JSON.stringify({ version: 1, groups: sanitized }),
    );
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}

export function resetHudLayout(
  storage: StorageAdapter | undefined = getBrowserStorage(),
): HudLayoutConfig {
  if (storage) {
    try {
      storage.removeItem(HUD_LAYOUT_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  }
  return cloneHudLayout(DEFAULT_HUD_LAYOUT);
}

export function readSafeAreaInsets(): SafeAreaInsets {
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') {
    return { top: 0, right: 0, bottom: 0, left: 0 };
  }
  const style = getComputedStyle(document.documentElement);
  const parseInset = (prop: string): number => {
    const v = parseFloat(style.getPropertyValue(prop));
    return Number.isFinite(v) && v > 0 ? v : 0;
  };
  return {
    top: parseInset('--hud-safe-top'),
    right: parseInset('--hud-safe-right'),
    bottom: parseInset('--hud-safe-bottom'),
    left: parseInset('--hud-safe-left'),
  };
}

export function measureViewportLayoutMetrics(hudRoot?: HTMLElement | null): ViewportLayoutMetrics {
  const vw =
    typeof window !== 'undefined'
      ? (window.visualViewport?.width ?? window.innerWidth)
      : 1280;
  const vh =
    typeof window !== 'undefined'
      ? (window.visualViewport?.height ?? window.innerHeight)
      : 720;
  const rawSafe = readSafeAreaInsets();
  const safeArea: SafeAreaInsets = {
    top: Math.max(12, rawSafe.top + 8),
    right: Math.max(20, rawSafe.right + 12),
    bottom: Math.max(26, rawSafe.bottom + 18),
    left: Math.max(20, rawSafe.left + 12),
  };

  let topExclusionPx = safeArea.top + DEFAULT_TOP_EXCLUSION_PX;
  const topCluster = hudRoot?.querySelector('.hud-top-center') as HTMLElement | null;
  if (topCluster) {
    const rpmBar = topCluster.querySelector('.hud-rpm-subbar') as HTMLElement | null;
    const targetRect = (rpmBar ?? topCluster).getBoundingClientRect();
    if (targetRect.height > 0 && targetRect.bottom > 0) {
      topExclusionPx = Math.max(safeArea.top + LAYOUT_EDGE_PADDING_PX, Math.ceil(targetRect.bottom) + 8);
    }
  }

  return {
    viewportWidth: vw,
    viewportHeight: vh,
    safeArea,
    topExclusionPx,
  };
}

export function measureElementBaseSize(el: HTMLElement): GroupSizePx {
  const w = el.offsetWidth || el.getBoundingClientRect().width || 64;
  const h = el.offsetHeight || el.getBoundingClientRect().height || 64;
  return { width: w, height: h };
}

export function measureElementCenterPct(
  el: HTMLElement,
  metrics: ViewportLayoutMetrics,
): { xPct: number; yPct: number } {
  const rect = el.getBoundingClientRect();
  const vw = Math.max(1, metrics.viewportWidth);
  const vh = Math.max(1, metrics.viewportHeight);
  const cx = rect.left + rect.width * 0.5;
  const cy = rect.top + rect.height * 0.5;
  return {
    xPct: round2(clamp((cx / vw) * 100, 0, 100)),
    yPct: round2(clamp((cy / vh) * 100, 0, 100)),
  };
}

export function applyGroupLayoutToElement(
  el: HTMLElement,
  item: Readonly<HudGroupLayout>,
  groupSize: GroupSizePx,
  metrics: ViewportLayoutMetrics,
): HudGroupLayout {
  const clamped = clampHudGroupLayout(item, groupSize, metrics);
  el.classList.add('hud-custom-positioned');
  el.style.left = `${clamped.xPct}%`;
  el.style.top = `${clamped.yPct}%`;
  el.style.right = 'auto';
  el.style.bottom = 'auto';
  el.style.transform = `translate(-50%, -50%) scale(${clamped.scale})`;
  el.style.opacity = String(clamped.opacity);
  return clamped;
}

export function clearGroupLayoutFromElement(el: HTMLElement): void {
  el.classList.remove('hud-custom-positioned');
  el.style.left = '';
  el.style.top = '';
  el.style.right = '';
  el.style.bottom = '';
  el.style.transform = '';
  el.style.opacity = '';
}
