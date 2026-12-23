import { describe, expect, it } from 'vitest';
import { platformActorId, scopeId, tenantId, type PlatformActorId, type TenantId } from '@substrat-run/contracts';
import { DIRECTORY_LAKE_DATASET_NAMES, ulid, type DirectoryLakeRow, type ScopeHost } from '@substrat-run/kernel';

/** K-70: what the directory-outbox suite needs of an adapter. */
export interface DirectoryLakeFixture {
  host: ScopeHost;
  cleanup(): Promise<void>;
  /**
   * Make the host's `SecretBox` refuse (or again accept) every unwrap, as a box without the directory's
   * key does, so an opening of the admin archive throws. Without it the suite skips that case.
   */
  breakBox?(broken: boolean): void;
}

const newTenant = async (host: ScopeHost, staff: PlatformActorId): Promise<TenantId> => {
  const t = tenantId.parse(ulid());
  await host.admin.createTenant(staff, { id: t, slug: `lake-${t.toLowerCase()}`, name: 'Directory lake test' });
  return t;
};

/** Every queued row, oldest first. The directory may be shared with other files, so cases filter. */
const queued = async (host: ScopeHost, staff: PlatformActorId): Promise<DirectoryLakeRow[]> =>
  host.admin.directoryOutbox!(staff, 10_000);

/**
 * K-70 (tenants × time data leaves the objects): the directory's outbox to the lake holds on both
 * adapters. Capture is off until switched on, a captured row is queued in the same transaction as
 * the change that wrote it, and only rows the caller confirms leave the outbox. Every case switches
 * capture off again, because a hosted directory is shared by the files of one run.
 */
export function directoryLakeContractSuite(adapterName: string, makeFixture: () => Promise<DirectoryLakeFixture>): void {
  describe(`directory outbox to the lake (K-70) [${adapterName}]`, () => {
    it('queues nothing while off; switched on, queues each admin row with its change, and acks only what it is told', async () => {
      const { host, cleanup } = await makeFixture();
      const staff = platformActorId.parse(ulid());
      try {
        const before = await newTenant(host, staff);
        expect((await queued(host, staff)).filter((r) => r.tenantId === before)).toEqual([]);

        const on = await host.admin.setDirectoryLakeCapture!(staff, ['admin_log']);
        expect(on.enabled).toEqual(['admin_log']);
        expect(on.current.map((c) => c.dataset)).toEqual(['admin_log']);
        const t = await newTenant(host, staff);

        const [created] = await host.admin.auditLog(staff, { tenantId: t, action: 'createTenant' });
        const rows = await queued(host, staff);
        const mine = rows.filter((r) => r.tenantId === t);
        expect(mine.map((r) => [r.dataset, r.rowKey, r.kind])).toEqual([['admin_log', created!.id, 'createTenant']]);
        expect(JSON.parse(mine[0]!.row)).toMatchObject({ id: created!.id, action: 'createTenant', tenant_id: t });
        // The switch's own admin row is written after its triggers, in the same transaction.
        expect(rows.some((r) => r.kind === 'setDirectoryLakeCapture')).toBe(true);

        const upTo = mine[0]!.seq!;
        // A row the sink refused stays, whatever else the same acknowledgement clears.
        await host.admin.ackDirectoryOutbox!(staff, upTo, 'test:refused', [upTo]);
        expect((await queued(host, staff)).filter((r) => r.seq! <= upTo).map((r) => r.seq)).toEqual([upTo]);
        const acked = await host.admin.ackDirectoryOutbox!(staff, upTo, 'test:batch');
        expect(acked).toBeGreaterThanOrEqual(1);
        expect((await queued(host, staff)).filter((r) => r.seq! <= upTo)).toEqual([]);
        const receipts = (await host.admin.auditLog(staff, { action: 'drainDirectoryOutbox', actor: staff })).map((r) => r.after);
        expect(receipts).toContainEqual(expect.objectContaining({ acked, upToSeq: upTo, ref: 'test:batch' }));
        expect(receipts).toContainEqual(expect.objectContaining({ upToSeq: upTo, ref: 'test:refused', kept: 1 }));

        expect((await host.admin.setDirectoryLakeCapture!(staff, [])).disabled).toEqual(['admin_log']);
        const after = await newTenant(host, staff);
        expect((await queued(host, staff)).filter((r) => r.tenantId === after)).toEqual([]);
      } finally {
        await host.admin.setDirectoryLakeCapture!(staff, []);
        await cleanup();
      }
    });

    it('records every opening of the admin archive, also one that opens nothing and one that throws', async () => {
      const { host, cleanup, breakBox } = await makeFixture();
      const staff = platformActorId.parse(ulid());
      try {
        const owner = `tenant:${await newTenant(host, staff)}`;
        const [sealed] = await host.admin.sealAdminArchive!(staff, [{ owner, plaintext: '{"id":"x"}' }]);
        const cell = { owner, keyId: sealed!.keyId, ciphertext: sealed!.ciphertext };
        expect(await host.admin.openAdminArchive!(staff, [cell])).toEqual(['{"id":"x"}']);
        expect(await host.admin.openAdminArchive!(staff, [{ ...cell, owner: 'platform' }])).toEqual([null]);
        const counts = [1, 0];
        if (breakBox) {
          breakBox(true);
          await expect(host.admin.openAdminArchive!(staff, [cell])).rejects.toThrow();
          breakBox(false);
          counts.push(0);
        }
        const rows = await host.admin.accessLog(staff, { actor: staff, method: 'openAdminArchive' });
        expect(rows.map((r) => r.resultCount)).toEqual(counts);
      } finally {
        await cleanup();
      }
    });

    it('hands an admin row whole only when asked, seals it under its owner\'s archive key, and shreds an owner for good, audited', async () => {
      const { host, cleanup } = await makeFixture();
      const staff = platformActorId.parse(ulid());
      try {
        await host.admin.setDirectoryLakeCapture!(staff, ['admin_log']);
        const t = await newTenant(host, staff);
        const mine = async (whole?: boolean) =>
          (await host.admin.directoryOutbox!(staff, 10_000, whole ? { whole: true } : undefined)).filter((r) => r.tenantId === t);
        expect((await mine())[0]).not.toHaveProperty('whole');
        const [row] = await mine(true);
        expect(JSON.parse(row!.whole!)).toMatchObject({ action: 'createTenant', tenant_id: t });

        // One key per owner, minted on first use and kept: two seals of one owner name the same key.
        const owner = `tenant:${t}`;
        const [first, second] = await host.admin.sealAdminArchive!(staff, [{ owner, plaintext: row!.whole! }, { owner, plaintext: '{}' }]);
        expect(first!.ciphertext).not.toContain(t);
        expect(second!.keyId).toBe(first!.keyId);
        // K-70: what was sealed opens back with the directory's key, the way a prune proves a row before it goes.
        const cell = { owner, keyId: first!.keyId, ciphertext: first!.ciphertext };
        expect(await host.admin.openAdminArchive!(staff, [cell, { ...cell, owner: 'platform' }])).toEqual([row!.whole!, null]);

        expect(await host.admin.shredAdminArchive!(staff, owner)).toEqual({ existed: true });
        expect(await host.admin.openAdminArchive!(staff, [cell])).toEqual([null]);
        // A shredded owner is never minted a key again.
        expect(await host.admin.sealAdminArchive!(staff, [{ owner, plaintext: '{}' }])).toEqual([null]);
        const receipts = await host.admin.auditLog(staff, { action: 'shredAdminArchive', actor: staff });
        expect(receipts.map((r) => r.after)).toEqual([{ owner, keyDestroyed: true, tombstoned: true }]);
        await expect(host.admin.shredAdminArchive!(staff, t)).rejects.toThrow('not an archive owner');

        // The owner's rule (2026-12-17): a tenant's archive lives as long as the tenant, and goes with its reap.
        const gone = await newTenant(host, staff);
        expect(await host.admin.sealAdminArchive!(staff, [{ owner: `tenant:${gone}`, plaintext: '{}' }])).not.toEqual([null]);
        await host.admin.setTenantStatus(staff, gone, 'deleting');
        await host.admin.reapTenant(staff, gone);
        expect(await host.admin.sealAdminArchive!(staff, [{ owner: `tenant:${gone}`, plaintext: '{}' }])).toEqual([null]);
      } finally {
        await host.admin.setDirectoryLakeCapture!(staff, []);
        await cleanup();
      }
    });

    it('prunes nothing for a data set not capturing, not backfilled or (the admin log) not archived whole, and records no row when it pruned nothing', async () => {
      const { host, cleanup } = await makeFixture();
      const staff = platformActorId.parse(ulid());
      // A cut far in the past: this case asserts the refusals and the no-op, and never deletes a
      // row another case of a shared directory reads.
      const before = '2000-01-01T00:00:00.000Z';
      try {
        expect(await host.admin.pruneDirectoryLakeWindow!(staff, 'admin_log', before, 10)).toEqual({ pruned: 0, refused: 'not-capturing' });
        await host.admin.setDirectoryLakeCapture!(staff, ['admin_log']);
        expect(await host.admin.pruneDirectoryLakeWindow!(staff, 'admin_log', before, 10)).toEqual({ pruned: 0, refused: 'not-backfilled' });
        const [state] = await host.admin.directoryLakeCapture!(staff);
        await host.admin.advanceDirectoryLakeBackfill!(staff, 'admin_log', { after: 0, next: state!.backfillUntil, done: true });
        // K-70: the lake holds the admin log's projections now, but not its rows whole.
        expect(await host.admin.pruneDirectoryLakeWindow!(staff, 'admin_log', before, 10)).toEqual({ pruned: 0, refused: 'not-archived' });
        await expect(host.admin.advanceDirectoryLakeArchiveBackfill!(staff, { after: 0, next: 1, done: true, archive: { since: 'x', until: 1 } }))
          .rejects.toThrow('archive is off');

        const on = await host.admin.setDirectoryLakeCapture!(staff, ['admin_log'], { archive: true });
        expect(on.archive).toBe('enabled');
        const archive = on.current[0]!.archive!;
        expect(archive).toMatchObject({ backfillAfter: 0, backfilledAt: null });
        // The walk hands each row whole for the seal, and its mark is its own.
        const read = await host.admin.directoryLakeBackfill!(staff, 'admin_log', 0, 1, { archive: true });
        expect(JSON.parse(read.rows[0]!.whole!)).toHaveProperty('action');
        // The page names the record it was read against, and only that record's walk takes it.
        const walk = { since: archive.since, until: archive.backfillUntil };
        expect(read.archive).toEqual(walk);
        await expect(host.admin.advanceDirectoryLakeArchiveBackfill!(staff, { after: 0, next: archive.backfillUntil, done: true, archive: { ...walk, until: walk.until - 1 } }))
          .rejects.toThrow('read the page again');
        const walked = await host.admin.advanceDirectoryLakeArchiveBackfill!(staff, { after: 0, next: archive.backfillUntil, done: true, archive: walk });
        expect(walked.backfilledAt).not.toBeNull();
        expect((await host.admin.directoryLakeCapture!(staff))[0]).toMatchObject({ backfillAfter: state!.backfillUntil, archive: { backfillAfter: archive.backfillUntil } });
        // K-70 (the owner, 2026-12-21): with every guard met, the admin log still goes only row by row, as verified.
        expect(await host.admin.pruneDirectoryLakeWindow!(staff, 'admin_log', before, 10)).toEqual({ pruned: 0, refused: 'not-verified' });
        expect(await host.admin.pruneDirectoryLakeWindow!(staff, 'admin_log', before, 10, { verified: [1] })).toEqual({ pruned: 0, refused: null });

        const switched = await host.admin.auditLog(staff, { action: 'setDirectoryLakeCapture', actor: staff });
        expect(switched.map((r) => (r.after as { archive?: string }).archive)).toContain('enabled');
        const receipts = await host.admin.auditLog(staff, { action: 'backfillAdminArchive', actor: staff });
        expect(receipts.map((r) => r.after)).toEqual([{ after: 0, next: archive.backfillUntil, done: true, archive: walk }]);
        expect(await host.admin.auditLog(staff, { action: 'pruneDirectoryLake', actor: staff })).toEqual([]);
      } finally {
        await host.admin.setDirectoryLakeCapture!(staff, []);
        await cleanup();
      }
    });

    it('censuses exactly the rows a prune to the cut would delete, keyed as the lake keys them, with the prune\'s verdict', async () => {
      // Read-only, so a cut just past this case's own row is safe in a shared directory.
      const { host, cleanup } = await makeFixture();
      const staff = platformActorId.parse(ulid());
      try {
        const t = await newTenant(host, staff);
        const [created] = await host.admin.auditLog(staff, { tenantId: t, action: 'createTenant' });
        const cut = new Date(Date.parse(created!.at) + 1).toISOString();
        let found: { seq?: number; rowKey: string; at: string } | undefined;
        let first: Awaited<ReturnType<NonNullable<typeof host.admin.directoryLakeCensus>>> | undefined;
        for (let after = 0; ;) {
          const page = await host.admin.directoryLakeCensus!(staff, 'admin_log', cut, after, 500);
          first ??= page;
          for (const r of page.rows) expect(r.at < cut).toBe(true);
          found ??= page.rows.find((r) => r.rowKey === created!.id);
          if (page.done || page.next === null) break;
          after = page.next;
        }
        expect(found).toEqual({ seq: expect.any(Number), rowKey: created!.id, at: created!.at });
        // K-70: asked whole, each admin row comes with its tenant and the row its archive seals.
        const whole = await host.admin.directoryLakeCensus!(staff, 'admin_log', cut, found!.seq! - 1, 1, { whole: true });
        expect(whole.rows[0]).toMatchObject({ seq: found!.seq, rowKey: created!.id, tenantId: t });
        expect(JSON.parse(whole.rows[0]!.whole!)).toMatchObject({ id: created!.id, action: 'createTenant', tenant_id: t });
        await expect(() => host.admin.directoryLakeCensus!(staff, 'access_log', cut, 0, 1, { whole: true })).rejects.toThrow('only admin_log');
        expect(first!.verdict).toMatchObject({ dataset: 'admin_log', cut, capturing: false, refused: 'not-capturing' });
        const reads = (await host.admin.accessLog(staff, { actor: staff, method: 'directoryLakeCensus' }))
          .map((r) => (typeof r.params === 'string' ? JSON.parse(r.params) : r.params));
        expect(reads).toContainEqual({ dataset: 'admin_log', until: cut, after: 0, limit: 500 });
        expect(reads).toContainEqual({ dataset: 'admin_log', until: cut, after: found!.seq! - 1, limit: 1, whole: true });
      } finally {
        await cleanup();
      }
    });

    // K-69 step 6 (owner decision 2026-12-21): a tenant's alarm prunes its own storage samples past
    // retention only after its meter reading of the day is committed and once the lake holds them.
    it('prunes a tenant\'s storage samples on its wake only after its reading of the day, and once the lake holds them', async () => {
      const { host, cleanup } = await makeFixture();
      const staff = platformActorId.parse(ulid());
      const datasets = ['scope_storage', 'scope_store_storage', 'scope_attachment_storage'] as const;
      try {
        const [t, other] = [await newTenant(host, staff), await newTenant(host, staff)];
        const old = new Date();
        old.setUTCMonth(old.getUTCMonth() - 14);
        for (const tenant of [t, other]) {
          const s = scopeId.parse(ulid());
          await host.provisionScope(staff, { tenantId: tenant, scopeId: s });
          await host.admin.activateScope(staff, tenant, s);
          await host.admin.recordScopeStorage!(staff, [{
            tenantId: tenant, scopeId: s, bytes: 1, readAt: old.toISOString(), stores: [{ binding: 'GRAPH', bytes: 2 }], attachments: 3,
          }]);
        }
        const samples = async (tenant: TenantId) => (await host.admin.listScopeStorage!(staff, { tenantId: tenant, since: '2000-01-01' })).length;
        const now = new Date().toISOString();
        const prune = () => host.admin.pruneTenantScopeStorage!(staff, { tenantId: t, at: now, limit: 500 });

        expect(await prune()).toEqual({ pruned: 0, refused: 'not-metered' });
        await host.admin.recordWokenMeterDay!(staff, { tenantId: t, at: now });
        expect(await prune()).toEqual({ pruned: 0, refused: 'not-capturing', dataset: 'scope_storage' });
        await host.admin.setDirectoryLakeCapture!(staff, [...datasets]);
        expect(await prune()).toEqual({ pruned: 0, refused: 'not-backfilled', dataset: 'scope_storage' });
        for (const state of await host.admin.directoryLakeCapture!(staff)) {
          await host.admin.advanceDirectoryLakeBackfill!(staff, state.dataset, { after: 0, next: state.backfillUntil, done: true });
        }
        expect(await samples(t)).toBe(1);
        // Its rows in all three tables, and only its own.
        const done = await prune();
        expect(done.refused).toBeNull();
        expect(done.pruned).toBeGreaterThanOrEqual(3);
        expect(await prune()).toEqual({ pruned: 0, refused: null });
        expect(await samples(t)).toBe(0);
        expect(await samples(other)).toBe(1);
      } finally {
        await host.admin.setDirectoryLakeCapture!(staff, []);
        await cleanup();
      }
    });

    // #4907's review: a sample written after capture began reaches the lake only through the outbox, so
    // until the sink confirms it the wake's prune refuses, and the pass's net (K-69) leaves its tables whole.
    it('keeps a past-retention sample queued after capture began, on the wake and in the pass\'s net, until the sink confirms it', async () => {
      const { host, cleanup } = await makeFixture();
      const staff = platformActorId.parse(ulid());
      const datasets = ['scope_storage', 'scope_store_storage', 'scope_attachment_storage'] as const;
      try {
        const t = await newTenant(host, staff);
        const s = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: t, scopeId: s });
        await host.admin.activateScope(staff, t, s);
        await host.admin.setDirectoryLakeCapture!(staff, [...datasets]);
        for (const state of await host.admin.directoryLakeCapture!(staff)) {
          await host.admin.advanceDirectoryLakeBackfill!(staff, state.dataset, { after: 0, next: state.backfillUntil, done: true });
        }
        const old = new Date();
        old.setUTCMonth(old.getUTCMonth() - 14);
        await host.admin.recordScopeStorage!(staff, [{
          tenantId: t, scopeId: s, bytes: 1, readAt: old.toISOString(), stores: [{ binding: 'GRAPH', bytes: 2 }], attachments: 3,
        }]);
        // Queued under the sample's own day, which the verdict compares with the horizon's.
        const mine = (await queued(host, staff)).filter((r) => r.tenantId === t);
        expect([...new Set(mine.map((r) => r.dataset))].sort()).toEqual([...datasets].sort());
        for (const r of mine) expect(r.at).toBe(old.toISOString().slice(0, 10));

        const samples = async () => (await host.admin.listScopeStorage!(staff, { tenantId: t, since: '2000-01-01' })).length;
        const now = new Date().toISOString();
        await host.admin.recordWokenMeterDay!(staff, { tenantId: t, at: now });
        const prune = () => host.admin.pruneTenantScopeStorage!(staff, { tenantId: t, at: now, limit: 500 });
        expect(await prune()).toEqual({ pruned: 0, refused: 'queued-before-window', dataset: 'scope_storage' });
        await host.admin.pruneScopeStorage!(staff, 500);
        expect(await samples()).toBe(1);

        await host.admin.ackDirectoryOutbox!(staff, mine.at(-1)!.seq!, 'test:samples');
        await host.admin.pruneScopeStorage!(staff, 500);
        expect(await samples()).toBe(0);
        expect(await prune()).toEqual({ pruned: 0, refused: null });
      } finally {
        await host.admin.setDirectoryLakeCapture!(staff, []);
        await cleanup();
      }
    });

    // #4907's review: the kernel refuses a backfill page read under an earlier capture of its data set; this
    // holds each adapter's pass-through of the page's `since`, which a page destructured to
    // `{ after, next, done }` would drop without a test going red.
    it('records a backfill page only against the capture it was read under', async () => {
      const { host, cleanup } = await makeFixture();
      const staff = platformActorId.parse(ulid());
      const capture = async () => (await host.admin.directoryLakeCapture!(staff)).find((c) => c.dataset === 'sweep_runs')!;
      // `since` is the switch's instant: a later switch must fall in a later millisecond.
      const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
      try {
        await host.admin.setDirectoryLakeCapture!(staff, ['sweep_runs']);
        const read = await capture();
        await tick();
        await host.admin.setDirectoryLakeCapture!(staff, []);
        await tick();
        await host.admin.setDirectoryLakeCapture!(staff, ['sweep_runs']);
        const now = await capture();
        expect(now.since).not.toBe(read.since);
        const page = { after: 0, next: now.backfillUntil, done: true };
        await expect(() => host.admin.advanceDirectoryLakeBackfill!(staff, 'sweep_runs', { ...page, since: read.since })).rejects.toThrow(
          /read the page again/,
        );
        expect((await capture()).backfilledAt).toBeNull();
        expect(await host.admin.advanceDirectoryLakeBackfill!(staff, 'sweep_runs', { ...page, since: now.since })).toMatchObject({
          backfilledAt: expect.any(String),
        });
      } finally {
        await host.admin.setDirectoryLakeCapture!(staff, []);
        await cleanup();
      }
    });

    it('builds every data set\'s capture against the tables this adapter creates, and backfills each in the outbox\'s shape', async () => {
      // The backfill and the capture of a data set both read its table as built, so a data set
      // whose table this adapter lacks, or spells differently, fails here and not on a real run.
      const { host, cleanup } = await makeFixture();
      const staff = platformActorId.parse(ulid());
      const operation = `contract.lake-${ulid().toLowerCase()}`;
      const unit = `contract-lake-${ulid().toLowerCase()}`;
      try {
        const on = await host.admin.setDirectoryLakeCapture!(staff, [...DIRECTORY_LAKE_DATASET_NAMES]);
        expect(on.current.map((c) => c.dataset).sort()).toEqual([...DIRECTORY_LAKE_DATASET_NAMES].sort());
        await host.admin.recordOpsFailure({ actor: staff, operation, message: 'lake capture' });
        await host.admin.recordSweepRun({ kind: 'connector', unit, outcome: 'ok' });
        const mine = (await queued(host, staff)).filter((r) => r.kind === operation || JSON.parse(r.row).unit === unit);
        expect(mine.map((r) => r.dataset).sort()).toEqual(['ops_failures', 'sweep_runs']);
        for (const dataset of DIRECTORY_LAKE_DATASET_NAMES) {
          const page = await host.admin.directoryLakeBackfill!(staff, dataset, 0, 2);
          expect(page.dataset).toBe(dataset);
          for (const r of page.rows) {
            expect(r).toMatchObject({ seq: null, dataset });
            expect(typeof JSON.parse(r.row)).toBe('object');
          }
        }
      } finally {
        await host.admin.setDirectoryLakeCapture!(staff, []);
        await cleanup();
      }
    });

    it('backfills rows written before capture, and records a backfill only while capturing and without a gap', async () => {
      const { host, cleanup } = await makeFixture();
      const staff = platformActorId.parse(ulid());
      try {
        const t = await newTenant(host, staff);
        const [created] = await host.admin.auditLog(staff, { tenantId: t, action: 'createTenant' });
        let found: DirectoryLakeRow | undefined;
        for (let after = 0; ;) {
          const page = await host.admin.directoryLakeBackfill!(staff, 'admin_log', after, 500);
          found ??= page.rows.find((r) => r.rowKey === created!.id);
          if (page.done || page.next === null) break;
          after = page.next;
        }
        expect(found).toMatchObject({ seq: null, dataset: 'admin_log', tenantId: t, kind: 'createTenant' });
        expect((await queued(host, staff)).filter((r) => r.tenantId === t)).toEqual([]);

        const page = { after: 0, next: 1, done: false };
        await expect(() => host.admin.advanceDirectoryLakeBackfill!(staff, 'admin_log', page)).rejects.toThrow(/not capturing/);
        await host.admin.setDirectoryLakeCapture!(staff, ['admin_log']);
        await expect(() => host.admin.advanceDirectoryLakeBackfill!(staff, 'admin_log', { after: 1, next: 2, done: true }))
          .rejects.toThrow(/resumes after rowid 0, not 1/);
        await host.admin.advanceDirectoryLakeBackfill!(staff, 'admin_log', page);
        expect(await host.admin.advanceDirectoryLakeBackfill!(staff, 'admin_log', { after: 1, next: 2, done: true }))
          .toMatchObject({ dataset: 'admin_log', backfillAfter: 2, backfilledAt: expect.any(String) });
        const receipts = await host.admin.auditLog(staff, { action: 'backfillDirectoryLake', actor: staff });
        expect(receipts.map((r) => r.after)).toEqual(expect.arrayContaining([expect.objectContaining({ dataset: 'admin_log', after: 1, next: 2, done: true })]));
      } finally {
        await host.admin.setDirectoryLakeCapture!(staff, []);
        await cleanup();
      }
    });
  });
}
