import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  dataSubjectId,
  defineEntities,
  KEPT_TEXT_RULE,
  manifestEntities,
  PLATFORM_RECORDS_KEPT_NOTE,
  DIRECTORY_RECORDS_NOTE,
  LAKE_CLEAR_COPY_NOTE,
  moduleManifest,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  z,
} from '@substrat-run/contracts';
import { UNSAFE_allowAllChecker, ulid, webCryptoSecretBox, type ModuleRegistration } from '@substrat-run/kernel';
import { SqliteScopeHost } from '../src/index.js';

/**
 * What an erasure leaves in the scope, on its receipt (`remaining`, `remainingNotes`): the files on
 * the records it reached, the files uploaded under the person's id elsewhere, and the free-text
 * columns a blank keeps. Counted on a real SQLite before the erasure writes, and never a reason for
 * the erasure or its receipt to fail.
 */
const EXTRA = ['x1', 'x2', 'x3', 'x4', 'x5', 'x6', 'x7', 'x8', 'x9'];
const nullableText = z.string().nullable();
const cardFields = z.object({
  id: z.string(),
  owner: nullableText,
  nickname: nullableText,
  notes: nullableText,
  status: z.string(),
  list_id: nullableText,
  created_at: z.string(),
  ...Object.fromEntries(EXTRA.map((x) => [x, nullableText])),
});
// Kept text is every column that is not declared as a number, a boolean, a date or a time and is not
// named as an id, a time or an actor: `blobby`, `untyped`, `meta` and `kind` (ENUM, not a number) are kept;
// `amount`, `price`, `due`, `big`, `seen`, `list_id` and `created_at` are not. `"free text"` is kept and counted, never named.
const CARD_DDL = `CREATE TABLE rm_cards (id TEXT PRIMARY KEY, owner TEXT, nickname TEXT, notes TEXT, status TEXT NOT NULL,
  blobby BLOB, untyped, meta JSON, kind ENUM, amount INTEGER, big UNSIGNED BIG INT, seen TIMESTAMP, price REAL, due DATE, list_id TEXT, created_at TEXT NOT NULL,
  "free text" TEXT, ${EXTRA.map((x) => `${x} TEXT`).join(', ')});`;
const STASH_DDL = 'CREATE TABLE rm_stash (id TEXT PRIMARY KEY, owner TEXT, memo TEXT);';
const RATING_DDL = 'CREATE TABLE rm_ratings (id TEXT PRIMARY KEY, comment TEXT);';
const PAIR_DDL = 'CREATE TABLE rm_pairs (a TEXT NOT NULL, b TEXT NOT NULL, owner TEXT, memo TEXT, PRIMARY KEY (a, b));';
// Its declared key names a column the table does not have, so the file count over it fails.
const GHOST_DDL = 'CREATE TABLE rm_ghosts (id TEXT PRIMARY KEY, owner TEXT, memo TEXT);';

// `copyable`: the plain world without the column whose name no dump admits, so it can be copied and restored.
type Variant = 'plain' | 'pair' | 'ghost' | 'copyable';

const remainderMod = (variant: Variant): ModuleRegistration => ({
  manifest: moduleManifest.parse({
    id: '@test/remainder',
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [],
    events: { emits: [], consumes: [] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    entitlementKey: 'remainder',
    ...manifestEntities(defineEntities({
      card: { table: 'rm_cards', fields: cardFields, erasable: ['nickname'], erasure: { subjects: ['owner'] } },
      stash: {
        table: 'rm_stash',
        fields: z.object({ id: z.string(), owner: nullableText, memo: nullableText }),
        erasable: ['memo'],
        erasure: { subjects: ['owner'], mode: 'delete' as const },
      },
      rating: {
        table: 'rm_ratings',
        fields: z.object({ id: z.string(), comment: nullableText }),
        erasable: ['comment'],
        erasure: { mode: 'custom' as const },
      },
      ...(variant === 'pair'
        ? {
          pair: {
            table: 'rm_pairs',
            fields: z.object({ a: z.string(), b: z.string(), owner: nullableText, memo: nullableText }),
            primaryKey: ['a', 'b'],
            erasable: ['memo'],
            erasure: { subjects: ['owner'], mode: 'delete' as const },
          },
        }
        : {}),
      ...(variant === 'ghost'
        ? {
          ghost: {
            table: 'rm_ghosts',
            fields: z.object({ ghost_key: z.string(), owner: nullableText, memo: nullableText }),
            primaryKey: ['ghost_key'],
            erasable: ['memo'],
            erasure: { subjects: ['owner'] },
          },
        }
        : {}),
    }), {}),
  }),
  migrations: [{
    version: '0001-init',
    sql: [variant === 'copyable' ? CARD_DDL.replace('"free text" TEXT', 'free_text TEXT') : CARD_DDL, STASH_DDL, RATING_DDL, ...(variant === 'pair' ? [PAIR_DDL] : []), ...(variant === 'ghost' ? [GHOST_DDL] : [])].join(' '),
  }],
  // The custom entity's hook: it is what reaches `rating`, which the count names as not counted.
  onSubjectErased: () => undefined,
});

const world = async (variant: Variant) => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-remainder-'));
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)) });
  host.registerModule(remainderMod(variant));
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const staff = platformActorId.parse(ulid());
  await host.admin.createTenant(staff, { id: t, slug: `rm-${t.toLowerCase()}`, name: 'Remainder' });
  await host.admin.grantEntitlement(staff, t, 'remainder');
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'remainder' });
  await host.admin.activateScope(staff, t, s);
  await host.getScope(principalId.parse(ulid()), t, s);
  const db = (host as unknown as { runtime(t: unknown, s: unknown): { db: { prepare(q: string): { run(...a: unknown[]): unknown } } } }).runtime(t, s).db;
  const who = dataSubjectId.parse(ulid());
  const other = ulid();
  const card = db.prepare(`INSERT INTO rm_cards (id, owner, nickname, notes, status, created_at) VALUES (?, ?, 'Nick', 'free text', 'open', '2026-01-01')`);
  card.run('c1', who);
  card.run('c2', other);
  db.prepare(`INSERT INTO rm_stash (id, owner, memo) VALUES ('st1', ?, 'm')`).run(who);
  const file = db.prepare(`INSERT INTO _substrat_attachments (id, entity_type, entity_id, filename, content_type, size, sha256, visibility, created_by, created_at)
    VALUES (?, ?, ?, 'f.txt', 'text/plain', 1, 'x', 'private', ?, '2026-01-01')`);
  file.run(ulid(), 'card', 'c1', who); // theirs, on their record
  file.run(ulid(), 'card', 'c1', other); // someone else's, on their record
  file.run(ulid(), 'card', 'c2', who); // theirs, on someone else's record
  // Someone else's, on a record the erasure DELETES: counted only if the count reads before the delete.
  file.run(ulid(), 'stash', 'st1', other);
  // File events, as the kernel writes them: classified `none`, so the erasure keeps each as written.
  const event = db.prepare(`INSERT INTO _substrat_outbox (id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class, payload)
    VALUES (?, ?, 1, '2026-01-01', ?, ?, '{}', ?, ?, 'none', ?)`);
  const planted = (type: string, entityType: string, entityId: string, payload: object) =>
    event.run(ulid(), type, t, s, entityType, entityId, JSON.stringify(payload));
  const attachment = (entityType: string, entityId: string, by: string) =>
    ({ attachment: { id: ulid(), entity: { entityType, entityId }, filename: 'f.txt', createdBy: by } });
  planted('attachment.added', 'card', 'c1', attachment('card', 'c1', other)); // on their record
  planted('attachment.removed', 'card', 'c1', attachment('card', 'c1', other)); // on their record, its file gone
  planted('attachment.added', 'card', 'c2', attachment('card', 'c2', who)); // theirs, on someone else's record
  planted('attachment.added', 'card', 'c1', attachment('card', 'c1', who)); // theirs AND on their record: counted once
  planted('attachment.upload-link-minted', 'card', 'c2', { linkId: ulid(), entity: { entityType: 'card', entityId: 'c2' }, filename: 'f.txt', mintedBy: who });
  planted('attachment.upload-link-redeemed', 'card', 'c1', { linkId: ulid(), entity: { entityType: 'card', entityId: 'c1' }, mintedBy: other }); // on their record
  planted('attachment.upload-link-revoked', 'card', 'c2', { linkId: ulid(), entity: { entityType: 'card', entityId: 'c2' }, revokedBy: who }); // revoked by them
  planted('attachment.download-link-revoked', 'card', 'c1', { linkId: ulid(), entity: { entityType: 'card', entityId: 'c1' }, revokedBy: other }); // on their record
  planted('attachment.added', 'stash', 'st1', attachment('stash', 'st1', other)); // on a record the erasure deletes
  // Beside the kept ones, one classified to the person, as the kernel now writes it: the erasure empties
  // it, so it is never counted as kept, though it is on their record and names them.
  db.prepare(`INSERT INTO _substrat_outbox (id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class, subject_id, payload)
    VALUES (?, 'attachment.added', 1, '2026-01-01', ?, ?, '{}', 'card', 'c1', 'direct', ?, ?)`).run(ulid(), t, s, who, JSON.stringify(attachment('card', 'c1', who)));
  // One classified to another person that names them as its uploader: their erasure leaves it, so it is
  // kept and counted.
  db.prepare(`INSERT INTO _substrat_outbox (id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class, subject_id, payload)
    VALUES (?, 'attachment.added', 1, '2026-01-01', ?, ?, '{}', 'card', 'c2', 'direct', ?, ?)`).run(ulid(), t, s, other, JSON.stringify(attachment('card', 'c2', who)));
  // Neither on a reached record nor naming the person, and not a file event: not counted.
  planted('attachment.download-link-minted', 'card', 'c2', { linkId: ulid(), entity: { entityType: 'card', entityId: 'c2' }, mintedBy: other });
  planted('card.updated', 'card', 'c1', { by: who });
  if (variant === 'pair') {
    db.prepare(`INSERT INTO rm_pairs (a, b, owner, memo) VALUES ('p', 'q', ?, 'm')`).run(who);
    file.run(ulid(), 'pair', 'p', who);
  }
  if (variant === 'ghost') {
    db.prepare(`INSERT INTO rm_ghosts (id, owner, memo) VALUES ('g1', ?, 'm')`).run(who);
    file.run(ulid(), 'ghost', 'g1', who);
  }
  const close = async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  };
  return {
    shred: () => host.admin.shredSubject(staff, t, s, who),
    copy: () => host.admin.exportScope(staff, t, s),
    restore: (copy: Awaited<ReturnType<typeof host.admin.exportScope>>) => host.restoreScope(staff, t, s, copy),
    fileEvents: () => (db as unknown as { prepare(q: string): { all(): { type: string; payload: string | null }[] } })
      .prepare(`SELECT type, payload FROM _substrat_outbox WHERE type LIKE 'attachment.%' AND payload IS NOT NULL`).all().length,
    // The person's classified file events still holding a payload: none once erased.
    classifiedHeld: () => (db as unknown as { prepare(q: string): { all(...a: unknown[]): unknown[] } })
      .prepare(`SELECT 1 FROM _substrat_outbox WHERE type LIKE 'attachment.%' AND subject_id = ? AND payload IS NOT NULL`).all(who).length,
    adminRows: async () => (await host.admin.auditLog(staff, { tenantId: t, scopeId: s, action: 'shredSubject' })).map((e) => e.after),
    close,
  };
};

describe('an erasure receipt says what stays in the scope', () => {
  const opened: (() => Promise<void>)[] = [];
  afterAll(async () => {
    for (const close of opened) await close();
  });

  it('counts the files on reached records before it writes, the uploads elsewhere once, the file events it keeps, and names the kept text columns', async () => {
    const w = await world('plain');
    opened.push(w.close);
    expect(w.classifiedHeld()).toBe(1);
    const receipt = await w.shred();
    // The classified one is emptied, and only the unclassified ones are counted as kept (10 of 11 held, one of them classified to someone else and naming them).
    expect(w.classifiedHeld()).toBe(0);
    expect(receipt.remaining).toEqual({
      attachmentsOnReached: [
        { module: '@test/remainder', entityType: 'card', mode: 'blank', files: 2 },
        { module: '@test/remainder', entityType: 'stash', mode: 'delete', files: 1 },
      ],
      notCounted: [{ module: '@test/remainder', entityType: 'rating', mode: 'custom' }],
      uploaded: { total: 2, outsideReached: 1 },
      keptText: [{ module: '@test/remainder', entityType: 'card', columns: ['notes', 'status', 'blobby', 'untyped', 'meta', 'kind', ...EXTRA.slice(0, 4)], more: 6 }],
      attachmentEvents: 10,
    });
    expect(receipt.undeclared).toEqual({ modules: [], tables: [] });
    expect(w.fileEvents()).toBe(11);
    expect(receipt.remainingNotes).toEqual([
      "2 files on the person's card records were kept.",
      "1 file on the person's stash records, which the erasure deleted, was kept.",
      "2 files uploaded under the person's id are kept in the scope, 1 of them on records not counted above.",
      "Text kept on the person's card records: notes, status, blobby, untyped, meta, kind, x1, x2, x3, x4 and 6 more.",
      KEPT_TEXT_RULE,
      "10 events recording a file added to or removed from the person's records, uploaded by them, or a link to one are kept. " +
        "An event recorded as the person's own data is emptied by the erasure and not counted here. Older events, and those recorded as someone else's, are kept unchanged: one recording a file added or removed holds the file's name, size, content hash and uploader " +
        "and the record it is on; one recording a link holds the record and the link's minter or revoker, and for an upload link the " +
        'file name it was minted for, if one was given. Not counted: events the scope no longer holds, copies of them outside it, ' +
        'and events that do not name the person about a record an earlier erasure deleted or on a record type named below as not counted.',
      'Files, file events that do not name the person, and text on rating records were not counted: the app erases that record type in its own way.',
      PLATFORM_RECORDS_KEPT_NOTE,
      DIRECTORY_RECORDS_NOTE,
      LAKE_CLEAR_COPY_NOTE,
    ]);
    expect(await w.adminRows()).toEqual([expect.objectContaining({ remaining: receipt.remaining, remainingNotes: receipt.remainingNotes })]);
  });

  it('counts the same kept events again on a second erasure and on a restored copy, less those on a record the first deleted that do not name the person', async () => {
    const w = await world('copyable');
    opened.push(w.close);
    const before = await w.copy();
    expect((await w.shred()).remaining?.attachmentEvents).toBe(10);
    // The events stay, so a second erasure counts them again; the one on the deleted stash record names
    // someone else as uploader, and nothing left ties that record to the person.
    expect((await w.shred()).remaining?.attachmentEvents).toBe(9);
    // A copy taken before the erasure is erased again as it loads (the stash record goes), and counts the same.
    await w.restore(before);
    expect((await w.shred()).remaining?.attachmentEvents).toBe(9);
    expect(w.fileEvents()).toBe(11);
  });

  it('says a count was not made, never zero, for an entity with no single-column key', async () => {
    const w = await world('pair');
    opened.push(w.close);
    const receipt = await w.shred();
    expect(receipt.remaining?.attachmentsOnReached).toContainEqual({ module: '@test/remainder', entityType: 'pair', mode: 'delete', files: null });
    expect(receipt.remaining?.uploaded).toEqual({ total: 3, outsideReached: null });
    expect(receipt.remaining?.attachmentEvents).toBeNull();
    expect(receipt.remainingNotes).toContain(
      "Files on the person's pair records, which the erasure deleted, were not counted: that record has no single-column key a file can name.",
    );
  });

  it('erases, writes its receipt and its admin row, and says not counted, when a read of the count fails', async () => {
    const w = await world('ghost');
    opened.push(w.close);
    const receipt = await w.shred();
    expect(receipt.remaining).toBeUndefined();
    expect(receipt.remainingNotes).toEqual([
      expect.stringMatching(/^Files and kept text were not counted/),
      expect.stringMatching(/^Events recording a file added or removed, or a link to one, were not counted either/),
      PLATFORM_RECORDS_KEPT_NOTE,
      DIRECTORY_RECORDS_NOTE,
      LAKE_CLEAR_COPY_NOTE,
    ]);
    expect(receipt.verticalRows).toContainEqual({ module: '@test/remainder', entityType: 'ghost', mode: 'blank', rows: 1 });
    expect(await w.adminRows()).toEqual([expect.objectContaining({ remainingNotes: receipt.remainingNotes, keyDestroyed: receipt.keyDestroyed })]);
  });
});
