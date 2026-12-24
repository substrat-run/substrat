/**
 * The peer door (#1706), against both adapters — one vertical of a tenant calling another's
 * operations through the platform, as `{ vertical, scope }`.
 *
 * Every "this is safe because…" the door claims is a test here, next to its positive twin: the
 * same call as a principal who holds the key, or the same peer on the call it IS allowed, so a
 * refusal cannot pass by refusing everything.
 *
 * - **Declared, or nothing.** The keys a peer holds are exactly the ones the target's manifest
 *   declared (`peers`), seated at provisioning; an undeclared vertical, and an operation off the
 *   allowlist, are refused at the door (`forbidden`, no K-35 row). A receive-only peer
 *   (`operations: []`) holds its key and invokes nothing.
 * - **On the spine as itself.** Every event and every denial names `{ vertical, scope }`.
 * - **Revocation is the next call.** The per-(scope, peer) kill switch refuses a stub obtained
 *   before it, answers `peerCovers` with nothing held, and survives a re-provision.
 * - **Tenant-bound.** The door fails closed on a (tenant, scope) pair that does not match, and
 *   the resolution only ever searches the tenant it is given.
 * - **No person crosses.** The door takes no principal; a peer cannot mint a capability (the verb
 *   that needs a person to vouch for it); its idempotency keys are its own instance's.
 *
 * The caller's LIVENESS (a live primary instance of its vertical) is the platform's gate, not the
 * door's — the local broker's suite (adapter-sqlite) and the router hold it.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  errorCodeOf,
  permissionKey,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type PermissionKey,
  type PrincipalId,
  type ScopeId,
  type TenantId,
  type VerticalCaller,
} from '@substrat-run/contracts';
import { previewScopeSlug, seatedContractsOf, seatedEntitlementsOf, ulid, type ScopeHost } from '@substrat-run/kernel';
import { fixtureVersion } from './fixture-version.js';
import { heldVersion } from './held-migrations.js';
import type { ScopeHostFixture } from './scope-host-suite.js';
import { expectAnswered, expectSettledUnknown, withEmptyOutcomeError, withRefusedOutcome, type AdminRowFault } from './switch-audit-fault.js';
import { PEER_BARE, PEER_CALLER, PEER_LISTENER, peerMod } from './modules.js';

const READ = permissionKey.parse('peer:read');
const WRITE = permissionKey.parse('peer:write');
const ADMIN = permissionKey.parse('peer:admin');

interface OutboxRow {
  actor: string;
  authorization: string | null;
  operation: string | null;
  entity_id: string;
}
interface DenialRow {
  actor: string;
  permission: string;
  operation: string | null;
}
interface TupleRow {
  subject: string;
  relation: string;
  object: string;
  revoked_at: string | null;
}

/** The refusal a promise settles with, or `undefined` when it resolved. */
const refusal = (p: Promise<unknown>): Promise<unknown> =>
  p.then(
    () => undefined,
    (e: unknown) => e,
  );

/**
 * The peer suite's fixture: a host, and (#2030) a way to give a peer a TENANT-level grant. No
 * platform verb writes one yet — peer grants are seated per scope — so each adapter writes the
 * directory's tenant tuple itself, the one the day such a verb lands will write.
 */
export interface PeerFixture extends ScopeHostFixture, AdminRowFault {
  seatTenantGrant(tenantId: TenantId, subject: string, permission: PermissionKey): Promise<void>;
}

export function peerContractSuite(adapterName: string, makeFixture: () => Promise<PeerFixture>): void {
  describe(`peer door (#1706): ${adapterName}`, () => {
    let fixture: PeerFixture;
    let host: ScopeHost;
    const staff = platformActorId.parse(ulid());
    const t = tenantId.parse(ulid());
    const u = tenantId.parse(ulid()); // another tenant
    const s = scopeId.parse(ulid()); // the target instance, in t
    const su = scopeId.parse(ulid()); // an instance in u
    const alice: PrincipalId = principalId.parse(ulid()); // holds every key, tenant-wide
    const callerScope = scopeId.parse(ulid()); // the calling instance (another vertical's scope)
    const secondCaller = scopeId.parse(ulid()); // a second instance of the same calling vertical
    const caller: VerticalCaller = { vertical: PEER_CALLER, scope: callerScope };
    const listener: VerticalCaller = { vertical: PEER_LISTENER, scope: scopeId.parse(ulid()) };
    const reason = 'incident: the caller is misbehaving';

    const asAlice = (scope: ScopeId = s) => host.getScope(alice, t, scope);
    const asPeer = (c: VerticalCaller = caller, scope: ScopeId = s, tenant = t) => host.getVerticalScope(c, tenant, scope);
    const outbox = async () => (await asAlice()).invoke<OutboxRow[]>('peer/outbox');
    const denials = async () => (await asAlice()).invoke<DenialRow[]>('peer/denials');
    const tuples = async () => (await asAlice()).invoke<TupleRow[]>('peer/tuples');
    const covers = (vertical: string, keys = [READ, WRITE, ADMIN]) => host.peerCovers(t, s, vertical, keys);
    const held = async (vertical: string) =>
      (await covers(vertical)).filter((c) => c.held).map((c) => c.permission);
    const off = (vertical = PEER_CALLER) =>
      host.admin.revokeFromPeer(staff, { vertical, node: { tenantId: t, scopeId: s }, reason });
    const on = (vertical = PEER_CALLER) =>
      host.admin.restoreToPeer(staff, { vertical, node: { tenantId: t, scopeId: s }, reason: 'resolved' });

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      host.registerModule(peerMod);
      for (const [tenant, scope, slug] of [
        [t, s, 'peer-t'],
        [u, su, 'peer-u'],
      ] as const) {
        await host.admin.createTenant(staff, { id: tenant, slug: `${slug}-${tenant.slice(-8).toLowerCase()}`, name: slug });
        await host.admin.grantEntitlement(staff, tenant, 'peer');
        await host.provisionScope(staff, { tenantId: tenant, scopeId: scope });
        await host.admin.activateScope(staff, tenant, scope);
        await host.admin.defineRole(staff, tenant, {
          key: 'owner',
          permissions: [READ, WRITE, ADMIN],
          source: 'vertical',
        });
      }
      await host.admin.assignRole(staff, { principalId: alice, roleKey: 'owner', node: { tenantId: t, scopeId: null } });
    });

    afterAll(async () => {
      await fixture.cleanup();
    });

    describe('declared, or nothing', () => {
      it('provisioning seats exactly the declared keys, per peer, and nothing for an undeclared one', async () => {
        const live = (await tuples())
          .filter((r) => r.revoked_at === null)
          .map((r) => `${r.subject} ${r.relation} ${r.object}`);
        expect(live.sort()).toEqual(
          [
            `vertical:${PEER_CALLER} granted:peer:read scope:${s}`,
            `vertical:${PEER_CALLER} granted:peer:write scope:${s}`,
            `vertical:${PEER_LISTENER} granted:peer:read scope:${s}`,
            `vertical:${PEER_BARE} granted:peer:read scope:${s}`,
          ].sort(),
        );
      });

      it('an allowlisted operation runs as the peer — the event names { vertical, scope }', async () => {
        const peer = await asPeer();
        await expect(peer.invoke('peer/note', { id: 'n-peer', body: 'from the board room' })).resolves.toEqual({
          id: 'n-peer',
        });
        const row = (await outbox()).find((r) => r.entity_id === 'n-peer')!;
        expect(JSON.parse(row.actor)).toEqual({ vertical: PEER_CALLER, scope: callerScope });
        expect(row.operation).toBe('peer/note');
        // K-34: authorized by the declared key, recorded like any other authorization.
        expect(JSON.parse(row.authorization ?? '[]')).toEqual([expect.objectContaining({ permission: WRITE })]);
      });

      it('twin: the same write by a person is recorded as that person', async () => {
        await (await asAlice()).invoke('peer/note', { id: 'n-alice', body: 'from alice' });
        const row = (await outbox()).find((r) => r.entity_id === 'n-alice')!;
        expect(JSON.parse(row.actor)).toBe(alice);
      });

      it('a read through a declared key sees the scope', async () => {
        const notes = await (await asPeer()).invoke<{ id: string }[]>('peer/list');
        expect(notes.map((n) => n.id)).toEqual(expect.arrayContaining(['n-alice', 'n-peer']));
      });

      it('an allowlisted operation checking an UNDECLARED key is a K-35 denial against the peer', async () => {
        const err = await refusal((await asPeer()).invoke('peer/admin'));
        expect(errorCodeOf(err)).toBe('permission_denied');
        const row = (await denials()).find((d) => d.operation === 'peer/admin')!;
        expect(JSON.parse(row.actor)).toEqual({ vertical: PEER_CALLER, scope: callerScope });
        expect(row.permission).toBe(ADMIN);
      });

      it('twin: a person holding that key runs it', async () => {
        await expect((await asAlice()).invoke('peer/admin')).resolves.toEqual({ admin: true });
      });

      it('an operation OFF the allowlist is refused at the door — forbidden, and no K-35 row', async () => {
        const before = (await denials()).length;
        const err = await refusal((await asPeer()).invoke('peer/off-list'));
        expect(errorCodeOf(err)).toBe('forbidden');
        expect((await denials()).length).toBe(before);
      });

      it('twin: a person reaches that operation', async () => {
        await expect((await asAlice()).invoke('peer/off-list')).resolves.toEqual({ reached: true });
      });

      it('a vertical the target never declared is refused at the door, whatever it asks for', async () => {
        const stranger: VerticalCaller = { vertical: 'acme/stranger', scope: callerScope };
        for (const op of ['peer/list', 'peer/note', 'peer/off-list']) {
          expect(errorCodeOf(await refusal((await asPeer(stranger)).invoke(op, { id: 'x', body: 'x' })))).toBe(
            'forbidden',
          );
        }
        expect(await held('acme/stranger')).toEqual([]);
      });

      // #2252: the platform hands the door `tenantSlug` — the directory's, for the tenant it
      // authenticated the call in — so a caller pushed pinned to that tenant meets the bare slug
      // the target declares, and is recorded and seated under that declared name.
      it('a pinned caller meets a bare declaration only with its own tenant\'s slug', async () => {
        const slug = `peer-t-${t.slice(-8).toLowerCase()}`;
        const pinned: VerticalCaller = { vertical: `${slug}/${PEER_BARE}`, scope: callerScope, tenantSlug: slug };
        await expect((await asPeer(pinned)).invoke('peer/list')).resolves.toEqual(expect.any(Array));
        // It is the bare entry it met: that entry's allowlist, not another peer's.
        expect(errorCodeOf(await refusal((await asPeer(pinned)).invoke('peer/note', { id: 'p', body: 'p' })))).toBe('forbidden');
        // Another tenant's listed vertical of that name is not the declared peer.
        const foreign: VerticalCaller = { vertical: `peer-u/${PEER_BARE}`, scope: callerScope, tenantSlug: slug };
        expect(errorCodeOf(await refusal((await asPeer(foreign)).invoke('peer/list')))).toBe('forbidden');
        // Without the platform's slug the door matches exactly, as a door predating it does.
        const unslugged: VerticalCaller = { vertical: pinned.vertical, scope: pinned.scope };
        expect(errorCodeOf(await refusal((await asPeer(unslugged)).invoke('peer/list')))).toBe('forbidden');
        // A declaration naming the caller's registered spelling still wins: `acme/board-room` in a
        // tenant slugged `acme` keeps its own entry (and its allowlist), not the bare one.
        await expect((await asPeer({ ...caller, tenantSlug: 'acme' })).invoke('peer/note', { id: 'n-exact', body: 'exact' }))
          .resolves.toEqual({ id: 'n-exact' });
      });

      it('a receive-only peer (`operations: []`) holds its key and invokes nothing', async () => {
        expect(await held(PEER_LISTENER)).toEqual([READ]);
        for (const op of ['peer/list', 'peer/note']) {
          expect(errorCodeOf(await refusal((await asPeer(listener)).invoke(op, { id: 'y', body: 'y' })))).toBe(
            'forbidden',
          );
        }
      });

      it('peerCovers answers the checker’s own view, key by key', async () => {
        expect(await covers(PEER_CALLER)).toEqual([
          { permission: READ, held: true },
          { permission: WRITE, held: true },
          { permission: ADMIN, held: false },
        ]);
      });
    });

    describe('revocation is the next call: the per-(scope, peer) kill switch', () => {
      it('OFF refuses a stub obtained BEFORE it, and every key reads as not held', async () => {
        const early = await asPeer();
        await expect(early.invoke('peer/list')).resolves.toBeDefined();
        const result = await off();
        expect(result).toMatchObject({ vertical: PEER_CALLER, calls: 'off', changed: true });
        expect([...result.permissions].sort()).toEqual([READ, WRITE]);
        expect(errorCodeOf(await refusal(early.invoke('peer/list')))).toBe('forbidden');
        expect(errorCodeOf(await refusal((await asPeer()).invoke('peer/list')))).toBe('forbidden');
        expect(await held(PEER_CALLER)).toEqual([]);
      });

      it('is per peer: the receive-only peer keeps its key', async () => {
        expect(await held(PEER_LISTENER)).toEqual([READ]);
      });

      it('a re-provision does not seat a switched-off peer back', async () => {
        await host.provisionScope(staff, { tenantId: t, scopeId: s });
        expect(await held(PEER_CALLER)).toEqual([]);
        expect(errorCodeOf(await refusal((await asPeer()).invoke('peer/list')))).toBe('forbidden');
      });

      it('a repeat OFF changes nothing and says so', async () => {
        await expect(off()).resolves.toMatchObject({ calls: 'off', changed: false, permissions: [] });
      });

      it('restoreToPeer gives back exactly what OFF took, and the peer calls again', async () => {
        const result = await on();
        expect(result).toMatchObject({ vertical: PEER_CALLER, calls: 'on', changed: true });
        expect([...result.permissions].sort()).toEqual([READ, WRITE]);
        expect(await held(PEER_CALLER)).toEqual([READ, WRITE]);
        await expect((await asPeer()).invoke('peer/list')).resolves.toBeDefined();
      });

      it('a switch for a peer the scope never held writes nothing and says not_found', async () => {
        expect(errorCodeOf(await refusal(off('acme/stranger')))).toBe('not_found');
        expect((await tuples()).some((r) => r.subject === 'vertical:acme/stranger')).toBe(false);
      });
    });

    /**
     * The switch's READ half (#1706) — what a tenant is shown about "which of my other apps
     * may call into here". It must answer from the same predicate the door refuses on, or a
     * tenant reads `on` for a peer whose next call is refused; the ordering below runs the
     * switch and the read against each other rather than asserting the read alone.
     */
    describe('the status read', () => {
      const statusOf = async (vertical: string) =>
        (await host.admin.peerGrantsStatus(staff, { tenantId: t, scopeId: s })).find((p) => p.vertical === vertical);

      it('lists every declared peer as on, with no explanation to give', async () => {
        const all = await host.admin.peerGrantsStatus(staff, { tenantId: t, scopeId: s });
        expect(all).toEqual([
          { vertical: PEER_CALLER, calls: 'on', switchedOff: null },
          { vertical: PEER_LISTENER, calls: 'on', switchedOff: null },
          { vertical: PEER_BARE, calls: 'on', switchedOff: null },
        ]);
      });

      it('a peer the scope holds no row for is absent, not reported', async () => {
        expect(await statusOf('acme/stranger')).toBeUndefined();
      });

      it('OFF shows as off, and names who, when and why — while the peer keeps its row', async () => {
        await off();
        const entry = await statusOf(PEER_CALLER);
        expect(entry).toMatchObject({ vertical: PEER_CALLER, calls: 'off' });
        expect(entry?.switchedOff).toMatchObject({ actor: staff, reason: expect.any(String) });
        expect(entry?.switchedOff?.at).toEqual(expect.any(String));
        // The read and the door agree, which is the whole point of sharing the predicate.
        expect(errorCodeOf(await refusal((await asPeer()).invoke('peer/list')))).toBe('forbidden');
      });

      it('is per peer: the other one is untouched and still explains nothing', async () => {
        expect(await statusOf(PEER_LISTENER)).toEqual({
          vertical: PEER_LISTENER,
          calls: 'on',
          switchedOff: null,
        });
      });

      it('ON clears the explanation with the position — a stale reason is worse than none', async () => {
        await on();
        expect(await statusOf(PEER_CALLER)).toEqual({ vertical: PEER_CALLER, calls: 'on', switchedOff: null });
        await expect((await asPeer()).invoke('peer/list')).resolves.toBeDefined();
      });
    });

    /**
     * #2029: the switch is recorded OUTSIDE the scope, in the directory, as the schedule switch is
     * (#1674) — so a scope whose storage lost the marker (a restore of a dump taken before the
     * switch was pulled) is switched off again by the unit that loads it, not left admitting the
     * peer until an operator notices.
     */
    describe('the record outlives the scope’s storage (#2029)', () => {
      it('a restore of a dump from before the OFF keeps the peer refused, and the re-assert finds it off', async () => {
        const before = await host.admin.exportScope(staff, t, s);
        await off();
        await host.restoreScope(staff, t, s, before);
        expect(await held(PEER_CALLER)).toEqual([]);
        expect(errorCodeOf(await refusal((await asPeer()).invoke('peer/list')))).toBe('forbidden');
        const reasserted = await host.admin.reassertSystemSwitches(staff, { tenantId: t, scopeId: s });
        expect(reasserted).toEqual([{ vertical: PEER_CALLER, held: true, changed: false }]);
        // The other peer was never switched, and the record names nothing for it.
        expect(await held(PEER_LISTENER)).toEqual([READ]);
      });

      it('ON gives it back, and a restore after that leaves the peer admitted', async () => {
        await on();
        expect(await held(PEER_CALLER)).toEqual([READ, WRITE]);
        const before = await host.admin.exportScope(staff, t, s);
        await host.restoreScope(staff, t, s, before);
        await expect((await asPeer()).invoke('peer/list')).resolves.toBeDefined();
        expect(await host.admin.reassertSystemSwitches(staff, { tenantId: t, scopeId: s })).toEqual([]);
      });

      it('twin: a switch for a peer the scope never held records nothing, so nothing is re-asserted', async () => {
        expect(errorCodeOf(await refusal(off('acme/stranger')))).toBe('not_found');
        expect(await host.admin.peerSwitchCarry(staff, { tenantId: t, scopeId: s })).toEqual({ switchedOffPeers: [], tenantHeldPeers: [], fences: {} });
      });
    });

    describe('tenant-bound', () => {
      it('the door fails closed on a scope of another tenant, named under this one', async () => {
        // K-3's pair check — the confinement this whole door rests on, so the test pins the
        // CODE and not merely "something threw" (#1714 review). `not_found` on both adapters:
        // a scope of another tenant reads exactly as one that does not exist.
        for (const refused of [refusal(asPeer(caller, su, t)), refusal(host.peerCovers(t, su, PEER_CALLER, [READ]))]) {
          const err = await refused;
          expect(errorCodeOf(err)).toBe('not_found');
          expect(String((err as Error).message)).toMatch(/unknown scope/);
        }
      });

      it('twin: that scope, under its own tenant, is a door like any other', async () => {
        await expect((await asPeer(caller, su, u)).invoke('peer/list')).resolves.toEqual([]);
      });
    });

    describe('no person crosses', () => {
      it('a peer cannot mint a capability — the verb that needs a person to vouch for it', async () => {
        const err = await refusal((await asPeer()).invoke('peer/share', { id: 'n-peer' }));
        expect(String((err as Error | undefined)?.message)).toMatch(/only a principal may mint/);
      });

      it('twin: the person who holds the key mints one', async () => {
        await expect((await asAlice()).invoke('peer/share', { id: 'n-peer' })).resolves.toMatchObject({
          id: expect.any(String),
        });
      });

      it('every record a peer call left names the peer, never a person', async () => {
        const peerRows = (await outbox()).filter((r) => typeof JSON.parse(r.actor) !== 'string');
        expect(peerRows.length).toBeGreaterThan(0);
        for (const row of peerRows) expect(JSON.parse(row.actor)).toMatchObject({ vertical: PEER_CALLER });
        for (const d of (await denials()).filter((d) => d.operation === 'peer/admin')) {
          expect(JSON.parse(d.actor)).toMatchObject({ vertical: PEER_CALLER });
        }
      });

      it('an idempotency key is the calling INSTANCE’s: a second instance’s same key is not a replay', async () => {
        const first = await asPeer();
        await first.invoke('peer/note', { id: 'idem-1', body: 'one' }, { idempotencyKey: 'k-1' });
        // Same instance, same key, same request → a replay: nothing new is written.
        await first.invoke('peer/note', { id: 'idem-1', body: 'one' }, { idempotencyKey: 'k-1' });
        expect((await outbox()).filter((r) => r.entity_id === 'idem-1')).toHaveLength(1);
        // A SECOND instance of the same vertical choosing the same key is a different caller.
        const second = await asPeer({ vertical: PEER_CALLER, scope: secondCaller });
        await second.invoke('peer/note', { id: 'idem-2', body: 'two' }, { idempotencyKey: 'k-1' });
        const row = (await outbox()).find((r) => r.entity_id === 'idem-2')!;
        expect(JSON.parse(row.actor)).toEqual({ vertical: PEER_CALLER, scope: secondCaller });
      });
    });

    describe('an outcome row the log cannot take (#2089)', () => {
      const where = (action: 'revokeFromPeer' | 'restoreToPeer', operationId: string) => ({ tenantId: t, scopeId: s, action, operationId });

      it("a refusal whose row is refused still answers its own not_found, logs the operation, and the settle closes it unknown", async () => {
        const { settled, unrecorded } = await withRefusedOutcome(fixture, s, 'refused', () => off('acme/stranger'));
        expect(errorCodeOf((settled as PromiseRejectedResult).reason)).toBe('not_found');
        expect(unrecorded).toEqual([
          { flow: 'peer-switch', operationId: expect.any(String), phase: 'refused', auditError: expect.stringMatching(/test fault/) },
        ]);
        await expectSettledUnknown(host, staff, where('revokeFromPeer', unrecorded[0]!.operationId as string), {
          vertical: 'acme/stranger',
          calls: 'off',
        });
      });

      it('a failed directory write keeps its own error when its failed row is refused, and settles unknown', async () => {
        const latestOperation = async () =>
          ((await host.admin.auditLog(staff, { tenantId: t, scopeId: s, action: 'revokeFromPeer', order: 'desc', limit: 1 }))[0]!.after as {
            operationId: string;
          }).operationId;
        const liftRecord = await fixture.refuseSwitchRecord(s, 'peer');
        try {
          const { settled, unrecorded } = await withRefusedOutcome(fixture, s, 'failed', () => off(PEER_LISTENER));
          expect(settled.status).toBe('rejected');
          expect(String((settled as PromiseRejectedResult).reason)).toMatch(/peer switch record was refused/);
          expect(unrecorded).toEqual([
            { flow: 'peer-switch', operationId: expect.any(String), phase: 'failed', auditError: expect.stringMatching(/test fault/) },
          ]);
          const operationId = unrecorded[0]!.operationId as string;
          expect(await latestOperation()).toBe(operationId);
          await expectSettledUnknown(host, staff, where('revokeFromPeer', operationId), {
            vertical: PEER_LISTENER,
            calls: 'off',
          });

          // Twin: the same directory error with a writable failed row has an answered intent.
          const twin = await withRefusedOutcome(fixture, s, 'applied', () => off(PEER_LISTENER));
          expect(String((twin.settled as PromiseRejectedResult).reason)).toMatch(/peer switch record was refused/);
          expect(twin.unrecorded).toEqual([]);
          await expectAnswered(host, staff, where('revokeFromPeer', await latestOperation()), 'failed');
        } finally {
          await liftRecord();
        }
      });

      it('an empty outcome-write error still warns after the switch moves', async () => {
        const result = await withEmptyOutcomeError(() => off(PEER_LISTENER));
        expect(result.auditWarning).toBe('the switch completed, but its outcome could not be written to the admin log: ');
        expect(await held(PEER_LISTENER)).toEqual([]);
        await expectSettledUnknown(host, staff, where('revokeFromPeer', result.operationId), { vertical: PEER_LISTENER, calls: 'off' });
        await on(PEER_LISTENER);
      });

      it('a switch that moved but whose applied row is refused answers success with auditWarning, and the settle closes it unknown', async () => {
        const { settled, unrecorded } = await withRefusedOutcome(fixture, s, 'applied', () => off(PEER_LISTENER));
        const result = (settled as PromiseFulfilledResult<Awaited<ReturnType<typeof off>>>).value;
        expect(result).toMatchObject({
          vertical: PEER_LISTENER,
          calls: 'off',
          changed: true,
          auditWarning: expect.stringMatching(/^the switch completed, but its outcome could not be written to the admin log: .*test fault/),
        });
        expect(await held(PEER_LISTENER)).toEqual([]);
        expect(unrecorded).toEqual([
          { flow: 'peer-switch', operationId: result.operationId, phase: 'applied', auditError: expect.stringMatching(/test fault/) },
        ]);
        await expectSettledUnknown(host, staff, where('revokeFromPeer', result.operationId), { vertical: PEER_LISTENER, calls: 'off' });

        // Twin: the restore's applied row lands — no warning, nothing to settle.
        const restored = await on(PEER_LISTENER);
        expect(restored).not.toHaveProperty('auditWarning');
        await expectAnswered(host, staff, where('restoreToPeer', restored.operationId), 'applied');
      });
    });
  });

  /**
   * #2030: a peer whose ONLY authority on a scope is a tenant-level `vertical:` grant. The scope
   * here is provisioned before the host registers the peer's module, so provisioning seated none
   * of its keys — the scope holds no row for it at all — and the tenant grant is what admits it.
   * The switch must still turn it off there: the directory says the tenant holds the grant
   * (`tenantHeld`), and OFF writes the scope's marker with nothing to tombstone.
   */
  describe(`peer door, tenant-level authority only (#2030): ${adapterName}`, () => {
    let fixture: PeerFixture;
    let host: ScopeHost;
    const staff = platformActorId.parse(ulid());
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    const other = scopeId.parse(ulid());
    const caller: VerticalCaller = { vertical: PEER_CALLER, scope: scopeId.parse(ulid()) };
    const node = (scope: ScopeId = s) => ({ tenantId: t, scopeId: scope });
    const asPeer = (scope: ScopeId = s) => host.getVerticalScope(caller, t, scope);
    const heldBy = async (vertical: string, scope: ScopeId = s) =>
      (await host.peerCovers(t, scope, vertical, [READ])).filter((c) => c.held).map((c) => c.permission);

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      await host.admin.createTenant(staff, { id: t, slug: `peer-tw-${t.slice(-8).toLowerCase()}`, name: 'tenant-wide' });
      await host.admin.grantEntitlement(staff, t, 'peer');
      for (const scope of [s, other]) await host.provisionScope(staff, { tenantId: t, scopeId: scope });
      // Registered AFTER the seat, so neither scope holds a row for either peer.
      host.registerModule(peerMod);
      for (const scope of [s, other]) await host.admin.activateScope(staff, t, scope);
    });

    afterAll(async () => {
      await fixture.cleanup();
    });

    it('twin first: no row here and no tenant grant — or only ANOTHER peer’s — is not_found, recording nothing', async () => {
      const offCaller = () =>
        refusal(host.admin.revokeFromPeer(staff, { vertical: PEER_CALLER, node: node(), reason: 'r' }));
      expect(errorCodeOf(await offCaller())).toBe('not_found');
      await fixture.seatTenantGrant(t, `vertical:${PEER_LISTENER}`, READ);
      expect(errorCodeOf(await offCaller())).toBe('not_found');
      expect(await host.admin.peerSwitchCarry(staff, node())).toEqual({ switchedOffPeers: [], tenantHeldPeers: [], fences: {} });
      expect(errorCodeOf(await refusal((await asPeer()).invoke('peer/list')))).toBe('permission_denied');
    });

    it('the tenant grant admits the peer on a scope that holds no row for it', async () => {
      await fixture.seatTenantGrant(t, `vertical:${PEER_CALLER}`, READ);
      await expect((await asPeer()).invoke('peer/list')).resolves.toEqual([]);
      expect(await heldBy(PEER_CALLER)).toEqual([READ]);
    });

    it('OFF holds it there: the marker is written, nothing is tombstoned, and the peer is refused', async () => {
      const result = await host.admin.revokeFromPeer(staff, { vertical: PEER_CALLER, node: node(), reason: 'incident' });
      expect(result).toMatchObject({ vertical: PEER_CALLER, calls: 'off', changed: true, permissions: [] });
      expect(errorCodeOf(await refusal((await asPeer()).invoke('peer/list')))).toBe('forbidden');
      expect(await heldBy(PEER_CALLER)).toEqual([]);
      expect(await host.admin.peerSwitchCarry(staff, node())).toEqual({
        switchedOffPeers: [PEER_CALLER],
        tenantHeldPeers: [PEER_CALLER],
        fences: { [PEER_CALLER]: expect.any(String) },
      });
    });

    it('is per peer and per scope: another peer, and the same peer on another scope, are still admitted', async () => {
      expect(await heldBy(PEER_LISTENER)).toEqual([READ]);
      await expect((await asPeer(other)).invoke('peer/list')).resolves.toEqual([]);
    });

    it('ON gives the tenant grant back on that scope, and a repeat ON still holds', async () => {
      await expect(
        host.admin.restoreToPeer(staff, { vertical: PEER_CALLER, node: node(), reason: 'resolved' }),
      ).resolves.toMatchObject({ calls: 'on', changed: true, permissions: [] });
      await expect((await asPeer()).invoke('peer/list')).resolves.toEqual([]);
      await expect(
        host.admin.restoreToPeer(staff, { vertical: PEER_CALLER, node: node(), reason: 'again' }),
      ).resolves.toMatchObject({ calls: 'on', changed: false });
    });
  });
}

/**
 * `HostAdmin.resolveVerticalInstance` (#1706) — the directory's half, against both adapters: the
 * kernel's one rule (same tenant, primary, active, parentless; of several, the home scope) over each
 * adapter's own directory.
 */
export function verticalResolutionContractSuite(
  adapterName: string,
  makeFixture: () => Promise<ScopeHostFixture>,
  /**
   * D-83 with D-89: whether this host binds a named environment from production's contract bindings. The
   * hosted directory does only where the tenant's reconciles run from its alarm (`RECONCILE_OWNER`), and
   * otherwise binds an environment for no contract (`ENVIRONMENT_CONTRACT_BINDINGS_WAIT`): `false` holds it
   * to that fail-closed answer, production's own bindings unchanged.
   */
  options: { environmentContractBindings?: boolean } = {},
): void {
  const environmentBound = options.environmentContractBindings ?? true;
  describe(`vertical instance resolution (#1706): ${adapterName}`, () => {
    let fixture: ScopeHostFixture;
    let host: ScopeHost;
    const staff = platformActorId.parse(ulid());
    const t = tenantId.parse(ulid());
    const u = tenantId.parse(ulid());
    // A vertical slug no other suite binds a scope to, so the answer is this suite's alone.
    const slug = `acme/resolve-${t.slice(-6).toLowerCase()}`;
    const other = `acme/other-${t.slice(-6).toLowerCase()}`;

    const scope = async (tenant: typeof t, extra: Record<string, unknown> = {}, activate = true) => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: tenant, scopeId: s, vertical: slug, ...extra });
      if (activate) await host.admin.activateScope(staff, tenant, s);
      return s;
    };

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      for (const tenant of [t, u]) {
        await host.admin.createTenant(staff, {
          id: tenant,
          slug: `resolve-${tenant.slice(-10).toLowerCase()}`,
          name: 'Resolve',
        });
      }
    });

    afterAll(async () => {
      await fixture.cleanup();
    });

    it('not installed: nothing of that vertical in the tenant', async () => {
      await expect(host.admin.resolveVerticalInstance(t, slug)).resolves.toEqual({
        outcome: 'not-installed',
        tenantId: t,
        vertical: slug,
      });
    });

    let primary: ScopeId;
    it('a preview, a fork and a still-provisioning scope are never the instance', async () => {
      await scope(t, { kind: 'preview' });
      const source = await scope(u); // a fork's source, in the OTHER tenant so it does not count here
      await scope(t, { forkedFrom: source, forkedAt: new Date().toISOString() });
      const pending = await scope(t, {}, false);
      expect((await host.admin.resolveVerticalInstance(t, slug)).outcome).toBe('not-installed');
      // It would be the app's home scope in the tenant (the earliest live install, #3625), and is not
      // what the cases below are about.
      await host.admin.archiveScope(staff, t, pending);
    });

    it('twin: one primary, active scope resolves — and only in its own tenant', async () => {
      primary = await scope(t);
      await expect(host.admin.resolveVerticalInstance(t, slug)).resolves.toEqual({
        outcome: 'resolved',
        instance: { tenantId: t, scopeId: primary, vertical: slug },
      });
      // `u` holds the fork source — a primary, active instance of the same vertical — and `t`
      // never sees it, nor `u` the one in `t`.
      const inU = await host.admin.resolveVerticalInstance(u, slug);
      expect(inU.outcome).toBe('resolved');
      if (inU.outcome === 'resolved') expect(inU.instance.tenantId).toBe(u);
    });

    it('another vertical of the same tenant is a different question', async () => {
      expect((await host.admin.resolveVerticalInstance(t, other)).outcome).toBe('not-installed');
    });

    it('a suspended instance is not a callable one', async () => {
      await host.admin.suspendScope(staff, t, primary);
      expect((await host.admin.resolveVerticalInstance(t, slug)).outcome).toBe('not-installed');
      await host.admin.unsuspendScope(staff, t, primary);
      expect((await host.admin.resolveVerticalInstance(t, slug)).outcome).toBe('resolved');
    });

    let secondary: ScopeId;
    it('of two live installs the home scope answers: the earlier made (#3625)', async () => {
      secondary = await scope(t);
      await expect(host.admin.resolveVerticalInstance(t, slug)).resolves.toEqual({
        outcome: 'resolved',
        instance: { tenantId: t, scopeId: primary, vertical: slug },
        among: 2,
      });
    });

    it('a suspended home scope is not stood in for: two others are ambiguous — refused, never guessed', async () => {
      const third = await scope(t);
      await host.admin.suspendScope(staff, t, primary);
      await expect(host.admin.resolveVerticalInstance(t, slug)).resolves.toEqual({
        outcome: 'ambiguous',
        tenantId: t,
        vertical: slug,
        count: 2,
      });
      await host.admin.unsuspendScope(staff, t, primary);
      await host.admin.archiveScope(staff, t, third);
    });

    it('a caller chooses one of two targets; stale and foreign choices never redirect', async () => {
      const caller = scopeId.parse(ulid());
      const secondCaller = scopeId.parse(ulid());
      for (const id of [caller, secondCaller]) {
        await host.provisionScope(staff, { tenantId: t, scopeId: id, vertical: other });
        await host.admin.activateScope(staff, t, id);
      }
      const read = () => host.admin.resolvePeerInstance(t, caller, slug);
      const at = (scopeId: ScopeId) => ({ outcome: 'resolved', instance: { tenantId: t, scopeId, vertical: slug } });
      // Unbound, of two live installs: the home scope, saying how many it was chosen among.
      const home = { ...at(primary), among: 2 };
      await expect(read()).resolves.toEqual(home);
      await expect(host.admin.setPeerBinding(staff, t, caller, slug, secondary)).resolves.toMatchObject({ changed: true });
      await expect(read()).resolves.toEqual(at(secondary));
      await expect(host.admin.resolvePeerInstance(t, secondCaller, slug)).resolves.toEqual(home);
      await host.admin.suspendScope(staff, t, secondary);
      expect((await read()).outcome).toBe('bound-unavailable');
      // A remaining singleton is never silently substituted for an explicit choice.
      expect(await host.admin.resolveVerticalInstance(t, slug)).toEqual(at(primary));
      await host.admin.unsuspendScope(staff, t, secondary);
      expect((await read()).outcome).toBe('resolved');
      await host.admin.archiveScope(staff, t, secondary);
      expect((await read()).outcome).toBe('bound-unavailable');
      await host.admin.unarchiveScope(staff, t, secondary);
      expect((await read()).outcome).toBe('bound-unavailable');
      await expect(host.admin.setPeerBinding(staff, t, caller, slug, secondary)).resolves.toMatchObject({ changed: true });
      expect((await read()).outcome).toBe('resolved');
      const foreign = (await host.admin.resolveVerticalInstance(u, slug));
      if (foreign.outcome !== 'resolved') throw new Error('foreign fixture absent');
      await expect(host.admin.setPeerBinding(staff, t, caller, slug, foreign.instance.scopeId)).rejects.toThrow();
      expect((await read()).outcome).toBe('resolved');
      await host.admin.setPeerBinding(staff, t, caller, slug, null);
      await expect(read()).resolves.toEqual(home);
    });

    it('a suspended caller may clear its binding, and never make, move or change one (#4401)', async () => {
      const caller = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: caller, vertical: other });
      await host.admin.activateScope(staff, t, caller);
      await host.admin.setPeerBinding(staff, t, caller, slug, secondary);
      await host.admin.suspendScope(staff, t, caller);
      const held = async () => (await host.admin.peerBindings(staff, t, caller)).map((b) => b.targetScopeId);
      const refused = /calling app is not a live primary scope/;
      await expect(host.admin.setPeerBinding(staff, t, caller, slug, primary)).rejects.toThrow(refused);
      await expect(host.admin.setPeerBinding(staff, t, caller, slug, secondary, ['@acme/x.y@1'])).rejects.toThrow(refused);
      expect(await held()).toEqual([secondary]);
      await expect(host.admin.setPeerBinding(staff, t, caller, slug, null)).resolves.toMatchObject({ changed: true, previous: secondary });
      expect(await held()).toEqual([]);
      await expect(host.admin.setPeerBinding(staff, t, caller, slug, secondary)).rejects.toThrow(refused);
      await host.admin.archiveScope(staff, t, caller);
    });

    // K-63: the binding records that its target is the caller's people master, and only a write that says so changes that.
    it("records a binding as the caller's people master, keeps the record when the binding moves, and drops it with the row", async () => {
      const caller = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: caller, vertical: other });
      await host.admin.activateScope(staff, t, caller);
      const people = async () => (await host.admin.peerBinding(staff, t, caller, slug))?.people;
      await host.admin.setPeerBinding(staff, t, caller, slug, primary);
      expect(await people()).toBeUndefined();
      // The same target, with the record: a change, so a backfill's write is not lost as a no-op.
      await expect(host.admin.setPeerBinding(staff, t, caller, slug, primary, undefined, { people: true })).resolves.toMatchObject({ changed: true });
      expect(await host.admin.peerBindings(staff, t, caller)).toMatchObject([{ vertical: slug, targetScopeId: primary, people: true }]);
      await expect(host.admin.setPeerBinding(staff, t, caller, slug, secondary)).resolves.toMatchObject({ changed: true });
      expect(await people()).toBe(true);
      await host.admin.setPeerBinding(staff, t, caller, slug, secondary, undefined, { people: false });
      expect(await people()).toBeUndefined();
      await host.admin.setPeerBinding(staff, t, caller, slug, secondary, undefined, { people: true });
      await host.admin.setPeerBinding(staff, t, caller, slug, null);
      // `expectHeld` changes only the live row it read: a row cleared meanwhile is not written back.
      const mark = (target: ScopeId) => host.admin.setPeerBinding(staff, t, caller, slug, target, undefined, { keepHeld: true, expectHeld: true, people: true });
      await expect(mark(primary)).rejects.toMatchObject({ code: 'conflict' });
      expect(await host.admin.peerBinding(staff, t, caller, slug)).toBeUndefined();
      await host.admin.setPeerBinding(staff, t, caller, slug, primary);
      expect(await people()).toBeUndefined();
      await expect(mark(secondary)).rejects.toMatchObject({ code: 'conflict' });
      await expect(mark(primary)).resolves.toMatchObject({ changed: true });
      expect(await people()).toBe(true);
      const retired = await scope(t);
      await host.admin.setPeerBinding(staff, t, caller, slug, retired, undefined, { people: false });
      await host.admin.archiveScope(staff, t, retired);
      const stale = await host.admin.peerBinding(staff, t, caller, slug);
      expect(stale).toMatchObject({ targetScopeId: retired, invalidated: true });
      await expect(mark(retired)).rejects.toMatchObject({ code: 'conflict' });
      expect(await host.admin.peerBinding(staff, t, caller, slug)).toEqual(stale);
      await host.admin.archiveScope(staff, t, caller);
    });

    // App contracts step 5b: what a receipt is compared with (`provisionReconcileTarget`), and what it says.
    it('answers the contracts bound to an install, and a receipt keeps the list its reconcile delivered', async () => {
      const caller = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: caller, vertical: other });
      await host.admin.activateScope(staff, t, caller);
      const CONTRACT = '@acme/board.notes@1';
      const boundTo = async () => (await host.admin.contractBindingTargets(staff)).find((x) => x.targetScopeId === primary)?.bindings ?? [];
      await host.admin.setPeerBinding(staff, t, caller, slug, primary);
      expect(await boundTo()).toEqual([]);
      await expect(host.admin.setPeerBinding(staff, t, caller, slug, primary, [CONTRACT])).resolves.toMatchObject({ changed: true });
      await expect(host.admin.setPeerBinding(staff, t, caller, slug, primary, [CONTRACT])).resolves.toMatchObject({ changed: false });
      const bindings = await boundTo();
      expect(bindings).toMatchObject([{ callerScopeId: caller, vertical: other, contracts: [CONTRACT] }]);
      expect(await host.admin.contractBindingsTo(staff, t, primary)).toEqual(bindings);

      const contracts = seatedContractsOf(bindings);
      await host.admin.markScopeProvisioned(staff, t, primary, 'v1', { boundShapes: [], contracts });
      expect((await host.admin.getScopeRecord(staff, t, primary))?.boundShapes).toEqual({ versionId: 'v1', types: [], contracts });

      // A writer that may only make a binding never takes the row off another install; a person's move does.
      await expect(host.admin.setPeerBinding(staff, t, caller, slug, secondary, [CONTRACT], { keepHeld: true })).rejects.toMatchObject({ code: 'conflict' });
      expect(await boundTo()).toEqual(bindings);
      await expect(host.admin.setPeerBinding(staff, t, caller, slug, primary, [CONTRACT], { keepHeld: true })).resolves.toMatchObject({ changed: false });

      // An empty list is a choice the row keeps; none given leaves what it holds.
      await host.admin.setPeerBinding(staff, t, caller, slug, primary, []);
      expect(await boundTo()).toEqual([]);
      expect(await host.admin.peerBinding(staff, t, caller, slug)).toMatchObject({ targetScopeId: primary, invalidated: false });
      await host.admin.markScopeProvisioned(staff, t, primary, null);
      await host.admin.archiveScope(staff, t, caller);
    });

    // #4795: what a receipt's entitlements are compared with, and that it keeps them, the empty list included.
    it("answers every tenant's entitlements in one read, and a receipt keeps the list its reconcile delivered", async () => {
      await host.admin.grantEntitlement(staff, t, 'fleet-read', { plan: 'pro', quota: 3 });
      const mine = async () => (await host.admin.fleetEntitlements(staff)).filter((g) => g.tenantId === t);
      expect(await mine()).toEqual(
        (await host.admin.listEntitlements(staff, t)).map((g) => ({ ...g, tenantId: t })),
      );
      const handed = seatedEntitlementsOf(await mine());
      for (const entitlements of [handed, []]) {
        await host.admin.markScopeProvisioned(staff, t, primary, 'v1', { boundShapes: [], entitlements });
        expect((await host.admin.getScopeRecord(staff, t, primary))?.boundShapes).toEqual({ versionId: 'v1', types: [], entitlements });
      }
      await host.admin.revokeEntitlement(staff, t, 'fleet-read');
      expect((await mine()).map((g) => g.entitlementKey)).not.toContain('fleet-read');
      await host.admin.markScopeProvisioned(staff, t, primary, null);
    });

    // D-89 (row 14 step 3-3): whether an offer's personal fields reach a bound caller is its RUNNING use's.
    it("names the contracts the caller's running version uses with personal data, and moves with its version", async () => {
      const app = `pd-${ulid().toLowerCase().slice(-8)}`;
      await host.admin.registerVertical(staff, { slug: app, name: app, source: 'cli' });
      const CONTRACT = '@acme/board.notes@1';
      const LISTS = '@acme/board.lists@1';
      const version = async (uses: unknown): Promise<string> => {
        const id = ulid();
        await host.admin.publishVersion(staff, await heldVersion({
          id, verticalSlug: app, version: fixtureVersion(id), manifestDigest: `m-${id}`, permissionDigest: 'p', migrationDigest: 'g',
          deploymentRef: `${app}-${id.toLowerCase()}`,
          manifestJson: JSON.stringify({
            version: '1.0.0', entry: 'index.js', compatibilityDate: '2026-07-01',
            registry: { permissions: [], roles: [], entityGrants: [], uses }, digests: { manifest: 'm', permission: 'p', migration: 'g' },
          }),
        }));
        await host.admin.admitVersion(staff, id);
        return id;
      };
      // Personal data for one bound contract, and for one this install is not bound for.
      const taking = await version([
        { contract: CONTRACT, as: 'person', personalData: true },
        { contract: '@acme/board.unbound@1', as: 'app', personalData: true },
      ]);
      const not = await version([{ contract: CONTRACT, as: 'person', personalData: false }]);
      // Read off the version the install's script serves, as every install is born on its app's.
      const serve = (versionId: string) =>
        host.admin.setVerticalServing(staff, app, { ref: `${app}-serving`, versionId, doClasses: ['ScopeDO'], migrationTag: 'v1' });
      await serve(taking);
      const caller = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: caller, vertical: app });
      await host.admin.activateScope(staff, t, caller);
      await host.admin.bindScopeVersion(staff, t, caller, not);
      await host.admin.setPeerBinding(staff, t, caller, slug, primary, [CONTRACT, LISTS]);
      const listed = async () => (await host.admin.contractBindingsTo(staff, t, primary)).filter((b) => b.callerScopeId === caller);
      const ofTargets = async () =>
        ((await host.admin.contractBindingTargets(staff)).find((x) => x.targetScopeId === primary)?.bindings ?? []).filter((b) => b.callerScopeId === caller);
      expect((await listed()).map((b) => b.personal)).toEqual([[CONTRACT]]);
      // D-89 part C: and the contracts it uses as the person, read off the same version.
      expect((await listed()).map((b) => b.person)).toEqual([[CONTRACT]]);
      expect(await ofTargets()).toEqual(await listed());
      // A receipt that delivered it says so, so a version that changes it makes the install due again.
      expect(seatedContractsOf(await listed())).toEqual([`v2 ${app} ${caller} ${LISTS}`, `v2 ${app} ${caller} ${CONTRACT} personal person`].sort());

      await serve(not);
      expect(await listed()).toEqual([expect.not.objectContaining({ personal: expect.anything() })]);
      expect((await ofTargets()).map((b) => b.personal)).toEqual([undefined]);
      expect((await listed()).map((b) => b.person)).toEqual([[CONTRACT]]);
      await host.admin.setPeerBinding(staff, t, caller, slug, null);
      await host.admin.archiveScope(staff, t, caller);
    });

    // #2252: a push pinned to a tenant registers `<tenantSlug>/<slug>`, while `calls` and `peers`
    // name the bare slug. The bare name reaches THIS tenant's pin, read from the directory's own
    // `tenants.slug` — never another tenant's prefix, never the reverse, and an exact install wins.
    describe('a tenant-pinned registration (#2252)', () => {
      const p = tenantId.parse(ulid());
      const pSlug = `pin-${p.slice(-10).toLowerCase()}`;
      const oSlug = `oth-${p.slice(-10).toLowerCase()}`;
      const bare = (name: string) => `${name}-${p.slice(-6).toLowerCase()}`;
      const install = async (vertical: string) => {
        const s = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: p, scopeId: s, vertical });
        await host.admin.activateScope(staff, p, s);
        return s;
      };
      let caller: ScopeId;

      beforeAll(async () => {
        await host.admin.createTenant(staff, { id: p, slug: pSlug, name: 'Pinned' });
        caller = await install(bare('caller'));
      });

      it('the bare declared name resolves, routes and binds to this tenant\'s pinned install', async () => {
        const pinned = await install(`${pSlug}/${bare('crm')}`);
        const resolved = { outcome: 'resolved', instance: { tenantId: p, scopeId: pinned, vertical: bare('crm') } };
        // The read a queued peer-invoke makes at drain time.
        await expect(host.admin.resolvePeerInstance(p, caller, bare('crm'))).resolves.toEqual(resolved);
        // The cross-vertical edges' read (the import cursor's producer) keeps matching exactly.
        expect((await host.admin.resolveVerticalInstance(p, bare('crm'))).outcome).toBe('not-installed');
        await expect(host.admin.resolveVerticalInstance(p, `${pSlug}/${bare('crm')}`)).resolves.toMatchObject({ outcome: 'resolved' });
        await expect(host.admin.setPeerBinding(staff, p, caller, bare('crm'), pinned)).resolves.toMatchObject({ changed: true });
        await expect(host.admin.resolvePeerInstance(p, caller, bare('crm'))).resolves.toEqual(resolved);
      });

      it('another tenant\'s prefix is another vertical: not resolved, not bindable', async () => {
        const foreign = await install(`${oSlug}/${bare('ledger')}`);
        expect((await host.admin.resolvePeerInstance(p, caller, bare('ledger'))).outcome).toBe('not-installed');
        await expect(host.admin.setPeerBinding(staff, p, caller, bare('ledger'), foreign)).rejects.toThrow();
      });

      it('never the reverse: a declared pinned name does not reach a bare install', async () => {
        await install(bare('desk'));
        expect((await host.admin.resolvePeerInstance(p, caller, `${pSlug}/${bare('desk')}`)).outcome).toBe('not-installed');
      });

      it('a binding is one row per app, read and written under either of the app\'s names', async () => {
        const CONTRACT = '@acme/rack.parts@1';
        const [name, pinnedName] = [bare('rack'), `${pSlug}/${bare('rack')}`];
        const [first, second] = [await install(pinnedName), await install(pinnedName)];
        const called = async (by: string) => {
          const r = await host.admin.resolvePeerInstance(p, caller, by);
          return r.outcome === 'resolved' ? r.instance.scopeId : r.outcome;
        };
        const rows = async () => (await host.admin.peerBindings(staff, p, caller)).filter((b) => b.vertical.endsWith(name)).map((b) => [b.vertical, b.targetScopeId]);
        expect(await called(name)).toBe(first); // unbound: the home scope
        // Written under either name, a call by either name reaches the bound install.
        for (const [under, at] of [[pinnedName, second], [name, first], [pinnedName, second]] as const) {
          await expect(host.admin.setPeerBinding(staff, p, caller, under, at)).resolves.toMatchObject({ changed: true });
          expect(await rows()).toEqual([[under, at]]);
          expect([await called(name), await called(pinnedName)]).toEqual([at, at]);
          expect(await host.admin.peerBinding(staff, p, caller, under === name ? pinnedName : name)).toMatchObject({ vertical: under, targetScopeId: at });
        }
        // The same pick under the other name moves the row's name alone, and then nothing.
        // Its contracts go with it (app contracts step 5).
        await host.admin.setPeerBinding(staff, p, caller, pinnedName, second, [CONTRACT]);
        await expect(host.admin.setPeerBinding(staff, p, caller, name, second)).resolves.toEqual({ changed: true, previous: second });
        expect(await host.admin.contractBindingsTo(staff, p, second)).toMatchObject([{ callerScopeId: caller, contracts: [CONTRACT] }]);
        await expect(host.admin.setPeerBinding(staff, p, caller, name, second)).resolves.toEqual({ changed: false, previous: second });
        // An install that goes away leaves the choice standing, under either name.
        await host.admin.archiveScope(staff, p, second);
        expect([await called(name), await called(pinnedName)]).toEqual(['bound-unavailable', 'bound-unavailable']);
        await expect(host.admin.setPeerBinding(staff, p, caller, pinnedName, null)).resolves.toEqual({ changed: true, previous: second });
        expect([await rows(), await called(name)]).toEqual([[], first]);
        // Another app installed under exactly the bare name is what that name means: the pinned app's row is not its.
        await host.admin.setPeerBinding(staff, p, caller, pinnedName, first);
        const exact = await install(name);
        expect([await called(name), await called(pinnedName)]).toEqual([exact, first]);
        await host.admin.setPeerBinding(staff, p, caller, name, exact);
        expect(await rows()).toEqual([[pinnedName, first], [name, exact]].sort((a, b) => (a[0]! < b[0]! ? -1 : 1)));
      });

      it('a stale backfill cannot take the master marker from a newer choice under another spelling', async () => {
        const name = bare('people');
        const pinnedName = `${pSlug}/${name}`;
        const exact = await install(name);
        const pinned = await install(pinnedName);
        await host.admin.setPeerBinding(staff, p, caller, name, exact);
        await host.admin.setPeerBinding(staff, p, caller, pinnedName, pinned, undefined, { people: true });
        const before = await host.admin.peerBindings(staff, p, caller);
        for (const expectHeld of [true, false]) {
          await expect(host.admin.setPeerBinding(staff, p, caller, name, exact, undefined, {
            people: true, keepHeld: true, ...(expectHeld ? { expectHeld: true } : {}),
          })).rejects.toMatchObject({ code: 'conflict' });
          expect(await host.admin.peerBindings(staff, p, caller)).toEqual(before);
        }
        await host.admin.setPeerBinding(staff, p, caller, name, exact, undefined, { people: true });
        expect((await host.admin.peerBindings(staff, p, caller)).filter((b) => b.people)).toMatchObject([{ targetScopeId: exact }]);
      });

      it('an exact install wins over the pinned one, rather than making the tenant ambiguous', async () => {
        const exact = await install(bare('board'));
        const pinned = await install(`${pSlug}/${bare('board')}`);
        await expect(host.admin.resolvePeerInstance(p, caller, bare('board'))).resolves.toEqual({
          outcome: 'resolved', instance: { tenantId: p, scopeId: exact, vertical: bare('board') },
        });
        // A binding still chooses the pinned one.
        await host.admin.setPeerBinding(staff, p, caller, bare('board'), pinned);
        await expect(host.admin.resolvePeerInstance(p, caller, bare('board'))).resolves.toMatchObject({
          outcome: 'resolved', instance: { scopeId: pinned },
        });
      });
    });

    // D-83's second position (#3530 step 5): an edge between two apps is bound per environment.
    // Production calls production; a named environment calls the same environment of the other app, or
    // the one a person paired it with, or nothing. Two apps, each with an install and the named environments `staging` and `qa`.
    describe('an edge per environment (D-83)', () => {
      const e = tenantId.parse(ulid());
      const app = (name: string) => `env-${e.slice(-8).toLowerCase()}/${name}`;
      const [desk, crm] = [app('desk'), app('crm')];
      const id = () => scopeId.parse(ulid());
      const live = async (vertical: string, extra: Record<string, unknown> = {}): Promise<ScopeId> => {
        const s = id();
        await host.provisionScope(staff, { tenantId: e, scopeId: s, vertical, ...extra });
        await host.admin.activateScope(staff, e, s);
        return s;
      };
      /** A tagged, pinned preview, as `preview create --tag <tag> --ttl none` leaves one. */
      const preview = (vertical: string, tag: string, install: ScopeId) =>
        live(vertical, { kind: 'preview', slug: previewScopeSlug(vertical, tag), forkedFrom: install, forkedAt: new Date().toISOString() });
      const environment = async (vertical: string, name: string, install: ScopeId): Promise<ScopeId> => {
        const s = await preview(vertical, name, install);
        await host.admin.defineEnvironment(staff, { tenantId: e, vertical, name });
        return s;
      };
      const resolve = (caller: ScopeId) => host.admin.resolvePeerInstance(e, caller, crm);
      const resolved = (scope: ScopeId) => ({ outcome: 'resolved', instance: { tenantId: e, scopeId: scope, vertical: crm } });
      const notInstalled = { outcome: 'not-installed', tenantId: e, vertical: crm };
      const ends = {} as Record<'deskProd' | 'crmProd' | 'deskStaging' | 'crmStaging' | 'deskQa' | 'crmQa', ScopeId>;

      beforeAll(async () => {
        await host.admin.createTenant(staff, { id: e, slug: `env-${e.slice(-10).toLowerCase()}`, name: 'Edges' });
        ends.deskProd = await live(desk);
        ends.crmProd = await live(crm);
        for (const name of ['staging', 'qa'] as const) {
          const key = name === 'staging' ? 'Staging' : 'Qa';
          ends[`desk${key}`] = await environment(desk, name, ends.deskProd);
          ends[`crm${key}`] = await environment(crm, name, ends.crmProd);
        }
        // Six scopes, one after another: 0.8 s each on a CI runner and up to 2.6 s on a slow one, past the default 10 s.
      }, 45_000);

      it('production calls production, and each named environment calls its own pair', async () => {
        await expect(resolve(ends.deskProd)).resolves.toEqual(resolved(ends.crmProd));
        await expect(resolve(ends.deskStaging)).resolves.toEqual(resolved(ends.crmStaging));
        await expect(resolve(ends.deskQa)).resolves.toEqual(resolved(ends.crmQa));
      });

      // D-83 with D-89: a contract binding is between installs, and an environment binds as its install
      // does, to its pair of the target app. What a named environment's scope is seated with
      // (`contractBindingsTo`) names the caller's environment of the same pair, and production's
      // install never names an environment's scope, nor an environment's scope production's.
      it('an environment is bound for a contract where its install is, to its pair and never to production', async () => {
        const CONTRACT = '@env/edge@1';
        const callers = async (target: ScopeId) =>
          (await host.admin.contractBindingsTo(staff, e, target)).map((b) => [b.callerScopeId, b.vertical, b.contracts]);
        // Unbound in production: no environment is bound either.
        expect(await callers(ends.crmStaging)).toEqual([]);
        await host.admin.setPeerBinding(staff, e, ends.deskProd, crm, ends.crmProd, [CONTRACT]);
        expect(await callers(ends.crmProd)).toEqual([[ends.deskProd, desk, [CONTRACT]]]);
        expect(await callers(ends.crmStaging)).toEqual(environmentBound ? [[ends.deskStaging, desk, [CONTRACT]]] : []);
        expect(await callers(ends.crmQa)).toEqual(environmentBound ? [[ends.deskQa, desk, [CONTRACT]]] : []);
        // The caller's side is no target of its own binding in any environment.
        expect(await callers(ends.deskStaging)).toEqual([]);
        // Production's binding taken away takes every environment's with it.
        await host.admin.setPeerBinding(staff, e, ends.deskProd, crm, null);
        expect(await callers(ends.crmStaging)).toEqual([]);
        expect(await callers(ends.crmQa)).toEqual([]);
      });

      // An environment may serve a version production has not promoted, and an environment forked from
      // production holds its people: what its use takes is never wider than production's install's.
      it("an environment's binding takes personal data only where production's does, and acts as whom production's does", async () => {
        const [from, to] = [`pe-${ulid().toLowerCase().slice(-8)}`, `pt-${ulid().toLowerCase().slice(-8)}`];
        const [A, B] = ['@env/a@1', '@env/b@1'];
        await host.admin.registerVertical(staff, { slug: from, name: from, source: 'cli' });
        const version = async (uses: unknown): Promise<string> => {
          const vid = ulid();
          await host.admin.publishVersion(staff, await heldVersion({
            id: vid, verticalSlug: from, version: fixtureVersion(vid), manifestDigest: `m-${vid}`, permissionDigest: 'p', migrationDigest: 'g',
            deploymentRef: `${from}-${vid.toLowerCase()}`,
            manifestJson: JSON.stringify({
              version: '1.0.0', entry: 'index.js', compatibilityDate: '2026-07-01',
              registry: { permissions: [], roles: [], entityGrants: [], uses }, digests: { manifest: 'm', permission: 'p', migration: 'g' },
            }),
          }));
          await host.admin.admitVersion(staff, vid);
          return vid;
        };
        const [fromProd, toProd] = [await live(from), await live(to)];
        const [fromEnv, toEnv] = [await environment(from, 'staging', fromProd), await environment(to, 'staging', toProd)];
        // Production uses A as the app without personal data, B as the person with it; the environment the reverse, and A with it too.
        await host.admin.bindScopeVersion(staff, e, fromProd, await version([
          { contract: A, as: 'app', personalData: false }, { contract: B, as: 'person', personalData: true },
        ]));
        await host.admin.bindScopeVersion(staff, e, fromEnv, await version([
          { contract: A, as: 'person', personalData: true }, { contract: B, as: 'app', personalData: true },
        ]));
        await host.admin.setPeerBinding(staff, e, fromProd, to, toProd, [A, B]);
        const flags = async (target: ScopeId) =>
          (await host.admin.contractBindingsTo(staff, e, target)).map((b) => [b.callerScopeId, b.personal ?? [], b.person ?? []]);
        expect(await flags(toProd)).toEqual([[fromProd, [B], [B]]]);
        expect(await flags(toEnv)).toEqual(environmentBound ? [[fromEnv, [B], [B]]] : []);
        await host.admin.setPeerBinding(staff, e, fromProd, to, null);
      });

      it('an environment with no pair is answered by nothing: never production, never a preview no environment names', async () => {
        // `crm` has a preview tagged `demo`, but no environment of that name.
        await preview(crm, 'demo', ends.crmProd);
        await expect(resolve(await environment(desk, 'demo', ends.deskProd))).resolves.toEqual(notInstalled);
        // A preview that is no environment calls nothing, though production would answer an install.
        await expect(resolve(await preview(desk, 'scratch', ends.deskProd))).resolves.toEqual(notInstalled);
      });

      it('an environment a person paired with another of the target app calls that one, and never the one of its name or production', async () => {
        // desk's `uat` is paired with crm's `staging`; crm has a `uat` too, which it then no longer reaches.
        const deskUat = await environment(desk, 'uat', ends.deskProd);
        const crmUat = await environment(crm, 'uat', ends.crmProd);
        const uat = { tenantId: e, vertical: desk, name: 'uat' };
        await expect(resolve(deskUat)).resolves.toEqual(resolved(crmUat));
        await expect(host.admin.setEnvironmentPeerPair(staff, uat, crm, 'prod')).rejects.toMatchObject({ code: 'validation_failed' });
        expect(await host.admin.setEnvironmentPeerPair(staff, uat, crm, 'staging')).toEqual({ changed: true, before: null });
        expect(await host.admin.setEnvironmentPeerPair(staff, uat, crm, 'staging')).toEqual({ changed: false, before: 'staging' });
        await expect(resolve(deskUat)).resolves.toEqual(resolved(ends.crmStaging));
        await expect(resolve(ends.deskStaging)).resolves.toEqual(resolved(ends.crmStaging));
        // Paired with an environment crm does not have: no pair, and neither its own name's nor production.
        expect(await host.admin.setEnvironmentPeerPair(staff, uat, crm, 'perf')).toEqual({ changed: true, before: 'staging' });
        await expect(resolve(deskUat)).resolves.toEqual(notInstalled);
        // Paired by name again.
        expect(await host.admin.setEnvironmentPeerPair(staff, uat, crm, null)).toEqual({ changed: true, before: 'perf' });
        await expect(resolve(deskUat)).resolves.toEqual(resolved(crmUat));
      });

      it('a pair that is not live answers nothing, and the pair comes back with it', async () => {
        await host.admin.suspendScope(staff, e, ends.crmQa);
        await expect(resolve(ends.deskQa)).resolves.toEqual(notInstalled);
        await host.admin.unsuspendScope(staff, e, ends.crmQa);
        await expect(resolve(ends.deskQa)).resolves.toEqual(resolved(ends.crmQa));
        // Taking the name off the target's preview unpairs it; the preview stays and is not called.
        await host.admin.removeEnvironment(staff, { tenantId: e, vertical: crm, name: 'qa' });
        await expect(resolve(ends.deskQa)).resolves.toEqual(notInstalled);
        await expect(resolve(ends.deskProd)).resolves.toEqual(resolved(ends.crmProd));
      });
    });
  });
}
