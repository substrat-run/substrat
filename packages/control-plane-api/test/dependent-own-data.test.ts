import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { erasureMod } from '@substrat-run/contract-tests';
import { UNSAFE_allowAllChecker, ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import {
  dataSubjectId,
  principalId,
  platformActorId,
  scopeId,
  tenantId,
  type ScopeId,
  type SubjectShredReceipt,
  type SubjectShredStatus,
} from '@substrat-run/contracts';
import { ControlPlaneError, createControlPlaneApi, DEV_ACTOR_HEADER, ownDataOfReceipt, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';

describe("a dependent's own data on the receipt (K-63)", () => {
  it("is 'erased' only where the version declares an erasure, and 'nothing-declared' where it declares none", () => {
    const counts = { eventsRedacted: 2, keyDestroyed: true };
    expect(ownDataOfReceipt({ ...counts, verticalRows: [], hookRows: [] })).toEqual({ outcome: 'nothing-declared', ...counts });
    // A declaring entity that held nothing of theirs is still a declaration that was looked at.
    expect(ownDataOfReceipt({ ...counts, verticalRows: [{ module: 'm', entityType: 'note', mode: 'blank', rows: 0 }], hookRows: [] }))
      .toEqual({ outcome: 'erased', ...counts, rowsErased: 0 });
    expect(ownDataOfReceipt({ ...counts, verticalRows: [{ module: 'm', entityType: 'note', mode: 'delete', rows: 2 }], hookRows: [{ module: 'm', rows: 1 }] }))
      .toEqual({ outcome: 'erased', ...counts, rowsErased: 3 });
  });
});

/**
 * K-63: an erasure at the master also erases each dependent app's OWN data about the person: the same erasure its
 * own scope would have (declared rows, event payloads, stores, key, tombstone), run after the dependent's people door
 * has answered. A dependent declaring no erasure of its own is said to, never called erased. One that does not answer
 * stays owed for the scheduled pass and keeps no other app from being erased.
 */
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
  /** Every call the deployments took, in order: `door:<scope>` and `redact:<scope>`. */
  const calls: string[] = [];
  const refusing = new Set<string>();
  const doorDown = new Set<string>();
  /** Answer as an app whose version runs no people door. */
  const noDoor = new Set<string>();
  let app: ReturnType<typeof createControlPlaneApi>;

  const deployment = {
    erasePerson: async (input: { scopeId: string }) => {
      if (doorDown.has(input.scopeId)) throw new Error('the door did not answer');
      if (noDoor.has(input.scopeId)) throw new ControlPlaneError(501, 'this app takes no people from another app');
      calls.push(`door:${input.scopeId}`);
      return { logins: 1, seats: 1 };
    },
    redactSubject: async (s: string) => {
      if (refusing.has(s)) throw new ControlPlaneError(503, 'out of reach');
      calls.push(`redact:${s}`);
      // The pure host's finalize runs its own co-located shred, which is what the receipt counts.
      return { events: 0, intents: 0, jobRuns: 0, idempotencyResults: 0, intentIds: [], vertical: { verticalRows: [], hookRows: [], unreachedEntities: [] } };
    },
  } as unknown as VerticalClient;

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
  const shred = async (subject: string): Promise<SubjectShredReceipt> => {
    const res = await app.request(`/tenants/${t}/scopes/${master}/subjects/${subject}/shred`, { method: 'POST', headers: auth });
    expect(res.status, await res.clone().text()).toBe(200);
    return (await res.json()) as SubjectShredReceipt;
  };
  const status = async (subject: string) =>
    (await (await app.request(`/tenants/${t}/scopes/${master}/subjects/${subject}/shred`, { headers: auth })).json()) as SubjectShredStatus;
  const pass = async (subject: string) =>
    app.retryOwedErasures({ actor: staff, due: (await host.admin.dueOwedErasures!(staff, '9999-01-01T00:00:00.000Z', 100)).filter((o) => o.subjectId === subject) });
  const owedAt = async (subject: string) =>
    (await host.admin.dueOwedErasures!(staff, '9999-01-01T00:00:00.000Z', 100)).filter((o) => o.subjectId === subject).map((o) => o.scopeId);

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-dependent-own-data-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(6)), checker: UNSAFE_allowAllChecker });
    host.registerModule(erasureMod);
    await host.admin.createTenant(staff, { id: t, slug: `own-data-${t.toLowerCase()}`, name: 'Own data' });
    await host.admin.grantEntitlement(staff, t, 'erasure');
    for (const slug of ['todo', 'notes', 'tock', 'ticket0', 'manyfold']) await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
    master = await install('todo');
    declaring = await install('notes', { master: 'todo' });
    bare = await install('tock', { master: 'todo' });
    distant = await install('ticket0', { master: 'todo' });
    // Takes no people from the master: never reached.
    await install('manyfold');
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { todo: deployment, notes: deployment, tock: deployment, ticket0: deployment, manyfold: deployment },
      resolveVerticalRef: async () => deployment,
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
    expect(receipt.dependents).toHaveLength(3);
    expect(line(declaring)).toMatchObject({ outcome: 'erased', ownData: { outcome: 'erased', eventsRedacted: 1, rowsErased: 1 } });
    expect(line(bare)).toMatchObject({ outcome: 'erased', ownData: { outcome: 'erased', eventsRedacted: 0, rowsErased: 0 } });
    // Gone from the dependent's own store: the row blanked, the event's payload removed.
    expect(await (await dependentScope()).invoke('erasure/read', { sql: 'SELECT email, name FROM er_people WHERE id = ?', params: [subject] }))
      .toEqual([{ email: null, name: '' }]);
    expect(JSON.stringify(await host.admin.exportScope(staff, t, declaring))).not.toContain('said about Pat in the dependent');
    expect(line(distant)).toMatchObject({ outcome: 'erased', ownData: { outcome: 'owed', reason: expect.stringMatching(/^503: /) } });
    // The master first, then each dependent's door before its own data.
    expect(calls[0]).toBe(`redact:${master}`);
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
  });

  it("leaves a dependent's own data owed while its door has not answered, and the pass asks the door first", async () => {
    const subject = dataSubjectId.parse(ulid());
    calls.length = 0;
    doorDown.add(declaring);
    const receipt = await shred(subject);
    expect(receipt.dependents.find((d) => d.scopeId === declaring)).toMatchObject({
      outcome: 'outstanding',
      ownData: { outcome: 'owed', reason: expect.stringContaining("people door, which goes first") },
    });
    expect(calls).not.toContain(`redact:${declaring}`);
    expect(await owedAt(subject)).toEqual([declaring]);

    // Still down: the own data waits, untouched.
    await pass(subject);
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

  it("keeps a dependent's own data owed for good while its door never answers, untouched, and tells staff after a week", async () => {
    const subject = dataSubjectId.parse(ulid());
    calls.length = 0;
    noDoor.add(declaring);
    try {
      const receipt = await shred(subject);
      expect(receipt.dependents.find((d) => d.scopeId === declaring)).toMatchObject({
        outcome: 'outstanding',
        ownData: { outcome: 'owed', reason: expect.stringContaining('this app takes no people from another app') },
      });
      // Planted: first held eight days ago, last tried a rung before its next try, which is due now.
      const db = new Database(join(dir, '_directory.sqlite'));
      const day = 24 * 60 * 60_000;
      db.prepare('UPDATE _substrat_owed_erasures SET first_at = ?, attempts = 9, next_at = ? WHERE subject_id = ? AND scope_id = ?')
        .run(new Date(Date.now() - 8 * day).toISOString(), new Date(Date.now() - 1000).toISOString(), subject, declaring);
      db.close();
      const alerts = async () => (await host.admin.listOpsFailures(staff, { tenantId: t })).filter((f) => f.message.includes(subject));
      await pass(subject);
      await pass(subject);
      expect(calls).not.toContain(`redact:${declaring}`);
      expect(await owedAt(subject)).toEqual([declaring]);
      expect(await alerts()).toEqual([expect.objectContaining({ operation: 'subject-erasure', stage: 'owed', scopeId: declaring })]);
      expect(await status(subject)).toMatchObject({ state: 'done-here', stillOwed: { ownData: [declaring] } });
    } finally {
      noDoor.delete(declaring);
    }
  });
});
