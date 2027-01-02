import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { nextOwedErasureAt, OWED_ERASURE_ALERT_MS, ulid, ulidFloor, webCryptoSecretBox } from '@substrat-run/kernel';
import { dataSubjectId, platformActorId, scopeId, tenantId, type OwedErasureList, type ScopeId, type SubjectShredOwed, type SubjectShredStatus, SHRED_STATUS_ERASED_NOTE, SHRED_STATUS_UNKNOWN_NOTE } from '@substrat-run/contracts';
import { ControlPlaneError, createControlPlaneApi, createR2BackupStore, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, type ScopeBackupStore } from '../src/index.js';
import { SCOPE_STORE_BINDING } from './held-manifest.js';
import { fakeBucket } from './fake-r2-bucket.js';

/**
 * #37: a subject erasure that cannot finish when it is asked for is owed by the platform. It is held
 * before anything is erased, answered `202` with its row, tried again by the scheduled pass until the
 * deployment holding the scope answers, and settled when it lands. A refusal met inside a try is a
 * copy's, never the request's, so it keeps the row; one of a real-no kind is reported at once. A row
 * names the person by the subject id alone.
 */
describe('a subject erasure the platform owes (#37)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const LATER = '9999-01-01T00:00:00.000Z';
  let scoped: ScopeId;
  /** A deployment's own words in its refusal, which may name anyone: never kept or mailed. */
  const WORDS = 'ada.lovelace@example.test';

  /** The deployment holding the scope: out of reach, reachable, or refusing outright. */
  const deployment = { state: 'unreachable' as 'unreachable' | 'reachable' | 'refusing' | 'forbidding', redacted: 0 };
  let app: ReturnType<typeof createControlPlaneApi>;

  const shred = (subject: string) => app.request(`/tenants/${t}/scopes/${scoped}/subjects/${subject}/shred`, { method: 'POST', headers: auth });
  const status = async (subject: string) =>
    (await (await app.request(`/tenants/${t}/scopes/${scoped}/subjects/${subject}/shred`, { headers: auth })).json()) as SubjectShredStatus;
  const owedList = async () => (await (await app.request(`/tenants/${t}/erasures/owed`, { headers: auth })).json()) as OwedErasureList;
  const sealedFor = async (subject: string) => {
    const [sealed] = await host.admin.sealSubjectPayloads(staff, t, scoped, [{ subjectId: subject, plaintext: 'private' }]);
    return () => host.admin.openSubjectPayloads(staff, t, scoped, [{ subjectId: subject, sealed: sealed! }]);
  };
  /** The scheduled pass, over this subject's due rows alone. */
  const pass = async (subject: string) =>
    app.retryOwedErasures({ actor: staff, due: (await host.admin.dueOwedErasures!(staff, LATER, 100)).filter((o) => o.subjectId === subject) });
  const triesOf = async (subject: string) =>
    (await host.admin.auditLog(staff, { tenantId: t, action: 'subjectShredOwed' }))
      .filter((e) => (e.after as { subjectId?: string }).subjectId === subject)
      .map((e) => (e.after as { outcome: string }).outcome);

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-owed-erasure-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)) });
    await host.admin.createTenant(staff, { id: t, slug: `owed-${t.toLowerCase()}`, name: 'Owed' });
    const slug = `owed-${ulid().toLowerCase().slice(-8)}`;
    await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
    const id = ulid();
    await host.admin.publishVersion(staff, {
      id, verticalSlug: slug, version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `${slug}-serving`,
      manifestJson: JSON.stringify({ version: '1.0.0', entry: 'worker.js', compatibilityDate: '2025-01-01', bindings: [SCOPE_STORE_BINDING], digests: { manifest: 'm', permission: 'p', migration: 'g' } }),
    });
    await host.admin.admitVersion(staff, id);
    await host.admin.setVerticalServing(staff, slug, { ref: `${slug}-serving`, versionId: id, doClasses: ['ScopeDO'], migrationTag: 'v1' }, null);
    scoped = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: scoped, vertical: slug });
    await host.admin.activateScope(staff, t, scoped);
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      resolveVerticalRef: async () => {
        if (deployment.state === 'unreachable') return undefined;
        return {
          // Keeps nobody's sign-in records.
          signInRecords: async () => ({ rows: {}, digest: '0'.repeat(64), empty: true, marks: { arrived: null, left: null }, ended: [], sites: [] }),
          redactSubject: async () => {
            if (deployment.state === 'refusing') throw new ControlPlaneError(404, `no scope here; ask ${WORDS}`);
            if (deployment.state === 'forbidding') throw new ControlPlaneError(403, 'forbidden');
            deployment.redacted += 1;
            return { events: 0, intents: 0, jobRuns: 0, idempotencyResults: 0, intentIds: [], vertical: { verticalRows: [], hookRows: [], unreachedEntities: [] } };
          },
        } as never;
      },
    });
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('is answered 202 and kept while the deployment is out of reach, tried at once on a second request, and finished by the pass', async () => {
    deployment.state = 'unreachable';
    const subject = dataSubjectId.parse(ulid());
    const opened = await sealedFor(subject);

    const first = await shred(subject);
    expect(first.status, await first.clone().text()).toBe(202);
    const owed = ((await first.json()) as SubjectShredOwed);
    expect(owed).toEqual({
      owed: { tenantId: t, scopeId: scoped, subjectId: subject, attempts: 1, firstAt: expect.any(String), nextAt: expect.any(String), reason: expect.stringContaining('502') },
      status: `/tenants/${t}/scopes/${scoped}/subjects/${subject}/shred`,
    });
    expect(Date.parse(owed.owed.nextAt) - Date.parse(owed.owed.firstAt)).toBeGreaterThanOrEqual(15 * 60_000);
    expect(await opened()).toEqual(['private']);
    expect(await status(subject)).toEqual({ state: 'owed', owed: owed.owed });

    // A second request: the same row, one try on, never a second row.
    const again = await shred(subject);
    expect(again.status).toBe(202);
    expect(((await again.json()) as SubjectShredOwed).owed).toMatchObject({ attempts: 2, firstAt: owed.owed.firstAt });
    expect((await owedList()).erasures.filter((e) => e.subjectId === subject)).toHaveLength(1);

    // The pass: still out of reach keeps it owed, a rung further on; reachable finishes it.
    expect(await pass(subject)).toMatchObject({ owed: 1, erased: 0 });
    expect((await owedList()).erasures.find((e) => e.subjectId === subject)).toMatchObject({ attempts: 3 });
    deployment.state = 'reachable';
    expect(await pass(subject)).toEqual({ erased: 1, settled: 0, owed: 0 });
    expect((await owedList()).erasures.filter((e) => e.subjectId === subject)).toEqual([]);
    expect(await opened()).toEqual([null]);
    expect(await status(subject)).toMatchObject({ state: 'done', receipt: { subjectId: subject, keyDestroyed: true, tombstoned: true } });
    expect(await triesOf(subject)).toEqual(['owed', 'owed', 'owed', 'done']);
  });

  it('a first try that lands answers the receipt and keeps nothing', async () => {
    deployment.state = 'reachable';
    const subject = dataSubjectId.parse(ulid());
    const res = await shred(subject);
    expect(res.status, await res.clone().text()).toBe(200);
    expect((await owedList()).erasures.filter((e) => e.subjectId === subject)).toEqual([]);
    expect(await triesOf(subject)).toEqual([]);
  });

  it("a first try that meets a copy's 404 stays owed and is reported at once: the refusal is not the request's", async () => {
    deployment.state = 'refusing';
    const subject = dataSubjectId.parse(ulid());
    const opened = await sealedFor(subject);
    const res = await shred(subject);
    expect(res.status, await res.clone().text()).toBe(202);
    expect(((await res.json()) as SubjectShredOwed).owed).toMatchObject({ attempts: 1, reason: expect.stringMatching(/^404: /) });
    expect(await opened()).toEqual(['private']);
    const reports = (await host.admin.listOpsFailures(staff, { tenantId: t })).filter((f) => f.message.includes(subject));
    expect(reports).toEqual([expect.objectContaining({ stage: 'refused', status: 404 })]);
    // The row, its admin row and the failure carry the status and the platform's phrase, never the deployment's words.
    await pass(subject);
    const kept = JSON.stringify([await owedList(), await host.admin.auditLog(staff, { tenantId: t, action: 'subjectShredOwed' }), reports]);
    expect(kept).toContain(subject);
    expect(kept).not.toContain(WORDS);
  });

  it('a retry that meets a real no keeps the erasure owed and reports it once; the next good try lands', async () => {
    deployment.state = 'unreachable';
    const subject = dataSubjectId.parse(ulid());
    const opened = await sealedFor(subject);
    expect((await shred(subject)).status).toBe(202);
    const reports = async () => (await host.admin.listOpsFailures(staff, { tenantId: t })).filter((f) => f.message.includes(subject));

    deployment.state = 'forbidding';
    expect(await pass(subject)).toMatchObject({ owed: 1, settled: 0 });
    expect((await owedList()).erasures.filter((e) => e.subjectId === subject)).toMatchObject([{ attempts: 2, reason: expect.stringMatching(/^403: /) }]);
    expect(await reports()).toEqual([expect.objectContaining({ operation: 'subject-erasure', stage: 'refused', status: 403, scopeId: scoped })]);
    expect(await pass(subject)).toMatchObject({ owed: 1 });
    // A request on the owed row whose copy answers the same: still owed, one try on, the same report.
    const asked = await shred(subject);
    expect(asked.status, await asked.clone().text()).toBe(202);
    expect(((await asked.json()) as SubjectShredOwed).owed).toMatchObject({ attempts: 4, reason: expect.stringMatching(/^403: /) });
    expect(await reports()).toHaveLength(1);

    deployment.state = 'reachable';
    expect(await pass(subject)).toMatchObject({ erased: 1 });
    expect((await owedList()).erasures.filter((e) => e.subjectId === subject)).toEqual([]);
    expect(await opened()).toEqual([null]);
  });

  it('is held before anything is erased: a try whose outcome cannot be written leaves it for the pass', async () => {
    deployment.state = 'unreachable';
    const subject = dataSubjectId.parse(ulid());
    const record = host.admin.recordOwedErasure!;
    host.admin.recordOwedErasure = async () => {
      throw new Error('directory unavailable');
    };
    try {
      const res = await shred(subject);
      expect(res.status, await res.clone().text()).toBe(502);
    } finally {
      host.admin.recordOwedErasure = record;
    }
    expect((await owedList()).erasures.filter((e) => e.subjectId === subject)).toMatchObject([{ attempts: 0 }]);
    expect(await pass(subject)).toMatchObject({ owed: 1 });
  });

  it('files one ops failure when an erasure has been owed a week, and none on the tries after', async () => {
    deployment.state = 'unreachable';
    const subject = dataSubjectId.parse(ulid());
    expect((await shred(subject)).status).toBe(202);
    // Planted: first asked eight days ago, last tried a rung before its next try, which is due now.
    const db = new Database(join(dir, '_directory.sqlite'));
    const day = 24 * 60 * 60_000;
    const now = Date.now();
    db.prepare('UPDATE _substrat_owed_erasures SET first_at = ?, attempts = 9, next_at = ? WHERE subject_id = ?')
      .run(new Date(now - 8 * day).toISOString(), new Date(now - 1000).toISOString(), subject);
    db.close();
    const alerts = async () => (await host.admin.listOpsFailures(staff, { tenantId: t })).filter((f) => f.message.includes(subject));

    await pass(subject);
    expect(await alerts()).toEqual([expect.objectContaining({ operation: 'subject-erasure', stage: 'owed', scopeId: scoped })]);
    await pass(subject);
    expect(await alerts()).toHaveLength(1);
  });

  it("two starters at once (the pass and the tenant's alarm) try a row read by both once; a row a request moved since is left to it", async () => {
    deployment.state = 'unreachable';
    const subject = dataSubjectId.parse(ulid());
    expect((await shred(subject)).status).toBe(202);
    // Both starters read the same due row, as the pass's fleet read and the tenant's own read would.
    const due = (await host.admin.dueOwedErasures!(staff, LATER, 100, t)).filter((o) => o.subjectId === subject);
    expect(due).toHaveLength(1);
    deployment.state = 'reachable';
    const before = deployment.redacted;
    const [a, b] = await Promise.all([
      app.retryOwedErasures({ actor: staff, due }),
      app.retryOwedErasures({ actor: staff, due }),
    ]);
    expect(deployment.redacted - before).toBe(1);
    expect([a, b]).toEqual(expect.arrayContaining([{ erased: 1, settled: 0, owed: 0 }, { erased: 0, settled: 0, owed: 0 }]));
    expect(await triesOf(subject)).toEqual(['owed', 'done']);

    // Read by a starter, then tried by a second request first: the starter leaves it to the request's rung.
    deployment.state = 'unreachable';
    const moved = dataSubjectId.parse(ulid());
    expect((await shred(moved)).status).toBe(202);
    const stale = (await host.admin.dueOwedErasures!(staff, LATER, 100, t)).filter((o) => o.subjectId === moved);
    expect((await shred(moved)).status).toBe(202);
    expect(await app.retryOwedErasures({ actor: staff, due: stale })).toEqual({ erased: 0, settled: 0, owed: 0 });
    expect((await owedList()).erasures.find((e) => e.subjectId === moved)).toMatchObject({ attempts: 2 });
  });

  it('a run that dies after its claim keeps the try counted and the week alert where it falls', async () => {
    deployment.state = 'unreachable';
    const subject = dataSubjectId.parse(ulid());
    expect((await shred(subject)).status).toBe(202);
    // Three tries in, first asked a week and an hour and a half ago: the week passed an hour and a half ago.
    const now = Date.now();
    const db = new Database(join(dir, '_directory.sqlite'));
    const read = new Date(now - 3 * 3_600_000).toISOString();
    db.prepare('UPDATE _substrat_owed_erasures SET first_at = ?, attempts = 3, next_at = ? WHERE subject_id = ?')
      .run(new Date(now - OWED_ERASURE_ALERT_MS - 90 * 60_000).toISOString(), read, subject);
    db.close();
    // A starter claimed it two hours ago, before the week passed, and died before its try recorded anything.
    const claimedAt = new Date(now - 2 * 3_600_000).toISOString();
    expect(await host.admin.claimOwedErasure!(staff, t, scoped, subject, read, nextOwedErasureAt(claimedAt, 4))).toBe(true);
    expect((await owedList()).erasures.find((e) => e.subjectId === subject)).toMatchObject({ attempts: 4 });
    const alerts = async () => (await host.admin.listOpsFailures(staff, { tenantId: t })).filter((f) => f.message.includes(subject) && f.stage === 'owed');
    expect(await alerts()).toEqual([]);

    // Due again at the claimed rung: the next try is the fifth, on the fifth rung, and it is the one that crosses the week.
    const tried = Date.now();
    expect(await pass(subject)).toMatchObject({ owed: 1 });
    const row = (await owedList()).erasures.find((e) => e.subjectId === subject)!;
    expect(row.attempts).toBe(5);
    expect(Date.parse(row.nextAt)).toBeGreaterThanOrEqual(Date.parse(nextOwedErasureAt(new Date(tried).toISOString(), 5)));
    expect(await alerts()).toHaveLength(1);
  });

  it('a host without claims retries as before: every starter tries, each try counted once', async () => {
    deployment.state = 'unreachable';
    const subject = dataSubjectId.parse(ulid());
    expect((await shred(subject)).status).toBe(202);
    const { claimOwedErasure: _claim, ...older } = host.admin;
    const olderApp = createControlPlaneApi({ host: new Proxy(host, { get: (h, k) => (k === 'admin' ? older : Reflect.get(h, k, h)) }), authenticate: UNSAFE_devPlatformActorAuth() });
    const due = (await host.admin.dueOwedErasures!(staff, LATER, 100, t)).filter((o) => o.subjectId === subject);
    expect(await olderApp.retryOwedErasures({ actor: staff, due })).toEqual({ erased: 0, settled: 0, owed: 1 });
    expect(await olderApp.retryOwedErasures({ actor: staff, due })).toEqual({ erased: 0, settled: 0, owed: 1 });
    expect((await owedList()).erasures.find((e) => e.subjectId === subject)).toMatchObject({ attempts: 3 });
    expect(await triesOf(subject)).toEqual(['owed', 'owed', 'owed']);
  });

  it('settles an erasure owed at a scope that is gone: nothing is left to erase there', async () => {
    const gone = scopeId.parse(ulid());
    const subject = dataSubjectId.parse(ulid());
    await host.admin.holdOwedErasure!(staff, t, gone, subject, null);
    expect(await pass(subject)).toMatchObject({ settled: 1 });
    expect((await owedList()).erasures.filter((e) => e.subjectId === subject)).toEqual([]);
  });

  const HELD = 'a copy of it is still held until 2027-01-30T00:00:00.000Z, when it is deleted';
  /** A store that lists two copies of the row's scope. */
  const twoCopies = {
    holds: async () => true,
    list: async () => [{ expiresAt: '2027-01-02T00:00:00.000Z' }, { expiresAt: '2027-01-30T00:00:00.000Z' }],
  } as never;
  /** The pass over `scopeBackups`, and the reason the row settles with. */
  const passHolding = async (subject: string, scopeBackups: ScopeBackupStore = twoCopies) => {
    const holding = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), scopeBackups });
    const due = (await host.admin.dueOwedErasures!(staff, LATER, 100, t)).filter((o) => o.subjectId === subject);
    expect(await holding.retryOwedErasures({ actor: staff, due })).toMatchObject({ settled: 1 });
    return (await host.admin.auditLog(staff, { tenantId: t, action: 'subjectShredOwed' }))
      .map((e) => e.after as { subjectId?: string; reason?: string })
      .filter((a) => a.subjectId === subject && a.reason)
      .map((a) => a.reason);
  };

  it('says a copy is still held, and until when, for one settled at a gone scope that has one', async () => {
    const gone = scopeId.parse(ulid());
    const subject = dataSubjectId.parse(ulid());
    await host.admin.holdOwedErasure!(staff, t, gone, subject, null);
    expect(await passHolding(subject)).toEqual([`scope ${gone} is gone, but ${HELD}; no erasure reaches a held copy`]);
  });

  it.each([
    ['cut off half-way', false, undefined],
    ['past its end and not yet deleted', true, '2026-01-01T00:00:00.000Z'],
  ])('says a copy is still held where the only one is %s, which no listing gives', async (_case, finished, expiresAt) => {
    const gone = scopeId.parse(ulid());
    const store = createR2BackupStore(fakeBucket().bucket);
    const header = { tenantId: t, scopeId: gone, capturedAt: '2025-12-02T00:00:00.000Z', stores: [] };
    const writer = store.begin({ vertical: 'demo-vert', header, ...(expiresAt ? { expiresAt } : {}) });
    await writer.put('s', 0, { kind: 'page', tables: [] });
    if (finished) await writer.commit({ stageId: 's', entries: 1, tables: 0, storeEntries: [] });
    expect(await store.list({ tenantId: t, scopeId: gone })).toEqual([]);

    const subject = dataSubjectId.parse(ulid());
    await host.admin.holdOwedErasure!(staff, t, gone, subject, null);
    expect(await passHolding(subject, store)).toEqual([`scope ${gone} is gone, but a copy of it is still held; no erasure reaches a held copy`]);
  });

  it('keeps one owed while the copies of its gone scope cannot be read', async () => {
    const subject = dataSubjectId.parse(ulid());
    await host.admin.holdOwedErasure!(staff, t, scopeId.parse(ulid()), subject, null);
    const scopeBackups = { holds: async () => Promise.reject(new Error('the store is away')) } as never;
    const failing = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), scopeBackups });
    const due = (await host.admin.dueOwedErasures!(staff, LATER, 100, t)).filter((o) => o.subjectId === subject);
    expect(await failing.retryOwedErasures({ actor: staff, due })).toEqual({ erased: 0, settled: 0, owed: 1 });
    expect((await owedList()).erasures.filter((e) => e.subjectId === subject)).toHaveLength(1);
  });

  it("answers no older erasure's receipt for one settled with its scope gone", async () => {
    deployment.state = 'reachable';
    const subject = dataSubjectId.parse(ulid());
    expect((await shred(subject)).status).toBe(200);
    expect(await status(subject)).toMatchObject({ state: 'done' });
    // Asked again, owed, and then the scope is reaped: that erasure settles without erasing.
    deployment.state = 'unreachable';
    expect((await shred(subject)).status).toBe(202);
    const db = new Database(join(dir, '_directory.sqlite'));
    db.prepare(`UPDATE scopes SET status = 'reaped' WHERE scope_id = ?`).run(scoped);
    try {
      expect(await pass(subject)).toMatchObject({ settled: 1 });
      expect(await status(subject)).toEqual({ state: 'none' });
    } finally {
      db.prepare(`UPDATE scopes SET status = 'active' WHERE scope_id = ?`).run(scoped);
      db.close();
    }
  });

  it('settles one owed at a reaped scope whose storage a reap stranded with a reason saying so, and staff list the copy (#5537)', async () => {
    deployment.state = 'unreachable';
    const subject = dataSubjectId.parse(ulid());
    expect((await shred(subject)).status).toBe(202);
    const db = new Database(join(dir, '_directory.sqlite'));
    const ref = 'old-script-before-delete';
    const move = ulid();
    db.prepare(`UPDATE scopes SET status = 'reaped' WHERE scope_id = ?`).run(scoped);
    db.prepare("INSERT INTO scope_script_copies (tenant_id, scope_id, script_ref, move_id, state) VALUES (?, ?, ?, ?, 'stranded')").run(t, scoped, ref, move);
    try {
      expect(await pass(subject)).toMatchObject({ settled: 1 });
      const tries = (await host.admin.auditLog(staff, { tenantId: t, action: 'subjectShredOwed' }))
        .map((e) => e.after as { subjectId?: string; outcome?: string; reason?: string })
        .filter((a) => a.subjectId === subject && a.outcome === 'refused');
      expect(tries.map((a) => a.reason)).toEqual([expect.stringContaining('recorded as stranded; no erasure can reach it')]);
      const listed = (await (await app.request('/scope-copies/stranded', { headers: auth })).json()) as { copies: unknown[]; truncated: boolean };
      expect(listed).toEqual({ copies: [{ tenantId: t, scopeId: scoped, scriptRef: ref, moveId: move }], truncated: false });
      // With a copy held as well, the reason names both.
      const second = dataSubjectId.parse(ulid());
      await host.admin.holdOwedErasure!(staff, t, scoped, second, null);
      expect(await passHolding(second)).toEqual([
        `scope ${scoped} is gone, but some of its storage could not be wiped when it was reaped and is recorded as stranded, and ${HELD}; no erasure can reach either; which app a script the scope has run on belongs to could not be read`,
      ]);
    } finally {
      db.prepare('DELETE FROM scope_script_copies WHERE move_id = ?').run(move);
      db.prepare(`UPDATE scopes SET status = 'active' WHERE scope_id = ?`).run(scoped);
      db.close();
    }
  });

  it('answers unknown, not none, once the directory was restored from a copy older than the erasure', async () => {
    deployment.state = 'reachable';
    const subject = dataSubjectId.parse(ulid());
    const copy = await host.admin.exportDirectory(staff);
    expect((await shred(subject)).status).toBe(200);
    expect(await status(subject)).toMatchObject({ state: 'done' });
    await host.admin.restoreDirectory(staff, copy);
    // The receipt went with the restore, but the key's tombstone was kept: erased, receipt lost.
    expect(await status(subject)).toEqual({ state: 'erased', receipt: null, note: SHRED_STATUS_ERASED_NOTE, stillOwed: { forks: [], dependents: [] } });
    // A person never erased here: nothing in the record, which a restore may have emptied.
    expect(await status(dataSubjectId.parse(ulid()))).toEqual({
      state: 'unknown',
      gaps: [{ from: copy.capturedAt, to: expect.any(String) }],
      note: SHRED_STATUS_UNKNOWN_NOTE,
    });
    // An erasure asked after the restore is in the record again.
    expect((await shred(subject)).status).toBe(200);
    expect(await status(subject)).toMatchObject({ state: 'done' });
    // A scope provisioned after the restore had no erasure in its gap: none, not unknown.
    const later = scopeId.parse(ulid());
    const scopeRow = (await host.admin.listScopes(staff, { tenantId: t })).find((s) => s.id === scoped)!;
    await host.provisionScope(staff, { tenantId: t, scopeId: later, vertical: scopeRow.vertical! });
    const fresh = await (await app.request(`/tenants/${t}/scopes/${later}/subjects/${dataSubjectId.parse(ulid())}/shred`, { headers: auth })).json();
    expect(fresh).toEqual({ state: 'none' });
    // A scope minted inside the gap whose directory row is re-created after the restore: its provision row is
    // new, but its id says it existed in the gap, so the gap stays.
    // ulid() is monotonic and never mints an earlier time, so the in-gap id is the floor of that millisecond.
    const inGap = scopeId.parse(ulidFloor(Date.parse(copy.capturedAt) + 1));
    await host.provisionScope(staff, { tenantId: t, scopeId: inGap, vertical: scopeRow.vertical! });
    const reborn = await (await app.request(`/tenants/${t}/scopes/${inGap}/subjects/${dataSubjectId.parse(ulid())}/shred`, { headers: auth })).json();
    expect(reborn).toMatchObject({ state: 'unknown', gaps: [{ from: copy.capturedAt }] });
  });

  it('keeps ids alone: the row has no column beyond what is owed', async () => {
    const db = new Database(join(dir, '_directory.sqlite'), { readonly: true });
    const columns = (db.prepare(`SELECT name FROM pragma_table_info('_substrat_owed_erasures')`).all() as { name: string }[]).map((c) => c.name);
    db.close();
    expect(columns).toEqual(['tenant_id', 'scope_id', 'subject_id', 'actors', 'attempts', 'next_at', 'last_error', 'first_at']);
  });
});
