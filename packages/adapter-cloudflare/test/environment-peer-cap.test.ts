import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { errorCodeOf, permissionKey, principalId, scopeId, tenantId, type VerticalCaller } from '@substrat-run/contracts';
import { ENVIRONMENT_PEER_CAP_META_KEY, ulid } from '@substrat-run/kernel';
import { PEER_CALLER, PEER_LISTENER, peerMod } from '@substrat-run/contract-tests';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * D-83 on the hosted shape: a named environment's scope is seated with its declared peers capped at
 * what the app's install holds (`peerCap`), on real DO SQLite. The cap is stored in the scope and
 * bounds the checker and the door from then on, so the next seat takes back a key the install lost
 * and gives back one it regained; a peer the cap leaves out is no peer of the scope.
 */
describe("an environment's peers are seated no further than its cap (D-83)", () => {
  beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  // `peerMod` declares the board room with `peer:read` + `peer:write`, and a listener with `peer:read`.
  const board: VerticalCaller = { vertical: PEER_CALLER, scope: scopeId.parse(ulid()) };
  const hostFor = () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE });
    host.registerModule(peerMod);
    return host;
  };
  const seat = (peerCap: Record<string, string[]>) => hostFor().seatScopeLocal({ tenantId: t, scopeId: s, peerCap });
  const calls = (operation: string, input?: unknown) =>
    hostFor().verticalInvokeLocal(board, t, s, operation, input).then(() => 'admitted', (e: unknown) => errorCodeOf(e));

  it('seats only the capped keys, takes one back on the next seat, and gives it back on the one after', async () => {
    expect(hostFor().appliesPeerCap).toBe(true);
    // Provisioned as any scope is, which seats every declared peer uncapped: the cap bounds those too.
    const READ = permissionKey.parse('peer:read');
    await hostFor().provisionScopeLocal({
      tenantId: t, scopeId: s, owner: principalId.parse(ulid()),
      roles: [{ key: 'office-admin', permissions: [READ], source: 'vertical' }], ownerRoleKey: 'office-admin',
    });
    expect(await calls('peer/note', { id: ulid(), body: 'x' })).toBe('admitted');
    expect(await seat({ [PEER_CALLER]: ['peer:read'] })).toMatchObject({ peerCapped: true });
    expect(await calls('peer/list')).toBe('admitted');
    // Declared, and not held by the install: the environment holds it no more than the install does.
    expect(await calls('peer/note', { id: ulid(), body: 'x' })).toBe('permission_denied');
    // A declared peer the cap leaves out holds nothing.
    expect(await hostFor().peerCovers(t, s, PEER_LISTENER, [READ])).toEqual([{ permission: 'peer:read', held: false }]);

    // The install lost the peer (or switched it off): the next seat takes back what was seated.
    await seat({});
    expect(await calls('peer/list')).not.toBe('admitted');

    // And regained it, with the second key too: the seat after gives both.
    await seat({ [PEER_CALLER]: ['peer:read', 'peer:write'] });
    expect(await calls('peer/list')).toBe('admitted');
    expect(await calls('peer/note', { id: ulid(), body: 'x' })).toBe('admitted');
  });

  // A load never carries a cap from its source and never drops the destination's: an install restored
  // from an environment's data stays uncapped, and an environment restored into stays capped.
  it("keeps a cap out of an install restored from an environment's data, and in an environment restored into", async () => {
    const READ = permissionKey.parse('peer:read');
    const provision = (scope: typeof s) =>
      hostFor().provisionScopeLocal({
        tenantId: t, scopeId: scope, owner: principalId.parse(ulid()),
        roles: [{ key: 'office-admin', permissions: [READ], source: 'vertical' }], ownerRoleKey: 'office-admin',
      });
    const writes = (scope: typeof s) =>
      hostFor().verticalInvokeLocal(board, t, scope, 'peer/note', { id: ulid(), body: 'x' }).then(() => 'admitted', (e: unknown) => errorCodeOf(e));
    const environment = scopeId.parse(ulid());
    const install = scopeId.parse(ulid());
    await provision(environment);
    await provision(install);
    await hostFor().seatScopeLocal({ tenantId: t, scopeId: environment, peerCap: { [PEER_CALLER]: ['peer:read'] } });
    expect(await writes(environment)).toBe('permission_denied');

    const dump = await hostFor().exportScopeLocal(environment);
    const meta = dump.find((table) => table.name === '_substrat_meta')!;
    const keyAt = meta.columns.indexOf('key');
    expect(meta.rows.some((row) => row[keyAt] === ENVIRONMENT_PEER_CAP_META_KEY)).toBe(false);
    // A dump that does carry one (written by hand, or by another store) is overruled all the same.
    const planted = meta.columns.map((c) => (c === 'key' ? ENVIRONMENT_PEER_CAP_META_KEY : c === 'value' ? '{}' : null));
    const tables = dump.map((table) => (table === meta ? { ...table, rows: [...table.rows, planted] } : table));

    await hostFor().restoreScopeLocal(install, tables, { sourceScopeId: environment, tenantId: t });
    expect(await writes(install)).toBe('admitted');

    const installDump = await hostFor().exportScopeLocal(install);
    await hostFor().restoreScopeLocal(environment, installDump, { sourceScopeId: install, tenantId: t });
    expect(await writes(environment)).toBe('permission_denied');
  });

  // D-90's gap seen in TEST on 2026-12-24: a queued call to a clean-room answering environment was refused
  // `permission_denied`. A clean room reaches the deployment as an empty restore marked a copy, and only the
  // control plane's own host provisions it, so nothing seated the peers' grants. #5080 seats it through
  // `/internal/environment-seat`: the queued call then answers, within the keys the install holds. Before
  // that seat it is still refused, now one gate earlier: a copy holding no cap is capped to nothing, so
  // the caller is no peer of the scope (`forbidden`), where TEST, before #5080, met no tuple (403).
  it('answers a queued call to a clean-room environment once it is seated, and refuses it before', async () => {
    const cleanRoom = scopeId.parse(ulid());
    await hostFor().restoreScopeLocal(cleanRoom, [], { markCopy: { kind: 'preview', forkedFrom: null }, tenantId: t });
    const queued = (operation: string, input?: unknown) =>
      hostFor().verticalInvokeLocal(board, t, cleanRoom, operation, input, { queued: true }).then(() => 'admitted', (e: unknown) => errorCodeOf(e));
    expect(await queued('peer/note', { id: ulid(), body: 'x' })).toBe('forbidden');

    expect(await hostFor().seatScopeLocal({ tenantId: t, scopeId: cleanRoom, peerCap: { [PEER_CALLER]: ['peer:read', 'peer:write'] } }))
      .toMatchObject({ peerCapped: true });
    expect(await queued('peer/note', { id: ulid(), body: 'x' })).toBe('admitted');
  });

  // A carry onto a new version lands in another script's store, which holds no cap (it is store-local).
  // The directory marked the environment's store a copy, so no cap reads as capped to nothing: neither a
  // carry bound before its seat nor a seat that fails answers a peer with a key the cap would withhold.
  it('answers a carried environment with nothing until its seat, and after a seat that fails', async () => {
    const READ = permissionKey.parse('peer:read');
    const v1 = hostFor();
    const v2 = new CloudflareScopeHost({ scope: env.CARRIED_SCOPE });
    v2.registerModule(peerMod);
    const as = (host: CloudflareScopeHost, scope: typeof s, operation: string, input?: unknown) =>
      host.verticalInvokeLocal(board, t, scope, operation, input).then(() => 'admitted', (e: unknown) => errorCodeOf(e));
    const install = scopeId.parse(ulid());
    await v1.provisionScopeLocal({
      tenantId: t, scopeId: install, owner: principalId.parse(ulid()),
      roles: [{ key: 'office-admin', permissions: [READ], source: 'vertical' }], ownerRoleKey: 'office-admin',
    });
    // A fork of the install: it holds the board room's `peer:write` too, which its cap withholds.
    const fork = scopeId.parse(ulid());
    const lineage = { kind: 'preview', forkedFrom: install };
    await v1.restoreScopeLocal(fork, await v1.exportScopeLocal(install), { sourceScopeId: install, markCopy: lineage, tenantId: t });
    await v1.seatScopeLocal({ tenantId: t, scopeId: fork, peerCap: { [PEER_CALLER]: ['peer:read'] } });
    expect([await as(v1, fork, 'peer/list'), await as(v1, fork, 'peer/note', { id: ulid(), body: 'x' })]).toEqual(['admitted', 'permission_denied']);

    // The carry, bound before any seat on the new version.
    await v2.restoreScopeLocal(fork, await v1.exportScopeLocal(fork), { sourceScopeId: fork, exact: true, markCopy: lineage, tenantId: t });
    expect(await v2.isCopyLocal(fork)).toBe(true);
    expect(await as(v2, fork, 'peer/note', { id: ulid(), body: 'x' })).not.toBe('admitted');
    expect(await as(v2, fork, 'peer/list')).not.toBe('admitted');

    // A seat that fails (here, one for another tenant, refused) leaves it so.
    await expect(v2.seatScopeLocal({ tenantId: tenantId.parse(ulid()), scopeId: fork, peerCap: { [PEER_CALLER]: ['peer:read', 'peer:write'] } })).rejects.toThrow();
    expect(await as(v2, fork, 'peer/note', { id: ulid(), body: 'x' })).not.toBe('admitted');

    // The seat that lands gives back what its cap names, and no more.
    await v2.seatScopeLocal({ tenantId: t, scopeId: fork, peerCap: { [PEER_CALLER]: ['peer:read'] } });
    expect([await as(v2, fork, 'peer/list'), await as(v2, fork, 'peer/note', { id: ulid(), body: 'x' })]).toEqual(['admitted', 'permission_denied']);

    // The install was never marked a copy, so it is never capped.
    expect(await as(v1, install, 'peer/note', { id: ulid(), body: 'x' })).toBe('admitted');
  });
});
