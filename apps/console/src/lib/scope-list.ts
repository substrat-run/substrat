import { isPrimaryScope, retentionReapDueAt, snapshotReapDueAt } from '@substrat-run/kernel';
import type { HostnameBinding, Scope, ScopeId, StaleScope, StaleScopeFindingKind, Tenant, TenantId } from '@substrat-run/contracts';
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
    stale: one<ScopeFilters['stale']>('stale', (v) => v === 'any' || v in STALE_LABEL, ''),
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

export function filterScopes(
  scopes: readonly Scope[],
  f: ScopeFilters,
  at: { tenants: Map<TenantId, Tenant>; findings: Map<ScopeId, StaleScope[]> },
): FilteredScopes {
  const needle = f.q.trim().toLowerCase();
  const rows: Scope[] = [];
  const hidden = new Map<string, number>();
  for (const s of scopes) {
    const eff = effectiveStatus(s, at.tenants.get(s.tenantId));
    const found = at.findings.get(s.id) ?? [];
    const shown =
      passesStatus(eff, f.status) &&
      (f.tenant === '' || at.tenants.get(s.tenantId)?.slug === f.tenant) &&
      (f.app === '' || s.vertical === f.app) &&
      (f.kind === '' || shapeOf(s) === f.kind) &&
      (f.stale === '' || (f.stale === 'any' ? found.length > 0 : found.some((x) => x.finding === f.stale))) &&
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

/** The three acts the list offers on many rows. Erasing for good is never one of them. */
export type BulkScopeAction = 'backup' | 'delete' | 'restore';

/**
 * Why the server would refuse `action` on this scope, or null when it would take it. Judged on the
 * STORED status, not the effective one: a scope under a suspended tenant is stored `active`, and
 * archiving it is legal.
 */
export function refusal(
  action: BulkScopeAction | 'erase' | 'load',
  s: Pick<Scope, 'status' | 'archivedFromStatus' | 'jurisdiction'>,
): string | null {
  const live = s.status === 'active' || s.status === 'suspended';
  switch (action) {
    case 'delete':
      if (live || s.status === 'provisioning') return null;
      return s.status === 'reaped' ? 'already deleted for good' : 'already deleted';
    case 'restore':
    case 'erase':
      if (s.status === 'archived') return null;
      return s.status === 'reaped' ? 'deleted for good, so there is nothing left to restore' : 'not deleted';
    // Nothing to copy, and nothing to replace, in a scope whose data was never made or is gone.
    case 'backup':
      if (s.jurisdiction !== 'global') return `pinned to ${s.jurisdiction.toUpperCase()}, and the backup store is outside it`;
      return live || (s.status === 'archived' && s.archivedFromStatus !== 'provisioning') ? null : 'holds no data';
    case 'load':
      return live || s.status === 'archived' ? null : 'holds no data to replace';
  }
}

/** A scope's children: archived with it, and erased before it. */
export function childrenOf(scopes: readonly Scope[], parent: Pick<Scope, 'id'>): Scope[] {
  return scopes.filter((s) => s.parentScopeId === parent.id);
}

/**
 * The order a run takes the scopes in. Children before parents, since archiving a parent takes its
 * children along and one already archived would then be refused. Restoring is the other way round: no
 * child comes back while its parent is deleted.
 */
export function runOrder(action: BulkScopeAction, scopes: readonly Scope[]): Scope[] {
  const children = scopes.filter((s) => s.parentScopeId !== null);
  const parents = scopes.filter((s) => s.parentScopeId === null);
  return action === 'restore' ? [...parents, ...children] : [...children, ...parents];
}

export function hostnamesByScope(hostnames: readonly HostnameBinding[]): Map<ScopeId, string[]> {
  const m = new Map<ScopeId, string[]>();
  for (const h of hostnames) m.set(h.scopeId, [...(m.get(h.scopeId) ?? []), h.hostname]);
  return m;
}

// -- until when -----------------------------------------------------------------

/** How long a deleted scope can be restored: to a date, until somebody erases it, or not known here. */
export type RestorableUntil = { kind: 'until'; at: string } | { kind: 'kept' } | { kind: 'unknown' };

/**
 * When the platform's own sweep erases a scope that is archived, or that is archived now. Two clocks
 * can do it, and the earlier one wins: the archive retention, and a copy's own expiry, which runs
 * whether the copy is archived or not.
 */
export function restorableUntil(s: Scope, retention: PlatformRetention | null, now: Date = new Date()): RestorableUntil {
  const archived = s.status === 'archived' ? s : { status: 'archived' as const, archivedAt: now.toISOString() as Scope['archivedAt'] };
  const expiry = snapshotReapDueAt(s);
  const aged = retention ? retentionReapDueAt(archived, retention.archivedScopeDays ?? undefined) : null;
  const first = [expiry, aged].filter((at): at is string => at !== null).sort()[0];
  if (!retention) return { kind: 'unknown' };
  return first === undefined ? { kind: 'kept' } : { kind: 'until', at: first };
}

const DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const MOMENT = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** A day as a person says it, in the reader's own zone. */
export const sayDay = (iso: string): string => DAY.format(new Date(iso));
export const sayMoment = (iso: string): string => MOMENT.format(new Date(iso));

export function sayUntil(until: RestorableUntil): string {
  if (until.kind === 'until') return `until ${sayDay(until.at)}`;
  return until.kind === 'kept' ? 'until somebody erases it' : 'for a while (this control plane did not say how long)';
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
