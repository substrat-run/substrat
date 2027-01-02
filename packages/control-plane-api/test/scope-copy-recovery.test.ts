import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import {
  BACKFILL_MOVE_ID, CARRIED_AWAY_KEY, COPY_RESTORE_FENCE_LAPSED, SCOPE_COPY_LEASE_MS, STRANDED_MOVE_ID, carriedAwayDump, copyRestoreFenceLapsed, dumpMetaValue, scopeNotHeldRefusal, ulid,
  webCryptoSecretBox, type CopyRestoreFence, type LoadMarker,
} from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type ScopeDumpTable, type ScopeId } from '@substrat-run/contracts';
import { fakeBucket } from './fake-r2-bucket.js';
import { heldVersion } from './held-manifest.js';
import {
  ControlPlaneError,
  type ControlPlaneApiOptions,
  createControlPlaneApi,
  createR2BackupStore,
  settleExpiredScopeScriptCopies,
  retryScopeScriptCopies,
  sweepScopeScriptCopies,
  reapScopeScriptCopies,
  DEV_ACTOR_HEADER,
  UNSAFE_devPlatformActorAuth,
  type VerticalClient,
} from '../src/index.js';
import { KEPT_COPY_WAIT_MS } from '../src/api.js';
import { NO_SERVICE_ACCOUNTS } from './no-service-accounts.js';
import { expectOwed } from './helpers/owed.js';

/**
 * Crash recovery for the copy ledger (#1722), on the pure adapter. A carry records both ends of
 * its move, leased to it, before it restores anything; this suite kills one at the two points
 * that leave a pending move behind (after recording, before the restore; after the restore,
 * before the bind) by never letting it continue. Erasure and reap must then answer retry-later,
 * not finalize over a copy nobody would reach again; the sweep, once the lease has run out,
 * settles the move; and both then succeed. The workerd twin is in adapter-cloudflare
 * `preview-carry.test.ts`.
 *
 * Each fake deployment fences the way a real one does: a restore that expects a marker is
 * refused when the store moved, and a wipe runs only on the load stamp it expects.
 */
describe('a crashed carry is settled by the copy-ledger sweep (#1722)', () => {
  const staff = platformActorId.parse(ulid());
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const t = tenantId.parse(ulid());
  const slug = 'crash-vert';

  type Store = { tables: ScopeDumpTable[]; loadStamp: string | null; revision: string | null };
  type Hook = (ref: string, sid: string) => Promise<void>;
  const hooks: { restore?: Hook; marker?: Hook; read?: Hook; kept?: Hook; slugResolved?: Hook; exported?: Hook; listed?: Hook } = {};
  let failRestoreInto: string | null = null;
  /** Scripts built before `/internal/delete-scope`: their delete answers 501. */
  const noDeleteVerb = new Set<string>();
  /** Scripts built before the fenced wipe (#1722): their wipe answers `'unfenced'`. */
  const unfenced = new Set<string>();
  /** What a script's store answers once its scope is deleted; nothing where it is not named. */
  const wipedAs = new Map<string, ScopeDumpTable[]>();
  /** The copies a refused wipe kept, as the store's own marker says it: `<script> <scope>`. */
  const keptIn = new Set<string>();
  const scripts = new Map<string, Map<string, Store>>();
  const redacted: string[] = [];
  const storesOf = (ref: string) => {
    if (!scripts.has(ref)) scripts.set(ref, new Map());
    return scripts.get(ref)!;
  };
  const storeOf = (ref: string, sid: string): Store =>
    storesOf(ref).get(sid) ?? { tables: [], loadStamp: null, revision: null };
  const deployment = (ref: string): VerticalClient =>
    ({
      scriptRef: ref,
      exportScope: async (sid: string) => storeOf(ref, sid).tables,
      listScopeTables: async (sid: string) => (await hooks.listed?.(ref, sid), storeOf(ref, sid)).tables.map((x) => ({ name: x.name, rowCount: x.rows.length, system: false })),
      exportScopeStamped: async (sid: string) => {
        const read = storeOf(ref, sid);
        await hooks.exported?.(ref, sid);
        return read;
      },
      loadMarker: async (sid: string): Promise<LoadMarker> => {
        await hooks.marker?.(ref, sid);
        const { loadStamp, revision } = storeOf(ref, sid);
        return { loadStamp, revision, awaits: null };
      },
      ...NO_SERVICE_ACCOUNTS,
      restoreScope: async (_t: string, sid: string, tables: ScopeDumpTable[],
        opts?: { loadStamp?: string; expect?: LoadMarker; fence?: CopyRestoreFence }) => {
        await hooks.restore?.(ref, sid);
        if (failRestoreInto === ref) throw new ControlPlaneError(503, `storage blip in ${ref}`);
        // As the scope DO does, first in the load: the move's lease, against the store's clock.
        if (opts?.fence && copyRestoreFenceLapsed(opts.fence, Date.now())) {
          throw new ControlPlaneError(412, COPY_RESTORE_FENCE_LAPSED);
        }
        // And the erasure state it was issued under: an erasure since the fence was cut refuses the load.
        if (opts?.fence && opts.fence.erasureEpoch !== (await host.admin.scopeErasureEpoch(staff, t, sid as ScopeId))) {
          throw new ControlPlaneError(412, 'an erasure landed since the copy move was issued; nothing was loaded');
        }
        const now = storeOf(ref, sid);
        if (opts?.expect && (opts.expect.loadStamp !== now.loadStamp || opts.expect.revision !== now.revision)) {
          throw new ControlPlaneError(412, `store ${sid} in ${ref} moved since the carry read it`);
        }
        storesOf(ref).set(sid, { tables, loadStamp: opts?.loadStamp ?? ulid(), revision: null });
        return { tables: tables.length };
      },
      wipeCarriedCopy: async (input: { scopeId: string; expectLoadStamp: string | null; expectRevision?: string | null; protectIfChanged?: boolean; carriedTo: string; at: string }) => {
        if (unfenced.has(ref)) return 'unfenced';
        const now = storeOf(ref, input.scopeId);
        if (now.loadStamp !== input.expectLoadStamp ||
            (input.expectRevision !== undefined && now.revision !== input.expectRevision)) {
          if (input.protectIfChanged) keptIn.add(`${ref} ${input.scopeId}`);
          return { wiped: false };
        }
        storesOf(ref).set(input.scopeId, { tables: carriedAwayDump({ to: input.carriedTo, at: input.at }), loadStamp: ulid(), revision: null });
        return { wiped: true };
      },
      readTombstoneTable: async (sid: string) => {
        await hooks.read?.(ref, sid);
        const meta = storeOf(ref, sid).tables.find((tb) => tb.name === '_substrat_meta');
        return { table: '_substrat_meta', columns: meta?.columns ?? ['key', 'value'], rows: meta?.rows ?? [] };
      },
      keptCopy: async (sid: string) => {
        await hooks.kept?.(ref, sid);
        return keptIn.has(`${ref} ${sid}`) ? { carriedTo: 'elsewhere', keptAt: '2026-10-03T00:00:00.000Z', revision: storeOf(ref, sid).revision } : null;
      },
      discardKeptCopy: async (input: { scopeId: string; carriedTo: string; at: string }) => {
        keptIn.delete(`${ref} ${input.scopeId}`);
        storesOf(ref).set(input.scopeId, { tables: carriedAwayDump({ to: input.carriedTo, at: input.at }), loadStamp: ulid(), revision: null });
        return { discarded: true };
      },
      // A fork inside one script: the vertical copies the store under the new id.
      snapshotScope: async (input: { sourceScopeId: string; newScopeId: string }) => {
        storesOf(ref).set(input.newScopeId, { ...storeOf(ref, input.sourceScopeId), loadStamp: ulid() });
        return { tables: storeOf(ref, input.sourceScopeId).tables.length };
      },
      deleteScope: async (input: { scopeId: string }) => {
        if (noDeleteVerb.has(ref)) throw new ControlPlaneError(501, `${ref} does not implement POST /internal/delete-scope`);
        // As the scope DO does: rows in a facet that its version does not reach refuse the deletion.
        if (dumpMetaValue(storeOf(ref, input.scopeId).tables, CARRIED_AWAY_KEY)?.includes('scope-class:')) throw new ControlPlaneError(409, 'the running version does not bind the supervisor class');
        const left = wipedAs.get(ref);
        if (left) storesOf(ref).set(input.scopeId, { tables: left, loadStamp: null, revision: null });
        else storesOf(ref).delete(input.scopeId);
      },
      // Keeps nobody's sign-in records.
      signInRecords: async () => ({ rows: {}, digest: '0'.repeat(64), empty: true, marks: { arrived: null, left: null }, ended: [], sites: [] }),
      redactSubject: async (sid: string) => {
        redacted.push(`${ref} ${sid}`);
        // As the scope DO does: a redaction runs the migrations first, and a wiped store takes no write.
        if (dumpMetaValue(storeOf(ref, sid).tables, CARRIED_AWAY_KEY) !== null) throw new ControlPlaneError(409, 'this copy of the scope was carried away');
        return { events: 0, intents: 0, jobRuns: 0, idempotencyResults: 0, intentIds: [],
          vertical: { verticalRows: [], hookRows: [], unreachedEntities: [] } };
      },
    }) as unknown as VerticalClient;

  const refOf = new Map<string, string>();
  const versions: Record<'v1' | 'v2', string> = { v1: '', v2: '' };
  const notes = (...ids: string[]): ScopeDumpTable[] => [
    { name: 'notes', ddl: 'CREATE TABLE notes(id TEXT)', columns: ['id'], rows: ids.map((id) => [id]) },
  ];

  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  /** The same control plane with a lease a test can outlive in real time. */
  let shortLease: ReturnType<typeof createControlPlaneApi>;
  /** The same control plane resolving a vertical by slug too, as the hosted one does: to its
   *  serving script (`resolveVerticalFor`). Set once the serving script exists. */
  let bySlug: ReturnType<typeof createControlPlaneApi>;
  let bySlugAt: (ref: string) => ReturnType<typeof createControlPlaneApi>;
  const LEASE = 600;
  const cleanup = () => ({ admin: host.admin, actor: staff, resolveRef: async (ref: string) => deployment(ref) });
  const afterLease = () => new Date(Date.now() + SCOPE_COPY_LEASE_MS + 60_000);

  const push = (tag: string, v: 'v1' | 'v2', extra: object = {}) =>
    app.request(`/verticals/${slug}/previews`, {
      method: 'POST', headers: asStaff, body: JSON.stringify({ tag, versionId: versions[v], empty: true, ...extra }),
    });
  const fresh = async (tag: string) => {
    const res = await push(tag, 'v1', { ttlHours: null });
    expect(res.status, await res.clone().text()).toBe(201);
    const { scopeId: sid } = (await res.json()) as { scopeId: ScopeId };
    storesOf(refOf.get(versions.v1)!).set(sid, { tables: notes('kept'), loadStamp: ulid(), revision: '1' });
    return sid;
  };
  /** Whether the bind onto v2 landed: a move reads its destination's mark before it loads too. */
  const onV2 = async (sid: ScopeId) => (await host.admin.getScopeRecord(staff, t, sid))?.verticalVersionId === versions.v2;
  const shred = (sid: ScopeId, subject: string) =>
    app.request(`/tenants/${t}/scopes/${sid}/subjects/${subject}/shred`, { method: 'POST', headers: asStaff });
  const reap = (tag: string) => app.request(`/verticals/${slug}/previews/${tag}`, { method: 'DELETE', headers: asStaff });
  /** The carry's two entries, by version. The preview's own creation also ledgered v1, as the
   *  destination of its first restore, and is left out. */
  const ledgerOf = async (sid: ScopeId) =>
    Object.fromEntries((await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid }))
      .filter((copy) => !(copy.scriptRef === refOf.get(versions.v1) && copy.role === 'destination'))
      .map((copy) => [copy.scriptRef === refOf.get(versions.v1) ? 'v1' : 'v2', copy.state]));
  /** A carry that stops where `hook` matches and never continues: the crash. */
  const crashAt = (which: 'restore' | 'marker', ref: string, sid: ScopeId) => {
    let reached!: () => void;
    const at = new Promise<void>((resolve) => (reached = resolve));
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    hooks[which] = async (r, s) => {
      if (r !== ref || s !== sid) return;
      reached();
      await held;
    };
    return { at, release };
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-copy-recovery-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(3)) });
    const options = {
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      platformBaseDomains: ['global.substrat.run'],
      provisionRetryDelaysMs: [1],
      resolveVerticalVersion: async (s: string, versionId: string) => {
        const ref = s === slug ? refOf.get(versionId) : undefined;
        return ref ? deployment(ref) : undefined;
      },
      resolveVerticalRef: async (ref: string) => deployment(ref),
    };
    app = createControlPlaneApi(options);
    shortLease = createControlPlaneApi({ ...options, copyLeaseMs: LEASE });
    bySlugAt = (ref) => createControlPlaneApi({ ...options, resolveVertical: async () => deployment(ref) });
    bySlug = createControlPlaneApi({
      ...options,
      // As the hosted resolver: the vertical's serving script, read live.
      resolveVertical: async (s: string) => {
        if (s !== slug) return undefined;
        const ref = (await host.admin.verticalServing(staff, slug))?.ref;
        if (!ref) return undefined;
        await hooks.slugResolved?.(ref, '');
        return deployment(ref);
      },
    });
    await host.admin.createTenant(staff, { id: t, slug: 'crash-co', name: 'Crash Co' });
    await host.admin.registerVertical(staff, { slug, name: 'Crash Vert', source: 'cli', ownerTenant: t });
    for (const v of ['v1', 'v2'] as const) {
      const id = ulid();
      const ref = `${slug}-${id.toLowerCase()}`;
      await host.admin.publishVersion(staff, await heldVersion({
        id, verticalSlug: slug, version: v === 'v1' ? '1.0.0' : '1.0.1', manifestDigest: `m-${v}`,
        permissionDigest: 'p', migrationDigest: 'g', deploymentRef: ref,
      }));
      refOf.set(id, ref);
      versions[v] = id;
    }
  });

  afterEach(() => {
    delete hooks.restore;
    delete hooks.marker;
    delete hooks.read;
    delete hooks.exported;
    delete hooks.kept;
    delete hooks.slugResolved;
    delete hooks.listed;
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('a carry of a scope that has had an erasure lands: its load moves no epoch the flip expects', async () => {
    const sid = await fresh('shred-then-carry');
    expect((await shred(sid, ulid())).status).toBe(200);
    const res = await push('shred-then-carry', 'v2');
    expect(res.status, await res.clone().text()).toBeLessThan(300);
    expect((await host.admin.getScopeRecord(staff, t, sid))!.verticalVersionId).toBe(versions.v2);
  });

  it('crash after the move is recorded and before the restore: retry-later, swept, then erasure and reap land', async () => {
    const sid = await fresh('crash-before-restore');
    const subject = ulid();
    const [sealed] = await host.admin.sealSubjectPayloads(staff, t, sid, [{ subjectId: subject, plaintext: 'private' }]);
    const crash = crashAt('restore', refOf.get(versions.v2)!, sid);
    void push('crash-before-restore', 'v2'); // never resumes
    await crash.at;
    expect(await ledgerOf(sid)).toEqual({ v1: 'pending', v2: 'pending' });

    await expectOwed(await shred(sid, subject), 412);
    expect(await host.admin.openSubjectPayloads(staff, t, sid, [{ subjectId: subject, sealed: sealed! }])).toEqual(['private']);
    expect((await reap('crash-before-restore')).status).toBe(412);
    expect(await host.admin.getScopeRecord(staff, t, sid)).toBeDefined();

    // Inside the lease the move still owns its entries: the sweep takes nothing.
    expect(await settleExpiredScopeScriptCopies(cleanup())).toEqual({ claimed: 0, settled: 0, failed: 0 });
    expect(await ledgerOf(sid)).toEqual({ v1: 'pending', v2: 'pending' });

    const swept = await settleExpiredScopeScriptCopies(cleanup(), { now: afterLease() });
    expect(swept.failed).toBe(0);
    // The source is still the route; the destination never received this move's restore, and a
    // move that is slow rather than dead could still deliver it, so its entry stays reachable.
    expect(await ledgerOf(sid)).toEqual({ v1: 'done', v2: 'retained' });
    expect(await settleExpiredScopeScriptCopies(cleanup(), { now: afterLease() })).toEqual({ claimed: 0, settled: 0, failed: 0 });

    redacted.length = 0;
    expect((await shred(sid, subject)).status).toBe(200);
    expect(redacted.sort()).toEqual([`${refOf.get(versions.v1)} ${sid}`, `${refOf.get(versions.v2)} ${sid}`].sort());
    expect(await host.admin.openSubjectPayloads(staff, t, sid, [{ subjectId: subject, sealed: sealed! }])).toEqual([null]);
    expect((await reap('crash-before-restore')).status).toBe(200);
    expect(await host.admin.getScopeRecord(staff, t, sid)).toBeUndefined();
    expect(storesOf(refOf.get(versions.v1)!).has(sid)).toBe(false);
    expect(storesOf(refOf.get(versions.v2)!).has(sid)).toBe(false);
  });

  it.each([
    ['wiped and still named is not asked, and the erasure lands', { wiped: true }, false, 200],
    ['named and not wiped is asked', {}, true, 200],
    ['wiped, whose mark cannot be read, is asked', { wiped: true, unreadable: true }, true, 202],
    ['wiped and named, that an open move goes to, waits for that move', { wiped: true, open: 'before' }, false, 202],
    ['wiped and named, that a move begins to go to as it is judged, waits for that move', { wiped: true, open: 'meanwhile' }, false, 202],
    ['wiped, that the scope is routed to, is asked', { wiped: true, routed: true }, true, 202],
  ] as [string, { wiped?: true; unreadable?: true; open?: 'before' | 'meanwhile'; routed?: true }, boolean, number][])(
    'an erasure over a store %s', async (what, { wiped, unreadable, open, routed }, asked, status) => {
      const sid = await fresh(`erase-${what.length}`);
      const ref = refOf.get(routed ? versions.v1 : versions.v2)!;
      const move = ulid();
      await host.admin.recordScopeScriptCopy(staff, t, sid, ref, move, { role: 'destination', loadStamp: ulid(), leaseMs: 60_000 });
      await host.admin.settleScopeScriptCopy(staff, t, sid, ref, move, 'retained');
      const begin = () => host.admin.recordScopeScriptCopy(staff, t, sid, ref, ulid(), { role: 'destination', loadStamp: ulid(), leaseMs: 60_000 });
      if (open === 'before') await begin();
      if (open === 'meanwhile') hooks.read = async (r) => { if (r === ref) await begin(); };
      storesOf(ref).set(sid, { tables: wiped ? carriedAwayDump({ to: 'elsewhere', at: '2026-10-03T00:00:00.000Z' }) : notes('kept'), loadStamp: ulid(), revision: null });
      if (unreadable) hooks.read = async (r) => { if (r === ref) throw new ControlPlaneError(503, 'app unreachable'); };
      redacted.length = 0;
      const res = await shred(sid, ulid());
      expect([res.status, redacted.includes(`${ref} ${sid}`)], await res.clone().text()).toEqual([status, asked]);
    });

  it('crash after the restore and before the bind: the sweep wipes the unbound copy, and the late bind loses', async () => {
    const sid = await fresh('crash-before-bind');
    const subject = ulid();
    const [sealed] = await host.admin.sealSubjectPayloads(staff, t, sid, [{ subjectId: subject, plaintext: 'private' }]);
    // The source's marker is read again right before the bind: the carry stops there.
    const crash = crashAt('marker', refOf.get(versions.v1)!, sid);
    const moving = push('crash-before-bind', 'v2');
    await crash.at;
    expect(storeOf(refOf.get(versions.v2)!, sid).tables).toEqual(notes('kept'));
    expect(await ledgerOf(sid)).toEqual({ v1: 'pending', v2: 'pending' });

    await expectOwed(await shred(sid, subject), 412);
    expect((await reap('crash-before-bind')).status).toBe(412);

    const swept = await settleExpiredScopeScriptCopies(cleanup(), { now: afterLease() });
    expect(swept.failed).toBe(0);
    expect(await ledgerOf(sid)).toEqual({ v1: 'done', v2: 'done' });
    expect(dumpMetaValue(storeOf(refOf.get(versions.v2)!, sid).tables, CARRIED_AWAY_KEY)).not.toBeNull();

    // The carry was only slow. It now reaches its bind, which its lease no longer covers: the
    // bind is refused, the route stays on the source, and the data is where it always was.
    crash.release();
    expect((await moving).status).toBe(412);
    const scope = (await host.admin.getScopeRecord(staff, t, sid))!;
    expect(scope.verticalVersionId).toBe(versions.v1);
    expect(storeOf(refOf.get(versions.v1)!, sid).tables).toEqual(notes('kept'));
    expect(await ledgerOf(sid)).toEqual({ v1: 'done', v2: 'done' });

    expect((await shred(sid, subject)).status).toBe(200);
    expect(await host.admin.openSubjectPayloads(staff, t, sid, [{ subjectId: subject, sealed: sealed! }])).toEqual([null]);
    expect((await reap('crash-before-bind')).status).toBe(200);
    expect(await host.admin.getScopeRecord(staff, t, sid)).toBeUndefined();
  });

  it('a carry inside its lease confirms with its bind and leaves the sweep nothing', async () => {
    const sid = await fresh('live-carry');
    const pushed = await push('live-carry', 'v2');
    expect(pushed.status, await pushed.clone().text()).toBe(200);
    expect(await ledgerOf(sid)).toEqual({ v1: 'done', v2: 'done' });
    expect(dumpMetaValue(storeOf(refOf.get(versions.v1)!, sid).tables, CARRIED_AWAY_KEY)).not.toBeNull();
    expect(storeOf(refOf.get(versions.v2)!, sid).tables).toEqual(notes('kept'));
    const swept = await settleExpiredScopeScriptCopies(cleanup(), { now: afterLease() });
    expect(swept.claimed).toBe(0);
  });

  // The destination restore carries the move's lease and refuses itself past it (#1722), so a
  // carry that is slow rather than dead cannot land a copy after the sweep, reap or erasure that
  // waited for its lease.
  const pushShort = (tag: string) => shortLease.request(`/verticals/${slug}/previews`, {
    method: 'POST', headers: asStaff, body: JSON.stringify({ tag, versionId: versions.v2, empty: true }),
  });
  const outlive = () => new Promise((resolve) => setTimeout(resolve, LEASE + 100));

  it('a restore that resumes after its lease ran out is refused and writes nothing', async () => {
    const sid = await fresh('fence-lapsed');
    const crash = crashAt('restore', refOf.get(versions.v2)!, sid);
    const moving = pushShort('fence-lapsed');
    await crash.at;
    await outlive();
    crash.release();
    const refused = await moving;
    expect(refused.status).toBe(412);
    expect(await refused.text()).toContain('lease ran out');
    expect(storesOf(refOf.get(versions.v2)!).has(sid)).toBe(false);
    expect(storeOf(refOf.get(versions.v1)!, sid).tables).toEqual(notes('kept'));
    expect((await host.admin.getScopeRecord(staff, t, sid))!.verticalVersionId).toBe(versions.v1);
  });

  it('a restore that resumes after the scope was reaped is refused and writes nothing', async () => {
    const sid = await fresh('fence-reaped');
    const crash = crashAt('restore', refOf.get(versions.v2)!, sid);
    const moving = pushShort('fence-reaped');
    await crash.at;
    await outlive();
    expect((await settleExpiredScopeScriptCopies(cleanup())).failed).toBe(0);
    expect((await reap('fence-reaped')).status).toBe(200);
    expect(await host.admin.getScopeRecord(staff, t, sid)).toBeUndefined();
    crash.release();
    expect((await moving).status).toBe(412);
    expect(storesOf(refOf.get(versions.v1)!).has(sid)).toBe(false);
    expect(storesOf(refOf.get(versions.v2)!).has(sid)).toBe(false);
  });

  it('a restore inside its lease lands', async () => {
    const sid = await fresh('fence-live');
    const pushed = await pushShort('fence-live');
    expect(pushed.status, await pushed.clone().text()).toBe(200);
    expect(storeOf(refOf.get(versions.v2)!, sid).tables).toEqual(notes('kept'));
  });

  // The decided adopt/rebind policy (#1722): once the move is confirmed, the old copy is not a
  // backout. It is eligible, and the sweep wipes it under the same fence as a carry's source:
  // a copy that took a write since the export is kept for staff, never deleted. A move that
  // fails keeps its source. Rollback is an explicit snapshot taken before the move.
  const install = async () => {
    const sid = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: sid, vertical: slug });
    await host.admin.activateScope(staff, t, sid);
    await host.admin.bindScopeVersion(staff, t, sid, versions.v1);
    // A legacy install: routed by its version's own script, not born on the serving one.
    await host.admin.setScopeServingRef(staff, t, sid, null);
    storesOf(refOf.get(versions.v1)!).set(sid, { tables: notes('kept'), loadStamp: ulid(), revision: '1' });
    return sid;
  };
  const SERVING = `${slug}-serving`;
  const TARGET = 'crash-dst';
  const TARGET_SERVING = `${TARGET}-serving`;
  const ledgerByRef = async (sid: ScopeId) =>
    Object.fromEntries((await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid }))
      .map((copy) => [copy.scriptRef, copy.state]));
  const wiped = (ref: string, sid: ScopeId) => dumpMetaValue(storeOf(ref, sid).tables, CARRIED_AWAY_KEY) !== null;
  const servingOnce = (() => {
    let done: Promise<void> | undefined;
    return () => (done ??= (async () => {
      await host.admin.setVerticalServing(staff, slug, { ref: SERVING, versionId: versions.v2, doClasses: [], migrationTag: 't1' });
      await host.admin.registerVertical(staff, { slug: TARGET, name: 'Crash Dst', source: 'cli', ownerTenant: t });
      const id = ulid();
      await host.admin.publishVersion(staff, await heldVersion({
        id, verticalSlug: TARGET, version: '1.0.0', manifestDigest: 'm-dst', permissionDigest: 'p', migrationDigest: 'g',
        deploymentRef: `${TARGET}-${id.toLowerCase()}`,
      }));
      await host.admin.setVerticalServing(staff, TARGET, { ref: TARGET_SERVING, versionId: id, doClasses: [], migrationTag: 't1' });
    })());
  })();

  for (const [move, to, call] of [
    ['adopt', SERVING, (sid: ScopeId) => app.request(`/tenants/${t}/scopes/${sid}/adopt-serving`, { method: 'POST', headers: asStaff })],
    ['rebind', TARGET_SERVING, (sid: ScopeId) => app.request(`/tenants/${t}/scopes/${sid}/rebind-vertical`, {
      method: 'POST', headers: asStaff, body: JSON.stringify({ vertical: TARGET }),
    })],
  ] as const) {
    it(`a confirmed ${move} leaves the old copy eligible, and the sweep wipes it`, async () => {
      await servingOnce();
      const sid = await install();
      const from = refOf.get(versions.v1)!;
      const res = await call(sid);
      expect(res.status, await res.clone().text()).toBe(200);
      expect(await ledgerByRef(sid)).toEqual({ [from]: 'eligible', [to]: 'done' });
      expect(storeOf(from, sid).tables).toEqual(notes('kept')); // nothing is wiped before the sweep
      await sweepScopeScriptCopies(cleanup());
      expect(await ledgerByRef(sid)).toEqual({ [from]: 'done', [to]: 'done' });
      expect(wiped(from, sid)).toBe(true);
      expect(storeOf(to, sid).tables).toEqual(notes('kept'));
      // Erasure as before: the route, and nothing the ledger has settled.
      redacted.length = 0;
      expect((await shred(sid, ulid())).status).toBe(200);
      expect(redacted).toEqual([`${to} ${sid}`]);
    });

    it(`a ${move} of a scope that has had an erasure lands: its load moves no epoch the flip expects`, async () => {
      await servingOnce();
      const sid = await install();
      expect((await shred(sid, ulid())).status).toBe(200);
      const res = await call(sid);
      expect(res.status, await res.clone().text()).toBe(200);
    });

    it(`a ${move} whose old copy took a write after the export keeps it for staff`, async () => {
      await servingOnce();
      const sid = await install();
      const from = refOf.get(versions.v1)!;
      expect((await call(sid)).status).toBe(200);
      const before = storeOf(from, sid);
      storesOf(from).set(sid, { ...before, tables: notes('kept', 'late write'), revision: '2' });
      const { moveId } = (await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid })).find((c) => c.scriptRef === from)!;
      // A row or a settle that cannot be written leaves the copy to the next sweep, and the row is filed once.
      for (const verb of ['recordOpsFailure', 'settleScopeScriptCopy'] as const) {
        const away = vi.spyOn(host.admin, verb).mockRejectedValueOnce(new Error('directory away'));
        await sweepScopeScriptCopies(cleanup(), { tenantId: t, scopeId: sid });
        away.mockRestore();
        expect((await ledgerByRef(sid))[from]).toBe('eligible');
      }
      await sweepScopeScriptCopies(cleanup(), { tenantId: t, scopeId: sid });
      expect((await ledgerByRef(sid))[from]).toBe('kept');
      expect(storeOf(from, sid).tables).toEqual(notes('kept', 'late write'));
      // Staff's own row, naming the scope and the move by id and nothing of the app's.
      const told = await host.admin.listOpsFailures(staff, { scopeId: sid });
      expect(told).toMatchObject([{ operation: 'scope.carry', stage: 'source-copy-kept', tenantId: null, vertical: null, status: 409, code: 'conflict', reference: moveId }]);
      expect(told[0]!.message).not.toContain(slug);
    });

    it(`a ${move} that fails keeps its source, and the sweep leaves it`, async () => {
      await servingOnce();
      const sid = await install();
      const from = refOf.get(versions.v1)!;
      failRestoreInto = to;
      try {
        expect((await call(sid)).status).toBeGreaterThanOrEqual(500);
      } finally {
        failRestoreInto = null;
      }
      // The load got no answer, so its target is waited for until it can land no more.
      expect(await ledgerByRef(sid)).toEqual({ [from]: 'retained', [to]: 'pending' });
      expect((await host.admin.getScopeRecord(staff, t, sid))!.servingRef ?? null).toBeNull();
      await sweepScopeScriptCopies(cleanup(), { now: afterLease() });
      expect(await ledgerByRef(sid)).toEqual({ [from]: 'retained', [to]: 'retained' });
      expect(storeOf(from, sid).tables).toEqual(notes('kept'));
    });
  }

  describe('a move of an install whose load got no answer', () => {
    const PATHS = [
      ['an adopt', 'adopt-serving', () => ({}), () => SERVING],
      ["a bind onto a version's own script", 'version', () => ({ versionId: versions.v2 }), () => refOf.get(versions.v2)!],
    ] as const;
    /** An install whose move to `to` failed in its load, as `status` says. */
    const failed = async ([, verb, body, target]: (typeof PATHS)[number], status: number) => {
      await servingOnce();
      const sid = await install();
      const to = target();
      const go = () => app.request(`/tenants/${t}/scopes/${sid}/${verb}`, { method: 'POST', headers: asStaff, body: JSON.stringify(body()) });
      hooks.restore = async (ref) => { if (ref === to) throw new ControlPlaneError(status, 'from the app'); };
      expect((await go()).status).toBeGreaterThanOrEqual(400);
      delete hooks.restore;
      redacted.length = 0;
      return { sid, to, from: refOf.get(versions.v1)!, go };
    };

    it.each(PATHS)('%s stays open until its lease is over, and a load that lands before then is gone after it', async (...path) => {
      const { sid, to } = await failed(path, 503);
      const subject = ulid();
      await expectOwed(await shred(sid, subject), 412);
      expect(redacted).toEqual([]);
      const { loadStamp } = (await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid })).find((c) => c.scriptRef === to)!;
      storesOf(to).set(sid, { tables: notes('kept'), loadStamp, revision: null }); // it lands now
      await sweepScopeScriptCopies(cleanup(), { now: afterLease() });
      expect(storeOf(to, sid).tables).not.toEqual(notes('kept'));
      await app.retryOwedErasures({ actor: staff, due: (await host.admin.dueOwedErasures!(staff, '9999-01-01T00:00:00.000Z', 100)).filter((o) => o.subjectId === subject) });
      expect((await host.admin.owedErasures!(staff, t)).erasures.filter((o) => o.subjectId === subject)).toEqual([]);
      expect(redacted).toContain(`${refOf.get(versions.v1)} ${sid}`);
    });

    it.each(PATHS)('%s is made again at once', async (...path) => {
      const { sid, to, go } = await failed(path, 503);
      const again = await go();
      expect(again.status, await again.clone().text()).toBe(200);
      expect(storeOf(to, sid).tables).toEqual(notes('kept'));
    });

    it.each(PATHS)('%s stays open where the next try was refused', async (...path) => {
      const { sid, to, go } = await failed(path, 503);
      hooks.restore = async (ref) => { if (ref === to) throw new ControlPlaneError(422, 'from the app'); };
      expect((await go()).status).toBeGreaterThanOrEqual(400);
      delete hooks.restore;
      const copies = (await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid })).filter((c) => c.scriptRef === to);
      expect(copies.map((c) => c.state).sort()).toEqual(['pending', 'retained']);
      await expectOwed(await shred(sid, ulid()), 412);
    });

    it.each(PATHS)('%s: one the app refused is over at once', async (...path) => {
      const { sid, from, to } = await failed(path, 422);
      expect(await ledgerByRef(sid)).toEqual({ [from]: 'retained', [to]: 'retained' });
      expect((await shred(sid, ulid())).status).toBe(200);
    });
  });

  it('two moves of one scope that each keep their old copy file a row each, in one sweep', async () => {
    await servingOnce();
    const sid = await install();
    const leave = [
      [refOf.get(versions.v1)!, await app.request(`/tenants/${t}/scopes/${sid}/adopt-serving`, { method: 'POST', headers: asStaff })],
      [SERVING, await app.request(`/tenants/${t}/scopes/${sid}/rebind-vertical`, { method: 'POST', headers: asStaff, body: JSON.stringify({ vertical: TARGET }) })],
    ] as const;
    for (const [from, res] of leave) {
      expect(res.status, await res.clone().text()).toBe(200);
      storesOf(from).set(sid, { ...storeOf(from, sid), tables: notes('kept', 'late write'), revision: '2' });
    }
    const moves = (await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid })).filter((c) => c.role === 'source').map((c) => c.moveId);
    expect(new Set(moves).size).toBe(2);
    await sweepScopeScriptCopies(cleanup(), { tenantId: t, scopeId: sid });
    const told = await host.admin.listOpsFailures(staff, { scopeId: sid });
    expect(told.map((row) => row.reference).sort()).toEqual([...moves].sort());
  });

  // A fork writes a copy into a script before anything routes the new scope there: the preview's
  // restore into the PR version's script, a snapshot's copy inside its source's script. Both are
  // in the ledger before the write (#1722), so a bind that fails afterwards (or a request that
  // dies there) leaves a copy that reap and erasure still reach, not an orphan of the source's
  // data. Each test fails the fork's bind once.
  const failNextBind = () => vi.spyOn(host.admin, 'bindScopeVersion')
    .mockRejectedValueOnce(new ControlPlaneError(503, 'directory unavailable'));
  const forkedPreview = async (tag: string) => {
    await servingOnce();
    const prod = await install();
    // A preview URL derives from its source's hostname.
    await host.admin.bindHostname(staff, {
      hostname: `${tag}-acme.global.substrat.run`, tenantId: t, scopeId: prod, surface: 'app', region: null, canonical: true,
    });
    const bind = failNextBind();
    try {
      const res = await app.request(`/verticals/${slug}/previews`, {
        method: 'POST', headers: asStaff, body: JSON.stringify({ tag, versionId: versions.v2, sourceScopeId: prod, ttlHours: null }),
      });
      expect(res.status, await res.clone().text()).toBeGreaterThanOrEqual(500);
    } finally {
      bind.mockRestore();
    }
    const preview = (await host.admin.listScopes(staff, { tenantId: t })).find((sc) => sc.forkedFrom === prod)!;
    expect(storeOf(refOf.get(versions.v2)!, preview.id).tables).toEqual(notes('kept'));
    return { prod, preview: preview.id };
  };
  const forkedSnapshot = async () => {
    await servingOnce();
    const prod = await install();
    const bind = failNextBind();
    try {
      const res = await app.request(`/tenants/${t}/scopes/${prod}/snapshots`, { method: 'POST', headers: asStaff, body: '{}' });
      expect(res.status).toBeGreaterThanOrEqual(500);
    } finally {
      bind.mockRestore();
    }
    const snap = (await host.admin.listScopes(staff, { tenantId: t })).find((sc) => sc.forkedFrom === prod)!;
    expect(storeOf(refOf.get(versions.v1)!, snap.id).tables).toEqual(notes('kept'));
    return { prod, snap: snap.id };
  };

  it('a copy whose wipe landed and whose ledger write did not is settled done, and its observer hears foundWiped (#3540)', async () => {
    await servingOnce();
    const sid = await install();
    const from = refOf.get(versions.v1)!;
    expect((await app.request(`/tenants/${t}/scopes/${sid}/adopt-serving`, { method: 'POST', headers: asStaff })).status).toBe(200);
    // An earlier runner's wipe landed in the old script; its settle never reached the ledger.
    storesOf(from).set(sid, { tables: carriedAwayDump({ to: SERVING, at: new Date().toISOString() }), loadStamp: ulid(), revision: null });
    const heard: [string, string][] = [];
    await sweepScopeScriptCopies(cleanup(), {
      onCopy: (copy, outcome) => { if (copy.scopeId === sid) heard.push([copy.scriptRef, outcome]); },
    });
    expect(await ledgerByRef(sid)).toEqual({ [from]: 'done', [SERVING]: 'done' });
    // This runner wiped nothing, so its receipt does not say `done`.
    expect(heard).toEqual([[from, 'foundWiped']]);
  });

  /** What a script answers of a scope in its facet, where its version does not bind the supervisor class: the emptied object. */
  const emptiedObject = (): Store =>
    ({ tables: carriedAwayDump({ to: 'scope-class:supervised', at: new Date().toISOString() }), loadStamp: ulid(), revision: null });
  const waitingRows = async (sid: ScopeId) =>
    (await host.admin.listOpsFailures(staff, { scopeId: sid })).filter((f) => f.stage === 'copy-in-facet').map((f) => f.message);

  it('a copy in a facet its script does not reach waits: asked again each pass, told to staff once, asked by an erasure, and wiped once the class is bound', async () => {
    await servingOnce();
    const sid = await install();
    const from = refOf.get(versions.v1)!;
    const inFacet = storeOf(from, sid);
    expect((await app.request(`/tenants/${t}/scopes/${sid}/adopt-serving`, { method: 'POST', headers: asStaff })).status).toBe(200);
    storesOf(from).set(sid, emptiedObject());
    const heard: string[] = [];
    const sweep = () => sweepScopeScriptCopies(cleanup(), { onCopy: (copy, outcome) => { if (copy.scopeId === sid) heard.push(outcome); } });
    await sweep();
    await sweep();
    expect(await ledgerByRef(sid)).toEqual({ [from]: 'eligible', [SERVING]: 'done' });
    const told = await waitingRows(sid);
    expect(told).toHaveLength(1);
    expect(told[0]).toContain('does not bind the supervisor class');

    redacted.length = 0;
    await expectOwed(await shred(sid, ulid()), 409);
    expect(redacted).toContain(`${from} ${sid}`);

    // A version with the class is served there: the script answers for the facet again.
    storesOf(from).set(sid, inFacet);
    await sweep();
    expect(await ledgerByRef(sid)).toEqual({ [from]: 'done', [SERVING]: 'done' });
    expect(wiped(from, sid)).toBe(true);
    expect(heard).toEqual(['skipped', 'skipped', 'done']);
  });

  it('a removal is refused while such a copy stands, and takes it once the class is bound', async () => {
    await servingOnce();
    const sid = await install();
    const from = refOf.get(versions.v1)!;
    const inFacet = storeOf(from, sid);
    expect((await app.request(`/tenants/${t}/scopes/${sid}/adopt-serving`, { method: 'POST', headers: asStaff })).status).toBe(200);
    storesOf(from).set(sid, emptiedObject());
    await sweepScopeScriptCopies(cleanup());
    await expect(reapScopeScriptCopies(cleanup(), t, sid)).rejects.toThrow('does not bind the supervisor class');
    expect((await ledgerByRef(sid))[from]).toBe('eligible');
    storesOf(from).set(sid, inFacet);
    expect(await reapScopeScriptCopies(cleanup(), t, sid)).toEqual({ storageStranded: false });
    expect(storesOf(from).has(sid)).toBe(false);
  });

  it('one whose store never says that it is shut is told to staff too, before any wipe is tried', async () => {
    await servingOnce();
    const sid = await install();
    const from = refOf.get(versions.v1)!;
    expect((await app.request(`/tenants/${t}/scopes/${sid}/adopt-serving`, { method: 'POST', headers: asStaff })).status).toBe(200);
    storesOf(from).set(sid, emptiedObject());
    // A later move went there, so the clean-up waits for a store that says since when it is shut.
    const later = ulid();
    await host.admin.recordScopeScriptCopy(staff, t, sid, from, later, { role: 'destination' });
    await host.admin.settleScopeScriptCopy(staff, t, sid, from, later, 'done');
    const wipes = vi.fn();
    const resolveRef = async (ref: string) => ref !== from ? deployment(ref) : ({
      ...deployment(ref),
      moveSeal: async () => ({ refused: 'changed' }),
      loadMarker: async () => ({ loadStamp: storeOf(from, sid).loadStamp, revision: null, awaits: null, shutSince: null }),
      wipeCarriedCopy: wipes,
    }) as unknown as VerticalClient;
    await retryScopeScriptCopies({ ...cleanup(), resolveRef }, 100, t, undefined, sid);
    expect(wipes).not.toHaveBeenCalled();
    expect(await waitingRows(sid)).toHaveLength(1);
    expect((await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid })).find((c) => c.scriptRef === from && c.role === 'source')?.state).toBe('eligible');
  });

  it('a carry whose source is in a facet its script does not reach leaves the entry for the clean-up', async () => {
    const sid = await fresh('source-in-facet');
    const from = refOf.get(versions.v1)!;
    hooks.marker = async (ref, s) => { if (ref === from && s === sid && (await onV2(sid))) storesOf(from).set(sid, emptiedObject()); };
    expect((await push('source-in-facet', 'v2')).status).toBe(200);
    expect(await ledgerOf(sid)).toEqual({ v1: 'eligible', v2: 'done' });
  });

  it('a carry whose destination is in a facet its script does not reach keeps its source, and loads nothing over it', async () => {
    const sid = await fresh('dest-in-facet');
    const [from, to] = [refOf.get(versions.v1)!, refOf.get(versions.v2)!];
    const emptied = emptiedObject();
    hooks.read = async (ref, s) => { if (ref === to && s === sid && (await onV2(sid))) storesOf(to).set(sid, emptied); };
    await push('dest-in-facet', 'v2');
    expect(storeOf(to, sid)).toEqual(emptied);
    expect(storeOf(from, sid).tables).toEqual(notes('kept'));
    expect((await ledgerOf(sid)).v1).not.toBe('done');
  });

  it('a preview fork whose bind failed is still reaped from the script it was restored into', async () => {
    const { preview } = await forkedPreview('fork-reap');
    expect((await reap('fork-reap')).status).toBe(200);
    expect(await host.admin.getScopeRecord(staff, t, preview)).toBeUndefined();
    expect(storesOf(refOf.get(versions.v2)!).has(preview)).toBe(false);
  });

  it('a preview fork whose bind failed is still reached by erasure', async () => {
    const { preview } = await forkedPreview('fork-erase');
    redacted.length = 0;
    expect((await shred(preview, ulid())).status).toBe(200);
    expect(redacted).toContain(`${refOf.get(versions.v2)} ${preview}`);
  });

  it('a snapshot fork whose bind failed is still reaped from the script it was copied into', async () => {
    const { snap } = await forkedSnapshot();
    expect((await app.request(`/tenants/${t}/scopes/${snap}`, { method: 'DELETE', headers: asStaff })).status).toBe(200);
    expect(await host.admin.getScopeRecord(staff, t, snap)).toBeUndefined();
    expect(storesOf(refOf.get(versions.v1)!).has(snap)).toBe(false);
  });

  it('a snapshot fork whose bind failed is still reached by erasure', async () => {
    const { snap } = await forkedSnapshot();
    redacted.length = 0;
    expect((await shred(snap, ulid())).status).toBe(200);
    expect(redacted).toContain(`${refOf.get(versions.v1)} ${snap}`);
  });

  it('a fork whose bind lands is confirmed with it, and its entry is done', async () => {
    await servingOnce();
    const prod = await install();
    await host.admin.bindHostname(staff, {
      hostname: 'fork-ok-acme.global.substrat.run', tenantId: t, scopeId: prod, surface: 'app', region: null, canonical: true,
    });
    const res = await app.request(`/verticals/${slug}/previews`, {
      method: 'POST', headers: asStaff, body: JSON.stringify({ tag: 'fork-ok', versionId: versions.v2, sourceScopeId: prod, ttlHours: null }),
    });
    expect(res.status, await res.clone().text()).toBe(201);
    const { scopeId: preview } = (await res.json()) as { scopeId: ScopeId };
    expect(await ledgerByRef(preview)).toEqual({ [refOf.get(versions.v2)!]: 'done' });
    const snap = await app.request(`/tenants/${t}/scopes/${prod}/snapshots`, { method: 'POST', headers: asStaff, body: '{}' });
    expect(snap.status).toBe(201);
    const { id: snapId } = (await snap.json()) as { id: ScopeId };
    expect(await ledgerByRef(snapId)).toEqual({ [refOf.get(versions.v1)!]: 'done' });
  });

  // Review r1: the carry's bind confirms its source `retained`; the tail promotes it to
  // `eligible` only after checking the destination was not overtaken, so a sweep in between
  // cannot wipe the one copy a re-carry would need.
  it('a sweep between the bind and the overtaken-destination check leaves the source alone', async () => {
    const sid = await fresh('sweep-before-check');
    const from = refOf.get(versions.v1)!;
    let reached!: () => void;
    const at = new Promise<void>((resolve) => (reached = resolve));
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    hooks.read = async (ref, s) => {
      if (ref !== refOf.get(versions.v2) || s !== sid || !(await onV2(sid))) return;
      reached();
      await held;
    };
    const moving = push('sweep-before-check', 'v2');
    await at;
    expect((await ledgerOf(sid)).v1).toBe('retained');
    await sweepScopeScriptCopies(cleanup());
    expect(storeOf(from, sid).tables).toEqual(notes('kept'));
    release();
    expect((await moving).status).toBe(200);
    expect(await ledgerOf(sid)).toEqual({ v1: 'done', v2: 'done' });
    expect(wiped(from, sid)).toBe(true);
  });

  it('a re-carry reads the erasure epoch before its dump: an erasure inside the dump refuses its restore', async () => {
    const sid = await fresh('recarry-order');
    const to = refOf.get(versions.v2)!;
    const from = refOf.get(versions.v1)!;
    let overtaken = false;
    // The carry's destination is wiped under it (a rollback overtook it) at the tail's check: a re-carry follows.
    hooks.read = async (ref, s) => {
      if (ref !== to || s !== sid || overtaken || !(await onV2(sid))) return;
      overtaken = true;
      storesOf(to).set(sid, { tables: carriedAwayDump({ to: from, at: new Date().toISOString() }), loadStamp: ulid(), revision: null });
      // An erasure lands while the re-carry's dump is being read.
      hooks.exported = async (ref2, s2) => {
        if (ref2 !== from || s2 !== sid) return;
        delete hooks.exported;
        await host.admin.bumpScopeErasureEpoch(staff, t, sid);
      };
    };
    const before = await host.admin.scopeErasureEpoch(staff, t, sid);
    await push('recarry-order', 'v2');
    expect(await host.admin.scopeErasureEpoch(staff, t, sid)).toBe(before + 1);
    // The restore was issued under the epoch from before the dump, so it was refused and landed nothing.
    expect(storeOf(to, sid).tables).not.toEqual(notes('kept'));
  });

  it('a carry is in the ledger before it reads its source, so a removal made meanwhile finds it', async () => {
    const sid = await fresh('carry-entry');
    let open: unknown;
    hooks.exported = async (ref, s) => {
      if (ref === refOf.get(versions.v1) && s === sid) open ??= await ledgerOf(sid);
    };
    expect((await push('carry-entry', 'v2')).status).toBe(200);
    expect(open).toEqual({ v1: 'pending', v2: 'pending' });
  });

  /** A push whose destination is found wiped at the tail's check, so the source is exported again; `during` runs as it is. */
  const recarried = async (tag: string, during: (openHere: string[]) => Promise<void>) => {
    const sid = await fresh(tag);
    const to = refOf.get(versions.v2)!;
    const from = refOf.get(versions.v1)!;
    const entries = async () => (await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid })).filter((e) => e.scriptRef === to);
    let known: string[] | undefined;
    hooks.read = async (ref, s) => {
      if (ref !== to || s !== sid || known || !(await onV2(sid))) return;
      known = (await entries()).map((e) => e.moveId);
      storesOf(to).set(sid, { tables: carriedAwayDump({ to: from, at: new Date().toISOString() }), loadStamp: ulid(), revision: null });
      hooks.exported = async (ref2, s2) => {
        if (ref2 !== from || s2 !== sid) return;
        await during((await entries()).filter((e) => e.state === 'pending' && !known!.includes(e.moveId)).map((e) => e.moveId));
        delete hooks.exported; // a `during` that throws runs again at each retry of the export
      };
    };
    const res = await push(tag, 'v2');
    return { sid, to, res, entries };
  };

  it('a re-carry is in the ledger before it reads its source, so a removal made meanwhile finds it', async () => {
    let open: string[] | undefined;
    const { sid, to, entries } = await recarried('recarry-entry', async (here) => { open = here; });
    expect(open).toHaveLength(1);
    expect((await entries()).find((e) => e.moveId === open![0])?.state).toBe('done');
    expect(storeOf(to, sid).tables).toEqual(notes('kept'));
  });

  it('a re-carry whose export fails leaves no entry of its own open', async () => {
    let open: string[] | undefined;
    let tries = 0;
    const { sid, to, entries } = await recarried('recarry-export-fails', async (here) => {
      open = here;
      tries += 1;
      throw new ControlPlaneError(500, 'the export failed');
    });
    delete hooks.exported;
    expect(tries).toBe(2); // the export and its one retry: it never succeeded
    expect(storeOf(to, sid).tables).not.toEqual(notes('kept'));
    expect(open).toHaveLength(1);
    expect((await entries()).find((e) => e.moveId === open![0])?.state).toBe('done');
  });

  it('a source built before the fence is never wiped: the carry and the sweep both leave it retained (#3230)', async () => {
    const sid = await fresh('prefence-source');
    const from = refOf.get(versions.v1)!;
    unfenced.add(from);
    try {
      expect((await push('prefence-source', 'v2')).status).toBe(200);
      // The carry's own cleanup: no wipe there, and the entry is retained, never swept.
      expect(await ledgerOf(sid)).toEqual({ v1: 'retained', v2: 'done' });
      expect(storeOf(from, sid).tables).toEqual(notes('kept'));
      // An entry a carry promoted and then left, its request dying before it settled: the sweep
      // settles it retained too, and loads nothing into that script.
      const moveId = ulid();
      await host.admin.recordScopeScriptCopy(staff, t, sid, from, moveId, { role: 'source', leaseMs: SCOPE_COPY_LEASE_MS });
      await host.admin.settleScopeScriptCopy(staff, t, sid, from, moveId, 'eligible', { loadStamp: null, revision: null });
      expect(await retryScopeScriptCopies(cleanup())).toMatchObject({ failed: 0 });
      expect((await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid }))
        .find((copy) => copy.moveId === moveId)?.state).toBe('retained');
      expect(storeOf(from, sid).tables).toEqual(notes('kept'));
    } finally {
      unfenced.delete(from);
    }
  });

  // Review r1: every reap drains the ledger when the platform can resolve scripts by ref, even
  // for a scope nothing routes (a fork whose bind never landed), as the preview and GC reaps do.
  it('the scope reap route drains a copy the ledger names though the scope has no route', async () => {
    const prod = await install();
    const fork = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: fork, vertical: slug, forkedFrom: prod, kind: 'archive' });
    await host.admin.setScopeServingRef(staff, t, fork, null);
    const ref = refOf.get(versions.v1)!;
    const move = ulid();
    await host.admin.recordScopeScriptCopy(staff, t, fork, ref, move, { role: 'destination' });
    await host.admin.settleScopeScriptCopy(staff, t, fork, ref, move, 'retained');
    storesOf(ref).set(fork, { tables: notes('forked'), loadStamp: ulid(), revision: '1' });
    const record = (await host.admin.getScopeRecord(staff, t, fork))!;
    expect([record.servingRef ?? null, record.verticalVersionId ?? null]).toEqual([null, null]);
    expect((await app.request(`/tenants/${t}/scopes/${fork}`, { method: 'DELETE', headers: asStaff })).status).toBe(200);
    expect(await host.admin.getScopeRecord(staff, t, fork)).toBeUndefined();
    expect(storesOf(ref).has(fork)).toBe(false);
  });

  // Review r2: a scope nothing routes (no pin, no bound version) keeps its store where its vertical
  // resolves by slug. With per-script resolution wired, reap and erasure must still reach it, and a
  // script that predates the delete verb strands its bytes (200 + storageStranded), never 501s.
  const unrouted = async (opts: { fork?: boolean; archived?: boolean } = {}) => {
    await servingOnce();
    const prod = await install();
    const sid = scopeId.parse(ulid());
    await host.provisionScope(staff, {
      tenantId: t, scopeId: sid, vertical: slug, ...(opts.fork ? { forkedFrom: prod, kind: 'archive' } : {}),
    });
    await host.admin.activateScope(staff, t, sid);
    await host.admin.setScopeServingRef(staff, t, sid, null);
    if (opts.archived) await host.admin.archiveScope(staff, t, sid);
    storesOf(SERVING).set(sid, { tables: notes('unrouted'), loadStamp: ulid(), revision: '1' });
    const record = (await host.admin.getScopeRecord(staff, t, sid))!;
    expect([record.servingRef ?? null, record.verticalVersionId ?? null]).toEqual([null, null]);
    return { prod, sid };
  };

  it('deleting an unrouted fork removes its store where the vertical resolves by slug', async () => {
    const { sid } = await unrouted({ fork: true });
    const res = await bySlug.request(`/tenants/${t}/scopes/${sid}`, { method: 'DELETE', headers: asStaff });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).not.toHaveProperty('storageStranded');
    expect(storesOf(SERVING).has(sid)).toBe(false);
  });

  it('reaping an unrouted archived scope removes its store where the vertical resolves by slug', async () => {
    const { sid } = await unrouted({ archived: true });
    const res = await bySlug.request(`/tenants/${t}/scopes/${sid}/reap`, {
      method: 'POST', headers: asStaff, body: JSON.stringify({ backup: false }),
    });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(storesOf(SERVING).has(sid)).toBe(false);
  });

  it('erasure of an unrouted scope reaches its store where the vertical resolves by slug', async () => {
    const { sid } = await unrouted();
    redacted.length = 0;
    expect((await bySlug.request(`/tenants/${t}/scopes/${sid}/subjects/${ulid()}/shred`, { method: 'POST', headers: asStaff })).status)
      .toBe(200);
    expect(redacted).toEqual([`${SERVING} ${sid}`]);
  });

  // The clean-up never wipes a script the scope may run in: by its pin, its version, or its app's slug.
  describe('a store the scope may run in is not wiped', () => {
    /** A version with no script of its own: a scope bound to it and not pinned runs where its app resolves by slug. */
    const scriptless = async (): Promise<string> => {
      const id = ulid();
      await host.admin.publishVersion(staff, await heldVersion({
        id, verticalSlug: slug, version: `1.0.${id.toLowerCase()}`, manifestDigest: `m-${id}`, permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
      }));
      return id;
    };
    /** A scope bound to such a version, its data where its app resolves by slug. */
    const boundScriptless = async (): Promise<ScopeId> => {
      const { sid } = await unrouted();
      await host.admin.bindScopeVersion(staff, t, sid, await scriptless());
      return sid;
    };
    /** An adopt that has loaded its data and dies as it asks for its bind. */
    const dieBeforeBind = async (sid: ScopeId) => {
      let reached!: () => void;
      const at = new Promise<void>((resolve) => (reached = resolve));
      const bind = vi.spyOn(host.admin, 'bindScopeVersion').mockImplementationOnce(() => { reached(); return new Promise(() => undefined); });
      const before = storeOf(SERVING, sid).loadStamp;
      void adopt(sid);
      await at;
      bind.mockRestore();
      expect(storeOf(SERVING, sid).loadStamp).not.toBe(before);
    };
    const adopt = (sid: ScopeId) => bySlug.request(`/tenants/${t}/scopes/${sid}/adopt-serving`, { method: 'POST', headers: asStaff });
    const bindTo = async (sid: ScopeId, versionId: string) => {
      const res = await bySlug.request(`/tenants/${t}/scopes/${sid}/version`, { method: 'POST', headers: asStaff, body: JSON.stringify({ versionId }) });
      expect(res.status, await res.clone().text()).toBe(200);
    };
    const sweep = async () => expect((await sweepScopeScriptCopies(cleanup(), { now: afterLease() })).failed).toBe(0);

    it('a move of a scope with no script on record that dies before its bind: its data stays, an erasure lands, and the move can be made again', async () => {
      const sid = await boundScriptless();
      await dieBeforeBind(sid);
      await sweep();
      expect(storeOf(SERVING, sid).tables).toEqual(notes('unrouted'));
      expect(await ledgerByRef(sid)).toEqual({ [SERVING]: 'retained' });

      redacted.length = 0;
      const erased = await bySlug.request(`/tenants/${t}/scopes/${sid}/subjects/${ulid()}/shred`, { method: 'POST', headers: asStaff });
      expect(erased.status, await erased.clone().text()).toBe(200);
      expect(redacted).toContain(`${SERVING} ${sid}`);

      const again = await adopt(sid);
      expect(again.status, await again.clone().text()).toBe(200);
      await sweep();
      expect((await host.admin.getScopeRecord(staff, t, sid))!.servingRef).toBe(SERVING);
      expect(storeOf(SERVING, sid).tables).toEqual(notes('unrouted'));
    });

    it('bound to a version with a script since: the store the data was in stays', async () => {
      const sid = await boundScriptless();
      await dieBeforeBind(sid);
      await host.admin.bindScopeVersion(staff, t, sid, versions.v1);
      await sweep();
      expect(storeOf(SERVING, sid).tables).toEqual(notes('unrouted'));
      expect(await ledgerByRef(sid)).toEqual({ [SERVING]: 'retained' });
    });

    it('a move from another script, of a scope bound to a version without one since: both stores stay', async () => {
      await servingOnce();
      const sid = await install();
      const from = refOf.get(versions.v1)!;
      await dieBeforeBind(sid);
      await bindTo(sid, await scriptless());
      await sweep();
      expect([storeOf(SERVING, sid).tables, storeOf(from, sid).tables]).toEqual([notes('kept'), notes('kept')]);
      expect(await ledgerByRef(sid)).toEqual({ [from]: 'retained', [SERVING]: 'retained' });
    });

    it('a carry refused for a bind to a version without a script leaves both stores, named', async () => {
      const sid = await install();
      const [from, to] = [refOf.get(versions.v1)!, refOf.get(versions.v2)!];
      const other = await scriptless();
      const real = host.admin.bindScopeVersion.bind(host.admin);
      const bind = vi.spyOn(host.admin, 'bindScopeVersion').mockImplementationOnce(async (...args) => {
        await real(staff, t, sid, other);
        return real(...args);
      });
      const res = await app.request(`/tenants/${t}/scopes/${sid}/version`, { method: 'POST', headers: asStaff, body: JSON.stringify({ versionId: versions.v2 }) });
      bind.mockRestore();
      expect(res.status, await res.clone().text()).toBe(412);
      expect([storeOf(to, sid).tables, storeOf(from, sid).tables]).toEqual([notes('kept'), notes('kept')]);
      expect(await ledgerByRef(sid)).toEqual({ [from]: 'retained', [to]: 'retained' });
    });
  });

  it('a snapshot of an unrouted scope ledgers the slug-resolved script it lands in', async () => {
    const { sid } = await unrouted();
    const res = await bySlug.request(`/tenants/${t}/scopes/${sid}/snapshots`, { method: 'POST', headers: asStaff, body: '{}' });
    expect(res.status, await res.clone().text()).toBe(201);
    const { id: snap } = (await res.json()) as { id: ScopeId };
    expect(storeOf(SERVING, snap).tables).toEqual(notes('unrouted'));
    // Routed onto the script its copy landed in, by the write that confirmed the move.
    expect(await ledgerByRef(snap)).toEqual({ [SERVING]: 'done' });
    expect((await host.admin.getScopeRecord(staff, t, snap))?.servingRef).toBe(SERVING);
    expect((await bySlug.request(`/tenants/${t}/scopes/${snap}`, { method: 'DELETE', headers: asStaff })).status).toBe(200);
    expect(storesOf(SERVING).has(snap)).toBe(false);
  });

  // An install that has come up and has no script on record is not bound to a script of its own, nor rebound onto another app,
  // whatever the store its app resolves to holds. One still provisioning, and a copy, are judged by that store.
  describe('a scope with no script on record', () => {
    const post = (sid: ScopeId, path: string, body: object) =>
      bySlug.request(`/tenants/${t}/scopes/${sid}/${path}`, { method: 'POST', headers: asStaff, body: JSON.stringify(body) });
    const bindV1 = (sid: ScopeId) => post(sid, 'version', { versionId: versions.v1 });
    const v1Ref = () => refOf.get(versions.v1)!;
    /** Bound to a version with no script of its own: it runs, and has its data, where its app resolves by slug as well. */
    const withoutScript = async (sid: ScopeId) => {
      const id = ulid();
      await host.admin.publishVersion(staff, await heldVersion({
        id, verticalSlug: slug, version: `1.0.${id.toLowerCase()}`, manifestDigest: `m-${id}`, permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
      }));
      await host.admin.bindScopeVersion(staff, t, sid, id);
    };
    /** An install that has not come up yet, with no script on record. */
    const provisioning = async () => {
      await servingOnce();
      const sid = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: sid, vertical: slug });
      await host.admin.setScopeServingRef(staff, t, sid, null);
      storesOf(SERVING).set(sid, { tables: notes('unrouted'), loadStamp: ulid(), revision: '1' });
      return { sid };
    };
    const onlyWoke = () => ({ tables: [{ name: '_substrat_meta', ddl: '', columns: ['key', 'value'], rows: [['write_revision', '1']] }], loadStamp: null, revision: '1' });
    const DOORS = [
      ['a bind of one with no version', v1Ref, bindV1],
      ['a bind', v1Ref, bindV1],
      ['a bind that snapshots first', v1Ref, (sid: ScopeId) => post(sid, 'version', { versionId: versions.v1, snapshot: true })],
      ['a rebind onto another app', () => TARGET_SERVING, (sid: ScopeId) => post(sid, 'rebind-vertical', { vertical: TARGET, ackMigrations: true })],
    ] as const;
    /** What a refusal leaves as it was: the record, the stores and the ledger. */
    const stateOf = async (sid: ScopeId, to: string) => ({
      record: await host.admin.getScopeRecord(staff, t, sid), data: storeOf(SERVING, sid), there: storesOf(to).has(sid), ledger: await ledgerByRef(sid),
    });
    const expectServeFirst = async (res: Response, sid: ScopeId) =>
      expect([res.status, await res.text()]).toEqual([409, expect.stringMatching(new RegExp(`Nothing was changed\\. Serve it first: .*substrat scope adopt-serving ${sid}`))]);

    it.each(DOORS)('%s is refused before anything is written, and goes on once the app serves the scope', async (door, target, call) => {
      const { sid } = await unrouted();
      if (!door.endsWith('no version')) await withoutScript(sid);
      const before = await stateOf(sid, target());
      expect(before).toMatchObject({ there: false, ledger: {} });
      await expectServeFirst(await call(sid), sid);
      expect(await stateOf(sid, target())).toEqual(before);

      const adopted = await post(sid, 'adopt-serving', {});
      expect(adopted.status, await adopted.clone().text()).toBe(200);
      const again = await call(sid);
      expect(again.status, await again.clone().text()).toBe(200);
      const now = (await host.admin.getScopeRecord(staff, t, sid))!;
      expect(storeOf(now.servingRef!, sid).tables).toEqual(notes('unrouted'));
    });

    it('is refused where the store its app resolves to is empty', async () => {
      const { sid } = await unrouted();
      storesOf(SERVING).set(sid, onlyWoke());
      await expectServeFirst(await bindV1(sid), sid);
      expect(await host.admin.getScopeRecord(staff, t, sid)).toMatchObject({ verticalVersionId: null });
    });

    it('is refused where its app resolves to the very script it would be bound to', async () => {
      const { sid } = await unrouted();
      const serving = vi.spyOn(host.admin, 'verticalServing').mockResolvedValue({ ref: v1Ref(), versionId: versions.v1 } as never);
      await expectServeFirst(await bindV1(sid).finally(() => serving.mockRestore()), sid);
      expect(await host.admin.getScopeRecord(staff, t, sid)).toMatchObject({ verticalVersionId: null });
    });

    it('one that comes up while its bind is under way is refused', async () => {
      const { sid } = await provisioning();
      storesOf(SERVING).set(sid, onlyWoke());
      // The store is asked between the two reads of the scope's status.
      hooks.listed = async () => void (await host.admin.activateScope(staff, t, sid));
      await expectServeFirst(await bindV1(sid), sid);
      expect(await host.admin.getScopeRecord(staff, t, sid)).toMatchObject({ status: 'active', verticalVersionId: null });
    });

    it('one bound and still provisioning takes its data along to the version prod is on by then', async () => {
      const { sid } = await provisioning();
      await host.admin.bindScopeVersion(staff, t, sid, versions.v1);
      storesOf(v1Ref()).set(sid, { tables: notes('seeded'), loadStamp: ulid(), revision: '1' });
      storesOf(SERVING).delete(sid);
      const res = await post(sid, 'version', { versionId: versions.v2 });
      expect(res.status, await res.clone().text()).toBe(200);
      expect(await host.admin.getScopeRecord(staff, t, sid)).toMatchObject({ status: 'provisioning', verticalVersionId: versions.v2 });
      expect(storeOf(refOf.get(versions.v2)!, sid).tables).toEqual(notes('seeded'));
    });

    it('a store that is filled while the bind is under way is not left behind', async () => {
      const { sid } = await provisioning();
      storesOf(SERVING).set(sid, onlyWoke());
      // After the first look has read it, and before the one right ahead of the write.
      let looks = 0;
      hooks.listed = async () => { if (++looks === 2) storesOf(SERVING).set(sid, { tables: notes('late'), loadStamp: ulid(), revision: '2' }); };
      const res = await bindV1(sid);
      expect([res.status, await res.text()]).toEqual([409, expect.stringContaining('has data in the script app')]);
      expect(await host.admin.getScopeRecord(staff, t, sid)).toMatchObject({ verticalVersionId: null });
    });

    describe('an install that names its app without the team\'s prefix', () => {
      const BARE = 'own-app';
      const FULL = `crash-co/${BARE}`;
      const REF = 'own-app-serving';
      let versionId: string;
      const named = async (path: string, body: object, sid: ScopeId) =>
        bySlugAt(REF).request(`/tenants/${t}/scopes/${sid}/${path}`, { method: 'POST', headers: asStaff, body: JSON.stringify(body) });
      const bare = async () => {
        const sid = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: t, scopeId: sid, vertical: BARE });
        await host.admin.activateScope(staff, t, sid);
        storesOf(REF).set(sid, { tables: notes('bare'), loadStamp: ulid(), revision: '1' });
        return sid;
      };
      beforeAll(async () => {
        versionId = ulid();
        await host.admin.registerVertical(staff, { slug: FULL, name: 'Own', source: 'cli', ownerTenant: t });
        await host.admin.publishVersion(staff, await heldVersion({
          id: versionId, verticalSlug: FULL, version: '1.0.0', manifestDigest: 'm-own', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: `crash-co-own-app-${versionId.toLowerCase()}`,
        }));
        await host.admin.setVerticalServing(staff, FULL, { ref: REF, versionId, doClasses: [], migrationTag: 't1' });
      });

      it('is refused by a bind, and served by the way on that answer names', async () => {
        const sid = await bare();
        const res = await named('version', { versionId }, sid);
        const text = await res.clone().text();
        await expectServeFirst(res, sid);
        expect(text).not.toContain('a promote of app');
        const adopted = await named('adopt-serving', {}, sid);
        expect(adopted.status, await adopted.clone().text()).toBe(200);
        expect(await host.admin.getScopeRecord(staff, t, sid)).toMatchObject({ servingRef: REF, vertical: FULL, verticalVersionId: versionId });
        expect(storeOf(REF, sid).tables).toEqual(notes('bare'));
        const again = await named('version', { versionId }, sid);
        expect(again.status, await again.clone().text()).toBe(200);
      });

      it('stays as it was while the tenant keeps a store under that name', async () => {
        const sid = await bare();
        const kept = vi.spyOn(host.admin, 'listTenantStores').mockImplementation(async (_a, f) => (f?.vertical === BARE ? [{ binding: 'DB' }] : []) as never);
        const res = await named('adopt-serving', {}, sid).finally(() => kept.mockRestore());
        expect([res.status, await res.text()]).toEqual([409, expect.stringMatching(/the tenant's database DB.*Platform staff decide/)]);
        expect(await host.admin.getScopeRecord(staff, t, sid)).toMatchObject({ vertical: BARE, verticalVersionId: null });
      });
    });

    it('a rebind without its data is refused as one in use, which serving it first would not change', async () => {
      const { sid } = await unrouted();
      await withoutScript(sid);
      const before = await stateOf(sid, TARGET_SERVING);
      const res = await post(sid, 'rebind-vertical', { vertical: TARGET, abandonData: true });
      expect([res.status, await res.text()]).toEqual([409, expect.stringContaining('is in use, so it cannot be moved')]);
      expect(await stateOf(sid, TARGET_SERVING)).toEqual(before);
    });

    it('a rebind within its own app puts the script on record', async () => {
      const { sid } = await unrouted();
      await withoutScript(sid);
      const res = await post(sid, 'rebind-vertical', { vertical: slug });
      expect(res.status, await res.clone().text()).toBe(200);
      expect(await host.admin.getScopeRecord(staff, t, sid)).toMatchObject({ servingRef: SERVING, vertical: slug });
      expect(storeOf(SERVING, sid).tables).toEqual(notes('unrouted'));
    });

    const JUDGED_BY_STORE = [
      ['a bind of one still provisioning', provisioning, v1Ref, bindV1],
      ['a rebind without its data of one still provisioning', async () => { const made = await provisioning(); await withoutScript(made.sid); return made; }, () => TARGET_SERVING,
        (sid: ScopeId) => post(sid, 'rebind-vertical', { vertical: TARGET, abandonData: true })],
      ['a bind of a fork', () => unrouted({ fork: true }), v1Ref, bindV1],
    ] as const;

    it.each(JUDGED_BY_STORE)('%s is refused over a store with data, and nothing is written', async (_, make, target, call) => {
      const { sid } = await make();
      const before = await stateOf(sid, target());
      const res = await call(sid);
      expect([res.status, await res.text()]).toEqual([409, expect.stringMatching(/Nothing was changed\. Platform staff look at where the scope's data is before it moves: ask them/)]);
      expect(await stateOf(sid, target())).toEqual(before);
    });

    it.each(JUDGED_BY_STORE)('%s is refused while that store cannot be asked, and nothing is written', async (_, make, target, call) => {
      const { sid } = await make();
      const before = await stateOf(sid, target());
      hooks.listed = async (ref) => { if (ref === SERVING) throw new ControlPlaneError(503, 'app unreachable'); };
      const res = await call(sid);
      expect([res.status, await res.text()]).toEqual([503, expect.stringContaining('Send this again')]);
      expect(await stateOf(sid, target())).toEqual(before);
    });

    it.each(JUDGED_BY_STORE)('%s goes on over a store that only woke', async (_, make, __, call) => {
      const { sid } = await make();
      storesOf(SERVING).set(sid, onlyWoke());
      const res = await call(sid);
      expect(res.status, await res.clone().text()).toBe(200);
    });

    it('one still provisioning gets its first version over a store that was never provisioned', async () => {
      const { sid } = await provisioning();
      hooks.listed = async (_ref, s) => { if (s === sid) throw new ControlPlaneError(409, scopeNotHeldRefusal(sid)); };
      const res = await bindV1(sid);
      expect(res.status, await res.clone().text()).toBe(200);
      expect(await host.admin.getScopeRecord(staff, t, sid)).toMatchObject({ verticalVersionId: versions.v1 });
    });

    it('one still provisioning is bound to the script it was seeded in', async () => {
      const { sid } = await provisioning();
      storesOf(SERVING).delete(sid);
      storesOf(v1Ref()).set(sid, { tables: notes('seeded'), loadStamp: null, revision: '1' });
      // An app with nothing served in place yet resolves to its prod version's own script.
      const serving = vi.spyOn(host.admin, 'verticalServing').mockResolvedValue({ ref: v1Ref(), versionId: versions.v1 } as never);
      const res = await bindV1(sid).finally(() => serving.mockRestore());
      expect(res.status, await res.clone().text()).toBe(200);
      expect(storeOf(v1Ref(), sid).tables).toEqual(notes('seeded'));
    });

    it.each(['verticalServing', 'listChannels'] as const)('a snapshot is not taken when %s cannot be read', async (read) => {
      const { sid } = await unrouted();
      const spies = [vi.spyOn(host.admin, read).mockRejectedValue(new Error('the directory is unavailable'))];
      if (read === 'listChannels') spies.push(vi.spyOn(host.admin, 'verticalServing').mockResolvedValue(null) as never);
      // The app itself still resolves: only the read that names its script fails.
      const provisioned = vi.spyOn(host, 'provisionScope');
      const res = await bySlugAt(SERVING).request(`/tenants/${t}/scopes/${sid}/snapshots`, { method: 'POST', headers: asStaff, body: '{}' })
        .finally(() => spies.forEach((s) => s.mockRestore()));
      expect(res.status).toBe(500);
      expect(provisioned).not.toHaveBeenCalled();
      provisioned.mockRestore();
    });

    it('its own store is not taken for the copy of a move that ended on it, once it has left and is asked back', async () => {
      const { sid } = await unrouted();
      const bind = vi.spyOn(host.admin, 'bindScopeVersion').mockRejectedValueOnce(new Error('the platform went away'));
      await post(sid, 'adopt-serving', {}).finally(() => bind.mockRestore());
      const own = storeOf(SERVING, sid).tables;
      const serve = (ref: string) => host.admin.setVerticalServing(staff, slug, { ref, versionId: versions.v2, doClasses: [], migrationTag: ulid() });
      await serve(`${slug}-next`);
      // A state from before this refusal.
      await host.admin.bindScopeVersion(staff, t, sid, versions.v1);
      await serve(SERVING);
      storesOf(refOf.get(versions.v1)!).set(sid, { tables: notes('on v1'), loadStamp: ulid(), revision: '1' });
      const res = await post(sid, 'adopt-serving', {});
      expect([res.status, await res.text()]).toEqual([409, expect.stringContaining('that no move on record left there')]);
      expect(storeOf(SERVING, sid).tables).toEqual(own);
    });
  });

  it('a script without the delete verb strands its bytes: 200 and storageStranded, by either reap route', async () => {
    const old = `${slug}-predates-delete`;
    noDeleteVerb.add(old);
    try {
      for (const route of ['delete', 'reap'] as const) {
        await servingOnce();
        const prod = await install();
        const sid = scopeId.parse(ulid());
        await host.provisionScope(staff, {
          tenantId: t, scopeId: sid, vertical: slug, ...(route === 'delete' ? { forkedFrom: prod, kind: 'archive' } : {}),
        });
        await host.admin.activateScope(staff, t, sid);
        await host.admin.setScopeServingRef(staff, t, sid, old);
        if (route === 'reap') await host.admin.archiveScope(staff, t, sid);
        storesOf(old).set(sid, { tables: notes('stranded'), loadStamp: ulid(), revision: '1' });
        const res = route === 'delete'
          ? await bySlug.request(`/tenants/${t}/scopes/${sid}`, { method: 'DELETE', headers: asStaff })
          : await bySlug.request(`/tenants/${t}/scopes/${sid}/reap`, { method: 'POST', headers: asStaff, body: JSON.stringify({ backup: false }) });
        expect(res.status, await res.clone().text()).toBe(200);
        expect(await res.json()).toMatchObject({ storageStranded: true });
      }
    } finally {
      noDeleteVerb.delete(old);
    }
  });

  // Review r3: the slug-resolved script is resolved once, and the copy goes through that ref, so a
  // serving move between the resolution and the ledger read cannot split the bytes from the entry.
  it('a snapshot taken while the serving script moves is ledgered, routed and reaped where its bytes land', async () => {
    const { sid } = await unrouted();
    const moved = `${slug}-serving-next`;
    storesOf(moved).set(sid, { tables: notes('unrouted'), loadStamp: ulid(), revision: '1' });
    hooks.slugResolved = async () => {
      delete hooks.slugResolved; // once: the serving script moves right after the first resolution
      await host.admin.setVerticalServing(staff, slug, { ref: moved, versionId: versions.v2, doClasses: [], migrationTag: 't2' });
    };
    try {
      const res = await bySlug.request(`/tenants/${t}/scopes/${sid}/snapshots`, { method: 'POST', headers: asStaff, body: '{}' });
      expect(res.status, await res.clone().text()).toBe(201);
      const { id: snap } = (await res.json()) as { id: ScopeId };
      const landed = [SERVING, moved].filter((ref) => storesOf(ref).has(snap));
      expect(landed).toHaveLength(1);
      const [where] = landed;
      expect(await ledgerByRef(snap)).toEqual({ [where!]: 'done' });
      expect((await host.admin.getScopeRecord(staff, t, snap))?.servingRef).toBe(where);
      redacted.length = 0;
      expect((await bySlug.request(`/tenants/${t}/scopes/${snap}/subjects/${ulid()}/shred`, { method: 'POST', headers: asStaff })).status)
        .toBe(200);
      expect(redacted).toContain(`${where} ${snap}`);
      expect((await bySlug.request(`/tenants/${t}/scopes/${snap}`, { method: 'DELETE', headers: asStaff })).status).toBe(200);
      expect(storesOf(where!).has(snap)).toBe(false);
    } finally {
      await host.admin.setVerticalServing(staff, slug, { ref: SERVING, versionId: versions.v2, doClasses: [], migrationTag: 't1' });
    }
  });

  // Review r3: a 501 strands bytes for every reap caller, so the reap itself records it.
  it('a reap that strands storage records it for every caller, the preview reap and the GC sweep included', async () => {
    const old = `${slug}-predates-delete`;
    noDeleteVerb.add(old);
    try {
      // The preview reap answers the flag.
      const sid = await fresh('stranded-preview');
      await host.admin.setScopeServingRef(staff, t, sid, old);
      const res = await app.request(`/verticals/${slug}/previews/stranded-preview`, { method: 'DELETE', headers: asStaff });
      expect(res.status, await res.clone().text()).toBe(200);
      expect(await res.json()).toMatchObject({ deleted: sid, storageStranded: true });
      // The GC sweep's reaps call reapScopeScriptCopies directly and drop the row after it: the
      // record is written inside it, before the row goes.
      const gc = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: gc, vertical: slug });
      await host.admin.setScopeServingRef(staff, t, gc, old);
      expect(await reapScopeScriptCopies(cleanup(), t, gc)).toEqual({ storageStranded: true });
      for (const reaped of [sid, gc]) {
        const failures = await host.admin.listOpsFailures(staff, { scopeId: reaped });
        expect(failures.filter((f) => f.stage === 'storage-stranded').map((f) => ({ operation: f.operation, status: f.status })))
          .toEqual([{ operation: 'scope.reap', status: 501 }]);
      }
      // A reap that strands nothing records nothing.
      const clean = await fresh('clean-preview');
      expect((await app.request(`/verticals/${slug}/previews/clean-preview`, { method: 'DELETE', headers: asStaff })).status).toBe(200);
      expect((await host.admin.listOpsFailures(staff, { scopeId: clean })).filter((f) => f.stage === 'storage-stranded')).toEqual([]);
    } finally {
      noDeleteVerb.delete(old);
    }
  });

  // #5537: an entry already stranded is neither asked again nor settled by a later reap's drain.
  it('a reap leaves a stranded entry as it is: its script is not asked, and the entry stays named', async () => {
    const old = `${slug}-stranded-before`;
    noDeleteVerb.add(old);
    const db = new Database(join(dir, '_directory.sqlite'));
    try {
      const sid = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: sid, vertical: slug });
      db.prepare("INSERT INTO scope_script_copies (tenant_id, scope_id, script_ref, move_id, state) VALUES (?, ?, ?, ?, 'stranded')").run(t, sid, old, ulid());
      expect(await reapScopeScriptCopies(cleanup(), t, sid)).toEqual({ storageStranded: false });
      expect(await ledgerByRef(sid)).toEqual({ [old]: 'stranded' });
      expect((await host.admin.listOpsFailures(staff, { scopeId: sid })).filter((f) => f.stage === 'storage-stranded')).toEqual([]);
    } finally {
      db.close();
      noDeleteVerb.delete(old);
    }
  });

  // #5537: what a reap could not wipe stays in the ledger as `stranded`, and no settle takes it back.
  it('a reap that strands storage leaves that script stranded, settles the rest, and nothing settles the stranded entry', async () => {
    const old = `${slug}-predates-delete-ledgered`;
    noDeleteVerb.add(old);
    const db = new Database(join(dir, '_directory.sqlite'));
    const rows = (sid: ScopeId) => db.prepare(
      'SELECT script_ref AS ref, move_id AS move, state, stranded_class AS class FROM scope_script_copies WHERE scope_id = ? ORDER BY script_ref, move_id',
    ).all(sid);
    try {
      // The route, which no entry names, cannot delete; a backfilled copy elsewhere can.
      const sid = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: sid, vertical: slug });
      await host.admin.setScopeServingRef(staff, t, sid, old);
      const v1 = refOf.get(versions.v1)!;
      expect(await host.admin.backfillScopeScriptCopy(staff, t, sid, v1)).toBe('recorded');
      expect(await reapScopeScriptCopies(cleanup(), t, sid)).toEqual({ storageStranded: true });
      expect(rows(sid)).toEqual([
        { ref: old, move: STRANDED_MOVE_ID, state: 'stranded', class: null },
        { ref: v1, move: BACKFILL_MOVE_ID, state: 'done', class: null },
      ].sort((a, b) => a.ref.localeCompare(b.ref)));
      // No settle moves it, a `done` included; a second strand writes nothing.
      for (const to of ['done', 'retained', 'stranded'] as const) {
        expect(await host.admin.settleScopeScriptCopy(staff, t, sid, old, STRANDED_MOVE_ID, to)).toBe(false);
      }
      expect(rows(sid).find((r) => (r as { ref: string }).ref === old)).toMatchObject({ state: 'stranded' });

      // A stranded backfilled entry is not superseded by a tracked entry of the same script settling done.
      const other = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: other, vertical: slug });
      db.prepare(`INSERT INTO scope_script_copies (tenant_id, scope_id, script_ref, move_id, state) VALUES (?, ?, ?, ?, 'stranded')`)
        .run(t, other, old, BACKFILL_MOVE_ID);
      const move = ulid();
      await host.admin.recordScopeScriptCopy(staff, t, other, old, move, { role: 'destination' });
      expect(await host.admin.settleScopeScriptCopy(staff, t, other, old, move, 'done')).toBe(true);
      expect(rows(other)).toEqual([
        { ref: old, move: BACKFILL_MOVE_ID, state: 'stranded', class: null },
        { ref: old, move, state: 'done', class: null },
      ].sort((a, b) => a.move.localeCompare(b.move)));
    } finally {
      db.close();
      noDeleteVerb.delete(old);
    }
  });

  // #5537: one storage is one stranded entry and one record, however often the reap is tried.
  it('a reap tried again after a strand on the route leaves one entry and one record for that storage', async () => {
    const route = `${slug}-a-route-predates-delete`;
    const other = `${slug}-z-other-away`;
    noDeleteVerb.add(route);
    const db = new Database(join(dir, '_directory.sqlite'));
    try {
      const sid = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: sid, vertical: slug });
      await host.admin.setScopeServingRef(staff, t, sid, route);
      expect(await host.admin.backfillScopeScriptCopy(staff, t, sid, route)).toBe('recorded');
      expect(await host.admin.backfillScopeScriptCopy(staff, t, sid, other)).toBe('recorded');
      // The first try strands the route, then cannot reach the other script; the second reaches it.
      const away = { ...cleanup(), resolveRef: async (ref: string) => (ref === other ? null : deployment(ref)) };
      await expect(reapScopeScriptCopies(away, t, sid)).rejects.toThrow(/cannot be reached/);
      expect(await reapScopeScriptCopies(cleanup(), t, sid)).toEqual({ storageStranded: true });
      expect(db.prepare('SELECT script_ref AS ref, move_id AS move, state FROM scope_script_copies WHERE scope_id = ? ORDER BY script_ref').all(sid)).toEqual([
        { ref: route, move: BACKFILL_MOVE_ID, state: 'stranded' },
        { ref: other, move: BACKFILL_MOVE_ID, state: 'done' },
      ]);
      expect((await host.admin.listOpsFailures(staff, { scopeId: sid })).filter((f) => f.stage === 'storage-stranded')).toHaveLength(1);
    } finally {
      db.close();
      noDeleteVerb.delete(route);
    }
  });

  // #5537: an old strand does not hide a script used again since: its new copy is asked like any other.
  it('a reap asks a script that holds a new live entry beside its stranded one', async () => {
    const used = `${slug}-used-again`;
    const db = new Database(join(dir, '_directory.sqlite'));
    try {
      const sid = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: sid, vertical: slug });
      await host.admin.setScopeServingRef(staff, t, sid, used);
      db.prepare("INSERT INTO scope_script_copies (tenant_id, scope_id, script_ref, move_id, state) VALUES (?, ?, ?, ?, 'stranded')").run(t, sid, used, ulid());
      const move = ulid();
      await host.admin.recordScopeScriptCopy(staff, t, sid, used, move, { role: 'destination' });
      expect(await host.admin.settleScopeScriptCopy(staff, t, sid, used, move, 'retained')).toBe(true);
      storesOf(used).set(sid, { tables: notes('again'), loadStamp: ulid(), revision: '1' });
      expect(await reapScopeScriptCopies(cleanup(), t, sid)).toEqual({ storageStranded: false });
      expect(storesOf(used).has(sid)).toBe(false);
      expect(db.prepare('SELECT state FROM scope_script_copies WHERE scope_id = ? ORDER BY state').all(sid)).toEqual([{ state: 'done' }, { state: 'stranded' }]);
    } finally {
      db.close();
    }
  });

  // #5537: the slug fallback does not ask or record again a script the drain before it stranded.
  it('the slug fallback after the drain stranded the same script leaves one entry and one record', async () => {
    const { sid } = await unrouted({ fork: true });
    expect(await host.admin.backfillScopeScriptCopy(staff, t, sid, SERVING)).toBe('recorded');
    noDeleteVerb.add(SERVING);
    const db = new Database(join(dir, '_directory.sqlite'));
    try {
      const res = await bySlug.request(`/tenants/${t}/scopes/${sid}`, { method: 'DELETE', headers: asStaff });
      expect(res.status, await res.clone().text()).toBe(200);
      expect(await res.json()).toMatchObject({ storageStranded: true });
      expect(db.prepare('SELECT move_id AS move, state FROM scope_script_copies WHERE scope_id = ?').all(sid)).toEqual([{ move: BACKFILL_MOVE_ID, state: 'stranded' }]);
      expect((await host.admin.listOpsFailures(staff, { scopeId: sid })).filter((f) => f.stage === 'storage-stranded')).toHaveLength(1);
    } finally {
      db.close();
      noDeleteVerb.delete(SERVING);
    }
  });

  // #5537: the reap's slug fallback strands under the script its client names.
  it('a reap through the deployment the app resolves to records the stranded entry under that script', async () => {
    const { sid } = await unrouted({ fork: true });
    noDeleteVerb.add(SERVING);
    try {
      const res = await bySlug.request(`/tenants/${t}/scopes/${sid}`, { method: 'DELETE', headers: asStaff });
      expect(res.status, await res.clone().text()).toBe(200);
      expect(await res.json()).toMatchObject({ storageStranded: true });
      expect(await ledgerByRef(sid)).toEqual({ [SERVING]: 'stranded' });
    } finally {
      noDeleteVerb.delete(SERVING);
    }
  });

  // Review r4: a fork of a bound source routes by its bound version, not by a pin to that
  // version's script, so binding the fork onward carries its data like any other scope's.
  it('a snapshot of a bound source routes by its version, and a later bind carries its data', async () => {
    await servingOnce();
    const prod = await install();
    const res = await app.request(`/tenants/${t}/scopes/${prod}/snapshots`, { method: 'POST', headers: asStaff, body: '{}' });
    expect(res.status, await res.clone().text()).toBe(201);
    const { id: snap } = (await res.json()) as { id: ScopeId };
    const before = (await host.admin.getScopeRecord(staff, t, snap))!;
    expect([before.servingRef ?? null, before.verticalVersionId]).toEqual([null, versions.v1]);
    expect(await ledgerByRef(snap)).toEqual({ [refOf.get(versions.v1)!]: 'done' });
    const bound = await app.request(`/tenants/${t}/scopes/${snap}/version`, {
      method: 'POST', headers: asStaff, body: JSON.stringify({ versionId: versions.v2 }),
    });
    expect(bound.status, await bound.clone().text()).toBe(200);
    const after = (await host.admin.getScopeRecord(staff, t, snap))!;
    expect([after.servingRef ?? null, after.verticalVersionId]).toEqual([null, versions.v2]);
    expect(storeOf(refOf.get(versions.v2)!, snap).tables).toEqual(notes('kept'));
  });

  // Review r4: the reap routes' slug fallback records the storage it strands, as the ledger reap does.
  it('the slug fallback records what it strands, by either reap route', async () => {
    noDeleteVerb.add(SERVING);
    try {
      for (const route of ['delete', 'reap'] as const) {
        const { sid } = await unrouted(route === 'delete' ? { fork: true } : { archived: true });
        const res = route === 'delete'
          ? await bySlug.request(`/tenants/${t}/scopes/${sid}`, { method: 'DELETE', headers: asStaff })
          : await bySlug.request(`/tenants/${t}/scopes/${sid}/reap`, { method: 'POST', headers: asStaff, body: JSON.stringify({ backup: false }) });
        expect(res.status, await res.clone().text()).toBe(200);
        expect(await res.json()).toMatchObject({ storageStranded: true });
        const stranded = (await host.admin.listOpsFailures(staff, { scopeId: sid })).filter((f) => f.stage === 'storage-stranded');
        expect(stranded.map((f) => ({ operation: f.operation, status: f.status }))).toEqual([{ operation: 'scope.reap', status: 501 }]);
      }
    } finally {
      noDeleteVerb.delete(SERVING);
    }
  });

  // A backup reads the one script the scope routes to, and a reap wipes every script the ledger
  // names. So a reap that asks for a backup refuses where that copy would not hold what it wipes.
  describe('a reap with a backup wipes only what the backup holds', () => {
    /** The spine a store makes when it merely wakes: no module table, and no row that says it holds state. */
    const shell = (): ScopeDumpTable[] => [
      { name: '_substrat_meta', ddl: 'CREATE TABLE _substrat_meta(key TEXT, value TEXT)', columns: ['key', 'value'], rows: [['owned', '1']] },
      { name: '_substrat_migrations', ddl: 'CREATE TABLE _substrat_migrations(module_id TEXT)', columns: ['module_id'], rows: [] },
      { name: '_substrat_outbox', ddl: 'CREATE TABLE _substrat_outbox(id TEXT)', columns: ['id'], rows: [] },
    ];
    const reapScope = (sid: ScopeId, backup: boolean) =>
      backed().request(`/tenants/${t}/scopes/${sid}/reap`, { method: 'POST', headers: asStaff, body: JSON.stringify({ backup }) });
    const backupsOf = async (sid: ScopeId) =>
      (await backed().request(`/tenants/${t}/scopes/${sid}/backups`, { headers: asStaff })).json();
    const statusOf = async (sid: ScopeId) => (await host.admin.getScopeRecord(staff, t, sid))!.status;
    const bucket = fakeBucket().bucket;
    const backed = (more: Partial<ControlPlaneApiOptions> = {}) => createControlPlaneApi({
      ...more,
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      resolveVertical: async () => deployment(SERVING),
      resolveVerticalVersion: async (_s: string, versionId: string) => deployment(refOf.get(versionId)!),
      resolveVerticalRef: async (ref: string) => deployment(ref),
      scopeBackups: createR2BackupStore(bucket),
    });

    it('an archive asking for its copy says archive, not reap, when the copy is refused as empty', async () => {
      const sid = await install();
      storesOf(refOf.get(versions.v1)!).set(sid, { tables: shell(), loadStamp: ulid(), revision: '1' });
      const refused = await backed().request(`/tenants/${t}/scopes/${sid}/archive`, { method: 'POST', headers: asStaff, body: JSON.stringify({ backup: true }) });
      expect(refused.status).toBe(409);
      const { error, reason } = (await refused.json()) as { error: string; reason: string };
      expect(reason).toBe('backup_empty');
      expect(error).toMatch(/NOT archived and still serves/);
      expect(error).not.toMatch(/reap/i);
      expect(await statusOf(sid)).toBe('active');
    });

    describe('a copy that has an end of its own', () => {
      const endedCopy = async () => {
        const sid = await install();
        storesOf(refOf.get(versions.v1)!).set(sid, { tables: notes('kept', 'data'), loadStamp: ulid(), revision: '1' });
        await host.admin.archiveScope(staff, t, sid);
        const made = await backed().request(`/tenants/${t}/scopes/${sid}/backups`, { method: 'POST', headers: asStaff });
        expect(made.status, await made.clone().text()).toBe(201);
        const { capturedAt } = (await made.json()) as { capturedAt: string };
        // An earlier reap ended every copy before it began, and failed before the wipe.
        await createR2BackupStore(bucket).endAll({ tenantId: t, scopeId: sid, expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
        return { sid, capturedAt };
      };
      const reapAsJob = (sid: ScopeId) =>
        backed().request(`/tenants/${t}/scopes/${sid}/reap`, { method: 'POST', headers: asStaff, body: JSON.stringify({ copyAs: 'job' }) });

      it('does not stand in for the copy a reap needs: a new one is taken before the wipe', async () => {
        const { sid, capturedAt } = await endedCopy();
        const reaped = await reapAsJob(sid);
        expect(reaped.status, await reaped.clone().text()).toBe(200);
        const { backup } = (await reaped.json()) as { backup: { capturedAt: string; expiresAt?: string } };
        expect(backup.capturedAt).not.toBe(capturedAt);
        expect(await statusOf(sid)).toBe('reaped');
      });

      it('stands once an earlier try of the reap marked the stores, since that try ended it and may have wiped the rest', async () => {
        const { sid, capturedAt } = await endedCopy();
        await host.admin.markScopeStoresFenced(staff, t, sid);
        const reaped = await reapAsJob(sid);
        expect(reaped.status, await reaped.clone().text()).toBe(200);
        expect(((await reaped.json()) as { backup: { capturedAt: string } }).backup.capturedAt).toBe(capturedAt);
        expect(await statusOf(sid)).toBe('reaped');
      });
    });

    it('refuses an empty copy of an app that ran a version, keeps no backup of it, and backup=false is the way past', async () => {
      const sid = await install();
      const ref = refOf.get(versions.v1)!;
      await host.admin.archiveScope(staff, t, sid);
      storesOf(ref).set(sid, { tables: shell(), loadStamp: ulid(), revision: '1' });

      const refused = await reapScope(sid, true);
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({
        reason: 'backup_empty',
        error: expect.stringMatching(/holds none of the app's data.*NOT reaped.*backup=false/),
      });
      expect(await backupsOf(sid)).toEqual([]);
      expect(storesOf(ref).has(sid)).toBe(true);
      expect(await statusOf(sid)).toBe('archived');

      expect((await reapScope(sid, false)).status).toBe(200);
      expect(await statusOf(sid)).toBe('reaped');
    });

    it('a retry of a reap that wiped and then failed goes on, and names the backup that holds the data', async () => {
      const sid = await install();
      const ref = refOf.get(versions.v1)!;
      await host.admin.archiveScope(staff, t, sid);
      // As a hosted store answers once it is wiped and its object started again: an empty spine.
      wipedAs.set(ref, shell());
      const status = vi.spyOn(host.admin, 'reapScope').mockRejectedValueOnce(new Error('the directory did not answer'));
      try {
        expect((await reapScope(sid, true)).status).toBe(500);
        expect(storeOf(ref, sid).tables).toEqual(shell());
        const [taken] = (await backupsOf(sid)) as Array<{ capturedAt: string }>;

        const retried = await reapScope(sid, true);
        expect(retried.status, await retried.clone().text()).toBe(200);
        expect(await retried.json()).toMatchObject({ status: 'reaped', backup: { capturedAt: taken!.capturedAt } });
        expect(await backupsOf(sid)).toHaveLength(1);
      } finally {
        status.mockRestore();
        wipedAs.delete(ref);
      }
    });

    it('a retry a day after a reap that wiped, ended its copies and failed still goes on, on the copy that holds the data', async () => {
      const sid = await install();
      const ref = refOf.get(versions.v1)!;
      await host.admin.archiveScope(staff, t, sid);
      wipedAs.set(ref, shell());
      const status = vi.spyOn(host.admin, 'reapScope').mockRejectedValueOnce(new Error('the directory did not answer'));
      try {
        expect((await reapScope(sid, true)).status).toBe(500);
        const [taken] = (await backupsOf(sid)) as Array<{ capturedAt: string }>;
        // The first try filed the copies' ends and left the scope archived and unmarked; a day on, they are the sooner.
        await createR2BackupStore(bucket).endAll({ tenantId: t, scopeId: sid, expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
        const retried = await reapScope(sid, true);
        expect(retried.status, await retried.clone().text()).toBe(200);
        expect(await retried.json()).toMatchObject({ status: 'reaped', backup: { capturedAt: taken!.capturedAt } });
      } finally {
        status.mockRestore();
        wipedAs.delete(ref);
      }
    });

    it('reaps an app that never had a version, whose copy is empty because there was nothing', async () => {
      const { sid } = await unrouted({ archived: true });
      storesOf(SERVING).set(sid, { tables: shell(), loadStamp: ulid(), revision: '1' });
      expect((await reapScope(sid, true)).status).toBe(200);
      expect(await statusOf(sid)).toBe('reaped');
    });

    it('an install whose app was never seated is deleted with its copy: it holds nothing, and its record says so', async () => {
      await servingOnce();
      const sid = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: sid, vertical: slug });
      const down = { ...deployment(SERVING), provisionInstance: async () => { throw new ControlPlaneError(501, 'not now'); } } as never;
      const seat = await backed({ resolveVertical: async () => down }).request(`/verticals/${slug}/instances`, {
        method: 'POST', headers: asStaff, body: JSON.stringify({ tenantId: t, scopeId: sid, owner: ulid(), slug: 'main', name: 'Main' }),
      });
      expect(seat.ok).toBe(false);
      storesOf(SERVING).set(sid, { tables: shell(), loadStamp: ulid(), revision: '1' });
      const archived = await backed().request(`/tenants/${t}/scopes/${sid}/archive`, { method: 'POST', headers: asStaff, body: JSON.stringify({ backup: true }) });
      expect(archived.status, await archived.clone().text()).toBe(200);
      const reaped = await reapScope(sid, true);
      expect(reaped.status, await reaped.clone().text()).toBe(200);
    });

    /** An archived app that left v1's script, whose store there took a write since and is kept. */
    const keptElsewhere = async (archive = true) => {
      await servingOnce();
      const sid = await install();
      const from = refOf.get(versions.v1)!;
      expect((await app.request(`/tenants/${t}/scopes/${sid}/adopt-serving`, { method: 'POST', headers: asStaff })).status).toBe(200);
      storesOf(from).set(sid, { ...storeOf(from, sid), tables: notes('kept', 'late write'), revision: '2' });
      await sweepScopeScriptCopies(cleanup());
      expect((await ledgerByRef(sid))[from]).toBe('kept');
      if (archive) await host.admin.archiveScope(staff, t, sid);
      return { sid, from };
    };

    /** The staff list's rows of one scope, over every page. */
    const listedKept = async (sid: ScopeId, { limit, ...more }: { limit?: number } & Partial<ControlPlaneApiOptions> = {}) => {
      const copies: { scopeId: ScopeId; scriptRef: string; moveId: string; kept: unknown }[] = [];
      let cursor: string | null = null;
      do {
        const q = new URLSearchParams({ ...(cursor ? { cursor } : {}), ...(limit ? { limit: String(limit) } : {}) });
        const res = await backed(more).request(`/scope-copies/kept?${q}`, { headers: asStaff });
        expect(res.status, await res.clone().text()).toBe(200);
        const page = (await res.json()) as { copies: typeof copies; nextCursor: string | null };
        expect(page.nextCursor).not.toBe(cursor ?? '');
        copies.push(...page.copies);
        cursor = page.nextCursor;
      } while (cursor);
      return copies.filter((copy) => copy.scopeId === sid);
    };
    /** One more `kept` entry of a script, as a later move's sweep leaves it. */
    const keptAgain = async (sid: ScopeId, script: string) => {
      const move = ulid();
      await host.admin.recordScopeScriptCopy(staff, t, sid, script, move, { role: 'source' });
      await host.admin.settleScopeScriptCopy(staff, t, sid, script, move, 'kept');
      return move;
    };

    it('staff see a kept copy without naming it, one that cannot be asked too, and a resolved one no more', async () => {
      const { sid, from } = await keptElsewhere(false);
      const row = { tenantId: t, scopeId: sid, scriptRef: from, moveId: expect.any(String) };
      expect(await listedKept(sid)).toEqual([{ ...row, kept: { keptAt: '2026-10-03T00:00:00.000Z' } }]);
      hooks.kept = async () => { throw new ControlPlaneError(503, 'the script did not answer'); };
      expect(await listedKept(sid)).toEqual([{ ...row, kept: null }]);
      hooks.kept = async () => { throw new ControlPlaneError(502, 'app is not reachable: Worker not found.'); };
      // Those words alone say it of a script just uploaded too: only the list of scripts settles it.
      const saidGone = async (listNamespaceScripts?: () => Promise<string[]>) => {
        const more = listNamespaceScripts ? { listNamespaceScripts } : {};
        const asked = await backed(more).request(`/tenants/${t}/scopes/${sid}/kept-copy?script=${from}`, { headers: asStaff });
        return [await listedKept(sid, more), asked.status];
      };
      expect(await saidGone(async () => ['another'])).toEqual([[{ ...row, kept: null, scriptGone: true }], 404]);
      for (const list of [async () => ['another', from], async () => [], async () => { throw new Error('no list'); }, undefined]) {
        expect(await saidGone(list)).toEqual([[{ ...row, kept: null }], 502]);
      }
      delete hooks.kept;

      const resolved = await backed().request(`/tenants/${t}/scopes/${sid}/kept-copy/resolve`, {
        method: 'POST', headers: asStaff, body: JSON.stringify({ script: from, action: 'restore-forward', acknowledge: { replacesLiveWritesSince: '2026-10-03T00:00:00.000Z' } }),
      });
      expect(resolved.status, await resolved.clone().text()).toBe(200);
      expect((await ledgerByRef(sid))[from]).toBe('done');
      expect(await listedKept(sid)).toEqual([]);
    });

    it('one store that never answers does not hold the list: it is listed as one that cannot be asked', async () => {
      const { sid } = await keptElsewhere(false);
      hooks.kept = () => new Promise<void>(() => {});
      const listed = await listedKept(sid, { keptCopyWaitMs: 20 });
      delete hooks.kept;
      expect(listed).toEqual([expect.objectContaining({ kept: null })]);
      expect(KEPT_COPY_WAIT_MS).toBe(5_000);
    });

    it('a kept copy behind entries whose store keeps nothing is reached by the cursor, and named once', async () => {
      const older = await install();
      for (const script of ['resolved-1', 'resolved-2']) await keptAgain(older, script);
      const { sid, from } = await keptElsewhere(false);
      await keptAgain(sid, from);
      expect(await listedKept(older, { limit: 1 })).toEqual([]);
      expect(await listedKept(sid, { limit: 1 })).toEqual([expect.objectContaining({ scriptRef: from, kept: { keptAt: '2026-10-03T00:00:00.000Z' } })]);
    });

    it('a copy kept again while the resolution is recorded keeps its own ledger entry', async () => {
      const { sid, from } = await keptElsewhere(false);
      const [first] = await listedKept(sid);
      let again = '';
      const record = host.admin.recordKeptCopyResolution.bind(host.admin);
      const recorded = vi.spyOn(host.admin, 'recordKeptCopyResolution').mockImplementation(async (...args) => {
        await record(...args);
        again = await keptAgain(sid, from);
      });
      const resolved = await backed().request(`/tenants/${t}/scopes/${sid}/kept-copy/resolve`, {
        method: 'POST', headers: asStaff, body: JSON.stringify({ script: from, action: 'discard', acknowledge: { discard: true } }),
      });
      recorded.mockRestore();
      expect(resolved.status, await resolved.clone().text()).toBe(200);
      const entries = await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid });
      const stateOf = (move: string) => entries.find((copy) => copy.moveId === move)?.state;
      expect([stateOf(first!.moveId), stateOf(again)]).toEqual(['done', 'kept']);
    });

    it('resolving the kept copy lifts the refusal, even where its ledger entry was left at kept; a store that cannot answer refuses', async () => {
      const { sid, from } = await keptElsewhere();
      const shownBefore = await backed().request(`/tenants/${t}/scopes/${sid}/kept-copy/resolve`, {
        method: 'POST', headers: asStaff,
        body: JSON.stringify({ script: from, action: 'discard', acknowledge: { discard: true }, expect: { loadStamp: 'another', revision: '1' } }),
      });
      expect([shownBefore.status, (await listedKept(sid)).length]).toEqual([412, 1]);
      const settle = vi.spyOn(host.admin, 'settleScopeScriptCopy').mockRejectedValueOnce(new Error('the directory did not answer'));
      const resolved = await backed().request(`/tenants/${t}/scopes/${sid}/kept-copy/resolve`, {
        method: 'POST', headers: asStaff, body: JSON.stringify({ script: from, action: 'discard', acknowledge: { discard: true } }),
      });
      expect(resolved.status, await resolved.clone().text()).toBe(200);
      expect(settle).toHaveBeenCalledOnce();
      settle.mockRestore();
      expect((await ledgerByRef(sid))[from]).toBe('kept');
      expect(await listedKept(sid)).toEqual([]);

      hooks.kept = async () => { throw new ControlPlaneError(503, 'the script did not answer'); };
      expect((await reapScope(sid, true)).status).toBe(503);
      expect(await statusOf(sid)).toBe('archived');
      delete hooks.kept;

      const reaped = await reapScope(sid, true);
      expect(reaped.status, await reaped.clone().text()).toBe(200);
      expect(await backupsOf(sid)).toHaveLength(1);
    });

    it('restoring the kept copy forward moves the erasure epoch once, as a load of older data does', async () => {
      const { sid } = await keptElsewhere(false);
      expect((await shred(sid, ulid())).status).toBe(200);
      const before = await host.admin.scopeErasureEpoch(staff, t, sid);
      const from = refOf.get(versions.v1)!;
      const resolved = await backed().request(`/tenants/${t}/scopes/${sid}/kept-copy/resolve`, {
        method: 'POST', headers: asStaff, body: JSON.stringify({ script: from, action: 'restore-forward', acknowledge: { replacesLiveWritesSince: '2026-10-03T00:00:00.000Z' } }),
      });
      expect(resolved.status, await resolved.clone().text()).toBe(200);
      expect(await host.admin.scopeErasureEpoch(staff, t, sid)).toBeGreaterThan(before);
    });

    it('an archive asking for its copy refuses a kept copy in its own words, and the app still serves', async () => {
      const { sid } = await keptElsewhere(false);
      const refused = await backed().request(`/tenants/${t}/scopes/${sid}/archive`, { method: 'POST', headers: asStaff, body: JSON.stringify({ backup: true }) });
      expect(refused.status).toBe(409);
      const { error, reason } = (await refused.json()) as { error: string; reason: string };
      expect(reason).toBe('kept_copy');
      expect(error).toMatch(/NOT archived and still serves.*archive it without a copy/);
      expect(error).not.toContain('backup=false');
      expect(await statusOf(sid)).toBe('active');
    });

    it('a fork’s delete refuses a kept copy before anything goes, and deleting without a copy wipes both stores', async () => {
      await servingOnce();
      const prod = await install();
      const fork = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: fork, vertical: slug, forkedFrom: prod, kind: 'archive' });
      await host.admin.activateScope(staff, t, fork);
      const from = refOf.get(versions.v1)!;
      await host.admin.setScopeServingRef(staff, t, fork, SERVING);
      const move = ulid();
      await host.admin.recordScopeScriptCopy(staff, t, fork, from, move, { role: 'source', leaseMs: SCOPE_COPY_LEASE_MS });
      await host.admin.settleScopeScriptCopy(staff, t, fork, from, move, 'kept');
      storesOf(SERVING).set(fork, { tables: notes('serving'), loadStamp: ulid(), revision: '1' });
      storesOf(from).set(fork, { tables: notes('kept', 'late write'), loadStamp: ulid(), revision: '2' });
      keptIn.add(`${from} ${fork}`);
      const del = (body: unknown) => backed().request(`/tenants/${t}/scopes/${fork}/delete`, { method: 'POST', headers: asStaff, body: JSON.stringify(body) });

      const refused = await del({});
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({ reason: 'kept_copy', copyRefused: true });
      expect(await statusOf(fork)).toBe('active');
      expect(storeOf(SERVING, fork).tables).toEqual(notes('serving'));
      expect(storeOf(from, fork).tables).toEqual(notes('kept', 'late write'));
      expect(await backupsOf(fork)).toEqual([]);

      const deleted = await del({ withoutCopy: { reason: 'the kept copy is not wanted' } });
      expect(deleted.status, await deleted.clone().text()).toBe(200);
      expect(await host.admin.getScopeRecord(staff, t, fork)).toBeUndefined();
      expect([storesOf(SERVING).has(fork), storesOf(from).has(fork)]).toEqual([false, false]);
    });

    it('refuses while a kept copy is in another script, saying how many, and backup=false is the way past', async () => {
      const { sid, from } = await keptElsewhere();

      const refused = await reapScope(sid, true);
      expect(refused.status).toBe(409);
      const { error, reason } = (await refused.json()) as { error: string; reason: string };
      expect(reason).toBe('kept_copy');
      expect(error).toContain(`has 1 kept copy in another script (${from})`);
      expect(error).toContain('backup=false');
      expect(await backupsOf(sid)).toEqual([]);
      expect(storeOf(from, sid).tables).toEqual(notes('kept', 'late write'));
      expect(await statusOf(sid)).toBe('archived');

      expect((await reapScope(sid, false)).status).toBe(200);
      expect(storesOf(from).has(sid)).toBe(false);
    });

    it('a reap asking for the copy job refuses a kept copy even when a copy taken since the archive stands', async () => {
      const { sid, from } = await keptElsewhere();
      const api = backed();
      expect((await api.request(`/tenants/${t}/scopes/${sid}/backups`, { method: 'POST', headers: asStaff })).status).toBe(201);
      const refused = await api.request(`/tenants/${t}/scopes/${sid}/reap`, { method: 'POST', headers: asStaff, body: JSON.stringify({ copyAs: 'job' }) });
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({ reason: 'kept_copy' });
      expect(storeOf(from, sid).tables).toEqual(notes('kept', 'late write'));
      expect(await statusOf(sid)).toBe('archived');
    });
  });
});
