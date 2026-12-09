import type { StorageAdapter } from '../contracts/index';
import { CAR_CATALOG, getCarById } from './carCatalog';

export const INITIAL_CREDITS = 25000;
export const PROFILE_STORAGE_KEY = 'circuit-racer:profile:v1';

export interface PlayerProfile {
  credits: number;
  ownedCarIds: string[];
  selectedCarId: string;
}

export interface PurchaseResult {
  ok: boolean;
  reason?: 'already_owned' | 'insufficient_credits' | 'not_found';
}

export function formatCredits(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.max(0, Math.round(amount)) : 0;
  return safe.toLocaleString('en-US');
}

function sanitizeProfile(raw: Partial<PlayerProfile> | null | undefined): PlayerProfile {
  const starterId = CAR_CATALOG[0].id;
  const validIds = new Set(CAR_CATALOG.map((c) => c.id));

  const ownedSet = new Set<string>([starterId]);
  for (const car of CAR_CATALOG) {
    if (car.priceCr <= 0) {
      ownedSet.add(car.id);
    }
  }
  if (raw && Array.isArray(raw.ownedCarIds)) {
    for (const id of raw.ownedCarIds) {
      if (typeof id === 'string' && validIds.has(id)) {
        ownedSet.add(id);
      }
    }
  }

  const credits =
    raw && typeof raw.credits === 'number' && Number.isFinite(raw.credits) && raw.credits >= 0
      ? Math.round(raw.credits)
      : INITIAL_CREDITS;

  const selectedCarId =
    raw && typeof raw.selectedCarId === 'string' && ownedSet.has(raw.selectedCarId)
      ? raw.selectedCarId
      : starterId;

  return {
    credits,
    ownedCarIds: Array.from(ownedSet),
    selectedCarId,
  };
}

export class CreditsStore {
  private profile: PlayerProfile;
  private readonly listeners = new Set<(profile: PlayerProfile) => void>();

  constructor(private readonly storage?: StorageAdapter) {
    this.profile = this.load();
  }

  private load(): PlayerProfile {
    if (!this.storage) {
      return sanitizeProfile(null);
    }
    try {
      const raw = this.storage.getItem(PROFILE_STORAGE_KEY);
      if (!raw) {
        const initial = sanitizeProfile(null);
        this.persist(initial);
        return initial;
      }
      return sanitizeProfile(JSON.parse(raw) as Partial<PlayerProfile>);
    } catch {
      return sanitizeProfile(null);
    }
  }

  private persist(profile: PlayerProfile): void {
    if (!this.storage) return;
    try {
      this.storage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profile));
    } catch {
      // Ignore quota or privacy-mode errors
    }
  }

  private emit(): void {
    const snap = this.getProfile();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }

  public getProfile(): PlayerProfile {
    return {
      credits: this.profile.credits,
      ownedCarIds: [...this.profile.ownedCarIds],
      selectedCarId: this.profile.selectedCarId,
    };
  }

  public getCredits(): number {
    return this.profile.credits;
  }

  public isCarOwned(carId: string): boolean {
    return this.profile.ownedCarIds.includes(carId);
  }

  public getSelectedCarId(): string {
    return this.profile.selectedCarId;
  }

  public selectCar(carId: string): boolean {
    if (!this.isCarOwned(carId)) return false;
    if (this.profile.selectedCarId === carId) return true;
    this.profile = {
      ...this.profile,
      selectedCarId: carId,
    };
    this.persist(this.profile);
    this.emit();
    return true;
  }

  public purchaseCar(carId: string): PurchaseResult {
    const entry = CAR_CATALOG.find((c) => c.id === carId);
    if (!entry) {
      return { ok: false, reason: 'not_found' };
    }
    if (this.isCarOwned(carId)) {
      return { ok: false, reason: 'already_owned' };
    }
    if (this.profile.credits < entry.priceCr) {
      return { ok: false, reason: 'insufficient_credits' };
    }

    this.profile = {
      credits: this.profile.credits - entry.priceCr,
      ownedCarIds: [...this.profile.ownedCarIds, entry.id],
      selectedCarId: getCarById(entry.id).id,
    };
    this.persist(this.profile);
    this.emit();
    return { ok: true };
  }

  public awardCredits(amount: number): number {
    if (!Number.isFinite(amount) || amount <= 0) return this.profile.credits;
    this.profile = {
      ...this.profile,
      credits: this.profile.credits + Math.round(amount),
    };
    this.persist(this.profile);
    this.emit();
    return this.profile.credits;
  }

  public onChange(listener: (profile: PlayerProfile) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
