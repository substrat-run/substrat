import type { Tenant } from '@substrat-run/contracts';
import type { PlatformRetention } from '@substrat-run/control-plane-api/browser';
import { sayMoment } from './scope-list';

const DAY_MS = 86_400_000;

/**
 * What a team marked for deletion is waiting for, in one sentence. The mark is reversible and destroys
 * nothing; the data goes only when a person presses Reap now, or when the platform's window for it runs out.
 * With no window set the second never happens, and the page says so instead of leaving a team in
 * `deleting` with no sign of what ends it.
 */
export function deletionNote(tenant: Pick<Tenant, 'status' | 'deletingAt'>, retention: PlatformRetention | null, nowMs: number): string | null {
  if (tenant.status !== 'deleting') return null;
  const marked = tenant.deletingAt ? Date.parse(tenant.deletingAt) : NaN;
  const ago = Number.isFinite(marked) ? `marked for deletion ${plural(Math.max(0, Math.floor((nowMs - marked) / DAY_MS)))} ago` : 'marked for deletion, date not recorded';
  const days = retention?.deletedTenantDays;
  if (days === undefined) return `${ago}; the window for deleting it is unknown`;
  if (days === null) return `${ago}; deleted only when a person presses Reap now, no window set`;
  if (!Number.isFinite(marked)) return `${ago}; the window never reaps it, only a person pressing Reap now`;
  return `${ago}; deleted from ${sayMoment(new Date(marked + days * DAY_MS).toISOString())}, or when a person presses Reap now`;
}

const plural = (n: number): string => (n === 1 ? '1 day' : `${n} days`);
