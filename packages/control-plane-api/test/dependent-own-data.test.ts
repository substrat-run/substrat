import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { erasureMod } from '@substrat-run/contract-tests';
import { retryOwedDependentErasures, UNSAFE_allowAllChecker, ulid, ulidFloor, ulidTime, webCryptoSecretBox } from '@substrat-run/kernel';
import {
  dataSubjectId,
  erasureRemainderNotes,
  PEOPLE_TTL_SECONDS,
  principalId,
  platformActorId,
  scopeId,
  SHRED_UNCONFIRMED_NEXT,
  shredStatusNoteOf,
  TABLES_NOT_RECORDED_NOTE,
  substratError,
  tenantId,
  type ErasureRemainder,
  type OwedErasureList,
  type ScopeId,
  type SubjectShredReceipt,
  type SubjectShredStatus,
} from '@substrat-run/contracts';
import { ControlPlaneError, createControlPlaneApi, DEV_ACTOR_HEADER, erasePersonAtScope, ownDataOfReceipt, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';
import { ownDataRoundReason, ownDataSeenAt, ownDataWaitReason } from '../src/dependent-people.js';
import { expectOwed } from './helpers/owed.js';

describe("a dependent's own data on the receipt (K-63)", () => {
  it("is never 'not-found' where the app's erasure removed store records, intents or job runs under the id", () => {
    const door = { vertical: 'board', scopeId: scopeId.parse(ulid()), via: 'notes', outcome: 'erased' as const, logins: 0, seats: 0, attempts: 1 };
    const none = { eventsRedacted: 0, keyDestroyed: true, verticalRows: [], hookRows: [] };
    expect(ownDataSeenAt(door, ownDataOfReceipt(none)).outcome).toBe('not-found');
    for (const found of [{ storeErasures: [{ binding: 'GRAPH', erased: 1 }] }, { intentsRedacted: 1 }, { jobRunsRedacted: 2 }]) {
      expect(ownDataSeenAt(door, ownDataOfReceipt({ ...none, ...found })).outcome, JSON.stringify(found)).not.toBe('not-found');
    }
  });

  it("is 'erased' only where the version declares an erasure, and 'nothing-declared' where it declares none", () => {
    const counts = { eventsRedacted: 2, keyDestroyed: true };
    const note = expect.any(String);
    expect(ownDataOfReceipt({ ...counts, verticalRows: [], hookRows: [] })).toEqual({ outcome: 'nothing-declared', ...counts, note });
    // A declaring entity that held nothing of theirs is still a declaration that was looked at.
    expect(ownDataOfReceipt({ ...counts, verticalRows: [{ module: 'm', entityType: 'note', mode: 'blank', rows: 0 }], hookRows: [] }))
      .toEqual({ outcome: 'erased', ...counts, rowsErased: 0, note });
    expect(ownDataOfReceipt({ ...counts, verticalRows: [{ module: 'm', entityType: 'note', mode: 'delete', rows: 2 }], hookRows: [{ module: 'm', rows: 1 }] }))
      .toEqual({ outcome: 'erased', ...counts, rowsErased: 3, note });
  });

  // A line that reads done says what the app's scope kept, in the words the master's status uses beside `done`.
  it('carries the note of its own receipt: pointed at remainingNotes when it has them, and saying the file events were not counted when it has no remainder', () => {
    const base = { eventsRedacted: 1, keyDestroyed: true, verticalRows: [{ module: 'm', entityType: 'note', mode: 'blank' as const, rows: 1 }], hookRows: [] };
    const remaining: ErasureRemainder = { attachmentsOnReached: [], notCounted: [], uploaded: { total: 0, outsideReached: 0 }, keptText: [], attachmentEvents: 0 };
    const counted = ownDataOfReceipt({ ...base, remaining, remainingNotes: erasureRemainderNotes(remaining) });
    expect(counted).toEqual({ outcome: 'erased', eventsRedacted: 1, rowsErased: 1, keyDestroyed: true, note: shredStatusNoteOf({ remaining, remainingNotes: erasureRemainderNotes(remaining) }, 'dependent') });
    // The receipt the line's reader holds is the master's: the line points at the app's own status, never at that receipt.
    expect(counted.outcome === 'erased' && counted.note).toMatch(/Some records are kept.*: see remainingNotes on this app's own erasure status, the same status read at its scope/);
    expect(counted.outcome === 'erased' && counted.note).not.toContain("the receipt's remainingNotes");
    const uncounted = ownDataOfReceipt({ ...base, verticalRows: [], hookRows: [] });
    expect(uncounted.outcome === 'nothing-declared' && uncounted.note).toMatch(/Some records are kept, .*\. The file events the erasure keeps were not counted: /);
  });
});

/**
 * K-63: an erasure at the master also erases each dependent app's OWN data about the person: the same erasure its
 * own scope would have (declared rows, event payloads, stores, key, tombstone), run after the dependent's people door
 * has answered. A dependent declaring no erasure of its own is said to, never called erased. One that does not answer
 * stays owed for the scheduled pass and keeps no other app from being erased.
 */
/** The erasure module with a word for every table, so an erasure of it has nothing undeclared to stay open for. */
const declaredWhole: typeof erasureMod = {
  ...erasureMod,
  manifest: {
    ...erasureMod.manifest,
    erasure: {
      ...erasureMod.manifest.erasure!,
      entities: erasureMod.manifest.erasure!.entities.filter((e) => e.mode !== 'unreached'),
      holdsNoPeople: ['er_loose', 'er_bombs'].map((table) => ({ entityType: table, table, reason: 'The suite\'s own switches.' })),
    },
  },
};

describe("an erasure at the master erases each dependent's own data, after its door (K-63)", () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  let master: ScopeId;
  /** Holds the person's row and an event about them in its own store. */
  let declaring: ScopeId;
  let bare: ScopeId;
  /** Its deployment refuses the redaction while it is in `refusing`. */
  let distant: ScopeId;
  /** Takes its people from `declaring`'s app: one link further down the chain. */
  let further: ScopeId;
  /** Every call the deployments took, in order: `door:<scope>` and `redact:<scope>`. */
  const calls: string[] = [];
  const refusing = new Set<string>();
  const doorDown = new Set<string>();
  /** Answer as an app whose version runs no people door. */
  const noDoor = new Set<string>();
  /** Its door knows the person only on the first ask: a repeat finds them gone, as a real door does. */
  const onceOnly = new Set<string>();
  /** Its door holds no one under the id: 200 with zero counts. */
  const knowsNone = new Set<string>();
  /** An old script of it does not answer for its sign-in records. */
  const unmarkable = new Set<string>();
  let app: ReturnType<typeof createControlPlaneApi>;

  /** Every door ask, answered or not. */
  const asks: string[] = [];
  /** The same, as `<scope>:<person>`. */
  const asksFor: string[] = [];
  const signInRecords = async (op: string, _tenant: string, s: string) => {
    if (op === 'append') calls.push(`mark:${s}`);
    return { rows: {}, digest: 'd', empty: false, marks: { arrived: null, left: null }, ended: [], sites: [] };
  };
  const deployment = {
    signInRecords,
    erasePerson: async (input: { scopeId: string; principal: string }) => {
      asks.push(input.scopeId);
      asksFor.push(`${input.scopeId}:${input.principal}`);
      if (doorDown.has(input.scopeId)) throw new Error('the door did not answer');
      if (noDoor.has(input.scopeId)) throw new ControlPlaneError(501, 'this app takes no people from another app');
      calls.push(`door:${input.scopeId}`);
      if (knowsNone.has(input.scopeId)) return { logins: 0, seats: 0 };
      if (onceOnly.has(input.scopeId) && asksFor.filter((a) => a === `${input.scopeId}:${input.principal}`).length > 1) return { logins: 0, seats: 0 };
      return { logins: 1, seats: 1 };
    },
    redactSubject: async (s: string) => {
      if (refusing.has(s)) throw new ControlPlaneError(503, 'out of reach');
      calls.push(`redact:${s}`);
      // The pure host's finalize runs its own co-located shred, which is what the receipt counts.
      return { events: 0, intents: 0, jobRuns: 0, idempotencyResults: 0, intentIds: [], vertical: { verticalRows: [], hookRows: [], unreachedEntities: [] } };
    },
  } as unknown as VerticalClient;
  const oldScript = Object.assign(Object.create(deployment), {
    signInRecords: async (op: string, tenant: string, s: string) => {
      if (unmarkable.has(s)) throw new ControlPlaneError(503, 'out of reach');
      return signInRecords(op, tenant, s);
    },
  }) as VerticalClient;

  const install = async (vertical: string, people?: { master: string }): Promise<ScopeId> => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical });
    await host.admin.activateScope(staff, t, s);
    const id = ulid();
    await host.admin.publishVersion(staff, {
      id, verticalSlug: vertical, version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `${vertical}-${id.toLowerCase()}`,
      manifestJson: JSON.stringify({ version: '1.0.0', entry: 'worker.js', compatibilityDate: '2025-01-01', digests: { manifest: 'm', permission: 'p', migration: 'g' }, ...(people ? { calls: [people.master], people } : {}) }),
    });
    await host.admin.admitVersion(staff, id).catch(() => undefined);
    await host.admin.bindScopeVersion(staff, t, s, id);
    return s;
  };
  /** A tenant of a scenario's own, so its scopes and forks change nothing the other scenarios see. */
  const tenantOfItsOwn = async (name: string) => {
    const tn = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: tn, slug: `${name}-${tn.toLowerCase()}`, name });
    await host.admin.grantEntitlement(staff, tn, 'erasure');
    const at = async (vertical: string, people?: { master: string }, forkedFrom?: ScopeId): Promise<ScopeId> => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: tn, scopeId: s, vertical, ...(forkedFrom ? { forkedFrom, forkedAt: new Date().toISOString() } : {}) });
      await host.admin.activateScope(staff, tn, s);
      const id = ulid();
      await host.admin.publishVersion(staff, {
        id, verticalSlug: vertical, version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g',
        deploymentRef: `${vertical}-${id.toLowerCase()}`,
        manifestJson: JSON.stringify({ version: '1.0.0', entry: 'worker.js', compatibilityDate: '2025-01-01', digests: { manifest: 'm', permission: 'p', migration: 'g' }, ...(people ? { calls: [people.master], people } : {}) }),
      });
      await host.admin.admitVersion(staff, id).catch(() => undefined);
      await host.admin.bindScopeVersion(staff, tn, s, id);
      return s;
    };
    const post = async (scope: ScopeId, subject: string) => {
      const res = await app.request(`/tenants/${tn}/scopes/${scope}/subjects/${subject}/shred`, { method: 'POST', headers: auth });
      expect(res.status, await res.clone().text()).toBe(200);
      return (await res.json()) as SubjectShredReceipt;
    };
    const read = async (scope: ScopeId, subject: string) =>
      (await (await app.request(`/tenants/${tn}/scopes/${scope}/subjects/${subject}/shred`, { headers: auth })).json()) as SubjectShredStatus;
    const owed = async (subject: string) =>
      (await host.admin.owedErasures!(staff, tn)).erasures.filter((o) => o.subjectId === subject).map((o) => o.scopeId);
    return { tn, at, post, read, owed };
  };
  const shred = async (subject: string): Promise<SubjectShredReceipt> => {
    const res = await app.request(`/tenants/${t}/scopes/${master}/subjects/${subject}/shred`, { method: 'POST', headers: auth });
    expect(res.status, await res.clone().text()).toBe(200);
    return (await res.json()) as SubjectShredReceipt;
  };
  const status = async (subject: string) =>
    (await (await app.request(`/tenants/${t}/scopes/${master}/subjects/${subject}/shred`, { headers: auth })).json()) as SubjectShredStatus;
  /** One scheduled run, as the worker makes it: the dependents' doors first, then the owed erasures. */
  const pass = async (subject: string) => {
    await retryOwedDependentErasures({
      admin: host.admin, actor: staff, now: '9999-01-01T00:00:00.000Z',
      erase: erasePersonAtScope({ admin: host.admin, actor: staff, deploymentOf: async () => deployment }),
    });
    return app.retryOwedErasures({ actor: staff, due: (await host.admin.dueOwedErasures!(staff, '9999-01-01T00:00:00.000Z', 100)).filter((o) => o.subjectId === subject) });
  };
  const owedAt = async (subject: string) =>
    (await host.admin.dueOwedErasures!(staff, '9999-01-01T00:00:00.000Z', 100)).filter((o) => o.subjectId === subject).map((o) => o.scopeId);

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-dependent-own-data-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(6)), checker: UNSAFE_allowAllChecker });
    host.registerModule(declaredWhole);
    await host.admin.createTenant(staff, { id: t, slug: `own-data-${t.toLowerCase()}`, name: 'Own data' });
    await host.admin.grantEntitlement(staff, t, 'erasure');
    for (const slug of ['todo', 'notes', 'tock', 'ticket0', 'manyfold', 'board']) await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
    master = await install('todo');
    declaring = await install('notes', { master: 'todo' });
    bare = await install('tock', { master: 'todo' });
    distant = await install('ticket0', { master: 'todo' });
    // Takes no people from the master: never reached.
    await install('manyfold');
    further = await install('board', { master: 'notes' });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { todo: deployment, notes: deployment, tock: deployment, ticket0: deployment, manyfold: deployment, board: deployment },
      // A script an app left is told apart by name: `unmarkable` scopes refuse there, not where they run.
      resolveVerticalRef: async (ref) => (ref.endsWith('-old') ? oldScript : deployment),
    });
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('erases each after its door, says so of one declaring nothing, keeps one out of reach owed, and the pass finishes it', async () => {
    const subject = dataSubjectId.parse(ulid());
    calls.length = 0;
    refusing.add(distant);
    const dependentScope = async () => host.getScope(principalId.parse(ulid()), t, declaring);
    await (await dependentScope()).invoke('erasure/put', { sql: 'INSERT INTO er_people (id, email, name) VALUES (?, ?, ?)', params: [subject, 'p@example.test', 'Pat Person'] });
    await (await dependentScope()).invoke('erasure/emit', { subject, secret: 'said about Pat in the dependent' });
    const receipt = await shred(subject);

    const line = (s: ScopeId) => receipt.dependents.find((d) => d.scopeId === s);
    // The three that take their people from the master, and the one behind `declaring`, further down the chain.
    expect(receipt.dependents).toHaveLength(4);
    expect(line(further)).toMatchObject({ via: 'notes', outcome: 'erased', ownData: { outcome: 'erased' } });
    expect(line(declaring)).toMatchObject({ outcome: 'erased', ownData: { outcome: 'erased', eventsRedacted: 1, rowsErased: 1 } });
    expect(line(bare)).toMatchObject({ outcome: 'erased', ownData: { outcome: 'erased', eventsRedacted: 0, rowsErased: 0 } });
    // Gone from the dependent's own store: the row blanked, the event's payload removed.
    expect(await (await dependentScope()).invoke('erasure/read', { sql: 'SELECT email, name FROM er_people WHERE id = ?', params: [subject] }))
      .toEqual([{ email: null, name: '' }]);
    expect(JSON.stringify(await host.admin.exportScope(staff, t, declaring))).not.toContain('said about Pat in the dependent');
    expect(line(distant)).toMatchObject({ outcome: 'erased', ownData: { outcome: 'owed', kind: 'erasure', reason: expect.stringMatching(/^503: /) } });
    // The master first, then each dependent's door before its own data.
    expect(calls.slice(0, 2)).toEqual([`mark:${master}`, `redact:${master}`]);
    for (const s of [declaring, bare]) expect(calls.indexOf(`door:${s}`)).toBeLessThan(calls.indexOf(`redact:${s}`));
    expect(calls).not.toContain(`redact:${distant}`);
    expect(await owedAt(subject)).toEqual([distant]);
    expect(await status(subject)).toMatchObject({ state: 'done-here', stillOwed: { forks: [], dependents: [], ownData: [distant] } });

    refusing.delete(distant);
    await pass(subject);
    expect(calls).toContain(`redact:${distant}`);
    expect(await owedAt(subject)).toEqual([]);
    const done = await status(subject);
    expect(done).toMatchObject({ state: 'done' });
    expect(done.state === 'done' && done.receipt.dependents.find((d) => d.scopeId === distant)).toMatchObject({ ownData: { outcome: 'erased' } });
    // The dependent's line says what its scope kept, as the master's status does beside `done`.
    const distantLine = done.state === 'done' ? done.receipt.dependents.find((d) => d.scopeId === distant)?.ownData : undefined;
    expect(distantLine).toMatchObject({ note: expect.stringMatching(/^Done means that .* in this scope under this id\. Some records are kept/) });
    // The receipt held here is the master's: the line never points at its remainingNotes, which are about the master's scope.
    expect(distantLine?.outcome === 'erased' && distantLine.note).not.toContain("the receipt's remainingNotes");
    // The app's own status, the same read at its scope by the same caller, is where its own notes are.
    const own = (await (await app.request(`/tenants/${t}/scopes/${distant}/subjects/${subject}/shred`, { headers: auth })).json()) as SubjectShredStatus;
    expect(own).toMatchObject({ state: 'done', receipt: { subjectId: subject } });
  });

  it("leaves a dependent's own data owed while its door has not answered, and the pass asks the door first", async () => {
    const subject = dataSubjectId.parse(ulid());
    calls.length = 0;
    doorDown.add(declaring);
    const receipt = await shred(subject);
    expect(receipt.dependents.find((d) => d.scopeId === declaring)).toMatchObject({
      outcome: 'outstanding',
      ownData: { outcome: 'owed', kind: 'door-down', reason: expect.stringContaining("people door, which goes first") },
    });
    expect(calls).not.toContain(`redact:${declaring}`);
    expect(await owedAt(subject)).toEqual([declaring]);

    // Still down: the own data waits, untouched. One run asks the door once and writes one admin row about it.
    const doorRows = async () => (await host.admin.auditLog(staff, { tenantId: t, action: 'eraseAtDependents' }))
      .filter((r) => (r.after as { subjectId?: string } | null)?.subjectId === subject).length;
    const asked = asks.filter((a) => a === declaring).length;
    const rows = await doorRows();
    await pass(subject);
    expect(asks.filter((a) => a === declaring).length).toBe(asked + 1);
    expect(await doorRows()).toBe(rows + 1);
    expect(calls).not.toContain(`redact:${declaring}`);
    expect(await owedAt(subject)).toEqual([declaring]);
    // The door answers: the pass reaches it, then the own data.
    doorDown.delete(declaring);
    await pass(subject);
    expect(calls.indexOf(`door:${declaring}`)).toBeGreaterThan(-1);
    expect(calls.indexOf(`door:${declaring}`)).toBeLessThan(calls.indexOf(`redact:${declaring}`));
    expect(await owedAt(subject)).toEqual([]);
    expect(await status(subject)).toMatchObject({ state: 'done' });
  });

  it("erases a dependent's own data where an old script of it cannot take the mark, and owes that alone, told to staff once", async () => {
    const x = await tenantOfItsOwn('old-script');
    const [from, dep] = [await x.at('todo'), await x.at('notes', { master: 'todo' })];
    await host.admin.recordScopeScriptCopy(staff, x.tn, dep, 'notes-old', 'M1', { role: 'source' });
    await host.admin.settleScopeScriptCopy(staff, x.tn, dep, 'notes-old', 'M1', 'retained');
    const subject = dataSubjectId.parse(ulid());
    unmarkable.add(dep);
    calls.length = 0;
    const receipt = await x.post(from, subject);
    expect(receipt.dependents).toMatchObject([{ scopeId: dep, outcome: 'erased', ownData: { outcome: 'owed', kind: 'erasure', reason: expect.stringMatching(/^502: .*'notes-old'/) } }]);
    expect(await x.owed(subject)).toEqual([dep]);
    // The rest of its erasure has landed already, and a later try that meets the same script files nothing more.
    expect(await host.admin.auditLog(staff, { scopeId: dep, action: 'shredSubject' })).toHaveLength(1);
    await pass(subject);
    expect(await x.owed(subject)).toEqual([dep]);
    expect(await host.admin.listOpsFailures(staff, { operation: 'subject-erasure', scopeId: dep })).toMatchObject([{ stage: 'sign-in-mark-owed' }]);
    unmarkable.delete(dep);
    await pass(subject);
    // Where it runs is marked before its rows are redacted, so they write nothing between.
    expect(calls.indexOf(`mark:${dep}`)).toBeLessThan(calls.lastIndexOf(`redact:${dep}`));
    // Where it runs, on the two tries the old script refused; then in both as the late mark lands, and in both
    // again as the whole erasure runs once more.
    expect(calls.filter((call) => call === `mark:${dep}`)).toHaveLength(6);
    expect(await x.owed(subject)).toEqual([]);
    expect(await x.read(from, subject)).toMatchObject({ state: 'done' });
  });

  it("keeps a round's own reason where an old script cannot take the mark, so a missing door's two rounds are run once each", async () => {
    const x = await tenantOfItsOwn('old-script-no-door');
    const [from, dep] = [await x.at('todo'), await x.at('notes', { master: 'todo' })];
    await host.admin.recordScopeScriptCopy(staff, x.tn, dep, 'notes-old', 'M1', { role: 'source' });
    await host.admin.settleScopeScriptCopy(staff, x.tn, dep, 'notes-old', 'M1', 'retained');
    const subject = dataSubjectId.parse(ulid());
    noDoor.add(dep);
    unmarkable.add(dep);
    try {
      await x.post(from, subject);
      for (let i = 0; i < 4; i++) await pass(subject);
    } finally {
      noDoor.delete(dep);
      unmarkable.delete(dep);
    }
    expect(await host.admin.auditLog(staff, { scopeId: dep, action: 'shredSubject' })).toHaveLength(2);
    expect((await host.admin.listOpsFailures(staff, { scopeId: dep })).filter((f) => f.stage === 'sign-in-mark-owed')).toHaveLength(1);
  });

  it("holds a dependent's own data in the pass when the request stopped between its door and its own-data row, its door still owed", async () => {
    const subject = dataSubjectId.parse(ulid());
    calls.length = 0;
    const real = host.admin.holdOwedErasure!;
    let dependentHolds = 0;
    let skipped: string | undefined;
    // The second dependent's own-data hold fails once: its door row is held, its own-data row is not.
    host.admin.holdOwedErasure = async (actor, tenant, scope, subj, actors) => {
      if (subj === subject && scope !== master && ++dependentHolds === 2) {
        skipped = scope;
        throw new ControlPlaneError(503, 'the ledger did not answer');
      }
      return real.call(host.admin, actor, tenant, scope, subj, actors);
    };
    try {
      await app.request(`/tenants/${t}/scopes/${master}/subjects/${subject}/shred`, { method: 'POST', headers: auth });
    } finally {
      host.admin.holdOwedErasure = real;
    }
    expect(skipped).toBeDefined();
    expect(await owedAt(subject)).not.toContain(skipped);
    expect((await status(subject)).state).not.toBe('done');

    // Its door stays down for a run: the master lands and settles, and the missing own-data row is held, to wait for the door.
    doorDown.add(skipped!);
    try {
      await pass(subject);
      expect(await owedAt(subject)).toEqual([skipped]);
      expect((await status(subject)).state).not.toBe('done');
      expect(calls).not.toContain(`redact:${skipped}`);
    } finally {
      doorDown.delete(skipped!);
    }
    // The door answers: the next run asks it, then erases the own data.
    await pass(subject);
    expect(calls.indexOf(`door:${skipped}`)).toBeGreaterThan(-1);
    expect(calls.indexOf(`door:${skipped}`)).toBeLessThan(calls.indexOf(`redact:${skipped}`));
    expect(await owedAt(subject)).toEqual([]);
    expect(await status(subject)).toMatchObject({ state: 'done' });
  });

  it("erases a dependent's own data at once while its app runs no door, once more after a kept sign-in has run out, and once more when the door first answers", async () => {
    const subject = dataSubjectId.parse(ulid());
    calls.length = 0;
    const redactions = () => calls.filter((call) => call === `redact:${declaring}`).length;
    const ownRow = async () => (await host.admin.dueOwedErasures!(staff, '9999-01-01T00:00:00.000Z', 100)).find((o) => o.subjectId === subject && o.scopeId === declaring);
    const alerts = async (stage: string) =>
      (await host.admin.listOpsFailures(staff, { tenantId: t })).filter((f) => f.message.includes(subject) && f.stage === stage);
    const doorsOwed = async () => (await host.admin.dueDependentErasures!(staff, '9999-01-01T00:00:00.000Z', 100)).filter((o) => o.subjectId === subject).map((o) => o.scopeId);
    noDoor.add(declaring);
    try {
      const asked = Date.now();
      const receipt = await shred(subject);
      expect(receipt.dependents.find((d) => d.scopeId === declaring)).toMatchObject({
        outcome: 'outstanding',
        error: expect.stringContaining('this app takes no people from another app'),
        ownData: { outcome: 'owed', kind: 'door-missing', reason: expect.stringContaining('erased at once; erased again once a sign-in kept from before has run out') },
      });
      // Erased at once, and the next round is not tried before a sign-in kept from before the erasure has run out.
      expect(redactions()).toBe(1);
      expect(Date.parse((await ownRow())!.nextAt) - asked).toBeGreaterThan(PEOPLE_TTL_SECONDS * 1000);
      // The second round, then no more while the door is missing; the door stays owed, and staff are told on the third try.
      // Each run is one try on the row's ladder, whether it erases (a claimed round) or waits.
      const tries = async () => (await ownRow())!.attempts;
      const first = await tries();
      await pass(subject);
      expect(await tries()).toBe(first + 1);
      expect(redactions()).toBe(2);
      expect((await ownRow())!.reason).toContain('erased at once and again after a kept sign-in ran out');
      expect(await alerts('refused')).toEqual([]);
      await pass(subject);
      expect(await tries()).toBe(first + 2);
      await pass(subject);
      expect(await tries()).toBe(first + 3);
      expect(redactions()).toBe(2);
      expect((await ownRow())!.reason).toContain('erased at once and again after a kept sign-in ran out');
      expect(await alerts('refused')).toEqual([expect.objectContaining({ operation: 'subject-erasure', scopeId: declaring, status: 501 })]);
      expect(await doorsOwed()).toEqual([declaring]);
      expect(await status(subject)).toMatchObject({
        state: 'done-here',
        stillOwed: { ownData: [declaring] },
        receipt: { dependents: expect.arrayContaining([expect.objectContaining({ scopeId: declaring, ownData: expect.objectContaining({ kind: 'door-missing' }) })]) },
      });
      // Owed a week: the long-owed alert too, once.
      const db = new Database(join(dir, '_directory.sqlite'));
      const day = 24 * 60 * 60_000;
      db.prepare('UPDATE _substrat_owed_erasures SET first_at = ?, attempts = 9, next_at = ? WHERE subject_id = ? AND scope_id = ?')
        .run(new Date(Date.now() - 8 * day).toISOString(), new Date(Date.now() - 1000).toISOString(), subject, declaring);
      db.close();
      await pass(subject);
      await pass(subject);
      expect(await alerts('owed')).toHaveLength(1);
      expect(redactions()).toBe(2);
    } finally {
      noDoor.delete(declaring);
    }
    // A version with the door: it is asked, then the own data is erased once more, and nothing is owed.
    await pass(subject);
    expect(redactions()).toBe(3);
    expect(await owedAt(subject)).toEqual([]);
    expect(await doorsOwed()).toEqual([]);
    expect(await status(subject)).toMatchObject({ state: 'done' });
  });

  it('names on the receipt and in the status an app only a contradicted past link leads to, and says so when the installs cannot be read', async () => {
    // Its own tenant: notes once took its people from todo, but that install is gone and the live notes takes them from
    // manyfold. board takes its people from notes, so only the old link leads to it.
    const t2 = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t2, slug: `past-link-${t2.toLowerCase()}`, name: 'Past link' });
    await host.admin.grantEntitlement(staff, t2, 'erasure');
    const at = async (vertical: string, people?: { master: string }): Promise<ScopeId> => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t2, scopeId: s, vertical });
      await host.admin.activateScope(staff, t2, s);
      const id = ulid();
      await host.admin.publishVersion(staff, {
        id, verticalSlug: vertical, version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g',
        deploymentRef: `${vertical}-${id.toLowerCase()}`,
        manifestJson: JSON.stringify({ version: '1.0.0', entry: 'worker.js', compatibilityDate: '2025-01-01', digests: { manifest: 'm', permission: 'p', migration: 'g' }, ...(people ? { calls: [people.master], people } : {}) }),
      });
      await host.admin.admitVersion(staff, id).catch(() => undefined);
      await host.admin.bindScopeVersion(staff, t2, s, id);
      return s;
    };
    const m = await at('todo');
    const gone = await at('notes', { master: 'todo' });
    await at('notes', { master: 'manyfold' });
    const behind = await at('board', { master: 'notes' });
    await host.admin.archiveScope(staff, t2, gone);
    await host.admin.reapScope(staff, t2, gone, { force: true });
    const subject = dataSubjectId.parse(ulid());

    const res = await app.request(`/tenants/${t2}/scopes/${m}/subjects/${subject}/shred`, { method: 'POST', headers: auth });
    expect(res.status, await res.clone().text()).toBe(200);
    const receipt = (await res.json()) as SubjectShredReceipt;
    expect(receipt.dependents).toEqual([]);
    expect(receipt.notReached).toEqual([{ vertical: 'board', scopeId: behind, via: 'notes', reason: expect.stringContaining('erase them at the app notes takes its people from now') }]);
    const read = async () => (await (await app.request(`/tenants/${t2}/scopes/${m}/subjects/${subject}/shred`, { headers: auth })).json()) as SubjectShredStatus;
    expect(await read()).toMatchObject({ state: 'done-here', stillOwed: { forks: [], dependents: [], notReached: [{ scopeId: behind }] } });
    // Staff do what the reason says and erase the person at that app itself: it is no longer named, and the erasure is done.
    const there = await app.request(`/tenants/${t2}/scopes/${behind}/subjects/${subject}/shred`, { method: 'POST', headers: auth });
    expect(there.status, await there.clone().text()).toBe(200);
    expect(await read()).toMatchObject({ state: 'done' });

    // The installs cannot be read: the status says it cannot tell what was left out, and is not done.
    const listScopes = host.admin.listScopes;
    host.admin.listScopes = async () => { throw new ControlPlaneError(503, 'the directory did not answer'); };
    try {
      const unread = await read();
      expect(unread).toMatchObject({ state: 'done-here', stillOwed: { notReachedUnread: expect.stringContaining('could not be read') } });
      expect(unread.state === 'done-here' && unread.stillOwed.notReached).toBeUndefined();
    } finally {
      host.admin.listScopes = listScopes;
    }
  });

  it("goes on past an uninstalled app whose versions are gone: each app behind it is named on the receipt and in the status, by a request and by the pass", async () => {
    // No version of shelf is left, so whose people it took is not known. ticket0 takes its people from it, and board from
    // ticket0; tock takes them from todo.
    const { tn, at, post, read, owed } = await tenantOfItsOwn('gone-link');
    await host.admin.registerVertical(staff, { slug: 'shelf', name: 'shelf', source: 'cli' });
    const m = await at('todo');
    const gone = await at('shelf', { master: 'todo' });
    const reached = await at('tock', { master: 'todo' });
    const behind = await at('ticket0', { master: 'shelf' });
    const last = await at('board', { master: 'ticket0' });
    await host.admin.archiveScope(staff, tn, gone);
    await host.admin.reapScope(staff, tn, gone, { force: true });
    const deleted = await app.request('/verticals/shelf', { method: 'DELETE', headers: auth });
    expect(deleted.status, await deleted.clone().text()).toBe(200);
    const named = [
      { vertical: 'ticket0', scopeId: behind, via: 'shelf', reason: expect.stringContaining(`the version of shelf that would say whose people it took is gone (scope ${gone},`) },
      { vertical: 'board', scopeId: last, via: 'ticket0', reason: expect.stringContaining('the version of shelf that would say') },
    ];

    const subject = dataSubjectId.parse(ulid());
    calls.length = 0;
    const receipt = await post(m, subject);
    expect(receipt.dependents).toMatchObject([{ vertical: 'tock', scopeId: reached, outcome: 'erased' }]);
    expect(receipt.notReached).toEqual(named);
    expect(calls.filter((c) => c.endsWith(behind) || c.endsWith(last))).toEqual([]);
    expect(await read(m, subject)).toMatchObject({ state: 'done-here', stillOwed: { dependents: [], notReached: named } });
    // Asked by hand, as the reason says: there the walk goes on to board, so nothing is left out.
    expect((await post(behind, subject)).notReached).toBeUndefined();
    expect(await read(m, subject)).toMatchObject({ state: 'done' });

    // The pass answers as the request does: an erasure owed because the directory could not be read is finished by it.
    const waiting = dataSubjectId.parse(ulid());
    const versionManifest = host.admin.versionManifest;
    host.admin.versionManifest = async () => { throw new ControlPlaneError(503, 'the directory did not answer'); };
    try {
      await expectOwed(await app.request(`/tenants/${tn}/scopes/${m}/subjects/${waiting}/shred`, { method: 'POST', headers: auth }), 503);
    } finally {
      host.admin.versionManifest = versionManifest;
    }
    expect(await owed(waiting)).toEqual([m]);
    // A live install's running version not on record still refuses whole, and the owed row says which install it is.
    host.admin.versionManifest = async (actor, vertical, id) => {
      if (vertical === 'tock') throw substratError('not_found', `unknown version ${id}`);
      return versionManifest(actor, vertical, id);
    };
    try {
      await pass(waiting);
      expect((await host.admin.owedErasures!(staff, tn)).erasures.find((o) => o.subjectId === waiting)?.reason)
        .toBe(`404: the running version of the install ${reached} of tock is not on record, so whether it holds the person is not known`);
    } finally {
      host.admin.versionManifest = versionManifest;
    }
    await pass(waiting);
    expect(await owed(waiting)).toEqual([]);
    expect(await read(m, waiting)).toMatchObject({ state: 'done-here', stillOwed: { dependents: [], notReached: named } });
  });

  it('follows people.master to the end of the chain: the app behind a refusing one is erased and named with via, and the pass asks nothing twice', async () => {
    const subject = dataSubjectId.parse(ulid());
    calls.length = 0;
    refusing.add(declaring);
    try {
      const receipt = await shred(subject);
      expect(receipt.dependents?.find((d) => d.scopeId === further)).toMatchObject({ via: 'notes', outcome: 'erased', ownData: { outcome: 'erased' } });
      expect(receipt.dependents?.find((d) => d.scopeId === declaring)).not.toHaveProperty('via');
      expect(await owedAt(subject)).toEqual([declaring]);
    } finally {
      refusing.delete(declaring);
    }
    expect(calls).toContain(`redact:${further}`);
    await pass(subject);
    expect(calls).toContain(`redact:${declaring}`);
    // Each door once in all: the pass found the app behind already erased and walked no further.
    expect(asksFor.filter((a) => a === `${further}:${subject}`)).toHaveLength(1);
    expect(asksFor.filter((a) => a === `${declaring}:${subject}`)).toHaveLength(1);
    expect(await owedAt(subject)).toEqual([]);
    expect((await status(subject)).receipt?.dependents?.find((d) => d.scopeId === further)).toMatchObject({ via: 'notes' });
  });

  it("reaches a dependent app's forks as a direct erasure does: each is held, tried, and keeps the status from done while it is owed", async () => {
    const { at, post, read, owed } = await tenantOfItsOwn('dependent-fork');
    const m = await at('todo');
    const dep = await at('notes', { master: 'todo' });
    // A copy of the dependent whose version now takes its people from nowhere: no walk of the chain finds it.
    const fork = await at('notes', undefined, dep);
    const subject = dataSubjectId.parse(ulid());
    calls.length = 0;
    refusing.add(fork);
    try {
      const receipt = await post(m, subject);
      expect(receipt.dependents?.find((d) => d.scopeId === dep)).toMatchObject({ outcome: 'erased', ownData: { outcome: 'erased' } });
      expect(await owed(subject)).toEqual([fork]);
      expect(await read(m, subject)).toMatchObject({ state: 'done-here', stillOwed: { ownData: [fork] } });
      // The dependent's own status names it as one of its forks.
      expect(await read(dep, subject)).toMatchObject({ state: 'done-here', stillOwed: { forks: [fork] } });
    } finally {
      refusing.delete(fork);
    }
    await pass(subject);
    expect(calls).toContain(`redact:${fork}`);
    expect(await owed(subject)).toEqual([]);
    expect(await read(m, subject)).toMatchObject({ state: 'done' });
  });

  it("keeps the status from done while a dependent's own data is owed, though the records of its door are gone", async () => {
    const { tn, at, post, read } = await tenantOfItsOwn('owed-without-door-rows');
    const m = await at('todo');
    const dep = await at('notes', { master: 'todo' });
    const subject = dataSubjectId.parse(ulid());
    refusing.add(dep);
    try {
      await post(m, subject);
    } finally {
      refusing.delete(dep);
    }
    expect(await read(m, subject)).toMatchObject({ state: 'done-here', stillOwed: { ownData: [dep] } });
    // The door's records go, as a directory restore from before them, or a run of later erasures, leaves them out of reach.
    const db = new Database(join(dir, '_directory.sqlite'));
    try {
      db.prepare("DELETE FROM _substrat_admin_log WHERE action = 'eraseAtDependents' AND tenant_id = ?").run(tn);
    } finally {
      db.close();
    }
    expect(await read(m, subject)).toMatchObject({ state: 'done-here', stillOwed: { ownData: [dep] } });
  });

  it('answers the same status to a repeated erasure: a line confirmed once stays confirmed', async () => {
    const { at, post, read } = await tenantOfItsOwn('repeat');
    const m = await at('todo');
    const mid = await at('notes', { master: 'todo' });
    const end = await at('board', { master: 'notes' });
    onceOnly.add(end);
    try {
      const subject = dataSubjectId.parse(ulid());
      await post(m, subject);
      const first = await read(m, subject);
      expect(first).toMatchObject({ state: 'done' });
      await post(m, subject);
      const second = await read(m, subject);
      expect(second.state).toBe(first.state);
      expect(second.state === 'done' && second.receipt.dependents.find((d) => d.scopeId === end)?.ownData?.outcome).not.toBe('not-found');
      void mid;
    } finally {
      onceOnly.delete(end);
    }
  });

  /**
   * A millisecond after the tenant's newest admin row, and never before now. Two rows of one millisecond are in no order
   * a test can count on: a status reads the log back by id, and takes a row of the receipt's own millisecond as no later.
   */
  const afterNewest = (db: InstanceType<typeof Database>, tenant: string): number => {
    const { id } = db.prepare('SELECT max(id) AS id FROM _substrat_admin_log WHERE tenant_id = ?').get(tenant) as { id: string | null };
    return Math.max(Date.now(), id === null ? 0 : ulidTime(id) + 1);
  };
  /** `count` admin rows for other people, newer than anything before, in one batch: as a busy tenant's later erasures leave them. */
  const plantOthers = (count: number, row: { action: string; tenant: string; scope?: ScopeId }) => {
    const db = new Database(join(dir, '_directory.sqlite'));
    try {
      const at = afterNewest(db, row.tenant);
      db.prepare(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
         INSERT INTO _substrat_admin_log (id, actor, action, tenant_id, scope_id, after, at)
         SELECT ? || printf('%012d', i), ?, ?, ?, ?, json_object('subjectId', 'other-' || i, 'dependents', json_array()), ? FROM n`,
      ).run(count, `${ulidFloor(at).slice(0, 10)}Z${ulid().slice(-3)}`, staff, row.action, row.tenant, row.scope ?? null, new Date(at).toISOString());
    } finally {
      db.close();
    }
  };
  /** The same API over the same host, reading the admin log back two rows a page, two pages at most. */
  const shortReader = () => createControlPlaneApi({
    host, authenticate: UNSAFE_devPlatformActorAuth(), verticals: {}, resolveVerticalRef: async () => deployment, erasureStatusLog: { page: 2, pages: 2 },
  });

  it("keeps a not-found line in view however many rows of other people's erasures come after it, or says the record was not read far enough", async () => {
    const { tn, at, post, read } = await tenantOfItsOwn('busy-tenant');
    const m = await at('todo');
    await at('notes', { master: 'todo' });
    const end = await at('board', { master: 'notes' });
    knowsNone.add(end);
    try {
      const subject = dataSubjectId.parse(ulid());
      await post(m, subject);
      const first = await read(m, subject);
      // The bare id for an old reader, and beside it the app, the reason code and what to do next; the note says first
      // that only this scope is done, and why.
      expect(first).toMatchObject({
        state: 'done-here',
        stillOwed: { unconfirmed: [end], unconfirmedApps: [{ vertical: 'board', scopeId: end, via: 'notes', reason: 'not-found', next: SHRED_UNCONFIRMED_NEXT['not-found'] }] },
      });
      expect(first.state === 'done-here' && first.note).toMatch(
        /^This scope is erased as far as its app declares, but the erasure is not finished: it is not confirmed at board: nothing was found there under the person's id \(unconfirmedApps\)\. Done here means /,
      );
      plantOthers(201, { action: 'eraseAtDependents', tenant: tn });
      expect(await read(m, subject)).toMatchObject({ state: 'done-here', stillOwed: { unconfirmed: [end] } });
      const short = (await (await shortReader().request(`/tenants/${tn}/scopes/${m}/subjects/${subject}/shred`, { headers: auth })).json()) as SubjectShredStatus;
      expect(short).toMatchObject({ state: 'done-here', stillOwed: { recordUnread: expect.stringContaining('the apps that take their people from here') } });
      // The defaults: 25 pages of 200 rows, then the same answer.
      plantOthers(5000, { action: 'eraseAtDependents', tenant: tn });
      expect(await read(m, subject)).toMatchObject({ state: 'done-here', stillOwed: { recordUnread: expect.stringContaining('read back 5000 rows') } });
    } finally {
      knowsNone.delete(end);
    }
  });

  it("keeps a dependent's own receipt in view however many erasures of other people its scope has had since, or says it was not read far enough", async () => {
    const { tn, at, post, read } = await tenantOfItsOwn('busy-dependent');
    const m = await at('todo');
    await at('notes', { master: 'todo' });
    const end = await at('board', { master: 'notes' });
    knowsNone.add(end);
    try {
      const subject = dataSubjectId.parse(ulid());
      await post(m, subject);
      expect(await read(m, subject)).toMatchObject({ state: 'done-here', stillOwed: { unconfirmed: [end] } });
      plantOthers(201, { action: 'shredSubject', tenant: tn, scope: end });
      expect(await read(m, subject)).toMatchObject({ state: 'done-here', stillOwed: { unconfirmed: [end] } });
      const short = (await (await shortReader().request(`/tenants/${tn}/scopes/${m}/subjects/${subject}/shred`, { headers: auth })).json()) as SubjectShredStatus;
      expect(short).toMatchObject({ state: 'done-here', stillOwed: { recordUnread: expect.stringContaining(`the erasure rows of scope ${end}`) } });
    } finally {
      knowsNone.delete(end);
    }
  });

  /** One admin row, newer than anything before unless `at` is given. */
  const plantRow = (row: { action: string; tenant: string; scope?: ScopeId; after: unknown; at?: string }) => {
    const db = new Database(join(dir, '_directory.sqlite'));
    try {
      const at = row.at ?? new Date(afterNewest(db, row.tenant)).toISOString();
      db.prepare('INSERT INTO _substrat_admin_log (id, actor, action, tenant_id, scope_id, after, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        // The id follows the row's time, as a real row's does (`ulid` itself never goes back): the status reads the log back by id.
        .run(ulidFloor(Date.parse(at)).slice(0, 10) + ulid().slice(10), staff, row.action, row.tenant, row.scope ?? null, JSON.stringify(row.after), at);
    } finally {
      db.close();
    }
  };

  it("keeps a not-found line unconfirmed when the erasure that asked its door stayed owed and landed two tries later", async () => {
    const { tn, at, read, owed } = await tenantOfItsOwn('three-tries');
    const m = await at('todo');
    const mid = await at('notes', { master: 'todo' });
    // Further down the chain, where a door that finds no one leaves the line `not-found`.
    const dep = await at('board', { master: 'notes' });
    const subject = dataSubjectId.parse(ulid());
    const receipts = async () => (await host.admin.auditLog(staff, { tenantId: tn, scopeId: m, action: 'shredSubject' }))
      .filter((r) => (r.after as { subjectId?: string } | null)?.subjectId === subject).length;
    // The fork search after each of the master's first two receipts fails: its own-data row at the dependent has settled
    // by then, and the master's is still held, which tells it from the dependent's own searches.
    const real = host.admin.listScopes.bind(host.admin);
    let failed = 0;
    let lastFailedAt = 0;
    host.admin.listScopes = async (actor, filter) => {
      if (filter?.tenantId === tn && filter.limit !== undefined && failed < 2) {
        const n = await receipts();
        const held = await owed(subject);
        if (n > lastFailedAt && held.includes(m) && !held.includes(dep) && !held.includes(mid)) {
          failed += 1;
          lastFailedAt = n;
          throw new ControlPlaneError(503, 'the directory did not answer');
        }
      }
      return real(actor, filter);
    };
    knowsNone.add(dep);
    try {
      const res = await app.request(`/tenants/${tn}/scopes/${m}/subjects/${subject}/shred`, { method: 'POST', headers: auth });
      expect(res.status).toBe(202);
      await pass(subject);
      await pass(subject);
    } finally {
      host.admin.listScopes = real;
      knowsNone.delete(dep);
    }
    // Three receipts, the door asked once, on the first try.
    expect(failed).toBe(2);
    expect(await receipts()).toBe(3);
    expect(await owed(subject)).toEqual([]);
    expect(await read(m, subject)).toMatchObject({ state: 'done-here', stillOwed: { unconfirmed: [dep] } });
  });

  it("counts another master's line for a dependent until a newer one confirms the person there", async () => {
    const { at, post, read } = await tenantOfItsOwn('two-masters');
    const m = await at('todo');
    const other = await at('todo');
    await at('notes', { master: 'todo' });
    const dep = await at('board', { master: 'notes' });
    const subject = dataSubjectId.parse(ulid());
    // The other master's erasure reaches the dependent first, and nothing is found there.
    knowsNone.add(dep);
    try {
      await post(other, subject);
    } finally {
      knowsNone.delete(dep);
    }
    expect(await read(other, subject)).toMatchObject({ state: 'done-here', stillOwed: { unconfirmed: [dep] } });
    // This master's erasure reaches it again, and the door finds the person: the newest line is what both statuses read.
    await post(m, subject);
    expect(await read(m, subject)).toMatchObject({ state: 'done' });
    expect(await read(other, subject)).toMatchObject({ state: 'done' });
  });

  it("does not answer done for an erasure a later settle with the scope gone follows, however many such rows of other people come after it", async () => {
    const { tn, at, post, read } = await tenantOfItsOwn('gone-behind-others');
    const m = await at('todo');
    const subject = dataSubjectId.parse(ulid());
    await post(m, subject);
    expect(await read(m, subject)).toMatchObject({ state: 'done' });
    plantRow({ action: 'subjectShredOwed', tenant: tn, scope: m, after: { subjectId: subject, outcome: 'refused', attempts: 2, reason: 'scope gone' } });
    plantOthers(201, { action: 'subjectShredOwed', tenant: tn, scope: m });
    expect((await read(m, subject)).state).not.toMatch(/^done/);
    const short = (await (await shortReader().request(`/tenants/${tn}/scopes/${m}/subjects/${subject}/shred`, { headers: auth })).json()) as SubjectShredStatus;
    expect(short).toMatchObject({ state: 'done-here', stillOwed: { recordUnread: expect.stringContaining("this scope's erasure rows back to its receipt") } });
  });

  /** The tenant's door rows (`eraseAtDependents`), which the earlier-find read takes the newest 200 of. */
  const doorRows = (tn: string): number => {
    const db = new Database(join(dir, '_directory.sqlite'));
    try {
      return (db.prepare("SELECT count(*) AS n FROM _substrat_admin_log WHERE action = 'eraseAtDependents' AND tenant_id = ?").get(tn) as { n: number }).n;
    } finally {
      db.close();
    }
  };

  it("shows a dependent's newest round in its own counts and every round of the erasure in allRounds", async () => {
    const { tn, at, post, read } = await tenantOfItsOwn('rounds');
    const m = await at('todo');
    const dep = await at('notes', { master: 'todo' });
    const subject = dataSubjectId.parse(ulid());
    await post(m, subject);
    const lineOf = async () => {
      const s = await read(m, subject);
      return s.state === 'done' || s.state === 'done-here' ? s.receipt.dependents?.find((d) => d.scopeId === dep)?.ownData : undefined;
    };
    const first = await lineOf();
    expect(first?.outcome === 'erased' || first?.outcome === 'nothing-declared').toBe(true);
    // One round: no total beside it.
    expect(first).not.toHaveProperty('allRounds');
    // A later round of the same erasure that found nothing, as a retry leaves it: its receipt, newer than the first.
    const db = new Database(join(dir, '_directory.sqlite'));
    let earlier: SubjectShredReceipt;
    try {
      earlier = JSON.parse((db.prepare("SELECT after FROM _substrat_admin_log WHERE action = 'shredSubject' AND scope_id = ? ORDER BY at DESC LIMIT 1").get(dep) as { after: string }).after);
    } finally {
      db.close();
    }
    // A round that erased something, and a later one of the same erasure that found nothing, as a retry leaves them.
    const some = { ...earlier, eventsRedacted: 3, verticalRows: [{ module: 'notes', entityType: 'note', mode: 'delete', rows: 2 }] };
    const nothing = { ...earlier, eventsRedacted: 0, intentsRedacted: 0, jobRunsRedacted: 0, verticalRows: [{ module: 'notes', entityType: 'note', mode: 'delete', rows: 0 }], hookRows: [], storeErasures: [] };
    plantRow({ action: 'shredSubject', tenant: tn, scope: dep, after: some, at: new Date(Date.now() + 500).toISOString() });
    plantRow({ action: 'shredSubject', tenant: tn, scope: dep, after: nothing, at: new Date(Date.now() + 1000).toISOString() });
    const line = await lineOf();
    const rowsOf = (r: SubjectShredReceipt) => [...r.verticalRows, ...r.hookRows].reduce((n, x) => n + x.rows, 0);
    // The line's own counts are the newest round's (nothing); allRounds holds all three.
    expect(line).toMatchObject({ outcome: 'erased', eventsRedacted: 0, rowsErased: 0, allRounds: { rounds: 3, eventsRedacted: earlier.eventsRedacted + 3, rowsErased: rowsOf(earlier) + 2 } });
  });

  /** A receipt at `scope` for the person, planted `ms` from now: a round of its own data that erased `events` and `rows`. */
  const roundAt = (tn: string, scope: ScopeId, subject: string, events: number, rows: number, ms: number) => {
    const db = new Database(join(dir, '_directory.sqlite'));
    let base: SubjectShredReceipt;
    try {
      base = JSON.parse((db.prepare("SELECT after FROM _substrat_admin_log WHERE action = 'shredSubject' AND scope_id = ? ORDER BY at DESC LIMIT 1").get(scope) as { after: string }).after);
    } finally {
      db.close();
    }
    const at = new Date(Date.now() + ms).toISOString();
    plantRow({ action: 'shredSubject', tenant: tn, scope, at, after: { ...base, subjectId: subject, eventsRedacted: events, intentsRedacted: 0, jobRunsRedacted: 0,
      verticalRows: [{ module: 'notes', entityType: 'note', mode: 'delete', rows }], hookRows: [], storeErasures: [] } });
    return at;
  };

  it.each([
    // 1060's two shapes (TEST): an app with no people door, whose data went in its first round, and one out of reach
    // until its last round, which took it all.
    ['no people door', [[1, 1], [0, 0]], 'door-missing: 404 no people door', { rounds: 2, eventsRedacted: 1, rowsErased: 1 }, { eventsRedacted: 0, rowsErased: 0 }],
    ['out of reach', [[1, 1]], 'door-down: 503 Service Unavailable', undefined, { eventsRedacted: 1, rowsErased: 1 }],
  ] as const)('gives an owed line its rounds so far as numbers and a done line every round, and says when the last part finished: %s', async (_name, [first, ...rest], doorReason, soFar, last) => {
    const { tn, at, post, read } = await tenantOfItsOwn(`rounds-${_name.replace(/ /g, '-')}`);
    const m = await at('todo');
    const dep = await at('notes', { master: 'todo' });
    const subject = dataSubjectId.parse(ulid());
    await post(m, subject);
    const lineOf = async () => {
      const s = await read(m, subject);
      return { s, own: s.state === 'done' || s.state === 'done-here' ? s.receipt.dependents?.find((d) => d.scopeId === dep)?.ownData : undefined };
    };
    // Still owed after a round that landed (the no-door case) or after none (out of reach).
    await host.admin.holdOwedErasure!(staff, tn as never, dep, subject, null);
    const landed = soFar !== undefined;
    if (landed) roundAt(tn, dep, subject, first[0], first[1], 500);
    // Out of reach, the door itself is owed too, and its row has the 503: the own data waits on it.
    const door = { vertical: 'notes', scopeId: dep };
    if (!landed) {
      await host.admin.holdDependentErasures!(staff, tn as never, subject, [door]);
      await host.admin.recordDependentErasures!(staff, tn as never, subject, [{ ...door, outcome: 'outstanding', attempts: 1, error: doorReason }]);
    }
    await host.admin.recordOwedErasure!(staff, tn as never, dep, subject, { outcome: 'owed', reason: landed ? ownDataRoundReason(1, null, doorReason) : ownDataWaitReason(doorReason) });
    const owed = (await lineOf()).own;
    expect(owed).toMatchObject({ outcome: 'owed', kind: landed ? 'door-missing' : 'door-down' });
    // The fixture's own first receipt (nothing) is a round too: the numbers so far are every landed round's.
    if (landed) expect(owed).toMatchObject({ erasedSoFar: { eventsRedacted: soFar.eventsRedacted, rowsErased: soFar.rowsErased } });
    else expect(owed?.outcome === 'owed' ? (owed.erasedSoFar?.eventsRedacted ?? 0) : 0).toBe(0);
    // The door answers, the last round lands and the row settles.
    if (!landed) await host.admin.recordDependentErasures!(staff, tn as never, subject, [{ ...door, outcome: 'erased', logins: 1, seats: 1, attempts: 2 }]);
    let finalAt = '';
    for (const [i, [e, r]] of (landed ? rest : [first]).entries()) finalAt = roundAt(tn, dep, subject, e, r, 1000 + i * 500);
    await host.admin.recordOwedErasure!(staff, tn as never, dep, subject, { outcome: 'done' });
    const { s, own } = await lineOf();
    expect(own).toMatchObject({ outcome: 'erased', ...last, allRounds: { eventsRedacted: 1, rowsErased: 1 } });
    // at stays when the erasure landed at this scope; finishedEverywhereAt is the last part, the dependent's final round.
    expect(s).toMatchObject({ state: 'done', finishedEverywhereAt: finalAt });
    expect(s.state === 'done' && s.at < finalAt).toBe(true);
  });

  it("shows the newest own-data answer, kind and reason together, over a row held and never tried, in the status and the owed list", async () => {
    const { tn, at, post, read } = await tenantOfItsOwn('own-not-asked');
    const m = await at('todo');
    const dep = await at('notes', { master: 'todo' });
    const subject = dataSubjectId.parse(ulid());
    await post(m, subject);
    // Right after the request: the own-data row held, never tried ("not asked yet"), and the receipt's line, written
    // since, saying the door was down.
    await host.admin.holdOwedErasure!(staff, tn as never, dep, subject, null);
    const waiting = ownDataWaitReason('door-down: 503 Service Unavailable');
    plantRow({ action: 'eraseAtDependents', tenant: tn, at: new Date(Date.now() + 1000).toISOString(), after: { subjectId: subject, dependents: [
      { vertical: 'notes', scopeId: dep, outcome: 'erased', logins: 1, seats: 1, attempts: 1, ownData: { outcome: 'owed', kind: 'door-down', reason: waiting } },
    ] } });
    const s = await read(m, subject);
    expect(s.state === 'done-here' && s.receipt.dependents?.find((d) => d.scopeId === dep)?.ownData).toMatchObject({ outcome: 'owed', kind: 'door-down', reason: waiting });
    const list = (await (await app.request(`/tenants/${tn}/erasures/owed`, { headers: auth })).json()) as OwedErasureList;
    expect(list.erasures.find((e) => e.scopeId === dep && e.subjectId === subject)?.reason).toBe(waiting);
  });

  it("counts a dependent's rounds from the erasure's first try at the master, also those that landed before its receipt", async () => {
    const { tn, at, post, read } = await tenantOfItsOwn('rounds-early');
    const m = await at('todo');
    const dep = await at('notes', { master: 'todo' });
    const subject = dataSubjectId.parse(ulid());
    await post(m, subject);
    const lineOf = async () => {
      const s = await read(m, subject);
      return s.state === 'done' || s.state === 'done-here' ? s.receipt.dependents?.find((d) => d.scopeId === dep)?.ownData : undefined;
    };
    // A round at the dependent that landed before the master's receipt (the pass ran it while the master was owed).
    roundAt(tn, dep, subject, 3, 2, -2000);
    // While the master's record says it landed at its first try, the erasure began at its receipt: that round is not this one's.
    expect(await lineOf()).not.toHaveProperty('allRounds');
    // The master's first try failed partway (an `owed` row, attempts 1) and it settled on a later one (a `done` row).
    plantRow({ action: 'subjectShredOwed', tenant: tn, scope: m, at: new Date(Date.now() - 3000).toISOString(), after: { subjectId: subject, outcome: 'owed', attempts: 1, nextAt: new Date().toISOString(), reason: 'timed out' } });
    plantRow({ action: 'subjectShredOwed', tenant: tn, scope: m, at: new Date(Date.now() + 10).toISOString(), after: { subjectId: subject, outcome: 'done', attempts: 2 } });
    const line = await lineOf();
    // Both rounds: the early one (3 events, 2 rows) and the fixture's own.
    expect(line).toMatchObject({ allRounds: { rounds: 2, eventsRedacted: (line?.outcome === 'erased' ? line.eventsRedacted : 0) + 3 } });
  });

  it("counts a dependent's rounds from its first door line since the previous receipt, when the master's first try stopped before it wrote its owed row", async () => {
    const { tn, at, post, read } = await tenantOfItsOwn('rounds-no-owed-row');
    const m = await at('todo');
    const dep = await at('notes', { master: 'todo' });
    const subject = dataSubjectId.parse(ulid());
    await post(m, subject);
    const lineOf = async () => {
      const s = await read(m, subject);
      return s.state === 'done' || s.state === 'done-here' ? s.receipt.dependents?.find((d) => d.scopeId === dep)?.ownData : undefined;
    };
    // A round before the master's receipt, with no `subjectShredOwed` row at the master and no door line before it:
    // nothing ties it to this erasure.
    roundAt(tn, dep, subject, 3, 2, -2000);
    expect(await lineOf()).not.toHaveProperty('allRounds');
    // The pass asked the dependent's door before that round (its line), while the master's first try had stopped without
    // a record: the round is this erasure's.
    plantRow({ action: 'eraseAtDependents', tenant: tn, at: new Date(Date.now() - 2500).toISOString(), after: { subjectId: subject, dependents: [
      { vertical: 'notes', scopeId: dep, outcome: 'erased', logins: 1, seats: 1, attempts: 1 },
    ] } });
    const line = await lineOf();
    expect(line).toMatchObject({ allRounds: { rounds: 2, eventsRedacted: (line?.outcome === 'erased' ? line.eventsRedacted : 0) + 3 } });
  });

  it('keeps a deferred own-data row (no try counted, a door-wait reason) over a newer door line: never tried means the hold\'s reason too', async () => {
    const { tn, at, post, read } = await tenantOfItsOwn('own-deferred');
    const m = await at('todo');
    const dep = await at('notes', { master: 'todo' });
    const subject = dataSubjectId.parse(ulid());
    await post(m, subject);
    // The door is down (its row tried, 503), and the own data deferred behind it: attempts still 0, its reason the wait.
    const door = { vertical: 'notes', scopeId: dep };
    await host.admin.holdDependentErasures!(staff, tn as never, subject, [door]);
    await host.admin.recordDependentErasures!(staff, tn as never, subject, [{ ...door, outcome: 'outstanding', attempts: 1, error: 'door-down: 503 Service Unavailable' }]);
    await host.admin.holdOwedErasure!(staff, tn as never, dep, subject, null);
    const waiting = ownDataWaitReason('door-down: 503 Service Unavailable');
    const db = new Database(join(dir, '_directory.sqlite'));
    try {
      db.prepare('UPDATE _substrat_owed_erasures SET last_error = ? WHERE scope_id = ? AND subject_id = ?').run(waiting, dep, subject);
    } finally {
      db.close();
    }
    // A newer door line carrying other own-data words: not an answer over a row that has its own.
    plantRow({ action: 'eraseAtDependents', tenant: tn, at: new Date(Date.now() + 1000).toISOString(), after: { subjectId: subject, dependents: [
      { ...door, outcome: 'outstanding', attempts: 1, error: 'door-down: 503 Service Unavailable', ownData: { outcome: 'owed', kind: 'erasure', reason: 'the erasure did not land' } },
    ] } });
    const s = await read(m, subject);
    expect(s.state === 'done-here' && s.receipt.dependents?.find((d) => d.scopeId === dep)?.ownData).toMatchObject({ outcome: 'owed', kind: 'door-down', reason: waiting });
    const list = (await (await app.request(`/tenants/${tn}/erasures/owed`, { headers: auth })).json()) as OwedErasureList;
    expect(list.erasures.find((e) => e.scopeId === dep && e.subjectId === subject)?.reason).toBe(waiting);
  });

  it('says not-found only when the earlier records were read in full: one row below their limit, and not at it', async () => {
    const { tn, at, post, read } = await tenantOfItsOwn('earlier-limit');
    const m = await at('todo');
    await at('notes', { master: 'todo' });
    const end = await at('board', { master: 'notes' });
    knowsNone.add(end);
    try {
      const subject = dataSubjectId.parse(ulid());
      await post(m, subject);
      const reasonOf = async () => {
        const s = await read(m, subject);
        return s.state === 'done-here' ? { reason: s.stillOwed.unconfirmedApps?.map((a) => a.reason), recordUnread: s.stillOwed.recordUnread, note: s.note } : s.state;
      };
      // 199 door rows: the read came back short of its 200, so it saw every row there is.
      plantOthers(199 - doorRows(tn), { action: 'eraseAtDependents', tenant: tn });
      expect(await reasonOf()).toEqual({ reason: ['not-found'], recordUnread: undefined, note: expect.stringContaining("nothing was found there under the person's id") });
      // 200: the read came back full, so an earlier find may lie beyond it, and recordUnread names that read.
      plantOthers(1, { action: 'eraseAtDependents', tenant: tn });
      expect(await reasonOf()).toEqual({
        reason: ['earlier-record-not-read'],
        recordUnread: expect.stringContaining(`whether an earlier erasure found the person at scope ${end} is not known: only the newest 200 rows`),
        note: expect.stringMatching(/it is not confirmed at board: nothing was found there now, and an earlier find may lie beyond the records read \(unconfirmedApps, recordUnread\)/),
      });
    } finally {
      knowsNone.delete(end);
    }
  });

  it('does not call a person found long ago not-found once newer rows push that find past what is read', async () => {
    const { tn, at, post, read } = await tenantOfItsOwn('found-long-ago');
    const m = await at('todo');
    await at('notes', { master: 'todo' });
    const end = await at('board', { master: 'notes' });
    onceOnly.add(end);
    try {
      const subject = dataSubjectId.parse(ulid());
      await post(m, subject);
      await post(m, subject);
      // The earlier find is in reach: confirmed.
      expect(await read(m, subject)).toMatchObject({ state: 'done' });
      // Other people's erasures, newer than it, fill both reads.
      plantOthers(200, { action: 'eraseAtDependents', tenant: tn });
      plantOthers(200, { action: 'shredSubject', tenant: tn, scope: end });
      const s = await read(m, subject);
      expect(s).toMatchObject({
        state: 'done-here',
        stillOwed: { unconfirmed: [end], unconfirmedApps: [{ vertical: 'board', scopeId: end, reason: 'earlier-record-not-read', next: SHRED_UNCONFIRMED_NEXT['earlier-record-not-read'] }] },
      });
      expect(SHRED_UNCONFIRMED_NEXT['earlier-record-not-read']).not.toMatch(/id of its own/);
    } finally {
      onceOnly.delete(end);
    }
  });

  it("is never done while a receipt names what nothing declares or could not say: the scope's own, a dependent app's, or a copy's of either", async () => {
    const { tn, at, post, read } = await tenantOfItsOwn('not-declared');
    const m = await at('todo');
    const fork = await at('todo', undefined, m);
    const dep = await at('notes', { master: 'todo' });
    const depFork = await at('notes', { master: 'todo' }, dep);
    const subject = dataSubjectId.parse(ulid());
    const own = await post(m, subject);
    const nothing = { modules: [], tables: [] };
    expect(own.undeclared).toEqual(nothing);
    expect(await read(m, subject)).toMatchObject({ state: 'done' });
    const again = (scope: ScopeId, more: Partial<SubjectShredReceipt>) => plantRow({ action: 'shredSubject', tenant: tn, scope, after: { ...own, ...more } });

    // What a module keeps is declared, and a receipt from before the tables were recorded says nothing either way.
    again(m, { undeclared: nothing, kept: [{ module: '@test/a', entityType: 'bill', table: 'bills', reason: 'The law asks for it.' }] });
    expect(await read(m, subject)).toMatchObject({ state: 'done', note: expect.stringContaining('bill holds of the person is kept: The law asks for it.') });
    again(m, { undeclared: undefined });
    expect(await read(m, subject)).toMatchObject({ state: 'done', note: expect.stringContaining(TABLES_NOT_RECORDED_NOTE) });

    // Asked again, which also writes what was held at the copies anew.
    await post(m, subject);
    const tables = [{ module: '@test/b', tables: ['b_rows'], more: 0 }];
    const line = (scope: ScopeId) => ({ ...tables[0], entityTypes: [], scopeId: scope });
    for (const scope of [fork, dep, depFork]) {
      again(scope, { undeclared: { ...nothing, tables } });
      const open = await read(m, subject);
      expect(open.state === 'done-here' && open.stillOwed.notDeclared).toEqual([line(scope)]);
      if (scope === fork) expect(open.receipt?.forks).toContainEqual(expect.objectContaining({ scopeId: fork, notDeclared: [{ ...tables[0], entityTypes: [] }] }));
      again(scope, { undeclared: { ...nothing, partly: true } });
      const unsaid = await read(m, subject);
      expect(unsaid.state === 'done-here' && [unsaid.stillOwed.notDeclared, unsaid.stillOwed.notDeclaredUnread]).toEqual([undefined, [scope]]);
      again(scope, { undeclared: nothing });
      expect((await read(m, subject)).state).toBe('done');
    }

    // An app deleted since is not judged by the receipt it left, and the copy of it that is still there is.
    again(dep, { undeclared: { ...nothing, tables } });
    again(depFork, { undeclared: { ...nothing, tables } });
    await host.admin.archiveScope(staff, tn, dep);
    await host.admin.reapScope(staff, tn, dep);
    const left = await read(m, subject);
    expect(left.state === 'done-here' && left.stillOwed.notDeclared).toEqual([line(depFork)]);
    again(depFork, { undeclared: nothing });
    expect((await read(m, subject)).state).toBe('done');

    again(m, { undeclared: { modules: ['@test/a'], tables: [] }, unreachedEntities: [{ module: '@test/c', entityType: 'remark' }] });
    const open = await read(m, subject);
    expect(open.state === 'done-here' && open.stillOwed.notDeclared).toEqual([
      { module: '@test/a', tables: [], more: 0, entityTypes: [], scopeId: m },
      { module: '@test/c', tables: [], more: 0, entityTypes: ['remark'], scopeId: m },
    ]);
    expect(open.note).toMatch(/^This scope is erased as far as its app declares, but the erasure is not finished: '@test\/a', '@test\/c' have records nothing was asked about/);

    // Other people's rows of copies push this one's off the first page, and then past what is read.
    await post(m, subject);
    again(fork, { undeclared: { ...nothing, tables } });
    plantOthers(201, { action: 'eraseAtForks', tenant: tn, scope: m });
    const far = await read(m, subject);
    expect(far.state === 'done-here' && far.stillOwed.notDeclared).toEqual([line(fork)]);
    const short = (await (await shortReader().request(`/tenants/${tn}/scopes/${m}/subjects/${subject}/shred`, { headers: auth })).json()) as SubjectShredStatus;
    expect(short.state === 'done-here' && short.stillOwed.recordUnread).toContain(`the rows of the copies of scope ${m}`);

    // With this scope's own receipt lost, the receipts that are left still say what nothing declares.
    again(depFork, { undeclared: { ...nothing, partly: true } });
    const db = new Database(join(dir, '_directory.sqlite'));
    db.prepare("DELETE FROM _substrat_admin_log WHERE action = 'shredSubject' AND scope_id = ?").run(m);
    db.close();
    const lost = await read(m, subject);
    expect(lost.state === 'erased' && [lost.stillOwed.notDeclared, lost.stillOwed.notDeclaredUnread]).toEqual([[line(fork)], [depFork]]);
  });

  it("keeps a dependent line unconfirmed while its own data is not known to be erased, and not where its scope is gone", async () => {
    const { tn, at, post, read } = await tenantOfItsOwn('no-own-receipt');
    const m = await at('todo');
    // Apps that take no people from the master, so its own erasure never reaches them: their lines are planted, as an
    // erasure from before dependents' own data was leaves them.
    const silent = await at('manyfold');
    const direct = await at('tock');
    const gone = scopeId.parse(ulid());
    const line = (vertical: string, s: ScopeId) => ({ vertical, scopeId: s, outcome: 'erased', logins: 1, seats: 1, attempts: 1 });
    const later = new Date(Date.now() + 1000).toISOString();

    const subject = dataSubjectId.parse(ulid());
    // Erased at `direct` itself first: its receipt is older than the door line below, so it is no evidence for it.
    await post(direct, subject);
    await post(m, subject);
    plantRow({ action: 'eraseAtDependents', tenant: tn, after: { subjectId: subject, dependents: [line('manyfold', silent), line('tock', direct), line('board', gone)] }, at: later });
    const status = await read(m, subject);
    expect(status).toMatchObject({ state: 'done-here' });
    expect(status.state === 'done-here' && [...(status.stillOwed.unconfirmed ?? [])].sort()).toEqual([silent, direct].sort());
    const ownUnknown = (s: SubjectShredStatus) =>
      (s.state === 'done-here' || s.state === 'erased' ? s.stillOwed.unconfirmedApps ?? [] : []).map((a) => [a.vertical, a.scopeId, a.reason, a.next]).sort();
    const expected = [['manyfold', silent, 'own-data-unknown', SHRED_UNCONFIRMED_NEXT['own-data-unknown']], ['tock', direct, 'own-data-unknown', SHRED_UNCONFIRMED_NEXT['own-data-unknown']]].sort();
    expect(ownUnknown(status)).toEqual(expected);
    expect(status.state === 'done-here' && status.note).toMatch(/^This scope is erased as far as its app declares, but the erasure is not finished: it is not confirmed at (manyfold, tock|tock, manyfold): the app's own data is not known to be erased \(unconfirmedApps\)\. Done here means /);
    // The master's receipt lost, its key a tombstone: the same lines, first-level apps among them, are unconfirmed.
    const db = new Database(join(dir, '_directory.sqlite'));
    try {
      db.prepare("DELETE FROM _substrat_admin_log WHERE action = 'shredSubject' AND scope_id = ? AND json_extract(after, '$.subjectId') = ?").run(m, subject);
    } finally {
      db.close();
    }
    const lost = await read(m, subject);
    expect(lost.state === 'erased' && [...(lost.stillOwed.unconfirmed ?? [])].sort()).toEqual([silent, direct].sort());
    expect(ownUnknown(lost)).toEqual(expected);
    // Erased, not done: its note says first what is still open, then that the receipt is lost.
    expect(lost.state === 'erased' && lost.note).toMatch(/^This scope is erased as far as its app declares, but the erasure is not finished: it is not confirmed at .*\. Here, this person's key at this scope is recorded as destroyed/);

    // Its twin: the only line is a scope no longer in the directory, which holds nothing to erase.
    const twin = dataSubjectId.parse(ulid());
    await post(m, twin);
    plantRow({ action: 'eraseAtDependents', tenant: tn, after: { subjectId: twin, dependents: [line('board', gone)] }, at: later });
    expect(await read(m, twin)).toMatchObject({ state: 'done' });
  });

  it("answers unknown, never none, when the scope's erasure rows were read to the cap without reaching the person's", async () => {
    const { tn, at, read } = await tenantOfItsOwn('receipts-capped');
    const m = await at('todo');
    const subject = dataSubjectId.parse(ulid());
    expect(await read(m, subject)).toMatchObject({ state: 'none' });
    // A restore after the scope was provisioned, older than every row the capped read reaches.
    const restoredAt = new Date().toISOString();
    plantRow({ action: 'restoreDirectory', tenant: tn, after: {}, at: restoredAt });
    await new Promise((r) => setTimeout(r, 5));
    plantOthers(5, { action: 'shredSubject', tenant: tn, scope: m });
    const short = (await (await shortReader().request(`/tenants/${tn}/scopes/${m}/subjects/${subject}/shred`, { headers: auth })).json()) as SubjectShredStatus;
    expect(short).toMatchObject({ state: 'unknown', note: expect.stringContaining('was not read further back') });
    // Newest first: the capped read's gap, then the restore's.
    expect(short.state === 'unknown' && short.gaps.map((g) => g.to === restoredAt)).toEqual([false, true]);
  });
});
