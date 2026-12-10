import { describe, expect, it } from 'vitest';
import type { PeerGrantsStatusEntry, Scope, TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import {
  declaredCallLine,
  declaredCallNeedsAttention,
  declaredCallState,
  peerChoicesOf,
  targetScopeOf,
} from '../src/peers.js';

/**
 * The install disclosure's rule (#1706), tested where it is pure.
 *
 * Two properties carry the feature. **A target the tenant has not installed is never an
 * error** — declaring a call on an app you do not run is the ordinary state of a freshly
 * installed vertical, and a panel that cries about it is a panel nobody believes when it
 * later says "switched off". And **a position nobody could read is never `allowed`** — the
 * same rule the server and the console hold, for the same reason.
 */

const TENANT_ID = ulid() as TenantId;
const TENANT = { id: TENANT_ID, slug: 't-abc' };
const CALLER = 'acme/board-room';

/** Each scope a second after the last, so which install is earliest (the home scope, #3625) is fixed. */
let provisioned = Date.parse('2026-12-01T00:00:00.000Z');
const scope = (over: Partial<Scope> = {}): Scope =>
  ({
    id: ulid(),
    tenantId: TENANT_ID,
    vertical: 'acme/crm',
    status: 'active',
    kind: 'primary',
    forkedFrom: null,
    parentScopeId: null,
    createdAt: new Date((provisioned += 1000)).toISOString(),
    ...over,
  }) as unknown as Scope;

const entry = (over: Partial<PeerGrantsStatusEntry> = {}): PeerGrantsStatusEntry =>
  ({ vertical: CALLER, calls: 'on', switchedOff: null, ...over }) as unknown as PeerGrantsStatusEntry;

describe('targetScopeOf', () => {
  it('resolves the tenant’s one live primary instance', () => {
    const s = scope();
    expect(targetScopeOf([s], TENANT, 'acme/crm')).toEqual({ scopeId: s.id });
  });

  it('resolves this tenant\'s pinned install (`<tenantSlug>/<slug>`) for the bare slug a manifest declares, never another tenant\'s prefix', () => {
    const s = scope({ vertical: 't-abc/crm' });
    expect(targetScopeOf([s], TENANT, 'crm')).toEqual({ scopeId: s.id });
    expect(peerChoicesOf([s], TENANT, 'crm')).toEqual([{ scopeId: s.id, name: s.name }]);
    expect(targetScopeOf([s], { id: TENANT_ID, slug: null }, 'crm')).toBeNull();
    const foreign = scope({ vertical: 'acme/crm' });
    expect(targetScopeOf([foreign], TENANT, 'crm')).toBeNull();
    expect(peerChoicesOf([foreign], TENANT, 'crm')).toEqual([]);
  });

  it('is null when the tenant runs none of that vertical', () => {
    expect(targetScopeOf([], TENANT, 'acme/crm')).toBeNull();
    expect(targetScopeOf([scope({ vertical: 'acme/ledger' })], TENANT, 'acme/crm')).toBeNull();
  });

  it('never resolves a preview, a fork or a suspended instance — the panel cannot claim a target a call would not reach', () => {
    expect(targetScopeOf([scope({ kind: 'preview' })], TENANT, 'acme/crm')).toBeNull();
    expect(targetScopeOf([scope({ status: 'suspended' })], TENANT, 'acme/crm')).toBeNull();
  });

  it('two live instances reach the home scope, the earliest install (K-64, #3625)', () => {
    const home = scope();
    const later = scope();
    expect(targetScopeOf([later, home], TENANT, 'acme/crm')).toEqual({ scopeId: home.id });
  });

  it('a suspended home leaves the other installs ambiguous, as a call reads them, and is never offered as a choice', () => {
    const home = scope({ status: 'suspended' });
    const [b, c] = [scope(), scope()];
    expect(targetScopeOf([home, b, c], TENANT, 'acme/crm')).toEqual({ ambiguous: true, count: 2 });
    expect(peerChoicesOf([home, b, c], TENANT, 'acme/crm').map((x) => x.scopeId)).toEqual([b.id, c.id]);
  });

  it('offers a child scope only to a binding made for a contract, and never by name (D-94)', () => {
    const home = scope();
    const store = scope({ parentScopeId: home.id });
    expect(peerChoicesOf([home, store], TENANT, 'acme/crm').map((x) => x.scopeId)).toEqual([home.id]);
    expect(peerChoicesOf([home, store], TENANT, 'acme/crm', true).map((x) => x.scopeId)).toEqual([home.id, store.id]);
    expect(targetScopeOf([home, store], TENANT, 'acme/crm')).toEqual({ scopeId: home.id });
    expect(targetScopeOf([home, store], TENANT, 'acme/crm', store.id, false, true)).toEqual({ scopeId: store.id });
    expect(targetScopeOf([home, store], TENANT, 'acme/crm', store.id)).toEqual({ boundUnavailable: true });
  });

  it('another tenant’s scope is not this tenant’s instance', () => {
    expect(targetScopeOf([scope({ tenantId: ulid() as TenantId })], TENANT, 'acme/crm')).toBeNull();
  });
});

describe('declaredCallState', () => {
  it('keeps an old explicit choice visible after the caller stops declaring its target', () => {
    const row = { state: 'not-declared' as const, vertical: 'acme/crm' };
    expect(declaredCallLine(row)).toMatch(/old binding can be cleared/);
    expect(declaredCallNeedsAttention(row)).toBe(false);
  });
  const s = scope();
  const target = { scopeId: s.id };

  it('a target the tenant does not run reads as not installed, plainly', () => {
    const state = declaredCallState({ vertical: 'acme/crm', caller: CALLER, target: null, entries: [] });
    expect(state).toEqual({ state: 'not-installed', vertical: 'acme/crm' });
    // The sentence a tenant reads, and the thing this whole rule is for: it must not sound
    // like a fault, and it must not be flagged for action.
    expect(declaredCallLine(state)).toBe(
      'Not installed here — this app declares it calls acme/crm, and you do not run one.',
    );
    expect(declaredCallNeedsAttention(state)).toBe(false);
  });

  it('two live instances are disclosed as ambiguous, never as absent', () => {
    const state = declaredCallState({
      vertical: 'acme/crm',
      caller: CALLER,
      target: { ambiguous: true, count: 2 },
      entries: [],
    });
    expect(state).toEqual({ state: 'ambiguous', vertical: 'acme/crm', count: 2 });
    expect(declaredCallLine(state)).toMatch(/2 active instances/);
    expect(declaredCallNeedsAttention(state)).toBe(true);
  });

  it('installed and admitted reads as allowed', () => {
    const state = declaredCallState({ vertical: 'acme/crm', caller: CALLER, target, entries: [entry()] });
    expect(state).toEqual({ state: 'allowed', vertical: 'acme/crm', scopeId: s.id });
    expect(declaredCallNeedsAttention(state)).toBe(false);
  });

  it('switched off carries who, when and why — the lever was pulled on purpose', () => {
    const switchedOff = { actor: ulid(), reason: 'leaking', at: '2026-09-22T19:00:00.000Z' };
    const state = declaredCallState({
      vertical: 'acme/crm',
      caller: CALLER,
      target,
      entries: [entry({ calls: 'off', switchedOff } as Partial<PeerGrantsStatusEntry>)],
    });
    expect(state).toMatchObject({ state: 'switched-off', scopeId: s.id, switchedOff });
    expect(declaredCallLine(state)).toMatch(/refuses this app's calls until you let it back in/);
  });

  it('a pinned caller finds the grants stored under its bare declared name (#2263)', () => {
    const state = declaredCallState({
      vertical: 'acme/crm',
      caller: 'tenant-a/board-room',
      tenantSlug: 'tenant-a',
      target,
      entries: [entry({ vertical: 'board-room' })],
    });
    expect(state.state).toBe('allowed');
    // Another tenant's prefix is not this caller.
    expect(
      declaredCallState({ vertical: 'acme/crm', caller: 'other/board-room', tenantSlug: 'tenant-a', target, entries: [entry({ vertical: 'board-room' })] }).state,
    ).toBe('no-grant');
  });

  it('a target that grants this app nothing is its own state, not "switched off"', () => {
    // Different facts: `off` somebody did and restoring undoes; `ungranted`/absent means the
    // target's manifest never declared this peer. Showing the second as the first sends a
    // tenant to restore a switch nobody pulled.
    for (const entries of [[], [entry({ calls: 'ungranted' } as Partial<PeerGrantsStatusEntry>)]]) {
      const state = declaredCallState({ vertical: 'acme/crm', caller: CALLER, target, entries });
      expect(state.state).toBe('no-grant');
      expect(declaredCallNeedsAttention(state)).toBe(true);
      // #2263: an install that predates the declaring version is the other cause, and has a lever.
      expect(declaredCallLine(state)).toMatch(/predates the version that does[\s\S]*substrat scope provision/);
    }
  });

  it('a position that could not be read is never allowed', () => {
    for (const input of [
      { entries: null, readError: null },
      { entries: [entry()], readError: 'the deployment predates the peer switch (#1706)' },
    ]) {
      const state = declaredCallState({ vertical: 'acme/crm', caller: CALLER, target, ...input });
      expect(state.state).toBe('unreadable');
      expect(declaredCallNeedsAttention(state)).toBe(true);
    }
  });

  it('the read is matched by CALLER, so another app’s position is never borrowed', () => {
    const state = declaredCallState({
      vertical: 'acme/crm',
      caller: CALLER,
      target,
      entries: [entry({ vertical: 'acme/somebody-else' } as Partial<PeerGrantsStatusEntry>)],
    });
    expect(state.state).toBe('no-grant');
  });
});
