import {
  CAR_CATALOG,
  formatCredits,
  getCarById,
  type CarCatalogEntry,
  type PlayerProfile,
} from '../progression/index';

export interface GarageOverlayOptions {
  container: HTMLElement;
  onBack: () => void;
  onResetCamera: () => void;
  onPreviewCar: (car: CarCatalogEntry) => void;
  onEquipCar: (carId: string) => void;
  onBuyCar: (carId: string) => void;
  onStartWithCar: (carId: string) => void;
}

const ICON_BACK =
  '<svg class="hud-icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>';
const ICON_RESET_CAM =
  '<svg class="hud-icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>';

export class GarageOverlay {
  private readonly root: HTMLDivElement;
  private readonly creditsEl: HTMLSpanElement;
  private readonly carBrandEl: HTMLDivElement;
  private readonly carNameEl: HTMLHeadingElement;
  private readonly carSubtitleEl: HTMLDivElement;
  private readonly carCategoryEl: HTMLSpanElement;
  private readonly carDescEl: HTMLParagraphElement;
  private readonly powerPsEl: HTMLSpanElement;
  private readonly weightKgEl: HTMLSpanElement;
  private readonly topSpeedEl: HTMLSpanElement;
  private readonly statBarEls: HTMLDivElement[] = [];
  private readonly statValEls: HTMLSpanElement[] = [];
  private readonly actionBoxEl: HTMLDivElement;
  private readonly railEl: HTMLDivElement;
  private readonly tabButtons = new Map<string, HTMLButtonElement>();
  private readonly cleanup: Array<() => void> = [];

  private currentProfile: PlayerProfile | null = null;
  private previewCarId: string = CAR_CATALOG[0].id;

  constructor(private readonly options: GarageOverlayOptions) {
    this.root = document.createElement('div');
    this.root.className = 'garage-overlay';
    this.root.style.display = 'none';

    this.root.innerHTML = `
      <header class="garage-topbar">
        <div class="garage-topbar-left">
          <button type="button" class="garage-nav-btn" data-garage-back>
            <span class="hud-btn-icon">${ICON_BACK}</span>
            <span>返回主页</span>
          </button>
          <div class="garage-title-block">
            <span class="garage-kicker">3D SHOWROOM</span>
            <span class="garage-title">赛车车库 GARAGE</span>
          </div>
        </div>

        <div class="garage-topbar-right">
          <span class="garage-orbit-hint">拖拽 360° · 滚轮/双指缩放 · 静止自动环绕</span>
          <button type="button" class="garage-nav-btn" data-garage-reset-cam>
            <span class="hud-btn-icon">${ICON_RESET_CAM}</span>
            <span>重置视角</span>
          </button>
          <div class="cr-badge" aria-label="Credits Balance">
            <img class="cr-badge-icon" src="/icons/credits.svg" alt="" aria-hidden="true" />
            <span class="cr-badge-value" data-garage-cr>25,000</span>
            <span class="cr-badge-unit">CR</span>
          </div>
        </div>
      </header>

      <aside class="garage-spec-panel" aria-label="Vehicle Telemetry">
        <div class="garage-spec-head">
          <div>
            <div class="garage-brand" data-car-brand>PORSCHE MOTORSPORT // 2024</div>
            <h2 class="garage-car-name" data-car-name>Porsche 992 GT3 R</h2>
            <div class="garage-car-sub" data-car-sub>E-TECK MANTHEY #91 · FIA GT3</div>
          </div>
          <span class="garage-class-tag" data-car-cat>GT3 R · RWD</span>
        </div>

        <p class="garage-car-desc" data-car-desc></p>

        <div class="garage-key-metrics">
          <div class="garage-metric">
            <span class="garage-metric-label">POWER</span>
            <strong class="garage-metric-val" data-metric-ps>565 PS</strong>
          </div>
          <div class="garage-metric">
            <span class="garage-metric-label">WEIGHT</span>
            <strong class="garage-metric-val" data-metric-kg>1,180 KG</strong>
          </div>
          <div class="garage-metric">
            <span class="garage-metric-label">TOP SPEED</span>
            <strong class="garage-metric-val" data-metric-kmh>296 KM/H</strong>
          </div>
        </div>

        <div class="garage-bars">
          ${['极速 TOP SPEED', '加速 ACCEL', '操控 HANDLING']
            .map(
              (label, idx) => `
            <div class="garage-bar-row">
              <div class="garage-bar-meta">
                <span>${label}</span>
                <span class="garage-bar-num" data-stat-num="${idx}">86</span>
              </div>
              <div class="garage-bar-track">
                <div class="garage-bar-fill" data-stat-fill="${idx}"></div>
              </div>
            </div>
          `,
            )
            .join('')}
        </div>

        <div class="garage-action-box" data-garage-action-box></div>
      </aside>

      <footer class="garage-car-rail" data-garage-rail aria-label="Available Cars"></footer>
    `;

    this.creditsEl = this.root.querySelector('[data-garage-cr]') as HTMLSpanElement;
    this.carBrandEl = this.root.querySelector('[data-car-brand]') as HTMLDivElement;
    this.carNameEl = this.root.querySelector('[data-car-name]') as HTMLHeadingElement;
    this.carSubtitleEl = this.root.querySelector('[data-car-sub]') as HTMLDivElement;
    this.carCategoryEl = this.root.querySelector('[data-car-cat]') as HTMLSpanElement;
    this.carDescEl = this.root.querySelector('[data-car-desc]') as HTMLParagraphElement;
    this.powerPsEl = this.root.querySelector('[data-metric-ps]') as HTMLSpanElement;
    this.weightKgEl = this.root.querySelector('[data-metric-kg]') as HTMLSpanElement;
    this.topSpeedEl = this.root.querySelector('[data-metric-kmh]') as HTMLSpanElement;
    this.actionBoxEl = this.root.querySelector('[data-garage-action-box]') as HTMLDivElement;
    this.railEl = this.root.querySelector('[data-garage-rail]') as HTMLDivElement;

    for (let i = 0; i < 3; i++) {
      this.statBarEls.push(this.root.querySelector(`[data-stat-fill="${i}"]`) as HTMLDivElement);
      this.statValEls.push(this.root.querySelector(`[data-stat-num="${i}"]`) as HTMLSpanElement);
    }

    const backBtn = this.root.querySelector('[data-garage-back]') as HTMLButtonElement;
    const onBack = () => {
      backBtn.blur();
      this.options.onBack();
    };
    backBtn.addEventListener('click', onBack);
    this.cleanup.push(() => backBtn.removeEventListener('click', onBack));

    const resetBtn = this.root.querySelector('[data-garage-reset-cam]') as HTMLButtonElement;
    const onReset = () => {
      resetBtn.blur();
      this.options.onResetCamera();
    };
    resetBtn.addEventListener('click', onReset);
    this.cleanup.push(() => resetBtn.removeEventListener('click', onReset));

    for (const car of CAR_CATALOG) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'garage-car-tab';
      btn.setAttribute('data-car-tab', car.id);
      const handler = () => {
        btn.blur();
        this.options.onPreviewCar(car);
      };
      btn.addEventListener('click', handler);
      this.cleanup.push(() => btn.removeEventListener('click', handler));
      this.tabButtons.set(car.id, btn);
      this.railEl.appendChild(btn);
    }

    const onActionClick = (e: Event) => {
      const target = (e.target as Element | null)?.closest('[data-garage-cmd]') as HTMLButtonElement | null;
      if (!target || target.disabled) return;
      target.blur();
      const cmd = target.getAttribute('data-garage-cmd');
      if (cmd === 'equip') {
        this.options.onEquipCar(this.previewCarId);
      } else if (cmd === 'buy') {
        this.options.onBuyCar(this.previewCarId);
      } else if (cmd === 'race') {
        this.options.onStartWithCar(this.previewCarId);
      }
    };
    this.actionBoxEl.addEventListener('click', onActionClick);
    this.cleanup.push(() => this.actionBoxEl.removeEventListener('click', onActionClick));

    options.container.appendChild(this.root);
  }

  public setVisible(visible: boolean): void {
    this.root.style.display = visible ? 'flex' : 'none';
  }

  public sync(profile: PlayerProfile, previewCarId: string): void {
    this.currentProfile = profile;
    this.previewCarId = previewCarId;
    const car = getCarById(previewCarId);

    this.creditsEl.textContent = formatCredits(profile.credits);
    this.carBrandEl.textContent = `${car.brand} // ${car.year}`;
    this.carNameEl.textContent = car.name;
    this.carSubtitleEl.textContent = car.subtitle;
    this.carCategoryEl.textContent = car.layoutBadge;
    this.carDescEl.textContent = car.description;
    this.powerPsEl.textContent = `${car.stats.powerPs} PS`;
    this.weightKgEl.textContent = `${car.stats.weightKg.toLocaleString('en-US')} KG`;
    this.topSpeedEl.textContent = `${car.stats.topSpeedKmh} KM/H`;

    const scores = [
      car.stats.topSpeedScore,
      car.stats.accelScore,
      car.stats.handlingScore,
    ];
    for (let i = 0; i < 3; i++) {
      this.statValEls[i].textContent = String(scores[i]);
      this.statBarEls[i].style.transform = `scaleX(${(scores[i] / 100).toFixed(3)})`;
    }

    const owned = profile.ownedCarIds.includes(car.id);
    const equipped = profile.selectedCarId === car.id;
    const canAfford = profile.credits >= car.priceCr;

    if (equipped) {
      this.actionBoxEl.innerHTML = `
        <div class="garage-status-row is-equipped">当前出战车辆 · READY ON GRID</div>
        <button type="button" class="garage-cta is-race" data-garage-cmd="race">驾驶此车开始比赛</button>
      `;
    } else if (owned) {
      this.actionBoxEl.innerHTML = `
        <div class="garage-action-split">
          <button type="button" class="garage-cta is-equip" data-garage-cmd="equip">切换装备</button>
          <button type="button" class="garage-cta is-race" data-garage-cmd="race">直接出战</button>
        </div>
      `;
    } else {
      const deficit = car.priceCr - profile.credits;
      this.actionBoxEl.innerHTML = `
        <div class="garage-price-row">
          <span class="garage-price-label">车辆售价</span>
          <span class="garage-price-pill">
            <img class="cr-badge-icon" src="/icons/credits.svg" alt="" aria-hidden="true" />
            <span>${formatCredits(car.priceCr)} CR</span>
          </span>
        </div>
        <button type="button" class="garage-cta is-buy" data-garage-cmd="buy" ${canAfford ? '' : 'disabled'}>
          ${canAfford ? `购买解锁 · ${formatCredits(car.priceCr)} CR` : `CR 余额不足（还差 ${formatCredits(deficit)} CR）`}
        </button>
      `;
    }

    for (const entry of CAR_CATALOG) {
      const btn = this.tabButtons.get(entry.id);
      if (!btn) continue;
      const isPreview = entry.id === car.id;
      const isOwned = profile.ownedCarIds.includes(entry.id);
      const isEquipped = profile.selectedCarId === entry.id;
      btn.classList.toggle('is-active', isPreview);
      btn.classList.toggle('is-equipped', isEquipped);
      btn.classList.toggle('is-locked', !isOwned);
      btn.setAttribute('aria-pressed', isPreview ? 'true' : 'false');

      const statusHtml = isEquipped
        ? '<span class="garage-tab-badge is-equipped">当前出战</span>'
        : isOwned
          ? '<span class="garage-tab-badge is-owned">点击切换</span>'
          : `<span class="garage-tab-badge is-price"><img src="/icons/credits.svg" alt="" aria-hidden="true" />${formatCredits(entry.priceCr)}</span>`;

      btn.innerHTML = `
        <div class="garage-tab-top">
          <span class="garage-tab-layout">${entry.layoutBadge}</span>
          ${statusHtml}
        </div>
        <div class="garage-tab-name">${entry.name}</div>
        <div class="garage-tab-spec">${entry.stats.powerPs} PS · ${entry.stats.topSpeedKmh} KM/H</div>
        <div class="garage-tab-mini-bars">
          <div class="garage-mini-bar">
            <span>极速</span>
            <div class="garage-mini-track"><div class="garage-mini-fill" style="transform:scaleX(${(entry.stats.topSpeedScore / 100).toFixed(3)})"></div></div>
            <strong>${entry.stats.topSpeedScore}</strong>
          </div>
          <div class="garage-mini-bar">
            <span>加速</span>
            <div class="garage-mini-track"><div class="garage-mini-fill" style="transform:scaleX(${(entry.stats.accelScore / 100).toFixed(3)})"></div></div>
            <strong>${entry.stats.accelScore}</strong>
          </div>
          <div class="garage-mini-bar">
            <span>操控</span>
            <div class="garage-mini-track"><div class="garage-mini-fill" style="transform:scaleX(${(entry.stats.handlingScore / 100).toFixed(3)})"></div></div>
            <strong>${entry.stats.handlingScore}</strong>
          </div>
        </div>
      `;
    }
  }

  public getProfile(): PlayerProfile | null {
    return this.currentProfile;
  }

  public destroy(): void {
    for (const fn of this.cleanup) fn();
    this.cleanup.length = 0;
    this.root.remove();
  }
}
