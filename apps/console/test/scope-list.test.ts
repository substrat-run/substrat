import { describe, expect, it } from 'vitest';
import type { Scope, ScopeId, StaleScope, Tenant, TenantId } from '@substrat-run/contracts';
import {
  NO_FILTERS,
  filterScopes,
  groupFindings,
  readFilters,
  readLastUse,
  readSort,
  archiveWindowNote,
  ownExpiryNote,
  backupRefusal,
  backupRetention,
  backupExpiry,
  childrenOf,
  scopeExpiry,
  sayMoment,
  writeFilters,
  type ScopeFilters,
} from '../src/lib/scope-list';

const acme = { id: 't1' as TenantId, slug: 'acme', name: 'Acme', status: 'active' } as Tenant;
const nordan = { id: 't2' as TenantId, slug: 'nordan', name: 'Nordan', status: 'suspended' } as Tenant;
const tenants = new Map([acme, nordan].map((t) => [t.id, t]));

const scope = (slug: string, over: Partial<Scope> = {}): Scope =>
  ({
    id: slug as ScopeId, slug, name: slug, tenantId: acme.id, status: 'active', vertical: 'todo', kind: 'main', jurisdiction: 'global',
    parentScopeId: null, forkedFrom: null, expiresAt: null, archivedAt: null, archivedFromStatus: null, ...over,
  }) as Scope;

const fleet = [
  scope('live'),
  scope('preview', { forkedFrom: 'live' as ScopeId, kind: 'preview' }),
  scope('copy', { forkedFrom: 'live' as ScopeId, kind: 'archive' }),
  scope('paused', { status: 'suspended' }),
  scope('cascaded', { tenantId: nordan.id, vertical: 'shop' }),
  scope('gone', { status: 'archived', archivedAt: '2026-12-01T00:00:00.000Z' as Scope['archivedAt'] }),
  scope('erased', { status: 'reaped' }),
];
const findings = new Map<ScopeId, StaleScope[]>([['copy' as ScopeId, [{ finding: 'no-expiry' } as StaleScope]]]);
const shown = (f: Partial<ScopeFilters>) => filterScopes(fleet, { ...NO_FILTERS, ...f }, { tenants, findings }).rows.map((s) => s.slug);

describe('filterScopes', () => {
  it('pauses only the stale filter until a report is available', () => {
    const f = { ...NO_FILTERS, kind: 'preview', stale: 'idle' } as const;
    expect(filterScopes(fleet, f, { tenants, findings: null }).rows).toEqual([fleet[1]]);
    expect(filterScopes(fleet, f, { tenants, findings: new Map() }).rows).toEqual([]);
  });

  it('keeps unlisted report entries separate from selectable rows', () => {
    const live = { scopeId: fleet[0]!.id, tenantId: acme.id, finding: 'idle' } as StaleScope;
    const missing = { ...live, scopeId: 'missing' as ScopeId };
    const other = { ...live, tenantId: nordan.id };
    expect(groupFindings(fleet, [live, missing, other])).toEqual({
      findings: new Map([[live.scopeId, [live]]]), unlisted: [missing, other],
    });
  });

  it('shows what is neither archived nor reaped by default, and says what it hides', () => {
    const { rows, hidden } = filterScopes(fleet, NO_FILTERS, { tenants, findings });
    expect(rows.map((s) => s.slug)).toEqual(['live', 'copy', 'preview', 'paused', 'cascaded']);
    expect(hidden).toEqual({ total: 2, by: [{ label: 'archived', count: 1 }, { label: 'reaped', count: 1 }] });
  });

  it.each<[Partial<ScopeFilters>, string[]]>([
    [{ status: 'suspended' }, ['paused', 'cascaded']],
    [{ status: 'archived' }, ['gone']],
    [{ status: 'reaped' }, ['erased']],
    [{ tenant: 'nordan' }, ['cascaded']],
    [{ app: 'shop' }, ['cascaded']],
    [{ kind: 'preview' }, ['preview']],
    [{ kind: 'copy' }, ['copy']],
    [{ stale: 'any' }, ['copy']],
    [{ stale: 'idle' }, []],
    [{ q: 'NORDAN/casc' }, ['cascaded']],
  ])('%o', (f, slugs) => expect(shown(f)).toEqual(slugs));
});

describe('the URL', () => {
  it('carries the filters and the sort there and back, beside params that are not its own', () => {
    const f: ScopeFilters = { q: 'a b', status: 'all', tenant: 'acme', app: 'acme/todo', kind: 'copy', stale: 'idle' };
    const search = `?${writeFilters('?actor=me&q=old', f, { header: 'Last used', order: 'desc' })}`;
    expect(readFilters(search)).toEqual(f);
    expect(readSort(search, ['Name', 'Last used'])).toEqual({ header: 'Last used', order: 'desc' });
    expect(new URLSearchParams(search).get('actor')).toBe('me');
  });

  it('is clean at the defaults, and reads a value it does not know as no filter', () => {
    expect(writeFilters('', NO_FILTERS, null)).toBe('');
    expect(readFilters('?status=nope&kind=x&stale=y')).toEqual(NO_FILTERS);
    expect(readFilters('?stale=constructor')).toEqual(NO_FILTERS);
    expect(readFilters('?stale=__proto__')).toEqual(NO_FILTERS);
    expect(readFilters('?stale=any').stale).toBe('any');
    expect(readSort('?sort=nope', ['Name'])).toBeNull();
  });
});

describe('scope backups and retention', () => {
  const unset = { archivedScopeDays: null, scopeBackupDays: null };
  const zero = { archivedScopeDays: 0, scopeBackupDays: 0 };
  const policy = { archivedScopeDays: 30, scopeBackupDays: 30 };
  const early = '2026-12-15T00:00:00.000Z';
  const later = '2026-12-31T00:00:00.000Z';
  const copy = { tenantId: 't', scopeId: 's', vertical: null, capturedAt: '2026-12-01T00:00:00.000Z', size: 12, tables: 1 };

  it('only offers backups for scopes with data in the supported jurisdiction', () => {
    expect(fleet.filter(s => !backupRefusal(s)).map(s => s.slug)).toEqual(['live', 'preview', 'copy', 'paused', 'cascaded', 'gone']);
    expect(backupRefusal(scope('pinned', { jurisdiction: 'eu' }))).toMatch(/pinned to EU/);
    expect(backupRefusal(scope('empty', { status: 'archived', archivedFromStatus: 'provisioning' }))).toBeTruthy();
  });

  it('shows unreaped children of this parent only', () => {
    const child = scope('child', { parentScopeId: fleet[0]!.id });
    expect(childrenOf([...fleet, child, { ...child, tenantId: nordan.id }, { ...child, status: 'reaped' }], fleet[0]!)).toEqual([child]);
  });

  it('distinguishes immediate cleanup, unset windows and an unknown policy', () => {
    expect(backupRetention(zero)).toMatch(/next sweep/);
    expect(backupRetention(unset)).toMatch(/No age limit/);
    expect(backupRetention(null)).toMatch(/unknown/);
    expect(backupRetention({ ...zero, scopeBackupDays: 10 } as never)).toMatch(/Copies are kept less than the 30 days a retention reap needs/);
    expect(backupRetention({ ...zero, scopeBackupDays: 30 } as never)).not.toMatch(/30 days a retention reap needs/);
    expect(backupRetention(zero)).toMatch(/Copies are kept less than the 30 days/);
    expect(backupExpiry(copy, zero)).toBe('Next sweep');
    expect(backupExpiry(copy, unset)).toBe('No expiry set');
    expect(backupExpiry(copy, null)).toBe('Unknown');
    expect(scopeExpiry(fleet[5]!, unset)).toMatch(/No archive expiry/);
    expect(scopeExpiry(fleet[5]!, null)).toMatch(/unknown/);
    expect(scopeExpiry(fleet[0]!, zero)).toBeNull();
  });

  it('keeps undated addresses and separates age eligibility from copy expiry', () => {
    const named = { ...copy, capturedAt: 'latest-manual-copy' };
    expect(sayMoment(named.capturedAt)).toBe(named.capturedAt);
    expect(backupExpiry(named, zero)).toBe('Age unknown');
    expect(backupExpiry(named, policy)).toBe('Age unknown');
    expect(backupExpiry({ ...named, expiresAt: early }, zero)).toBe(`Age unknown · copy expires ${sayMoment(early)}`);
    expect(backupExpiry({ ...named, expiresAt: early }, unset)).toBe(sayMoment(early));
    expect(backupExpiry({ ...copy, expiresAt: 'invalid' }, policy)).toBe('Unknown');
  });

  it('preserves a copy expiry when archive retention exceeds the date range', () => {
    const excessive = { ...policy, archivedScopeDays: 100_000_000 };
    expect(scopeExpiry(fleet[5]!, excessive)).toBe('Archive date unknown');
    const preview = { ...fleet[5]!, kind: 'preview' as const, expiresAt: early as Scope['expiresAt'] };
    expect(scopeExpiry(preview, excessive)).toBe(`Archive date unknown · copy expires ${sayMoment(early)}`);
  });

  it('shows the earlier of the actual expiry and the age policy', () => {
    expect(backupExpiry({ ...copy, expiresAt: early }, policy)).toBe(sayMoment(early));
    expect(backupExpiry({ ...copy, expiresAt: '2027-01-01T00:00:00.000Z' }, policy)).toBe(sayMoment(later));
    const preview = { ...fleet[5]!, kind: 'preview' as const, expiresAt: early as Scope['expiresAt'] };
    expect(scopeExpiry(preview, policy)).toContain(sayMoment(early));
    expect(scopeExpiry(fleet[5]!, policy)).toContain(sayMoment(later));
    expect(scopeExpiry({ ...preview, status: 'active' }, null)).toContain(sayMoment(early));
  });
});

describe('readLastUse', () => {
  const row = (scopeId: string, day: string, requests = 1) => ({ scopeId, day, requests });
  const api = (...answers: { truncated: boolean; rows: unknown[] }[]) => ({ readRequestRollup: () => Promise.resolve(answers.shift()) }) as never;

  it('keeps the newest day with a request', async () => {
    const rows = [row('a', '2026-12-01'), row('a', '2026-12-09'), row('a', '2026-12-10', 0)];
    expect(await readLastUse(api({ truncated: false, rows }))).toEqual(new Map([['a', '2026-12-09']]));
  });

  it('asks about a week when a month is cut, and shows nothing when that is cut too', async () => {
    const cut = { truncated: true, rows: [row('a', '2026-12-01')] };
    expect(await readLastUse(api(cut, { truncated: false, rows: [row('b', '2026-12-10')] }))).toEqual(new Map([['b', '2026-12-10']]));
    expect(await readLastUse(api(cut, cut))).toBeNull();
  });
});

describe('the archive dialog says the real retention window', () => {
  it.each([
    [30, 'Left archived for 30 days, it is erased by the sweep once a copy taken after the archive stands; the sweep takes none.'],
    [1, 'Left archived for 1 day, it is erased by the sweep once a copy taken after the archive stands; the sweep takes none.'],
    [null, 'This platform sets no window: an archived scope is kept until it is reaped by hand.'],
    [undefined, 'The archive window could not be read: this platform may erase an archived scope after some days, once a copy taken after the archive stands.'],
  ])('%j', (days, sentence) => expect(archiveWindowNote(days)).toBe(sentence));
});

describe('the archive dialog names a preview or fork\'s own expiry', () => {
  const future = new Date(Date.now() + 86_400_000).toISOString();
  const past = new Date(Date.now() - 86_400_000).toISOString();
  it.each([
    [{ kind: 'preview', forkedFrom: null, expiresAt: future }, /^This preview has its own expiry, .+: it is erased then, even if the archive window is longer or unset, with no copy taken first; the copies it already has are given an end 30 days on\.$/],
    [{ kind: 'standard', forkedFrom: 'a', expiresAt: past }, /^This fork has its own expiry, .+, which has passed: the sweep erases it whatever the archive window says, with no copy taken first; the copies it already has are given an end 30 days on\.$/],
    [{ kind: 'standard', forkedFrom: null, expiresAt: future }, /^$/],
    [{ kind: 'preview', forkedFrom: null, expiresAt: null }, /^$/],
  ])('%j', (scope, sentence) => expect(ownExpiryNote(scope)).toMatch(sentence));
});
