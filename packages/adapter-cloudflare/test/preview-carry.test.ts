import { env, runInDurableObject } from 'cloudflare:test';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { errorCodeOf, platformActorId, scopeId, substratError, tenantId, type ScopeDumpTable, type ScopeId, type ScopeLineage, type ScopeTable, type TenantId } from '@substrat-run/contracts';
import { CARRIED_AWAY_KEY, COPY_RESTORE_FENCE_LAPSED, LOAD_STAMP_KEY, SCOPE_COPY_LEASE_MS, WRITE_REVISION_KEY, carriedAwayDump, dumpMetaValue, moveMarkOf, previewScopeSlug, type CopyRestoreFence, type KeptCopy, type MoveSealCall, ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import {
  ControlPlaneError,
  createControlPlaneApi,
  type ControlPlaneApiOptions,
  memoryCopyJobs,
  retryScopeScriptCopies,
  type CopyJobs,
  settleExpiredScopeScriptCopies,
  DEV_ACTOR_HEADER,
  UNSAFE_devPlatformActorAuth,
  stableDeploymentRefFor,
  type VerticalClient,
} from '@substrat-run/control-plane-api';
import { defaultAttachmentExtractors } from '@substrat-run/attachment-extractors';
import { heldVersion, SCOPE_TYPE_PERMISSIONS } from '@substrat-run/contract-tests';
import { STAGE_IDLE_MS } from '../src/scope-do.js';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * A script's tables for a scope, read from its storage object directly: `introspectScopeTables` refuses
 * a scope the script holds nothing for (#2544), and a staged destination or a wiped copy is one.
 */
const tablesOrNone = (host: CloudflareScopeHost, sid: ScopeId) =>
  (host as unknown as { scopeStub(id: ScopeId): { introspectTables(): Promise<ScopeTable[]> } }).scopeStub(sid).introspectTables();
/** What a copy left staged in a store, by table; none once it landed or was given up. */
const stagedIn = async (host: CloudflareScopeHost, sid: ScopeId) =>
  (await tablesOrNone(host, sid)).map((x) => x.name).filter((n) => n.startsWith('_substrat_stage'));

/**
 * #1710 on workerd. A hosted vertical's versions are separate scripts, and a Durable Object
 * namespace belongs to its script. So when a push re-points a preview at a new version,
 * the preview's data stays behind unless something moves it. That is a Cloudflare fact,
 * which node's one-database world cannot show. Here each version is its own DO class
 * (`PreviewV{1,2,3}ScopeDO`, identical code, three namespaces), the control-plane API runs
 * over a real `CloudflareScopeHost` directory, and "what the preview serves" is read the
 * way the router reads it: resolve the hostname to a script, then read the scope there.
 *
 * Each version's client calls the same host methods a vertical's `/internal/export`,
 * `/internal/restore`, `/internal/snapshot` and `/internal/delete-scope` routes call
 * (vertical-host), and turns a throw into the `ControlPlaneError` the HTTP hop would.
 */

/** #37: an erasure that cannot finish is owed: `202`, its row's reason the status the try met. */
const expectOwed = async (res: Response, status: RegExp): Promise<void> => {
  expect(res.status, await res.clone().text()).toBe(202);
  expect(((await res.json()) as { owed: { reason: string } }).owed.reason).toMatch(status);
};

describe('a preview keeps its data across pushes, on real Durable Object namespaces (#1710)', () => {
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const slug = 'carry-vert';
  const prod = scopeId.parse(ulid());
  const secretBox = webCryptoSecretBox('test-key', new Uint8Array(32).fill(7));
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };

  let dir: CloudflareScopeHost;
  let api: ReturnType<typeof createControlPlaneApi>;
  let apiOptions: Parameters<typeof createControlPlaneApi>[0];
  const version: Record<'v1' | 'v2' | 'v3', string> = { v1: '', v2: '', v3: '' };
  const refOf = new Map<string, string>(); // versionId → its script
  const hostOf = new Map<string, CloudflareScopeHost>(); // script → its namespace
  // Makes v3's restore fail INSIDE the DO's transaction, after its drops: the dump gains a
  // table whose schema the DO refuses, so the import throws and SQLite rolls it all back.
  let sabotageV3 = false;
  // #2450: whether the scripts answer the paged verbs (off: they predate them, and carry whole),
  // and how small their pages are, so a few notes already take many.
  let paged = false;
  const PAGE_BYTES = 400;
  /** Notes that take several such pages: a dump that fits one is loaded whole and never staged. */
  const pagesOf = (tag: string) => Array.from({ length: 12 }, (_, i) => `${tag} ${i} `.repeat(8));
  // #2450: the old single-value limit, shrunk. A dump that crosses one call whole (an export or a
  // restore of the whole scope) holds at most this many bytes, as one Durable Object RPC holds 32
  // MiB; a copy of a scope over it moves only a page at a time. Off unless a test sets it.
  let wholeCap = Infinity;
  const WHOLE_CAP = 4_000;
  const capWhole = <T extends ScopeDumpTable[]>(ref: string, sid: ScopeId, tables: T): T => {
    const bytes = JSON.stringify(tables).length;
    if (bytes > wholeCap) throw new Error(`a whole dump of ${sid} in '${ref}' (${bytes} bytes) is over the ${wholeCap}-byte cap of one call`);
    return tables;
  };
  /** Every page and every whole dump a script's export served, in order. */
  const reads: { ref: string; sid: ScopeId; page: string | null | 'whole' }[] = [];
  // #1722: the scripts built before the fenced wipe (`/internal/wipe-carried` answers 404 there),
  // and hooks that hold one request at a chosen step so a test can interleave two of them.
  const unfenced = new Set<string>();
  type Hook = (ref: string, sid: ScopeId, tables?: ScopeDumpTable[]) => Promise<void>;
  // `marker` runs before a `loadMarker` read and `markerRead` after it: a carry reads the
  // destination's marker after its export, and the source's again right before its bind (r12).
  const hooks: {
    export?: Hook; page?: Hook; marker?: Hook; markerRead?: Hook; kept?: Hook; restore?: Hook; restored?: Hook; read?: Hook; wipe?: Hook; wiped?: Hook; release?: Hook; redact?: Hook;
    /** A wipe that keeps nothing changed since (an unbound copy's drop, no `protectIfChanged`); `wipe` when unset. */
    drop?: Hook;
  } = {};

  const notes = (...bodies: string[]): ScopeDumpTable[] => [
    {
      name: 'pv_notes',
      ddl: 'CREATE TABLE pv_notes (id TEXT PRIMARY KEY, body TEXT)',
      columns: ['id', 'body'],
      objects: [],
      rows: bodies.map((b, i) => [`n${i}`, b]),
    },
  ];
  const bodiesIn = (tables: ScopeDumpTable[]): unknown[] =>
    tables.find((tb) => tb.name === 'pv_notes')?.rows.map((r) => r[1]) ?? [];
  const hostFor = (v: keyof typeof version) => hostOf.get(refOf.get(version[v])!)!;

  const relay = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      // A refused precondition answers 412 and a conflict 409 over the real hop, as the vertical's
      // error envelope does.
      const code = errorCodeOf(e);
      const status = code === 'precondition_failed' ? 412 : code === 'conflict' ? 409 : 500;
      throw new ControlPlaneError(status, e instanceof Error ? e.message : String(e));
    }
  };
  /** Every restore the platform asked for, with the copy-move fence it sent. */
  const fencesSent: { ref: string; sid: ScopeId; fence?: CopyRestoreFence; wipe: boolean }[] = [];
  const clientFor = (ref: string): VerticalClient => {
    const host = hostOf.get(ref)!;
    return {
      exportScope: (sid: ScopeId) => relay(async () => {
        reads.push({ ref, sid, page: 'whole' });
        return capWhole(ref, sid, await host.exportScopeLocal(sid));
      }),
      exportScopeStamped: (sid: ScopeId) =>
        relay(async () => {
          await hooks.export?.(ref, sid);
          reads.push({ ref, sid, page: 'whole' });
          if (!unfenced.has(ref)) {
            const stamped = await host.exportScopeStampedLocal(sid);
            return { ...stamped, tables: capWhole(ref, sid, stamped.tables) };
          }
          return { tables: capWhole(ref, sid, await host.exportScopeLocal(sid)), loadStamp: null, revision: null };
        }),
      databaseSize: (sid: ScopeId) => relay(() => host.databaseSizeLocal(sid)),
      // A script built before the fenced wipe (#1722) predates the pages and the stage (#2450) too.
      ...(paged && !unfenced.has(ref)
        ? {
            exportScopePage: (sid: ScopeId, cursor: string | null, opts?: { stamp?: boolean }) =>
              relay(async () => {
                await (cursor === null ? hooks.export : hooks.page)?.(ref, sid);
                reads.push({ ref, sid, page: cursor });
                return host.exportScopePageLocal(sid, cursor, { ...opts, maxBytes: PAGE_BYTES });
              }),
            stageScopePage: (sid: ScopeId, stageId: string, seq: number, tables: ScopeDumpTable[]) =>
              relay(() => host.stageScopePageLocal(sid, stageId, seq, tables)),
            discardStagedScope: (sid: ScopeId, stageId: string) =>
              relay(() => host.discardStagedScopeLocal(sid, stageId)).then(() => undefined),
          }
        : {}),
      // An app that keeps nobody's sign-in.
      signInRecords: async () => ({ rows: {}, digest: '0'.repeat(64), empty: true, marks: { arrived: null, left: null }, ended: [], sites: [] }),
      // #4322: an app with no service accounts.
      serviceAccounts: async () => ({}),
      carryServiceAccounts: async () => ({ missing: [] }),
      restoreScope: (
        tenant: TenantId,
        sid: ScopeId,
        tables: ScopeDumpTable[] | { stageId: string },
        opts?: {
          sourceScopeId?: ScopeId;
          exact?: boolean;
          loadStamp?: string;
          awaits?: string;
          expect?: { loadStamp: string | null; revision: string | null };
          markCopy?: ScopeLineage;
          fence?: CopyRestoreFence;
        },
      ) =>
        relay(async () => {
          // What the platform sends, before a script that cannot fence drops it (#1722).
          const dump = Array.isArray(tables) ? tables : undefined;
          fencesSent.push({ ref, sid, fence: opts?.fence, wipe: dump !== undefined && dumpMetaValue(dump, CARRIED_AWAY_KEY) !== null });
          await hooks.restore?.(ref, sid, dump);
          if (!dump) {
            // #2450: the dump waits in this script's stage; the restore loads it from there.
            const loaded = await host.restoreStagedScopeLocal(sid, (tables as { stageId: string }).stageId, {
              tenantId: tenant,
              sourceScopeId: opts?.sourceScopeId,
              exact: opts?.exact,
              loadStamp: opts?.loadStamp,
              expect: opts?.expect,
              fence: opts?.fence,
              ...(opts?.awaits ? { awaits: opts.awaits } : {}),
              ...(opts?.markCopy ? { markCopy: opts.markCopy } : {}),
            });
            await hooks.restored?.(ref, sid);
            return loaded;
          }
          capWhole(ref, sid, dump);
          const out = await host.restoreScopeLocal(
            sid,
            sabotageV3 && ref === refOf.get(version.v3)
              ? [...dump, { name: 'zz_bad', ddl: 'CREATE TABLE not_zz_bad (x TEXT)', columns: ['x'], rows: [] }]
              : dump,
            // A script that cannot fence keeps no stamp and takes no expectation: it predates both.
            {
              // As the vertical's `/internal/restore` forwards them: the tenant the platform names
              // records the store's tenant (#2035), and a carry names its own scope as the source,
              // which is what keeps it from reading as a copy of another scope (#2003).
              tenantId: tenant,
              sourceScopeId: opts?.sourceScopeId,
              exact: opts?.exact,
              ...(unfenced.has(ref) ? {} : { loadStamp: opts?.loadStamp, expect: opts?.expect, fence: opts?.fence, ...(opts?.awaits ? { awaits: opts.awaits } : {}) }),
              ...(opts?.markCopy ? { markCopy: opts.markCopy } : {}),
            },
          );
          await hooks.restored?.(ref, sid, dump);
          return out;
        }),
      keptCopy: async (sid: ScopeId) => {
        await hooks.kept?.(ref, sid);
        return unfenced.has(ref) ? null : relay(() => host.keptCopyLocal(sid));
      },
      releaseKeptCopy: (input: { scopeId: ScopeId; revision: string | null; markCopy?: ScopeLineage; loadStamp?: string | null; mark?: KeptCopy }) =>
        relay(async () => {
          await hooks.release?.(ref, input.scopeId);
          return host.releaseKeptCopyLocal(input.scopeId, input.revision, input.markCopy, input.loadStamp, input.mark);
        }),
      discardKeptCopy: (input: {
        scopeId: ScopeId; revision: string | null; carriedTo: string; at: string; markCopy?: ScopeLineage; loadStamp?: string | null;
      }) =>
        relay(() =>
          host.discardKeptCopyLocal(
            input.scopeId, input.revision, { to: input.carriedTo, at: input.at }, input.markCopy, input.loadStamp,
          ),
        ),
      // These tests hold neither store still, so only the target is told how its move ended.
      moveSeal: async (sid: ScopeId, call: MoveSealCall) => (unfenced.has(ref) || call.act === 'seal' || call.act === 'hold' || call.act === 'leave' ? 'unfenced' : relay(() => host.moveSealLocal(sid, call))),
      // As the storage says it: a store these tests fill by a load alone has no receipt that says it holds the scope.
      listScopeTables: (sid: ScopeId) => relay(() => tablesOrNone(host, sid)),
      loadMarker: async (sid: ScopeId) => {
        await hooks.marker?.(ref, sid);
        if (unfenced.has(ref)) return 'unfenced';
        // From before a store was shut for a move (`moveSeal`), so it does not say since when it is.
        const { shutSince: _since, ...read } = await relay(() => host.loadMarkerLocal(sid));
        await hooks.markerRead?.(ref, sid);
        return read;
      },
      readTombstoneTable: (sid: ScopeId, input: { table: string; limit: number; offset: number }) =>
        relay(async () => {
          await hooks.read?.(ref, sid);
          return host.readTombstoneTable(sid, input);
        }),
      wipeCarriedCopy: async (input: {
        scopeId: ScopeId;
        expectLoadStamp: string | null;
        expectRevision?: string | null;
        protectIfChanged?: boolean;
        carriedTo: string;
        at: string;
        markCopy?: ScopeLineage;
      }) =>
        unfenced.has(ref)
          ? 'unfenced'
          : relay(async () => {
              await (input.protectIfChanged ? hooks.wipe : hooks.drop ?? hooks.wipe)?.(ref, input.scopeId);
              const wiped = await host.wipeCarriedLocal(input.scopeId, input.expectLoadStamp, { to: input.carriedTo, at: input.at }, input);
              await hooks.wiped?.(ref, input.scopeId);
              return { wiped };
            }),
      snapshotScope: (input: { sourceScopeId: ScopeId; newScopeId: ScopeId }) =>
        relay(() => host.snapshotScopeLocal(input.sourceScopeId, input.newScopeId)),
      deleteScope: (input: { scopeId: ScopeId }) => relay(() => host.deleteScopeLocal(input.scopeId)),
      redactSubject: (sid: ScopeId, subject: string) => relay(async () => {
        await hooks.redact?.(ref, sid);
        return host.redactSubjectLocal(sid, subject);
      }),
      clearCopyMark: (sid: ScopeId, lineage: ScopeLineage, opts: { expect?: { loadStamp: string | null; revision: string | null } } = {}) =>
        relay(() => host.clearCopyMarkLocal(sid, lineage, ...(opts.expect ? [opts.expect] : []))),
    } as unknown as VerticalClient;
  };

  /** What a request to `hostname` is served from: the router's resolution, then that script's scope. */
  const served = async (hostname: string): Promise<{ ref: string; bodies: unknown[] }> => {
    const route = await dir.admin.resolveHostname(hostname);
    expect(route?.deploymentRef).toBeTruthy();
    const ref = route!.deploymentRef!;
    return { ref, bodies: bodiesIn(await hostOf.get(ref)!.exportScopeLocal(route!.scopeId)) };
  };
  const lastMark = new Map<string, string>();
  /** The mark a wipe under way, or one that gave no answer, left on the scope comes to its end, as it does by itself after a while. */
  const markRunsOut = (sid: ScopeId) => dir.admin.releaseScopeSettings!(staff, t, sid, moveMarkOf(lastMark.get(sid)!));
  const push = async (tag: string, v: keyof typeof version, extra: object = {}) => {
    const res = await api.request(`/verticals/${slug}/previews`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ tag, versionId: version[v], ...extra }),
    });
    return { status: res.status, body: (await res.json()) as { scopeId: ScopeId; hostname: string; error?: string } };
  };
  const bindTo = async (sid: ScopeId, v: keyof typeof version) => {
    const res = await api.request(`/tenants/${t}/scopes/${sid}/version`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ versionId: version[v] }),
    });
    return { status: res.status, body: (await res.json()) as { error?: string } };
  };
  /** The `carried_away` tombstone in `v`'s copy of a scope, or null when it holds none. */
  const tombstoneIn = async (v: keyof typeof version, sid: ScopeId) =>
    dumpMetaValue(await hostFor(v).exportScopeLocal(sid), CARRIED_AWAY_KEY);
  const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => (resolve = r));
    return { promise, resolve };
  };
  /** Whether the copy in one namespace runs no background work, as a kept copy. */
  const heldIn = async (ns: DurableObjectNamespace, sid: ScopeId) =>
    (await (ns.get(ns.idFromName(sid)) as unknown as { lifecycle(background: true): Promise<{ keptCopy: boolean }> }).lifecycle(true)).keptCopy;
  /** Holds the FIRST call that matches, until `release`; `reached` says it is being held. */
  const holdFirst = (match: (ref: string, sid: ScopeId, tables?: ScopeDumpTable[]) => boolean) => {
    const reached = deferred();
    const release = deferred();
    let held = false;
    const hook: Hook = async (ref, sid, tables) => {
      if (held || !match(ref, sid, tables)) return;
      held = true;
      reached.resolve();
      await release.promise;
    };
    return { hook, reached: reached.promise, release: release.resolve };
  };
  /**
   * Register version `id` of the vertical, served by script `ref`. A moment apart from the last, so
   * every version has its own place in push order (#2450: when the registry recorded it).
   */
  const publish = async (id: string, label: string, ref: string) => {
    await new Promise((r) => setTimeout(r, 5));
    await dir.admin.publishVersion(staff, await heldVersion({
      id, verticalSlug: slug, version: label,
      manifestDigest: `m-${label}`, permissionDigest: 'p', migrationDigest: 'g', deploymentRef: ref,
      manifestJson: JSON.stringify({
        version: label, entry: 'worker.js', compatibilityDate: '2025-01-01',
        doClasses: ['ScopeDO'],
        bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
        digests: { manifest: `m-${label}`, permission: 'p', migration: 'g' },
        registry: { permissions: [], roles: [], entityGrants: [] },
      }),
    }));
    refOf.set(id, ref);
  };

  beforeAll(async () => {
    await warmControlPlane(env.PC_CONTROL_PLANE);
    // The directory. Its own scope namespace is not any version's: a hosted control plane
    // serves no vertical's storage.
    dir = new CloudflareScopeHost({ scope: env.PC_SCOPE, controlPlane: env.PC_CONTROL_PLANE, secretBox });
    const give = dir.admin.markScopeMove!.bind(dir.admin);
    dir.admin.markScopeMove = async (actor, tenant, sid, moveId) => {
      const given = await give(actor, tenant, sid, moveId);
      if ('mark' in given) lastMark.set(sid, moveId);
      return given;
    };
    await dir.admin.createTenant(staff, { id: t, slug: `carry-${t.toLowerCase()}`, name: 'Carry Co' });
    // PRIVATE (owned, unlisted), so each push self-admits, as a builder's does.
    await dir.admin.registerVertical(staff, { slug, name: 'Carry Vert', source: 'cli', ownerTenant: t });
    const namespaces = { v1: env.PC_V1_SCOPE, v2: env.PC_V2_SCOPE, v3: env.PC_V3_SCOPE };
    for (const v of ['v1', 'v2', 'v3'] as const) {
      const id = ulid();
      const ref = `carry-vert-${id.toLowerCase()}`;
      await publish(id, `1.0.${v.slice(1)}`, ref);
      version[v] = id;
      hostOf.set(ref, new CloudflareScopeHost({ scope: namespaces[v], controlPlane: env.PC_CONTROL_PLANE, secretBox }));
    }
    apiOptions = {
      host: dir,
      authenticate: UNSAFE_devPlatformActorAuth(),
      platformBaseDomains: ['global.substrat.run'],
      provisionRetryDelaysMs: [1],
      moveRetryWaitsMs: [1, 1],
      // Upload is a seam; directory, routing and all data transfers use real workerd DOs.
      deployVertical: async () => {},
      fetchVerticalModules: async () => [
        { name: 'worker.js', content: new Uint8Array([1]), contentType: 'application/javascript+module' },
      ],
      resolveVerticalVersion: async (s, versionId) => {
        const ref = s === slug ? refOf.get(versionId) : undefined;
        return ref ? clientFor(ref) : undefined;
      },
      resolveVerticalRef: async (ref: string) => (hostOf.has(ref) ? clientFor(ref) : undefined),
    };
    api = createControlPlaneApi(apiOptions);
    // The app the previews fork: an install whose data lives in v1's script.
    await dir.provisionScope(staff, { tenantId: t, scopeId: prod, vertical: slug });
    await dir.admin.activateScope(staff, t, prod);
    await dir.admin.bindScopeVersion(staff, t, prod, version.v1);
    await dir.admin.bindHostname(staff, {
      hostname: 'carry-acme.global.substrat.run',
      tenantId: t, scopeId: prod, surface: 'app', region: null, canonical: true,
    });
    await dir.admin.setHostnameStatus(staff, 'carry-acme.global.substrat.run', 'active');
    await hostFor('v1').restoreScopeLocal(prod, notes('from prod'));
  });

  let preview: ScopeId;
  let url: string;

  it('re-pointing without a carry serves an empty store: the namespaces really are separate', async () => {
    // The bug, reproduced at the directory: a pointer-only rebind, which is all a reuse did.
    const created = await push('bug', 'v1');
    expect(created.status).toBe(201);
    expect((await served(created.body.hostname)).bodies).toEqual(['from prod']);
    await dir.admin.bindScopeVersion(staff, t, created.body.scopeId, version.v2);
    expect(await served(created.body.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: [] });
    // …and the data is still in v1's script, where nothing routes any more.
    expect(bodiesIn(await hostFor('v1').exportScopeLocal(created.body.scopeId))).toEqual(['from prod']);
  });

  it("a second push serves the preview's data from the new version's script", async () => {
    const created = await push('pr-1', 'v1');
    expect(created.status).toBe(201);
    preview = created.body.scopeId;
    url = created.body.hostname;
    expect(await served(url)).toEqual({ ref: refOf.get(version.v1), bodies: ['from prod'] });
    // A reviewer's write on the preview, in v1's script.
    await hostFor('v1').restoreScopeLocal(preview, notes('from prod', 'from review'));

    const second = await push('pr-1', 'v2');
    expect(second.status).toBe(200);
    expect(second.body.scopeId).toBe(preview);
    expect(await served(url)).toEqual({ ref: refOf.get(version.v2), bodies: ['from prod', 'from review'] });
  });

  it('a retried push of the same version carries nothing, so a write since the push survives', async () => {
    await hostFor('v2').restoreScopeLocal(preview, notes('from prod', 'from review', 'after push 2'));
    const retry = await push('pr-1', 'v2');
    expect(retry.status).toBe(200);
    // A re-carry from v1's script would have dropped the last row.
    expect(await served(url)).toEqual({
      ref: refOf.get(version.v2),
      bodies: ['from prod', 'from review', 'after push 2'],
    });
  });

  it("a carry that fails inside the target DO leaves the preview on its old script, and the target's store as it was", async () => {
    // A copy left in v3 by an earlier attempt, as the ledger names it: by the stamp of its load.
    const [attempt, loadStamp] = [ulid(), ulid()];
    await dir.admin.recordScopeScriptCopy(staff, t, preview, refOf.get(version.v2)!, attempt, { role: 'source' });
    await dir.admin.recordScopeScriptCopy(staff, t, preview, refOf.get(version.v3)!, attempt, { role: 'destination', loadStamp });
    await hostFor('v3').restoreScopeLocal(preview, notes('stale partial'), { loadStamp });
    for (const v of ['v2', 'v3'] as const) await dir.admin.settleScopeScriptCopy(staff, t, preview, refOf.get(version[v])!, attempt, 'retained');
    sabotageV3 = true;
    const failed = await push('pr-1', 'v3');
    sabotageV3 = false;
    expect(failed.status).toBe(500);
    expect(failed.body.error).toMatch(/refusing this dump/);
    // Never re-pointed: the URL still serves v2's copy, whole.
    expect(await served(url)).toEqual({
      ref: refOf.get(version.v2),
      bodies: ['from prod', 'from review', 'after push 2'],
    });
    // The DO's transaction rolled back its own drops: v3 holds exactly what it held before.
    expect(bodiesIn(await hostFor('v3').exportScopeLocal(preview))).toEqual(['stale partial']);

    // CI's retry lands it, replacing the partial wholesale.
    const retried = await push('pr-1', 'v3');
    expect(retried.status).toBe(200);
    expect(await served(url)).toEqual({
      ref: refOf.get(version.v3),
      bodies: ['from prod', 'from review', 'after push 2'],
    });
  });

  it('scope bind carries a forked test environment into the version it binds', async () => {
    // The long-lived test environment: a pinned fork of prod, re-pointed by the merge job's
    // `substrat scope bind <id> --version <pushed>`.
    const created = await push('test', 'v1', { ttlHours: null });
    expect(created.status).toBe(201);
    const testEnv = created.body.scopeId;
    await hostFor('v1').restoreScopeLocal(testEnv, notes('from prod', 'qa data'));

    const res = await api.request(`/tenants/${t}/scopes/${testEnv}/version`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ versionId: version.v2 }),
    });
    expect(res.status).toBe(200);
    expect(await served(created.body.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: ['from prod', 'qa data'] });
  });

  it('production adoption leaves preview routes and real namespace data unchanged (#1724)', async () => {
    const stable = stableDeploymentRefFor(slug);
    // Use the third, independently stored namespace as the stable script for this test.
    hostOf.set(stable, hostFor('v3'));
    const clean = await push('clean-room', 'v1', { empty: true, ttlHours: null });
    const fork = await push('real-fork', 'v1');
    const pinned = await push('historical-pin', 'v1', { empty: true });
    for (const created of [clean, fork, pinned]) expect(created.status).toBe(201);
    expect((await dir.admin.getScopeRecord(staff, t, fork.body.scopeId))?.forkedFrom).toBe(prod);
    await hostFor('v1').restoreScopeLocal(clean.body.scopeId, notes('clean-room write'));
    await dir.admin.setScopeServingRef(staff, t, pinned.body.scopeId, stable);
    await hostOf.get(stable)!.restoreScopeLocal(pinned.body.scopeId, notes('historically adopted'));
    const previews = [clean, fork, pinned];
    const records = await Promise.all(previews.map((p) => dir.admin.getScopeRecord(staff, t, p.body.scopeId)));
    const routes = await Promise.all(previews.map((p) => served(p.body.hostname)));
    expect(routes).toEqual([
      { ref: refOf.get(version.v1), bodies: ['clean-room write'] },
      { ref: refOf.get(version.v1), bodies: ['from prod'] },
      { ref: stable, bodies: ['historically adopted'] },
    ]);
    for (let retry = 0; retry < 2; retry++) {
      const promoted = await api.request(`/verticals/${slug}/channels/prod/promote`, {
        method: 'POST', headers: auth, body: JSON.stringify({ versionId: version.v2 }),
      });
      expect(promoted.status).toBe(200);
      const adopted = await api.request(`/verticals/${slug}/adopt-serving`, { method: 'POST', headers: auth });
      expect(adopted.status).toBe(200);
      expect(await adopted.json()).toMatchObject({ adopted: [], alreadyAdopted: [prod] });
      expect(await Promise.all(previews.map((p) => dir.admin.getScopeRecord(staff, t, p.body.scopeId)))).toEqual(records);
      expect(await Promise.all(previews.map((p) => served(p.body.hostname)))).toEqual(routes);
      expect(await served('carry-acme.global.substrat.run')).toEqual({ ref: stable, bodies: ['from prod'] });
      expect((await dir.admin.getScopeRecord(staff, t, prod))?.verticalVersionId).toBe(version.v2);
      expect(bodiesIn(await hostOf.get(stable)!.exportScopeLocal(clean.body.scopeId))).toEqual([]);
    }
  });

  it('the fleet repair heals legacy-pinned previews on real namespaces and leaves installs and forks alone (#1724)', async () => {
    const stable = stableDeploymentRefFor(slug);
    hostOf.set(stable, hostFor('v3')); // the third namespace stands in for the serving script
    const repairPass = async (body: object = {}) => {
      const res = await api.request('/previews/repair-serving-pins', {
        method: 'POST', headers: auth, body: JSON.stringify(body),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as {
        repaired: { scopeId: string; from: string; to: string }[];
        failed: { scopeId: string; status: number; error: string }[];
        nextCursor: string | null;
      };
    };
    const pinTo = async (created: { body: { scopeId: ScopeId } }, ...bodies: string[]) => {
      await dir.admin.setScopeServingRef(staff, t, created.body.scopeId, stable);
      await hostOf.get(stable)!.restoreScopeLocal(created.body.scopeId, notes(...bodies));
    };
    const a = await push('repair-a', 'v1', { empty: true, ttlHours: null });
    const b = await push('repair-b', 'v2', { empty: true, ttlHours: null });
    const fork = await push('repair-fork', 'v1', { ttlHours: null });
    const clean = await push('repair-clean', 'v1', { empty: true, ttlHours: null });
    for (const created of [a, b, fork, clean]) expect(created.status).toBe(201);
    await pinTo(a, 'a was adopted');
    await pinTo(b, 'b was adopted');
    // The install the previous test adopted onto the serving script, and a real data fork.
    const record = (sid: ScopeId) => dir.admin.getScopeRecord(staff, t, sid);
    expect(await record(prod)).toMatchObject({ servingRef: stable });
    const controls = [prod, fork.body.scopeId, clean.body.scopeId] as const;
    const recordsBefore = await Promise.all(controls.map(record));
    const prodServed = await served('carry-acme.global.substrat.run');
    const forkServed = await served(fork.body.hostname);
    const cleanServed = await served(clean.body.hostname);

    // Before: both route to the serving script, whatever version they are bound to.
    expect(await served(a.body.hostname)).toEqual({ ref: stable, bodies: ['a was adopted'] });
    expect(await served(b.body.hostname)).toEqual({ ref: stable, bodies: ['b was adopted'] });

    const out = await repairPass();
    expect(out.failed).toEqual([]);
    expect(out.repaired.map((r) => r.scopeId)).toEqual(expect.arrayContaining([a.body.scopeId, b.body.scopeId]));
    expect(out.repaired.every((r) => r.from === stable)).toBe(true);
    // After: each hostname resolves to its own version's script, holding the data it served.
    expect(await served(a.body.hostname)).toEqual({ ref: refOf.get(version.v1), bodies: ['a was adopted'] });
    expect(await served(b.body.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: ['b was adopted'] });
    expect(await record(a.body.scopeId)).toMatchObject({ verticalVersionId: version.v1 });
    expect((await record(a.body.scopeId))!.servingRef ?? null).toBeNull();
    expect(await record(b.body.scopeId)).toMatchObject({ verticalVersionId: version.v2 });
    expect((await record(b.body.scopeId))!.servingRef ?? null).toBeNull();
    // The install and the forks: records and served data exactly as before.
    expect(await Promise.all(controls.map(record))).toEqual(recordsBefore);
    expect(await served('carry-acme.global.substrat.run')).toEqual(prodServed);
    expect(await served(fork.body.hostname)).toEqual(forkServed);
    expect(await served(clean.body.hostname)).toEqual(cleanServed);

    // A re-run is a no-op: nothing left pinned, so nothing moves.
    const again = await repairPass();
    expect(again.repaired.filter((r) => r.scopeId === a.body.scopeId || r.scopeId === b.body.scopeId)).toEqual([]);
    expect(await served(a.body.hostname)).toEqual({ ref: refOf.get(version.v1), bodies: ['a was adopted'] });

    // A carry that fails inside the target DO keeps the pin, the binding and the data.
    const c = await push('repair-c', 'v2', { empty: true, ttlHours: null });
    expect(c.status).toBe(201);
    await pinTo(c, 'c was adopted');
    const restore = hostFor('v2').restoreScopeLocal.bind(hostFor('v2'));
    // Every attempt, not one: the carry's restore is retried in-request, and the retry must fail too.
    const sabotage = vi.spyOn(hostFor('v2'), 'restoreScopeLocal').mockImplementation((sid, tables) =>
      restore(sid, [...tables, { name: 'zz_bad', ddl: 'CREATE TABLE not_zz_bad (x TEXT)', columns: ['x'], rows: [] }]),
    );
    let failed: Awaited<ReturnType<typeof repairPass>>;
    try {
      failed = await repairPass();
    } finally {
      sabotage.mockRestore();
    }
    expect(failed.repaired.filter((r) => r.scopeId === c.body.scopeId)).toEqual([]);
    expect(failed.failed).toMatchObject([{ scopeId: c.body.scopeId, error: expect.stringMatching(/refusing this dump/) }]);
    expect(await record(c.body.scopeId)).toMatchObject({ verticalVersionId: version.v2, servingRef: stable });
    expect(await served(c.body.hostname)).toEqual({ ref: stable, bodies: ['c was adopted'] });
    // …and the retry lands it.
    const retried = await repairPass();
    expect(retried.repaired.map((r) => r.scopeId)).toContain(c.body.scopeId);
    expect(await served(c.body.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: ['c was adopted'] });
  });

  describe('the copy a carry leaves behind is wiped, and no interleaving loses the data (#1722)', () => {
    const fresh = async (tag: string, ...bodies: string[]) => {
      const created = await push(tag, 'v1', { ttlHours: null });
      expect(created.status).toBe(201);
      await hostFor('v1').restoreScopeLocal(created.body.scopeId, notes(...bodies));
      return created.body;
    };
    it('three successive versions leave one serving copy and two wiped copies', async () => {
      const p = await fresh('three-versions', 'from v1');
      expect((await push('three-versions', 'v2')).status).toBe(200);
      await hostFor('v2').restoreScopeLocal(p.scopeId, notes('from v1', 'from v2'));
      expect((await push('three-versions', 'v3')).status).toBe(200);
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v3), bodies: ['from v1', 'from v2'] });
      expect(await Promise.all((['v1', 'v2', 'v3'] as const).map(async (v) => ({
        bodies: bodiesIn(await hostFor(v).exportScopeLocal(p.scopeId)),
        wiped: (await tombstoneIn(v, p.scopeId)) !== null,
      })))).toEqual([
        { bodies: [], wiped: true },
        { bodies: [], wiped: true },
        { bodies: ['from v1', 'from v2'], wiped: false },
      ]);
    });
    it('records a failed source wipe and reaps its copy before deleting the preview row', async () => {
      const p = await fresh('failed-wipe-reap', 'copied data');
      hooks.wipe = async (ref, sid) => {
        if (ref === refOf.get(version.v1) && sid === p.scopeId) throw new Error('source wipe unavailable');
      };
      expect((await push('failed-wipe-reap', 'v2')).status).toBe(200);
      delete hooks.wipe;
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: ['copied data'] });
      expect(bodiesIn(await hostFor('v1').exportScopeLocal(p.scopeId))).toEqual(['copied data']);
      expect((await dir.admin.listOpsFailures(staff, { scopeId: p.scopeId })).some((f) => f.stage === 'source-copy')).toBe(true);

      const pending = await dir.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: p.scopeId });
      // The carry's source entry (the preview's creation also ledgered v1, as its destination).
      const source = pending.find((copy) => copy.scriptRef === refOf.get(version.v1) && copy.role === 'source')!;
      expect(source.state).toBe('eligible');
      expect(await dir.admin.settleScopeScriptCopy(staff, t, p.scopeId, source.scriptRef,
        source.moveId, 'retained')).toBe(true);
      const pendingMove = ulid();
      await dir.admin.recordScopeScriptCopy(staff, t, p.scopeId, refOf.get(version.v1)!, pendingMove);

      const path = '/verticals/carry-vert/previews/failed-wipe-reap';
      expect((await api.request(path, { method: 'DELETE', headers: auth })).status).toBe(412);
      expect(await dir.admin.getScopeRecord(staff, t, p.scopeId)).toBeDefined();
      expect(await dir.admin.settleScopeScriptCopy(staff, t, p.scopeId, refOf.get(version.v1)!,
        pendingMove, 'retained')).toBe(true);
      const reaped = await api.request(path, { method: 'DELETE', headers: auth });
      expect(reaped.status).toBe(200);
      expect(await dir.admin.getScopeRecord(staff, t, p.scopeId)).toBeUndefined();
      expect(bodiesIn(await hostFor('v1').exportScopeLocal(p.scopeId))).toEqual([]);
      expect((await dir.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: p.scopeId }))
        .every((copy) => copy.state === 'done')).toBe(true);
    });
    it('retries a failed source wipe from the ledger', async () => {
      const p = await fresh('retry-wipe', 'kept until retry');
      const neighbor = await fresh('retry-neighbor', 'must survive');
      hooks.wipe = async (ref, sid) => {
        if (ref === refOf.get(version.v1) && sid === p.scopeId) throw new Error('temporary wipe failure');
      };
      expect((await push('retry-wipe', 'v2')).status).toBe(200);
      delete hooks.wipe;
      await markRunsOut(p.scopeId);
      expect(bodiesIn(await hostFor('v1').exportScopeLocal(p.scopeId))).toEqual(['kept until retry']);
      const report = await retryScopeScriptCopies({ admin: dir.admin, actor: staff, resolveRef: async (ref) => clientFor(ref) });
      expect(report.done).toBeGreaterThan(0);
      expect(await tombstoneIn('v1', p.scopeId)).not.toBeNull();
      expect(bodiesIn(await hostFor('v1').exportScopeLocal(neighbor.scopeId))).toEqual(['must survive']);
      expect((await dir.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: p.scopeId }))
        .find((copy) => copy.scriptRef === refOf.get(version.v1) && copy.role === 'source')?.state).toBe('done');
    });
    it('does not destroy the subject key until every script copy confirms redaction', async () => {
      const p = await fresh('erase-pending', 'copy before erasure');
      hooks.wipe = async (ref, sid) => {
        if (ref === refOf.get(version.v1) && sid === p.scopeId) throw new Error('temporary wipe failure');
      };
      expect((await push('erase-pending', 'v2')).status).toBe(200);
      delete hooks.wipe;
      const subject = ulid();
      const [sealed] = await dir.admin.sealSubjectPayloads(staff, t, p.scopeId, [{ subjectId: subject, plaintext: 'private' }]);
      expect(sealed).not.toBeNull();
      hooks.redact = async (ref, sid) => {
        if (ref === refOf.get(version.v1) && sid === p.scopeId) throw new Error('old script unavailable');
      };
      const path = `/tenants/${t}/scopes/${p.scopeId}/subjects/${subject}/shred`;
      await expectOwed(await api.request(path, { method: 'POST', headers: auth }), /^5\d\d: /);
      expect(await dir.admin.openSubjectPayloads(staff, t, p.scopeId, [{ subjectId: subject, sealed: sealed! }])).toEqual(['private']);
      delete hooks.redact;
      const eligible = (await dir.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: p.scopeId }))
        .find((copy) => copy.state === 'eligible');
      expect(await dir.admin.settleScopeScriptCopy(staff, t, p.scopeId, eligible!.scriptRef,
        eligible!.moveId, 'retained')).toBe(true);
      const pendingMove = ulid();
      await dir.admin.recordScopeScriptCopy(staff, t, p.scopeId, refOf.get(version.v1)!, pendingMove);
      const reached: string[] = [];
      hooks.redact = async (ref) => { reached.push(ref); };
      // A move in flight answers retry-later before any script is asked to redact.
      await expectOwed(await api.request(path, { method: 'POST', headers: auth }), /^412: /);
      expect(reached).toEqual([]);
      expect(await dir.admin.openSubjectPayloads(staff, t, p.scopeId, [{ subjectId: subject, sealed: sealed! }])).toEqual(['private']);
      expect(await dir.admin.settleScopeScriptCopy(staff, t, p.scopeId, refOf.get(version.v1)!,
        pendingMove, 'retained')).toBe(true);
      reached.length = 0;
      expect((await api.request(path, { method: 'POST', headers: auth })).status).toBe(200);
      expect(reached.sort()).toEqual([refOf.get(version.v1)!, refOf.get(version.v2)!].sort());
      expect(await dir.admin.openSubjectPayloads(staff, t, p.scopeId, [{ subjectId: subject, sealed: sealed! }])).toEqual([null]);
    });
    it('erasure waits for a carry held after its source recheck', async () => {
      const p = await fresh('erase-race');
      const subject = ulid();
      const v1 = env.PC_V1_SCOPE.get(env.PC_V1_SCOPE.idFromName(p.scopeId)) as unknown as {
        testSubjectEvent(scopeId: string, tenantId: string, subjectId: string): Promise<string>;
      };
      const eventId = await v1.testSubjectEvent(p.scopeId, t, subject);
      const held = holdFirst((ref, sid) => ref === refOf.get(version.v1) && sid === p.scopeId);
      hooks.markerRead = held.hook;
      const moving = push('erase-race', 'v2');
      await held.reached;
      const shredded = await api.request(`/tenants/${t}/scopes/${p.scopeId}/subjects/${subject}/shred`, {
        method: 'POST', headers: auth,
      });
      await expectOwed(shredded, /^412: /);
      held.release();
      expect((await moving).status).toBe(200);
      expect((await served(p.hostname)).ref).toBe(refOf.get(version.v2));
      expect((await api.request(`/tenants/${t}/scopes/${p.scopeId}/subjects/${subject}/shred`, {
        method: 'POST', headers: auth,
      })).status).toBe(200);
      const v2outbox = (await hostFor('v2').exportScopeLocal(p.scopeId)).find((tb) => tb.name === '_substrat_outbox')!;
      const landed = v2outbox.rows.find((r) => r[v2outbox.columns.indexOf('id')] === eventId);
      expect(landed?.[v2outbox.columns.indexOf('payload')]).toBeFalsy();
    });
    it('does not finalize erasure while a carry can still restore an unbound copy', async () => {
      const p = await fresh('erase-unbound-race');
      const subject = ulid();
      const [sealed] = await dir.admin.sealSubjectPayloads(staff, t, p.scopeId, [{ subjectId: subject, plaintext: 'private' }]);
      const v1 = env.PC_V1_SCOPE.get(env.PC_V1_SCOPE.idFromName(p.scopeId)) as unknown as {
        testSubjectEvent(scopeId: string, tenantId: string, subjectId: string): Promise<string>;
      };
      const eventId = await v1.testSubjectEvent(p.scopeId, t, subject);
      const held = holdFirst((ref, sid) => ref === refOf.get(version.v2) && sid === p.scopeId);
      hooks.restore = held.hook;
      const moving = push('erase-unbound-race', 'v2');
      await held.reached;
      try {
        const response = await api.request(`/tenants/${t}/scopes/${p.scopeId}/subjects/${subject}/shred`, {
          method: 'POST', headers: auth,
        });
        await expectOwed(response, /^[45]\d\d: /);
        expect(await dir.admin.openSubjectPayloads(staff, t, p.scopeId, [{ subjectId: subject, sealed: sealed! }]))
          .toEqual(['private']);
      } finally {
        held.release();
      }
      // The refused erasure touched nothing, so the carry it waited for lands as it would have.
      expect((await moving).status).toBe(200);
      const outbox = (await hostFor('v2').exportScopeLocal(p.scopeId)).find((tb) => tb.name === '_substrat_outbox')!;
      const row = outbox.rows.find((r) => r[outbox.columns.indexOf('id')] === eventId);
      expect(row?.[outbox.columns.indexOf('payload')]).not.toBeNull();
      expect((await api.request(`/tenants/${t}/scopes/${p.scopeId}/subjects/${subject}/shred`, {
        method: 'POST', headers: auth,
      })).status).toBe(200);
      expect(await dir.admin.openSubjectPayloads(staff, t, p.scopeId, [{ subjectId: subject, sealed: sealed! }]))
        .toEqual([null]);
      const redacted = (await hostFor('v2').exportScopeLocal(p.scopeId)).find((tb) => tb.name === '_substrat_outbox')!;
      expect(redacted.rows.find((r) => r[redacted.columns.indexOf('id')] === eventId)?.[redacted.columns.indexOf('payload')])
        .toBeFalsy();
    });
    it('does not reap a preview while a carry can still restore its destination', async () => {
      const p = await fresh('reap-unbound-race', 'keep until move settles');
      const held = holdFirst((ref, sid) => ref === refOf.get(version.v2) && sid === p.scopeId);
      hooks.restore = held.hook;
      const moving = push('reap-unbound-race', 'v2');
      await held.reached;
      try {
        const reaped = await api.request('/verticals/carry-vert/previews/reap-unbound-race', {
          method: 'DELETE', headers: auth,
        });
        expect(reaped.status).toBe(412);
        expect(await dir.admin.getScopeRecord(staff, t, p.scopeId)).toBeDefined();
      } finally {
        held.release();
        await moving;
      }
      const reaped = await api.request('/verticals/carry-vert/previews/reap-unbound-race', {
        method: 'DELETE', headers: auth,
      });
      expect(reaped.status).toBe(200);
      expect(await dir.admin.getScopeRecord(staff, t, p.scopeId)).toBeUndefined();
    });
    // Crash recovery (#1722): a carry killed with its move still pending. The hold is never
    // released in the first case, which is the crash; erasure and reap answer retry-later until
    // the sweep settles the move after its lease ran out, and then they land.
    const sweepAfterLease = () => settleExpiredScopeScriptCopies(
      { admin: dir.admin, actor: staff, resolveRef: async (ref) => clientFor(ref) },
      { now: new Date(Date.now() + SCOPE_COPY_LEASE_MS + 60_000) },
    );
    /** The carry's two entries, by version; the preview's creation (v1, as a destination) is left out. */
    const ledgerOf = async (sid: ScopeId) =>
      Object.fromEntries((await dir.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid }))
        .filter((copy) => !(copy.scriptRef === refOf.get(version.v1) && copy.role === 'destination'))
        .map((copy) => [copy.scriptRef === refOf.get(version.v1) ? 'v1' : 'v2', copy.state]));
    it('a carry that crashed before its restore is swept, and erasure and reap then land', async () => {
      const p = await fresh('crash-before-restore', 'kept');
      const subject = ulid();
      const [sealed] = await dir.admin.sealSubjectPayloads(staff, t, p.scopeId, [{ subjectId: subject, plaintext: 'private' }]);
      const held = holdFirst((ref, sid) => ref === refOf.get(version.v2) && sid === p.scopeId);
      hooks.restore = held.hook;
      void push('crash-before-restore', 'v2'); // never resumes
      await held.reached;
      expect(await ledgerOf(p.scopeId)).toEqual({ v1: 'pending', v2: 'pending' });
      const shred = `/tenants/${t}/scopes/${p.scopeId}/subjects/${subject}/shred`;
      const reap = '/verticals/carry-vert/previews/crash-before-restore';
      await expectOwed(await api.request(shred, { method: 'POST', headers: auth }), /^412: /);
      expect((await api.request(reap, { method: 'DELETE', headers: auth })).status).toBe(412);
      expect(await dir.admin.openSubjectPayloads(staff, t, p.scopeId, [{ subjectId: subject, sealed: sealed! }])).toEqual(['private']);
      expect((await sweepAfterLease()).failed).toBe(0);
      // The source is the route; this move's restore never reached the destination, and a move
      // that is only slow could still deliver it, so that script stays named.
      expect(await ledgerOf(p.scopeId)).toEqual({ v1: 'done', v2: 'retained' });
      // #37: the way back after a copy move is the scheduled pass, landing the erasure owed above.
      const due = (await dir.admin.dueOwedErasures!(staff, '9999-01-01T00:00:00.000Z', 100)).filter((o) => o.subjectId === subject);
      expect(await api.retryOwedErasures({ actor: staff, due })).toEqual({ erased: 1, settled: 0, owed: 0 });
      expect(await dir.admin.openSubjectPayloads(staff, t, p.scopeId, [{ subjectId: subject, sealed: sealed! }])).toEqual([null]);
      expect((await api.request(reap, { method: 'DELETE', headers: auth })).status).toBe(200);
      expect(await dir.admin.getScopeRecord(staff, t, p.scopeId)).toBeUndefined();
      expect(bodiesIn(await hostFor('v1').exportScopeLocal(p.scopeId))).toEqual([]);
    });
    it('a carry that crashed after its restore is swept, and its late bind is refused', async () => {
      const p = await fresh('crash-before-bind', 'kept');
      const subject = ulid();
      const [sealed] = await dir.admin.sealSubjectPayloads(staff, t, p.scopeId, [{ subjectId: subject, plaintext: 'private' }]);
      // The source's marker, read again right before the bind: the carry stops there.
      const held = holdFirst((ref, sid) => ref === refOf.get(version.v1) && sid === p.scopeId);
      hooks.markerRead = held.hook;
      const moving = push('crash-before-bind', 'v2');
      await held.reached;
      expect(bodiesIn(await hostFor('v2').exportScopeLocal(p.scopeId))).toEqual(['kept']);
      expect(await ledgerOf(p.scopeId)).toEqual({ v1: 'pending', v2: 'pending' });
      const shred = `/tenants/${t}/scopes/${p.scopeId}/subjects/${subject}/shred`;
      const reap = '/verticals/carry-vert/previews/crash-before-bind';
      await expectOwed(await api.request(shred, { method: 'POST', headers: auth }), /^412: /);
      expect((await api.request(reap, { method: 'DELETE', headers: auth })).status).toBe(412);
      expect((await sweepAfterLease()).failed).toBe(0);
      expect(await ledgerOf(p.scopeId)).toEqual({ v1: 'done', v2: 'done' });
      expect(await tombstoneIn('v2', p.scopeId)).not.toBeNull();
      // The carry was only slow: its bind now lies outside its lease and is refused, so the scope
      // stays on the source with its data, and the swept destination is not served.
      held.release();
      expect((await moving).status).toBe(412);
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v1), bodies: ['kept'] });
      expect(await ledgerOf(p.scopeId)).toEqual({ v1: 'done', v2: 'done' });
      expect((await api.request(shred, { method: 'POST', headers: auth })).status).toBe(200);
      expect(await dir.admin.openSubjectPayloads(staff, t, p.scopeId, [{ subjectId: subject, sealed: sealed! }])).toEqual([null]);
      expect((await api.request(reap, { method: 'DELETE', headers: auth })).status).toBe(200);
      expect(await dir.admin.getScopeRecord(staff, t, p.scopeId)).toBeUndefined();
    });
    // The destination's own store enforces the move's lease (#1722): a restore that outlived it is
    // refused inside the load's transaction, so nothing lands after a sweep, a reap or an erasure.
    it('a restore inside its fence lands; one past it is refused and writes nothing', async () => {
      const p = await fresh('restore-fence', 'kept');
      const fenceAt = (offsetMs: number): CopyRestoreFence =>
        ({ moveId: ulid(), notAfter: new Date(Date.now() + offsetMs).toISOString(), erasureEpoch: 0 });
      await expect(hostFor('v2').restoreScopeLocal(p.scopeId, notes('late'), { fence: fenceAt(-1000) }))
        .rejects.toThrow(COPY_RESTORE_FENCE_LAPSED);
      expect(bodiesIn(await hostFor('v2').exportScopeLocal(p.scopeId))).toEqual([]);
      await hostFor('v2').restoreScopeLocal(p.scopeId, notes('in time'), { fence: fenceAt(60_000) });
      expect(bodiesIn(await hostFor('v2').exportScopeLocal(p.scopeId))).toEqual(['in time']);
    });
    it('a carry that resumes after its lease ran out and the scope was reaped restores nothing', async () => {
      const lease = 1_200;
      const shortApi = createControlPlaneApi({
        host: dir,
        authenticate: UNSAFE_devPlatformActorAuth(),
        platformBaseDomains: ['global.substrat.run'],
        provisionRetryDelaysMs: [1],
        resolveVerticalVersion: async (s, versionId) => {
          const ref = s === slug ? refOf.get(versionId) : undefined;
          return ref ? clientFor(ref) : undefined;
        },
        resolveVerticalRef: async (ref) => (hostOf.has(ref) ? clientFor(ref) : undefined),
        copyLeaseMs: lease,
      });
      const p = await fresh('reaped-under-carry', 'kept');
      const held = holdFirst((ref, sid) => ref === refOf.get(version.v2) && sid === p.scopeId);
      hooks.restore = held.hook;
      const moving = shortApi.request(`/verticals/${slug}/previews`, {
        method: 'POST', headers: auth, body: JSON.stringify({ tag: 'reaped-under-carry', versionId: version.v2 }),
      });
      await held.reached;
      // Past the lease, with the carry still alive: the sweep settles the move, and the reap claims
      // the scope and deletes every copy the ledger names.
      await new Promise((resolve) => setTimeout(resolve, lease + 200));
      expect((await settleExpiredScopeScriptCopies({ admin: dir.admin, actor: staff, resolveRef: async (ref) => clientFor(ref) }))
        .failed).toBe(0);
      expect((await api.request('/verticals/carry-vert/previews/reaped-under-carry', { method: 'DELETE', headers: auth })).status)
        .toBe(200);
      expect(await dir.admin.getScopeRecord(staff, t, p.scopeId)).toBeUndefined();
      held.release();
      expect((await moving).status).toBe(412);
      expect(bodiesIn(await hostFor('v2').exportScopeLocal(p.scopeId))).toEqual([]);
    });
    // Review r1: the bind confirms the carry's source `retained`, and only the tail promotes it,
    // after checking the destination was not overtaken. A sweep in between must not wipe it.
    /** Whether the bind onto `v` landed: a move reads its destination's mark before it loads too. */
    const boundTo = async (sid: ScopeId, v: 'v1' | 'v2') => (await dir.admin.getScopeRecord(staff, t, sid))?.verticalVersionId === version[v];
    it('a sweep between the bind and the overtaken-destination check leaves the source alone', async () => {
      const p = await fresh('sweep-before-check', 'kept');
      const held = holdFirst((ref, sid) => ref === refOf.get(version.v2) && sid === p.scopeId);
      hooks.read = async (ref, sid) => { if (await boundTo(p.scopeId, 'v2')) await held.hook(ref, sid); };
      const moving = push('sweep-before-check', 'v2');
      await held.reached;
      const source = (await dir.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: p.scopeId }))
        .find((copy) => copy.scriptRef === refOf.get(version.v1) && copy.role === 'source')!;
      expect(source.state).toBe('retained');
      await retryScopeScriptCopies({ admin: dir.admin, actor: staff, resolveRef: async (ref) => clientFor(ref) });
      expect(await tombstoneIn('v1', p.scopeId)).toBeNull();
      expect(bodiesIn(await hostFor('v1').exportScopeLocal(p.scopeId))).toEqual(['kept']);
      held.release();
      expect((await moving).status).toBe(200);
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: ['kept'] });
      expect(await tombstoneIn('v1', p.scopeId)).not.toBeNull();
    });
    it('erasure retries when a bind moves the route after its script inventory was read', async () => {
      const p = await fresh('erase-route-race');
      const subject = ulid();
      const [sealed] = await dir.admin.sealSubjectPayloads(staff, t, p.scopeId, [{ subjectId: subject, plaintext: 'private' }]);
      let moved = false;
      hooks.redact = async (ref, sid) => {
        if (moved || ref !== refOf.get(version.v1) || sid !== p.scopeId) return;
        moved = true;
        expect((await bindTo(p.scopeId, 'v2')).status).toBe(200);
      };
      const path = `/tenants/${t}/scopes/${p.scopeId}/subjects/${subject}/shred`;
      // The concurrent bind may tombstone the old script before redaction reaches it.
      // That refusal must leave the key intact so a fresh inventory can be retried.
      await expectOwed(await api.request(path, { method: 'POST', headers: auth }), /^409: /);
      expect(await dir.admin.openSubjectPayloads(staff, t, p.scopeId, [{ subjectId: subject, sealed: sealed! }])).toEqual(['private']);
      delete hooks.redact;
      expect((await api.request(path, { method: 'POST', headers: auth })).status).toBe(200);
      expect(await dir.admin.openSubjectPayloads(staff, t, p.scopeId, [{ subjectId: subject, sealed: sealed! }])).toEqual([null]);
    });
    afterEach(() => {
      for (const k of Object.keys(hooks) as (keyof typeof hooks)[]) delete hooks[k];
      unfenced.clear();
    });
    /** A write on `v`'s copy, as a module operation leaves one: a note row and its outbox event. */
    const writeOn = async (v: keyof typeof version, sid: ScopeId, id: string, body: string, tenant?: TenantId): Promise<string> => {
      const ns = { v1: env.PC_V1_SCOPE, v2: env.PC_V2_SCOPE, v3: env.PC_V3_SCOPE }[v];
      const stub = ns.get(ns.idFromName(sid)) as unknown as {
        testWrite(s: string, i: string, b: string, t?: string): Promise<string>;
      };
      return tenant ? stub.testWrite(sid, id, body, tenant) : stub.testWrite(sid, id, body);
    };
    /** The `drained_at` of one event in `v`'s copy of a scope. */
    const drainedAt = async (v: keyof typeof version, sid: ScopeId, eventId: string): Promise<unknown> => {
      const outbox = (await hostFor(v).exportScopeLocal(sid)).find((tb) => tb.name === '_substrat_outbox')!;
      const row = outbox.rows.find((r) => r[outbox.columns.indexOf('id')] === eventId);
      return row?.[outbox.columns.indexOf('drained_at')];
    };
    it('a retried push held before its restore cannot overwrite the live store the first run bound and wrote to', async () => {
      const p = await fresh('live', 'live data');
      // The loser read v2's marker and the binding, and is held right before its restore.
      const held = holdFirst((ref, sid) => ref === refOf.get(version.v2) && sid === p.scopeId);
      hooks.restore = held.hook;
      const loser = push('live', 'v2');
      await held.reached;
      // The winner restores, binds, and the preview takes a write on v2.
      expect((await push('live', 'v2')).status).toBe(200);
      await writeOn('v2', p.scopeId, 'n-live', 'written after the bind');
      held.release();
      const refused = await loser;
      expect(refused.status).toBe(412);
      expect(refused.body.error).toMatch(/changed since the carry read it/);
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: ['live data', 'written after the bind'] });
    });

    it("with no write at all, the winner's load alone refuses the held retry's restore", async () => {
      const p = await fresh('live-load', 'load data');
      const held = holdFirst((ref, sid) => ref === refOf.get(version.v2) && sid === p.scopeId);
      hooks.restore = held.hook;
      const loser = push('live-load', 'v2');
      await held.reached;
      expect((await push('live-load', 'v2')).status).toBe(200);
      held.release();
      const refused = await loser;
      expect(refused.status).toBe(412);
      expect(refused.body.error).toMatch(/changed since the carry read it/);
    });

    it('one that finds the copy of a push still at work changes nothing, and that one lands', async () => {
      const p = await fresh('live-work', 'work data');
      const restored = deferred();
      const go = deferred();
      hooks.restored = async (ref, sid) => {
        if (ref !== refOf.get(version.v2) || sid !== p.scopeId) return;
        delete hooks.restored;
        restored.resolve();
        await go.promise;
      };
      const first = push('live-work', 'v2');
      await restored.promise;
      const second = await push('live-work', 'v2');
      expect([second.status, second.body.error]).toEqual([409, expect.stringMatching(/has not ended yet.*again in a few minutes/)]);
      go.resolve();
      expect((await first).status).toBe(200);
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: ['work data'] });
    });

    it('on a script that cannot fence the restore, the binding read just before it refuses one the winner made live', async () => {
      const p = await fresh('live-old', 'old data');
      unfenced.add(refOf.get(version.v2)!);
      // Held at its marker read, which a script built before #1722 cannot answer; the binding is
      // read right after it, and that read is the only guard there.
      const held = holdFirst((ref, sid) => ref === refOf.get(version.v2) && sid === p.scopeId);
      hooks.marker = held.hook;
      const loser = push('live-old', 'v2');
      await held.reached;
      expect((await push('live-old', 'v2')).status).toBe(200);
      await writeOn('v2', p.scopeId, 'n-live', 'written after the bind');
      held.release();
      const refused = await loser;
      expect(refused.status).toBe(412);
      expect(refused.body.error).toMatch(/re-pointed while its data was being copied/);
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: ['old data', 'written after the bind'] });
    });

    it('the fence: any load since the stamped export refuses the wipe, and nothing loaded lets it run', async () => {
      const sid = scopeId.parse(ulid());
      const v1 = hostFor('v1');
      await v1.restoreScopeLocal(sid, notes('kept'));
      const away = { to: 'elsewhere', at: '2026-10-03T00:00:00.000Z' };
      // A restore that names no stamp (a governed restore, not a carry) clears the one read.
      const { loadStamp: first } = await v1.exportScopeStampedLocal(sid);
      await v1.restoreScopeLocal(sid, notes('restored since'));
      expect(await v1.wipeCarriedLocal(sid, first, away)).toBe(false);
      expect(bodiesIn(await v1.exportScopeLocal(sid))).toEqual(['restored since']);
      // A dump that carries a stamp row of its own cannot forge the one read: the load drops it.
      const { loadStamp: forged } = await v1.exportScopeStampedLocal(sid);
      await v1.restoreScopeLocal(sid, [
        ...notes('forged'),
        {
          name: '_substrat_meta',
          ddl: 'CREATE TABLE _substrat_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
          columns: ['key', 'value'],
          rows: [[LOAD_STAMP_KEY, forged]],
        },
      ]);
      expect(await v1.wipeCarriedLocal(sid, forged, away)).toBe(false);
      // So does a carry's load, which names its own.
      const { loadStamp: second } = await v1.exportScopeStampedLocal(sid);
      expect(second).not.toBe(first);
      await v1.restoreScopeLocal(sid, notes('carried in'), { loadStamp: ulid() });
      expect(await v1.wipeCarriedLocal(sid, second, away)).toBe(false);
      // The twin: nothing loaded since the read, so the wipe runs, and the stamp went with it.
      const { loadStamp: third } = await v1.exportScopeStampedLocal(sid);
      expect(await v1.exportScopeStampedLocal(sid)).toMatchObject({ loadStamp: third });
      expect(await v1.wipeCarriedLocal(sid, third, away)).toBe(true);
      expect(bodiesIn(await v1.exportScopeLocal(sid))).toEqual([]);
      expect(await v1.wipeCarriedLocal(sid, third, away)).toBe(false);
      // Never in a dump: a copy of this store carries no stamp of it.
      await v1.restoreScopeLocal(sid, notes('again'), { loadStamp: 'carry-stamp' });
      const dumped = await v1.exportScopeLocal(sid);
      expect(dumpMetaValue(dumped, LOAD_STAMP_KEY)).toBeNull();
      expect((await v1.exportScopeStampedLocal(sid)).loadStamp).toBe('carry-stamp');
    });

    it('the write revision only moves forward: two plain loads in a row never leave the same marker', async () => {
      const sid = scopeId.parse(ulid());
      const v1 = hostFor('v1');
      await v1.restoreScopeLocal(sid, notes('first'));
      const first = await v1.loadMarkerLocal(sid);
      expect(first.loadStamp).toBeNull();
      await v1.restoreScopeLocal(sid, notes('second'));
      const second = await v1.loadMarkerLocal(sid);
      expect(second).not.toEqual(first);
      // So a restore that read the first marker cannot land over the second load.
      await expect(v1.restoreScopeLocal(sid, notes('stale'), { expect: first })).rejects.toThrow(/changed since the carry read it/);
      expect(bodiesIn(await v1.exportScopeLocal(sid))).toEqual(['second']);
      // A read is not a write: reading the marker again leaves it where it was.
      expect(await v1.loadMarkerLocal(sid)).toEqual(second);
      // Never in a dump, so a copy of this store does not carry its revision.
      expect(dumpMetaValue(await v1.exportScopeLocal(sid), WRITE_REVISION_KEY)).toBeNull();
    });

    it('the revision advances once per synchronous run: a later run in the same call, and a write after a rollback, both count', async () => {
      const sid = scopeId.parse(ulid());
      const v1 = hostFor('v1');
      await v1.restoreScopeLocal(sid, notes('base'));
      const stub = env.PC_V1_SCOPE.get(env.PC_V1_SCOPE.idFromName(sid)) as unknown as {
        testWriteBatch(s: string, ops: number, rows: number, counted: boolean): Promise<void>;
        testRollbackThenWrite(id: string, body: string): Promise<void>;
      };
      const rev = async () => Number((await v1.loadMarkerLocal(sid)).revision);
      await stub.testWriteBatch(sid, 0, 0, true); // creates the helper's table, counted on its own
      const start = await rev();
      // Three operations, each its own run and transaction in one call: three bumps, not one.
      await stub.testWriteBatch(sid, 3, 2, true);
      expect(await rev()).toBe(start + 3);
      // A rolled-back transaction and then a landed write, in one run: still counted.
      const before = await v1.loadMarkerLocal(sid);
      await stub.testRollbackThenWrite('n-after', 'after the rollback');
      expect(await rev()).toBeGreaterThan(Number(before.revision));
      expect(bodiesIn(await v1.exportScopeLocal(sid))).toEqual(['base', 'after the rollback']);
      await expect(v1.restoreScopeLocal(sid, notes('stale'), { expect: before })).rejects.toThrow(/changed since the carry read it/);
    });

    it('the bump is in the transaction that commits the write, it fails the write when it cannot land, and a same-run read sees it', async () => {
      const sid = scopeId.parse(ulid());
      const v1 = hostFor('v1');
      await v1.restoreScopeLocal(sid, notes('base'));
      const stub = env.PC_V1_SCOPE.get(env.PC_V1_SCOPE.idFromName(sid)) as unknown as {
        testSyncTxRevision(id: string): Promise<[string | null, string | null]>;
        testSameRunMarker(id: string): Promise<[string | null, string | null]>;
        testBumpFailure(id: string): Promise<{ threw: boolean; landed: boolean }>;
      };
      // (a) Read straight after the transactionSync returns, before any microtask could run.
      const [a0, a1] = await stub.testSyncTxRevision('n-tx');
      expect(Number(a1)).toBe(Number(a0) + 1);
      // (c) Outside a transaction too: the read in the same run already sees it.
      const [c0, c1] = await stub.testSameRunMarker('n-run');
      expect(Number(c1)).toBe(Number(c0) + 1);
      // (b) No bump, no write.
      const before = await v1.loadMarkerLocal(sid);
      expect(await stub.testBumpFailure('n-fail')).toEqual({ threw: true, landed: false });
      expect(await v1.loadMarkerLocal(sid)).toEqual(before);
      expect(bodiesIn(await v1.exportScopeLocal(sid))).toEqual(['base', 'in a sync transaction', 'same run']);
    });

    // CodeRabbit #2008: a write that reached the old copy after the export (a request still routed
    // there before the bind) was never carried. The wipe is fenced on the revision too, so that
    // copy is kept, holding the write, and recorded for recovery rather than erased.
    /**
     * A push v1 → v2 whose source takes a write after the bind's re-check of it (r12): the window
     * the re-check cannot close, and the copy the carry keeps. (A write before the re-check is
     * carried by a fresh export instead; see below.)
     */
    const keptByLateWrite = async (tag: string) => {
      const p = await fresh(tag, 'carried');
      const held = holdFirst((ref, sid) => ref === refOf.get(version.v1) && sid === p.scopeId);
      hooks.markerRead = held.hook; // the bind's re-check of the source, read; the bind is next
      const pushed = push(tag, 'v2');
      await held.reached;
      await writeOn('v1', p.scopeId, 'n-late', 'written after the export');
      held.release();
      expect((await pushed).status).toBe(200);
      delete hooks.markerRead;
      return p;
    };
    const resolve = (sid: ScopeId, body: object) =>
      api.request(`/tenants/${t}/scopes/${sid}/kept-copy/resolve`, { method: 'POST', headers: auth, body: JSON.stringify(body) });

    it('a write that reaches the source after the export keeps the source copy, and is recorded', async () => {
      const p = await keptByLateWrite('late-write');
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: ['carried'] });
      expect(bodiesIn(await hostFor('v1').exportScopeLocal(p.scopeId))).toEqual(['carried', 'written after the export']);
      expect(await tombstoneIn('v1', p.scopeId)).toBeNull();
      const kept = (await dir.admin.listOpsFailures(staff, { scopeId: p.scopeId })).find((f) => f.stage === 'source-copy-kept');
      expect(kept).toMatchObject({ operation: 'scope.carry', status: 409 });
    });

    // Codex #2008 r7: the kept copy is protected in the store. A bind back to it is refused
    // (409) rather than restoring v2's older data over the only copy of the late write.
    // Codex #2008 r12: a write that lands before the bind's re-check of the source is not kept for
    // staff: the carry runs again from a fresh export, which holds it, and binds that.
    it("a write before the bind's re-check of the source is carried by a fresh export, and the source is wiped", async () => {
      const p = await fresh('early-write', 'carried');
      const held = holdFirst((ref, sid) => ref === refOf.get(version.v2) && sid === p.scopeId);
      hooks.marker = held.hook; // after the export, before the restore and the re-check
      const pushed = push('early-write', 'v2');
      await held.reached;
      await writeOn('v1', p.scopeId, 'n-early', 'written before the re-check');
      held.release();
      expect((await pushed).status).toBe(200);
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: ['carried', 'written before the re-check'] });
      expect(await tombstoneIn('v1', p.scopeId)).not.toBeNull();
      expect(await hostFor('v1').keptCopyLocal(p.scopeId)).toBeNull();
    });

    it('a source that changes at every re-check is refused with a typed 409 after three exports, and nothing is bound', async () => {
      const p = await fresh('restless', 'carried');
      let writes = 0;
      hooks.marker = async (ref, sid) => {
        // Before each re-check's read of the source: every one finds it changed.
        if (ref !== refOf.get(version.v1) || sid !== p.scopeId) return;
        writes += 1;
        await writeOn('v1', p.scopeId, `n-${writes}`, `write ${writes}`);
      };
      const res = await bindTo(p.scopeId, 'v2');
      delete hooks.marker;
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({
        carrySourceChanged: { scopeId: p.scopeId, from: refOf.get(version.v1), to: refOf.get(version.v2), attempts: 3 },
      });
      expect(writes).toBe(3);
      // Still served from v1, with every write; v2's copy was dropped, and nothing is kept.
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v1), bodies: ['carried', 'write 1', 'write 2', 'write 3'] });
      expect(await tombstoneIn('v2', p.scopeId)).not.toBeNull();
      expect(await hostFor('v1').keptCopyLocal(p.scopeId)).toBeNull();
    });

    it('a bind back to the kept copy is refused until it is resolved; restoring it forward keeps the late write', async () => {
      const p = await keptByLateWrite('kept-forward');
      const back = await api.request(`/tenants/${t}/scopes/${p.scopeId}/version`, {
        method: 'POST', headers: auth, body: JSON.stringify({ versionId: version.v1 }),
      });
      expect(back.status).toBe(409);
      expect(((await back.json()) as { error: string }).error).toMatch(/holds writes that were not carried/);
      expect(bodiesIn(await hostFor('v1').exportScopeLocal(p.scopeId))).toEqual(['carried', 'written after the export']);
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: ['carried'] });

      // What the staff read shows, and a restore forward refused until it names what it replaces.
      const v1ref = refOf.get(version.v1)!;
      const read = await api.request(`/tenants/${t}/scopes/${p.scopeId}/kept-copy?script=${v1ref}`, { headers: auth });
      const { kept } = (await read.json()) as { kept: { keptAt: string; revision: string; carriedTo: string } };
      expect(kept).toMatchObject({ carriedTo: refOf.get(version.v2) });
      expect((await resolve(p.scopeId, { script: v1ref, action: 'restore-forward', acknowledge: { replacesLiveWritesSince: 'yesterday' } })).status).toBe(409);
      // #2185: the live store's reconcile receipt, its retirements finished.
      await dir.admin.markScopeProvisioned(staff, t, p.scopeId, version.v2, { retirementsFinished: true });
      const done = await resolve(p.scopeId, { script: v1ref, action: 'restore-forward', acknowledge: { replacesLiveWritesSince: kept.keptAt } });
      expect(done.status).toBe(200);
      // The kept copy is older data than that reconcile saw, so both are cleared and the sweep runs it again.
      const receipt = await dir.admin.getScopeRecord(staff, t, p.scopeId);
      expect({ provisioned: receipt?.provisionedVersionId, finished: receipt?.retirementsFinishedVersionId ?? null }).toEqual({ provisioned: null, finished: null });
      // The late write now lives where the scope runs; the kept copy is wiped, the guard with it.
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: ['carried', 'written after the export'] });
      expect(await tombstoneIn('v1', p.scopeId)).not.toBeNull();
      const [logged] = await dir.admin.auditLog(staff, { action: 'resolveKeptCopy', scopeId: p.scopeId });
      expect(logged).toMatchObject({ before: { script: v1ref, keptAt: kept.keptAt }, after: { action: 'restore-forward', liveScript: refOf.get(version.v2) } });
      expect(Number((logged!.before as { revision: string }).revision)).toBeGreaterThan(Number(kept.revision));
      // And the bind back is an ordinary carry again.
      // (On the DO: a discard is fenced on the revision read, and refused where nothing is kept.)
      const v1host = hostFor('v1');
      const away = { to: 'x', at: '2026-10-03T00:00:00.000Z' };
      expect(await v1host.discardKeptCopyLocal(p.scopeId, '0', away)).toEqual({ refused: 'not-kept' });
      expect((await bindTo(p.scopeId, 'v1')).status).toBe(200);
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v1), bodies: ['carried', 'written after the export'] });
      // Nothing left to resolve.
      expect((await resolve(p.scopeId, { script: v1ref, action: 'discard', acknowledge: { discard: true } })).status).toBe(409);
    });

    // #2450: a kept copy too large for one call goes forward a page at a time, through the live store's stage.
    it('a kept copy that takes many pages is restored forward through the stage', async () => {
      const p = await keptByLateWrite('kept-paged');
      const v1ref = refOf.get(version.v1)!;
      // More than one page.
      expect((await hostFor('v1').exportScopePageLocal(p.scopeId, null, { maxBytes: PAGE_BYTES })).next).not.toBeNull();
      const { kept } = (await (await api.request(`/tenants/${t}/scopes/${p.scopeId}/kept-copy?script=${v1ref}`, { headers: auth })).json()) as { kept: { keptAt: string } };
      let staged: boolean | undefined;
      hooks.restore = async (_ref, sid, dump) => {
        if (sid === p.scopeId) staged = dump === undefined;
      };
      paged = true;
      try {
        const done = await resolve(p.scopeId, { script: v1ref, action: 'restore-forward', acknowledge: { replacesLiveWritesSince: kept.keptAt } });
        expect(done.status).toBe(200);
      } finally {
        paged = false;
        delete hooks.restore;
      }
      expect(staged).toBe(true);
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: ['carried', 'written after the export'] });
      const names = (await tablesOrNone(hostFor('v2'), p.scopeId)).map((tb) => tb.name);
      expect(names.filter((n) => n.startsWith('_substrat_stage'))).toEqual([]);
    });

    // A removal is a change like any other: it moves the store's revision, which the load is held to. So this
    // copy needs no entry in the ledger for a removal to be safe from it.
    it('a restore forward is refused when the live store changed while the kept copy was read', async () => {
      const p = await keptByLateWrite('kept-live-changed');
      const v1ref = refOf.get(version.v1)!;
      const { kept } = (await (await api.request(`/tenants/${t}/scopes/${p.scopeId}/kept-copy?script=${v1ref}`, { headers: auth })).json()) as { kept: { keptAt: string } };
      let exports = 0;
      hooks.export = async (ref, sid) => {
        if (ref !== v1ref || sid !== p.scopeId) return;
        exports += 1;
        if (exports === 1) await writeOn('v2', p.scopeId, 'n-live', 'changed meanwhile');
      };
      paged = true;
      try {
        const asked = await resolve(p.scopeId, { script: v1ref, action: 'restore-forward', acknowledge: { replacesLiveWritesSince: kept.keptAt } });
        expect({ status: asked.status, exports }).toEqual({ status: 412, exports: 1 });
      } finally {
        paged = false;
        delete hooks.export;
      }
      // The live store keeps its change, and the kept copy stays for another decision.
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: ['carried', 'changed meanwhile'] });
      expect(await hostFor('v1').keptCopyLocal(p.scopeId)).not.toBeNull();
    });

    it('a paged restore forward the live store refuses leaves no stage behind, so a retry goes through', async () => {
      const p = await keptByLateWrite('kept-paged-refused');
      const v1ref = refOf.get(version.v1)!;
      const { kept } = (await (await api.request(`/tenants/${t}/scopes/${p.scopeId}/kept-copy?script=${v1ref}`, { headers: auth })).json()) as { kept: { keptAt: string } };
      const body = { script: v1ref, action: 'restore-forward', acknowledge: { replacesLiveWritesSince: kept.keptAt } };
      let wrote = false;
      // A write to the live store after its marker was read: the load is refused.
      hooks.restore = async (_ref, sid) => {
        if (wrote || sid !== p.scopeId) return;
        wrote = true;
        await writeOn('v2', p.scopeId, 'n-live', 'written during the restore');
      };
      paged = true;
      try {
        expect((await resolve(p.scopeId, body)).status).toBe(412);
        const names = (await tablesOrNone(hostFor('v2'), p.scopeId)).map((tb) => tb.name);
        expect(names.filter((n) => n.startsWith('_substrat_stage'))).toEqual([]);
        delete hooks.restore;
        expect((await resolve(p.scopeId, body)).status).toBe(200);
      } finally {
        paged = false;
        delete hooks.restore;
      }
      expect(wrote).toBe(true);
    });

    /**
     * #2185, review of #2218 round 3: the kept copy can land in the live store and the resolution
     * still fail after it. A sweep reconcile that wrote the receipt in between must not survive the
     * failure, so the receipt is cleared on the way out of it too.
     */
    it('a restore forward that fails once the kept copy has landed still leaves the receipt cleared', async () => {
      const p = await keptByLateWrite('kept-fails');
      const v1ref = refOf.get(version.v1)!;
      const read = await api.request(`/tenants/${t}/scopes/${p.scopeId}/kept-copy?script=${v1ref}`, { headers: auth });
      const { kept } = (await read.json()) as { kept: { keptAt: string } };
      await dir.admin.markScopeProvisioned(staff, t, p.scopeId, version.v2, { retirementsFinished: true });
      const restore = hostFor('v2').restoreScopeLocal.bind(hostFor('v2'));
      // The data lands, a sweep reconcile writes the receipt, then the deployment fails the call.
      const sabotage = vi.spyOn(hostFor('v2'), 'restoreScopeLocal').mockImplementation(async (...args) => {
        await restore(...args);
        await dir.admin.markScopeProvisioned(staff, t, p.scopeId, version.v2, { retirementsFinished: true });
        throw new Error('the deployment failed after the load');
      });
      let status: number;
      try {
        status = (await resolve(p.scopeId, { script: v1ref, action: 'restore-forward', acknowledge: { replacesLiveWritesSince: kept.keptAt } })).status;
      } finally {
        sabotage.mockRestore();
      }
      expect(status).not.toBe(200);
      const receipt = await dir.admin.getScopeRecord(staff, t, p.scopeId);
      expect({ provisioned: receipt?.provisionedVersionId, finished: receipt?.retirementsFinishedVersionId ?? null }).toEqual({ provisioned: null, finished: null });
    });

    it('discarding the kept copy is acknowledged, logged, and lets the bind back carry again', async () => {
      const p = await keptByLateWrite('kept-discard');
      const v1ref = refOf.get(version.v1)!;
      // The kept copy's own dump, to reconcile by hand before choosing: raw with full=true,
      // masked by default, and access-logged like the governed export.
      const pulls = async () => (await dir.admin.accessLog(staff, { tenantId: t, method: 'exportScope' })).length;
      const before = await pulls();
      const raw = await api.request(`/tenants/${t}/scopes/${p.scopeId}/kept-copy/export?script=${v1ref}&full=true`, { headers: auth });
      expect(raw.status).toBe(200);
      const rawBody = (await raw.json()) as { tables: ScopeDumpTable[]; masked: boolean; kept: unknown };
      expect(rawBody.masked).toBe(false);
      expect(rawBody.kept).not.toBeNull();
      expect(bodiesIn(rawBody.tables)).toEqual(['carried', 'written after the export']);
      const masked = await api.request(`/tenants/${t}/scopes/${p.scopeId}/kept-copy/export?script=${v1ref}`, { headers: auth });
      expect(((await masked.json()) as { masked: boolean }).masked).toBe(true);
      expect(await pulls()).toBe(before + 2);
      // On the DO: a discard at a revision the copy has moved past is refused, and keeps it.
      const stale = await hostFor('v1').discardKeptCopyLocal(p.scopeId, '0', { to: 'x', at: '2026-10-03T00:00:00.000Z' });
      expect(stale).toEqual({ refused: 'changed' });
      expect(await hostFor('v1').keptCopyLocal(p.scopeId)).not.toBeNull();
      expect((await resolve(p.scopeId, { script: v1ref, action: 'discard', acknowledge: { discard: false } })).status).toBe(400);
      expect((await resolve(p.scopeId, { script: v1ref, action: 'discard', acknowledge: { discard: true } })).status).toBe(200);
      expect(await tombstoneIn('v1', p.scopeId)).not.toBeNull();
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: ['carried'] });
      const [logged] = await dir.admin.auditLog(staff, { action: 'resolveKeptCopy', scopeId: p.scopeId });
      expect(logged).toMatchObject({ after: { action: 'discard', liveScript: null } });
      // Discarded: nothing kept to export any more.
      expect((await api.request(`/tenants/${t}/scopes/${p.scopeId}/kept-copy/export?script=${v1ref}`, { headers: auth })).status).toBe(409);
      expect((await bindTo(p.scopeId, 'v1')).status).toBe(200);
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v1), bodies: ['carried'] });
    });

    // Codex #2008 r8: a move that lands while a restore-forward runs. The kept copy goes only once
    // its data is in the store the scope still routes to; otherwise it stays kept, and the late
    // write is never left in an unmarked orphan.
    it('a bind that completes before the resolution reads the live store refuses it, and the kept copy stays', async () => {
      const p = await keptByLateWrite('kept-race-a');
      const v1ref = refOf.get(version.v1)!;
      const { kept } = (await (await api.request(`/tenants/${t}/scopes/${p.scopeId}/kept-copy?script=${v1ref}`, { headers: auth })).json()) as {
        kept: { keptAt: string };
      };
      // Held as it reads v2's marker; meanwhile a bind v2 → v3 lands whole, wiping v2.
      const held = holdFirst((ref, sid) => ref === refOf.get(version.v2) && sid === p.scopeId);
      hooks.marker = held.hook;
      const resolving = resolve(p.scopeId, { script: v1ref, action: 'restore-forward', acknowledge: { replacesLiveWritesSince: kept.keptAt } });
      await held.reached;
      expect((await bindTo(p.scopeId, 'v3')).status).toBe(200);
      held.release();
      const refused = await resolving;
      expect(refused.status).toBe(409);
      expect(((await refused.json()) as { error: string }).error).toMatch(/re-pointed while the kept copy was being restored forward/);
      // The late write is still in v1, still kept; v2 is the tombstone the bind left.
      expect(bodiesIn(await hostFor('v1').exportScopeLocal(p.scopeId))).toEqual(['carried', 'written after the export']);
      expect(await hostFor('v1').keptCopyLocal(p.scopeId)).not.toBeNull();
      expect(bodiesIn(await hostFor('v2').exportScopeLocal(p.scopeId))).toEqual([]);
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v3), bodies: ['carried'] });
    });

    it("a bind that exported before the resolution's restore and binds after it keeps what the restore put in its source", async () => {
      const p = await keptByLateWrite('kept-race-b');
      const v1ref = refOf.get(version.v1)!;
      const { kept } = (await (await api.request(`/tenants/${t}/scopes/${p.scopeId}/kept-copy?script=${v1ref}`, { headers: auth })).json()) as {
        kept: { keptAt: string };
      };
      // The bind v2 → v3 has exported v2 (without the late write), restored, and re-checked v2, and
      // is held right before binding: the window its re-check cannot close (r12).
      const held = holdFirst((ref, sid) => ref === refOf.get(version.v2) && sid === p.scopeId);
      hooks.markerRead = held.hook;
      const binding = bindTo(p.scopeId, 'v3');
      await held.reached;
      // The resolution runs whole meanwhile: restores v1 into v2, finds the binding unchanged, discards v1.
      expect((await resolve(p.scopeId, { script: v1ref, action: 'restore-forward', acknowledge: { replacesLiveWritesSince: kept.keptAt } })).status).toBe(200);
      expect(await tombstoneIn('v1', p.scopeId)).not.toBeNull();
      // The bind lands. Its source, v2, changed after its export, and it is kept, holding the write.
      held.release();
      expect((await binding).status).toBe(200);
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v3), bodies: ['carried'] });
      expect(bodiesIn(await hostFor('v2').exportScopeLocal(p.scopeId))).toEqual(['carried', 'written after the export']);
      expect(await hostFor('v2').keptCopyLocal(p.scopeId)).not.toBeNull();
    });

    // Codex #2008 r13: a release or discard names the store it read (stamp and revision), not only
    // its revision. A kept copy refuses every load but its own resolution, so the stamp cannot move
    // under one; this pins that the act itself compares it too.
    it('a release or discard of a kept copy is refused for a load stamp other than the one read', async () => {
      const p = await fresh('kept-stamp', 'kept data');
      const v1 = hostFor('v1');
      expect(await v1.wipeCarriedLocal(p.scopeId, 'not-the-stamp', { to: 'x', at: '2026-10-03T00:00:00.000Z' }, { protectIfChanged: true })).toBe(false);
      const read = await v1.loadMarkerLocal(p.scopeId);
      const away = { to: 'elsewhere', at: '2026-10-03T00:00:00.000Z' };
      expect(await v1.releaseKeptCopyLocal(p.scopeId, read.revision, undefined, 'another-load')).toEqual({ refused: 'changed' });
      expect(await v1.discardKeptCopyLocal(p.scopeId, read.revision, away, undefined, 'another-load')).toEqual({ refused: 'changed' });
      expect(await v1.keptCopyLocal(p.scopeId)).not.toBeNull();
      expect(await v1.loadMarkerLocal(p.scopeId)).toEqual(read);
      // The stamp it does hold passes.
      expect(await v1.releaseKeptCopyLocal(p.scopeId, read.revision, undefined, read.loadStamp)).toEqual({ released: true });
    });

    it('a kept copy that is the live store is released, acknowledged and logged', async () => {
      const p = await fresh('kept-live', 'live data');
      const v1ref = refOf.get(version.v1)!;
      // Marked kept while live: what a carry's protection leaves when a rollback binds right after.
      const live = hostFor('v1');
      expect(await live.wipeCarriedLocal(p.scopeId, 'not-the-stamp', { to: 'elsewhere', at: '2026-10-03T00:00:00.000Z' }, { protectIfChanged: true })).toBe(false);
      expect(await live.keptCopyLocal(p.scopeId)).not.toBeNull();
      // Only `release` resolves a kept copy the scope routes to.
      expect((await resolve(p.scopeId, { script: v1ref, action: 'discard', acknowledge: { discard: true } })).status).toBe(409);
      expect((await resolve(p.scopeId, { script: v1ref, action: 'release', acknowledge: { release: true } })).status).toBe(200);
      expect(await live.keptCopyLocal(p.scopeId)).toBeNull();
      expect(await served(p.hostname)).toEqual({ ref: v1ref, bodies: ['live data'] });
      const [logged] = await dir.admin.auditLog(staff, { action: 'resolveKeptCopy', scopeId: p.scopeId });
      expect(logged).toMatchObject({ after: { action: 'release' } });
      // Nothing left to release.
      expect((await resolve(p.scopeId, { script: v1ref, action: 'release', acknowledge: { release: true } })).status).toBe(409);
    });

    // Codex #2008 r9: a release decided while the store was live must not clear the marker of a
    // copy the scope has since left. The carry that leaves a kept copy records it there, which
    // moves the revision every release is fenced on.
    it('a staff release read while the copy was live fails once a carry has left it, and the late write stays kept', async () => {
      const p = await fresh('rel-race', 'live data');
      const v1ref = refOf.get(version.v1)!;
      // v1 live and kept, as a carry's protection leaves it when a rollback binds right after.
      expect(await hostFor('v1').wipeCarriedLocal(p.scopeId, 'not-the-stamp', { to: 'x', at: '2026-10-03T00:00:00.000Z' }, { protectIfChanged: true })).toBe(false);
      // A carry v1 → v2 has exported v1, restored, and re-checked v1, and is held before binding.
      const carryHeld = holdFirst((ref, sid) => ref === refOf.get(version.v1) && sid === p.scopeId);
      hooks.markerRead = carryHeld.hook;
      const carry = bindTo(p.scopeId, 'v2');
      await carryHeld.reached;
      // The late write, after the carry's export.
      await writeOn('v1', p.scopeId, 'n-late', 'written after the export');
      // Staff release reads v1 live at the revision after the write, and is held before acting.
      const releaseHeld = holdFirst((ref, sid) => ref === v1ref && sid === p.scopeId);
      hooks.release = releaseHeld.hook;
      const releasing = resolve(p.scopeId, { script: v1ref, action: 'release', acknowledge: { release: true } });
      await releaseHeld.reached;
      // The carry binds v2, and its source wipe meets the kept marker.
      carryHeld.release();
      expect((await carry).status).toBe(200);
      releaseHeld.release();
      expect((await releasing).status).toBe(412);
      // v1 still kept, holding the only copy of the late write; the scope serves v2 without it.
      expect(await hostFor('v1').keptCopyLocal(p.scopeId)).toMatchObject({ leftAgain: { to: refOf.get(version.v2) } });
      expect(bodiesIn(await hostFor('v1').exportScopeLocal(p.scopeId))).toEqual(['live data', 'written after the export']);
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: ['live data'] });
    });

    it("a carry's auto-release read while the copy was live fails once another carry has left it", async () => {
      const p = await fresh('auto-rel', 'rb data');
      // A carries v1 → v2 and is held at its wipe of v1; R binds back to v1 whole.
      const aWipe = holdFirst((ref, sid) => ref === refOf.get(version.v1) && sid === p.scopeId);
      hooks.wipe = aWipe.hook;
      const a = bindTo(p.scopeId, 'v2');
      await aWipe.reached;
      await markRunsOut(p.scopeId);
      expect((await bindTo(p.scopeId, 'v1')).status).toBe(200);
      // B carries v1 → v3 and is held after its re-check of v1; then the late write lands on v1.
      const bHeld = holdFirst((ref, sid) => ref === refOf.get(version.v1) && sid === p.scopeId);
      hooks.markerRead = bHeld.hook;
      const b = bindTo(p.scopeId, 'v3');
      await bHeld.reached;
      await writeOn('v1', p.scopeId, 'n-late', 'written after B exported');
      // A resumes: its wipe is refused and keeps v1; it reads v1 live and goes to release it, held.
      const aRelease = holdFirst((ref, sid) => ref === refOf.get(version.v1) && sid === p.scopeId);
      hooks.release = aRelease.hook;
      aWipe.release();
      await aRelease.reached;
      // B lands on v3 and leaves v1, meeting the kept marker.
      bHeld.release();
      expect((await b).status).toBe(200);
      // A's release now fails, since B's wipe wrote on the mark: v1 stays kept with the late write.
      aRelease.release();
      expect((await a).status).toBe(200);
      expect(await hostFor('v1').keptCopyLocal(p.scopeId)).not.toBeNull();
      expect(bodiesIn(await hostFor('v1').exportScopeLocal(p.scopeId))).toEqual(['rb data', 'written after B exported']);
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v3), bodies: ['rb data'] });
    });

    // Codex #2008 r7: a copy the carry wiped takes no write, so a stale request still routed to
    // it lands nowhere. A rollback's restore makes it a live store again, and it takes writes.
    it('a wiped copy refuses writes until a restore makes it live again', async () => {
      const p = await fresh('tomb-write', 'tomb data');
      expect((await push('tomb-write', 'v2')).status).toBe(200);
      await expect(writeOn('v1', p.scopeId, 'n-stale', 'a stale request')).rejects.toThrow(/carried to another script and wiped/);
      expect(bodiesIn(await hostFor('v1').exportScopeLocal(p.scopeId))).toEqual([]);
      expect((await bindTo(p.scopeId, 'v1')).status).toBe(200);
      await writeOn('v1', p.scopeId, 'n-live', 'live again');
      expect(bodiesIn(await hostFor('v1').exportScopeLocal(p.scopeId))).toEqual(['tomb data', 'live again']);
    });

    // CodeRabbit #2008: a restore that committed and lost its answer is retried with the same
    // expectation, which the first load itself moved. The store holding the retry's own stamp is
    // answered as applied, so the push lands instead of failing with a 412.
    it("a restore retried after its answer was lost is answered as applied, and the push lands", async () => {
      const p = await fresh('lost-answer', 'lost answer data');
      let lost = false;
      hooks.restored = async (ref, sid, tables) => {
        if (lost || ref !== refOf.get(version.v2) || sid !== p.scopeId || dumpMetaValue(tables ?? [], CARRIED_AWAY_KEY) !== null) return;
        lost = true;
        throw new Error('connection reset before the answer arrived');
      };
      expect((await push('lost-answer', 'v2')).status).toBe(200);
      expect(lost).toBe(true);
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: ['lost answer data'] });
      expect(await tombstoneIn('v1', p.scopeId)).not.toBeNull();
    });

    it('a push wipes the copy in the old script, and a bind back to it restores into that same store', async () => {
      const p = await fresh('gone', 'from prod', 'gone data');
      expect((await push('gone', 'v2')).status).toBe(200);
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: ['from prod', 'gone data'] });
      // Gone from v1's script, which keeps only the tombstone naming where the data went.
      expect(bodiesIn(await hostFor('v1').exportScopeLocal(p.scopeId))).toEqual([]);
      expect(JSON.parse((await tombstoneIn('v1', p.scopeId))!)).toMatchObject({ to: refOf.get(version.v2) });
      // #2005: the preview's wiped copy is still marked a copy, so nothing reads it as primary.
      const v1stub = env.PC_V1_SCOPE.get(env.PC_V1_SCOPE.idFromName(p.scopeId)) as unknown as { isCopy(): Promise<boolean> };
      expect(await v1stub.isCopy()).toBe(true);
      // Not reaped: a rollback carries into that DO again and serves from it, and then v2's copy goes.
      expect((await bindTo(p.scopeId, 'v1')).status).toBe(200);
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v1), bodies: ['from prod', 'gone data'] });
      expect(await tombstoneIn('v1', p.scopeId)).toBeNull();
      expect(bodiesIn(await hostFor('v2').exportScopeLocal(p.scopeId))).toEqual([]);
      expect(await tombstoneIn('v2', p.scopeId)).not.toBeNull();
    });

    // 25d A: the world-build marker is the scope's data, not its store's bookkeeping, so a push carries
    // an open one to the next script, where the door reads it before seating; one seating opens it.
    it('an open world build is carried by a push, opened once, and closed only by the build that opened it', async () => {
      const p = await fresh('world-build', 'seeded data');
      const at = '2026-12-23T20:00:00.000Z';
      expect(await hostFor('v1').worldBuildOpenedAtLocal(p.scopeId)).toBeNull();
      expect(await hostFor('v1').openWorldBuildLocal(p.scopeId, at)).toBe(true);
      expect(await hostFor('v1').openWorldBuildLocal(p.scopeId, '2026-12-23T20:00:01.000Z')).toBe(false);
      expect((await push('world-build', 'v2')).status).toBe(200);
      expect(await hostFor('v2').worldBuildOpenedAtLocal(p.scopeId)).toBe(at);
      expect(await hostFor('v2').closeWorldBuildLocal(p.scopeId, '2026-12-23T20:00:01.000Z')).toBe(false);
      expect(await hostFor('v2').closeWorldBuildLocal(p.scopeId, at)).toBe(true);
      expect(await hostFor('v2').worldBuildOpenedAtLocal(p.scopeId)).toBeNull();
    });

    // Codex #2008 r10: the directory's classification, not only the store's own marker, decides
    // that a carry's source is a copy — so one made before the marker leaves the carry marked,
    // whether the wipe tombstones it or keeps it. And marking is bookkeeping, not a data write: a
    // backfill that marks the source between the export and the wipe does not keep the copy.
    describe('copy marking across a carry (#2005 × #1722)', () => {
      type CopyStub = {
        isCopy(): Promise<boolean>;
        markCopy(): Promise<boolean>;
        testForgetCopyOrigin(): Promise<void>;
        testBookkeepingWrite(query: string, ...bindings: unknown[]): Promise<void>;
      };
      const v1stub = (sid: ScopeId) => env.PC_V1_SCOPE.get(env.PC_V1_SCOPE.idFromName(sid)) as unknown as CopyStub;
      /** A preview whose v1 copy predates the marker: no origin row, and no write revision moved. */
      const legacy = async (tag: string) => {
        const p = await fresh(tag, 'legacy data');
        await v1stub(p.scopeId).testForgetCopyOrigin();
        expect(await v1stub(p.scopeId).isCopy()).toBe(false);
        return p;
      };
      /** A push v1 → v2 held after its re-check of v1 (so after its export and restore, right before
       *  its bind), while `between` runs on v1. Answers the push. */
      const pushAround = async (tag: string, sid: ScopeId, between: () => Promise<void>) => {
        const held = holdFirst((ref, s) => ref === refOf.get(version.v1) && s === sid);
        hooks.markerRead = held.hook;
        const pushed = push(tag, 'v2');
        await held.reached;
        await between();
        held.release();
        const res = await pushed;
        delete hooks.markerRead;
        return res;
      };

      it('a copy made before the marker is marked by the carry that wipes it', async () => {
        const p = await legacy('legacy-wipe');
        expect((await push('legacy-wipe', 'v2')).status).toBe(200);
        expect(await tombstoneIn('v1', p.scopeId)).not.toBeNull();
        expect(await v1stub(p.scopeId).isCopy()).toBe(true);
      });

      it('and by the carry that keeps it for a late write', async () => {
        const p = await legacy('legacy-kept');
        const res = await pushAround('legacy-kept', p.scopeId, async () => {
          await writeOn('v1', p.scopeId, 'n-late', 'written after the export');
        });
        expect(res.status).toBe(200);
        expect(await hostFor('v1').keptCopyLocal(p.scopeId)).not.toBeNull();
        expect(bodiesIn(await hostFor('v1').exportScopeLocal(p.scopeId))).toEqual(['legacy data', 'written after the export']);
        expect(await v1stub(p.scopeId).isCopy()).toBe(true);
      });

      it('a backfill that marks the source between the export and the wipe does not keep it', async () => {
        const p = await legacy('backfill-mark');
        const res = await pushAround('backfill-mark', p.scopeId, async () => {
          expect(await v1stub(p.scopeId).markCopy()).toBe(true);
        });
        expect(res.status).toBe(200);
        expect(await hostFor('v1').keptCopyLocal(p.scopeId)).toBeNull();
        expect(await tombstoneIn('v1', p.scopeId)).not.toBeNull();
        expect(await v1stub(p.scopeId).isCopy()).toBe(true);
        expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: ['legacy data'] });
      });

      it('while a data write in the same window still keeps it', async () => {
        const p = await legacy('backfill-and-write');
        const res = await pushAround('backfill-and-write', p.scopeId, async () => {
          expect(await v1stub(p.scopeId).markCopy()).toBe(true);
          await writeOn('v1', p.scopeId, 'n-late', 'written after the export');
        });
        expect(res.status).toBe(200);
        expect(await hostFor('v1').keptCopyLocal(p.scopeId)).not.toBeNull();
        expect(await tombstoneIn('v1', p.scopeId)).toBeNull();
        expect(bodiesIn(await hostFor('v1').exportScopeLocal(p.scopeId))).toEqual(['legacy data', 'written after the export']);
        expect(await v1stub(p.scopeId).isCopy()).toBe(true);
      });

      it('the bookkeeping path refuses a data write, and a clear of the marker, which would otherwise move no revision', async () => {
        const p = await legacy('bookkeeping-refuses');
        expect(await v1stub(p.scopeId).markCopy()).toBe(true);
        const before = await hostFor('v1').loadMarkerLocal(p.scopeId);
        await expect(() =>
          v1stub(p.scopeId).testBookkeepingWrite('INSERT INTO pv_notes (id, body) VALUES (?, ?)', 'n-unrevised', 'unrevised'),
        ).rejects.toThrow(/takes only the copy-marker insert/);
        await expect(() => v1stub(p.scopeId).testBookkeepingWrite('DELETE FROM _substrat_copy_origin WHERE id = 1')).rejects.toThrow(
          /takes only the copy-marker insert/,
        );
        expect(bodiesIn(await hostFor('v1').exportScopeLocal(p.scopeId))).toEqual(['legacy data']);
        expect(await v1stub(p.scopeId).isCopy()).toBe(true);
        expect(await hostFor('v1').loadMarkerLocal(p.scopeId)).toEqual(before);
      });

      // Codex #2008 r11–r12: clearing a primary's mistaken marker loosens the store (its executors
      // may run), so it is a write, and the clear is the fresher decision. Whichever side of the
      // bind's re-check of the source it lands on, the store the scope runs on ends up unmarked and
      // its executors run: no staff action is needed to finish what the clear started.
      describe("a staff clear of a primary's mistaken marker during a carry", () => {
        /** A primary install on v1 with a mistaken marker: its own tenant, routed by its version. */
        const mistaken = async () => {
          // Its own tenant: a second install in the owner's would make every later preview push
          // ambiguous about which install it forks.
          const t2 = tenantId.parse(ulid());
          await dir.admin.createTenant(staff, { id: t2, slug: `carry-${t2.toLowerCase()}`, name: 'Clear Co' });
          const install = scopeId.parse(ulid());
          await dir.provisionScope(staff, { tenantId: t2, scopeId: install, vertical: slug });
          await dir.admin.activateScope(staff, t2, install);
          await dir.admin.bindScopeVersion(staff, t2, install, version.v1);
          // Routed by its bound version, so the bind below carries rather than re-pointing a pin.
          // (An install made after an earlier test promoted prod is born on the serving script; the
          // per-version route is the backout `setScopeServingRef(null)` documents.)
          await dir.admin.setScopeServingRef(staff, t2, install, null);
          const rec = await dir.admin.getScopeRecord(staff, t2, install);
          expect([rec?.servingRef ?? null, rec?.verticalVersionId]).toEqual([null, version.v1]);
          await hostFor('v1').restoreScopeLocal(install, notes('install data'));
          // The mistake staff will repair: a marker with no events mark on a primary's store.
          await v1stub(install).testForgetCopyOrigin();
          expect(await v1stub(install).markCopy()).toBe(true);
          return { t2, install };
        };
        const bindV2 = (t2: TenantId, install: ScopeId) =>
          api.request(`/tenants/${t2}/scopes/${install}/version`, {
            method: 'POST', headers: auth, body: JSON.stringify({ versionId: version.v2 }),
          });
        const clear = async (t2: TenantId, install: ScopeId) => {
          const res = await api.request(`/tenants/${t2}/scopes/${install}/clear-copy-mark`, { method: 'POST', headers: auth });
          expect(res.status).toBe(200);
          expect(await res.json()).toEqual({ cleared: true });
        };
        const v2stub = (sid: ScopeId) => env.PC_V2_SCOPE.get(env.PC_V2_SCOPE.idFromName(sid)) as unknown as CopyStub;
        /** Whether v2's store runs an executor, as a CP-LESS host decides it: by its own marker. */
        const runsExecutorsOnV2 = async (t2: TenantId, install: ScopeId): Promise<boolean> => {
          const cpless = new CloudflareScopeHost({ scope: env.PC_V2_SCOPE });
          const ran: string[] = [];
          cpless.registerExecutor('clear-effector', 'pv.noted', async (_admin, event) => {
            ran.push(event.id);
          });
          const eventId = await writeOn('v2', install, `n-${ulid()}`, 'after the race', t2);
          const report = await cpless.drainDue(t2, install);
          expect(report.attempted).toBeGreaterThan(0);
          return ran.includes(eventId) && !report.inert;
        };
        const keptFailures = async (install: ScopeId) =>
          (await dir.admin.listOpsFailures(staff, { scopeId: install })).filter((f) => f.stage === 'source-copy-kept');

        it('before the re-check: the bind carries a fresh export, so the store it binds is unmarked', async () => {
          const { t2, install } = await mistaken();
          const held = holdFirst((ref, s) => ref === refOf.get(version.v2) && s === install);
          hooks.marker = held.hook; // after the export, before the restore and the re-check
          const bound = bindV2(t2, install);
          await held.reached;
          await clear(t2, install);
          held.release();
          expect((await bound).status).toBe(200);
          expect(await v2stub(install).isCopy()).toBe(false);
          expect(await runsExecutorsOnV2(t2, install)).toBe(true);
          // The source went the ordinary way: wiped, and nothing kept or recorded.
          expect(await tombstoneIn('v1', install)).not.toBeNull();
          expect(await hostFor('v1').keptCopyLocal(install)).toBeNull();
          expect(await keptFailures(install)).toEqual([]);
          expect(bodiesIn(await hostFor('v2').exportScopeLocal(install))).toContain('install data');
        });

        it('after the re-check: the carry brings the clear to the store it bound, then discards the source', async () => {
          const { t2, install } = await mistaken();
          const held = holdFirst((ref, s) => ref === refOf.get(version.v1) && s === install);
          hooks.markerRead = held.hook; // the re-check of the source, read; the bind is next
          const bound = bindV2(t2, install);
          await held.reached;
          await clear(t2, install);
          held.release();
          expect((await bound).status).toBe(200);
          expect(await v2stub(install).isCopy()).toBe(false);
          expect(await runsExecutorsOnV2(t2, install)).toBe(true);
          // The source held nothing but the clear, which now lives where the scope runs: discarded.
          expect(await tombstoneIn('v1', install)).not.toBeNull();
          expect(await hostFor('v1').keptCopyLocal(install)).toBeNull();
          expect(await keptFailures(install)).toEqual([]);
        });

        // Codex #2008 r13: the clear brought forward is this carry's, so it is fenced on this
        // carry's load of v2. A governed restore that replaced v2 since brings a GENUINE copy
        // marker (a copy of another scope), which must survive, inert, and v1 stays kept.
        /** A governed restore into `install`'s v2 store of ANOTHER scope's data, empty outbox, that
         *  marks it a copy. Since #2009 a load of another scope's data classifies nothing by itself,
         *  so the restore carries the classification, as a restore onto a copy does. */
        const foreignRestoreIntoV2 = async (install: ScopeId) => {
          const other = scopeId.parse(ulid());
          await hostFor('v2').restoreScopeLocal(other, notes('foreign data'));
          await hostFor('v2').restoreScopeLocal(install, await hostFor('v2').exportScopeLocal(other), {
            sourceScopeId: other,
            markCopy: { kind: 'preview', forkedFrom: other },
          });
          expect(await v2stub(install).isCopy()).toBe(true);
        };
        const clearedThenReplaced = async (land: (t2: TenantId, install: ScopeId) => void) => {
          const { t2, install } = await mistaken();
          land(t2, install);
          const held = holdFirst((ref, s) => ref === refOf.get(version.v1) && s === install);
          const landing = hooks.markerRead; // a `land` that hooks the same read runs beside the hold
          hooks.markerRead = async (ref, s, tables) => {
            await held.hook(ref, s, tables); // the re-check of the source; the clear lands after it
            await landing?.(ref, s, tables);
          };
          const bound = bindV2(t2, install);
          await held.reached;
          await clear(t2, install);
          held.release();
          expect((await bound).status).toBe(200);
          // The foreign copy keeps its genuine marker, and its executors stay inert.
          expect(await v2stub(install).isCopy()).toBe(true);
          expect(bodiesIn(await hostFor('v2').exportScopeLocal(install))).toContain('foreign data');
          expect(await runsExecutorsOnV2(t2, install)).toBe(false);
          // v1 still holds the clear and the data, kept and recorded, for staff.
          expect(await hostFor('v1').keptCopyLocal(install)).toMatchObject({ clearedOnly: expect.anything() });
          expect(await tombstoneIn('v1', install)).toBeNull();
          expect(bodiesIn(await hostFor('v1').exportScopeLocal(install))).toEqual(['install data']);
          expect(await keptFailures(install)).toHaveLength(1);
        };

        it('a governed restore that replaced v2 before the platform reads it: the foreign copy stays marked, v1 stays kept', async () => {
          await clearedThenReplaced((_t2, install) => {
            // As the platform turns to bring the clear forward: it reads v1's kept marker first.
            let done = false;
            hooks.kept = async (ref, s) => {
              if (done || ref !== refOf.get(version.v1) || s !== install) return;
              done = true;
              await foreignRestoreIntoV2(install);
            };
          });
        });

        it("a governed restore between the platform's read of v2 and its clear: refused in the clear's own transaction", async () => {
          await clearedThenReplaced((t2, install) => {
            // Right after the platform's read of v2's marker once the bind has landed, so only the
            // stamp compared inside the clear can tell (the read itself saw this carry's load).
            let done = false;
            hooks.markerRead = async (ref, s) => {
              if (done || ref !== refOf.get(version.v2) || s !== install) return;
              if ((await dir.admin.getScopeRecord(staff, t2, install))?.verticalVersionId !== version.v2) return;
              done = true;
              await foreignRestoreIntoV2(install);
            };
          });
        });

        it('a data write as well as the clear after the re-check: the source is kept with the write, and recorded', async () => {
          const { t2, install } = await mistaken();
          const held = holdFirst((ref, s) => ref === refOf.get(version.v1) && s === install);
          hooks.markerRead = held.hook;
          const bound = bindV2(t2, install);
          await held.reached;
          await writeOn('v1', install, 'n-late', 'written after the re-check');
          await clear(t2, install);
          held.release();
          expect((await bound).status).toBe(200);
          // Not clear-only: the write is the only copy of itself, so nothing is discarded or moved.
          const kept = await hostFor('v1').keptCopyLocal(install);
          expect(kept).not.toBeNull();
          expect(kept?.clearedOnly).toBeUndefined();
          expect(await tombstoneIn('v1', install)).toBeNull();
          expect(bodiesIn(await hostFor('v1').exportScopeLocal(install))).toEqual(['install data', 'written after the re-check']);
          expect(await v1stub(install).isCopy()).toBe(false);
          expect(await keptFailures(install)).toHaveLength(1);
        });
      });
    });

    it('of two pushes that read the same binding, the second bind is refused and its copy is wiped', async () => {
      const p = await fresh('race', 'race data');
      // B has exported v1's intact copy and is about to restore it into v3 when A lands whole.
      const held = holdFirst((ref, sid) => ref === refOf.get(version.v3) && sid === p.scopeId);
      hooks.restore = held.hook;
      const b = push('race', 'v3');
      await held.reached;
      expect((await push('race', 'v2')).status).toBe(200);
      held.release();
      const refused = await b;
      expect(refused.status).toBe(412);
      // A's bind stands, serving v1's data from v2; B's restored copy did not survive the refusal.
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: ['race data'] });
      expect(bodiesIn(await hostFor('v3').exportScopeLocal(p.scopeId))).toEqual([]);
      expect(await tombstoneIn('v3', p.scopeId)).not.toBeNull();
      expect(await tombstoneIn('v1', p.scopeId)).not.toBeNull();
    });

    it("an export that reaches a copy another push already wiped is refused before it restores anything", async () => {
      const p = await fresh('late', 'late data');
      // B is held before its export; A lands whole and wipes v1; then B exports the wiped store.
      const held = holdFirst((ref, sid) => ref === refOf.get(version.v1) && sid === p.scopeId);
      hooks.export = held.hook;
      const b = push('late', 'v3');
      await held.reached;
      expect((await push('late', 'v2')).status).toBe(200);
      held.release();
      const refused = await b;
      expect(refused.status).toBe(412);
      expect(refused.body.error).toMatch(/re-pointed while its data was being copied/);
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: ['late data'] });
      // Nothing reached v3: no copy, and no tombstone either.
      expect(bodiesIn(await hostFor('v3').exportScopeLocal(p.scopeId))).toEqual([]);
      expect(await tombstoneIn('v3', p.scopeId)).toBeNull();
    });

    it('a carry refuses to copy a wiped store, even when the binding names it again', async () => {
      const p = await fresh('aba', 'aba data');
      expect((await push('aba', 'v2')).status).toBe(200);
      // A pointer-only bind back to v1 (no carry), so the binding names the wiped copy again.
      await dir.admin.bindScopeVersion(staff, t, p.scopeId, version.v1);
      const refused = await push('aba', 'v3');
      expect(refused.status).toBe(412);
      expect(refused.body.error).toMatch(/already carried to another script and wiped/);
      // Nothing was bound and nothing reached v3; v2's copy, the data, is still there.
      expect((await dir.admin.getScopeRecord(staff, t, p.scopeId))?.verticalVersionId).toBe(version.v1);
      expect(bodiesIn(await hostFor('v3').exportScopeLocal(p.scopeId))).toEqual([]);
      expect(bodiesIn(await hostFor('v2').exportScopeLocal(p.scopeId))).toEqual(['aba data']);
    });

    it('a retried push of the same version never wipes the store the preview serves', async () => {
      const p = await fresh('retry', 'retry data');
      // Two runs of the same job, both carrying v1 → v2. On a v2 built before #1722 the second
      // restores into v2 after the first has bound it (no write lands in between: the window the
      // binding re-read leaves there), and its bind is refused. The copy it would discard is the
      // winner's live store, so it is kept. A fenced v2 refuses the restore itself (above).
      unfenced.add(refOf.get(version.v2)!);
      const held = holdFirst((ref, sid) => ref === refOf.get(version.v2) && sid === p.scopeId);
      hooks.restore = held.hook;
      const second = push('retry', 'v2');
      await held.reached;
      expect((await push('retry', 'v2')).status).toBe(200);
      held.release();
      expect((await second).status).toBe(412);
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: ['retry data'] });
      expect(await tombstoneIn('v2', p.scopeId)).toBeNull();
    });

    it("a rollback that restores into the old script while the push's wipe is in flight keeps its data (fenced)", async () => {
      const p = await fresh('rb', 'rb data');
      // A has bound v2 and its wipe of v1 is on the wire when R (a bind back to v1) carries v2
      // into v1, binds, and wipes v2. A's wipe then arrives: v1 was loaded since A read it.
      const held = holdFirst((ref, sid) => ref === refOf.get(version.v1) && sid === p.scopeId);
      hooks.wipe = held.hook;
      const a = bindTo(p.scopeId, 'v2');
      await held.reached;
      await markRunsOut(p.scopeId);
      expect((await bindTo(p.scopeId, 'v1')).status).toBe(200);
      held.release();
      expect((await a).status).toBe(200);
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v1), bodies: ['rb data'] });
      expect(await tombstoneIn('v1', p.scopeId)).toBeNull();
      expect(await tombstoneIn('v2', p.scopeId)).not.toBeNull();
      // A's refused wipe hit the live store again, which is not a kept copy to recover: the marker
      // its protection set while R had not yet bound comes off once A reads the route there.
      const failures = await dir.admin.listOpsFailures(staff, { scopeId: p.scopeId });
      expect(failures.filter((f) => f.stage === 'source-copy-kept')).toEqual([]);
      expect(await hostFor('v1').keptCopyLocal(p.scopeId)).toBeNull();
    });

    // The same race, and the call that takes the mark off fails: a marked copy runs no schedules, so staff are told.
    it.each([
      ['does not answer', 500, () => Promise.reject(new Error('no answer'))],
      // As a wipe that is refused writes on the mark: each with a time of its own.
      ['is refused each time, since another wipe wrote on it', 409, (sid: ScopeId) =>
        hostFor('v1').wipeCarriedLocal(sid, 'not-the-stamp', { to: refOf.get(version.v2)!, at: ulid() }, { protectIfChanged: true }).then(() => undefined)],
    ] as const)('when taking the mark off the live copy %s, staff get one row that says what to send', async (_how, status, onRelease) => {
      const p = await fresh(`rb-marked-${status}`, 'rb data');
      const held = holdFirst((ref, sid) => ref === refOf.get(version.v1) && sid === p.scopeId);
      hooks.wipe = held.hook;
      const a = bindTo(p.scopeId, 'v2');
      await held.reached;
      await markRunsOut(p.scopeId);
      expect((await bindTo(p.scopeId, 'v1')).status).toBe(200);
      hooks.release = async (_ref, sid) => { if (sid === p.scopeId) await onRelease(sid); };
      held.release();
      expect((await a).status).toBe(200);
      hooks.release = undefined;
      expect(await hostFor('v1').keptCopyLocal(p.scopeId)).not.toBeNull();
      const rows = await dir.admin.listOpsFailures(staff, { scopeId: p.scopeId });
      expect(rows.map((f) => [f.stage, f.status])).toEqual([['live-copy-marked', status]]);
      // What the row says to send is what the route takes.
      const [, path, body] = /POST (\S+) with (\{.*\})$/.exec(rows[0]!.message)!;
      expect(path).toBe(`/tenants/${t}/scopes/${p.scopeId}/kept-copy/resolve`);
      expect((await resolve(p.scopeId, JSON.parse(body!) as Parameters<typeof resolve>[1])).status).toBe(200);
      expect(await hostFor('v1').keptCopyLocal(p.scopeId)).toBeNull();
    });

    // The scheduled clean-up's wipe has the same race where it is under way for longer than the mark it is sent under: it read
    // the route at v2, and the scope goes back to v1.
    /** A scope whose copy in v1 is left for the clean-up, and a pass that has read the route and stands before its wipe, its mark run out or not. */
    const passBeforeItsWipe = async (tag: string, mark: 'run out' | 'standing' = 'run out') => {
      const p = await fresh(tag, 'rb data');
      const v1 = refOf.get(version.v1)!;
      const onV1 = (ref: string, sid: ScopeId) => ref === v1 && sid === p.scopeId;
      hooks.wipe = async (ref, sid) => { if (onV1(ref, sid)) throw new Error('no answer'); };
      expect((await bindTo(p.scopeId, 'v2')).status).toBe(200);
      await markRunsOut(p.scopeId);
      const held = holdFirst(onV1);
      hooks.wipe = held.hook;
      const pass = retryScopeScriptCopies({ admin: dir.admin, actor: staff, resolveRef: async (ref) => clientFor(ref) });
      await held.reached;
      if (mark === 'run out') await markRunsOut(p.scopeId);
      const landed = async () => { held.release(); await pass; };
      const seen = async () => ({
        marked: (await hostFor('v1').keptCopyLocal(p.scopeId)) !== null,
        held: await heldIn(env.PC_V1_SCOPE, p.scopeId),
        left: (await dir.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: p.scopeId })).filter((c) => c.scriptRef === v1 && c.state !== 'done').map((c) => c.state),
        rows: (await dir.admin.listOpsFailures(staff, { scopeId: p.scopeId })).map((f) => f.stage).filter((s) => s !== 'source-copy'),
        released: (await dir.admin.auditLog(staff, { tenantId: t, scopeId: p.scopeId, action: 'resolveKeptCopy' })).length,
      });
      return { ...p, onV1, landed, seen };
    };
    it('a rollback while the wipe of a push is under way is refused, and made once that is over', async () => {
      const p = await fresh('push-wiping', 'rb data');
      const held = holdFirst((ref, sid) => ref === refOf.get(version.v1) && sid === p.scopeId);
      hooks.wipe = held.hook;
      const pushing = bindTo(p.scopeId, 'v2');
      await held.reached;
      expect((await bindTo(p.scopeId, 'v1')).status).toBe(409);
      held.release();
      expect((await pushing).status).toBe(200);
      expect(bodiesIn(await hostFor('v1').exportScopeLocal(p.scopeId))).toEqual([]);
      expect((await bindTo(p.scopeId, 'v1')).status).toBe(200);
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v1), bodies: ['rb data'] });
    });
    it('a rollback while the wipe of a clean-up is under way is refused, and made once that is over', async () => {
      const p = await passBeforeItsWipe('pass-marked-out', 'standing');
      // Nor does another pass over the same entry end the mark of this one, or wipe beside it.
      await retryScopeScriptCopies({ admin: dir.admin, actor: staff, resolveRef: async (ref) => clientFor(ref) }, 100, t, undefined, p.scopeId);
      expect(bodiesIn(await hostFor('v1').exportScopeLocal(p.scopeId))).toEqual(['rb data']);
      expect((await bindTo(p.scopeId, 'v1')).status).toBe(409);
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: ['rb data'] });
      await p.landed();
      expect((await bindTo(p.scopeId, 'v1')).status).toBe(200);
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v1), bodies: ['rb data'] });
    });
    it('a clean-up whose wipe lands after a rollback is bound leaves no mark on the live copy', async () => {
      const p = await passBeforeItsWipe('pass-after');
      expect((await bindTo(p.scopeId, 'v1')).status).toBe(200);
      // The live copy takes a write at every step from the reading of the mark on: none of them refuses the release.
      const written: string[] = [];
      const write = async (ref: string, sid: ScopeId) => {
        if (!p.onV1(ref, sid)) return;
        written.push(`late ${written.length}`);
        await writeOn('v1', sid, `n-late-${written.length}`, written.at(-1)!);
      };
      let sent = 0;
      hooks.wiped = async (ref, sid) => {
        if (!p.onV1(ref, sid)) return;
        Object.assign(hooks, { kept: write, marker: write, markerRead: write, release: async (r: string, s: ScopeId) => { sent += 1; await write(r, s); } });
      };
      try {
        await p.landed();
      } finally {
        for (const at of ['wiped', 'kept', 'marker', 'markerRead', 'release'] as const) delete hooks[at];
      }
      expect([sent, written.length]).toEqual([1, 4]);
      expect(await p.seen()).toEqual({ marked: false, held: false, left: [], rows: [], released: 1 });
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v1), bodies: ['rb data', ...written] });
    });
    it('a clean-up whose wipe lands between the load and the bind of a rollback leaves none either', async () => {
      const p = await passBeforeItsWipe('pass-between');
      let fired = false;
      hooks.restored = async (ref, sid) => { if (!fired && p.onV1(ref, sid)) { fired = true; await p.landed(); expect(await p.seen()).toMatchObject({ marked: true, held: true, left: expect.arrayContaining(['kept']) }); } };
      try {
        expect((await bindTo(p.scopeId, 'v1')).status).toBe(200);
      } finally {
        delete hooks.restored;
      }
      // The pass told staff of a kept copy, which it was by then.
      expect(await p.seen()).toEqual({ marked: false, held: false, left: [], rows: ['source-copy-kept'], released: 1 });
    });
    it('a clean-up that cannot take the mark off the live copy tells staff so, and not of a kept copy', async () => {
      const p = await passBeforeItsWipe('pass-marked');
      expect((await bindTo(p.scopeId, 'v1')).status).toBe(200);
      hooks.release = async () => { throw new Error('no answer'); };
      try {
        await p.landed();
      } finally {
        delete hooks.release;
      }
      expect(await p.seen()).toEqual({ marked: true, held: true, left: ['kept'], rows: ['live-copy-marked'], released: 0 });
    });

    /** As above, but the wipe arrives after the scope is back on v1 and its answer is lost: only the entry is left to say so. */
    const lateWipeUnanswered = async (tag: string) => {
      const p = await passBeforeItsWipe(tag);
      expect((await bindTo(p.scopeId, 'v1')).status).toBe(200);
      hooks.wiped = async (ref, sid) => { if (p.onV1(ref, sid)) throw new Error('the answer was lost'); };
      try {
        await p.landed();
      } finally {
        delete hooks.wiped;
      }
      expect(await p.seen()).toEqual({ marked: true, held: true, left: ['eligible'], rows: [], released: 0 });
      return { ...p, pass: () => retryScopeScriptCopies({ admin: dir.admin, actor: staff, resolveRef: async (ref) => clientFor(ref) }, 100, t, undefined, p.scopeId) };
    };
    it('a late wipe whose answer was lost marks the live copy, and the next pass takes the mark off', async () => {
      const p = await lateWipeUnanswered('late-lost');
      // Another late wipe writes on the mark as the release is sent. The scope still runs here: read again, and released.
      let sent = 0;
      hooks.release = async (_ref, sid) => {
        if (++sent === 1) await hostFor('v1').wipeCarriedLocal(sid, 'not-the-stamp', { to: refOf.get(version.v2)!, at: 'another' }, { protectIfChanged: true });
      };
      try {
        await p.pass();
      } finally {
        delete hooks.release;
      }
      expect(sent).toBe(2);
      // The entry stays while another such wipe can be under way.
      expect(await p.seen()).toEqual({ marked: false, held: false, left: ['eligible'], rows: [], released: 1 });
    });
    it('a mark such a wipe left that cannot be taken off is told to staff once, not by every pass', async () => {
      const p = await lateWipeUnanswered('late-lost-stuck');
      hooks.release = async () => { throw new Error('no answer'); };
      try {
        await p.pass();
        await p.pass();
      } finally {
        delete hooks.release;
      }
      expect(await p.seen()).toEqual({ marked: true, held: true, left: ['kept'], rows: ['live-copy-marked'], released: 0 });
    });
    /** A copy in v1 left for the clean-up, the scope back on v1 by `back`, and a pass at a chosen time. */
    const backInUse = async (tag: string, back: (sid: ScopeId) => Promise<unknown>) => {
      const p = await fresh(tag, 'rb data');
      const v1 = refOf.get(version.v1)!;
      const onV1 = (ref: string, sid: ScopeId) => ref === v1 && sid === p.scopeId;
      hooks.wipe = async (ref, sid) => { if (onV1(ref, sid)) throw new Error('no answer'); };
      expect((await bindTo(p.scopeId, 'v2')).status).toBe(200);
      delete hooks.wipe;
      await markRunsOut(p.scopeId);
      await back(p.scopeId);
      let asked = 0;
      hooks.kept = async (ref, sid) => { if (onV1(ref, sid)) asked += 1; };
      const entries = () => dir.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: p.scopeId });
      const passAt = async (now: number) => {
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
        try {
          await retryScopeScriptCopies({ admin: dir.admin, actor: staff, resolveRef: async (ref) => clientFor(ref) }, 100, t, undefined, p.scopeId);
        } finally {
          clock.mockRestore();
        }
        return { asked, left: (await entries()).filter((c) => c.scriptRef === v1 && c.state !== 'done').map((c) => c.state) };
      };
      return { scopeId: p.scopeId, over: Math.max(...(await entries()).map((c) => Date.parse(c.leaseUntil!))) + SCOPE_COPY_LEASE_MS, passAt };
    };
    it('the entry of a copy back in use is settled once no wipe can be under way, and its store is not asked again', async () => {
      const { over, passAt } = await backInUse('back-in-use', async (sid) => expect((await bindTo(sid, 'v1')).status).toBe(200));
      expect(await passAt(over - 1)).toEqual({ asked: 1, left: ['eligible'] });
      expect(await passAt(over)).toEqual({ asked: 2, left: [] });
      expect(await passAt(over)).toEqual({ asked: 2, left: [] });
    });
    it('a later move that ran out of its lease with the scope still there does not keep the entry open', async () => {
      const { scopeId, over, passAt } = await backInUse('back-then-crash', async (sid) => expect((await bindTo(sid, 'v1')).status).toBe(200));
      const held = holdFirst((ref, sid) => ref === refOf.get(version.v1) && sid === scopeId);
      hooks.markerRead = held.hook;
      const moving = bindTo(scopeId, 'v3');
      await held.reached;
      expect(await passAt(over)).toMatchObject({ left: ['eligible', 'pending'] });
      expect((await settleExpiredScopeScriptCopies({ admin: dir.admin, actor: staff, resolveRef: async (ref) => clientFor(ref) },
        { now: new Date(Date.now() + SCOPE_COPY_LEASE_MS + 1_000), tenantId: t, scopeId })).failed).toBe(0);
      held.release();
      expect((await moving).status).toBe(412);
      delete hooks.markerRead;
      expect((await passAt(over - 1)).left).toEqual(['eligible']);
      expect((await passAt(over)).left).toEqual([]);
    });
    it('a scope back on a script by a route change no move recorded keeps the entry, however old the leases are', async () => {
      const { over, passAt } = await backInUse('back-unrecorded', (sid) => dir.admin.setScopeServingRef(staff, t, sid, refOf.get(version.v1)!));
      expect(await passAt(over + 365 * 86_400_000)).toEqual({ asked: 1, left: ['eligible'] });
    });

    it('on a script that cannot fence the wipe, a rollback that lands first keeps the old script', async () => {
      const p = await fresh('rb-first', 'first data');
      unfenced.add(refOf.get(version.v1)!);
      // A has bound v2 and stops right before it reads the route again to wipe v1; R binds the
      // scope back to v1 meanwhile. A then finds the scope routing to v1 and leaves it.
      const read = dir.admin.getScopeRecord.bind(dir.admin);
      const release = deferred();
      const reached = deferred();
      let reads = 0;
      const spy = vi.spyOn(dir.admin, 'getScopeRecord').mockImplementation(async (...args) => {
        // The first read of the scope after A's bind landed is A's cleanup reading the route.
        const record = await read(...args);
        if (args[2] === p.scopeId && reads === 0 && record?.verticalVersionId === version.v2) {
          reads += 1;
          reached.resolve();
          await release.promise;
          return read(...args);
        }
        return record;
      });
      try {
        const a = bindTo(p.scopeId, 'v2');
        await reached.promise;
        expect((await bindTo(p.scopeId, 'v1')).status).toBe(200);
        release.resolve();
        expect((await a).status).toBe(200);
      } finally {
        spy.mockRestore();
      }
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v1), bodies: ['first data'] });
      expect(await tombstoneIn('v1', p.scopeId)).toBeNull();
    });

    for (const inPages of [false, true]) it(inPages
      ? 'and when the source takes many pages, the re-carry reads it a page at a time (#2450)'
      : 'on a script that cannot fence the wipe, a rollback the wipe overtook carries its source again', async () => {
      // #2450: the source (v2) answers pages; v1, built before the fence, predates the stage too, so
      // it takes them merged (the version-skew fallback).
      const old = inPages ? Array.from({ length: 60 }, (_, i) => `old ${i} `.repeat(8)) : ['old data'];
      paged = inPages;
      try {
        await rollbackOvertaken(old);
      } finally {
        paged = false;
      }
    });
    /**
     * The tombstone a control plane that predates #3230 loads unconditionally into a pre-fence
     * script, landing in v1 right before the rollback R checks the store it bound to. This control
     * plane sends no such wipe (a script built before the fence is never wiped), but one still
     * running during a deploy's overlap can, and the rollback's check repairs it. `reached` tells
     * that R's check was the one it landed before.
     */
    const tombstoneBeforeCheck = (sid: ScopeId, then?: () => void) => {
      let reached = false;
      hooks.read = async (ref, s) => {
        if (reached || ref !== refOf.get(version.v1) || s !== sid || !(await boundTo(sid, 'v1'))) return;
        reached = true;
        await hostFor('v1').restoreScopeLocal(sid, carriedAwayDump({ to: refOf.get(version.v2)!, at: new Date().toISOString() }));
        then?.();
      };
      return () => reached;
    };
    /** Holds the push A (v1 → v2) as it promotes its source v1 for the wipe: bound, route read. */
    const holdAtSourcePromotion = (sid: ScopeId) => {
      const settle = dir.admin.settleScopeScriptCopy.bind(dir.admin);
      const reached = deferred();
      const release = deferred();
      let held = false;
      const spy = vi.spyOn(dir.admin, 'settleScopeScriptCopy').mockImplementation(async (...args) => {
        const [, , s, script, , state] = args;
        if (!held && s === sid && script === refOf.get(version.v1) && state === 'eligible') {
          held = true;
          reached.resolve();
          await release.promise;
        }
        return settle(...args);
      });
      return { reached: reached.promise, release: release.resolve, restore: () => spy.mockRestore() };
    };
    const rollbackOvertaken = async (old: string[]) => {
      const p = await fresh(`rb-old-${old.length}`, ...old);
      unfenced.add(refOf.get(version.v1)!);
      expect((await bindTo(p.scopeId, 'v2')).status).toBe(200);
      // A pre-fence source is not wiped (#3230): v1 still holds the data A carried away.
      expect(await tombstoneIn('v1', p.scopeId)).toBeNull();
      const checked = tombstoneBeforeCheck(p.scopeId);
      expect((await bindTo(p.scopeId, 'v1')).status).toBe(200);
      expect(checked()).toBe(true);
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v1), bodies: old });
      if (paged) {
        // R's carry and the re-carry each read v2 from its first page on, and neither read it whole.
        const fromV2 = reads.filter((r) => r.ref === refOf.get(version.v2) && r.sid === p.scopeId);
        expect(fromV2.filter((r) => r.page === null)).toHaveLength(2);
        expect(fromV2.length).toBeGreaterThan(20);
        expect(fromV2.filter((r) => r.page === 'whole')).toEqual([]);
      }
      expect(await tombstoneIn('v1', p.scopeId)).toBeNull();
      expect(await tombstoneIn('v2', p.scopeId)).not.toBeNull();
      // The re-carry is a copy move of its own (review r2). Three loads reached v1, each fenced for
      // its own move: the preview's creation, R's carry, and the re-carry. Each move is a v1
      // destination in the ledger, done.
      const loads = fencesSent.filter((r) => r.ref === refOf.get(version.v1) && r.sid === p.scopeId && !r.wipe && r.fence);
      expect(loads).toHaveLength(3);
      const moves = loads.map((r) => r.fence!.moveId);
      expect(new Set(moves).size).toBe(3);
      expect(Date.parse(loads[2]!.fence!.notAfter)).toBeGreaterThan(Date.now());
      const v1Destinations = (await dir.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: p.scopeId }))
        .filter((copy) => copy.scriptRef === refOf.get(version.v1) && copy.role === 'destination');
      for (const moveId of moves) {
        expect(v1Destinations.find((copy) => copy.moveId === moveId)?.state).toBe('done');
      }
    };

    it('#3230: the push a rollback overtook leaves its destination to the rollback, which still re-carries from it', async () => {
      const p = await fresh('rb-3230', 'kept by the rollback');
      unfenced.add(refOf.get(version.v1)!);
      // The issue's interleaving. A (v1 → v2) has bound and is held as it promotes v1 for its
      // wipe. R (v2 → v1) carries and binds; a tombstone lands in v1 just before R checks it (A's
      // own unconditional wipe, as a control plane before #3230 sent it), so R re-carries from v2,
      // and that export waits for A to finish. A meanwhile finds the route on v1 and, before this
      // fix, dropped its own copy in v2 under a fence R's read does not move: both copies gone.
      const held = holdAtSourcePromotion(p.scopeId);
      let v2Exports = 0;
      let aDone: Promise<unknown> = Promise.resolve();
      hooks.export = async (ref, sid) => {
        if (ref !== refOf.get(version.v2) || sid !== p.scopeId) return;
        if (++v2Exports === 2) await aDone; // R's re-carry
      };
      try {
        const a = bindTo(p.scopeId, 'v2');
        aDone = a.catch(() => undefined);
        await held.reached;
        const checked = tombstoneBeforeCheck(p.scopeId, held.release);
        expect((await bindTo(p.scopeId, 'v1')).status).toBe(200);
        expect(checked()).toBe(true);
        expect(v2Exports).toBe(2);
        expect((await a).status).toBe(200);
      } finally {
        held.restore();
      }
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v1), bodies: ['kept by the rollback'] });
    });

    it.each([['whole', false], ['a page at a time', true]] as const)('read %s: a carry repeated into a wiped live store is refused when another load reached that store since it was read', async (_how, pages) => {
      const old = pages ? pagesOf('carried') : ['carried'];
      const p = await fresh(`rb-reloaded-${pages ? 'paged' : 'whole'}`, ...old);
      paged = pages;
      expect((await bindTo(p.scopeId, 'v2')).status).toBe(200);
      const v1Ref = refOf.get(version.v1);
      const checked = tombstoneBeforeCheck(p.scopeId);
      // The rollback's own carry reads v2 once; the second read is the repeated carry's.
      let v2Exports = 0;
      hooks.export = async (ref, sid) => {
        if (ref !== refOf.get(version.v2) || sid !== p.scopeId || ++v2Exports !== 2) return;
        await hostFor('v1').restoreScopeLocal(sid, notes('loaded since'), { sourceScopeId: sid, exact: true, loadStamp: ulid() });
      };
      expect((await bindTo(p.scopeId, 'v1')).status).toBe(200);
      expect(checked()).toBe(true);
      expect(v2Exports).toBe(2);
      expect(await served(p.hostname)).toEqual({ ref: v1Ref, bodies: ['loaded since'] });
      // Nothing is lost on the other side either: the source keeps what the refused carry read.
      expect(bodiesIn(await hostFor('v2').exportScopeLocal(p.scopeId))).toEqual(old);
      expect(await stagedIn(hostFor('v1'), p.scopeId)).toEqual([]);
      paged = false;
    });

    it('a wiped live store another load reached before its marker was read is not carried into again', async () => {
      const p = await fresh('rb-reloaded-early', 'carried');
      expect((await bindTo(p.scopeId, 'v2')).status).toBe(200);
      const checked = tombstoneBeforeCheck(p.scopeId, () => {
        hooks.marker = async (ref, sid) => {
          if (ref !== refOf.get(version.v1) || sid !== p.scopeId) return;
          delete hooks.marker;
          await hostFor('v1').restoreScopeLocal(sid, notes('loaded since'), { sourceScopeId: sid, exact: true, loadStamp: ulid() });
        };
      });
      expect((await bindTo(p.scopeId, 'v1')).status).toBe(200);
      expect(checked()).toBe(true);
      expect(hooks.marker).toBeUndefined();
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v1), bodies: ['loaded since'] });
      expect(bodiesIn(await hostFor('v2').exportScopeLocal(p.scopeId))).toEqual(['carried']);
    });

    it('#3230: a push that read the route before a rollback bound never wipes the pre-fence store the rollback made live', async () => {
      const p = await fresh('rb-3230-late', 'late wipe data');
      unfenced.add(refOf.get(version.v1)!);
      // A (v1 → v2) has bound, read the route (v2) and found v2 clean, and is held as it promotes
      // v1 for its wipe. R (v2 → v1) carries, binds, finds v1 clean, and wipes its source v2 under
      // its fence. A then goes on with the route it read before R's bind. Before this fix it loaded
      // the tombstone into v1 unconditionally, and both copies were gone (the window #1722 left open).
      const held = holdAtSourcePromotion(p.scopeId);
      try {
        const a = bindTo(p.scopeId, 'v2');
        await held.reached;
        expect((await bindTo(p.scopeId, 'v1')).status).toBe(200);
        held.release();
        expect((await a).status).toBe(200);
      } finally {
        held.restore();
      }
      expect(await served(p.hostname)).toEqual({ ref: refOf.get(version.v1), bodies: ['late wipe data'] });
      expect(await tombstoneIn('v1', p.scopeId)).toBeNull();
      // No load of the tombstone ever reached the pre-fence script.
      expect(fencesSent.filter((r) => r.ref === refOf.get(version.v1) && r.sid === p.scopeId && r.wipe)).toEqual([]);
    });
  });

  describe('a confirmed adopt or rebind gives up its old copy (#1722)', () => {
    // The decided adopt/rebind policy: a confirmed move's old copy is eligible, and the sweep
    // wipes it under the carry's fence; a failed move keeps it. On real namespaces. Last in the
    // file: the installs it adds and the serving scripts it sets would change what every
    // preview push above forks from.
    let targetLineage: Promise<void> | undefined;
    const servingSetup = async () => {
      const stable = stableDeploymentRefFor(slug);
      if (!hostOf.has(stable)) hostOf.set(stable, hostFor('v3'));
      if (!(await dir.admin.verticalServing(staff, slug))) {
        await dir.admin.setVerticalServing(staff, slug, { ref: stable, versionId: version.v2, doClasses: [], migrationTag: 't1' });
      }
      const target = 'carry-dst';
      const targetServing = `${target}-serving`;
      targetLineage ??= (async () => {
        await dir.admin.registerVertical(staff, { slug: target, name: 'Carry Dst', source: 'cli', ownerTenant: t });
        const id = ulid();
        await dir.admin.publishVersion(staff, await heldVersion({
          id, verticalSlug: target, version: '1.0.0', manifestDigest: 'm-dst', permissionDigest: 'p', migrationDigest: 'g',
          deploymentRef: `${target}-${id.toLowerCase()}`,
          // #2339: the same migration set as the source lineage, so the crossing is not a migration change.
          // Its only class is the scope's own store, so a scope may move away from it again (`uncarried-state.ts`).
          manifestJson: JSON.stringify({
            doClasses: ['ScopeDO'],
            bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
          }),
        }));
        await dir.admin.setVerticalServing(staff, target, { ref: targetServing, versionId: id, doClasses: [], migrationTag: 't1' });
      })();
      await targetLineage;
      hostOf.set(targetServing, hostFor('v2'));
      return { stable, target, targetServing };
    };
    const legacyInstall = async () => {
      const sid = scopeId.parse(ulid());
      await dir.provisionScope(staff, { tenantId: t, scopeId: sid, vertical: slug });
      await dir.admin.activateScope(staff, t, sid);
      await dir.admin.bindScopeVersion(staff, t, sid, version.v1);
      await dir.admin.setScopeServingRef(staff, t, sid, null);
      await hostFor('v1').restoreScopeLocal(sid, notes('kept'));
      return sid;
    };
    const ledgerByRef = async (sid: ScopeId) =>
      Object.fromEntries((await dir.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid }))
        .map((copy) => [copy.scriptRef, copy.state]));
    /** Adopt `sid` onto its vertical's serving script, or rebind it onto `target`'s. */
    const moveScope = (move: 'adopt' | 'rebind', sid: ScopeId, target: string) => move === 'adopt'
      ? api.request(`/tenants/${t}/scopes/${sid}/adopt-serving`, { method: 'POST', headers: auth })
      : api.request(`/tenants/${t}/scopes/${sid}/rebind-vertical`, {
        method: 'POST', headers: auth, body: JSON.stringify({ vertical: target }),
      });
    it('an install still being set up is not moved without its data onto a script an earlier move loaded, and is with it', async () => {
      const { target, targetServing } = await servingSetup();
      const sid = scopeId.parse(ulid());
      await dir.provisionScope(staff, { tenantId: t, scopeId: sid, vertical: slug });
      await dir.admin.bindScopeVersion(staff, t, sid, version.v1);
      await dir.admin.setScopeServingRef(staff, t, sid, null);
      await hostFor('v1').restoreScopeLocal(sid, notes('kept'));
      const refused = vi.spyOn(dir.admin, 'bindScopeVersion').mockRejectedValueOnce(new ControlPlaneError(412, 'the bind was refused'));
      const first = await moveScope('rebind', sid, target);
      refused.mockRestore();
      expect(first.status, await first.clone().text()).toBe(412);
      const without = await api.request(`/tenants/${t}/scopes/${sid}/rebind-vertical`, { method: 'POST', headers: auth, body: JSON.stringify({ vertical: target, abandonData: true }) });
      expect([without.status, await without.text()]).toEqual([409, expect.stringContaining('took its data there')]);
      expect((await dir.admin.getScopeRecord(staff, t, sid))!.servingRef ?? null).toBeNull();
      const moved = await moveScope('rebind', sid, target);
      expect(moved.status, await moved.clone().text()).toBe(200);
      expect(bodiesIn(await hostOf.get(targetServing)!.exportScopeLocal(sid))).toEqual(['kept']);
    });
    it('what an install left without its data, and what its script was still sent after that, is not loaded over by a move back', async () => {
      const { stable, target, targetServing } = await servingSetup();
      const left = hostOf.get(stable)!;
      const sid = scopeId.parse(ulid());
      await dir.provisionScope(staff, { tenantId: t, scopeId: sid, vertical: slug });
      const serving = (await dir.admin.verticalServing(staff, slug))!;
      await dir.admin.bindScopeVersion(staff, t, sid, serving.versionId, { servingRef: serving.ref } as never);
      const setUp = () => left.provisionScopeLocal({ tenantId: t, scopeId: sid, owner: ulid() as never, roles: [] } as never);
      await setUp();
      const without = await api.request(`/tenants/${t}/scopes/${sid}/rebind-vertical`, { method: 'POST', headers: auth, body: JSON.stringify({ vertical: target, abandonData: true }) });
      expect(without.status, await without.clone().text()).toBe(200);
      // A set-up that was still under way lands in the script the install left.
      await setUp();
      const held = await left.loadMarkerLocal(sid);
      const back = await moveScope('rebind', sid, slug);
      expect([back.status, await back.text()]).toEqual([409, expect.stringContaining('left there when it was moved without its data')]);
      expect(await left.loadMarkerLocal(sid)).toEqual(held);
      // Staff let that copy go. The store takes no later set-up, and the move back goes through.
      const script = (await dir.admin.verticalServing(staff, slug))!.ref;
      const shown = (await (await api.request(`/tenants/${t}/scopes/${sid}/kept-copy?script=${script}`, { headers: auth })).json()) as { left: { marker: unknown } };
      const discarded = await api.request(`/tenants/${t}/scopes/${sid}/kept-copy/resolve`, {
        method: 'POST', headers: auth, body: JSON.stringify({ action: 'discard', script, acknowledge: { discard: true }, expect: shown.left.marker }),
      });
      expect(discarded.status, await discarded.clone().text()).toBe(200);
      const wiped = await left.loadMarkerLocal(sid);
      await expect(setUp()).rejects.toThrow('no longer the one served');
      expect(await left.loadMarkerLocal(sid)).toEqual(wiped);
      // The same discard is no way to the copy the move back brings, whenever it is sent: loaded and not bound yet, or served.
      const look = async () => (await (await api.request(`/tenants/${t}/scopes/${sid}/kept-copy?script=${script}`, { headers: auth })).json()) as { left: unknown; refusal: string };
      const discardNow = async () => {
        const { loadStamp, revision } = await left.loadMarkerLocal(sid) as { loadStamp: string; revision: string };
        const res = await api.request(`/tenants/${t}/scopes/${sid}/kept-copy/resolve`, {
          method: 'POST', headers: auth, body: JSON.stringify({ action: 'discard', script, acknowledge: { discard: true }, expect: { loadStamp, revision, signInRecords: null } }),
        });
        return [res.status, await res.text()];
      };
      const between: unknown[] = [];
      const bind = dir.admin.bindScopeVersion.bind(dir.admin);
      const binding = vi.spyOn(dir.admin, 'bindScopeVersion').mockImplementationOnce(async (...args) => {
        between.push((await left.loadMarkerLocal(sid))?.loadStamp !== wiped!.loadStamp, await look(), await discardNow());
        return bind(...args);
      });
      try {
        const again = await moveScope('rebind', sid, slug);
        expect(again.status, await again.clone().text()).toBe(200);
      } finally {
        binding.mockRestore();
      }
      expect(between).toEqual([
        true,
        expect.objectContaining({ left: null, refusal: expect.stringContaining('holds nothing of scope') }),
        [409, expect.stringContaining('is being moved or changed by the platform')],
      ]);
      const live = await left.loadMarkerLocal(sid);
      expect([await look(), await discardNow()]).toEqual([
        expect.objectContaining({ left: null, refusal: expect.stringContaining('is served from') }),
        [409, expect.stringContaining('is served from')],
      ]);
      // And one that was sent before the move back, and lands only now.
      for (const was of [held!, wiped!]) {
        expect(await left.wipeCarriedLocal(sid, was.loadStamp, { to: targetServing, at: new Date().toISOString() }, { expectRevision: was.revision })).toBe(false);
      }
      expect(await left.loadMarkerLocal(sid)).toEqual(live);
      await expect(left.refuseUnlessServed(sid)).resolves.toBeUndefined();
    });
    for (const move of ['adopt', 'rebind'] as const) {
      it(`a confirmed ${move} leaves the old copy eligible, and the sweep wipes it under the fence`, async () => {
        const { stable, target, targetServing } = await servingSetup();
        const sid = await legacyInstall();
        const to = move === 'adopt' ? stable : targetServing;
        const res = await moveScope(move, sid, target);
        expect(res.status, await res.clone().text()).toBe(200);
        const from = refOf.get(version.v1)!;
        expect(await ledgerByRef(sid)).toEqual({ [from]: 'eligible', [to]: 'done' });
        expect(bodiesIn(await hostFor('v1').exportScopeLocal(sid))).toEqual(['kept']);
        await retryScopeScriptCopies({ admin: dir.admin, actor: staff, resolveRef: async (ref) => clientFor(ref) });
        expect(await ledgerByRef(sid)).toEqual({ [from]: 'done', [to]: 'done' });
        expect(await tombstoneIn('v1', sid)).not.toBeNull();
        expect(bodiesIn(await hostOf.get(to)!.exportScopeLocal(sid))).toEqual(['kept']);
      });
    }
    for (const move of ['adopt', 'rebind'] as const) {
      it(`${move === 'adopt' ? 'an adopt' : 'a rebind'} of a scope over the single-value cap moves it a page at a time (#2450)`, async () => {
        const { stable, target, targetServing } = await servingSetup();
        const sid = await legacyInstall();
        const rows = Array.from({ length: 60 }, (_, i) => `${move} ${i} `.repeat(8));
        await hostFor('v1').restoreScopeLocal(sid, notes(...rows));
        expect(JSON.stringify(await hostFor('v1').exportScopeLocal(sid)).length).toBeGreaterThan(WHOLE_CAP);
        const to = move === 'adopt' ? stable : targetServing;
        paged = true;
        wholeCap = WHOLE_CAP;
        let res: Response;
        try {
          res = await moveScope(move, sid, target);
        } finally {
          paged = false;
          wholeCap = Infinity;
        }
        expect(res.status, await res.clone().text()).toBe(200);
        expect(bodiesIn(await hostOf.get(to)!.exportScopeLocal(sid))).toEqual(rows);
        expect(reads.filter((r) => r.sid === sid && r.page !== 'whole').length).toBeGreaterThan(10);
      });
    }
    it('a clean-up whose wipe lands between the load and the route change of a rebind leaves no mark on the live copy', async () => {
      const { stable, target } = await servingSetup();
      const sid = await legacyInstall();
      const move = async (how: 'adopt' | 'rebind', to: string) => {
        const res = await api.request(`/tenants/${t}/scopes/${sid}/${how === 'adopt' ? 'adopt-serving' : 'rebind-vertical'}`,
          { method: 'POST', headers: auth, ...(how === 'rebind' ? { body: JSON.stringify({ vertical: to }) } : {}) });
        expect(res.status, await res.clone().text()).toBe(200);
      };
      await move('adopt', slug);
      // Away and back: the first copy at the serving script is left for the clean-up.
      await move('rebind', target);
      const held = holdFirst((ref, s) => ref === stable && s === sid);
      hooks.wipe = held.hook;
      const pass = retryScopeScriptCopies({ admin: dir.admin, actor: staff, resolveRef: async (ref) => clientFor(ref) });
      await held.reached;
      let marked = false;
      hooks.restored = async (ref, s) => {
        if (marked || ref !== stable || s !== sid) return;
        held.release();
        await pass;
        marked = (await hostOf.get(stable)!.keptCopyLocal(sid)) !== null;
      };
      try {
        await move('rebind', slug);
      } finally {
        delete hooks.restored;
        delete hooks.wipe;
      }
      expect(marked).toBe(true);
      expect((await dir.admin.getScopeRecord(staff, t, sid))?.servingRef).toBe(stable);
      expect(await hostOf.get(stable)!.keptCopyLocal(sid)).toBeNull();
      const left = (await dir.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid })).filter((c) => c.scriptRef === stable);
      expect(left.map((c) => c.state)).toEqual(['done', 'done', 'done']);
    });
    it('an adopt whose restore fails keeps its source, and the sweep leaves it', async () => {
      const { stable } = await servingSetup();
      const sid = await legacyInstall();
      hooks.restore = async (ref, s) => {
        if (ref === stable && s === sid) throw new Error('serving script unavailable');
      };
      expect((await api.request(`/tenants/${t}/scopes/${sid}/adopt-serving`, { method: 'POST', headers: auth })).status)
        .toBeGreaterThanOrEqual(500);
      delete hooks.restore;
      const from = refOf.get(version.v1)!;
      // The load got no answer, so its target is waited for until its lease has run out.
      expect(await ledgerByRef(sid)).toEqual({ [from]: 'retained', [stable]: 'pending' });
      await retryScopeScriptCopies({ admin: dir.admin, actor: staff, resolveRef: async (ref) => clientFor(ref) });
      expect(await ledgerByRef(sid)).toEqual({ [from]: 'retained', [stable]: 'pending' });
      expect(bodiesIn(await hostFor('v1').exportScopeLocal(sid))).toEqual(['kept']);
    });
    // Twice, as on SQLite: once refused by the host's pre-check, and once with that pre-check made to
    // pass (as a serve landing between it and the write would), so only the DO's own compare-and-set
    // in the write (`SERVES_NOW_PREDICATE`) can refuse it.
    for (const window of ['before the host pre-check', 'between the pre-check and the write'] as const) it(`a promote on the target landing while a rebind copies (${window}): refused as stale, nothing routed, both copies kept (#2347)`, async () => {
      const { target, targetServing } = await servingSetup();
      const sid = await legacyInstall();
      const before = await dir.admin.getScopeRecord(staff, t, sid);
      const serving = (await dir.admin.verticalServing(staff, target))!;
      const next = ulid();
      await dir.admin.publishVersion(staff, await heldVersion({
        id: next, verticalSlug: target, version: `1.0.${next.toLowerCase()}`, manifestDigest: 'm-dst2', permissionDigest: 'p',
        migrationDigest: 'g', deploymentRef: `${target}-${next.toLowerCase()}`, manifestJson: JSON.stringify({ doClasses: ['ScopeDO'] }),
      }));
      // The rebind has judged both sides; the target's serving script moves on while the bytes are in flight.
      // The host's handle on the control-plane DO, wrapped so its next `servesNow` answers true. Every
      // other call goes through an arrow on the real stub (a workerd stub must not be `.bind`-ed).
      const holder = dir as unknown as { cp: Record<string, (...a: unknown[]) => unknown> };
      const realCp = holder.cp;
      let passOnce = false;
      let passed = false;
      if (window.startsWith('between')) {
        holder.cp = new Proxy(realCp, {
          get: (stub, name: string) => (...a: unknown[]) => {
            if (name === 'servesNow' && passOnce) {
              passOnce = false;
              passed = true;
              return Promise.resolve(true);
            }
            return stub[name]!(...a);
          },
        });
      }
      hooks.restore = async (ref, s) => {
        if (ref !== targetServing || s !== sid) return;
        await dir.admin.setVerticalServing(staff, target, { ...serving, versionId: next });
        passOnce = true;
      };
      try {
        const res = await api.request(`/tenants/${t}/scopes/${sid}/rebind-vertical`, {
          method: 'POST', headers: auth, body: JSON.stringify({ vertical: target }),
        });
        expect(res.status, await res.clone().text()).toBe(412);
        expect(((await res.json()) as { reason?: string }).reason).toBe('rebind_review_stale');
        // The forced pass was taken: the refusal came from the write.
        expect(passed).toBe(window.startsWith('between'));
      } finally {
        delete hooks.restore;
        holder.cp = realCp;
        await dir.admin.setVerticalServing(staff, target, serving);
      }
      const after = await dir.admin.getScopeRecord(staff, t, sid);
      expect([after?.vertical, after?.verticalVersionId, after?.servingRef ?? null]).toEqual([before?.vertical, before?.verticalVersionId, before?.servingRef ?? null]);
      expect(await ledgerByRef(sid)).toEqual({ [refOf.get(version.v1)!]: 'retained', [targetServing]: 'retained' });
      expect(bodiesIn(await hostFor('v1').exportScopeLocal(sid))).toEqual(['kept']);
    });
  });

  describe('a scope that takes many pages forks and carries the same way (#2450)', () => {
    const many = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `${tag} ${i} `.repeat(8));
    let pagedPreview: ScopeId;
    let pagedUrl: string;
    beforeAll(() => {
      paged = true;
    });
    afterAll(() => {
      paged = false;
    });

    it('a fork, then a carry onto each later version, serves every row', async () => {
      const rows = many(40, 'prod');
      // Wherever earlier cases left prod's data: the script its hostname routes to.
      const prodHost = hostOf.get((await served('carry-acme.global.substrat.run')).ref)!;
      await prodHost.restoreScopeLocal(prod, notes(...rows));
      const pages = [];
      for (let cursor: string | null = null, first = true; first || cursor !== null; first = false) {
        const page = await prodHost.exportScopePageLocal(prod, cursor, { maxBytes: PAGE_BYTES });
        pages.push(page);
        cursor = page.next;
      }
      expect(pages.length).toBeGreaterThan(10);

      // Earlier cases leave other prod scopes behind, so the fork names its source.
      const created = await push('paged', 'v1', { sourceScopeId: prod });
      expect(created.status).toBe(201);
      pagedPreview = created.body.scopeId;
      pagedUrl = created.body.hostname;
      expect(await served(pagedUrl)).toEqual({ ref: refOf.get(version.v1), bodies: rows });

      const review = [...rows, ...many(10, 'review')];
      await hostFor('v1').restoreScopeLocal(pagedPreview, notes(...review));
      expect((await push('paged', 'v2', { sourceScopeId: prod })).status).toBe(200);
      expect(await served(pagedUrl)).toEqual({ ref: refOf.get(version.v2), bodies: review });
      // No stage is left in either script.
      for (const v of ['v1', 'v2'] as const) {
        const names = (await tablesOrNone(hostFor(v), pagedPreview)).map((tb) => tb.name);
        expect(names.filter((n) => n.startsWith('_substrat_stage'))).toEqual([]);
      }
    });

    it('a fork whose source is written between two pages is copied again, never torn', async () => {
      // A fork has no later fence that re-reads its source, so the pages' revision is the only
      // thing that tells a torn copy from a true one.
      const prodHost = hostOf.get((await served('carry-acme.global.substrat.run')).ref)!;
      const before = bodiesIn(await prodHost.exportScopeLocal(prod)) as string[];
      expect(before.length).toBeGreaterThan(10);
      const after = ['prod rewritten mid-fork', ...before.slice(1)];
      let wrote = false;
      hooks.page = async (_ref, sid) => {
        if (wrote || sid !== prod) return;
        wrote = true;
        await prodHost.restoreScopeLocal(prod, notes(...after));
      };
      let forked: Awaited<ReturnType<typeof push>>;
      try {
        forked = await push('paged-torn', 'v1', { sourceScopeId: prod });
      } finally {
        delete hooks.page;
      }
      expect(forked.status).toBe(201);
      expect(wrote).toBe(true);
      expect((await served(forked.body.hostname)).bodies).toEqual(after);
    });

    it('a source written between two pages is copied again, so a row an earlier page read carries its new value', async () => {
      const before = bodiesIn(await hostFor('v2').exportScopeLocal(pagedPreview));
      // A row the first page already read: only a fresh copy carries its new value.
      const after = ['rewritten mid-copy', ...before.slice(1)];
      let wrote = false;
      hooks.page = async (ref, sid) => {
        if (wrote || ref !== refOf.get(version.v2) || sid !== pagedPreview) return;
        wrote = true;
        await hostFor('v2').restoreScopeLocal(pagedPreview, notes(...(after as string[])));
      };
      try {
        expect((await push('paged', 'v3', { sourceScopeId: prod })).status).toBe(200);
      } finally {
        delete hooks.page;
      }
      expect(wrote).toBe(true);
      expect(await served(pagedUrl)).toEqual({ ref: refOf.get(version.v3), bodies: after });
    });

    // The paths a 2026-10-26 status comment still listed as moving a scope in one value. Each moves
    // a scope over the shrunk single-value cap, so a whole export or restore anywhere on its way
    // would fail it.
    describe('scope bind and the pin repair page too, over the single-value cap', () => {
      beforeAll(() => {
        wholeCap = WHOLE_CAP;
      });
      afterAll(() => {
        wholeCap = Infinity;
      });
      /** A scope in `host` holding `rows`, which crosses one call only in pages. */
      const plant = async (host: CloudflareScopeHost, sid: ScopeId, rows: string[]) => {
        await host.restoreScopeLocal(sid, notes(...rows));
        expect(JSON.stringify(await host.exportScopeLocal(sid)).length).toBeGreaterThan(WHOLE_CAP);
      };
      const pagesRead = (sid: ScopeId) => reads.filter((r) => r.sid === sid && r.page !== 'whole').length;

      it('scope bind carries a forked test environment of many pages into the version it binds', async () => {
        const created = await push('paged-test-env', 'v1', { sourceScopeId: prod, ttlHours: null });
        expect(created.status).toBe(201);
        const rows = many(60, 'qa');
        await plant(hostFor('v1'), created.body.scopeId, rows);
        expect((await bindTo(created.body.scopeId, 'v2')).status).toBe(200);
        expect(await served(created.body.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: rows });
        expect(pagesRead(created.body.scopeId)).toBeGreaterThan(10);
      });

      it('the pin repair carries a pinned preview of many pages off the serving script', async () => {
        const stable = stableDeploymentRefFor(slug);
        hostOf.set(stable, hostFor('v3'));
        const created = await push('paged-pinned', 'v1', { empty: true, ttlHours: null });
        expect(created.status).toBe(201);
        const rows = many(60, 'pinned');
        await dir.admin.setScopeServingRef(staff, t, created.body.scopeId, stable);
        await plant(hostOf.get(stable)!, created.body.scopeId, rows);
        const res = await api.request('/previews/repair-serving-pins', { method: 'POST', headers: auth, body: '{}' });
        const out = (await res.json()) as { repaired: { scopeId: string }[]; failed: { scopeId: string }[] };
        expect(out.failed.filter((f) => f.scopeId === created.body.scopeId)).toEqual([]);
        expect(out.repaired.map((r) => r.scopeId)).toContain(created.body.scopeId);
        expect(await served(created.body.hostname)).toEqual({ ref: refOf.get(version.v1), bodies: rows });
        expect(pagesRead(created.body.scopeId)).toBeGreaterThan(10);
      });

      it('a scope over the copy limit is refused with its size before any page moves, and stays where it was', async () => {
        const created = await push('paged-too-big', 'v1', { sourceScopeId: prod, ttlHours: null });
        expect(created.status).toBe(201);
        const sid = created.body.scopeId;
        const rows = many(60, 'big');
        await plant(hostFor('v1'), sid, rows);
        const before = reads.length;
        // The limit, shrunk as a host option: below any scope's database size.
        const capped = createControlPlaneApi({ ...apiOptions, copyMaxBytes: 1_000 });
        const res = await capped.request(`/tenants/${t}/scopes/${sid}/version`, {
          method: 'POST', headers: auth, body: JSON.stringify({ versionId: version.v2 }),
        });
        expect(res.status).toBe(413);
        expect(((await res.json()) as { detail?: string; error?: string }).detail ?? '').toMatch(
          new RegExp(`scope ${sid} holds [0-9.]+ MiB \\([0-9]+ bytes\\), over the 0\\.0 MiB \\(1000 bytes\\)`),
        );
        expect(reads.slice(before).filter((r) => r.sid === sid)).toEqual([]);
        expect(await dir.admin.getScopeRecord(staff, t, sid)).toMatchObject({ verticalVersionId: version.v1 });
        expect(await served(created.body.hostname)).toEqual({ ref: refOf.get(version.v1), bodies: rows });
        expect((await tablesOrNone(hostFor('v2'), sid)).map((tb) => tb.name).filter((n) => n.startsWith('_substrat_stage'))).toEqual([]);
      });
    });
  });

  describe('a copy that outlasts its request runs as a job, and the same call finishes it (#2450 step 2)', () => {
    let jobs: ReturnType<typeof memoryCopyJobs>;
    let bg: ReturnType<typeof createControlPlaneApi>;
    const many = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `${tag} ${i} `.repeat(8));
    const prodHostname = 'carry-acme.global.substrat.run';
    beforeAll(() => {
      paged = true;
      // One page per step, so each test decides when every page moves.
      jobs = memoryCopyJobs({ clientForRef: async (ref) => (hostOf.has(ref) ? clientFor(ref) : undefined), admin: dir.admin }, { stepMs: 0 });
      bg = createControlPlaneApi({ ...apiOptions, copyJobs: jobs });
    });
    afterAll(() => {
      paged = false;
    });
    const pushBg = async (tag: string, v: keyof typeof version, extra: object = {}, via = bg) => {
      const res = await via.request(`/verticals/${slug}/previews`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ tag, versionId: version[v], sourceScopeId: prod, async: true, ...extra }),
      });
      return {
        status: res.status,
        retryAfter: res.headers.get('retry-after'),
        body: (await res.json()) as {
          scopeId: ScopeId; hostname: string; error?: string; detail?: string; copying?: true;
          progress?: { pages: number; rows: number; attempt: number };
        },
      };
    };
    const pumpToDone = async () => {
      for (let i = 0; i < 200 && [...jobs.jobs.values()].some((j) => j.status === 'copying'); i++) await jobs.pump();
    };
    const ledger = async (sid: ScopeId) =>
      (await dir.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid })).map((e) => `${e.moveId}:${e.role}:${e.state}`);
    const noStage = async (v: keyof typeof version, sid: ScopeId) =>
      (await tablesOrNone(hostFor(v), sid)).map((tb) => tb.name).filter((n) => n.startsWith('_substrat_stage'));
    /** The ledger with each entry's lease: a call that renews a move's lease moves it. */
    const leases = async (sid: ScopeId) =>
      (await dir.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid })).map((e) => `${e.moveId}:${e.role}:${e.state}:${e.leaseUntil}`);
    const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
    /**
     * An API over the same jobs, whose first `get` of job `id` (or first successful `claim` of it)
     * is held until the test releases it: one call of two that read the same job, made slow.
     */
    const holding = (point: 'get' | 'claim' | 'before-get', id: () => string) => {
      let release!: () => void;
      let reached!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      const there = new Promise<void>((r) => { reached = r; });
      let armed = true;
      const hold = async <T>(jobId: string, answer: T): Promise<T> => {
        if (armed && jobId === id()) {
          armed = false;
          reached();
          await gate;
        }
        return answer;
      };
      const held: CopyJobs = {
        ...jobs,
        // `get` reads the job, then is held; `before-get` is held, then reads it.
        get: async (jobId) =>
          point === 'get' ? hold(jobId, await jobs.get(jobId))
            : point === 'before-get' ? hold(jobId, null).then(() => jobs.get(jobId))
              : jobs.get(jobId),
        claim: async (jobId, holdMs) => {
          const claimed = await jobs.claim(jobId, holdMs);
          return point === 'claim' && claimed ? hold(jobId, claimed) : claimed;
        },
      };
      return { api: createControlPlaneApi({ ...apiOptions, copyJobs: held }), there, release };
    };
    /**
     * An API over the same jobs, whose next two `start`s wait for each other and then land one after
     * the other, the one `first` picks first: two calls that each began a copy, racing to store it.
     * `firstIn` says the first has reached its `start`, so the other can be sent after it.
     */
    const racing = (first: (spec: Parameters<CopyJobs['start']>[0]) => boolean) => {
      const arrived: { args: Parameters<CopyJobs['start']>; answer: (job: ReturnType<CopyJobs['start']>) => void }[] = [];
      const firstIn = deferred();
      const raced: CopyJobs = {
        ...jobs,
        start: (...args) => new Promise((answer) => {
          arrived.push({ args, answer });
          firstIn.resolve();
          if (arrived.length < 2) return;
          void (async () => {
            for (const a of [...arrived].sort((x, y) => Number(first(y.args[0])) - Number(first(x.args[0])))) {
              const started = jobs.start(...a.args);
              a.answer(started);
              await started.catch(() => undefined);
            }
          })();
        }),
      };
      return { api: createControlPlaneApi({ ...apiOptions, copyJobs: raced }), firstIn: firstIn.promise };
    };

    let preview: ScopeId;
    let hostname: string;
    const rows = many(30, 'bg');

    it('a fork answers 202 while its pages move, and the call that finds it done finishes the preview', async () => {
      const prodHost = hostOf.get((await served(prodHostname)).ref)!;
      await prodHost.restoreScopeLocal(prod, notes(...rows));

      const first = await pushBg('bg-1', 'v1');
      expect(first.status).toBe(202);
      expect(first.retryAfter).toBe('5');
      expect(first.body).toMatchObject({ copying: true, progress: { pages: 1, attempt: 1 } });
      preview = first.body.scopeId;
      expect((await dir.admin.getScopeRecord(staff, t, preview))?.status).toBe('provisioning');
      expect(await ledger(preview)).toEqual([expect.stringMatching(/:destination:pending$/)]);

      // Still copying: the same call answers progress, and moves nothing itself.
      await jobs.pump();
      const second = await pushBg('bg-1', 'v1');
      expect(second.status).toBe(202);
      expect(second.body.progress!.pages).toBe(2);

      // A client that does not take a 202 is told it is in progress, not handed one.
      const legacy = await push('bg-1', 'v1', { sourceScopeId: prod });
      expect(legacy.status).toBe(409);

      await pumpToDone();
      const done = await pushBg('bg-1', 'v1');
      expect(done.status).toBe(201);
      hostname = done.body.hostname;
      expect(await served(hostname)).toEqual({ ref: refOf.get(version.v1), bodies: rows });
      expect(await ledger(preview)).toEqual([expect.stringMatching(/:destination:done$/)]);
      expect(await noStage('v1', preview)).toEqual([]);
      expect(jobs.jobs.size).toBe(0);
    });

    it("a re-push's carry runs as a job while the preview keeps serving the old version's data", async () => {
      const review = [...rows, 'a review note'];
      await hostFor('v1').restoreScopeLocal(preview, notes(...review));
      const first = await pushBg('bg-1', 'v2');
      expect(first.status).toBe(202);
      // During the copy the preview serves what it served.
      expect(await served(hostname)).toEqual({ ref: refOf.get(version.v1), bodies: review });
      await pumpToDone();
      const done = await pushBg('bg-1', 'v2');
      expect(done.status).toBe(200);
      expect(await served(hostname)).toEqual({ ref: refOf.get(version.v2), bodies: review });
      expect(await noStage('v2', preview)).toEqual([]);
    });

    // K-64: a preview that is no copy may hold children, and they run on its script.
    it("a preview's child goes with it, judged again once the job has copied, and a copy that waits for it is not lost", async () => {
      const typed = new CloudflareScopeHost({ scope: env.SCOPE_TYPES_SCOPE, controlPlane: env.PC_CONTROL_PLANE, permissions: SCOPE_TYPE_PERMISSIONS });
      const [parent, child] = [scopeId.parse(ulid()), scopeId.parse(ulid())];
      const on = { servingRef: null, verticalVersionId: version.v1 };
      await typed.provisionScope(staff, { tenantId: t, scopeId: parent, vertical: slug, kind: 'preview', slug: previewScopeSlug(slug, 'bg-kids') });
      // Both served per version, whatever the app is served from by now.
      await dir.admin.setScopeServingRef(staff, t, parent, null);
      await dir.admin.bindScopeVersion(staff, t, parent, version.v1);
      await dir.admin.activateScope(staff, t, parent);
      await typed.provisionScope(staff, { tenantId: t, scopeId: child, vertical: slug, scopeType: 'record', parentScopeId: parent });
      await dir.admin.setScopeServingRef(staff, t, child, null, { family: { parent: on } });
      await dir.admin.bindScopeVersion(staff, t, child, version.v1, { family: { parent: on } });
      await dir.admin.activateScope(staff, t, child, { parent: on });
      const data = many(30, 'kids');
      await hostFor('v1').restoreScopeLocal(parent, notes(...data));
      await hostFor('v1').restoreScopeLocal(child, notes('of the child'));

      expect((await pushBg('bg-kids', 'v2')).status).toBe(202);
      await pumpToDone();
      await dir.admin.suspendScope(staff, t, child);
      const held = await pushBg('bg-kids', 'v2');
      expect([held.status, held.body.detail ?? held.body.error]).toEqual([409, expect.stringContaining(`the child ${child} of scope ${parent} is suspended`)]);
      for (const s of [parent, child]) expect((await dir.admin.getScopeRecord(staff, t, s))?.verticalVersionId).toBe(version.v1);
      await dir.admin.unsuspendScope(staff, t, child);

      const done = await pushBg('bg-kids', 'v2');
      expect(done.status, JSON.stringify(done.body)).toBe(200);
      expect((done.body as unknown as { notes: string[] }).notes).toContainEqual(`Its child scopes were copied with it: ${child}.`);
      for (const [s, rows_] of [[parent, data], [child, ['of the child']]] as const) {
        expect((await dir.admin.getScopeRecord(staff, t, s))?.verticalVersionId).toBe(version.v2);
        expect(bodiesIn(await hostFor('v2').exportScopeLocal(s))).toEqual(rows_);
      }
      expect(jobs.jobs.size).toBe(0);
      await typed.close();
    });

    it('a carry a job copied does not load over data that reached its target while it ran', async () => {
      const sid = (await pushBg('bg-found', 'v1')).body.scopeId;
      await pumpToDone();
      const { hostname: at } = (await pushBg('bg-found', 'v1')).body;
      const before = many(30, 'found');
      await hostFor('v1').restoreScopeLocal(sid, notes(...before));
      expect((await pushBg('bg-found', 'v2')).status).toBe(202);
      await pumpToDone();
      await hostFor('v2').restoreScopeLocal(sid, notes('theirs'));
      const refused = await pushBg('bg-found', 'v2');
      expect([refused.status, refused.body.detail ?? refused.body.error]).toEqual([409, expect.stringMatching(/holds data of .*no move/)]);
      expect(await served(at)).toEqual({ ref: refOf.get(version.v1), bodies: before });
      expect(bodiesIn(await hostFor('v2').exportScopeLocal(sid))).toEqual(['theirs']);
      expect(await noStage('v2', sid)).toEqual([]);
    });

    it('two carries of one version keep the first stage, then the loser retries after it lands', async () => {
      const tag = 'bg-same-version';
      const sid = (await pushBg(tag, 'v1')).body.scopeId;
      await pumpToDone();
      const ready = await pushBg(tag, 'v1');
      expect([200, 201]).toContain(ready.status);
      await hostFor('v1').restoreScopeLocal(sid, notes(...many(30, 'same version')));

      // Hold the first call after it staged page zero, before its job is visible. The other
      // call must not replace that stage or make its cleanup discard it.
      const reached = deferred();
      const release = deferred();
      let held = false;
      const gatedJobs: CopyJobs = {
        ...jobs,
        start: async (spec, state) => {
          if (!held && spec.id === `carry:${sid}`) {
            held = true;
            reached.resolve();
            await release.promise;
          }
          return jobs.start(spec, state);
        },
      };
      const gated = createControlPlaneApi({ ...apiOptions, copyJobs: gatedJobs });
      const winner = pushBg(tag, 'v2', {}, gated);
      try {
        await reached.promise;
        const stageBefore = await noStage('v2', sid);
        expect(stageBefore.length).toBeGreaterThan(0);
        const loser = await pushBg(tag, 'v2', {}, gated);
        expect(loser.status).toBe(503);
        expect(loser.body.detail ?? loser.body.error).toMatch(/is staging its first page; retry/);
        expect(await noStage('v2', sid)).toEqual(stageBefore);
      } finally {
        release.resolve();
      }
      expect((await winner).status).toBe(202);
      // The same-version retry gets the winner's 202 grammar and polls that job.
      const retry = await pushBg(tag, 'v2', {}, gated);
      expect(retry.status).toBe(202);
      expect(retry.body.scopeId).toBe(sid);
      await pumpToDone();
      expect((await pushBg(tag, 'v2', {}, gated)).status).toBe(200);
      expect((await pushBg(tag, 'v2', {}, gated)).status).toBe(200);
      expect(await served(ready.body.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: many(30, 'same version') });
      expect(await noStage('v2', sid)).toEqual([]);
    });

    it('a newer push replaces an older one still copying; the older one is then refused, so two runs never ping-pong', async () => {
      // A preview on v1. Versions are in push order: v2 is older than v3.
      const sid = (await pushBg('bg-1b', 'v1')).body.scopeId;
      await pumpToDone();
      const { hostname: oneB } = (await pushBg('bg-1b', 'v1')).body;
      const older = await pushBg('bg-1b', 'v2');
      expect(older.status).toBe(202);
      const olderJob = jobs.jobs.get(`carry:${sid}`)!;
      expect(olderJob.spec.versionId).toBe(version.v2);
      const newer = await pushBg('bg-1b', 'v3');
      expect(newer.status).toBe(202);
      expect(jobs.jobs.get(`carry:${sid}`)!.spec.versionId).toBe(version.v3);
      const settled = (await dir.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid }))
        .filter((e) => e.moveId === olderJob.spec.moveId).map((e) => e.state);
      expect(settled).toEqual(['retained', 'retained']);
      expect(await noStage('v2', sid)).toEqual([]);
      // The older push's next poll, and any other call of it, is told it was superseded, and leaves
      // the newer copy alone.
      for (const extra of [{ poll: true }, {}]) {
        const refused = await pushBg('bg-1b', 'v2', extra);
        expect(refused.status).toBe(409);
        expect(refused.body.detail ?? refused.body.error).toMatch(/superseded/);
        expect(jobs.jobs.get(`carry:${sid}`)!.spec.versionId).toBe(version.v3);
      }
      await pumpToDone();
      expect((await pushBg('bg-1b', 'v3')).status).toBe(200);
      expect((await served(oneB)).ref).toBe(refOf.get(version.v3));
    });

    it('a job whose lease was settled under it fails, and its next call answers the refusal and frees the tag', async () => {
      const started = await pushBg('bg-2', 'v1');
      expect(started.status).toBe(202);
      const job = jobs.jobs.get(`fork:${started.body.scopeId}`)!;
      // Something else settled the move: a staff reap, a sweep after a lost lease.
      await dir.admin.settleScopeScriptCopy(staff, t, started.body.scopeId, job.spec.destRef, job.spec.moveId, 'retained');
      // Still copying, its pages wait in the stage.
      expect(await noStage('v1', started.body.scopeId)).not.toEqual([]);
      await jobs.pump();
      // Failed, its stage goes with it, and the record still names it for the settle below.
      expect(jobs.jobs.get(job.spec.id)).toMatchObject({ status: 'failed', state: { stageId: job.state!.stageId } });
      expect(await noStage('v1', started.body.scopeId)).toEqual([]);
      const refused = await pushBg('bg-2', 'v1');
      expect(refused.status).toBe(409);
      expect(jobs.jobs.has(job.spec.id)).toBe(false);
      // The retry forks afresh.
      const again = await pushBg('bg-2', 'v1');
      expect(again.status).toBe(202);
      expect(again.body.scopeId).not.toBe(started.body.scopeId);
      await pumpToDone();
      expect((await pushBg('bg-2', 'v1')).status).toBe(201);
    });

    it('deleting a preview mid-copy stops the job, and the reap goes through', async () => {
      const started = await pushBg('bg-3', 'v1');
      expect(started.status).toBe(202);
      const res = await bg.request(`/verticals/${slug}/previews/bg-3`, { method: 'DELETE', headers: auth });
      expect(res.status).toBe(200);
      expect(((await res.json()) as { deleted: string | null }).deleted).toBe(started.body.scopeId);
      expect(jobs.jobs.size).toBe(0);
      expect(await dir.admin.getScopeRecord(staff, t, started.body.scopeId)).toBeFalsy();
    });

    it('--refresh mid-copy stops the job and forks afresh', async () => {
      const started = await pushBg('bg-4', 'v1');
      const fresh = await pushBg('bg-4', 'v1', { refresh: true });
      expect(fresh.status).toBe(202);
      expect(fresh.body.scopeId).not.toBe(started.body.scopeId);
      expect(await dir.admin.getScopeRecord(staff, t, started.body.scopeId)).toBeFalsy();
      await pumpToDone();
      expect((await pushBg('bg-4', 'v1')).status).toBe(201);
    });

    it('a call that read a done fork another call then finished waits, and leaves that preview as it was finished', async () => {
      const started = await pushBg('bg-5', 'v1');
      expect(started.status).toBe(202);
      const sid = started.body.scopeId;
      await pumpToDone();
      // The slow call reads the done job, and is held there while a second call finishes the preview.
      const slow = holding('get', () => `fork:${sid}`);
      const late = pushBg('bg-5', 'v1', {}, slow.api);
      await slow.there;
      const fast = await pushBg('bg-5', 'v1');
      expect(fast.status).toBe(201);
      slow.release();
      // It waits: it does not renew the move the fast call confirmed, nor expire the preview.
      expect((await late).status).toBe(202);
      const record = await dir.admin.getScopeRecord(staff, t, sid);
      expect(record?.status).toBe('active');
      expect(Date.parse(record!.expiresAt!)).toBeGreaterThan(Date.now() + 3_600_000);
      expect(await served(fast.body.hostname)).toEqual({ ref: refOf.get(version.v1), bodies: rows });
      // Its next call finds the finished preview.
      expect((await pushBg('bg-5', 'v1')).status).toBe(200);
    });

    let six: { sid: ScopeId; hostname: string };

    it('while one call finishes a done fork, another of the same push waits, and so does a newer push', async () => {
      const started = await pushBg('bg-6', 'v1');
      const sid = started.body.scopeId;
      await pumpToDone();
      const finisher = holding('claim', () => `fork:${sid}`);
      const finishing = pushBg('bg-6', 'v1', {}, finisher.api);
      await finisher.there;
      const held = await leases(sid);
      expect((await pushBg('bg-6', 'v1')).status).toBe(202);
      expect((await pushBg('bg-6', 'v2')).status).toBe(202);
      // Neither renewed, settled nor expired anything: the move is as the holder found it.
      expect(await leases(sid)).toEqual(held);
      expect((await dir.admin.getScopeRecord(staff, t, sid))?.expiresAt).not.toBeNull();
      // The job is still the finisher's: neither call cancelled, settled or replaced it.
      expect(jobs.jobs.get(`fork:${sid}`)).toMatchObject({ status: 'done', spec: { versionId: version.v1 } });
      finisher.release();
      const done = await finishing;
      expect(done.status).toBe(201);
      six = { sid, hostname: done.body.hostname };
      expect(await served(six.hostname)).toEqual({ ref: refOf.get(version.v1), bodies: rows });
      // The newer push then carries the finished preview onto its version.
      expect((await pushBg('bg-6', 'v2')).status).toBe(202);
      await pumpToDone();
      expect((await pushBg('bg-6', 'v2')).status).toBe(200);
      expect(await served(six.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: rows });
    });

    it('a call that read a done carry another call then finished waits, rather than refusing a push that landed', async () => {
      const sid = (await pushBg('bg-7', 'v1')).body.scopeId;
      await pumpToDone();
      const { hostname: seven } = (await pushBg('bg-7', 'v1')).body;
      expect((await pushBg('bg-7', 'v2')).status).toBe(202);
      await pumpToDone();
      const slow = holding('get', () => `carry:${sid}`);
      const late = pushBg('bg-7', 'v2', {}, slow.api);
      await slow.there;
      expect((await pushBg('bg-7', 'v2')).status).toBe(200);
      const settled = await ledger(sid);
      slow.release();
      // It waits: it neither answers that push a refusal nor touches the move the fast call bound.
      expect((await late).status).toBe(202);
      expect(await ledger(sid)).toEqual(settled);
      expect(await served(seven)).toEqual({ ref: refOf.get(version.v2), bodies: rows });
      expect((await pushBg('bg-7', 'v2')).status).toBe(200);

      // While one call holds the next done carry, another of the same push waits and touches
      // nothing, and the holder's finish lands.
      expect((await pushBg('bg-7', 'v3')).status).toBe(202);
      await pumpToDone();
      const finisher = holding('claim', () => `carry:${sid}`);
      const finishing = pushBg('bg-7', 'v3', {}, finisher.api);
      await finisher.there;
      const held = await leases(sid);
      expect((await pushBg('bg-7', 'v3')).status).toBe(202);
      expect(await leases(sid)).toEqual(held);
      expect(jobs.jobs.get(`carry:${sid}`)).toMatchObject({ status: 'done', spec: { versionId: version.v3 } });
      finisher.release();
      expect((await finishing).status).toBe(200);
      expect(await served(seven)).toEqual({ ref: refOf.get(version.v3), bodies: rows });
      expect(jobs.jobs.has(`carry:${sid}`)).toBe(false);
    });

    it('a call that claimed a done job and died holds it only until its hold runs out; the next call then finishes it', async () => {
      /** The dead call's hold, run out: as the clock would leave it, without waiting for it. */
      const holdRunsOut = (id: string) => {
        const held = jobs.jobs.get(id)!;
        jobs.jobs.set(id, { ...held, claimedUntil: Date.now() - 1 });
      };
      const sid = (await pushBg('bg-8', 'v1')).body.scopeId;
      await pumpToDone();
      // The dead call's claim.
      expect(await jobs.claim(`fork:${sid}`, 60_000)).not.toBeNull();
      expect((await pushBg('bg-8', 'v1')).status).toBe(202);
      holdRunsOut(`fork:${sid}`);
      const made = await pushBg('bg-8', 'v1');
      expect(made.status).toBe(201);
      expect(await served(made.body.hostname)).toEqual({ ref: refOf.get(version.v1), bodies: rows });
      expect(jobs.jobs.has(`fork:${sid}`)).toBe(false);

      // The same for a re-push's carry.
      expect((await pushBg('bg-8', 'v2')).status).toBe(202);
      await pumpToDone();
      expect(await jobs.claim(`carry:${sid}`, 60_000)).not.toBeNull();
      expect((await pushBg('bg-8', 'v2')).status).toBe(202);
      holdRunsOut(`carry:${sid}`);
      expect((await pushBg('bg-8', 'v2')).status).toBe(200);
      expect(await served(made.body.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: rows });
      expect(jobs.jobs.has(`carry:${sid}`)).toBe(false);
    });

    it('a done carry whose stage a later load replaced (it had taken no part for STAGE_IDLE_MS) ends refused and forgotten, and the next push carries afresh', async () => {
      const sid = (await pushBg('bg-idle', 'v1')).body.scopeId;
      await pumpToDone();
      const made = await pushBg('bg-idle', 'v1');
      expect(made.status).toBe(201);
      expect((await pushBg('bg-idle', 'v2')).status).toBe(202);
      await pumpToDone();
      // Nobody came back for the carry; another load of the scope in v2's script replaces its quiet stage.
      const v2 = hostFor('v2');
      const stub = env.PC_V2_SCOPE.get(env.PC_V2_SCOPE.idFromName(sid));
      await runInDurableObject(stub, (_, state) => {
        const kv = state.storage.kv;
        const touched = kv.get<{ stageId: string; at: number }>('substrat:stage-touched')!;
        kv.put('substrat:stage-touched', { ...touched, at: touched.at - STAGE_IDLE_MS - 1000 });
      });
      const other = ulid();
      await v2.stageScopePageLocal(sid, other, 0, notes('other'));
      // The carry's finish is refused once, its job forgotten; the other load's stage is untouched by its discard.
      const refused = await pushBg('bg-idle', 'v2');
      expect(refused.status).toBe(412);
      expect(jobs.jobs.has(`carry:${sid}`)).toBe(false);
      expect(await served(made.body.hostname)).toEqual({ ref: refOf.get(version.v1), bodies: rows });
      expect(await runInDurableObject(stub, async (instance) =>
        (instance as unknown as { discardStagedDump(id: string): { discarded: boolean } }).discardStagedDump(other))).toEqual({ discarded: true });
      // The next push starts the carry over and finishes it.
      expect((await pushBg('bg-idle', 'v2')).status).toBe(202);
      await pumpToDone();
      expect((await pushBg('bg-idle', 'v2')).status).toBe(200);
      expect(await served(made.body.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: rows });
    });

    it('a finish whose load is refused discards the stage it would have loaded; one that lands consumes its own', async () => {
      const refuse = (ref: string, sid: ScopeId): Hook => async (r, s) => {
        if (r === ref && s === sid) throw substratError('precondition_failed', 'the destination moved under the load');
      };
      // A fork: the job is done, its pages staged in v1's script, and the load is refused.
      const sid = (await pushBg('bg-9', 'v1')).body.scopeId;
      await pumpToDone();
      expect(await noStage('v1', sid)).not.toEqual([]);
      hooks.restore = refuse(refOf.get(version.v1)!, sid);
      try {
        expect((await pushBg('bg-9', 'v1')).status).toBe(412);
      } finally {
        delete hooks.restore;
      }
      // The job is forgotten, so nothing names the stage any more: it went with the refusal.
      expect(jobs.jobs.has(`fork:${sid}`)).toBe(false);
      expect(await noStage('v1', sid)).toEqual([]);
      // The retry forks afresh, and its finish loads its own stage, which goes with the load.
      const again = await pushBg('bg-9', 'v1');
      expect(again.status).toBe(202);
      await pumpToDone();
      const made = await pushBg('bg-9', 'v1');
      expect(made.status).toBe(201);
      expect(await noStage('v1', made.body.scopeId)).toEqual([]);

      // A carry: the same, in v2's script, while the preview keeps serving v1.
      expect((await pushBg('bg-9', 'v2')).status).toBe(202);
      await pumpToDone();
      expect(await noStage('v2', made.body.scopeId)).not.toEqual([]);
      hooks.restore = refuse(refOf.get(version.v2)!, made.body.scopeId);
      try {
        expect((await pushBg('bg-9', 'v2')).status).toBe(412);
      } finally {
        delete hooks.restore;
      }
      expect(jobs.jobs.has(`carry:${made.body.scopeId}`)).toBe(false);
      expect(await noStage('v2', made.body.scopeId)).toEqual([]);
      expect(await served(made.body.hostname)).toEqual({ ref: refOf.get(version.v1), bodies: rows });
      expect((await pushBg('bg-9', 'v2')).status).toBe(202);
      await pumpToDone();
      expect((await pushBg('bg-9', 'v2')).status).toBe(200);
      expect(await noStage('v2', made.body.scopeId)).toEqual([]);
      expect(await served(made.body.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: rows });
    });

    it('a carry this call finished stays claimed until its bind is over, so a newer push polling meanwhile waits', async () => {
      const sid = (await pushBg('bg-10', 'v1')).body.scopeId;
      await pumpToDone();
      const { hostname: ten } = (await pushBg('bg-10', 'v1')).body;
      // The bind reads the source's marker first (`bindAfterCarry`): there, the finish is over and
      // the preview is still bound to v1.
      const atBind = (s: ScopeId) => (ref: string, sid2: ScopeId) => ref === refOf.get(version.v1) && sid2 === s;

      // A bind that fails still lets the job go: the retry carries afresh.
      expect((await pushBg('bg-10', 'v2')).status).toBe(202);
      await pumpToDone();
      hooks.marker = async (ref, s) => {
        if (atBind(sid)(ref, s)) throw substratError('precondition_failed', 'the source moved before the bind');
      };
      try {
        expect((await pushBg('bg-10', 'v2')).status).toBe(412);
      } finally {
        delete hooks.marker;
      }
      expect(jobs.jobs.has(`carry:${sid}`)).toBe(false);
      expect((await served(ten)).ref).toBe(refOf.get(version.v1));

      // One that lands: until it has, a newer push waits and starts nothing of its own.
      expect((await pushBg('bg-10', 'v2')).status).toBe(202);
      await pumpToDone();
      const held = holdFirst(atBind(sid));
      hooks.marker = held.hook;
      try {
        const finishing = pushBg('bg-10', 'v2');
        await held.reached;
        expect((await pushBg('bg-10', 'v3')).status).toBe(202);
        expect(jobs.jobs.get(`carry:${sid}`)).toMatchObject({ status: 'done', spec: { versionId: version.v2 } });
        held.release();
        expect((await finishing).status).toBe(200);
      } finally {
        delete hooks.marker;
      }
      expect(jobs.jobs.has(`carry:${sid}`)).toBe(false);
      // The newer push then carries from what v2's bind left, and lands.
      expect((await pushBg('bg-10', 'v3')).status).toBe(202);
      await pumpToDone();
      expect((await pushBg('bg-10', 'v3')).status).toBe(200);
      expect(await served(ten)).toEqual({ ref: refOf.get(version.v3), bodies: rows });
    });

    it('of two pushes that both began a copy, the one whose job lost the start leaves no page staged', async () => {
      /** A preview on v1, then v2 and v3 both begin a carry, v2's call first, and `first`'s job is stored first. */
      const race = async (tag: string, first: keyof typeof version) => {
        const sid = (await pushBg(tag, 'v1')).body.scopeId;
        await pumpToDone();
        const { hostname: h } = (await pushBg(tag, 'v1')).body;
        const raced = racing((spec) => spec.versionId === version[first]);
        const older = pushBg(tag, 'v2', {}, raced.api);
        await raced.firstIn;
        const newer = await pushBg(tag, 'v3', {}, raced.api);
        return { sid, hostname: h, older: await older, newer };
      };

      // v2's job is stored first: v3's call is answered v2's job, and the page it staged in v3's
      // script goes with its move.
      const a = await race('bg-17', 'v2');
      expect([a.older.status, a.newer.status]).toEqual([202, 202]);
      expect(jobs.jobs.get(`carry:${a.sid}`)!.spec.versionId).toBe(version.v2);
      expect(await noStage('v3', a.sid)).toEqual([]);
      // The job's own stage stays, for its steps.
      expect(await noStage('v2', a.sid)).not.toEqual([]);
      // v3's next call (no poll: its 202 named v2's copy) replaces v2's copy with its own.
      expect((await pushBg('bg-17', 'v3')).status).toBe(202);
      await pumpToDone();
      expect((await pushBg('bg-17', 'v3')).status).toBe(200);
      expect(await served(a.hostname)).toEqual({ ref: refOf.get(version.v3), bodies: rows });

      // v3's job is stored first: v2 is refused at once, as a superseded push, rather than answered
      // the newer push's progress, and its page goes too.
      const b = await race('bg-18', 'v3');
      expect(b.older.status).toBe(409);
      expect(b.older.body.detail ?? b.older.body.error).toMatch(/superseded/);
      expect(b.newer.status).toBe(202);
      expect(await noStage('v2', b.sid)).toEqual([]);
      expect(await noStage('v3', b.sid)).not.toEqual([]);
      await pumpToDone();
      expect((await pushBg('bg-18', 'v3')).status).toBe(200);
      expect(await served(b.hostname)).toEqual({ ref: refOf.get(version.v3), bodies: rows });
    });

    it('a delete that lands while a step pages stops the step and waits for it, so nothing it does outlives the reap', async () => {
      const started = await pushBg('bg-11', 'v1');
      expect(started.status).toBe(202);
      const pid = started.body.scopeId;
      const prodRef = (await served(prodHostname)).ref;
      const prodStub = env.PC_V1_SCOPE.get(env.PC_V1_SCOPE.idFromName(prod)) as unknown as {
        testWrite(s: string, i: string, b: string): Promise<string>;
      };
      // The step is held at its next page read, and the source takes a write there: the page reads
      // torn, which would start the copy again under a new stage in the preview's scope.
      const reached = deferred();
      const release = deferred();
      let once = false;
      hooks.page = async (ref, sid) => {
        if (once || ref !== prodRef || sid !== prod) return;
        once = true;
        reached.resolve();
        await release.promise;
        await prodStub.testWrite(prod, 'between-pages', 'a write between two pages');
      };
      try {
        const stepping = jobs.pump();
        await reached.promise;
        const deleting = bg.request(`/verticals/${slug}/previews/bg-11`, { method: 'DELETE', headers: auth });
        await pause(50);
        release.resolve();
        await stepping;
        expect((await deleting).status).toBe(200);
      } finally {
        delete hooks.page;
      }
      // The reap came after the step's last act: no stage in the preview's scope, no job, no row.
      expect(await noStage('v1', pid)).toEqual([]);
      expect(jobs.jobs.size).toBe(0);
      expect(await dir.admin.getScopeRecord(staff, t, pid)).toBeFalsy();
      // Prod as it was, for anything after this.
      await hostOf.get(prodRef)!.restoreScopeLocal(prod, notes(...rows));
    });

    /** The preview rows a tag has in the directory. */
    const rowsFor = async (tag: string) =>
      (await dir.admin.listScopes(staff, { tenantId: t, vertical: slug })).filter((s) => s.slug === `${slug}--${tag}`);
    const poll = (tag: string, v: keyof typeof version) => pushBg(tag, v, { poll: true });
    const reason = (r: { body: { detail?: string; error?: string } }) => r.body.detail ?? r.body.error;

    it('a copy that failed with a fault is answered 409 naming it, and a poll after that is told it is gone, never a new copy', async () => {
      const started = await pushBg('bg-12', 'v1');
      expect(started.status).toBe(202);
      const sid = started.body.scopeId;
      // Past its deadline: the job fails with the gateway status the synchronous copy would have met.
      const id = `fork:${sid}`;
      const job = jobs.jobs.get(id)!;
      jobs.jobs.set(id, { ...job, spec: { ...job.spec, deadline: Date.now() - 1 } });
      await jobs.pump(id);
      expect(jobs.jobs.get(id)).toMatchObject({ status: 'failed', error: { status: 504 } });

      // The poll that reads it is answered a status no client retries as a gateway's, with the cause.
      const failed = await poll('bg-12', 'v1');
      expect(failed.status).toBe(409);
      expect(reason(failed)).toMatch(/background copy failed with 504: .*ran past its \d+ min limit/);
      // It lands an ops-failure row all the same: the fault was the platform's.
      await vi.waitFor(async () => {
        const recorded = await dir.admin.listOpsFailures(staff, { scopeId: sid });
        expect(recorded).toEqual([expect.objectContaining({ stage: 'copy', status: 504, vertical: slug })]);
      });

      // The same poll again (its answer was lost, or it is retried) starts nothing over.
      const again = await poll('bg-12', 'v1');
      expect(again.status).toBe(409);
      expect(reason(again)).toMatch(/is no longer running.*a new create starts the copy over/);
      expect((await rowsFor('bg-12')).map((s) => s.id)).toEqual([sid]);
      expect(jobs.jobs.size).toBe(0);

      // A new create (the command run again) does start over.
      const rerun = await pushBg('bg-12', 'v1');
      expect(rerun.status).toBe(202);
      expect(rerun.body.scopeId).not.toBe(sid);
      await pumpToDone();
      expect((await poll('bg-12', 'v1')).status).toBe(201);
    });

    it('a caller that sends neither async nor poll (a CLI before both) is answered within its request, as before', async () => {
      const legacy = async (v: keyof typeof version) => {
        const res = await bg.request(`/verticals/${slug}/previews`, {
          method: 'POST',
          headers: auth,
          body: JSON.stringify({ tag: 'bg-15', versionId: version[v], sourceScopeId: prod }),
        });
        return { status: res.status, body: (await res.json()) as { scopeId: ScopeId; hostname: string } };
      };
      const made = await legacy('v1');
      expect(made.status).toBe(201);
      expect(await served(made.body.hostname)).toEqual({ ref: refOf.get(version.v1), bodies: rows });
      const moved = await legacy('v2');
      expect(moved.status).toBe(200);
      expect(await served(made.body.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: rows });
      expect(jobs.jobs.size).toBe(0);
    });

    it('a poll whose preview was deleted mid-copy is told so, and never forks it again', async () => {
      const started = await pushBg('bg-13', 'v1');
      expect(started.status).toBe(202);
      expect((await bg.request(`/verticals/${slug}/previews/bg-13`, { method: 'DELETE', headers: auth })).status).toBe(200);
      const refused = await poll('bg-13', 'v1');
      expect(refused.status).toBe(409);
      expect(reason(refused)).toMatch(/is no longer running/);
      expect(await rowsFor('bg-13')).toEqual([]);
      expect(jobs.jobs.size).toBe(0);
      // Its twin, a call that is no poll, is a new create, and forks one.
      expect((await pushBg('bg-13', 'v1')).status).toBe(202);
      expect(await rowsFor('bg-13')).toHaveLength(1);
      await pumpToDone();
      expect((await poll('bg-13', 'v1')).status).toBe(201);
    });

    it('a poll after the finish it waited on landed is answered the preview, and one whose carry is gone is refused', async () => {
      // A fork: the finishing poll's answer is lost, so the next poll finds the preview serving it.
      const sid = (await pushBg('bg-14', 'v1')).body.scopeId;
      await pumpToDone();
      const made = await poll('bg-14', 'v1');
      expect(made.status).toBe(201);
      const lost = await poll('bg-14', 'v1');
      expect(lost.status).toBe(200);
      expect(lost.body.scopeId).toBe(sid);
      expect(await served(made.body.hostname)).toEqual({ ref: refOf.get(version.v1), bodies: rows });

      // A carry, the same.
      expect((await pushBg('bg-14', 'v2')).status).toBe(202);
      await pumpToDone();
      expect((await poll('bg-14', 'v2')).status).toBe(200);
      expect((await poll('bg-14', 'v2')).status).toBe(200);
      expect(await served(made.body.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: rows });

      // A carry that fails: its poll is answered the failure, and the next one finds no carry of its
      // own, so it starts none, and the preview keeps serving the version it served.
      expect((await pushBg('bg-14', 'v3')).status).toBe(202);
      const carry = jobs.jobs.get(`carry:${sid}`)!;
      await dir.admin.settleScopeScriptCopy(staff, t, sid, carry.spec.destRef, carry.spec.moveId, 'retained');
      await jobs.pump(carry.spec.id);
      expect((await poll('bg-14', 'v3')).status).toBe(409);
      const gone = await poll('bg-14', 'v3');
      expect(gone.status).toBe(409);
      expect(reason(gone)).toMatch(/is no longer running/);
      expect(jobs.jobs.has(`carry:${sid}`)).toBe(false);
      expect(await served(made.body.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: rows });
    });

    it('a push is newer by when the registry recorded it, not by how its id sorts', async () => {
      // A version recorded after every other, whose id sorts before every other ULID.
      const named = `00${ulid().slice(2)}`;
      const namedRef = `carry-vert-${named.toLowerCase()}`;
      hostOf.set(namedRef, hostOf.get(refOf.get(version.v3)!)!);
      await publish(named, '2.0.0-named', namedRef);
      expect(named < version.v1).toBe(true);
      const create = async (versionId: string) => {
        const res = await bg.request(`/verticals/${slug}/previews`, {
          method: 'POST',
          headers: auth,
          body: JSON.stringify({ tag: 'bg-16', versionId, sourceScopeId: prod, async: true }),
        });
        return { status: res.status, body: (await res.json()) as { scopeId: ScopeId; detail?: string } };
      };
      const older = await create(version.v1);
      expect(older.status).toBe(202);
      // The named version is the newer push: it replaces v1's copy.
      const newer = await create(named);
      expect(newer.status).toBe(202);
      expect(newer.body.scopeId).not.toBe(older.body.scopeId);
      expect(jobs.jobs.get(`fork:${newer.body.scopeId}`)?.spec.versionId).toBe(named);
      // And v1, whose id sorts after it, is the older one.
      const refused = await create(version.v1);
      expect(refused.status).toBe(409);
      expect(refused.body.detail).toMatch(/superseded/);
      await pumpToDone();
      expect((await create(named)).status).toBe(201);
    });

    /**
     * An API over the same jobs whose next call of `method` on the directory throws, as a dropped call
     * does: on its way there, or (`answerLost`) once it has committed, on the answer's way back.
     */
    const adminDrops = (method: string, opts: { answerLost?: boolean } = {}) => {
      let armed = true;
      const admin = new Proxy(dir.admin, {
        get: (a, key) => {
          if (key === method && armed) {
            return async (...args: unknown[]) => {
              armed = false;
              if (opts.answerLost) await (Reflect.get(a, key) as (...xs: unknown[]) => Promise<unknown>).apply(a, args);
              throw new Error(`${method} was dropped on its way`);
            };
          }
          const v: unknown = Reflect.get(a, key);
          return typeof v === 'function' ? v.bind(a) : v;
        },
      });
      const host = new Proxy(dir, {
        get: (h, key) => {
          if (key === 'admin') return admin;
          const v: unknown = Reflect.get(h, key);
          return typeof v === 'function' ? v.bind(h) : v;
        },
      });
      return createControlPlaneApi({ ...apiOptions, host, copyJobs: jobs });
    };

    /** Pause one poll after it read the scope but before the directory compare-and-set. */
    const heldKeepAlive = () => {
      const reached = deferred();
      const release = deferred();
      let armed = true;
      const admin = new Proxy(dir.admin, {
        get: (a, key) => {
          const method: unknown = Reflect.get(a, key);
          if (key === 'keepAlivePendingScopeCopy') return async (...args: Parameters<typeof dir.admin.keepAlivePendingScopeCopy>) => {
            if (armed) {
              armed = false;
              reached.resolve();
              await release.promise;
            }
            return (method as typeof dir.admin.keepAlivePendingScopeCopy).apply(a, args);
          };
          return typeof method === 'function' ? method.bind(a) : method;
        },
      });
      const host = new Proxy(dir, {
        get: (h, key) => key === 'admin' ? admin : Reflect.get(h, key),
      });
      return { api: createControlPlaneApi({ ...apiOptions, host, copyJobs: jobs }), reached: reached.promise, release: release.resolve };
    };

    it('a finish whose renewal throws outright settles its move and discards its stage, as a refused one does', async () => {
      const renewDrops = () => adminDrops('renewScopeScriptCopy');
      const entriesOf = async (sid: ScopeId, moveId: string) => (await ledger(sid)).filter((e) => e.startsWith(`${moveId}:`));

      // A fork: done, its pages staged in v1's script.
      const sid = (await pushBg('bg-23', 'v1')).body.scopeId;
      await pumpToDone();
      const fork = jobs.jobs.get(`fork:${sid}`)!;
      expect(await noStage('v1', sid)).not.toEqual([]);
      // A copy's end, answered as one (`finishRefusal`): 409, naming the fault.
      const dropped = await pushBg('bg-23', 'v1', { poll: true }, renewDrops());
      expect(dropped.status).toBe(409);
      expect(reason(dropped)).toMatch(/background copy failed with 500 while it was finished/);
      expect(jobs.jobs.has(fork.spec.id)).toBe(false);
      expect(await entriesOf(sid, fork.spec.moveId)).toEqual([`${fork.spec.moveId}:destination:retained`]);
      expect(await noStage('v1', sid)).toEqual([]);
      // Its row is expired, so the next create reaps it at once.
      expect(Date.parse((await dir.admin.getScopeRecord(staff, t, sid))!.expiresAt!)).toBeLessThanOrEqual(Date.now());

      // A carry: the same, while the preview keeps serving what it served.
      const pid = (await pushBg('bg-24', 'v1')).body.scopeId;
      await pumpToDone();
      const { hostname: h } = (await pushBg('bg-24', 'v1', { poll: true })).body;
      expect((await pushBg('bg-24', 'v2')).status).toBe(202);
      await pumpToDone();
      const carry = jobs.jobs.get(`carry:${pid}`)!;
      expect(await noStage('v2', pid)).not.toEqual([]);
      expect((await pushBg('bg-24', 'v2', { poll: true }, renewDrops())).status).toBe(409);
      expect(jobs.jobs.has(carry.spec.id)).toBe(false);
      expect((await entriesOf(pid, carry.spec.moveId)).sort()).toEqual(
        [`${carry.spec.moveId}:destination:retained`, `${carry.spec.moveId}:source:retained`],
      );
      expect(await noStage('v2', pid)).toEqual([]);
      expect(await served(h)).toEqual({ ref: refOf.get(version.v1), bodies: rows });
    });

    it("a finish whose load meets a fault is that copy's end: 409 naming it, recorded once, and the next poll is told it is gone", async () => {
      const failing = (ref: string, sid: ScopeId): Hook => async (r, s) => {
        if (r === ref && s === sid) throw new Error('the destination went away under the load');
      };
      const faultsOf = async (sid: ScopeId) => (await dir.admin.listOpsFailures(staff, { scopeId: sid })).filter((f) => (f.status ?? 0) >= 500);

      // A fork: its restore retries, records the fault as the restore's, and the finish answers it.
      const sid = (await pushBg('bg-31', 'v1')).body.scopeId;
      await pumpToDone();
      hooks.restore = failing(refOf.get(version.v1)!, sid);
      try {
        const failed = await poll('bg-31', 'v1');
        expect(failed.status).toBe(409);
        expect(reason(failed)).toMatch(/background copy failed with 500 while it was finished: .*went away under the load/);
      } finally {
        delete hooks.restore;
      }
      await vi.waitFor(async () => expect((await faultsOf(sid)).map((f) => f.stage)).toEqual(['restore']));
      expect(jobs.jobs.has(`fork:${sid}`)).toBe(false);
      expect(await noStage('v1', sid)).toEqual([]);
      expect(reason(await poll('bg-31', 'v1'))).toMatch(/is no longer running/);

      // A carry: the finish records it itself.
      const made = (await pushBg('bg-32', 'v1')).body.scopeId;
      await pumpToDone();
      const { hostname: h } = (await poll('bg-32', 'v1')).body;
      expect((await pushBg('bg-32', 'v2')).status).toBe(202);
      await pumpToDone();
      hooks.restore = failing(refOf.get(version.v2)!, made);
      try {
        const failed = await poll('bg-32', 'v2');
        expect(failed.status).toBe(409);
        expect(reason(failed)).toMatch(/background copy failed with 500 while it was finished/);
      } finally {
        delete hooks.restore;
      }
      await vi.waitFor(async () => expect((await faultsOf(made)).map((f) => [f.stage, f.vertical])).toEqual([['finish', slug]]));
      expect(jobs.jobs.has(`carry:${made}`)).toBe(false);
      expect(await noStage('v2', made)).toEqual([]);
      expect(await served(h)).toEqual({ ref: refOf.get(version.v1), bodies: rows });
      expect(reason(await poll('bg-32', 'v2'))).toMatch(/is no longer running/);
    });

    it("a fault after a finish's bind landed is the served preview's, answered as itself, and the next poll finds it served", async () => {
      // A fork whose hostname binding is dropped once its bind has landed.
      const sid = (await pushBg('bg-35', 'v1')).body.scopeId;
      await pumpToDone();
      const after = await pushBg('bg-35', 'v1', { poll: true }, adminDrops('bindHostname'));
      expect(after.status).toBe(500);
      expect(reason(after) ?? '').not.toMatch(/background copy failed/);
      expect((await dir.admin.getScopeRecord(staff, t, sid))?.verticalVersionId).toBe(version.v1);
      const made = await poll('bg-35', 'v1');
      expect(made.status).toBe(200);
      expect(await served(made.body.hostname)).toEqual({ ref: refOf.get(version.v1), bodies: rows });

      // A carry whose switches' re-assert, after the bind, is dropped.
      expect((await pushBg('bg-35', 'v2')).status).toBe(202);
      await pumpToDone();
      const carried = await pushBg('bg-35', 'v2', { poll: true }, adminDrops('reassertSystemSwitches'));
      expect(carried.status).toBe(500);
      expect(reason(carried) ?? '').not.toMatch(/background copy failed/);
      expect((await poll('bg-35', 'v2')).status).toBe(200);
      expect(await served(made.body.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: rows });
    });

    it("a fork a job finishes counts its deadline from the latest call, during the copy and once it lands", async () => {
      const expiry = async (sid: ScopeId) => Date.parse((await dir.admin.getScopeRecord(staff, t, sid))!.expiresAt!);
      const hour = 3_600_000;
      const started = await pushBg('bg-36', 'v1', { ttlHours: 1 });
      expect(started.status).toBe(202);
      const sid = started.body.scopeId;
      // The TTL ran out while the copy runs: a poll keeps the preview alive.
      await dir.admin.setScopeExpiresAt(staff, t, sid, new Date(Date.now() - 1).toISOString());
      expect((await poll('bg-36', 'v1')).status).toBe(202);
      expect(await expiry(sid)).toBeGreaterThan(Date.now() + hour - 60_000);
      // A deadline still near this call's is left alone: each write is audited.
      const near = new Date(Date.now() + hour - 60_000).toISOString();
      await dir.admin.setScopeExpiresAt(staff, t, sid, near);
      expect((await pushBg('bg-36', 'v1', { ttlHours: 1, poll: true })).status).toBe(202);
      expect(await expiry(sid)).toBe(Date.parse(near));
      // And once more by the time the copy is done: the finish counts it from its own call.
      await pumpToDone();
      await dir.admin.setScopeExpiresAt(staff, t, sid, new Date(Date.now() - 1).toISOString());
      const made = await pushBg('bg-36', 'v1', { ttlHours: 1, poll: true });
      expect(made.status).toBe(201);
      expect((await dir.admin.getScopeRecord(staff, t, sid))?.status).toBe('active');
      expect(await expiry(sid)).toBeGreaterThan(Date.now() + hour - 60_000);

      // Its twin: a fork whose deadline outlasts its copy lands with that deadline still ahead.
      const longer = await pushBg('bg-41', 'v1', { ttlHours: 2 });
      expect(longer.status).toBe(202);
      await pumpToDone();
      expect((await pushBg('bg-41', 'v1', { ttlHours: 2, poll: true })).status).toBe(201);
      expect(await expiry(longer.body.scopeId)).toBeGreaterThan(Date.now() + 2 * hour - 60_000);
    });

    it('two overlapping 202 polls extend and audit a lapsed preview deadline only once', async () => {
      const sid = (await pushBg('bg-keepalive-race', 'v1', { ttlHours: 1 })).body.scopeId;
      const old = new Date(Date.now() - 60_000).toISOString();
      await dir.admin.setScopeExpiresAt(staff, t, sid, old);
      const before = (await dir.admin.auditLog(staff, { scopeId: sid, action: 'setScopeExpiresAt' })).length;
      const held = heldKeepAlive();
      const first = pushBg('bg-keepalive-race', 'v1', { ttlHours: 1, poll: true }, held.api);
      await held.reached;
      expect((await pushBg('bg-keepalive-race', 'v1', { ttlHours: 1, poll: true })).status).toBe(202);
      held.release();
      expect((await first).status).toBe(202);
      expect(Date.parse((await dir.admin.getScopeRecord(staff, t, sid))!.expiresAt!)).toBeGreaterThan(Date.now());
      expect((await dir.admin.auditLog(staff, { scopeId: sid, action: 'setScopeExpiresAt' })).length).toBe(before + 1);
    });

    it('a poll delayed past a failed fork settlement leaves its lapsed deadline in place', async () => {
      const sid = (await pushBg('bg-keepalive-settle', 'v1', { ttlHours: 1 })).body.scopeId;
      const old = new Date(Date.now() - 60_000).toISOString();
      await dir.admin.setScopeExpiresAt(staff, t, sid, old);
      const before = (await dir.admin.auditLog(staff, { scopeId: sid, action: 'setScopeExpiresAt' })).length;
      const held = heldKeepAlive();
      const poll = pushBg('bg-keepalive-settle', 'v1', { ttlHours: 1, poll: true }, held.api);
      await held.reached;
      const move = jobs.jobs.get(`fork:${sid}`)!.spec.moveId;
      const entry = (await dir.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid }))
        .find((e) => e.moveId === move)!;
      await dir.admin.settleScopeScriptCopy(staff, t, sid, entry.scriptRef, move, 'retained');
      held.release();
      expect((await poll).status).toBe(202);
      expect((await dir.admin.getScopeRecord(staff, t, sid))!.expiresAt).toBe(old);
      expect((await dir.admin.auditLog(staff, { scopeId: sid, action: 'setScopeExpiresAt' })).length).toBe(before);
    });

    const refusesLapsedKeepAlive = async (tag: string, changeMove: (sid: ScopeId, move: string) => Promise<void>) => {
      const prodHost = hostOf.get((await served(prodHostname)).ref)!;
      await prodHost.restoreScopeLocal(prod, notes(...rows));
      const started = await pushBg(tag, 'v1', { ttlHours: 1 });
      expect(started.status).toBe(202);
      const sid = started.body.scopeId;
      const move = jobs.jobs.get(`fork:${sid}`)!.spec.moveId;
      const old = new Date(Date.now() - 60_000).toISOString();
      await dir.admin.setScopeExpiresAt(staff, t, sid, old);
      const before = (await dir.admin.auditLog(staff, { scopeId: sid, action: 'setScopeExpiresAt' })).length;
      await changeMove(sid, move);
      expect((await pushBg(tag, 'v1', { ttlHours: 1, poll: true })).status).toBe(202);
      expect((await dir.admin.getScopeRecord(staff, t, sid))?.expiresAt).toBe(old);
      expect((await dir.admin.auditLog(staff, { scopeId: sid, action: 'setScopeExpiresAt' })).length).toBe(before);
    };

    it('a 202 poll does not renew a preview when one move entry has an expired lease', async () => {
      await refusesLapsedKeepAlive('bg-keepalive-expired', async (sid, move) => {
        await dir.admin.recordScopeScriptCopy(staff, t, sid, `version-${ulid().toLowerCase()}`, move,
          { role: 'source', leaseMs: 1 });
        await new Promise((r) => setTimeout(r, 5));
      });
    });

    it('a 202 poll does not renew a preview when a sweep claimed one move entry', async () => {
      await refusesLapsedKeepAlive('bg-keepalive-claimed', async (sid, move) => {
        await dir.admin.recordScopeScriptCopy(staff, t, sid, `version-${ulid().toLowerCase()}`, move,
          { role: 'source', leaseMs: 1 });
        await new Promise((r) => setTimeout(r, 5));
        expect((await dir.admin.claimExpiredScopeScriptCopies(staff, {
          now: new Date().toISOString(), leaseUntil: new Date(Date.now() + 60_000).toISOString(),
          owner: 'sweep:keep-alive', limit: 1000,
        })).map((copy) => copy.moveId)).toContain(move);
      });
    });

    it('a 202 poll does not renew a preview when one move entry is settled', async () => {
      await refusesLapsedKeepAlive('bg-keepalive-mixed', async (sid, move) => {
        await dir.admin.recordScopeScriptCopy(staff, t, sid, `version-${ulid().toLowerCase()}`, move,
          { role: 'source' });
        const entry = (await dir.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid }))
          .find((copy) => copy.moveId === move && copy.role === 'destination')!;
        await dir.admin.settleScopeScriptCopy(staff, t, sid, entry.scriptRef, move, 'retained');
      });
    });

    it('a fork bind that committed but lost its answer has landed: the preview is answered, not abandoned', async () => {
      const sid = (await pushBg('bg-37', 'v1')).body.scopeId;
      await pumpToDone();
      const made = await pushBg('bg-37', 'v1', { poll: true }, adminDrops('bindScopeVersion', { answerLost: true }));
      expect(made.status).toBe(201);
      const row = await dir.admin.getScopeRecord(staff, t, sid);
      expect(row).toMatchObject({ status: 'active', verticalVersionId: version.v1 });
      expect(Date.parse(row!.expiresAt!)).toBeGreaterThan(Date.now() + 3_600_000);
      expect(await served(made.body.hostname)).toEqual({ ref: refOf.get(version.v1), bodies: rows });
      // Its twin: a bind dropped before it committed is the copy's end, and the row is expired.
      const other = (await pushBg('bg-38', 'v1')).body.scopeId;
      await pumpToDone();
      const dropped = await pushBg('bg-38', 'v1', { poll: true }, adminDrops('bindScopeVersion'));
      expect(dropped.status).toBe(409);
      expect(reason(dropped)).toMatch(/background copy failed with 500 while it was finished/);
      expect(Date.parse((await dir.admin.getScopeRecord(staff, t, other))!.expiresAt!)).toBeLessThanOrEqual(Date.now());
    });

    it('a poll that listed the row before another call finished the copy is answered the served preview', async () => {
      // A fork: the slow poll lists the row while it is provisioning, and is held at its read of the
      // job until another poll has finished the fork and forgotten it.
      const sid = (await pushBg('bg-39', 'v1')).body.scopeId;
      await pumpToDone();
      const slow = holding('before-get', () => `fork:${sid}`);
      const late = pushBg('bg-39', 'v1', { poll: true }, slow.api);
      await slow.there;
      const made = await poll('bg-39', 'v1');
      expect(made.status).toBe(201);
      slow.release();
      const answered = await late;
      expect(answered.status).toBe(200);
      expect(answered.body.scopeId).toBe(sid);

      // A carry: the same, while the row it listed is still bound to the version it replaces.
      expect((await pushBg('bg-39', 'v2')).status).toBe(202);
      await pumpToDone();
      const slower = holding('before-get', () => `carry:${sid}`);
      const later = pushBg('bg-39', 'v2', { poll: true }, slower.api);
      await slower.there;
      expect((await poll('bg-39', 'v2')).status).toBe(200);
      slower.release();
      expect((await later).status).toBe(200);
      expect(await served(made.body.hostname)).toEqual({ ref: refOf.get(version.v2), bodies: rows });
    });

    it('a carry whose bind landed but whose job was never forgotten is answered the preview, never finished again', async () => {
      const sid = (await pushBg('bg-33', 'v1')).body.scopeId;
      await pumpToDone();
      const { hostname: h } = (await poll('bg-33', 'v1')).body;
      expect((await pushBg('bg-33', 'v2')).status).toBe(202);
      await pumpToDone();
      const done = jobs.jobs.get(`carry:${sid}`)!;
      expect(done.status).toBe('done');
      expect((await poll('bg-33', 'v2')).status).toBe(200);
      expect(jobs.jobs.has(done.spec.id)).toBe(false);
      // The forget was lost: the done record is back, its claim run out, then still held.
      for (const claimedUntil of [undefined, Date.now() + 60_000]) {
        jobs.jobs.set(done.spec.id, { ...done, ...(claimedUntil ? { claimedUntil } : {}) });
        const again = await poll('bg-33', 'v2');
        expect(again.status).toBe(200);
        expect(again.body.scopeId).toBe(sid);
        expect(jobs.jobs.has(done.spec.id)).toBe(false);
        expect(await served(h)).toEqual({ ref: refOf.get(version.v2), bodies: rows });
      }
      // Its twin: a done carry the preview does not serve yet is claimed and finished.
      expect((await pushBg('bg-33', 'v3')).status).toBe(202);
      await pumpToDone();
      expect((await poll('bg-33', 'v3')).status).toBe(200);
      expect(await served(h)).toEqual({ ref: refOf.get(version.v3), bodies: rows });
    });

    it('a fork never loads a source that was carried to another script and wiped while it was read', async () => {
      const prodRef = (await served(prodHostname)).ref;
      const prodHost = hostOf.get(prodRef)!;
      // What a staff rebind or adopt of the source leaves where the fork reads it.
      const wipeProd = () => prodHost.restoreScopeLocal(
        prod, carriedAwayDump({ to: 'carry-vert-elsewhere', at: new Date().toISOString() }), { sourceScopeId: prod, exact: true },
      );
      try {
        // Wiped while the job copies: what it reads from then on is the tombstone, and its finish
        // refuses it.
        const started = await pushBg('bg-25', 'v1');
        expect(started.status).toBe(202);
        const sid = started.body.scopeId;
        await wipeProd();
        await pumpToDone();
        const read = jobs.jobs.get(`fork:${sid}`)!;
        expect(read.status).toBe('done');
        expect(dumpMetaValue(read.done!.meta, CARRIED_AWAY_KEY)).not.toBeNull();
        const refused = await poll('bg-25', 'v1');
        expect(refused.status).toBe(412);
        expect(reason(refused)).toMatch(/carried to another script and wiped while it was copied/);
        expect(jobs.jobs.has(`fork:${sid}`)).toBe(false);
        expect(await noStage('v1', sid)).toEqual([]);
        expect((await dir.admin.getScopeRecord(staff, t, sid))?.status).toBe('provisioning');
        // Wiped before the fork begins: the one page it reads in its request is refused there.
        const early = await pushBg('bg-25', 'v1');
        expect(early.status).toBe(412);
        expect(reason(early)).toMatch(/carried to another script and wiped/);
        // And for a caller without async, whose fork moves every page in its request.
        const whole = await bg.request(`/verticals/${slug}/previews`, {
          method: 'POST',
          headers: auth,
          body: JSON.stringify({ tag: 'bg-25', versionId: version.v1, sourceScopeId: prod }),
        });
        expect(whole.status).toBe(412);
      } finally {
        await prodHost.restoreScopeLocal(prod, notes(...rows));
      }
      // Its twin: the same source, whole, forks.
      expect((await pushBg('bg-25', 'v1')).status).toBe(202);
      await pumpToDone();
      const made = await poll('bg-25', 'v1');
      expect(made.status).toBe(201);
      expect(await served(made.body.hostname)).toEqual({ ref: refOf.get(version.v1), bodies: rows });
    });

    it('an older push never reaps or forks while a newer one replaces its fork, whichever moment it calls in', async () => {
      const prodRef = (await served(prodHostname)).ref;
      // v3 replacing v1's fork is held: after it forgot v1's job and expired its row, before the reap
      // (its read of the row's jobs there); and after it reaped that row and provisioned its own,
      // before its own job is stored (its first page's read of prod).
      const moments = [
        { tag: 'bg-19', hold: (old: ScopeId) => {
          const h = holding('get', () => `carry:${old}`);
          return { api: h.api, there: h.there, release: h.release, done: () => {} };
        } },
        { tag: 'bg-20', hold: () => {
          const h = holdFirst((ref, sid) => ref === prodRef && sid === prod);
          hooks.export = h.hook;
          return { api: bg, there: h.reached, release: h.release, done: () => void delete hooks.export };
        } },
      ];
      for (const { tag, hold } of moments) {
        const old = (await pushBg(tag, 'v1')).body.scopeId;
        expect(jobs.jobs.get(`fork:${old}`)?.status).toBe('copying');
        const held = hold(old);
        try {
          const replacing = pushBg(tag, 'v3', {}, held.api);
          await held.there;
          // The older push's poll is superseded, and leaves every row as it is.
          const before = (await rowsFor(tag)).map((s) => s.id);
          const polled = await poll(tag, 'v1');
          expect(polled.status).toBe(409);
          expect(reason(polled)).toMatch(/superseded/);
          // A create of a push older than v3 is superseded before it acts.
          const stale = await pushBg(tag, 'v2');
          expect(stale.status).toBe(409);
          expect(reason(stale)).toMatch(/newer push \(version \w+\) to preview .* called within the last 15 min, so this push .* was superseded/);
          expect((await rowsFor(tag)).map((s) => s.id)).toEqual(before);
          held.release();
          const newer = await replacing;
          expect(newer.status).toBe(202);
          expect(newer.body.scopeId).not.toBe(old);
        } finally {
          held.done();
        }
        // The newer push lands, on its own code.
        await pumpToDone();
        const made = await poll(tag, 'v3');
        expect(made.status).toBe(201);
        expect(await served(made.body.hostname)).toEqual({ ref: refOf.get(version.v3), bodies: rows });
        expect((await rowsFor(tag)).map((s) => s.id)).toEqual([made.body.scopeId]);
      }
    });

    /** An API over jobs of its own, whose clock the test moves (`clock.skew`, ms): for the mark's hold. */
    const clockedPlane = () => {
      const clock = { skew: 0 };
      const store = memoryCopyJobs(
        { clientForRef: async (ref) => (hostOf.has(ref) ? clientFor(ref) : undefined), admin: dir.admin, now: () => Date.now() + clock.skew },
        { stepMs: 0 },
      );
      const plane = createControlPlaneApi({ ...apiOptions, copyJobs: store });
      return {
        clock,
        store,
        call: (tag: string, v: keyof typeof version, extra: object = {}) => pushBg(tag, v, extra, plane),
        settle: async () => {
          for (let i = 0; i < 200 && [...store.jobs.values()].some((j) => j.status === 'copying'); i++) await store.pump();
        },
      };
    };

    it("an older version is taken again once the newer push's mark has run out, and on another preview at any time", async () => {
      const { clock, call, settle } = clockedPlane();
      expect((await call('bg-21', 'v3')).status).toBe(202);
      await settle();
      const made = await call('bg-21', 'v3', { poll: true });
      expect(made.status).toBe(201);
      // A re-preview of v1 straight after is superseded, there and only there.
      const early = await call('bg-21', 'v1');
      expect(early.status).toBe(409);
      expect(reason(early)).toMatch(/called within the last 15 min, so .* was superseded.*taken again 15 min after a newer push's last call/);
      expect((await call('bg-22', 'v1')).status).toBe(202);
      await settle();
      expect((await call('bg-22', 'v1', { poll: true })).status).toBe(201);
      // Once the mark's hold has run out, v1 is taken like any other create: its carry runs, and lands.
      clock.skew = 15 * 60_000 + 1;
      expect((await call('bg-21', 'v1')).status).toBe(202);
      await settle();
      expect((await call('bg-21', 'v1', { poll: true })).status).toBe(200);
      expect(await served(made.body.hostname)).toEqual({ ref: refOf.get(version.v1), bodies: rows });

      // A copy that outlasts the hold its first call took: the poll that finishes it is the push's
      // last call, and holds the mark from there.
      clock.skew = 0;
      expect((await call('bg-26', 'v3')).status).toBe(202);
      clock.skew = 15 * 60_000 + 1;
      await settle();
      const long = await call('bg-26', 'v3', { poll: true });
      expect(long.status).toBe(201);
      const after = await call('bg-26', 'v1');
      expect(after.status).toBe(409);
      expect(reason(after)).toMatch(/superseded/);
      // And 15 min after that poll, v1 is taken.
      clock.skew += 15 * 60_000 + 1;
      expect((await call('bg-26', 'v1')).status).toBe(202);
      await settle();
      expect((await call('bg-26', 'v1', { poll: true })).status).toBe(200);
      expect(await served(long.body.hostname)).toEqual({ ref: refOf.get(version.v1), bodies: rows });
    });

    it("a refresh replaces whatever is there but a newer push's live copy, which it refuses as any create does", async () => {
      const { clock, store, call, settle } = clockedPlane();
      // A newer push's fork, still copying once the mark's hold has run out.
      const forking = await call('bg-29', 'v3');
      expect(forking.status).toBe(202);
      clock.skew = 15 * 60_000 + 1;
      const older = await call('bg-29', 'v1', { refresh: true });
      expect(older.status).toBe(409);
      expect(reason(older)).toMatch(/newer push \(version \w+\) to preview 'bg-29' is copying its data, so this push .* was superseded/);
      expect(store.jobs.get(`fork:${forking.body.scopeId}`)?.status).toBe('copying');
      // That push's own refresh replaces it.
      const fresh = await call('bg-29', 'v3', { refresh: true });
      expect(fresh.status).toBe(202);
      expect(fresh.body.scopeId).not.toBe(forking.body.scopeId);
      await settle();
      expect((await call('bg-29', 'v3', { poll: true })).status).toBe(201);

      // A newer push's carry, the same.
      clock.skew = 0;
      expect((await call('bg-30', 'v1')).status).toBe(202);
      await settle();
      const { scopeId: sid } = (await call('bg-30', 'v1', { poll: true })).body;
      expect((await call('bg-30', 'v3')).status).toBe(202);
      clock.skew = 15 * 60_000 + 1;
      const stale = await call('bg-30', 'v1', { refresh: true });
      expect(stale.status).toBe(409);
      expect(reason(stale)).toMatch(/is copying its data, so this push .* was superseded/);
      expect(store.jobs.get(`carry:${sid}`)?.status).toBe('copying');
      expect((await dir.admin.getScopeRecord(staff, t, sid))?.status).toBe('active');
      const renewed = await call('bg-30', 'v3', { refresh: true });
      expect(renewed.status).toBe(202);
      expect(renewed.body.scopeId).not.toBe(sid);
      await settle();
      expect((await call('bg-30', 'v3', { poll: true })).status).toBe(201);
    });

    it("a newer push's job that failed, or was left unfinished past its lease, holds no older version off", async () => {
      const { clock, store, call, settle } = clockedPlane();
      // A newer push's fork that fails past its deadline.
      const started = await call('bg-27', 'v3');
      expect(started.status).toBe(202);
      const id = `fork:${started.body.scopeId}`;
      const fork = store.jobs.get(id)!;
      store.jobs.set(id, { ...fork, spec: { ...fork.spec, deadline: Date.now() - 1 } });
      await store.pump(id);
      expect(store.jobs.get(id)?.status).toBe('failed');
      // Within the newer push's hold an older version is superseded, on the mark.
      expect(reason(await call('bg-27', 'v1'))).toMatch(/called within the last 15 min/);
      // Past it, the failed job holds nothing off: v1 is taken, and lands.
      clock.skew = 15 * 60_000 + 1;
      expect((await call('bg-27', 'v1')).status).toBe(202);
      await settle();
      expect((await call('bg-27', 'v1', { poll: true })).status).toBe(201);

      // A newer push's carry, done and never finished: while the lease its last step renewed lasts,
      // it is finishing, and holds an older version off past the mark's hold too.
      clock.skew = 0;
      expect((await call('bg-28', 'v1')).status).toBe(202);
      await settle();
      const { scopeId: sid, hostname: h } = (await call('bg-28', 'v1', { poll: true })).body;
      expect((await call('bg-28', 'v3')).status).toBe(202);
      await settle();
      const carry = store.jobs.get(`carry:${sid}`)!;
      expect(carry.status).toBe('done');
      clock.skew = 15 * 60_000 + 1;
      const finishing = await call('bg-28', 'v2');
      expect(finishing.status).toBe(409);
      expect(reason(finishing)).toMatch(/newer push \(version \w+\) to preview 'bg-28' is finishing its copy, so this push .* was superseded/);
      // Past that lease, it holds nothing off: v2 replaces it, and lands.
      store.jobs.set(carry.spec.id, { ...carry, updatedAt: Date.now() - carry.spec.leaseMs - 1 });
      expect((await call('bg-28', 'v2')).status).toBe(202);
      expect(store.jobs.get(`carry:${sid}`)?.spec.versionId).toBe(version.v2);
      await settle();
      expect((await call('bg-28', 'v2', { poll: true })).status).toBe(200);
      expect(await served(h)).toEqual({ ref: refOf.get(version.v2), bodies: rows });
    });

    it('a job left copying past its deadline with no step to fail it is failed by the next call that reads it', async () => {
      // A fork whose steps stopped: nothing pumps it again.
      const started = await pushBg('bg-34', 'v1');
      expect(started.status).toBe(202);
      const sid = started.body.scopeId;
      const id = `fork:${sid}`;
      const job = jobs.jobs.get(id)!;
      expect(await noStage('v1', sid)).not.toEqual([]);
      /** The job as it would be had it started `ms` earlier: its whole window moved back. */
      const earlier = (ms: number) => ({ ...job, spec: { ...job.spec, startedAt: job.spec.startedAt - ms, deadline: job.spec.deadline - ms } });
      const toDeadline = job.spec.deadline - Date.now();
      // Within a lease of its deadline, its next step still fails it there: the call waits.
      jobs.jobs.set(id, earlier(toDeadline + 1));
      expect((await poll('bg-34', 'v1')).status).toBe(202);
      // Past that, it has lost its steps: the call fails it, as its step would have.
      jobs.jobs.set(id, earlier(toDeadline + job.spec.leaseMs + 1_000));
      const failed = await poll('bg-34', 'v1');
      expect(failed.status).toBe(409);
      expect(reason(failed)).toMatch(/background copy failed with 504: the copy of scope \w+ ran past its \d+ min limit/);
      expect(jobs.jobs.has(id)).toBe(false);
      expect(await noStage('v1', sid)).toEqual([]);
      await vi.waitFor(async () => {
        expect((await dir.admin.listOpsFailures(staff, { scopeId: sid })).map((f) => [f.stage, f.status])).toEqual([['copy', 504]]);
      });
      // A new create forks afresh.
      expect((await pushBg('bg-34', 'v1')).status).toBe(202);
      await pumpToDone();
      expect((await poll('bg-34', 'v1')).status).toBe(201);

      // Long before its deadline, a job whose last step is more than a lease old has stopped too.
      const idle = await pushBg('bg-40', 'v1');
      expect(idle.status).toBe(202);
      const idleId = `fork:${idle.body.scopeId}`;
      const stopped = jobs.jobs.get(idleId)!;
      jobs.jobs.set(idleId, { ...stopped, updatedAt: Date.now() - stopped.spec.leaseMs + 60_000 });
      expect((await poll('bg-40', 'v1')).status).toBe(202);
      jobs.jobs.set(idleId, { ...stopped, updatedAt: Date.now() - stopped.spec.leaseMs - 1_000 });
      const stalled = await poll('bg-40', 'v1');
      expect(stalled.status).toBe(409);
      expect(reason(stalled)).toMatch(/background copy failed with 504: the copy of scope \w+ made no progress for 30 min/);
      expect(jobs.jobs.has(idleId)).toBe(false);
      expect(await noStage('v1', idle.body.scopeId)).toEqual([]);
    });
  });

  describe('a move onto a serving script is refused when the store it writes to has changed since it was read', () => {
    /** An app of its own on the real namespaces: v1's script, and the serving script its installs are moved onto. */
    const movable = async (name: string, ...bodies: string[]) => movableFrom(name, 'v1', ...bodies);
    /** `at` 'v3': the version the installs run has no script of its own, so the serving script holds them already. */
    const movableFrom = async (name: string, at: 'v1' | 'v3', ...bodies: string[]) => {
      const app = `${name}-vert`;
      const stable = stableDeploymentRefFor(app);
      hostOf.set(stable, hostFor('v3'));
      await dir.admin.registerVertical(staff, { slug: app, name, source: 'cli', ownerTenant: t });
      const refs = new Map<string, string>();
      for (const label of ['1.0.0', '1.1.0']) {
        const id = ulid();
        const ref = `${app}-${id.toLowerCase()}`;
        const manifest = {
          version: label, entry: 'worker.js', compatibilityDate: '2025-01-01', doClasses: ['ScopeDO'],
          bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
          digests: { manifest: `m-${label}`, permission: 'p', migration: 'g' }, registry: { permissions: [], roles: [], entityGrants: [] },
        };
        await dir.admin.publishVersion(staff, await heldVersion({
          id, verticalSlug: app, version: label, manifestDigest: `m-${label}`, permissionDigest: 'p', migrationDigest: 'g',
          deploymentRef: at === 'v3' && label === '1.0.0' ? null : ref, manifestJson: JSON.stringify(manifest),
        }));
        hostOf.set(ref, hostFor('v1'));
        refs.set(id, ref);
      }
      const [from, to] = [...refs.keys()] as [string, string];
      const planeOn = (more: Partial<ControlPlaneApiOptions> = {}) => createControlPlaneApi({
        ...apiOptions, ...more,
        resolveVerticalVersion: async (s, id) => (s === app && refs.has(id) && !(at === 'v3' && id === from) ? clientFor(refs.get(id)!) : undefined),
        ...(at === 'v3' ? { resolveVertical: async (s: string) => (s === app ? clientFor(stable) : undefined) } : {}),
      });
      const plane = planeOn();
      const promote = () => plane.request(`/verticals/${app}/channels/prod/promote`, { method: 'POST', headers: auth, body: JSON.stringify({ versionId: to }) });
      const promoted = await promote();
      expect(promoted.status, await promoted.clone().text()).toBe(200);
      const install = async (...rows: string[]) => {
        const id = scopeId.parse(ulid());
        await dir.provisionScope(staff, { tenantId: t, scopeId: id, vertical: app });
        await dir.admin.activateScope(staff, t, id);
        await dir.admin.bindScopeVersion(staff, t, id, from);
        await dir.admin.setScopeServingRef(staff, t, id, null);
        await hostFor(at).restoreScopeLocal(id, notes(...rows));
        return id;
      };
      const sid = await install(...bodies);
      return {
        sid, from, to, stable,
        adopt: (more?: Partial<ControlPlaneApiOptions>) => (more ? planeOn(more) : plane).request(`/tenants/${t}/scopes/${sid}/adopt-serving`, { method: 'POST', headers: auth, body: '{}' }),
        promote, install,
        bodies: async (id = sid) => bodiesIn(await hostFor('v3').exportScopeLocal(id)),
        record: async (id = sid) => {
          const r = await dir.admin.getScopeRecord(staff, t, id);
          return { servingRef: r?.servingRef ?? null, versionId: r?.verticalVersionId };
        },
      };
    };
    /** A move begins while another is open, as one does whose lease has run out while its request goes on. */
    const movesTogether = () => {
      const real = dir.admin.recordScopeScriptCopy.bind(dir.admin);
      vi.spyOn(dir.admin, 'recordScopeScriptCopy').mockImplementation((actor, tenant, scope, ref, move, { unlessMoving: _, ...rest } = {}) =>
        real(actor, tenant, scope, ref, move, rest));
    };
    afterEach(() => {
      vi.restoreAllMocks();
      paged = false;
      for (const k of Object.keys(hooks) as (keyof typeof hooks)[]) delete hooks[k];
    });

    // Held right before its load, past every check of its own: only the store can refuse it there. A copy that
    // takes several pages meets this sooner: the first one's stage refuses the second (#2450).
    it('a second move that lands first, and what is written after it, stand', async () => {
      const w = await movable('late-whole', 'first');
      movesTogether();
      let first: Response | undefined;
      hooks.restore = async (_ref, sid) => {
        if (sid !== w.sid) return;
        delete hooks.restore;
        first = await w.adopt();
        await runInDurableObject(env.PC_V3_SCOPE.get(env.PC_V3_SCOPE.idFromName(w.sid)), (o) => {
          (o as unknown as { sql: SqlStorage }).sql.exec("INSERT INTO pv_notes (id, body) VALUES ('later', 'written after the first')");
        });
      };
      const late = await w.adopt();
      expect(first?.status, await first?.clone().text()).toBe(200);
      expect(late.status, await late.clone().text()).toBe(412);
      expect(await w.bodies()).toEqual(['first', 'written after the first']);
      expect(await w.record()).toEqual({ servingRef: w.stable, versionId: w.to });
    });

    // Its load is what the late move read, and only its bind and a person's write come after.
    it('a second move that binds after the late one read its copy, and what is written after it, stand', async () => {
      const w = await movable('late-bound', 'first');
      movesTogether();
      const loaded = deferred();
      const bind = deferred();
      hooks.restored = async (_ref, sid) => {
        if (sid !== w.sid) return;
        delete hooks.restored;
        loaded.resolve();
        await bind.promise;
      };
      const first = w.adopt();
      await loaded.promise;
      hooks.restore = async (_ref, sid) => {
        if (sid !== w.sid) return;
        delete hooks.restore;
        bind.resolve();
        expect((await first).status).toBe(200);
        await runInDurableObject(env.PC_V3_SCOPE.get(env.PC_V3_SCOPE.idFromName(w.sid)), (o) => {
          (o as unknown as { sql: SqlStorage }).sql.exec("INSERT INTO pv_notes (id, body) VALUES ('later', 'written after the first')");
        });
      };
      const late = await w.adopt();
      expect(late.status, await late.clone().text()).toBe(412);
      expect(await w.bodies()).toEqual(['first', 'written after the first']);
      expect(await w.record()).toEqual({ servingRef: w.stable, versionId: w.to });
    });

    it.each([['whole', false], ['a page at a time', true]] as const)('read %s: a load that lands there between the read and the restore refuses the move, and the next one while no move accounts for it', async (_how, pages) => {
      const old = pages ? pagesOf('first') : ['first'];
      const w = await movable(`loaded-between-${pages ? 'paged' : 'whole'}`, ...old);
      paged = pages;
      hooks.export = async (ref, sid) => {
        if (sid !== w.sid) return;
        delete hooks.export;
        await hostFor('v3').restoreScopeLocal(w.sid, notes('another load'), { loadStamp: ulid() });
      };
      expect((await w.adopt()).status).toBe(412);
      expect(await w.bodies()).toEqual(['another load']);
      expect(await stagedIn(hostFor('v3'), w.sid)).toEqual([]);
      expect(await w.record()).toEqual({ servingRef: null, versionId: w.from });
      expect((await w.adopt()).status).toBe(409);
      expect([await w.bodies(), await w.record()]).toEqual([['another load'], { servingRef: null, versionId: w.from }]);
      // Emptied, it goes through.
      const { loadStamp } = await hostFor('v3').loadMarkerLocal(w.sid);
      expect(await hostFor('v3').wipeCarriedLocal(w.sid, loadStamp, { to: 'elsewhere', at: '2026-10-03T00:00:00.000Z' })).toBe(true);
      const moved = await w.adopt();
      expect(moved.status, await moved.clone().text()).toBe(200);
      expect(await w.bodies()).toEqual(old);
      expect(await w.record()).toEqual({ servingRef: w.stable, versionId: w.to });
    });

    const copiesIn = (sid: ScopeId) => dir.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid });
    /** How often a move of `sid` began to read its source. */
    const copiesOf = (sid: ScopeId, since: number) =>
      reads.slice(since).filter((r) => r.sid === sid && (r.page === 'whole' || r.page === null)).length;

    describe.each([['whole', false], ['a page at a time', true]] as const)('one store at both ends, read %s', (_how, pages) => {
      const old = pages ? pagesOf('first') : ['first'];
      const kind = pages ? 'paged' : 'whole';

      it('the first move is made, and a promote moves every such install', async () => {
        const w = await movableFrom(`one-store-${kind}`, 'v3', ...old);
        const others = [await w.install('second'), await w.install('third')];
        paged = pages;
        const since = reads.length;
        const moved = await w.adopt();
        expect(moved.status, await moved.clone().text()).toBe(200);
        // The stamp its own export wrote is no write to the source.
        expect(copiesOf(w.sid, since)).toBe(1);
        // The copy that is served is the only one there is: nothing names it as one to wipe.
        expect((await copiesIn(w.sid)).filter((c) => c.role === 'source')).toEqual([]);
        expect(await w.bodies()).toEqual(old);
        const promoted = await w.promote();
        expect(promoted.status, await promoted.clone().text()).toBe(200);
        expect(await Promise.all(others.map((id) => w.bodies(id)))).toEqual([['second'], ['third']]);
        for (const id of [w.sid, ...others]) expect(await w.record(id)).toEqual({ servingRef: w.stable, versionId: w.to });
      });

      it('a write between the read and the load is in the copy that is served', async () => {
        const w = await movableFrom(`one-store-written-${kind}`, 'v3', ...old);
        paged = pages;
        hooks.restore = async (_ref, sid) => {
          if (sid !== w.sid) return;
          delete hooks.restore;
          await runInDurableObject(env.PC_V3_SCOPE.get(env.PC_V3_SCOPE.idFromName(sid)), (o) => {
            (o as unknown as { sql: SqlStorage }).sql.exec("INSERT INTO pv_notes (id, body) VALUES ('later', 'late')");
          });
        };
        const moved = await w.adopt();
        expect(moved.status, await moved.clone().text()).toBe(200);
        expect([...(await w.bodies())].sort()).toEqual([...old, 'late'].sort());
        expect(await stagedIn(hostFor('v3'), w.sid)).toEqual([]);
        expect(await w.record()).toEqual({ servingRef: w.stable, versionId: w.to });
      });
    });

    /** A person's write into the copy the scope is moved off, and an operator's restore of it. */
    const personWrites = (sid: ScopeId) =>
      runInDurableObject(env.PC_V1_SCOPE.get(env.PC_V1_SCOPE.idFromName(sid)), (o) => {
        (o as unknown as { sql: SqlStorage }).sql.exec("INSERT INTO pv_notes (id, body) VALUES (hex(randomblob(8)), 'late')");
      });
    const operatorRestores = (sid: ScopeId) =>
      hostFor('v1').restoreScopeLocal(sid, notes('late'), { sourceScopeId: sid, exact: true, loadStamp: ulid() }).then(() => undefined);

    describe.each([['whole', false], ['a page at a time', true]] as const)('its source, read %s', (_how, pages) => {
      const old = pages ? pagesOf('first') : ['first'];
      const kind = pages ? 'paged' : 'whole';
      it.each([
        ['a write before the load', 'restore', personWrites, [...old, 'late']],
        ['a write after the load', 'restored', personWrites, [...old, 'late']],
        ["an operator's restore", 'restore', operatorRestores, ['late']],
      ] as const)('%s is in the copy that is served', async (what, when, act, served) => {
        const w = await movable(`source-${kind}-${what.replace(/\W+/g, '-')}`, ...old);
        paged = pages;
        hooks[when] = async (_ref: string, sid: ScopeId) => {
          if (sid !== w.sid) return;
          delete hooks[when];
          await act(sid);
        };
        const since = reads.length;
        const moved = await w.adopt();
        expect(moved.status, await moved.clone().text()).toBe(200);
        expect([...(await w.bodies())].sort()).toEqual([...served].sort());
        expect(copiesOf(w.sid, since)).toBe(2);
        expect(await stagedIn(hostFor('v3'), w.sid)).toEqual([]);
        expect(await w.record()).toEqual({ servingRef: w.stable, versionId: w.to });
      });

      it('the new copy does no work of its own between two tries, and the move goes through', async () => {
        const w = await movable(`copy-at-work-${kind}`, ...old);
        await runInDurableObject(env.PC_V1_SCOPE.get(env.PC_V1_SCOPE.idFromName(w.sid)), (o) => {
          (o as unknown as { sql: SqlStorage }).sql.exec(
            `INSERT INTO _substrat_attachments VALUES ('a1', 'item', 'i1', 'note.txt', 'text/plain', 4, 'x', 'internal', 'p', '2026-01-01T00:00:00.000Z')`,
          );
        });
        paged = pages;
        hooks.restored = async (_ref, sid) => {
          if (sid !== w.sid) return;
          delete hooks.restored;
          await personWrites(sid); // the first try's source changed, so a second is made
        };
        // The extraction its load queued.
        const worker = new CloudflareScopeHost({
          scope: env.PC_V3_SCOPE, controlPlane: env.PC_CONTROL_PLANE, secretBox, attachmentExtractors: defaultAttachmentExtractors(),
        });
        const work = () => worker.runDueJobs(t, w.sid, { limit: 100 });
        let copies = 0;
        let said: unknown;
        hooks.export = async (_ref, sid) => {
          if (sid === w.sid && ++copies === 2) said = await work().catch((e: unknown) => e);
        };
        const moved = await w.adopt();
        expect(moved.status, await moved.clone().text()).toBe(200);
        expect([copies, String(said)]).toEqual([2, expect.stringMatching(/no longer the one served/)]);
        expect([...(await w.bodies())].sort()).toEqual([...old, 'late'].sort());
        expect((await work()).attempted).toBeGreaterThan(0);
      });

      it('one written to after every copy refuses the move and is served as it was; one left alone is copied once', async () => {
        const w = await movable(`source-${kind}-busy`, ...old);
        paged = pages;
        hooks.restored = async (_ref, sid) => {
          if (sid === w.sid) await personWrites(sid);
        };
        const since = reads.length;
        const refused = await w.adopt();
        expect(refused.status).toBe(409);
        expect(await refused.text()).toMatch(/nothing was moved or bound.*fewer people work in it/);
        expect(copiesOf(w.sid, since)).toBe(3);
        expect(await w.record()).toEqual({ servingRef: null, versionId: w.from });
        const kept = [...old, 'late', 'late', 'late'];
        expect([...bodiesIn(await hostFor('v1').exportScopeLocal(w.sid))].sort()).toEqual([...kept].sort());
        expect(await stagedIn(hostFor('v3'), w.sid)).toEqual([]);

        delete hooks.restored;
        const quiet = reads.length;
        expect((await w.adopt()).status).toBe(200);
        expect(copiesOf(w.sid, quiet)).toBe(1);
        expect([...(await w.bodies())].sort()).toEqual([...kept].sort());
      });
    });

    // The store refuses a load past the lease in its own words; the directory, a route change past it, in
    // the one sentence it has for every condition of a bind.
    it.each([
      ['before its load', 'restore', "the copy move's lease ran out before its restore; nothing was loaded"],
      ['before its route change', 'restored', 'scope binding changed; reload the scope and retry'],
    ] as const)('a move that outlasts its lease %s binds nothing, and the next one moves it at once', async (_when, hook, why) => {
      const old = pagesOf('first');
      const w = await movable(`lease-${hook}`, ...old);
      paged = true;
      const copyLeaseMs = 1_000;
      hooks[hook] = async (_ref: string, sid: ScopeId) => {
        if (sid !== w.sid) return;
        delete hooks[hook];
        await new Promise((r) => setTimeout(r, copyLeaseMs + 50));
      };
      const lapsed = await w.adopt({ copyLeaseMs });
      const text = await lapsed.text();
      expect(lapsed.status, text).toBe(412);
      expect(text).toContain(why);
      expect(await w.record()).toEqual({ servingRef: null, versionId: w.from });
      expect(await stagedIn(hostFor('v3'), w.sid)).toEqual([]);
      const moved = await w.adopt();
      expect(moved.status, await moved.clone().text()).toBe(200);
      expect(await w.bodies()).toEqual(old);
    });

    describe('the clock of a lease', () => {
      beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: Date.now() }));
      afterEach(() => void vi.useRealTimers());
      const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

      it('starts again with every copy: three that take more than one lease together land', async () => {
        const w = await movable('lease-each', 'first');
        let loads = 0;
        hooks.restored = async (_ref, sid) => {
          if (sid !== w.sid) return;
          later(SCOPE_COPY_LEASE_MS * 0.6);
          if (++loads < 3) await personWrites(sid);
        };
        const moved = await w.adopt();
        expect(moved.status, await moved.clone().text()).toBe(200);
        expect(loads).toBe(3);
        expect(await w.bodies()).toEqual(['first', 'late', 'late']);
      });

      it.each([['before its load', 'restore'], ['before its route change', 'restored']] as const)('one that runs out %s is an install the promote names, and the others move', async (_when, hook) => {
        const w = await movable(`lease-promote-${hook}`, 'first');
        const other = await w.install('second');
        hooks[hook] = async (_ref: string, sid: ScopeId) => {
          if (sid === w.sid) later(SCOPE_COPY_LEASE_MS + 1_000);
        };
        const promoted = await w.promote();
        const text = await promoted.text();
        expect(promoted.status, text).toBe(200);
        expect((JSON.parse(text) as { installsNotMoved?: unknown }).installsNotMoved).toEqual([
          { scopeId: w.sid, reason: expect.stringMatching(/took longer than a move may, so it is served as it was/), intact: true },
        ]);
        expect(await w.record()).toEqual({ servingRef: null, versionId: w.from });
        expect(await w.record(other)).toEqual({ servingRef: w.stable, versionId: w.to });
      });
    });

    it('a promote names an install no copy of which held still, and moves the others', async () => {
      const w = await movable('never-still', ...pagesOf('first'));
      const other = await w.install('second');
      paged = true;
      hooks.page = async (_ref, sid) => {
        if (sid === w.sid) await personWrites(sid);
      };
      const promoted = await w.promote();
      const text = await promoted.text();
      expect(promoted.status, text).toBe(200);
      expect((JSON.parse(text) as { installsNotMoved?: unknown }).installsNotMoved).toEqual([
        { scopeId: w.sid, reason: expect.stringMatching(/written to while it was being copied, so it is served as it was: .*try again/), intact: true },
      ]);
      expect(await w.record()).toEqual({ servingRef: null, versionId: w.from });
      expect(await w.record(other)).toEqual({ servingRef: w.stable, versionId: w.to });
      expect(await w.bodies(other)).toEqual(['second']);
      expect(await stagedIn(hostFor('v3'), w.sid)).toEqual([]);
    });

    // A move that leaves a rollback point takes a snapshot of its source between the load and the flip.
    it('a snapshot of the source is no write to it', async () => {
      const w = await movable('source-snapshot', 'first');
      const before = await hostFor('v1').loadMarkerLocal(w.sid);
      await hostFor('v1').snapshotScopeLocal(w.sid, scopeId.parse(ulid()));
      expect(await hostFor('v1').loadMarkerLocal(w.sid)).toEqual(before);
    });
  });

  describe('a promote a later promote overtakes while it moves an install', () => {
    /** An app of its own on the real namespaces: v1's script, and the serving script the installs are moved onto. */
    const raced = async (name: string) => {
      const app = `${name}-vert`;
      const stable = stableDeploymentRefFor(app);
      hostOf.set(stable, hostFor('v3'));
      await dir.admin.registerVertical(staff, { slug: app, name, source: 'cli', ownerTenant: t });
      const ids: string[] = [];
      for (const label of ['1.0.0', '1.1.0', '1.2.0']) {
        const id = ulid();
        const manifest = {
          version: label, entry: 'worker.js', compatibilityDate: '2025-01-01', doClasses: ['ScopeDO'],
          bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
          digests: { manifest: `m-${label}`, permission: 'p', migration: 'g' }, registry: { permissions: [], roles: [], entityGrants: [] },
        };
        await dir.admin.publishVersion(staff, await heldVersion({
          id, verticalSlug: app, version: label, manifestDigest: `m-${label}`, permissionDigest: 'p', migrationDigest: 'g',
          deploymentRef: `${app}-${id.toLowerCase()}`, manifestJson: JSON.stringify(manifest),
        }));
        hostOf.set(`${app}-${id.toLowerCase()}`, hostFor('v1'));
        ids.push(id);
      }
      const plane = createControlPlaneApi({
        ...apiOptions,
        resolveVerticalVersion: async (s, id) => (s === app && ids.includes(id) ? clientFor(`${app}-${id.toLowerCase()}`) : undefined),
      });
      const install = async (body: string) => {
        const sid = scopeId.parse(ulid());
        await dir.provisionScope(staff, { tenantId: t, scopeId: sid, vertical: app });
        await dir.admin.activateScope(staff, t, sid);
        await dir.admin.bindScopeVersion(staff, t, sid, ids[0]!);
        await hostFor('v1').restoreScopeLocal(sid, notes(body));
        return sid;
      };
      const promote = (id: string) => plane.request(`/verticals/${app}/channels/prod/promote`, { method: 'POST', headers: auth, body: JSON.stringify({ versionId: id }) });
      return { app, stable, a: ids[1]!, b: ids[2]!, install, promote };
    };

    it('names both kinds of install, and the later one made again serves them with their data', async () => {
      const w = await raced('overtaken');
      const legacy = await w.install('legacy');
      const routed = await w.install('v1 copy');
      await dir.admin.setScopeServingRef(staff, t, routed, w.stable);
      await hostOf.get(w.stable)!.restoreScopeLocal(routed, notes('routed'));
      let later: Response | undefined;
      hooks.restored = async (_ref, sid) => {
        if (sid !== legacy) return;
        delete hooks.restored;
        later = await w.promote(w.b);
      };
      const res = await w.promote(w.a);
      expect(later?.status, await later?.clone().text()).toBe(200);
      // The one that is being moved is left to that move, and the later promote is to be made again for it.
      expect(await later!.json()).toMatchObject({ installsNotMoved: [{ scopeId: legacy, intact: true, reason: expect.stringContaining('promote this version again') }] });
      expect(res.status, await res.clone().text()).toBe(200);
      expect(await res.json()).toMatchObject({
        versionId: w.b,
        installsNotMoved: [{ scopeId: legacy, overtaken: true }, { scopeId: routed, overtaken: true }],
      });
      expect(await (await w.promote(w.b)).json()).not.toHaveProperty('installsNotMoved');
      for (const [sid, body] of [[legacy, 'legacy'], [routed, 'routed']] as const) {
        expect(await dir.admin.getScopeRecord(staff, t, sid)).toMatchObject({ servingRef: w.stable, verticalVersionId: w.b });
        expect(bodiesIn(await hostOf.get(w.stable)!.exportScopeLocal(sid))).toEqual([body]);
      }
    });
  });
});
