import { formatCredits } from '../progression/index';

export interface CreditsGainAnimationOptions {
  startBalance: number;
  amount: number;
  delayMs?: number;
  durationMs?: number;
  sourceElement?: HTMLElement | null;
  onProgress?: (addedSoFar: number, remaining: number, progress: number) => void;
  onTickSound?: (isFinal: boolean) => void;
  onComplete?: (finalBalance: number) => void;
}

interface MoteInstance {
  el: HTMLDivElement;
  startDelay: number;
  duration: number;
  startX: number;
  startY: number;
  ctrlX: number;
  ctrlY: number;
  endX: number;
  endY: number;
}

interface ActiveGainAnimation {
  amount: number;
  targetBalance: number;
  lastRenderedBalance: number;
  lastTickMs: number;
  delayTimerId: number | null;
  rafId: number | null;
  pulseTimerId: number | null;
  motes: MoteInstance[];
  onProgress?: (addedSoFar: number, remaining: number, progress: number) => void;
  onTickSound?: (isFinal: boolean) => void;
  onComplete?: (finalBalance: number) => void;
}

const DEFAULT_DELAY_MS = 450;
const DEFAULT_DURATION_MS = 1200;
const TICK_SOUND_INTERVAL_MS = 72;
const MOTE_COUNT = 6;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export class CreditsBadgeController {
  public readonly element: HTMLElement;
  private readonly iconEl: HTMLElement;
  private readonly valueEl: HTMLElement;
  private activeAnim: ActiveGainAnimation | null = null;
  private settleTimerId: number | null = null;

  constructor(existingElement?: HTMLElement | null) {
    if (existingElement) {
      this.element = existingElement;
    } else {
      const el = document.createElement('div');
      el.className = 'cr-badge';
      el.setAttribute('aria-label', 'Credits Balance');
      el.innerHTML = `
        <img class="cr-badge-icon" src="/icons/credits.svg" alt="" aria-hidden="true" />
        <span class="cr-badge-value">0</span>
        <span class="cr-badge-unit">CR</span>
      `;
      this.element = el;
    }

    const icon = this.element.querySelector('.cr-badge-icon') as HTMLElement | null;
    const value = this.element.querySelector('.cr-badge-value') as HTMLElement | null;
    if (!icon || !value) {
      throw new Error('CreditsBadgeController expects .cr-badge-icon and .cr-badge-value children');
    }
    this.iconEl = icon;
    this.valueEl = value;
  }

  public setBalance(balance: number): void {
    this.clearActiveAnimation();
    this.clearSettleState();
    this.valueEl.textContent = formatCredits(balance);
  }

  public animateCreditsGain(options: CreditsGainAnimationOptions): void {
    this.clearActiveAnimation();
    this.clearSettleState();

    const startBalance = Math.max(0, Math.round(options.startBalance));
    const amount = Math.max(0, Math.round(options.amount));
    const targetBalance = startBalance + amount;
    const delayMs = Math.max(0, options.delayMs ?? DEFAULT_DELAY_MS);
    const durationMs = Math.max(120, options.durationMs ?? DEFAULT_DURATION_MS);

    this.valueEl.textContent = formatCredits(startBalance);

    if (amount <= 0 || prefersReducedMotion()) {
      this.valueEl.textContent = formatCredits(targetBalance);
      options.onProgress?.(amount, 0, 1);
      this.triggerSettleHighlight();
      options.onTickSound?.(true);
      options.onComplete?.(targetBalance);
      return;
    }

    const anim: ActiveGainAnimation = {
      amount,
      targetBalance,
      lastRenderedBalance: startBalance,
      lastTickMs: 0,
      delayTimerId: null,
      rafId: null,
      pulseTimerId: null,
      motes: [],
      onProgress: options.onProgress,
      onTickSound: options.onTickSound,
      onComplete: options.onComplete,
    };
    this.activeAnim = anim;

    const startTransfer = () => {
      if (this.activeAnim !== anim) return;
      anim.delayTimerId = null;
      this.element.classList.add('is-ticking');
      anim.motes = this.spawnMotes(options.sourceElement ?? null, durationMs);

      let startMs = 0;
      const step = (nowMs: number) => {
        if (this.activeAnim !== anim) return;
        if (startMs === 0) {
          startMs = nowMs;
        }
        const elapsedMs = Math.max(0, nowMs - startMs);
        const linearT = Math.min(1, elapsedMs / durationMs);
        const eased = 1 - Math.pow(1 - linearT, 3);

        const added = Math.round(amount * eased);
        const remaining = Math.max(0, amount - added);
        const displayBalance = startBalance + added;

        if (displayBalance !== anim.lastRenderedBalance) {
          anim.lastRenderedBalance = displayBalance;
          this.valueEl.textContent = formatCredits(displayBalance);

          if (nowMs - anim.lastTickMs >= TICK_SOUND_INTERVAL_MS && linearT < 0.98) {
            anim.lastTickMs = nowMs;
            this.triggerIconPulse(anim);
            anim.onTickSound?.(false);
          }
        }

        this.updateMotes(anim.motes, elapsedMs);
        anim.onProgress?.(added, remaining, eased);

        if (linearT < 1) {
          anim.rafId = window.requestAnimationFrame(step);
        } else {
          this.clearActiveAnimation();
          this.valueEl.textContent = formatCredits(targetBalance);
          this.triggerSettleHighlight();
          anim.onProgress?.(amount, 0, 1);
          anim.onTickSound?.(true);
          anim.onComplete?.(targetBalance);
        }
      };

      anim.rafId = window.requestAnimationFrame(step);
    };

    anim.delayTimerId = window.setTimeout(startTransfer, delayMs);
  }

  public finishImmediately(): void {
    const anim = this.activeAnim;
    if (!anim) return;
    this.clearActiveAnimation();
    this.valueEl.textContent = formatCredits(anim.targetBalance);
    anim.onProgress?.(anim.amount, 0, 1);
    anim.onComplete?.(anim.targetBalance);
  }

  public destroy(): void {
    this.clearActiveAnimation();
    this.clearSettleState();
  }

  private clearActiveAnimation(): void {
    const anim = this.activeAnim;
    if (!anim) return;
    this.activeAnim = null;

    if (anim.delayTimerId !== null) {
      window.clearTimeout(anim.delayTimerId);
      anim.delayTimerId = null;
    }
    if (anim.rafId !== null) {
      window.cancelAnimationFrame(anim.rafId);
      anim.rafId = null;
    }
    if (anim.pulseTimerId !== null) {
      window.clearTimeout(anim.pulseTimerId);
      anim.pulseTimerId = null;
    }
    for (const mote of anim.motes) {
      mote.el.remove();
    }
    anim.motes.length = 0;

    this.element.classList.remove('is-ticking', 'is-pulsing');
  }

  private clearSettleState(): void {
    if (this.settleTimerId !== null) {
      window.clearTimeout(this.settleTimerId);
      this.settleTimerId = null;
    }
    this.element.classList.remove('is-settled');
  }

  private triggerIconPulse(anim: ActiveGainAnimation): void {
    this.element.classList.add('is-pulsing');
    if (anim.pulseTimerId !== null) {
      window.clearTimeout(anim.pulseTimerId);
    }
    anim.pulseTimerId = window.setTimeout(() => {
      if (this.activeAnim === anim) {
        this.element.classList.remove('is-pulsing');
        anim.pulseTimerId = null;
      }
    }, 60);
  }

  private triggerSettleHighlight(): void {
    this.clearSettleState();
    this.element.classList.add('is-settled');
    this.settleTimerId = window.setTimeout(() => {
      this.settleTimerId = null;
      this.element.classList.remove('is-settled');
    }, 650);
  }

  private spawnMotes(sourceElement: HTMLElement | null, totalDurationMs: number): MoteInstance[] {
    if (!sourceElement || typeof document === 'undefined' || !document.body) return [];
    const srcRect = sourceElement.getBoundingClientRect();
    const dstRect = this.iconEl.getBoundingClientRect();
    if (srcRect.width <= 0 || dstRect.width <= 0) return [];

    const endX = dstRect.left + dstRect.width * 0.5;
    const endY = dstRect.top + dstRect.height * 0.5;
    const baseStartX = srcRect.left + srcRect.width * 0.5;
    const baseStartY = srcRect.top + srcRect.height * 0.5;

    const motes: MoteInstance[] = [];
    for (let i = 0; i < MOTE_COUNT; i++) {
      const el = document.createElement('div');
      el.className = 'cr-mote';
      el.setAttribute('aria-hidden', 'true');
      el.style.opacity = '0';
      document.body.appendChild(el);

      const spread = (i - (MOTE_COUNT - 1) * 0.5) * 14;
      const startX = baseStartX + spread;
      const startY = baseStartY + ((i % 2 === 0 ? -1 : 1) * 6);
      const midX = (startX + endX) * 0.5;
      const midY = (startY + endY) * 0.5;
      const arcLift = 48 + (i % 3) * 26;

      const startDelay = i * (totalDurationMs * 0.085);
      const duration = Math.max(420, totalDurationMs * 0.52);

      motes.push({
        el,
        startDelay,
        duration,
        startX,
        startY,
        ctrlX: midX + spread * 0.65,
        ctrlY: Math.min(startY, endY) - arcLift + (midY - Math.min(startY, endY)) * 0.2,
        endX,
        endY,
      });
    }
    return motes;
  }

  private updateMotes(motes: MoteInstance[], elapsedMs: number): void {
    for (let i = 0; i < motes.length; i++) {
      const mote = motes[i];
      const localMs = elapsedMs - mote.startDelay;
      if (localMs <= 0) {
        mote.el.style.opacity = '0';
        continue;
      }
      const p = Math.min(1, localMs / mote.duration);
      if (p >= 1) {
        if (mote.el.isConnected) {
          mote.el.remove();
        }
        continue;
      }

      const inv = 1 - p;
      const x = inv * inv * mote.startX + 2 * inv * p * mote.ctrlX + p * p * mote.endX;
      const y = inv * inv * mote.startY + 2 * inv * p * mote.ctrlY + p * p * mote.endY;
      const alpha = p < 0.15 ? p / 0.15 : p > 0.78 ? (1 - p) / 0.22 : 1;
      const scale = 0.75 + 0.35 * Math.sin(p * Math.PI);

      mote.el.style.opacity = alpha.toFixed(3);
      mote.el.style.transform = `translate3d(${(x - 3).toFixed(1)}px, ${(y - 3).toFixed(1)}px, 0) rotate(45deg) scale(${scale.toFixed(3)})`;
    }
  }
}
