import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { platformActorId, scopeId as asScopeId, type Page, type ScopeDump } from '@substrat-run/contracts';
import { ulid, type ScopeStub } from '@substrat-run/kernel';
import { createPseudonymizer, maskDump, MASKED } from '@substrat-run/control-plane-api';
import type { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { buildHost, seed, type Desk } from '../src/seed.js';

/**
 * The masked export, driven end to end by a real vertical (#1034's round-trip
 * acceptance item). It lived in the Meridian demo until that demo was removed; ticket0
 * holds it now, because it is the deployed vertical whose scope is most worth pulling:
 * people's names and addresses, mail they typed, and a derived search index.
 *
 * `packages/control-plane-api/test/mask.test.ts` already proves the generator's own
 * properties over hand-built fixtures. What it structurally CANNOT prove is the claim
 * the feature actually rests on: that a pseudonymized dump is still a *working scope*.
 * That needs three things in one process — the generator, an adapter that can
 * `importScope`, and a vertical whose operations parse what they read — and a vertical's
 * own suite is the only place all three meet.
 *
 * So this seeds Substrat's desk for real, exports it, pseudonymizes it, imports the
 * result into a fresh scope, and reads it back through ticket0's own operations and
 * through the metering engine it composes. Two failures it is here to catch, neither of
 * which a unit test over fixtures can see:
 *
 *  - **The dump stops being loadable.** A fake written into a column with a UNIQUE
 *    constraint, or into one an FK points at, fails at `importScope` — which is where a
 *    real `substrat scope pull` would fail, in front of a person who wanted a working
 *    copy. TODAY IT DOES: see "the load, as `maskDump` wrote it" below, and the one
 *    compensation this suite makes so the rest of the round trip stays held.
 *  - **The copy stops being readable.** A value that no longer satisfies the schema the
 *    engine publishes throws at the seam (#771) on every read of that row. A scope that
 *    throws on every screen is no better than the `[masked]` it replaced.
 *
 * And one property that only a real seed can state honestly: NOTHING a person typed
 * into the source survives anywhere in the masked bytes — not in its own row, not in a
 * fat event payload that quoted it. The seed's literals are the source of truth for
 * that, not a fixture invented to match the sweep.
 *
 * Unlike Meridian, ticket0 declares a `searchables` entry (the knowledge base), so the
 * DERIVED search index is covered here: a dump carries no FTS index, the import rebuilds
 * it from the masked rows, and a term only the original text held finds nothing.
 *
 * The heuristic gaps Meridian pinned at the scope level — a `national_id` column, and
 * an `EntityRef` stored as `subject_*` read as free text — are pinned at the unit level
 * in `mask.test.ts`, together with the id columns this suite found misread. The
 * `subject_*` one shows here too, through the metering engine (`it.fails` at the end).
 */
describe('a pseudonymized export of a real scope (#1034)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let desk: Desk;
  let dump: ScopeDump;
  let masked: ScopeDump;
  let loadable: ScopeDump;
  let copyId: string;
  let copy: ScopeStub;
  let source: ScopeStub;
  const staff = platformActorId.parse(ulid());

  /**
   * Every PII literal the ticket0 seed put into Substrat's desk, as a person typed it.
   * If a value here survives into the masked dump, the export handed out real personal
   * data. The free-text entries are deliberately in this list even though their columns
   * keep `[masked]`: "redacted" and "leaked" are different outcomes, and this asserts
   * which one it got.
   *
   * NOT in this list: the staff names in an agent's `signature`. They survive masking
   * today — see the `it.fails` case at the bottom, which turns red the day they stop.
   */
  const NOTE = 'Parcelbay are on the enterprise plan — escalate if this drags past today.';
  const SUBJECT = 'Preview environment keeps serving production code';
  const WIDGET_POST = 'Hi — does the preview environment need its own API key, or does it share production’s?';
  const SEEDED_NAMES = ['Marcus Lindqvist', 'Elena Sørensen', 'Toby Almqvist', 'Jonas Petersen', 'Priya'];
  const SEEDED_PII = [
    ...SEEDED_NAMES,
    'marcus@parcelbay.com',
    'elena@parcelbay.com',
    'toby@northwindtools.example',
    'priya@customer.example',
    'ops@harbourline.example',
    NOTE,
    SUBJECT,
    WIDGET_POST,
  ];
  /** A phrase only the knowledge-base article's BODY holds — not its title. */
  const BODY_ONLY_TERM = 'journaled';

  /**
   * Columns `maskDump` rewrites that hold ids, not personal data — each one a heuristic
   * gap pinned in `mask.test.ts`. Faked, they make the dump unloadable: `table_name` and
   * the tuples' `subject` collide on a UNIQUE key (a short name list, a constant
   * `[masked]`), and the `*contact_id` / `message_id` fakes break a foreign key.
   *
   * The suite restores exactly these cells from the source so everything past the load —
   * the read-back, the seams, the search index, determinism — stays held while the gap is
   * open. That is a compensation, stated: "the load, as `maskDump` wrote it" pins the
   * gap itself, and the case after it proves every restored cell is an id. When the pin
   * turns red, delete this map and `restoreIds`.
   */
  const MISREAD_IDS: Record<string, readonly string[]> = {
    _substrat_table_owners: ['table_name'],
    _substrat_tuples: ['subject'],
    ticket0_conversations: ['contact_id'],
    ticket0_messages: ['author_contact_id'],
    ticket0_widget_sessions: ['contact_id'],
    ticket0_ai_turns: ['message_id'],
    ticket0_mail_deliveries: ['message_id'],
  };

  function restoreIds(from: ScopeDump, into: ScopeDump): ScopeDump {
    return {
      ...into,
      tables: into.tables.map((t, ti) => {
        const restore = t.columns.map((c) => MISREAD_IDS[t.name]?.includes(c) ?? false);
        if (!restore.some(Boolean)) return t;
        const src = from.tables[ti]!;
        return { ...t, rows: t.rows.map((row, ri) => row.map((cell, ci) => (restore[ci] ? src.rows[ri]![ci] : cell))) };
      }),
    };
  }

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-masked-'));
    host = buildHost(dir);
    desk = (await seed(host)).substrat;
    source = await host.getScope(desk.admin.principal, desk.tenant, desk.scope);

    dump = await host.admin.exportScope(staff, desk.tenant, desk.scope);
    const mask = await createPseudonymizer('a-test-salt');
    masked = { ...dump, tables: await maskDump(dump.tables, mask) };
    loadable = restoreIds(dump, masked);

    // Land the copy in the SAME tenant, so the desk-admin's seat (a role tuple the dump
    // carries) covers it and the read-back is the vertical's own permission path rather
    // than a test-only grant. The dump's own ids are provenance; `input` says where it lands.
    const dest = asScopeId.parse(ulid());
    copyId = dest;
    await host.importScope(staff, { tenantId: desk.tenant, scopeId: dest, jurisdiction: 'eu' }, loadable);
    copy = await host.getScope(desk.admin.principal, desk.tenant, dest);
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Every string in a dump, blobs decoded. */
  function stringsOf(d: ScopeDump): string[] {
    // Decoded rather than `JSON.stringify`d, because a dump keeps blobs as bytes, and a
    // secret sitting inside one would not appear as a substring of `{"type":"Buffer",…}`.
    const decoder = new TextDecoder();
    const seen: string[] = [];
    for (const table of d.tables) {
      for (const row of table.rows) {
        for (const cell of row) {
          if (typeof cell === 'string') seen.push(cell);
          else if (cell instanceof Uint8Array) seen.push(decoder.decode(cell));
        }
      }
    }
    return seen;
  }

  // A generated name may contain a source name as a prefix (Priya versus Priyanka).
  // Check complete names within each cell, including JSON and decoded blobs; other PII
  // remains a literal substring check.
  const containsSourceLiteral = (value: string, secret: string): boolean =>
    SEEDED_NAMES.includes(secret)
      ? new RegExp(`(?<!\\p{L})${secret}(?!\\p{L})`, 'u').test(value)
      : value.includes(secret);

  const twoWords = /^[A-Z][a-zA-Z]+ [A-Z][a-zA-Z]+$/;
  const reservedEmail = /^[a-z]+\.[a-z]+\.[0-9a-f]+@example\.(com|org|net|edu)$/;

  it('distinguishes generated name prefixes from complete leaked names', () => {
    expect(containsSourceLiteral('Priyanka Holm', 'Priya')).toBe(false);
    for (const name of SEEDED_NAMES) {
      expect(containsSourceLiteral(name, name)).toBe(true);
      expect(containsSourceLiteral(JSON.stringify({ displayName: name }), name)).toBe(true);
      expect(containsSourceLiteral(`from ${name}, today`, name)).toBe(true);
    }
    expect(containsSourceLiteral('contact: priya@customer.example', 'priya@customer.example')).toBe(true);
  });

  it('hands back nothing anyone typed into the source', () => {
    // Swept over what was LOADED, so the id compensation above is held to it too.
    const seen = stringsOf(loadable);
    for (const secret of SEEDED_PII) {
      expect(seen.some((cell) => containsSourceLiteral(cell, secret)), `source literal: ${secret}`).toBe(false);
    }
    // …and the scan is not vacuous: the dump really does carry the tables it swept,
    // and the source really did hold every literal it is checked for.
    expect(seen.length).toBeGreaterThan(200);
    const sourceStrings = stringsOf(dump);
    for (const secret of SEEDED_PII) {
      expect(sourceStrings.some((cell) => containsSourceLiteral(cell, secret)), `seeded: ${secret}`).toBe(true);
    }
  });

  it('still carries every row and every table the source had', () => {
    expect(masked.tables.map((t) => t.name)).toEqual(dump.tables.map((t) => t.name));
    for (const [i, table] of masked.tables.entries()) {
      expect(table.rows.length).toBe(dump.tables[i]!.rows.length);
    }
  });

  // A KNOWN BREAK, pinned so it cannot go quiet: the dump as `maskDump` wrote it does not
  // load. `_substrat_table_owners.table_name` reads as a person's `name` and two tables
  // draw one fake; the tuples' `subject` reads as an email's subject line and every
  // system grant becomes one `[masked]` subject; `contact_id` and `message_id` read as a
  // contact's name and a message's text and break their foreign keys. `it.fails` passes
  // while the load throws and turns red the day it stops: delete `MISREAD_IDS` then.
  it.fails('loads the dump exactly as `maskDump` wrote it (id columns misread)', async () => {
    await host.importScope(
      staff,
      { tenantId: desk.tenant, scopeId: asScopeId.parse(ulid()), jurisdiction: 'eu' },
      masked,
    );
  });

  it('restores nothing but ids to make the dump loadable', () => {
    // The compensation must not be where a secret walks back in: every cell it puts back
    // is a ULID, a tuple subject (`principal:<ulid>`, `kbArticle:<ulid>`,
    // `system:<module>`, `shape:<entity>`), or a table name.
    const idShaped = /^(?:[0-9A-HJKMNP-TV-Z]{26}|[a-zA-Z]+:(?:[0-9A-HJKMNP-TV-Z]{26}|@[\w/.-]+|[a-z][\w-]*)|[a-z][a-z0-9_]*)$/;
    let restored = 0;
    for (const [ti, table] of loadable.tables.entries()) {
      for (const [ri, row] of table.rows.entries()) {
        for (const [ci, cell] of row.entries()) {
          if (cell === masked.tables[ti]!.rows[ri]![ci]) continue;
          restored++;
          expect(MISREAD_IDS[table.name]).toContain(table.columns[ci]);
          expect(cell).toMatch(idShaped);
        }
      }
    }
    expect(restored).toBeGreaterThan(0);
  });

  it('reads back through the vertical with plausible values, not `[masked]`', async () => {
    // That `importScope` did not throw is itself half the assertion — a fake written into
    // a column with a UNIQUE constraint fails there, before any of this runs.
    const [mine, theirs] = await Promise.all([
      copy.invoke<Page<{ id: string; email: string; display_name: string; external_id: string | null; principal: string | null }>>(
        'ticket0/list-contacts',
        {},
      ),
      source.invoke<Page<{ id: string }>>('ticket0/list-contacts', {}),
    ]);
    // Ids are not PII and must survive verbatim, or the copy stops joining to itself.
    expect(mine.entries.map((c) => c.id)).toEqual(theirs.entries.map((c) => c.id));
    for (const c of mine.entries) {
      // A person's name, not a token: two capitalised words rather than a hash or a bar.
      expect(c.display_name).not.toBe(MASKED);
      expect(c.display_name).toMatch(twoWords);
      // An email still reads as one — at a reserved domain, so it reaches nobody.
      expect(c.email).toMatch(reservedEmail);
    }
    const priya = mine.entries.find((c) => c.id === desk.customerContactId)!;
    expect(priya.principal).toBe(desk.customer.principal);

    const convs = await copy.invoke<Page<{ id: string; contact_id: string }>>('ticket0/list-conversations', {});
    const srcConvs = await source.invoke<Page<{ id: string; contact_id: string }>>('ticket0/list-conversations', {});
    expect(convs.entries).toEqual(srcConvs.entries.map((c) => expect.objectContaining({ id: c.id, contact_id: c.contact_id })));
  });

  it('parses at the engine seam — the copy is readable, not just loadable', async () => {
    // `usage-summary` reads the metering engine's entries out through
    // `returns(entryRowShape, …)` (#771): a fake that no longer satisfies the published
    // schema throws here rather than reaching a screen. The totals carry no PII, so the
    // copy answers exactly what the source does.
    const [mine, theirs] = await Promise.all([
      copy.invoke<{ total: string; lines: unknown[] }>('ticket0/usage-summary', {}),
      source.invoke<{ total: string; lines: unknown[] }>('ticket0/usage-summary', {}),
    ]);
    expect(mine.lines).toEqual(theirs.lines);
    expect(mine.total).toBe(theirs.total);
    expect(Number(mine.total)).toBeGreaterThan(0);
  });

  it('rebuilds the derived search index from the masked rows, not the original text', async () => {
    // A dump carries no FTS index (`isSearchIndexTable`); the import rebuilds it from the
    // content table it just loaded. So a term only the original body held finds nothing,
    // while the title, which is not personal data, still finds the article.
    const hits = (s: ScopeStub, q: string) =>
      s.invoke<{ results: { title: string; body: string }[] }>('ticket0/search-kb', { q });
    expect((await hits(source, BODY_ONLY_TERM)).results).toHaveLength(1); // the precondition
    expect((await hits(copy, BODY_ONLY_TERM)).results).toEqual([]);
    const byTitle = await hits(copy, 'Migrations');
    expect(byTitle.results.map((r) => r.title)).toEqual(['Migrations against a live scope']);
    expect(byTitle.results[0]!.body).toBe(MASKED);

    // The same "the real name finds nothing, the fake one finds the row", through the
    // contact lookup a person actually types into.
    type Contact = { id: string; display_name: string };
    expect((await copy.invoke<Page<Contact>>('ticket0/search-contacts', { q: 'Marcus' })).entries).toEqual([]);
    const { entries } = await copy.invoke<Page<Contact>>('ticket0/list-contacts', {});
    const fake = entries.find((c) => c.id !== desk.customerContactId)!;
    const found = await copy.invoke<Page<Contact>>('ticket0/search-contacts', { q: fake.display_name });
    expect(found.entries.map((c) => c.id)).toContain(fake.id);
  });

  it('agrees with itself across the copy: the row, its other column and the event name one value', async () => {
    // Determinism is the whole reason these agree — without it the same person has two
    // addresses depending on which screen you are looking at.
    const { entries } = await copy.invoke<Page<{ id: string; email: string; external_id: string | null }>>(
      'ticket0/list-contacts',
      {},
    );
    const priya = entries.find((c) => c.id === desk.customerContactId)!;
    expect(priya.external_id).toBe(priya.email); // one address, rendered as two kinds

    // The desk's from-address, in its row and in the fat `ticket0.desk-configured` event
    // a timeline reads. (What it is rendered AS is a gap of its own, pinned in mask.test.ts.)
    const db = new Database(join(dir, `${desk.tenant}__${copyId}.sqlite`), { readonly: true });
    const row = db.prepare(`SELECT from_address FROM ticket0_desk_settings`).get() as { from_address: string };
    const event = db
      .prepare(`SELECT payload FROM _substrat_outbox WHERE type = 'ticket0.desk-configured'`)
      .get() as { payload: string } | undefined;
    db.close();
    expect(event).toBeDefined();
    const payload = JSON.parse(event!.payload) as { from_address: string };
    expect(row.from_address).not.toBe('support@substrat.net');
    expect(payload.from_address).toBe(row.from_address);
  });

  it('keeps free text redacted rather than inventing a sentence', async () => {
    // Not a fake sentence and not the original: a subject and a message body classify as
    // free text, so `[masked]` is the stated outcome rather than an omission
    // (`pseudonymize.ts` header).
    const { entries } = await copy.invoke<Page<{ id: string; subject: string }>>('ticket0/list-conversations', {});
    expect(entries.length).toBeGreaterThan(0);
    for (const c of entries) expect(c.subject).toBe(MASKED);
    const messages = await copy.invoke<Page<{ body_text: string }>>('ticket0/list-messages', {
      conversationId: entries[0]!.id,
    });
    expect(messages.entries.length).toBeGreaterThan(0);
    for (const m of messages.entries) expect(m.body_text).toBe(MASKED);
  });

  // A KNOWN BREAK, the metering engine's twin of the one Meridian pinned on the absence
  // engine. Metering keys an entry on an `EntityRef` stored as `subject_type` /
  // `subject_id`, and the free-text pattern in `pseudonymize.ts` matches `subject` —
  // meant for an email's subject line — so both become `[masked]`. Ids are not PII and
  // must survive verbatim: as it is, the copy's usage points at no conversation, and a
  // conversation's cost reads as nothing. Turns red when that is fixed; delete it then.
  it.fails('keeps the metering engine joined to its conversation (`subject_*` heuristic gap)', async () => {
    const db = new Database(join(dir, `${desk.tenant}__${desk.scope}.sqlite`), { readonly: true });
    const { subject_id: conversationId } = db
      .prepare(`SELECT subject_id FROM metering_entries LIMIT 1`)
      .get() as { subject_id: string };
    db.close();
    const ask = (s: ScopeStub) => s.invoke<{ total: string }>('ticket0/usage-summary', { conversationId });
    const theirs = await ask(source);
    expect(Number(theirs.total)).toBeGreaterThan(0); // the precondition
    expect((await ask(copy)).total).toBe(theirs.total);
  });

  // A KNOWN LEAK, pinned for the same reason. An agent's `signature` is text a person
  // typed, and the seed signs as `<name>\nSubstrat Support` — but `signature` is in no
  // pattern, so the staff names pass through verbatim. Turns red when the heuristic
  // covers it: add the staff names to SEEDED_PII then, and delete this case.
  it.fails('masks a staff signature that names its author (heuristic gap)', () => {
    expect(stringsOf(loadable).some((cell) => containsSourceLiteral(cell, `${desk.admin.name}\n`))).toBe(false);
  });
});
