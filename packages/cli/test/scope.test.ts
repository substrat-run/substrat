import { describe, it, expect, afterAll, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertDumpIdentifiers } from '@substrat-run/contracts';
import { adoptScopeServing, bindScopeVersion, pullScope, restoreScope } from '../src/scope.js';

describe('scope restore backup provenance (#1880)', () => {
  const originalFetch = globalThis.fetch;
  const dir = mkdtempSync(join(tmpdir(), 'substrat-restore-origin-'));
  const sourceTenant = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
  const sourceScope = '01ARZ3NDEKTSV4RRFFQ69G5FAW';
  const targetTenant = '01ARZ3NDEKTSV4RRFFQ69G5FAX';
  const targetScope = '01ARZ3NDEKTSV4RRFFQ69G5FAY';
  const capturedAt = '2026-09-01T00:00:00.000Z';
  const tables = [{ name: 'notes', ddl: 'CREATE TABLE notes (id TEXT PRIMARY KEY)', columns: ['id'], rows: [['n1']] }];
  const opts = (file: string) => ({
    controlPlaneUrl: 'http://cp', header: {}, tenantId: targetTenant, scopeId: targetScope, file,
  });
  const writeSqlite = async (file: string) => {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(file);
    db.exec("CREATE TABLE notes (id TEXT PRIMARY KEY); INSERT INTO notes VALUES ('n1')");
    // #3499: a replicated file also holds Litestream's own table, which no restore is sent.
    db.exec('CREATE TABLE _litestream_seq (id INTEGER PRIMARY KEY, seq INTEGER)');
    db.close();
  };

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const capturePost = () => {
    const posts: { url: string; body: Record<string, unknown> }[] = [];
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      posts.push({ url, body: JSON.parse(init.body as string) as Record<string, unknown> });
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    return posts;
  };

  it('sends a JSON dump’s source IDs and capture time, not the destination’s, and a person’s reason when given', async () => {
    const file = join(dir, 'source.dump.json');
    writeFileSync(file, JSON.stringify({ tenantId: sourceTenant, scopeId: sourceScope, capturedAt, tables }));
    const posts = capturePost();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    await restoreScope(opts(file));

    expect(posts).toHaveLength(1);
    expect(posts[0]!.url).toBe(`http://cp/tenants/${targetTenant}/scopes/${targetScope}/restore`);
    expect(posts[0]!.body).toMatchObject({ tenantId: sourceTenant, scopeId: sourceScope, capturedAt, tables });
    expect(log).not.toHaveBeenCalledWith(expect.stringContaining('backup origin is unknown'));
    expect(posts[0]!.body).not.toHaveProperty('acceptSchemaLoss');
    expect(posts[0]!.body).not.toHaveProperty('masked');
    // --accept-schema-loss: a person's reason rides the body, for the admin row.
    await restoreScope({ ...opts(file), acceptSchemaLoss: { reason: 'the only copy' } });
    expect(posts[1]!.body).toMatchObject({ acceptSchemaLoss: { reason: 'the only copy' } });
    expect(posts[1]!.body).not.toHaveProperty('acceptEmptyCells');
    await restoreScope({ ...opts(file), acceptEmptyCells: { reason: 'the only copy' } });
    expect(posts[2]!.body).toMatchObject({ acceptEmptyCells: { reason: 'the only copy' } });
  });

  it('sends a JSON dump’s own word on masking as the file has it', async () => {
    const file = join(dir, 'said.dump.json');
    writeFileSync(file, JSON.stringify({ tenantId: sourceTenant, scopeId: sourceScope, capturedAt, tables, masked: false }));
    const posts = capturePost();
    vi.spyOn(console, 'log').mockImplementation(() => {});

    await restoreScope(opts(file));

    expect(posts[0]!.body).toMatchObject({ masked: false });
  });

  it("says a refused restore once when error and detail agree", async () => {
    const file = join(dir, 'refused.dump.json');
    writeFileSync(file, JSON.stringify({ tenantId: sourceTenant, scopeId: sourceScope, capturedAt, tables }));
    globalThis.fetch = (async () =>
      Response.json({ title: 'Unprocessable', status: 422, detail: 'restore refused: the backup has no tables — not a scope dump' }, { status: 422 })) as unknown as typeof fetch;
    await expect(restoreScope(opts(file))).rejects.toThrow(/^restore refused: the backup has no tables — not a scope dump$/);
    // An older plane answers `error` alone; a problem's duplicate is not said twice.
    globalThis.fetch = (async () => Response.json({ error: 'restore refused: older plane' }, { status: 422 })) as unknown as typeof fetch;
    await expect(restoreScope(opts(file))).rejects.toThrow(/^restore refused: older plane$/);
  });

  it('a full pull that carries scope stores restores them: it is written as the JSON dump, not .sqlite', async () => {
    const stores = [
      { binding: 'GRAPH', driver: 'graph', tables: [{ name: 'nodes', ddl: 'CREATE TABLE nodes (id TEXT PRIMARY KEY)', columns: ['id'], rows: [['g1']] }] },
    ];
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ tenantId: sourceTenant, scopeId: sourceScope, capturedAt, masked: false, tables, stores }),
        { status: 200 },
      )) as unknown as typeof fetch;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const outDir = join(dir, 'with-stores');
    // An earlier pull of the same scope left a `.sqlite`; it must not stay beside the new dump.
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, `${sourceTenant}__${sourceScope}.sqlite`), 'stale');
    await pullScope({ controlPlaneUrl: 'http://cp', header: {}, tenantId: sourceTenant, scopeId: sourceScope, full: true, outDir });
    const base = join(outDir, `${sourceTenant}__${sourceScope}`);
    expect(existsSync(`${base}.sqlite`)).toBe(false);

    const posts = capturePost();
    await restoreScope(opts(`${base}.dump.json`));
    expect(posts[0]!.body).toMatchObject({ tenantId: sourceTenant, scopeId: sourceScope, tables, stores });
  });

  it.each([
    ['.sqlite', []],
    ['.dump.json', [{ binding: 'GRAPH', driver: 'graph', tables: [{ name: 'nodes', ddl: 'CREATE TABLE nodes (body BLOB)', columns: ['body'], rows: { tagged: [[{ $bytes: 'AQ==' }]] } }] }]],
  ])('bytes, an infinite real and a large integer survive a pull to %s and a restore from it', async (ext, stores) => {
    const files = {
      name: 'files', ddl: 'CREATE TABLE files (id INTEGER PRIMARY KEY, body BLOB, r REAL, n INTEGER)', columns: ['id', 'body', 'r', 'n'],
      rows: { tagged: [[1, { $bytes: 'AP8H' }, { $real: 'Infinity' }, { $int: '9007199254740993' }], [2, { $bytes: '' }, 1.5, 7], [3, { $int: '9007199254740995' }, null, null]] },
    };
    globalThis.fetch = (async () =>
      Response.json({ tenantId: sourceTenant, scopeId: sourceScope, capturedAt, masked: false, tables: [files], stores })) as unknown as typeof fetch;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const outDir = join(dir, `bytes${ext}`);
    await pullScope({ controlPlaneUrl: 'http://cp', header: {}, tenantId: sourceTenant, scopeId: sourceScope, full: true, outDir });
    const file = join(outDir, `${sourceTenant}__${sourceScope}${ext}`);
    if (ext === '.sqlite') {
      const { DatabaseSync } = await import('node:sqlite');
      const db = new DatabaseSync(file);
      expect(db.prepare('SELECT typeof(body) AS t, hex(body) AS body, r, CAST(n AS TEXT) AS n FROM files ORDER BY id').all()).toMatchObject([
        { t: 'blob', body: '00FF07', r: Infinity, n: '9007199254740993' }, { t: 'blob', body: '', r: 1.5, n: '7' }, { t: 'integer', r: null },
      ]);
      db.close();
    }
    const posts = capturePost();
    await restoreScope(opts(file));
    expect(posts[0]!.body).toMatchObject({ tables: [{ name: 'files', rows: files.rows }], ...(stores.length ? { stores } : {}) });
  });

  it("a module table's own index and guard trigger survive a pull to .sqlite and a restore from it (#2820)", async () => {
    // In name order, as a read of `sqlite_master` returns them.
    const objects = [
      { type: 'trigger', name: 'notes_no_delete', ddl: "CREATE TRIGGER notes_no_delete BEFORE DELETE ON notes BEGIN SELECT RAISE(ABORT, 'kept'); END" },
      { type: 'index', name: 'notes_one', ddl: 'CREATE UNIQUE INDEX notes_one ON notes (id)' },
    ];
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ tenantId: sourceTenant, scopeId: sourceScope, capturedAt, masked: false, tables: [{ ...tables[0], objects }] }),
        { status: 200 },
      )) as unknown as typeof fetch;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const outDir = join(dir, 'with-objects');
    await pullScope({ controlPlaneUrl: 'http://cp', header: {}, tenantId: sourceTenant, scopeId: sourceScope, full: true, outDir });
    const file = join(outDir, `${sourceTenant}__${sourceScope}.sqlite`);
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(file);
    expect(() => db.exec('DELETE FROM notes')).toThrow(/kept/);
    db.close();

    const posts = capturePost();
    await restoreScope(opts(file));
    expect(posts[0]!.body).toMatchObject({ tables: [{ name: 'notes', objects }] });
    // A file holding no view does not say it looked for views: one pulled before views were carried reads the same.
    expect((posts[0]!.body.tables as { objectKinds?: unknown }[])[0]).not.toHaveProperty('objectKinds');
    const viewed = new DatabaseSync(file);
    viewed.exec('CREATE VIEW notes_all AS SELECT id FROM notes');
    viewed.close();
    await restoreScope(opts(file));
    expect(posts[1]!.body).toMatchObject({
      tables: [{ name: 'notes', objects: [...objects, { type: 'view', name: 'notes_all' }], objectKinds: ['index', 'trigger', 'view'] }],
    });
  });

  it('a pull carrying a trigger a restore leaves out is written as the JSON dump, which keeps it (#2820)', async () => {
    const objects = [{ type: 'trigger', name: 'notes_touch', ddl: "CREATE TRIGGER notes_touch AFTER INSERT ON notes BEGIN UPDATE notes SET id = 'x'; END" }];
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ tenantId: sourceTenant, scopeId: sourceScope, capturedAt, masked: false, tables: [{ ...tables[0], objects }] }),
        { status: 200 },
      )) as unknown as typeof fetch;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const outDir = join(dir, 'with-skipped');
    await pullScope({ controlPlaneUrl: 'http://cp', header: {}, tenantId: sourceTenant, scopeId: sourceScope, full: true, outDir });
    const base = join(outDir, `${sourceTenant}__${sourceScope}`);
    expect(existsSync(`${base}.sqlite`)).toBe(false);
    const posts = capturePost();
    await restoreScope(opts(`${base}.dump.json`));
    expect(posts[0]!.body).toMatchObject({ tables: [{ name: 'notes', objects }] });
  });

  it('a masked pull writes its file with no module objects, so masked values that collide still land (#2820)', async () => {
    const masked = {
      name: 'notes',
      ddl: 'CREATE TABLE notes (id TEXT)',
      columns: ['id'],
      rows: [['[masked]'], ['[masked]']],
      objects: [{ type: 'index', name: 'notes_one', ddl: 'CREATE UNIQUE INDEX notes_one ON notes (id)' }],
    };
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ tenantId: sourceTenant, scopeId: sourceScope, capturedAt, masked: true, tables: [masked] }), {
        status: 200,
      })) as unknown as typeof fetch;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const outDir = join(dir, 'masked-objects');
    await pullScope({ controlPlaneUrl: 'http://cp', header: {}, tenantId: sourceTenant, scopeId: sourceScope, full: false, outDir });
    const posts = capturePost();
    await restoreScope(opts(join(outDir, `${sourceTenant}__${sourceScope}.sqlite`)));
    // Not `[]`: a file holding no module objects reads as one that did not carry them.
    expect((posts[0]!.body.tables as { objects?: unknown }[])[0]).not.toHaveProperty('objects');
  });

  it('reads source IDs from a standard SQLite backup filename', async () => {
    const file = join(dir, `${sourceTenant}__${sourceScope}.sqlite`);
    await writeSqlite(file);
    const posts = capturePost();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    await restoreScope(opts(file));

    expect(posts[0]!.body).toMatchObject({ tenantId: sourceTenant, scopeId: sourceScope, tables });
    expect(log).not.toHaveBeenCalledWith(expect.stringContaining('backup origin is unknown'));
  });

  it('normalizes lowercase source IDs in a SQLite backup filename', async () => {
    // Use different IDs from the uppercase case: macOS filesystems may ignore case in names.
    const lowerTenant = '01ARZ3NDEKTSV4RRFFQ69G5FA2';
    const lowerScope = '01ARZ3NDEKTSV4RRFFQ69G5FA3';
    const file = join(dir, `${lowerTenant.toLowerCase()}__${lowerScope.toLowerCase()}.sqlite`);
    await writeSqlite(file);
    const posts = capturePost();
    vi.spyOn(console, 'log').mockImplementation(() => {});

    await restoreScope(opts(file));

    expect(posts[0]!.body).toMatchObject({ tenantId: lowerTenant, scopeId: lowerScope });
  });

  it('reports the target fallback for a SQLite file without source IDs in its name', async () => {
    const file = join(dir, 'renamed-backup.sqlite');
    await writeSqlite(file);
    const posts = capturePost();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    await restoreScope(opts(file));

    expect(posts[0]!.body).toMatchObject({ tenantId: targetTenant, scopeId: targetScope });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('backup origin is unknown'));
  });

  it('reports when a legacy JSON dump has no source IDs', async () => {
    const file = join(dir, 'legacy.dump.json');
    writeFileSync(file, JSON.stringify({ capturedAt, tables }));
    const posts = capturePost();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    await restoreScope(opts(file));

    expect(posts[0]!.body).toMatchObject({ tenantId: targetTenant, scopeId: targetScope, capturedAt });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('backup origin is unknown'));
  });

  it('refuses a JSON dump with only half of its source IDs', async () => {
    const file = join(dir, 'partial.dump.json');
    writeFileSync(file, JSON.stringify({ tenantId: sourceTenant, tables }));
    const posts = capturePost();

    await expect(restoreScope(opts(file))).rejects.toThrow(/incomplete backup provenance/);
    expect(posts).toHaveLength(0);
  });
});

describe('bindScopeVersion — the per-scope rollout primitive (#509 (c))', () => {
  const orig = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = orig;
    vi.restoreAllMocks();
  });

  it('POSTs versionId to the scope version route and reports the new version', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ verticalVersionId: 'v-9', vertical: 'crm', servingRef: 's1' }), {
        status: 200,
      });
    }) as unknown as typeof fetch;
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    await bindScopeVersion({
      controlPlaneUrl: 'http://cp',
      header: { authorization: 'Bearer t' },
      tenantId: 'acme',
      scopeId: 's-1',
      versionId: 'v-9',
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('http://cp/tenants/acme/scopes/s-1/version');
    expect(calls[0]!.init.method).toBe('POST');
    // `snapshot` omitted (not opted in) — never sent as an explicit false.
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ versionId: 'v-9' });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('now runs version v-9'));
  });

  it('sends snapshot:true when --snapshot is passed', async () => {
    let sent: unknown;
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      sent = JSON.parse(init.body as string);
      return new Response(JSON.stringify({ verticalVersionId: 'v-9', vertical: 'crm' }), { status: 200 });
    }) as unknown as typeof fetch;
    vi.spyOn(console, 'log').mockImplementation(() => {});

    await bindScopeVersion({
      controlPlaneUrl: 'http://cp', header: {}, tenantId: 'acme', scopeId: 's-1', versionId: 'v-9', snapshot: true,
    });
    expect(sent).toEqual({ versionId: 'v-9', snapshot: true });
  });

  it('surfaces the control plane refusal (e.g. a pending version on a serving scope)', async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: 'version v-9 is pending, not admitted — it cannot be bound to a scope' }), {
        status: 409,
      })) as unknown as typeof fetch;

    await expect(
      bindScopeVersion({ controlPlaneUrl: 'http://cp', header: {}, tenantId: 'acme', scopeId: 's-1', versionId: 'v-9' }),
    ).rejects.toThrow(/pending, not admitted/);
  });

  it('names the apps an export-break refusal would break, and sends the acknowledgement only when asked (#1756)', async () => {
    const sent: unknown[] = [];
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { acknowledge?: { exportBreak?: boolean } };
      sent.push(body);
      if (body.acknowledge?.exportBreak) {
        return new Response(JSON.stringify({ verticalVersionId: 'v-9', vertical: 'acme/ledger' }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          error: 'this bind drops or re-versions 1 exported event type(s) that 1 installed app(s) in this tenant import',
          exportBreaks: { affected: [{ scopeId: 's-2', vertical: 'acme/desk', type: 'ledger.entry-made', schemaVersion: 1, incoming: null }] },
        }),
        { status: 409 },
      );
    }) as unknown as typeof fetch;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const opts = { controlPlaneUrl: 'http://cp', header: {}, tenantId: 'acme', scopeId: 's-1', versionId: 'v-9' };

    const refused = await bindScopeVersion(opts).then(() => null, (e: Error) => e.message);
    expect(refused).toMatch(/^this bind drops or re-versions/);
    expect(refused).toContain('acme/desk (scope s-2) imports ledger.entry-made v1 — this version no longer exports it');
    expect(refused).toContain('--ack-export-break');
    expect(sent[0]).toEqual({ versionId: 'v-9' });

    await bindScopeVersion({ ...opts, ackExportBreak: true });
    expect(sent[1]).toEqual({ versionId: 'v-9', acknowledge: { exportBreak: true } });
  });

  it('adopt-serving names what it would break too, and acknowledges only when asked (#1756)', async () => {
    const sent: unknown[] = [];
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { acknowledge?: { exportBreak?: boolean } };
      sent.push(body);
      if (body.acknowledge?.exportBreak) return new Response(JSON.stringify({ servingRef: 'stable', tables: 1 }), { status: 200 });
      return new Response(
        JSON.stringify({
          error: 'this bind drops or re-versions 1 exported event type(s) that 1 installed app(s) in this tenant import',
          exportBreaks: { affected: [{ scopeId: 's-2', vertical: 'acme/desk', type: 'ledger.entry-made', schemaVersion: 1, incoming: null }] },
        }),
        { status: 409 },
      );
    }) as unknown as typeof fetch;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const opts = { controlPlaneUrl: 'http://cp', header: {}, tenantId: 'acme', scopeId: 's-1' };
    const refused = await adoptScopeServing(opts).then(() => null, (e: Error) => e.message);
    expect(refused).toContain('acme/desk (scope s-2) imports ledger.entry-made v1');
    expect(sent[0]).toEqual({});
    await adoptScopeServing({ ...opts, ackExportBreak: true });
    expect(sent[1]).toEqual({ acknowledge: { exportBreak: true } });
  });
});

describe('a backup names its own tables — and those names reach SQL (#1143)', () => {
  const orig = globalThis.fetch;
  const dir = mkdtempSync(join(tmpdir(), 'substrat-dump-'));
  afterEach(() => {
    globalThis.fetch = orig;
    vi.restoreAllMocks();
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  // What a crafted dump would carry: the quote closes and a second statement runs.
  const HOSTILE = 'x") ; ATTACH DATABASE \'/tmp/pwned.db\' AS e; --';

  it('accepts the names a real scope actually holds', () => {
    expect(() =>
      assertDumpIdentifiers([
        { name: '_substrat_outbox', columns: ['id', 'payload_json', 'emitted_at'] },
        { name: 'crm_vendors', columns: ['id'] },
      ]),
    ).not.toThrow();
  });

  it('refuses a table name that escapes its quoting, naming the offender', () => {
    expect(() => assertDumpIdentifiers([{ name: HOSTILE, columns: ['id'] }])).toThrow(/table name .*ATTACH DATABASE/s);
  });

  it('refuses a crafted COLUMN name too — the INSERT interpolates those as well', () => {
    expect(() => assertDumpIdentifiers([{ name: 'crm_vendors', columns: ['id', 'a") , ("b'] }])).toThrow(
      /column name in table "crm_vendors"/,
    );
  });

  it('restore refuses a crafted .dump.json instead of forwarding it to the control plane', async () => {
    const file = join(dir, 'hostile.dump.json');
    writeFileSync(
      file,
      JSON.stringify({ tables: [{ name: HOSTILE, ddl: 'CREATE TABLE x (id TEXT)', columns: ['id'], rows: [['1']] }] }),
    );
    let called = 0;
    globalThis.fetch = (async () => {
      called += 1;
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;

    await expect(
      restoreScope({ controlPlaneUrl: 'http://cp', header: {}, tenantId: 'acme', scopeId: 's-1', file }),
    ).rejects.toThrow(/refusing this dump/);
    expect(called).toBe(0); // refused locally — the dump never left the machine
  });

  it('restore refuses a .dump.json whose DDL carries a second statement, plain names and all', async () => {
    // The counterpart of the pull case below, on the path a builder actually hands an
    // untrusted file to: every NAME here is a plain identifier, so a name-only check
    // passes the file straight to the control plane. The server refuses it there —
    // but "the dump never left the machine" is the property this end claims.
    const file = join(dir, 'appended.dump.json');
    writeFileSync(
      file,
      JSON.stringify({
        tables: [
          {
            name: 'crm_vendors',
            ddl: 'CREATE TABLE crm_vendors (id TEXT PRIMARY KEY); CREATE TABLE smuggled (id TEXT);',
            columns: ['id'],
            rows: [['v1']],
          },
        ],
      }),
    );
    let called = 0;
    globalThis.fetch = (async () => {
      called += 1;
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;

    await expect(
      restoreScope({ controlPlaneUrl: 'http://cp', header: {}, tenantId: 'acme', scopeId: 's-1', file }),
    ).rejects.toThrow(/more than one statement/);
    expect(called).toBe(0);
  });

  it('a second statement appended to a table DDL is refused, not silently dropped', async () => {
    // The names here are all plain — this is the hole `assertDumpIdentifiers` does
    // NOT cover: the DDL text itself, which `exec` would have run in full.
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          tenantId: 'acme',
          scopeId: 's-2',
          capturedAt: '2026-09-01T00:00:00.000Z',
          masked: true,
          tables: [
            {
              name: 'crm_vendors',
              ddl: 'CREATE TABLE crm_vendors (id TEXT PRIMARY KEY); CREATE TABLE smuggled (id TEXT);',
              columns: ['id'],
              rows: [['v1']],
            },
          ],
        }),
        { status: 200 },
      )) as unknown as typeof fetch;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const outDir = join(dir, 'compound');

    // Refused rather than half-loaded. `prepare` compiling only the first statement
    // made the appended one inert HERE, but there is no prepare step on a Durable
    // Object — so the rule that has to hold on the hosted path is that the text is
    // one statement, and a dump carrying two is not loaded at all.
    await expect(
      pullScope({
        controlPlaneUrl: 'http://cp', header: {}, tenantId: 'acme', scopeId: 's-2', full: false, outDir,
      }),
    ).rejects.toThrow(/more than one statement/);
    expect(existsSync(join(outDir, 'acme__s-2.sqlite'))).toBe(false);
    // Nor as the JSON fallback: the check runs before EITHER writer, so a node
    // without `node:sqlite` — where `writeSqlite` returns before its own check —
    // does not get to leave the refused dump on disk instead.
    expect(existsSync(join(outDir, 'acme__s-2.dump.json'))).toBe(false);
  });

  /** A pull whose response is exactly these tables. */
  const pullOf = (scopeId: string, tables: unknown[], outDir: string) => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ tenantId: 'acme', scopeId, capturedAt: '2026-09-01T00:00:00.000Z', masked: true, tables }),
        { status: 200 },
      )) as unknown as typeof fetch;
    return pullScope({ controlPlaneUrl: 'http://cp', header: {}, tenantId: 'acme', scopeId, full: false, outDir });
  };

  it('refuses a DDL that creates something other than the table it is declared for', async () => {
    await expect(
      pullOf(
        's-3',
        [{ name: 'crm_vendors', ddl: 'CREATE TABLE something_else (id TEXT)', columns: ['id'], rows: [] }],
        join(dir, 'wrong'),
      ),
    ).rejects.toThrow(/does not begin with/);
  });

  it('refuses a DDL whose FIRST statement is the hostile one — before it runs', async () => {
    const attached = join(dir, 'attached.db');
    await expect(
      pullOf(
        's-4',
        [
          {
            name: 'crm_vendors',
            ddl: `ATTACH DATABASE '${attached}' AS e; CREATE TABLE crm_vendors (id TEXT);`,
            columns: ['id'],
            rows: [],
          },
        ],
        join(dir, 'attach'),
      ),
    ).rejects.toThrow(/does not begin with/);
    // The check sits BEFORE the execution, so the ATTACH never happened — a check
    // that ran afterwards would have let it through and then complained.
    expect(existsSync(attached)).toBe(false);
  });

  it('refuses a table listed twice — the repeat is how a payload hides behind an honest entry', async () => {
    await expect(
      pullOf(
        's-5',
        [
          { name: 'crm_vendors', ddl: 'CREATE TABLE crm_vendors (id TEXT)', columns: ['id'], rows: [] },
          { name: 'crm_vendors', ddl: `ATTACH DATABASE '${join(dir, 'dup.db')}' AS e`, columns: ['id'], rows: [] },
        ],
        join(dir, 'dup'),
      ),
    ).rejects.toThrow(/is listed twice/);
  });

  it('refuses two names that differ only in case — SQLite reads those as one table', async () => {
    await expect(
      pullOf(
        's-6',
        [
          { name: 'crm_vendors', ddl: 'CREATE TABLE crm_vendors (id TEXT)', columns: ['id'], rows: [['v1']] },
          {
            name: 'CRM_Vendors',
            ddl: 'CREATE TABLE IF NOT EXISTS CRM_Vendors (id TEXT)',
            columns: ['id'],
            rows: [['smuggled']],
          },
        ],
        join(dir, 'case'),
      ),
    ).rejects.toThrow(/is listed twice/);
  });

  it('a refused dump does not delete the file the previous pull wrote', async () => {
    const outDir = join(dir, 'keep');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await pullOf('s-7', [{ name: 'crm_vendors', ddl: 'CREATE TABLE crm_vendors (id TEXT)', columns: ['id'], rows: [['v1']] }], outDir);
    const file = join(outDir, 'acme__s-7.sqlite');
    expect(existsSync(file)).toBe(true);

    // Same scope, so the same destination path — a hostile response must not cost
    // the builder the good pull sitting there.
    await expect(
      pullOf('s-7', [{ name: 'crm_vendors', ddl: 'ATTACH DATABASE \'/tmp/x.db\' AS e', columns: ['id'], rows: [] }], outDir),
    ).rejects.toThrow(/does not begin with/);
    expect(existsSync(file)).toBe(true);
  });

  it('pull refuses a crafted dump instead of writing it to disk', async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          tenantId: 'acme',
          scopeId: 's-1',
          capturedAt: '2026-09-01T00:00:00.000Z',
          masked: true,
          tables: [{ name: HOSTILE, ddl: 'CREATE TABLE x (id TEXT)', columns: ['id'], rows: [['1']] }],
        }),
        { status: 200 },
      )) as unknown as typeof fetch;
    const outDir = join(dir, 'pull');

    await expect(
      pullScope({
        controlPlaneUrl: 'http://cp',
        header: {},
        tenantId: 'acme',
        scopeId: 's-1',
        full: false,
        outDir,
      }),
    ).rejects.toThrow(/refusing this dump/);
    expect(existsSync(join(outDir, 'acme__s-1.sqlite'))).toBe(false);
    expect(existsSync(join(outDir, 'acme__s-1.dump.json'))).toBe(false);
  });
});
