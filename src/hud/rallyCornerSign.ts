import type { CornerSeverity, UpcomingCornerAlert } from './minimapRenderer';

// Pure SVG arrow paths drawn for LEFT turns; RIGHT turns mirror horizontally around x=38
const ARROW_BY_SEVERITY: Record<CornerSeverity, string> = {
  // Gentle sweeping left bend
  gentle:
    '<path d="M 46 53 L 46 39 Q 46 27 32 19" stroke="currentColor" stroke-width="5.5" stroke-linecap="butt" fill="none" /><polygon points="36,12 21,15 31,26" fill="currentColor" />',
  // Medium left turn
  medium:
    '<path d="M 48 53 L 48 34 Q 48 22 25 20" stroke="currentColor" stroke-width="5.8" stroke-linecap="butt" fill="none" /><polygon points="30,11 15,19 29,28" fill="currentColor" />',
  // Sharp 90-degree square left turn
  sharp:
    '<path d="M 50 53 L 50 24 L 24 24" stroke="currentColor" stroke-width="6.2" stroke-linejoin="miter" fill="none" /><polygon points="28,13 13,24 28,35" fill="currentColor" />',
  // 180-degree hairpin U-turn
  hairpin:
    '<path d="M 50 53 L 50 25 A 12 12 0 0 0 26 25 L 26 42" stroke="currentColor" stroke-width="6" stroke-linecap="butt" fill="none" /><polygon points="17,37 26,52 35,37" fill="currentColor" />',
};

export class RallyCornerSign {
  private readonly root: HTMLDivElement;
  private readonly iconGroup: SVGGElement;
  private readonly distEl: HTMLSpanElement;

  private lastVisible = false;
  private lastSignKey = '';
  private lastDistText = '';

  constructor(parent: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'hud-rally-sign';
    this.root.setAttribute('data-severity', 'sharp');
    this.root.innerHTML = `
      <svg class="hud-rally-svg" viewBox="0 0 76 74" fill="none" aria-hidden="true">
        <path
          class="hud-rally-board"
          d="M 14 6 L 62 6 L 66 58 L 10 58 Z"
        />
        <g class="hud-rally-arrow" data-rally-arrow></g>
        <rect class="hud-rally-base" x="6" y="61" width="64" height="7" rx="1.5" />
      </svg>
      <span class="hud-rally-dist" data-rally-dist></span>
    `;

    this.iconGroup = this.root.querySelector('[data-rally-arrow]') as SVGGElement;
    this.distEl = this.root.querySelector('[data-rally-dist]') as HTMLSpanElement;
    parent.appendChild(this.root);
  }

  public update(alert: UpcomingCornerAlert | null): void {
    const visible = alert !== null;
    if (visible !== this.lastVisible) {
      this.lastVisible = visible;
      this.root.classList.toggle('is-visible', visible);
    }
    if (!alert) return;

    const signKey = `${alert.direction}:${alert.severity}`;
    if (signKey !== this.lastSignKey) {
      this.lastSignKey = signKey;
      this.root.setAttribute('data-severity', alert.severity);
      this.iconGroup.setAttribute(
        'transform',
        alert.direction === 'right' ? 'translate(76 0) scale(-1 1)' : '',
      );
      this.iconGroup.innerHTML = ARROW_BY_SEVERITY[alert.severity];
    }

    const distText = alert.inCorner || alert.distanceM <= 0 ? '' : `${alert.distanceM}m`;
    if (distText !== this.lastDistText) {
      this.lastDistText = distText;
      this.distEl.textContent = distText;
      this.distEl.hidden = distText === '';
    }
  }

  public destroy(): void {
    this.root.remove();
  }
}
