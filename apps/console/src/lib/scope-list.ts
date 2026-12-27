import { isPrimaryScope, retentionReapDueAt, snapshotReapDueAt } from '@substrat-run/kernel';
import type { HostnameBinding, Scope, ScopeBackup, ScopeId, StaleScope, StaleScopeFindingKind, Tenant, TenantId } from '@substrat-run/contracts';
import type { PlatformRetention } from '@substrat-run/control-plane-api/browser';
import type { Api } from './api';
import type { TableSort } from '../components';
import { effectiveStatus, isSuspended, scopeHandle, statusLabel, type EffectiveStatus } from './fleet';

/**
 * What the Scopes page shows and what may be done to a row, as pure functions over the walked
 * directory. The view holds no rule of its own: the dialog, the buttons' counts and the runner all
 * ask the same eligibility.
 */

// -- filters, as the URL carries them -----------------------------------------

export type StatusFilter = 'active' | 'suspended' | 'archived' | 'reaped' | 'all';
/** A scope is one of three things: the install itself, a preview of it, or a kept copy of its data. */
export type ScopeShape = 'primary' | 'preview' | 'copy';

export interface ScopeFilters {
  q: string;
  status: StatusFilter;
  /** A tenant's slug: what a person can read in a link. */
  tenant: string;
  app: string;
  kind: ScopeShape | '';
  /** One finding of the stale-scopes report, or any of them. */
  stale: StaleScopeFindingKind | 'any' | '';
}

export const NO_FILTERS: ScopeFilters = { q: '', status: 'active', tenant: '', app: '', kind: '', stale: '' };

export const STALE_LABEL: Record<StaleScopeFindingKind, string> = {
  'tenant-not-active': 'Tenant not active',
  'vertical-gone': 'App gone',
  unreachable: 'Unreachable',
  'stuck-provisioning': 'Stuck provisioning',
  'no-expiry': 'Copy with no expiry',
  'expired-not-reaped': 'Expired, not erased',
  'archived-undated': 'Archived, undated',
  idle: 'Idle',
};

const STATUSES: readonly string[] = ['active', 'suspended', 'archived', 'reaped', 'all'];
const SHAPES: readonly string[] = ['primary', 'preview', 'copy'];
/** Every search param the page owns. `navPath` drops them when another view is opened. */
export const SCOPE_PARAMS = ['q', 'status', 'tenant', 'app', 'kind', 'stale', 'sort'] as const;

/** The filters a URL names. A value nothing knows reads as no filter rather than as an empty list. */
export function readFilters(search: string): ScopeFilters {
  const p = new URLSearchParams(search);
  const one = <T extends string>(key: string, known: (v: string) => boolean, none: T): T => {
    const v = p.get(key);
    return v !== null && known(v) ? (v as T) : none;
  };
  return {
    q: p.get('q') ?? '',
    status: one<StatusFilter>('status', (v) => STATUSES.includes(v), 'active'),
    tenant: p.get('tenant') ?? '',
    app: p.get('app') ?? '',
    kind: one<ScopeShape | ''>('kind', (v) => SHAPES.includes(v), ''),
    stale: one<ScopeFilters['stale']>('stale', (v) => v === 'any' || Object.hasOwn(STALE_LABEL, v), ''),
  };
}

/** `?sort=tenant`, or `?sort=-tenant` the other way round. */
export function readSort(search: string, headers: readonly string[]): TableSort | null {
  const raw = new URLSearchParams(search).get('sort') ?? '';
  const desc = raw.startsWith('-');
  const header = headers.find((h) => sortKey(h) === raw.slice(desc ? 1 : 0));
  return header ? { header, order: desc ? 'desc' : 'asc' } : null;
}

const sortKey = (header: string) => header.toLowerCase().replace(/\s+/g, '-');

/** `search` with the page's own params replaced, and everybody else's (`?actor=`) kept. */
export function writeFilters(search: string, f: ScopeFilters, sort: TableSort | null): string {
  const p = new URLSearchParams(search);
  for (const key of SCOPE_PARAMS) p.delete(key);
  for (const key of ['q', 'status', 'tenant', 'app', 'kind', 'stale'] as const) {
    if (f[key] !== NO_FILTERS[key]) p.set(key, f[key]);
  }
  if (sort) p.set('sort', `${sort.order === 'desc' ? '-' : ''}${sortKey(sort.header)}`);
  return p.toString();
}

export function shapeOf(s: Pick<Scope, 'forkedFrom' | 'kind'>): ScopeShape {
  if (isPrimaryScope(s)) return 'primary';
  return s.kind === 'preview' ? 'preview' : 'copy';
}

/** `active` is every scope that is not on its way out: a suspended or half-made one is still there to deal with. */
function passesStatus(eff: EffectiveStatus, want: StatusFilter): boolean {
  const gone = eff === 'archived' || eff === 'archiving';
  switch (want) {
    case 'all':
      return true;
    case 'active':
      return !gone && eff !== 'reaped';
    case 'suspended':
      return isSuspended(eff);
    case 'archived':
      return gone;
    case 'reaped':
      return eff === 'reaped';
  }
}

export interface FilteredScopes {
  rows: Scope[];
  /** What the filters leave out, by status, so the page can say what it is not showing. */
  hidden: { total: number; by: { label: string; count: number }[] };
}

export function groupFindings(scopes: readonly Scope[], report: readonly StaleScope[]) {
  const directory = new Map(scopes.map(s => [s.id, s.tenantId]));
  const findings = new Map<ScopeId, StaleScope[]>();
  const unlisted: StaleScope[] = [];
  for (const f of report) {
    if (directory.get(f.scopeId) !== f.tenantId) unlisted.push(f);
    else findings.set(f.scopeId, [...(findings.get(f.scopeId) ?? []), f]);
  }
  return { findings, unlisted };
}

export function filterScopes(
  scopes: readonly Scope[],
  f: ScopeFilters,
  at: { tenants: Map<TenantId, Tenant>; findings: Map<ScopeId, StaleScope[]> | null },
): FilteredScopes {
  const needle = f.q.trim().toLowerCase();
  const rows: Scope[] = [];
  const hidden = new Map<string, number>();
  for (const s of scopes) {
    const eff = effectiveStatus(s, at.tenants.get(s.tenantId));
    const found = at.findings?.get(s.id) ?? [];
    const shown =
      passesStatus(eff, f.status) &&
      (f.tenant === '' || at.tenants.get(s.tenantId)?.slug === f.tenant) &&
      (f.app === '' || s.vertical === f.app) &&
      (f.kind === '' || shapeOf(s) === f.kind) &&
      (at.findings === null || f.stale === '' || (f.stale === 'any' ? found.length > 0 : found.some((x) => x.finding === f.stale))) &&
      (needle === '' ||
        `${s.name} ${scopeHandle(s, at.tenants)} ${at.tenants.get(s.tenantId)?.name ?? ''} ${s.vertical ?? ''} ${s.kind} ${s.id}`
          .toLowerCase()
          .includes(needle));
    if (shown) rows.push(s);
    else hidden.set(statusLabel(eff).toLowerCase(), (hidden.get(statusLabel(eff).toLowerCase()) ?? 0) + 1);
  }
  // By handle, and a preview or a copy right after the scope it was made from.
  const byId = new Map(scopes.map((s) => [s.id, s]));
  const home = (s: Scope) => scopeHandle((s.forkedFrom && byId.get(s.forkedFrom)) || s, at.tenants);
  rows.sort((a, b) => home(a).localeCompare(home(b)) || Number(!!a.forkedFrom) - Number(!!b.forkedFrom) || a.slug.localeCompare(b.slug));
  return {
    rows,
    hidden: {
      total: scopes.length - rows.length,
      by: [...hidden].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count),
    },
  };
}

// -- what may be done -----------------------------------------------------------

export function backupRefusal(s: Pick<Scope, 'status' | 'archivedFromStatus' | 'jurisdiction'>): string | null {
  if (s.jurisdiction !== 'global') return `pinned to ${s.jurisdiction.toUpperCase()}, and the backup store is outside it`;
  return s.status === 'active' || s.status === 'suspended' || (s.status === 'archived' && s.archivedFromStatus !== 'provisioning')
    ? null : 'holds no data';
}

export function childrenOf(scopes: readonly Scope[], parent: Scope): Scope[] {
  return scopes.filter(s => s.tenantId === parent.tenantId && s.parentScopeId === parent.id && s.status !== 'reaped');
}

export function hostnamesByScope(hostnames: readonly HostnameBinding[]): Map<ScopeId, string[]> {
  const m = new Map<ScopeId, string[]>();
  for (const h of hostnames) m.set(h.scopeId, [...(m.get(h.scopeId) ?? []), h.hostname]);
  return m;
}

// -- retention ---------------------------------------------------------------

const MOMENT = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
export const sayMoment = (iso: string): string => Number.isFinite(Date.parse(iso)) ? MOMENT.format(new Date(iso)) : iso;

export function backupRetention(retention: PlatformRetention | null): string {
  const days = retention?.scopeBackupDays;
  if (days === undefined) return 'Backup retention is unknown.';
  if (days === null) return 'No age limit is set for a living scope’s backups. A deleted scope’s go within 30 days.';
  // A reap keeps a scope's copies 30 days (K-84), so a retention reap can rest only on a copy this window leaves that long.
  const short = days < 30 ? ' Copies are kept less than the 30 days a retention reap needs, so no archived scope is erased by the archive window until this is 30 or more, or unset.' : '';
  if (days === 0) return `The next sweep can remove this backup.${short}`;
  return `Manual backups are eligible for removal after ${days} ${days === 1 ? 'day' : 'days'}.${short}`;
}

/** A copy's own expiry can precede the platform-wide pruning window. */
export function backupExpiry(b: ScopeBackup, retention: PlatformRetention | null): string {
  const days = retention?.scopeBackupDays;
  const expiry = b.expiresAt ? Date.parse(b.expiresAt) : Infinity;
  if (Number.isNaN(expiry)) return 'Unknown';
  if (days === undefined) return b.expiresAt ? `Policy unknown · copy expires ${sayMoment(b.expiresAt)}` : 'Unknown';
  if (days === null) return b.expiresAt ? sayMoment(b.expiresAt) : 'No expiry set';
  // Older copies can be addressed by a name that the age sweep cannot date.
  const due = new Date(Date.parse(b.capturedAt) + days * DAY_MS).getTime();
  if (!Number.isFinite(due)) return b.expiresAt ? `Age unknown · copy expires ${sayMoment(b.expiresAt)}` : 'Age unknown';
  if (days === 0) return 'Next sweep';
  return MOMENT.format(Math.min(expiry, due));
}

/** Actual eligibility only. An active scope has no archive clock. */
export function scopeExpiry(scope: Scope, retention: PlatformRetention | null): string | null {
  if (scope.status === 'reaped') return null;
  const copy = snapshotReapDueAt(scope);
  if (scope.status !== 'archived') return copy ? `Expires ${sayMoment(copy)}` : null;
  if (!retention) return copy ? `Retention unknown · copy expires ${sayMoment(copy)}` : 'Archive retention unknown';
  const days = retention.archivedScopeDays;
  if (days !== null && (!scope.archivedAt || !Number.isFinite(new Date(Date.parse(scope.archivedAt) + days * DAY_MS).getTime()))) {
    return copy ? `Archive date unknown · copy expires ${sayMoment(copy)}` : 'Archive date unknown';
  }
  const archive = retentionReapDueAt(scope, days ?? undefined);
  const first = [copy, archive].filter((at): at is string => at !== null).sort((a, b) => Date.parse(a) - Date.parse(b))[0];
  if (!first) return retention.archivedScopeDays === null ? 'No archive expiry set' : 'Archive date unknown';
  return `Eligible for erasure from ${sayMoment(first)}`;
}

// -- what the list shows beside the directory -----------------------------------

const DAY_MS = 86_400_000;

/** How many days a finding has been true, as the daily report has seen it. */
export const daysFound = (f: Pick<StaleScope, 'firstSeen' | 'lastSeen'>): number =>
  Math.floor((Date.parse(f.lastSeen) - Date.parse(f.firstSeen)) / DAY_MS) + 1;

/**
 * The newest day each scope answered a routed request, over the last month. The read is cut at 5000
 * rows, oldest day first, so a cut one lacks exactly the days asked for: a fleet too large for a month
 * is asked about the last week, and one too large for that answers null, which shows no column.
 */
export async function readLastUse(api: Pick<Api, 'readRequestRollup'>, now: Date = new Date()): Promise<Map<ScopeId, string> | null> {
  const read = (days: number) =>
    api.readRequestRollup({ since: new Date(now.getTime() - days * DAY_MS).toISOString().slice(0, 10), until: now.toISOString().slice(0, 10), limit: 5000 });
  let reading = await read(31);
  if (reading.truncated) reading = await read(7);
  if (reading.truncated) return null;
  const newest = new Map<ScopeId, string>();
  for (const row of reading.rows) {
    if (row.requests > 0 && row.day > (newest.get(row.scopeId) ?? '')) newest.set(row.scopeId, row.day);
  }
  return newest;
}

/**
 * The sentence for a scope's own expiry (a preview, or a fork, that has one): the sweep erases it at that moment
 * whatever the archive window says, and takes no copy first. Empty for any other scope.
 */
export function ownExpiryNote(scope: { kind: string; forkedFrom: string | null; expiresAt: string | null }): string {
  if (scope.expiresAt === null || (scope.forkedFrom === null && scope.kind !== 'preview')) return '';
  const when = sayMoment(scope.expiresAt);
  return Date.parse(scope.expiresAt) <= Date.now()
    ? `This ${scope.forkedFrom === null ? 'preview' : 'fork'} has its own expiry, ${when}, which has passed: the sweep erases it whatever the archive window says, with no copy taken first; the copies it already has are given an end 30 days on.`
    : `This ${scope.forkedFrom === null ? 'preview' : 'fork'} has its own expiry, ${when}: it is erased then, even if the archive window is longer or unset, with no copy taken first; the copies it already has are given an end 30 days on.`;
}

/**
 * What the archive dialog says of the retention window: the real one, and that its erase waits for a copy the sweep
 * does not take. `null` is a platform that sets none; `undefined` is a read that has not answered (or failed), which
 * says nothing of the window.
 */
export function archiveWindowNote(days: number | null | undefined): string {
  if (days === undefined) return 'The archive window could not be read: this platform may erase an archived scope after some days, once a copy taken after the archive stands.';
  return days !== null
    ? `Left archived for ${days} day${days === 1 ? '' : 's'}, it is erased by the sweep once a copy taken after the archive stands; the sweep takes none.`
    : 'This platform sets no window: an archived scope is kept until it is reaped by hand.';
}
