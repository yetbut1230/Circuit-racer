import { clamp, type DriftStage } from '../contracts/index';
import { DRIFT_ANGLE_THRESHOLDS_DEG } from '../physics/index';

const CX = 152;
const CY = 98;
const ARC_RADIUS = 104;
// Sweep upward-left from bottom (140 deg) to top (212 deg) hugging the car's left flank
const START_ANGLE_DEG = 140;
const END_ANGLE_DEG = 212;
const TOTAL_SPAN_DEG = END_ANGLE_DEG - START_ANGLE_DEG;

const HIGH_RISK_TICKS = 8;
const OOC_TICKS = 6;

const STAGE_LABELS: Record<Exclude<DriftStage, 'none'>, string> = {
  safe: '安全',
  high_risk: '高危',
  out_of_control: '失控',
};

function polar(radius: number, deg: number): { x: number; y: number } {
  const rad = (deg * Math.PI) / 180;
  return {
    x: CX + Math.cos(rad) * radius,
    y: CY + Math.sin(rad) * radius,
  };
}

function buildArcPath(radius: number, a0Deg: number, a1Deg: number): string {
  const p0 = polar(radius, a0Deg);
  const p1 = polar(radius, a1Deg);
  return `M ${p0.x.toFixed(2)} ${p0.y.toFixed(2)} A ${radius} ${radius} 0 0 1 ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`;
}

export class DriftArcMeter {
  private readonly root: HTMLDivElement;
  private readonly safeArcEl: SVGPathElement;
  private readonly riskTickEls: SVGLineElement[] = [];
  private readonly oocTickEls: SVGLineElement[] = [];
  private readonly pointerEl: SVGGElement;
  private readonly angleEl: HTMLSpanElement;
  private readonly stageEl: HTMLSpanElement;

  private readonly safeArcLen: number;
  private lastVisible = false;
  private lastStage: DriftStage = 'none';
  private lastAngleText = '';
  private lastFillKey = '';

  constructor(parent: HTMLElement) {
    const { HIGH_RISK_MIN_DEG, OUT_OF_CONTROL_MIN_DEG, MAX_ANGLE_DEG } = DRIFT_ANGLE_THRESHOLDS_DEG;
    const safeFrac = HIGH_RISK_MIN_DEG / MAX_ANGLE_DEG;
    const riskFrac = (OUT_OF_CONTROL_MIN_DEG - HIGH_RISK_MIN_DEG) / MAX_ANGLE_DEG;

    const safeEndDeg = START_ANGLE_DEG + TOTAL_SPAN_DEG * safeFrac;
    const riskEndDeg = START_ANGLE_DEG + TOTAL_SPAN_DEG * (safeFrac + riskFrac);

    this.safeArcLen = (ARC_RADIUS * Math.PI * (safeEndDeg - START_ANGLE_DEG)) / 180;

    let riskTicksSvg = '';
    for (let i = 0; i < HIGH_RISK_TICKS; i++) {
      const t = (i + 0.5) / HIGH_RISK_TICKS;
      const deg = safeEndDeg + (riskEndDeg - safeEndDeg) * t;
      const p0 = polar(ARC_RADIUS - 4.5, deg);
      const p1 = polar(ARC_RADIUS + 4.5, deg);
      riskTicksSvg += `<line class="hud-drift-tick is-risk" data-risk-tick="${i}" x1="${p0.x.toFixed(2)}" y1="${p0.y.toFixed(2)}" x2="${p1.x.toFixed(2)}" y2="${p1.y.toFixed(2)}" />`;
    }

    let oocTicksSvg = '';
    for (let i = 0; i < OOC_TICKS; i++) {
      const t = (i + 0.5) / OOC_TICKS;
      const deg = riskEndDeg + (END_ANGLE_DEG - riskEndDeg) * t;
      const p0 = polar(ARC_RADIUS - 5, deg);
      const p1 = polar(ARC_RADIUS + 5, deg);
      oocTicksSvg += `<line class="hud-drift-tick is-ooc" data-ooc-tick="${i}" x1="${p0.x.toFixed(2)}" y1="${p0.y.toFixed(2)}" x2="${p1.x.toFixed(2)}" y2="${p1.y.toFixed(2)}" />`;
    }

    const fullRailPath = buildArcPath(ARC_RADIUS, START_ANGLE_DEG, END_ANGLE_DEG);
    const safeArcPath = buildArcPath(ARC_RADIUS, START_ANGLE_DEG, safeEndDeg);

    this.root = document.createElement('div');
    this.root.className = 'hud-drift-arc';
    this.root.setAttribute('data-stage', 'safe');
    this.root.innerHTML = `
      <svg class="hud-drift-arc-svg" viewBox="0 0 116 196" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="crDriftSafeGrad" x1="0" y1="1" x2="0" y2="0">
            <stop offset="0%" stop-color="#22C55E" />
            <stop offset="100%" stop-color="#4ADE80" />
          </linearGradient>
        </defs>
        <path class="hud-drift-rail" d="${fullRailPath}" />
        <path
          class="hud-drift-safe-arc"
          data-safe-arc
          d="${safeArcPath}"
          stroke="url(#crDriftSafeGrad)"
          stroke-dasharray="${this.safeArcLen.toFixed(2)}"
          stroke-dashoffset="${this.safeArcLen.toFixed(2)}"
        />
        ${riskTicksSvg}
        ${oocTicksSvg}
        <g class="hud-drift-pointer" data-arc-pointer transform="translate(80 170) rotate(140)">
          <polygon points="8,-5.5 0,0 8,5.5" />
        </g>
      </svg>
      <div class="hud-drift-arc-meta">
        <span class="hud-drift-arc-angle" data-arc-angle>0°</span>
        <span class="hud-drift-arc-stage" data-arc-stage>安全</span>
      </div>
    `;

    this.safeArcEl = this.root.querySelector('[data-safe-arc]') as SVGPathElement;
    for (let i = 0; i < HIGH_RISK_TICKS; i++) {
      this.riskTickEls.push(this.root.querySelector(`[data-risk-tick="${i}"]`) as SVGLineElement);
    }
    for (let i = 0; i < OOC_TICKS; i++) {
      this.oocTickEls.push(this.root.querySelector(`[data-ooc-tick="${i}"]`) as SVGLineElement);
    }
    this.pointerEl = this.root.querySelector('[data-arc-pointer]') as SVGGElement;
    this.angleEl = this.root.querySelector('[data-arc-angle]') as HTMLSpanElement;
    this.stageEl = this.root.querySelector('[data-arc-stage]') as HTMLSpanElement;

    parent.appendChild(this.root);
  }

  public update(stage: DriftStage, angleDegRaw: number): void {
    const visible = stage !== 'none';
    if (visible !== this.lastVisible) {
      this.lastVisible = visible;
      this.root.classList.toggle('is-visible', visible);
    }
    if (!visible) {
      if (this.lastStage !== 'none') {
        this.lastStage = 'none';
      }
      return;
    }

    if (stage !== this.lastStage) {
      this.lastStage = stage;
      this.root.setAttribute('data-stage', stage);
      this.stageEl.textContent = STAGE_LABELS[stage];
    }

    const angleDeg = Math.max(0, angleDegRaw);
    const roundedDeg = Math.round(angleDeg);
    const angleText = `${roundedDeg}°`;
    if (angleText !== this.lastAngleText) {
      this.lastAngleText = angleText;
      this.angleEl.textContent = angleText;
    }

    const { HIGH_RISK_MIN_DEG, OUT_OF_CONTROL_MIN_DEG, MAX_ANGLE_DEG } = DRIFT_ANGLE_THRESHOLDS_DEG;
    const totalRatio = clamp(angleDeg / MAX_ANGLE_DEG, 0, 1);
    const safeRatio = clamp(angleDeg / HIGH_RISK_MIN_DEG, 0, 1);
    const riskRatio = clamp(
      (angleDeg - HIGH_RISK_MIN_DEG) / Math.max(1, OUT_OF_CONTROL_MIN_DEG - HIGH_RISK_MIN_DEG),
      0,
      1,
    );
    const oocRatio = clamp(
      (angleDeg - OUT_OF_CONTROL_MIN_DEG) / Math.max(1, MAX_ANGLE_DEG - OUT_OF_CONTROL_MIN_DEG),
      0,
      1,
    );

    const fillKey = `${Math.round(totalRatio * 100)}`;
    if (fillKey === this.lastFillKey) return;
    this.lastFillKey = fillKey;

    this.safeArcEl.style.strokeDashoffset = (this.safeArcLen * (1 - safeRatio)).toFixed(2);

    const litRisk = Math.round(riskRatio * HIGH_RISK_TICKS);
    for (let i = 0; i < HIGH_RISK_TICKS; i++) {
      this.riskTickEls[i].style.opacity = i < litRisk ? '1' : '0.16';
    }

    const litOoc = Math.round(oocRatio * OOC_TICKS);
    for (let i = 0; i < OOC_TICKS; i++) {
      this.oocTickEls[i].style.opacity = i < litOoc ? '1' : '0.16';
    }

    const ptrDeg = START_ANGLE_DEG + TOTAL_SPAN_DEG * totalRatio;
    const p = polar(ARC_RADIUS + 8, ptrDeg);
    this.pointerEl.setAttribute(
      'transform',
      `translate(${p.x.toFixed(1)} ${p.y.toFixed(1)}) rotate(${ptrDeg.toFixed(1)})`,
    );
  }

  public destroy(): void {
    this.root.remove();
  }
}
