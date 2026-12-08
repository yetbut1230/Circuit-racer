import {
  DEFAULT_HUD_LAYOUT,
  HUD_CONTROL_GROUP_IDS,
  HUD_GROUP_META,
  HUD_OPACITY_MAX,
  HUD_OPACITY_MIN,
  HUD_SCALE_MAX,
  HUD_SCALE_MIN,
  applyGroupLayoutToElement,
  clampGroupOpacity,
  clampGroupPositionPct,
  clampGroupScale,
  clampHudGroupLayout,
  cloneHudLayout,
  hasSavedHudLayout,
  loadHudLayout,
  measureElementBaseSize,
  measureElementCenterPct,
  measureViewportLayoutMetrics,
  resetHudLayout,
  saveHudLayout,
  type GroupSizePx,
  type HudControlGroupId,
  type HudLayoutConfig,
  type ViewportLayoutMetrics,
} from './hudLayout';

export interface HudLayoutEditorOptions {
  container: HTMLElement;
  hudRoot: HTMLElement;
  getGroupElements: () => Record<HudControlGroupId, HTMLElement>;
  onBeforeEnter: () => void;
  onAfterExit: () => void;
  onLayoutApplied: (layout: HudLayoutConfig | null) => void;
  onCloseToSettings: () => void;
}

interface ActiveDragState {
  id: HudControlGroupId;
  pointerId: number;
  startClientX: number;
  startClientY: number;
  startCenterPxX: number;
  startCenterPxY: number;
}

export class HudLayoutEditor {
  private readonly overlay: HTMLDivElement;
  private readonly exclusionZoneEl: HTMLDivElement;
  private readonly toolbarEl: HTMLDivElement;
  private readonly selectedTitleEl: HTMLSpanElement;
  private readonly coordsEl: HTMLSpanElement;
  private readonly scaleSlider: HTMLInputElement;
  private readonly scaleValueEl: HTMLSpanElement;
  private readonly opacitySlider: HTMLInputElement;
  private readonly opacityValueEl: HTMLSpanElement;
  private readonly saveBtn: HTMLButtonElement;
  private readonly cancelBtn: HTMLButtonElement;
  private readonly resetBtn: HTMLButtonElement;

  private readonly proxies = new Map<HudControlGroupId, HTMLDivElement>();
  private readonly groupSizes = new Map<HudControlGroupId, GroupSizePx>();

  private open = false;
  private selectedId: HudControlGroupId = 'gasPedal';
  private workingLayout: HudLayoutConfig = cloneHudLayout(DEFAULT_HUD_LAYOUT);
  private previousLayout: HudLayoutConfig | null = null;
  private resetToDefaultPending = false;
  private activeDrag: ActiveDragState | null = null;
  private metrics: ViewportLayoutMetrics = {
    viewportWidth: 1280,
    viewportHeight: 720,
    safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
    topExclusionPx: 96,
  };

  private readonly cleanupListeners: Array<() => void> = [];

  private readonly onResize = (): void => {
    if (!this.open) return;
    this.refreshMetricsAndApply();
  };

  private readonly onKeyDownCapture = (e: KeyboardEvent): void => {
    if (!this.open) return;
    if (e.code === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.cancel();
    }
  };

  constructor(private readonly options: HudLayoutEditorOptions) {
    this.overlay = document.createElement('div');
    this.overlay.className = 'hud-layout-editor';
    this.overlay.style.display = 'none';

    this.exclusionZoneEl = document.createElement('div');
    this.exclusionZoneEl.className = 'hud-layout-exclusion-zone';
    this.exclusionZoneEl.innerHTML =
      '<span class="hud-layout-exclusion-label">TOP TELEMETRY SAFE ZONE</span>';
    this.overlay.appendChild(this.exclusionZoneEl);

    // Floating compact inspector & action bar
    this.toolbarEl = document.createElement('div');
    this.toolbarEl.className = 'hud-layout-toolbar';
    this.toolbarEl.innerHTML = `
      <div class="hud-layout-toolbar-head">
        <span class="hud-layout-selected" data-selected-title>油門踏板</span>
        <span class="hud-layout-coords" data-coords>X 94% · Y 85%</span>
      </div>
      <div class="hud-layout-sliders">
        <label class="hud-layout-slider-row">
          <span class="hud-layout-slider-label">縮放大小</span>
          <input type="range" class="hud-layout-range" data-scale min="${Math.round(HUD_SCALE_MIN * 100)}" max="${Math.round(HUD_SCALE_MAX * 100)}" step="1" value="100" />
          <span class="hud-layout-slider-val" data-scale-val>100%</span>
        </label>
        <label class="hud-layout-slider-row">
          <span class="hud-layout-slider-label">透明度</span>
          <input type="range" class="hud-layout-range" data-opacity min="${Math.round(HUD_OPACITY_MIN * 100)}" max="${Math.round(HUD_OPACITY_MAX * 100)}" step="1" value="100" />
          <span class="hud-layout-slider-val" data-opacity-val>100%</span>
        </label>
      </div>
      <div class="hud-layout-actions">
        <button type="button" class="hud-layout-btn is-save" data-save>儲存並返回</button>
        <button type="button" class="hud-layout-btn" data-reset>恢復預設佈局</button>
        <button type="button" class="hud-layout-btn" data-cancel>取消</button>
      </div>
    `;

    this.selectedTitleEl = this.toolbarEl.querySelector('[data-selected-title]') as HTMLSpanElement;
    this.coordsEl = this.toolbarEl.querySelector('[data-coords]') as HTMLSpanElement;
    this.scaleSlider = this.toolbarEl.querySelector('[data-scale]') as HTMLInputElement;
    this.scaleValueEl = this.toolbarEl.querySelector('[data-scale-val]') as HTMLSpanElement;
    this.opacitySlider = this.toolbarEl.querySelector('[data-opacity]') as HTMLInputElement;
    this.opacityValueEl = this.toolbarEl.querySelector('[data-opacity-val]') as HTMLSpanElement;
    this.saveBtn = this.toolbarEl.querySelector('[data-save]') as HTMLButtonElement;
    this.resetBtn = this.toolbarEl.querySelector('[data-reset]') as HTMLButtonElement;
    this.cancelBtn = this.toolbarEl.querySelector('[data-cancel]') as HTMLButtonElement;

    // Create 5 draggable handle proxies
    for (const id of HUD_CONTROL_GROUP_IDS) {
      const proxy = document.createElement('div');
      proxy.className = 'hud-layout-proxy';
      proxy.dataset.group = id;
      proxy.setAttribute('role', 'button');
      proxy.setAttribute('tabindex', '0');
      proxy.setAttribute('aria-label', `Drag ${HUD_GROUP_META[id].labelEn}`);
      proxy.innerHTML = `<span class="hud-layout-proxy-tag">${HUD_GROUP_META[id].labelZh}</span>`;

      const onDown = (e: PointerEvent): void => {
        e.preventDefault();
        e.stopPropagation();
        this.selectGroup(id);
        this.activeDrag = {
          id,
          pointerId: e.pointerId,
          startClientX: e.clientX,
          startClientY: e.clientY,
          startCenterPxX: this.workingLayout[id].xPct * 0.01 * this.metrics.viewportWidth,
          startCenterPxY: this.workingLayout[id].yPct * 0.01 * this.metrics.viewportHeight,
        };
        proxy.setPointerCapture?.(e.pointerId);
        proxy.classList.add('is-dragging');
      };

      const onMove = (e: PointerEvent): void => {
        if (!this.activeDrag || this.activeDrag.id !== id || this.activeDrag.pointerId !== e.pointerId) {
          return;
        }
        e.preventDefault();
        const dx = e.clientX - this.activeDrag.startClientX;
        const dy = e.clientY - this.activeDrag.startClientY;
        const nextXPct = ((this.activeDrag.startCenterPxX + dx) / Math.max(1, this.metrics.viewportWidth)) * 100;
        const nextYPct = ((this.activeDrag.startCenterPxY + dy) / Math.max(1, this.metrics.viewportHeight)) * 100;
        const size = this.groupSizes.get(id) ?? { width: 80, height: 80 };
        const clampedPos = clampGroupPositionPct(
          nextXPct,
          nextYPct,
          this.workingLayout[id].scale,
          size,
          this.metrics,
        );
        this.workingLayout[id] = {
          ...this.workingLayout[id],
          xPct: clampedPos.xPct,
          yPct: clampedPos.yPct,
        };
        this.resetToDefaultPending = false;
        this.applyGroup(id);
        this.syncToolbar();
      };

      const onUp = (e: PointerEvent): void => {
        if (!this.activeDrag || this.activeDrag.id !== id || this.activeDrag.pointerId !== e.pointerId) {
          return;
        }
        e.preventDefault();
        this.activeDrag = null;
        proxy.classList.remove('is-dragging');
      };

      proxy.addEventListener('pointerdown', onDown);
      proxy.addEventListener('pointermove', onMove);
      proxy.addEventListener('pointerup', onUp);
      proxy.addEventListener('pointercancel', onUp);
      this.cleanupListeners.push(() => {
        proxy.removeEventListener('pointerdown', onDown);
        proxy.removeEventListener('pointermove', onMove);
        proxy.removeEventListener('pointerup', onUp);
        proxy.removeEventListener('pointercancel', onUp);
      });

      this.proxies.set(id, proxy);
      this.overlay.appendChild(proxy);
    }

    this.overlay.appendChild(this.toolbarEl);

    const onScaleInput = (): void => {
      const id = this.selectedId;
      const scale = clampGroupScale(Number(this.scaleSlider.value) / 100);
      const size = this.groupSizes.get(id) ?? { width: 80, height: 80 };
      this.workingLayout[id] = clampHudGroupLayout(
        { ...this.workingLayout[id], scale },
        size,
        this.metrics,
      );
      this.resetToDefaultPending = false;
      this.applyGroup(id);
      this.syncToolbar();
    };

    const onOpacityInput = (): void => {
      const id = this.selectedId;
      const opacity = clampGroupOpacity(Number(this.opacitySlider.value) / 100);
      this.workingLayout[id] = {
        ...this.workingLayout[id],
        opacity,
      };
      this.resetToDefaultPending = false;
      this.applyGroup(id);
      this.syncToolbar();
    };

    this.scaleSlider.addEventListener('input', onScaleInput);
    this.opacitySlider.addEventListener('input', onOpacityInput);
    this.saveBtn.addEventListener('click', () => this.saveAndReturn());
    this.resetBtn.addEventListener('click', () => this.resetDefaults());
    this.cancelBtn.addEventListener('click', () => this.cancel());

    this.cleanupListeners.push(() => {
      this.scaleSlider.removeEventListener('input', onScaleInput);
      this.opacitySlider.removeEventListener('input', onOpacityInput);
    });

    if (typeof window !== 'undefined') {
      window.addEventListener('resize', this.onResize);
      window.addEventListener('orientationchange', this.onResize);
      window.addEventListener('keydown', this.onKeyDownCapture, true);
      this.cleanupListeners.push(() => {
        window.removeEventListener('resize', this.onResize);
        window.removeEventListener('orientationchange', this.onResize);
        window.removeEventListener('keydown', this.onKeyDownCapture, true);
      });
    }

    options.container.appendChild(this.overlay);
  }

  public isOpen(): boolean {
    return this.open;
  }

  public openEditor(): void {
    if (this.open) return;
    this.open = true;
    this.activeDrag = null;
    this.options.onBeforeEnter();

    if (typeof document !== 'undefined') {
      document.body.classList.add('hud-layout-editing');
    }

    const hadCustom = hasSavedHudLayout();
    this.previousLayout = hadCustom ? loadHudLayout() : null;
    this.resetToDefaultPending = false;
    this.metrics = measureViewportLayoutMetrics(this.options.hudRoot);

    const els = this.options.getGroupElements();
    for (const id of HUD_CONTROL_GROUP_IDS) {
      this.groupSizes.set(id, measureElementBaseSize(els[id]));
    }

    if (this.previousLayout) {
      this.workingLayout = cloneHudLayout(this.previousLayout);
    } else {
      // Seed working coordinates from current on-screen CSS default centers
      const seeded = cloneHudLayout(DEFAULT_HUD_LAYOUT);
      for (const id of HUD_CONTROL_GROUP_IDS) {
        const pos = measureElementCenterPct(els[id], this.metrics);
        const size = this.groupSizes.get(id) ?? { width: 80, height: 80 };
        seeded[id] = clampHudGroupLayout(
          { xPct: pos.xPct, yPct: pos.yPct, scale: 1, opacity: 1 },
          size,
          this.metrics,
        );
      }
      this.workingLayout = seeded;
    }

    this.overlay.style.display = 'block';
    this.refreshMetricsAndApply();
    this.selectGroup(this.selectedId);
  }

  private refreshMetricsAndApply(): void {
    this.metrics = measureViewportLayoutMetrics(this.options.hudRoot);
    this.exclusionZoneEl.style.height = `${this.metrics.topExclusionPx}px`;
    this.toolbarEl.style.top = `${Math.min(
      Math.max(this.metrics.topExclusionPx + 12, this.metrics.safeArea.top + 12),
      Math.max(40, this.metrics.viewportHeight - 230),
    )}px`;

    const els = this.options.getGroupElements();
    for (const id of HUD_CONTROL_GROUP_IDS) {
      this.groupSizes.set(id, measureElementBaseSize(els[id]));
      this.applyGroup(id);
    }
    this.syncToolbar();
  }

  private applyGroup(id: HudControlGroupId): void {
    const els = this.options.getGroupElements();
    const el = els[id];
    const proxy = this.proxies.get(id);
    const size = this.groupSizes.get(id) ?? { width: 80, height: 80 };

    const clamped = applyGroupLayoutToElement(el, this.workingLayout[id], size, this.metrics);
    this.workingLayout[id] = clamped;

    if (proxy) {
      proxy.style.width = `${size.width}px`;
      proxy.style.height = `${size.height}px`;
      proxy.style.left = `${clamped.xPct}%`;
      proxy.style.top = `${clamped.yPct}%`;
      proxy.style.transform = `translate(-50%, -50%) scale(${clamped.scale})`;
    }
  }

  private selectGroup(id: HudControlGroupId): void {
    this.selectedId = id;
    for (const [groupId, proxy] of this.proxies.entries()) {
      proxy.classList.toggle('is-selected', groupId === id);
    }
    this.syncToolbar();
  }

  private syncToolbar(): void {
    const item = this.workingLayout[this.selectedId];
    const meta = HUD_GROUP_META[this.selectedId];
    this.selectedTitleEl.textContent = meta.labelZh;
    this.coordsEl.textContent = `X ${Math.round(item.xPct)}% · Y ${Math.round(item.yPct)}%`;

    const scalePct = Math.round(item.scale * 100);
    const opacityPct = Math.round(item.opacity * 100);
    this.scaleSlider.value = String(scalePct);
    this.scaleValueEl.textContent = `${scalePct}%`;
    this.opacitySlider.value = String(opacityPct);
    this.opacityValueEl.textContent = `${opacityPct}%`;
  }

  private resetDefaults(): void {
    this.resetToDefaultPending = true;
    // Briefly clear custom styles so we can measure the true default CSS positions
    this.options.onLayoutApplied(null);
    this.metrics = measureViewportLayoutMetrics(this.options.hudRoot);
    const els = this.options.getGroupElements();
    const resetLayout = cloneHudLayout(DEFAULT_HUD_LAYOUT);

    for (const id of HUD_CONTROL_GROUP_IDS) {
      const size = measureElementBaseSize(els[id]);
      this.groupSizes.set(id, size);
      const pos = measureElementCenterPct(els[id], this.metrics);
      resetLayout[id] = clampHudGroupLayout(
        { xPct: pos.xPct, yPct: pos.yPct, scale: 1, opacity: 1 },
        size,
        this.metrics,
      );
    }

    this.workingLayout = resetLayout;
    for (const id of HUD_CONTROL_GROUP_IDS) {
      this.applyGroup(id);
    }
    this.syncToolbar();
  }

  private saveAndReturn(): void {
    if (this.resetToDefaultPending) {
      resetHudLayout();
      this.options.onLayoutApplied(null);
    } else {
      saveHudLayout(this.workingLayout);
      this.options.onLayoutApplied(cloneHudLayout(this.workingLayout));
    }
    this.close();
  }

  private cancel(): void {
    this.options.onLayoutApplied(this.previousLayout ? cloneHudLayout(this.previousLayout) : null);
    this.close();
  }

  private close(): void {
    if (!this.open) return;
    this.open = false;
    this.activeDrag = null;
    this.overlay.style.display = 'none';
    if (typeof document !== 'undefined') {
      document.body.classList.remove('hud-layout-editing');
    }
    this.options.onAfterExit();
    this.options.onCloseToSettings();
  }

  public destroy(): void {
    if (typeof document !== 'undefined') {
      document.body.classList.remove('hud-layout-editing');
    }
    for (const cleanup of this.cleanupListeners) {
      cleanup();
    }
    this.cleanupListeners.length = 0;
    this.overlay.remove();
  }
}
