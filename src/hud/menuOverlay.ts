import { formatCredits, type CarCatalogEntry } from '../progression/index';

export interface MenuOverlayOptions {
  container: HTMLElement;
  onStartRace: () => void;
  onOpenGarage: () => void;
  onOpenSettings: () => void;
}

const ICON_PLAY =
  '<svg class="hud-icon-svg" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>';
const ICON_GARAGE =
  '<svg class="hud-icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square" aria-hidden="true"><path d="M3 9.5 12 4l9 5.5V20H3V9.5Z"/><path d="M7 20v-7h10v7"/></svg>';
const ICON_SETTINGS =
  '<svg class="hud-icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06-2.83 2.83-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21h-4v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06-2.83-2.83.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3v-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06L7.04 4.2l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3h4v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06 2.83 2.83-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21v4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';

export class MenuOverlay {
  private readonly root: HTMLDivElement;
  private readonly creditsValueEl: HTMLSpanElement;
  private readonly activeCarNameEl: HTMLSpanElement;
  private readonly activeCarLayoutEl: HTMLSpanElement;
  private readonly activeCarSpecEl: HTMLSpanElement;
  private readonly cleanup: Array<() => void> = [];

  constructor(private readonly options: MenuOverlayOptions) {
    this.root = document.createElement('div');
    this.root.className = 'menu-overlay';
    this.root.innerHTML = `
      <div class="menu-scrim" aria-hidden="true"></div>

      <div class="menu-topbar">
        <div class="menu-series-tag">
          <span class="menu-series-dot" aria-hidden="true"></span>
          <span>FIA GT3 // CIRCUIT TIME ATTACK</span>
        </div>
        <div class="cr-badge" aria-label="Credits Balance">
          <img class="cr-badge-icon" src="/icons/credits.svg" alt="" aria-hidden="true" />
          <span class="cr-badge-value" data-menu-cr>25,000</span>
          <span class="cr-badge-unit">CR</span>
        </div>
      </div>

      <div class="menu-rail">
        <div class="menu-header">
          <div class="menu-kicker">PORSCHE MOTORSPORT // SEASON 2026</div>
          <h1 class="menu-title">CIRCUIT<br />RACER</h1>
        </div>

        <div class="menu-active-car">
          <div class="menu-active-top">
            <span class="menu-active-label">ACTIVE CHASSIS</span>
            <span class="menu-active-layout" data-menu-car-layout>GT3 R · RWD</span>
          </div>
          <span class="menu-active-name" data-menu-car-name>Porsche 992 GT3 R</span>
          <span class="menu-active-spec" data-menu-car-spec>565 PS · 1,180 KG · 296 KM/H</span>
        </div>

        <nav class="menu-actions" aria-label="Main Menu">
          <button type="button" class="menu-btn is-primary" data-menu-start>
            <span class="menu-btn-icon">${ICON_PLAY}</span>
            <span class="menu-btn-text">
              <span class="menu-btn-zh">开始比赛</span>
              <span class="menu-btn-en">START RACE</span>
            </span>
          </button>

          <button type="button" class="menu-btn" data-menu-garage>
            <span class="menu-btn-icon">${ICON_GARAGE}</span>
            <span class="menu-btn-text">
              <span class="menu-btn-zh">切换车辆 / 车库</span>
              <span class="menu-btn-en">GARAGE &amp; ROSTER</span>
            </span>
          </button>

          <button type="button" class="menu-btn" data-menu-settings>
            <span class="menu-btn-icon">${ICON_SETTINGS}</span>
            <span class="menu-btn-text">
              <span class="menu-btn-zh">系统设置</span>
              <span class="menu-btn-en">CONTROLS &amp; SYSTEM</span>
            </span>
          </button>
        </nav>

        <div class="menu-track-footer">
          <span class="menu-track-pill">GP CIRCUIT 01</span>
          <span class="menu-track-meta">1.80 KM · 3 LAPS · LIVE GHOST</span>
        </div>
      </div>
    `;

    this.creditsValueEl = this.root.querySelector('[data-menu-cr]') as HTMLSpanElement;
    this.activeCarNameEl = this.root.querySelector('[data-menu-car-name]') as HTMLSpanElement;
    this.activeCarLayoutEl = this.root.querySelector('[data-menu-car-layout]') as HTMLSpanElement;
    this.activeCarSpecEl = this.root.querySelector('[data-menu-car-spec]') as HTMLSpanElement;

    const bind = (selector: string, fn: () => void) => {
      const btn = this.root.querySelector(selector) as HTMLButtonElement;
      const handler = () => {
        btn.blur();
        fn();
      };
      btn.addEventListener('click', handler);
      this.cleanup.push(() => btn.removeEventListener('click', handler));
    };

    bind('[data-menu-start]', () => this.options.onStartRace());
    bind('[data-menu-garage]', () => this.options.onOpenGarage());
    bind('[data-menu-settings]', () => this.options.onOpenSettings());

    options.container.appendChild(this.root);
  }

  public setVisible(visible: boolean): void {
    this.root.style.display = visible ? 'flex' : 'none';
  }

  public sync(credits: number, activeCar: CarCatalogEntry): void {
    this.creditsValueEl.textContent = formatCredits(credits);
    this.activeCarNameEl.textContent = activeCar.name;
    this.activeCarLayoutEl.textContent = activeCar.layoutBadge;
    this.activeCarSpecEl.textContent = `${activeCar.stats.powerPs} PS · ${activeCar.stats.weightKg.toLocaleString('en-US')} KG · ${activeCar.stats.topSpeedKmh} KM/H`;
  }

  public destroy(): void {
    for (const fn of this.cleanup) fn();
    this.cleanup.length = 0;
    this.root.remove();
  }
}
