/**
 * What reads a classified file event, once it is classified and once its person is erased: a strict
 * consumer, a record's history, a copy restored from before the erasure, and the lake on a host with no
 * wrapping key. The rule itself is held on both adapters by `fileEventSubjectContractSuite`; these are the
 * cases that need a node SQLite to plant an event the way a late delivery would find it.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  dataSubjectId,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type DrainedEvent,
  type EntityRef,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { UPL_READ, UPL_WRITE, uploadLinkMod } from '@substrat-run/contract-tests';
import { drainScopeEvents, LAKE_SEAL_KEY_MISSING, ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { SqliteScopeHost } from '../src/index.js';

const dir = mkdtempSync(join(tmpdir(), 'substrat-file-event-classes-'));
const over = (keyed: boolean) => {
  const h = new SqliteScopeHost({ dir, ...(keyed ? { secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(6)) } : {}) });
  h.registerModule(uploadLinkMod);
  return h;
};
const host = over(true);
// The same directory and scopes, with no wrapping key: a control plane that has not been given one.
const keyless = over(false);
const staff = platformActorId.parse(ulid());
const alice = principalId.parse(ulid());
const carol = dataSubjectId.parse(ulid());
const doc = (id: string): EntityRef => ({ entityType: 'udoc', entityId: id });
const bytes = (text: string) => new TextEncoder().encode(text);

const t: TenantId = tenantId.parse(ulid());
const scopes: ScopeId[] = [];
const fresh = async (): Promise<ScopeId> => {
  const s = scopeId.parse(ulid());
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'upl-vertical' });
  await host.admin.activateScope(staff, t, s);
  scopes.push(s);
  return s;
};
const op = async <T>(s: ScopeId, name: string, input?: unknown) => (await host.getScope(alice, t, s)).invoke<T>(name, input);
const upload = async (s: ScopeId, entity: EntityRef, filename: string) =>
  (await host.attachments(alice, t, s)).upload({ entity, filename, contentType: 'text/plain', visibility: 'internal', body: bytes('hello') });

beforeAll(async () => {
  await host.admin.createTenant(staff, { id: t, slug: `fec-${t.toLowerCase()}`, name: 'File event classes' });
  await host.admin.grantEntitlement(staff, t, 'upl');
  await host.provisionBlobStore(staff, { tenantId: t, vertical: 'upl-vertical', binding: 'ATTACHMENTS' });
  await host.admin.defineRole(staff, t, { key: 'owner', permissions: [UPL_READ, UPL_WRITE], source: 'vertical' });
  await host.admin.assignRole(staff, { principalId: alice, roleKey: 'owner', node: { tenantId: t, scopeId: null } });
});

afterAll(async () => {
  await Promise.all([host.close(), keyless.close()]);
  rmSync(dir, { recursive: true, force: true });
});

describe('a classified file event, read whole and read after its erasure', () => {
  it('reaches a strict consumer without a payload once erased before its delivery, which dead-letters it and delivers the next', async () => {
    const s = await fresh();
    // Two uploads on one record, written and not yet delivered: what a delivery that comes late finds.
    const db = (host as unknown as { runtime(t: unknown, s: unknown): { db: { prepare(q: string): { run(...a: unknown[]): unknown } } } }).runtime(t, s).db;
    const planted = db.prepare(`INSERT INTO _substrat_outbox (id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class, subject_id, payload)
      VALUES (?, 'attachment.added', 1, '2026-12-01T00:00:00.000Z', ?, ?, '{"system":"kernel"}', 'udoc', 'late', ?, ?, ?)`);
    const [first, second] = [ulid(), ulid()];
    planted.run(first, t, s, 'direct', carol, JSON.stringify({ attachment: { id: 'f-first', filename: 'theirs.txt' } }));
    planted.run(second, t, s, 'none', null, JSON.stringify({ attachment: { id: 'f-second', filename: 'nobodys.txt' } }));
    await host.admin.shredSubject(staff, t, s, carol);
    // Any call drains the scope's deliveries.
    await op(s, 'upl/id');

    expect(await op(s, 'upl/seen')).toEqual([{ attachmentId: 'f-second', filename: 'nobodys.txt' }]);
    const letters = (await host.admin.deadLetters(staff, t, s, {})).entries;
    expect(letters.map((l) => [l.eventId, l.consumer])).toEqual([[first, uploadLinkMod.manifest.id]]);
  });

  it("keeps the record's history, its payload null once erased, and a copy from before the erasure loads erased again", async () => {
    const s = await fresh();
    await op(s, 'upl/doc', { id: 'theirs', owner: carol });
    await upload(s, doc('theirs'), 'theirs.txt');
    await upload(s, doc('nobodys'), 'nobodys.txt');
    const history = (id: string) => op<{ type: string; subjectId: string | null; payload: unknown }[]>(s, 'upl/history', { entity: doc(id) });
    expect((await history('theirs')).map((h) => [h.subjectId, (h.payload as { attachment: { filename: string } }).attachment.filename])).toEqual([[carol, 'theirs.txt']]);
    const before = await host.admin.exportScope(staff, t, s);

    await host.admin.shredSubject(staff, t, s, carol);
    expect(await history('theirs')).toEqual([{ type: 'attachment.added', subjectId: carol, payload: null }]);
    expect((await history('nobodys')).map((h) => h.subjectId)).toEqual([alice]);

    // The copy taken before holds the payload; the erasure is applied again as it loads.
    await host.restoreScope(staff, t, s, before);
    expect(await history('theirs')).toEqual([{ type: 'attachment.added', subjectId: carol, payload: null }]);
    expect((await history('nobodys'))[0]!.payload).toMatchObject({ attachment: { filename: 'nobodys.txt' } });
  });

  it('on a host with no wrapping key, ships and stamps nothing of a batch holding a classified file event, and ships it whole once the key is there', async () => {
    const s = await fresh();
    await upload(s, doc('sealed'), 'sealed-name.txt');
    const lake: DrainedEvent[] = [];
    const sink = { ship: async (_scope: unknown, batch: DrainedEvent[]) => (lake.push(...batch), { ref: 'lake' }) };
    const drain = (via: SqliteScopeHost) => drainScopeEvents(via, { actor: staff, sealEventPayloads: true }, sink, { tenantId: t, scopeId: s, budget: 200 });
    const waiting = async () => (await host.admin.readUndrainedEvents(staff, t, s, 200)).length;
    const held = await waiting();
    expect(held).toBeGreaterThan(0);

    // The refusal names what to do, and that nothing is lost meanwhile.
    await expect(drain(keyless)).rejects.toMatchObject({ name: 'SecretBoxUnconfiguredError', message: LAKE_SEAL_KEY_MISSING });
    expect(lake).toEqual([]);
    expect(await waiting()).toBe(held);

    expect((await drain(host)).shipped).toBe(held);
    const file = lake.find((e) => e.type === 'attachment.added')!;
    expect(file.subjectId).toBe(alice);
    expect(JSON.stringify(file)).not.toContain('sealed-name.txt');
    expect(await waiting()).toBe(0);
  });
});
