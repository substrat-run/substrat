import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { buildDemoHost, manyfoldManifest, manyfoldModule, seedDemo, type EntryRow, type ManyfoldWorld } from '../src/index.js';

/**
 * The payloads Manyfold states for the `content.*` events it emits from code (#3367) are the
 * payloads it actually emits. `emittedPayloads` is declarative — the host never reads it — so
 * nothing else would notice a declaration that drifted from an emit site: the generated
 * `asyncapi.json` would publish the wrong shape and stay green under its own `--check`.
 *
 * Every event type is driven once through its operation (a post through reject, resubmit, approve,
 * publish, unpublish and archive; a snippet published with no slug field, so `slug` is null), and
 * every `content.*` row in the outbox is parsed by the schema the module states for its
 * (type, schemaVersion).
 */
describe('Manyfold emitted payloads (#3367)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let w: ManyfoldWorld;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-manyfold-payloads-'));
    host = buildDemoHost(dir);
    w = await seedDemo(host, dir);
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('states one payload per content.* type it emits, and every emitted payload parses under it', async () => {
    const key = (e: { type: string; schemaVersion: number }) => `${e.type}@v${e.schemaVersion}`;
    const declared = new Map((manyfoldModule.emittedPayloads ?? []).map((e) => [key(e), e.payload]));
    expect([...declared.keys()].sort()).toEqual(manyfoldManifest.events.emits.map(key).sort());

    const sofia = await host.getScope(w.sofia, w.t1, w.cafe); // author
    const emil = await host.getScope(w.emil, w.t1, w.cafe); // publisher

    const post = await sofia.invoke<EntryRow>('manyfold/create-entry', {
      typeKey: 'post',
      body: { title: 'Payloads', slug: 'payloads', body: 'Draft.' },
    });
    await sofia.invoke('manyfold/submit-for-review', { entryId: post.id });
    await emil.invoke('manyfold/reject', { entryId: post.id, note: 'Needs a hero image.' });
    await sofia.invoke('manyfold/submit-for-review', { entryId: post.id });
    await emil.invoke('manyfold/approve', { entryId: post.id });
    await emil.invoke('manyfold/publish', { entryId: post.id });
    await emil.invoke('manyfold/unpublish', { entryId: post.id });
    await emil.invoke('manyfold/archive', { entryId: post.id });

    const snippet = await emil.invoke<EntryRow>('manyfold/create-entry', {
      typeKey: 'snippet',
      body: { name: 'Banner', kind: 'banner' },
    });
    await emil.invoke('manyfold/submit-for-review', { entryId: snippet.id });
    await emil.invoke('manyfold/approve', { entryId: snippet.id });
    await emil.invoke('manyfold/publish', { entryId: snippet.id });

    const db = new Database(join(dir, `${w.t1}__${w.cafe}.sqlite`), { readonly: true });
    const rows = db
      .prepare(`SELECT type, schema_version, payload FROM _substrat_outbox WHERE type LIKE 'content.%' ORDER BY id`)
      .all() as { type: string; schema_version: number; payload: string }[];
    db.close();

    const refused = rows.flatMap((r) => {
      const result = declared.get(key({ type: r.type, schemaVersion: r.schema_version }))!.safeParse(JSON.parse(r.payload));
      return result.success ? [] : [{ type: r.type, payload: r.payload, issues: result.error.issues }];
    });
    expect(refused).toEqual([]);
    expect(new Set(rows.map((r) => key({ type: r.type, schemaVersion: r.schema_version })))).toEqual(new Set(declared.keys()));
    // Both shapes of a published slug were exercised: a post's string and a snippet's null.
    const slugs = rows.filter((r) => r.type === 'content.published').map((r) => (JSON.parse(r.payload) as { slug: unknown }).slug);
    expect(slugs).toEqual(expect.arrayContaining(['payloads', null]));
  });
});
