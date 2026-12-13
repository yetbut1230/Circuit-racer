import type {
  ActionCalloutListener,
  ActiveCalloutItem,
  CalloutTier,
} from '../game/actionCalloutEngine';

interface CalloutSlot {
  id: number;
  tier: CalloutTier;
  pulseToggle: boolean;
  el: HTMLDivElement;
  titleEl: HTMLSpanElement;
  detailEl: HTMLSpanElement;
  creditPillEl: HTMLSpanElement;
  creditAmtEl: HTMLSpanElement;
  dismissTimer: number | null;
  removeTimer: number | null;
}

const MAX_VISIBLE_CALLOUTS = 2;
const COMPLETE_HOLD_MS = 1650;
const EXIT_ANIM_MS = 220;

export class CalloutToastOverlay implements ActionCalloutListener {
  private readonly root: HTMLDivElement;
  private readonly slots: CalloutSlot[] = [];
  private visible = false;

  constructor(container: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'hud-callout-stack';
    this.root.setAttribute('aria-live', 'polite');
    this.root.style.display = 'none';
    container.appendChild(this.root);
  }

  public setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    this.root.style.display = visible ? 'flex' : 'none';
    if (!visible) {
      this.clear();
    }
  }

  public clear(): void {
    for (let i = 0; i < this.slots.length; i++) {
      this.clearSlotTimers(this.slots[i]);
      this.slots[i].el.remove();
    }
    this.slots.length = 0;
  }

  public destroy(): void {
    this.clear();
    this.root.remove();
  }

  public onPushOrUpdate(item: ActiveCalloutItem): void {
    if (!this.visible) return;

    const existing = this.slots.find((slot) => slot.id === item.id);
    if (existing) {
      existing.titleEl.textContent = item.title;
      existing.detailEl.textContent = item.detail;
      if (item.rewardCr > 0) {
        existing.creditAmtEl.textContent = `+${item.rewardCr}`;
        existing.creditPillEl.hidden = false;
      } else {
        existing.creditAmtEl.textContent = '';
        existing.creditPillEl.hidden = true;
      }
      if (existing.tier !== item.tier) {
        existing.tier = item.tier;
        existing.el.dataset.tier = item.tier;
        existing.pulseToggle = !existing.pulseToggle;
        existing.el.classList.toggle('is-tier-up-a', existing.pulseToggle);
        existing.el.classList.toggle('is-tier-up-b', !existing.pulseToggle);
      }
      return;
    }

    while (this.slots.length >= MAX_VISIBLE_CALLOUTS) {
      const oldest = this.slots.shift();
      if (oldest) {
        this.removeSlotImmediate(oldest);
      }
    }

    const el = document.createElement('div');
    el.className = 'hud-callout-strip is-entering';
    el.dataset.tier = item.tier;
    el.innerHTML = `
      <span class="hud-callout-sheen" aria-hidden="true"></span>
      <span class="hud-callout-title"></span>
      <span class="hud-callout-detail"></span>
      <span class="hud-callout-credit" hidden>
        <img class="hud-callout-cr-icon" src="/icons/credits.svg" alt="" aria-hidden="true" />
        <span class="hud-callout-cr-amt"></span>
      </span>
    `;

    const titleEl = el.querySelector('.hud-callout-title') as HTMLSpanElement;
    const detailEl = el.querySelector('.hud-callout-detail') as HTMLSpanElement;
    const creditPillEl = el.querySelector('.hud-callout-credit') as HTMLSpanElement;
    const creditAmtEl = el.querySelector('.hud-callout-cr-amt') as HTMLSpanElement;

    titleEl.textContent = item.title;
    detailEl.textContent = item.detail;
    if (item.rewardCr > 0) {
      creditAmtEl.textContent = `+${item.rewardCr}`;
      creditPillEl.hidden = false;
    } else {
      creditAmtEl.textContent = '';
      creditPillEl.hidden = true;
    }

    const slot: CalloutSlot = {
      id: item.id,
      tier: item.tier,
      pulseToggle: false,
      el,
      titleEl,
      detailEl,
      creditPillEl,
      creditAmtEl,
      dismissTimer: null,
      removeTimer: null,
    };

    this.slots.push(slot);
    this.root.appendChild(el);

    window.requestAnimationFrame(() => {
      el.classList.remove('is-entering');
    });
  }

  public onComplete(id: number, finalDetail: string, rewardCr: number): void {
    const slot = this.slots.find((s) => s.id === id);
    if (!slot) return;

    slot.detailEl.textContent = finalDetail;
    slot.el.classList.add('is-settled');
    if (rewardCr > 0) {
      slot.creditAmtEl.textContent = `+${rewardCr}`;
      slot.creditPillEl.hidden = false;
    } else {
      slot.creditAmtEl.textContent = '';
      slot.creditPillEl.hidden = true;
    }

    this.clearSlotTimers(slot);
    slot.dismissTimer = window.setTimeout(() => {
      this.dismissSlot(slot);
    }, COMPLETE_HOLD_MS);
  }

  public onCancel(id: number): void {
    const slot = this.slots.find((s) => s.id === id);
    if (!slot) return;
    this.dismissSlot(slot);
  }

  private dismissSlot(slot: CalloutSlot): void {
    this.clearSlotTimers(slot);
    slot.el.classList.add('is-exiting');
    slot.removeTimer = window.setTimeout(() => {
      const idx = this.slots.indexOf(slot);
      if (idx !== -1) {
        this.slots.splice(idx, 1);
      }
      slot.el.remove();
    }, EXIT_ANIM_MS);
  }

  private removeSlotImmediate(slot: CalloutSlot): void {
    this.clearSlotTimers(slot);
    slot.el.remove();
  }

  private clearSlotTimers(slot: CalloutSlot): void {
    if (slot.dismissTimer !== null) {
      window.clearTimeout(slot.dismissTimer);
      slot.dismissTimer = null;
    }
    if (slot.removeTimer !== null) {
      window.clearTimeout(slot.removeTimer);
      slot.removeTimer = null;
    }
  }
}
