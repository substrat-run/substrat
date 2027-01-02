import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { FORK_NOT_SEARCHED_NOTE, STRANDED_MOVE_ID, ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { dataSubjectId, platformActorId, scopeId, tenantId, type OwedErasureList, type ScopeId, type SubjectShredReceipt, type SubjectShredStatus } from '@substrat-run/contracts';
import { ControlPlaneError, createControlPlaneApi, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth } from '../src/index.js';
import { SCOPE_STORE_BINDING } from './held-manifest.js';
import { OWN_DATA_DOOR_ANSWERED, ownDataWaitReason } from '../src/dependent-people.js';

/**
 * #37: an erasure reaches the copies forked from its scope. Each scope of the tenant whose `forkedFrom`
 * chain reaches the erased one (through a copy deleted between; an archived one counts) is held as owed
 * before the erased scope's own hold, tried once, and kept owed for the scheduled pass when it does not
 * land. The receipt names each with its outcome, and says what was not searched.
 */
describe('an erasure reaches the copies forked from its scope (#37)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  let slug: string;
  /** The scopes whose deployment refuses the erasure, as one out of reach would. */
  const refusing = new Set<string>();
  const redacted: string[] = [];
  /** Run inside a scope's redaction, before it answers: a fork made while the erasure is under way. */
  let duringRedaction: ((s: string) => Promise<void>) | undefined;
  let app: ReturnType<typeof createControlPlaneApi>;
  let apiOptions: Parameters<typeof createControlPlaneApi>[0];

  const scope = async (forkedFrom?: ScopeId, tenant: typeof t = t) => {
    const id = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: tenant, scopeId: id, vertical: slug, ...(forkedFrom ? { forkedFrom, forkedAt: new Date().toISOString() } : {}) });
    await host.admin.activateScope(staff, tenant, id);
    return id;
  };
  /**
   * #5537: a removed copy whose storage was left: under the fixed move id, as a reap writes it, or under a real move
   * (the script a move left, written as the ledger holds it, since the copy's row is gone).
   */
  const strand = async (s: ScopeId, opts: { tenant?: typeof t; move?: string } = {}) => {
    const tenant = opts.tenant ?? t;
    if (!opts.move) {
      expect(await host.admin.settleScopeScriptCopy(staff, tenant, s, `${slug}-old`, STRANDED_MOVE_ID, 'stranded')).toBe(true);
      return;
    }
    const db = new Database(join(dir, '_directory.sqlite'));
    try {
      db.prepare("INSERT INTO scope_script_copies (tenant_id, scope_id, script_ref, move_id, state) VALUES (?, ?, ?, ?, 'stranded')").run(tenant, s, `${slug}-moved-from`, opts.move);
    } finally {
      db.close();
    }
  };
  const strandedReason = 'a copy of this scope was removed and part of what it held could not be deleted; the person may still be in it';
  const owedList = async () => (await (await app.request(`/tenants/${t}/erasures/owed`, { headers: auth })).json()) as OwedErasureList;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-fork-erasure-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)) });
    await host.admin.createTenant(staff, { id: t, slug: `forks-${t.toLowerCase()}`, name: 'Forks' });
    slug = `forks-${ulid().toLowerCase().slice(-8)}`;
    await host.admin.registerVertical(staff, { slug: 'dep-app', name: 'Dep', source: 'cli' });
    await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
    const id = ulid();
    await host.admin.publishVersion(staff, {
      id, verticalSlug: slug, version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `${slug}-serving`,
      manifestJson: JSON.stringify({ version: '1.0.0', entry: 'worker.js', compatibilityDate: '2025-01-01', bindings: [SCOPE_STORE_BINDING], digests: { manifest: 'm', permission: 'p', migration: 'g' } }),
    });
    await host.admin.admitVersion(staff, id);
    await host.admin.setVerticalServing(staff, slug, { ref: `${slug}-serving`, versionId: id, doClasses: ['ScopeDO'], migrationTag: 'v1' }, null);
    app = createControlPlaneApi(apiOptions = {
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      resolveVerticalRef: async () => ({
        // Keeps nobody's sign-in records.
        signInRecords: async () => ({ rows: {}, digest: '0'.repeat(64), empty: true, marks: { arrived: null, left: null }, ended: [], sites: [] }),
        redactSubject: async (s: string) => {
          if (refusing.has(s)) throw new ControlPlaneError(503, 'out of reach');
          await duringRedaction?.(s);
          redacted.push(s);
          return { events: 0, intents: 0, jobRuns: 0, idempotencyResults: 0, intentIds: [], vertical: { verticalRows: [], hookRows: [], unreachedEntities: [] } };
        },
      }) as never,
    });
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('holds and erases every fork, through a deleted copy between, keeps one out of reach owed, and finds no other', async () => {
    const target = await scope();
    const direct = await scope(target);
    const middle = await scope(target);
    const behindDeleted = await scope(middle);
    await host.deleteSnapshot(staff, t, middle);
    const outOfReach = await scope(direct);
    refusing.add(outOfReach);
    const other = await scope();
    const unrelated = await scope(other);
    const subject = dataSubjectId.parse(ulid());

    const res = await app.request(`/tenants/${t}/scopes/${target}/subjects/${subject}/shred`, { method: 'POST', headers: auth });
    expect(res.status, await res.clone().text()).toBe(200);
    const receipt = (await res.json()) as SubjectShredReceipt;
    const want = [
      { scopeId: direct, archived: false, outcome: 'erased' },
      { scopeId: behindDeleted, archived: false, outcome: 'erased' },
      { scopeId: outOfReach, archived: false, outcome: 'owed' },
    ].sort((a, b) => (a.scopeId < b.scopeId ? -1 : 1));
    expect(receipt.forks).toEqual(want);
    expect(receipt.forkNotes).toEqual([FORK_NOT_SEARCHED_NOTE, expect.stringContaining(`the fork ${outOfReach} is still owed`)]);
    expect(redacted).toEqual(expect.arrayContaining([target, direct, behindDeleted]));
    expect(redacted).not.toContain(unrelated);
    expect((await owedList()).erasures.filter((e) => e.subjectId === subject).map((e) => e.scopeId)).toEqual([outOfReach]);

    // The pass finishes the fork once it answers, and the status read says so of the receipt kept.
    refusing.delete(outOfReach);
    await app.retryOwedErasures({ actor: staff, due: (await host.admin.dueOwedErasures!(staff, '9999-01-01T00:00:00.000Z', 100)).filter((o) => o.subjectId === subject) });
    const status = (await (await app.request(`/tenants/${t}/scopes/${target}/subjects/${subject}/shred`, { headers: auth })).json()) as SubjectShredStatus;
    expect(status).toMatchObject({ state: 'done', receipt: { forks: want.map((f) => ({ ...f, outcome: 'erased' })), forkNotes: [FORK_NOT_SEARCHED_NOTE] } });
  });

  it("says beside 'done' that records are kept, and why the file events were not counted when the receipt could not count them", async () => {
    // The receipt as the admin log holds it, its count replaced: absent, as from an app pushed before the
    // count, or `null`, as from a count that could not be made.
    const status = async (attachmentEvents: number | null | undefined) => {
      const target = await scope();
      const subject = dataSubjectId.parse(ulid());
      expect((await app.request(`/tenants/${t}/scopes/${target}/subjects/${subject}/shred`, { method: 'POST', headers: auth })).status).toBe(200);
      const read = host.admin.auditLog.bind(host.admin);
      const spy = vi.spyOn(host.admin, 'auditLog').mockImplementation(async (...args) => (await read(...args)).map((e) => {
        if (e.action !== 'shredSubject') return e;
        const { attachmentEvents: _, ...rest } = (e.after as { remaining: Record<string, unknown> }).remaining;
        return { ...e, after: { ...(e.after as object), remaining: attachmentEvents === undefined ? rest : { ...rest, attachmentEvents } } };
      }));
      try {
        return (await (await app.request(`/tenants/${t}/scopes/${target}/subjects/${subject}/shred`, { headers: auth })).json()) as SubjectShredStatus;
      } finally {
        spy.mockRestore();
      }
    };
    const kept = /^Done means that what the app declares for erasure and the platform's classified events are erased in this scope under this id\. Some records are kept, and an address or text about the person can be among them: see the receipt's remainingNotes\./;
    expect(await status(undefined)).toMatchObject({ state: 'done', note: expect.stringMatching(/this app's version cannot count them/) });
    expect(await status(null)).toMatchObject({ state: 'done', note: expect.stringMatching(/the count could not be made\. An event/) });
    expect(await status(2)).toMatchObject({ state: 'done', note: expect.stringMatching(kept) });
    expect((await status(2) as { note: string }).note).not.toMatch(/not counted/);
  });

  it('shows the newest answer, in the status and in the owed list: a door line written since a row was held, and a door that has answered since', async () => {
    const target = await scope();
    const subject = dataSubjectId.parse(ulid());
    expect((await app.request(`/tenants/${t}/scopes/${target}/subjects/${subject}/shred`, { method: 'POST', headers: auth })).status).toBe(200);
    // A door held and never tried ("not asked yet"), and a line written after it that says the door was down.
    const dependent = { vertical: 'dep-app', scopeId: scopeId.parse(ulid()) };
    await host.admin.holdDependentErasures!(staff, t, subject, [dependent]);
    const db = new Database(join(dir, '_directory.sqlite'));
    try {
      db.prepare('INSERT INTO _substrat_admin_log (id, actor, action, tenant_id, scope_id, after, at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
        ulid(), staff, 'eraseAtDependents', t, null,
        JSON.stringify({ subjectId: subject, dependents: [{ ...dependent, outcome: 'outstanding', attempts: 1, error: 'door-down: 503 Service Unavailable' }] }),
        new Date(Date.now() + 1000).toISOString(),
      );
    } finally {
      db.close();
    }
    const status = (await (await app.request(`/tenants/${t}/scopes/${target}/subjects/${subject}/shred`, { headers: auth })).json()) as SubjectShredStatus;
    expect(status.state === 'done-here' && status.receipt.dependents?.find((d) => d.scopeId === dependent.scopeId)).toMatchObject({ outcome: 'outstanding', attempts: 1, error: 'door-down: 503 Service Unavailable' });
    expect((await owedList()).dependents.find((d) => d.scopeId === dependent.scopeId)).toMatchObject({ attempts: 1, reason: 'door-down: 503 Service Unavailable' });

    // Its own data, owed on the door's 503: once the door has answered (its row settles), the list says so, and while the
    // door is still owed with newer words, those words.
    const own = await scope();
    const person = dataSubjectId.parse(ulid());
    await host.admin.holdOwedErasure!(staff, t, own, person, null);
    await host.admin.recordOwedErasure!(staff, t, own, person, { outcome: 'owed', reason: ownDataWaitReason('door-down: 503 Service Unavailable') });
    const reasonOf = async () => (await owedList()).erasures.find((e) => e.scopeId === own && e.subjectId === person)?.reason;
    const door = { vertical: 'dep-app', scopeId: own };
    await host.admin.holdDependentErasures!(staff, t, person, [door]);
    expect(await reasonOf()).toBe(ownDataWaitReason('door-down: 503 Service Unavailable'));
    await host.admin.recordDependentErasures!(staff, t, person, [{ ...door, outcome: 'outstanding', attempts: 2, error: 'door-down: timed out' }]);
    expect(await reasonOf()).toBe(ownDataWaitReason('door-down: timed out'));
    await host.admin.recordDependentErasures!(staff, t, person, [{ ...door, outcome: 'erased', logins: 1, seats: 1, attempts: 3 }]);
    expect(await reasonOf()).toBe(OWN_DATA_DOOR_ANSWERED);
  });

  it('says when the last part finished on done, a fork landed by the pass included, and leaves at as when it landed here', async () => {
    const target = await scope();
    const fork = await scope(target);
    refusing.add(fork);
    const subject = dataSubjectId.parse(ulid());
    expect((await app.request(`/tenants/${t}/scopes/${target}/subjects/${subject}/shred`, { method: 'POST', headers: auth })).status).toBe(200);
    refusing.delete(fork);
    await app.retryOwedErasures({ actor: staff, due: (await host.admin.dueOwedErasures!(staff, '9999-01-01T00:00:00.000Z', 100)).filter((o) => o.subjectId === subject) });
    const forkAt = (await host.admin.auditLog(staff, { tenantId: t, scopeId: fork, action: 'shredSubject' }))[0]!.at;
    const status = (await (await app.request(`/tenants/${t}/scopes/${target}/subjects/${subject}/shred`, { headers: auth })).json()) as SubjectShredStatus;
    expect(status).toMatchObject({ state: 'done', finishedEverywhereAt: forkAt });
    expect(status.state === 'done' && status.at < forkAt).toBe(true);
  });

  it("says 'done' only once no fork and no dependent app is still owed, and names the dependents on the receipt", async () => {
    const target = await scope();
    const fork = await scope(target);
    refusing.add(fork);
    const subject = dataSubjectId.parse(ulid());
    const res = await app.request(`/tenants/${t}/scopes/${target}/subjects/${subject}/shred`, { method: 'POST', headers: auth });
    expect(res.status, await res.clone().text()).toBe(200);
    // A dependent app whose door did not answer: held and recorded outstanding, as the route's own try records it.
    const dependent = { vertical: 'dep-app', scopeId: scopeId.parse(ulid()) };
    await host.admin.holdDependentErasures!(staff, t, subject, [dependent]);
    await host.admin.recordDependentErasures!(staff, t, subject, [{ ...dependent, outcome: 'outstanding', attempts: 1, error: 'no answer' }]);
    const status = async () => (await (await app.request(`/tenants/${t}/scopes/${target}/subjects/${subject}/shred`, { headers: auth })).json()) as SubjectShredStatus;

    expect(await status()).toMatchObject({
      state: 'done-here',
      // Done here, not done: the note says so first, and names what is still owed before what done here covers.
      note: expect.stringMatching(/^This scope is done, but the erasure is not finished: it is still owed at 1 fork of this scope \(forks\); it is still owed at [a-z0-9-]+, which takes its people from here \(dependents\)\. Done here means that /),
      stillOwed: { forks: [fork], dependents: [dependent] },
      receipt: { forks: [{ scopeId: fork, outcome: 'owed' }], dependents: [{ ...dependent, outcome: 'outstanding' }] },
    });
    // The fork lands; the dependent is still owed.
    refusing.delete(fork);
    await app.retryOwedErasures({ actor: staff, due: (await host.admin.dueOwedErasures!(staff, '9999-01-01T00:00:00.000Z', 100)).filter((o) => o.subjectId === subject) });
    expect(await status()).toMatchObject({ state: 'done-here', stillOwed: { forks: [], dependents: [dependent] } });
    // The dependent answers: nothing is left open, and the receipt says so of both.
    await host.admin.recordDependentErasures!(staff, t, subject, [{ ...dependent, outcome: 'erased', logins: 1, seats: 1, attempts: 2 }]);
    expect(await status()).toMatchObject({
      state: 'done',
      receipt: { forks: [{ scopeId: fork, outcome: 'erased' }], dependents: [{ ...dependent, outcome: 'erased', logins: 1 }] },
    });
  });

  // #5537: a copy removed with storage left may still hold the person, and no erasure reaches it.
  it('names every removed copy whose storage was left, however it was made and whatever was erased in it, and is never done', async () => {
    const target = await scope();
    // Two levels down, both copies removed: the chain is read from what the removals recorded.
    const middle = await scope(target);
    const below = await scope(middle);
    await host.deleteSnapshot(staff, t, below);
    await host.deleteSnapshot(staff, t, middle);
    await strand(below);
    // A copy live when the person is erased, erased there too, then moved and removed with the old script left: that
    // script holds the copy as at the move, which no erasure at the copy reached.
    const erasedFirst = await scope(target);
    // A copy whose directory row names another parent while an earlier row of it named this scope (an id provisioned
    // again): any row that leads here counts.
    const elsewhere = await scope();
    const twice = await scope(elsewhere);
    const db = new Database(join(dir, '_directory.sqlite'));
    try {
      db.prepare("INSERT INTO _substrat_admin_log (id, actor, action, tenant_id, scope_id, after, at) VALUES (?, ?, 'provisionScope', ?, ?, ?, ?)")
        .run(ulid(), staff, t, twice, JSON.stringify({ forkedFrom: target }), '2020-01-01T00:00:00.000Z');
    } finally {
      db.close();
    }
    await strand(twice);
    const subject = dataSubjectId.parse(ulid());

    const res = await app.request(`/tenants/${t}/scopes/${target}/subjects/${subject}/shred`, { method: 'POST', headers: auth });
    expect(res.status, await res.clone().text()).toBe(200);
    // In words a person reads: the copy is in its own field, never in the words.
    const receipt = (await res.json()) as SubjectShredReceipt;
    expect(receipt.stranded).toEqual([below, twice].sort().map((scopeId) => ({ scopeId, reason: strandedReason })));
    expect(receipt).not.toHaveProperty('strandedUnread');
    expect(redacted).toContain(erasedFirst);
    await host.deleteSnapshot(staff, t, erasedFirst);
    await strand(erasedFirst, { move: ulid() });
    // A copy made after the erasure: its id and rows do not say when its data was taken (a load from an older copy),
    // so it is named too.
    const later = await scope(target);
    await host.deleteSnapshot(staff, t, later);
    await strand(later);

    const status = (await (await app.request(`/tenants/${t}/scopes/${target}/subjects/${subject}/shred`, { headers: auth })).json()) as SubjectShredStatus;
    expect(status).toMatchObject({
      state: 'done-here',
      stillOwed: { stranded: [below, twice, erasedFirst, later].sort().map((scopeId) => ({ scopeId, reason: strandedReason })) },
    });
    expect(status).not.toHaveProperty('stillOwed.strandedUnread');
  });

  it('says a copy further down than the walk follows is not known, on the receipt and the status, never that there is none (#5537)', async () => {
    const t2 = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t2, slug: `forks-deep-${t2.toLowerCase()}`, name: 'Forks deep' });
    const target = await scope(undefined, t2);
    let at = target;
    for (let i = 0; i < 65; i += 1) at = await scope(at, t2);
    await host.deleteSnapshot(staff, t2, at);
    await strand(at, { tenant: t2 });
    const subject = dataSubjectId.parse(ulid());
    const res = await app.request(`/tenants/${t2}/scopes/${target}/subjects/${subject}/shred`, { method: 'POST', headers: auth });
    expect(res.status, await res.clone().text()).toBe(200);
    const receipt = (await res.json()) as SubjectShredReceipt;
    expect(receipt).toMatchObject({ strandedUnread: expect.stringContaining('could not be read') });
    expect(receipt).not.toHaveProperty('stranded');
    const status = (await (await app.request(`/tenants/${t2}/scopes/${target}/subjects/${subject}/shred`, { headers: auth })).json()) as SubjectShredStatus;
    expect(status).toMatchObject({ state: 'done-here', stillOwed: { strandedUnread: expect.stringContaining('could not be read') } });
  });

  it("names the erased scope's own storage left when it was removed after the erasure, and is never done (#5537)", async () => {
    // A preview, say, which a reap removes.
    const erased = await scope(await scope());
    const subject = dataSubjectId.parse(ulid());
    expect((await app.request(`/tenants/${t}/scopes/${erased}/subjects/${subject}/shred`, { method: 'POST', headers: auth })).status).toBe(200);
    // Removed later, through a script a move left, which holds the scope as at the move.
    await host.deleteSnapshot(staff, t, erased);
    await strand(erased, { move: ulid() });
    const status = (await (await app.request(`/tenants/${t}/scopes/${erased}/subjects/${subject}/shred`, { headers: auth })).json()) as SubjectShredStatus;
    expect(status).toMatchObject({
      state: 'done-here',
      stillOwed: { stranded: [{ scopeId: erased, reason: 'this scope was removed and part of what it held could not be deleted; the person may still be in it' }] },
    });
  });

  it('says what it could not read within its read budget is not known, and names nothing past it (#5537)', async () => {
    const t3 = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t3, slug: `forks-budget-${t3.toLowerCase()}`, name: 'Forks budget' });
    const target = await scope(undefined, t3);
    const middle = await scope(target, t3);
    const below = await scope(middle, t3);
    await host.deleteSnapshot(staff, t3, below);
    await strand(below, { tenant: t3 });
    const subject = dataSubjectId.parse(ulid());
    // Two reads follow one link: the copy's, and the budget is spent before its parent.
    const capped = createControlPlaneApi({ ...apiOptions, strandedReadsMax: 2 });
    const res = await capped.request(`/tenants/${t3}/scopes/${target}/subjects/${subject}/shred`, { method: 'POST', headers: auth });
    expect(res.status, await res.clone().text()).toBe(200);
    const receipt = (await res.json()) as SubjectShredReceipt;
    expect(receipt).toMatchObject({ strandedUnread: expect.stringContaining('could not be read') });
    expect(receipt).not.toHaveProperty('stranded');
    // The default budget follows it to the scope.
    const status = (await (await app.request(`/tenants/${t3}/scopes/${target}/subjects/${subject}/shred`, { headers: auth })).json()) as SubjectShredStatus;
    expect(status).toMatchObject({ state: 'done-here', stillOwed: { stranded: [{ scopeId: below }] } });
    expect(status).not.toHaveProperty('stillOwed.strandedUnread');
  });

  it('holds the forks before the erased scope, so a hold that fails there leaves the forks owed and nothing erased', async () => {
    const target = await scope();
    const fork = await scope(target);
    const subject = dataSubjectId.parse(ulid());
    const before = redacted.length;
    const hold = host.admin.holdOwedErasure!.bind(host.admin);
    const spy = vi.spyOn(host.admin, 'holdOwedErasure').mockImplementation(async (actor, tenant, s, ...rest) => {
      if (s === target) throw new Error('the directory stopped');
      return hold(actor, tenant, s, ...rest);
    });
    try {
      const res = await app.request(`/tenants/${t}/scopes/${target}/subjects/${subject}/shred`, { method: 'POST', headers: auth });
      expect(res.status).toBe(500);
    } finally {
      spy.mockRestore();
    }
    expect(redacted.length).toBe(before);
    expect((await owedList()).erasures.filter((e) => e.subjectId === subject).map((e) => e.scopeId)).toEqual([fork]);
  });

  it('counts an archived fork, and erases it like any other', async () => {
    const target = await scope();
    const archived = await scope(target);
    await host.admin.suspendScope(staff, t, archived).catch(() => undefined);
    await host.admin.archiveScope(staff, t, archived);
    const subject = dataSubjectId.parse(ulid());
    const res = await app.request(`/tenants/${t}/scopes/${target}/subjects/${subject}/shred`, { method: 'POST', headers: auth });
    expect(res.status, await res.clone().text()).toBe(200);
    const receipt = (await res.json()) as SubjectShredReceipt;
    expect(receipt.forks).toEqual([{ scopeId: archived, archived: true, outcome: 'erased' }]);
    expect(redacted).toContain(archived);
  });

  it("keeps what a fork's erasure said nothing declares when other people's erasures put its receipt past what is read, until the fork is deleted", async () => {
    const target = await scope();
    const fork = await scope(target);
    const short = createControlPlaneApi({ ...apiOptions, erasureStatusLog: { page: 1, pages: 2 } });
    const subject = dataSubjectId.parse(ulid());
    const shred = (s: string, who: string) => app.request(`/tenants/${t}/scopes/${s}/subjects/${who}/shred`, { method: 'POST', headers: auth });
    const status = async () => (await (await short.request(`/tenants/${t}/scopes/${target}/subjects/${subject}/shred`, { headers: auth })).json()) as SubjectShredStatus;
    expect((await shred(target, subject)).status).toBe(200);
    const notDeclared = [{ module: 'm', tables: ['drafts'], more: 0, entityTypes: [] }];
    // As a fork whose version leaves a table undeclared is recorded: this host judges its own modules, which leave none.
    const db = new Database(join(dir, '_directory.sqlite'));
    try {
      expect(db.prepare("UPDATE _substrat_admin_log SET after = json_set(after, '$.forks[0].notDeclared', json(?)) WHERE action = 'eraseAtForks' AND scope_id = ?").run(JSON.stringify(notDeclared), target).changes).toBe(1);
    } finally {
      db.close();
    }
    const near = await status();
    expect(JSON.stringify(near)).not.toContain('drafts');
    for (let i = 0; i < 3; i += 1) await shred(fork, dataSubjectId.parse(ulid()));
    expect(await status()).toMatchObject({ receipt: { forks: [{ scopeId: fork, notDeclared }] }, stillOwed: { recordUnread: expect.stringContaining(fork), notDeclared: [{ ...notDeclared[0], scopeId: fork }] }, note: expect.stringContaining("drafts in 'm'") });
    await host.deleteSnapshot(staff, t, fork);
    const gone = await status();
    expect(gone).toMatchObject({ receipt: { forks: [{ scopeId: fork }] } });
    expect(JSON.stringify(gone)).not.toContain('drafts');
  });

  it('an erasure owed first keeps its forks on the status when it lands, and erases a fork made while it was owed', async () => {
    const target = await scope();
    const early = await scope(target);
    const subject = dataSubjectId.parse(ulid());
    refusing.add(target);
    const res = await app.request(`/tenants/${t}/scopes/${target}/subjects/${subject}/shred`, { method: 'POST', headers: auth });
    expect(res.status).toBe(202);
    // The owed answer says the forks were found, and how each stands.
    expect(await res.json()).toMatchObject({ forks: [{ scopeId: early, archived: false, outcome: 'erased' }], forkNotes: [FORK_NOT_SEARCHED_NOTE] });
    // A preview made from the target while its erasure is owed copies the person: the pass finds it as the target lands.
    const later = await scope(target);
    refusing.delete(target);
    await app.retryOwedErasures({ actor: staff, due: (await host.admin.dueOwedErasures!(staff, '9999-01-01T00:00:00.000Z', 100)).filter((o) => o.subjectId === subject) });
    expect(redacted).toEqual(expect.arrayContaining([target, early, later]));
    expect((await owedList()).erasures.filter((e) => e.subjectId === subject)).toEqual([]);
    const status = (await (await app.request(`/tenants/${t}/scopes/${target}/subjects/${subject}/shred`, { headers: auth })).json()) as SubjectShredStatus;
    expect(status).toMatchObject({
      state: 'done',
      receipt: { forks: [{ scopeId: early, archived: false, outcome: 'erased' }, { scopeId: later, archived: false, outcome: 'erased' }] },
    });
  });

  it('finds a fork made while the erased scope was being redacted, by searching again before it settles', async () => {
    const target = await scope();
    const subject = dataSubjectId.parse(ulid());
    let made: ScopeId | undefined;
    duringRedaction = async (s) => {
      if (s === target && !made) made = await scope(target);
    };
    try {
      const res = await app.request(`/tenants/${t}/scopes/${target}/subjects/${subject}/shred`, { method: 'POST', headers: auth });
      expect(res.status, await res.clone().text()).toBe(200);
      expect(((await res.json()) as SubjectShredReceipt).forks).toEqual([{ scopeId: made, archived: false, outcome: 'erased' }]);
    } finally {
      duringRedaction = undefined;
    }
    expect(redacted).toContain(made);
  });

  it('an erasure owed first, with no fork made since, still shows the forks it held when it lands', async () => {
    const target = await scope();
    const fork = await scope(target);
    const subject = dataSubjectId.parse(ulid());
    refusing.add(target);
    expect((await app.request(`/tenants/${t}/scopes/${target}/subjects/${subject}/shred`, { method: 'POST', headers: auth })).status).toBe(202);
    refusing.delete(target);
    await app.retryOwedErasures({ actor: staff, due: (await host.admin.dueOwedErasures!(staff, '9999-01-01T00:00:00.000Z', 100)).filter((o) => o.subjectId === subject) });
    const status = (await (await app.request(`/tenants/${t}/scopes/${target}/subjects/${subject}/shred`, { headers: auth })).json()) as SubjectShredStatus;
    // The forks' row was written when the erasure was asked, before its receipt: it is still this erasure's.
    expect(status).toMatchObject({ state: 'done', receipt: { forks: [{ scopeId: fork, archived: false, outcome: 'erased' }] } });
  });

  it('an owed erasure whose forks row could not be written when asked still searches as it lands', async () => {
    const target = await scope();
    const subject = dataSubjectId.parse(ulid());
    refusing.add(target);
    const record = host.admin.recordForkErasures!;
    host.admin.recordForkErasures = async () => {
      throw new Error('the admin log is out of reach');
    };
    try {
      expect((await app.request(`/tenants/${t}/scopes/${target}/subjects/${subject}/shred`, { method: 'POST', headers: auth })).status).toBe(202);
    } finally {
      host.admin.recordForkErasures = record;
    }
    const later = await scope(target);
    refusing.delete(target);
    await app.retryOwedErasures({ actor: staff, due: (await host.admin.dueOwedErasures!(staff, '9999-01-01T00:00:00.000Z', 100)).filter((o) => o.subjectId === subject) });
    expect(redacted).toEqual(expect.arrayContaining([target, later]));
    const status = (await (await app.request(`/tenants/${t}/scopes/${target}/subjects/${subject}/shred`, { headers: auth })).json()) as SubjectShredStatus;
    expect(status).toMatchObject({ state: 'done', receipt: { forks: [{ scopeId: later, archived: false, outcome: 'erased' }] } });
  });
  it("names a fork still owed after a directory restore lost the receipt: the forks come from the owed ledger and the fork links", async () => {
    const target = await scope();
    const fork = await scope(target);
    const other = await scope();
    const copy = await host.admin.exportDirectory(staff);
    refusing.add(fork);
    refusing.add(other);
    const subject = dataSubjectId.parse(ulid());
    try {
      expect((await app.request(`/tenants/${t}/scopes/${target}/subjects/${subject}/shred`, { method: 'POST', headers: auth })).status).toBe(200);
      // The same person owed at a scope that is no fork of the target: not the target's to name.
      expect((await app.request(`/tenants/${t}/scopes/${other}/subjects/${subject}/shred`, { method: 'POST', headers: auth })).status).toBe(202);
      await host.admin.restoreDirectory(staff, copy);
      const status = (await (await app.request(`/tenants/${t}/scopes/${target}/subjects/${subject}/shred`, { headers: auth })).json()) as SubjectShredStatus;
      expect(status).toMatchObject({ state: 'erased', receipt: null, stillOwed: { forks: [fork], dependents: [] } });
    } finally {
      refusing.delete(fork);
      refusing.delete(other);
    }
  });

  // Last in the file: the tenant keeps the stranded copy below, which every later erasure in it would name as unread.
  it('names a stranded copy whose line cannot be followed as unread, never as no copy of the scope (#5537)', async () => {
    const target = await scope();
    // A copy of a scope nothing records the making of (the record restored from a copy taken before it), removed
    // with its storage left, before the person is erased: where its line leads cannot be read.
    const ofUnknown = await scope(scopeId.parse(ulid()));
    await host.deleteSnapshot(staff, t, ofUnknown);
    await strand(ofUnknown);
    const subject = dataSubjectId.parse(ulid());
    const res = await app.request(`/tenants/${t}/scopes/${target}/subjects/${subject}/shred`, { method: 'POST', headers: auth });
    expect(res.status).toBe(200);
    // The receipt says so too: read on its own, it never reads as none.
    expect(await res.json()).toMatchObject({ strandedUnread: expect.stringContaining('could not be read') });
    const status = (await (await app.request(`/tenants/${t}/scopes/${target}/subjects/${subject}/shred`, { headers: auth })).json()) as SubjectShredStatus;
    expect(status).toMatchObject({ state: 'done-here', stillOwed: { strandedUnread: expect.stringContaining('could not be read') } });
    expect(status).not.toHaveProperty('stillOwed.stranded');
  });
});
