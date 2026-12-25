import type { TrackingResult } from './yamato-tracking-core.js';

const MINUTE = 60_000;

export class TrackingCache {
  private readonly entries = new Map<string, { value: TrackingResult; expires: number }>();

  constructor(private readonly now = Date.now, private readonly maxEntries = 1000) {}

  get(number: string): TrackingResult | undefined {
    const entry = this.entries.get(number);
    if (!entry) return;
    this.entries.delete(number);
    if (entry.expires <= this.now()) return;
    this.entries.set(number, entry);
    return { ...structuredClone(entry.value), cached: true };
  }

  put(value: TrackingResult): void {
    const number = value.tracking_number;
    if (!number || (value.error && value.status !== 'not_found')) return;
    const ttl = value.status === 'delivered' ? 1440 : value.status === 'not_found' ? 60 : 30;
    this.entries.delete(number);
    this.entries.set(number, { value: structuredClone(value), expires: this.now() + ttl * MINUTE });
    if (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next();
      if (!oldest.done) this.entries.delete(oldest.value);
    }
  }
}
