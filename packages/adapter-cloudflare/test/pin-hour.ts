import { vi } from 'vitest';

/**
 * Freeze the clock (`Date` only, which the scope objects of this pool read too) at the half hour of the UTC hour
 * now running, a day ahead (so no real alarm falls due). A take, or an alarm prune's judgement, is decided against the scope's own prune hour, and a
 * scope is picked by the hour its test starts in: a file that ran across the turn of an hour took outside it
 * (`handedOver: false`, one CI run that crossed 15:00:00). Frozen at :30, no run crosses one. Timers keep
 * their own clock, so nothing here waits. Call `unpinHour` in `afterAll`.
 */
export function pinHour(): void {
  const n = new Date();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate(), n.getUTCHours(), 30, 0, 0) + 86_400_000);
}

export function unpinHour(): void {
  vi.useRealTimers();
}
