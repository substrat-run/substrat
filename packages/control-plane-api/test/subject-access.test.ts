import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, webCryptoSecretBox, undeclaredOperations, type OperationHandler } from '@substrat-run/kernel';
import {
  dataSubjectId,
  defineEntities,
  manifestEntities,
  moduleManifest,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type SubjectAccessReceipt,
  type SubjectReadPage,
  z,
} from '@substrat-run/contracts';
import { createControlPlaneApi, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, VerticalClient } from '../src/index.js';
import { assembleSubjectAccess, notSearchedOf, renderSubjectAccessHtml, SUBJECT_ACCESS_HANDLING, type SubjectAccessPackage } from '../src/subject-access.js';

/**
 * Subject access end to end (D-74): the route assembles one person's package from the read, masks
 * the other people in it, and records a receipt that holds counts and the reference, never content.
 * That the read reaches what erasure reaches is the adapters' contract suite; this is the route.
 */
describe('subject access (D-74)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const colleague = principalId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const who = dataSubjectId.parse(ulid());
  const other = dataSubjectId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const app = () => createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth() });
  const ask = (body: unknown, subject: string = who) =>
    app().request(`/tenants/${t}/scopes/${s}/subjects/${subject}/access`, { method: 'POST', headers: auth, body: JSON.stringify(body) });

  const entities = defineEntities({
    visit: {
      table: 'sa_visits',
      fields: z.object({ id: z.string(), guest: z.string(), host: z.string().nullable(), note: z.string().nullable() }),
      erasable: ['note'],
      erasure: { subjects: ['guest', 'host'] },
    },
    loose: { table: 'sa_loose', fields: z.object({ id: z.string(), memo: z.string().nullable() }), erasable: ['memo'] },
  });

  let answer: { package: SubjectAccessPackage; receipt: SubjectAccessReceipt; html: string };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-access-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(9)) });
    host.registerModule({
      manifest: moduleManifest.parse({
        id: '@test/visits',
        version: '1.0.0',
        kernelContract: '^0.0.1',
        permissions: [],
        events: { emits: [{ type: 'visits.noted', schemaVersion: 1 }], consumes: [] },
        migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
        entitlementKey: 'visits',
        ...manifestEntities(entities, {}),
      }),
      migrations: [
        {
          version: '0001-init',
          sql: 'CREATE TABLE sa_visits (id TEXT PRIMARY KEY, guest TEXT NOT NULL, host, note TEXT); CREATE TABLE sa_loose (id TEXT PRIMARY KEY, memo TEXT);',
        },
      ],
      ...undeclaredOperations('a test fixture, built to drive the host rather than declared', {
        'visits/put': ((ctx, input: { sql: string; params: string[] }) => {
          ctx.sql.exec(input.sql, input.params);
        }) as OperationHandler<never, unknown>,
        'visits/note': ((ctx, input: { subject: string; said: string }) => {
          ctx.emit({
            type: 'visits.noted',
            schemaVersion: 1,
            entity: { entityType: 'visit', entityId: input.subject },
            piiClass: 'direct',
            subjectId: dataSubjectId.parse(input.subject),
            payload: { said: input.said },
          });
        }) as OperationHandler<never, unknown>,
      }),
    });
    await host.admin.createTenant(staff, { id: t, slug: `access-${t.toLowerCase()}`, name: 'Access' });
    await host.admin.grantEntitlement(staff, t, 'visits');
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'visits' });
    await host.admin.activateScope(staff, t, s);
    const stub = await host.getScope(colleague, t, s);
    const put = (sql: string, params: string[]) => stub.invoke('visits/put', { sql, params });
    await put('INSERT INTO sa_visits (id, guest, host, note) VALUES (?, ?, ?, ?)', [ulid(), who, other, 'asked about parking']);
    await put('INSERT INTO sa_visits (id, guest, host, note) VALUES (?, ?, ?, ?)', [ulid(), other, who, 'hosted them']);
    await put('INSERT INTO sa_visits (id, guest, host, note) VALUES (?, ?, ?, ?)', [ulid(), other, other, 'not theirs']);
    // A co-subject stored as a number: the untyped column keeps it an integer, not text.
    await put('INSERT INTO sa_visits (id, guest, host, note) VALUES (?, ?, 4242, ?)', [ulid(), who, 'a numbered host']);
    await stub.invoke('visits/note', { subject: who, said: 'their words' });
    await stub.invoke('visits/note', { subject: other, said: 'someone else' });

    const res = await ask({ reference: 'DSAR-2026-014', requesterVerified: true });
    expect(res.status).toBe(200);
    answer = (await res.json()) as typeof answer;
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("hands the controller the subject's rows and events, with everyone else in them masked", () => {
    const pkg = answer.package;
    expect(pkg).toMatchObject({ kind: 'substrat.subject-access/v1', subjectId: who, reference: 'DSAR-2026-014', jurisdiction: 'global' });
    const visits = pkg.records.find((r) => r.entityType === 'visit')!;
    expect(visits.rows.map((r) => r.note).sort()).toEqual(['a numbered host', 'asked about parking', 'hosted them']);
    const numbered = visits.rows.find((r) => r.note === 'a numbered host')!;
    expect(typeof numbered.host).toBe('string');
    expect(String(numbered.host)).not.toContain('4242');
    expect(visits.maskedColumns).toEqual(['guest', 'host']);
    // The model's key reached the manifest, so the rows were paged by it (#3303).
    expect(visits.paging).toBe('key');
    // The other person's id never appears; the subject's own does, where it is theirs.
    expect(JSON.stringify(pkg)).not.toContain(other);
    expect(visits.rows.flatMap((r) => [r.guest, r.host])).toContain(who);
    expect(pkg.events).toHaveLength(1);
    expect(pkg.events[0]).toMatchObject({ payload: { said: 'their words' }, erased: false, actor: { kind: 'person' } });
    expect(pkg.events[0]!.actor.ref).not.toBe(colleague);
    expect(pkg.categories).toEqual({ entities: [{ entityType: 'visit', fields: ['note'] }], events: ['direct'] });
    expect(pkg.recipients.status).toBe('not-available');
    expect(pkg.unreached.entities).toEqual([{ module: '@test/visits', entityType: 'loose' }]);
    expect(answer.html).toContain('asked about parking');
    expect(answer.html).toContain('Events: direct.');
    expect(answer.html).not.toContain('<script');
  });

  /** The access log's rows for subject reads in this tenant, by method. */
  const reads = async () => {
    const rows = await host.admin.accessLog(staff, { tenantId: t });
    return {
      readSubject: rows.filter((r) => r.method === 'readSubject').length,
      subjectAccess: rows.filter((r) => r.method === 'subjectAccess').length,
    };
  };

  it('records a receipt of counts and the reference under subjectAccess, and the read in the access log once', async () => {
    const [row] = await host.admin.auditLog(staff, { tenantId: t, action: 'subjectAccess' });
    expect(row?.after).toEqual(answer.receipt);
    expect(answer.receipt).toMatchObject({
      subjectId: who,
      reference: 'DSAR-2026-014',
      requesterVerified: true,
      residencyExempt: false,
      events: 1,
      erasedEvents: 0,
      records: [{ module: '@test/visits', entityType: 'visit', rows: 3 }],
      recipients: 'not-available',
    });
    expect(JSON.stringify(row?.after)).not.toContain('parking');
    // Read from this host: its one page logged itself, and the receipt adds no access row.
    expect(await reads()).toEqual({ readSubject: 1, subjectAccess: 0 });
  });

  it('logs a page a deployment served as readSubject, as the host logs its own, and nothing more', async () => {
    const before = await reads();
    let reached = 0;
    const deployed = new VerticalClient({
      fetch: (async () => {
        reached += 1;
        return new Response(JSON.stringify({ events: [], records: [], unreachedEntities: [], hookEntities: [], nextCursor: null }));
      }) as unknown as typeof fetch,
      platformSecret: 'secret',
    });
    const res = await createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), verticals: { visits: deployed } }).request(
      `/tenants/${t}/scopes/${s}/subjects/${who}/access`,
      { method: 'POST', headers: auth, body: JSON.stringify({ reference: 'DSAR-2026-016', requesterVerified: true }) },
    );
    expect(res.status).toBe(200);
    expect(reached).toBe(1);
    expect(await reads()).toEqual({ readSubject: before.readSubject + 1, subjectAccess: before.subjectAccess });
  });

  it('refuses a reaped scope before reading, even when its deployment still resolves, and records nothing', async () => {
    const recorded = (await host.admin.auditLog(staff, { tenantId: t, action: 'subjectAccess' })).length;
    const gone = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: gone, vertical: 'visits' });
    await host.admin.activateScope(staff, t, gone);
    await host.admin.archiveScope(staff, t, gone);
    await host.admin.reapScope(staff, t, gone, { force: true });
    // A deployment that still answers for the slug: the read must never reach it.
    let reached = 0;
    const deployed = new VerticalClient({
      fetch: (async () => {
        reached += 1;
        return new Response(JSON.stringify({ events: [], records: [], unreachedEntities: [], hookEntities: [], nextCursor: null }));
      }) as unknown as typeof fetch,
      platformSecret: 'secret',
    });
    const res = await createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), verticals: { visits: deployed } }).request(
      `/tenants/${t}/scopes/${gone}/subjects/${who}/access`,
      { method: 'POST', headers: auth, body: JSON.stringify({ reference: 'DSAR-2026-015', requesterVerified: true }) },
    );
    expect(res.status).toBe(409);
    expect(reached).toBe(0);
    expect(await host.admin.auditLog(staff, { tenantId: t, action: 'subjectAccess' })).toHaveLength(recorded);
  });

  it('refuses a request without a one-line reference and the identity confirmation, and records nothing', async () => {
    const before = (await host.admin.auditLog(staff, { tenantId: t, action: 'subjectAccess' })).length;
    for (const body of [{ reference: 'x' }, { reference: 'a\nb', requesterVerified: true }, { reference: '', requesterVerified: true }]) {
      expect((await ask(body)).status).toBe(400);
    }
    expect(await host.admin.auditLog(staff, { tenantId: t, action: 'subjectAccess' })).toHaveLength(before);
  });
});

describe('the subject access package carries file events (D-74)', () => {
  const who = dataSubjectId.parse(ulid());
  const colleague = principalId.parse(ulid());
  const at = '2026-12-01T00:00:00.000Z';
  const fileAdded = (entityId: string, createdBy: string, subjectId: string | null) => ({
    id: ulid(), type: 'attachment.added', occurredAt: at, operation: null, entity: { entityType: 'udoc', entityId },
    actor: colleague, piiClass: subjectId ? 'direct' : 'none', subjectId, payload: { attachment: { id: ulid(), filename: 'scan.pdf', createdBy } },
    erased: false,
  });
  const page = (part: Partial<SubjectReadPage>): SubjectReadPage =>
    ({ events: [], records: [], unreachedEntities: [], hookEntities: [], nextCursor: null, ...part }) as SubjectReadPage;

  it("masks a colleague a file event names as their actor is masked, and carries the subject's acts on another's record as read", async () => {
    const named = {
      via: 'named', id: ulid(), type: 'attachment.added', occurredAt: at, entityType: 'udoc', onAnotherRecord: true, role: 'uploader',
      file: { filename: 'theirs.pdf' }, piiClass: 'direct', review: 'file-name',
    } as const;
    const { package: pkg, receipt } = await assembleSubjectAccess({
      tenantId: 't', scopeId: 's', subjectId: who, jurisdiction: 'global', vertical: { slug: null, versionId: null }, generatedAt: at,
      reference: 'DSAR-1', salt: 'salt',
      pages: [
        // On the subject's record, uploaded by a colleague: keyed to the subject, and an older one keyed to nobody.
        page({ events: [fileAdded('mine', colleague, who)] as never, nextCursor: 'e:x' }),
        page({ fileEvents: [{ ...fileAdded('mine', colleague, null), via: 'record', review: 'file-name' }, named] as never }),
      ],
    });
    const token = pkg.events[0]!.actor.ref;
    expect(pkg.events[0]!.payload).toEqual({ attachment: expect.objectContaining({ createdBy: token }) });
    expect(pkg.fileEvents).toEqual([
      expect.objectContaining({ via: 'record', review: 'file-name', actor: { kind: 'person', ref: token }, payload: { attachment: expect.objectContaining({ createdBy: token }) } }),
      named,
    ]);
    expect(JSON.stringify(pkg)).not.toContain(colleague);
    expect(receipt.fileEvents).toBe(2);
    const html = renderSubjectAccessHtml(pkg);
    expect(html).toContain('<h2>Files</h2>');
    expect(html).toContain('udoc (a record not matched to you)');
    // Both entries are marked, and the page says so where they are.
    expect(html.match(/<strong>review<\/strong> \(file-name\)/g)).toHaveLength(2);
  });

  it('names the modules that do not say which of their records are a person\'s, each once, and says so where no page named tables', async () => {
    const { package: pkg, receipt } = await assembleSubjectAccess({
      tenantId: 't', scopeId: 's', subjectId: who, jurisdiction: 'global', vertical: { slug: null, versionId: null }, generatedAt: at,
      reference: 'DSAR-9', salt: 'salt',
      pages: [page({ undeclared: ['@app/<todo>'], nextCursor: 'e:x' }), page({ undeclared: ['@app/<todo>'] })],
    });
    expect([receipt.undeclared, pkg.unreached.undeclared]).toEqual([['@app/<todo>'], ['@app/<todo>']]);
    expect(renderSubjectAccessHtml(pkg)).toContain('everything in @app/&lt;todo&gt;, which does not say');
    // No page said which tables it leaves undeclared: that is said, never taken for none.
    expect(receipt).not.toHaveProperty('undeclaredTables');
    expect(renderSubjectAccessHtml(pkg)).toContain('could not be named');
  });

  it('names the tables nothing declares and what a module keeps, on the receipt, in the package and on the page', async () => {
    const kept = { module: '@app/todo', entityType: 'bill', table: 'bills', reason: 'The law asks for <it>.', read: false };
    // Also among the records read: it is in the copy, and only an erasure leaves it.
    const inCopy = { module: '@app/todo', entityType: 'shift', table: 'shifts', reason: 'Pay is worked out from it.', read: true };
    const of = async (pages: Parameters<typeof page>[0][]) => assembleSubjectAccess({
      tenantId: 't', scopeId: 's', subjectId: who, jurisdiction: 'global', vertical: { slug: null, versionId: null }, generatedAt: at,
      reference: 'DSAR-9', salt: 'salt', pages: pages.map((p) => page(p)),
    });
    const said = { undeclaredTables: [{ module: '@app/todo', tables: ['rows'], more: 2 }], kept: [kept, inCopy] };
    const whole = await of([{ ...said, nextCursor: 'e:x' }, said]);
    for (const at of [whole.receipt, whole.package.unreached]) {
      expect(at).toMatchObject(said);
      expect(at).not.toHaveProperty('undeclaredTablesPartly');
    }
    const html = renderSubjectAccessHtml(whole.package);
    expect(html).toContain('rows and 2 more in @app/todo, which does not say whether they hold people');
    expect(html).toContain('also after an erasure: The law asks for &lt;it&gt;.');
    expect(html).toContain('Some of what this copy holds of shift in @app/todo stays after an erasure: Pay is worked out from it.');
    expect(html).not.toMatch(/shift in @app\/todo, which is not in this copy/);
    expect(html).not.toContain('could not be named');
    // Two versions: one read the entity and one could not, and each has its own reason.
    for (const order of [[true, false], [false, true]]) {
      const mixed = await of(order.map((read) => ({ kept: [{ ...inCopy, read, reason: `As version ${read} says.` }] })));
      expect(mixed.receipt.kept?.map((e) => [e.read, e.reason]).sort()).toEqual([[true, 'As version false says.'], [true, 'As version true says.']]);
      expect(renderSubjectAccessHtml(mixed.package)).not.toContain('which is not in this copy');
    }
    const partly = await of([said, {}]);
    expect(partly.receipt).toMatchObject({ ...said, undeclaredTablesPartly: true });
    expect(renderSubjectAccessHtml(partly.package)).toContain('could not be named');
  });

  it("carries the subject's runs with their end event masked as an event is, counted, and on the page", async () => {
    const run = {
      via: 'subject', id: 'run-1', module: '@app/billing', job: 'send-invoices', instance: 'monthly', status: 'done', startedAt: at, endedAt: at,
      result: { sent: 3 }, lastError: 'one address bounced', erased: false, review: 'run-output', notShown: ['start-input', 'steps'],
      // Another person as the end event's actor: masked there as in any event.
      ended: { ...fileAdded('run-1', colleague, null), type: 'job.run-ended', entity: { entityType: 'job-run', entityId: 'run-1' }, payload: { runId: 'run-1' } },
    };
    const erased = {
      via: 'subject', id: 'run-2', module: '@app/billing', job: 'send-invoices', instance: 'monthly', status: 'done', startedAt: at, endedAt: at,
      lastError: null, erased: true, review: 'run-output',
      ended: { ...fileAdded('run-2', colleague, null), type: 'job.run-ended', entity: { entityType: 'job-run', entityId: 'run-2' }, payload: { runId: 'run-2', result: { sent: 2 } } },
    };
    const started = { via: 'started', id: 'run-3', module: '@app/docs', job: 'rename', status: 'running', startedAt: at, endedAt: null };
    const { package: pkg, receipt } = await assembleSubjectAccess({
      tenantId: 't', scopeId: 's', subjectId: who, jurisdiction: 'global', vertical: { slug: null, versionId: null }, generatedAt: at,
      reference: 'DSAR-2', salt: 'salt', pages: [page({ runs: [run, erased, started] as never })],
    });
    expect(pkg.runs).toEqual([
      expect.objectContaining({ id: 'run-1', review: 'run-output', result: { sent: 3 }, ended: expect.objectContaining({ type: 'job.run-ended', actor: { kind: 'person', ref: expect.any(String) } }) }),
      expect.objectContaining({ id: 'run-2', erased: true, review: 'run-output' }),
      started,
    ]);
    expect(JSON.stringify(pkg)).not.toContain(colleague);
    expect(receipt.runs).toBe(3);
    expect(pkg.handling).toBe(SUBJECT_ACCESS_HANDLING);
    const html = renderSubjectAccessHtml(pkg);
    expect(html).toContain(`<strong>Handling.</strong> ${SUBJECT_ACCESS_HANDLING}`);
    expect(html).toContain('<h2>Runs about you</h2>');
    expect(html).toContain('@app/billing / send-invoices');
    // The result and the error, both; the mark in words; what is held and not shown.
    expect(html).toContain('{&quot;sent&quot;:3}</td><td>one address bounced</td>');
    expect(html).toContain('<strong>review</strong> (run-output)');
    expect(html).toContain('what it was started with; what its steps returned or why one failed');
    expect(html).toContain("This run's row is erased; its end event is still held: ");
    expect(html).toContain('you started it; it is about someone or something else');
  });

  it('carries the stored requests as the read decided them, counted, each said in words on the page', async () => {
    const base = { kind: 'send-email', status: 'done', attempts: 1, requestedAt: at, settledAt: at, lastError: null } as const;
    const requests = [
      {
        ...base, id: 'r1', content: 'shown', to: 'eve@example.test', from: 'shop@example.test', fromName: 'The Shop', subject: 'Your order',
        text: 'See [link withheld]', notShown: ['html', 'attachments', 'about'], review: 'message',
      },
      { ...base, id: 'r2', content: 'withheld', to: 'eve@example.test', review: 'message' },
      { ...base, id: 'r3', content: 'cleared', to: 'eve@example.test', review: 'message' },
      { ...base, id: 'r4', content: 'erased' },
      { ...base, id: 'r5', content: 'html-only', to: 'eve@example.test', review: 'message' },
      { ...base, id: 'r6', content: 'unreadable' },
      {
        ...base, id: 'r7', kind: 'connect-link-send', content: 'shown', to: 'eve@example.test', subject: 'Connect', text: 'Approve.', linkNotStored: true,
        notShown: ['return-address', 'subject-ref'], review: 'message',
      },
    ];
    const { package: pkg, receipt } = await assembleSubjectAccess({
      tenantId: 't', scopeId: 's', subjectId: who, jurisdiction: 'global', vertical: { slug: null, versionId: null }, generatedAt: at,
      reference: 'DSAR-4', salt: 'salt', pages: [page({ requests: requests as never })],
    });
    expect(pkg.requests).toEqual(requests);
    expect(receipt.requests).toBe(7);
    expect(pkg.unreached.limits).toContain('requests-without-subject');
    const html = renderSubjectAccessHtml(pkg);
    for (const words of [
      'See [link withheld]',
      'The message is withheld: its sender marked it as carrying a link or code',
      'The message was cleared when the request settled.',
      'Erased.',
      'An HTML message is held and not shown here.',
      'Held, not readable here.',
      'The link this mail carried is not stored and is not in this copy.',
      // The sender, and what is held and not shown, as the JSON says them.
      'The Shop &lt;shop@example.test&gt;',
      'the HTML version of the message; the files it sends; the record it is about',
      'where the provider sends you back; the app&#39;s reference for the connection',
    ]) {
      expect(html).toContain(words);
    }
    // Every marked entry is marked on the page, and the handling note stands above the section.
    expect(html.match(/<strong>review<\/strong> \(message\)/g)).toHaveLength(5);
    expect(html.indexOf(SUBJECT_ACCESS_HANDLING)).toBeLessThan(html.indexOf('<h2>Stored requests about you</h2>'));
  });
});

describe('the subject access package when the walks reach their limit (D-74)', () => {
  /**
   * A scope on a host reading two rows a walk page, with a request whose limits the test sets: the
   * person has one event of their own, and the test plants file events in the outbox. `pair` is an
   * entity with a key of two columns, of which the person holds a row.
   */
  const accessWorld = async (limits: { maxPages?: number; walkPages?: number }) => {
    const dir = mkdtempSync(join(tmpdir(), 'cp-access-walks-'));
    const host = new SqliteScopeHost({ dir, subjectScanRows: 2 });
    const staff = platformActorId.parse(ulid());
    const colleague = principalId.parse(ulid());
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    const who = dataSubjectId.parse(ulid());
    const other = dataSubjectId.parse(ulid());
    host.registerModule({
      manifest: moduleManifest.parse({
        id: '@test/notes', version: '1.0.0', kernelContract: '^0.0.1', permissions: [],
        events: { emits: [{ type: 'notes.said', schemaVersion: 1 }], consumes: [] },
        migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' }, entitlementKey: 'notes',
        ...manifestEntities(defineEntities({
          pair: {
            table: 'nt_pairs',
            fields: z.object({ a: z.string(), b: z.string(), owner: z.string().nullable(), memo: z.string().nullable() }),
            primaryKey: ['a', 'b'],
            erasable: ['memo'],
            erasure: { subjects: ['owner'], mode: 'delete' as const },
          },
        }), {}),
      }),
      migrations: [{ version: '0001-init', sql: 'CREATE TABLE nt_pairs (a TEXT NOT NULL, b TEXT NOT NULL, owner TEXT, memo TEXT, PRIMARY KEY (a, b));' }],
      ...undeclaredOperations('a test fixture, built to drive the host rather than declared', {
        'notes/say': ((ctx, input: { subject: string }) => {
          ctx.emit({ type: 'notes.said', schemaVersion: 1, entity: { entityType: 'note', entityId: input.subject }, piiClass: 'direct',
            subjectId: dataSubjectId.parse(input.subject), payload: { said: 'their words' } });
        }) as OperationHandler<never, unknown>,
      }),
    });
    await host.admin.createTenant(staff, { id: t, slug: `walks-${t.toLowerCase()}`, name: 'Walks' });
    await host.admin.grantEntitlement(staff, t, 'notes');
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'notes' });
    await host.admin.activateScope(staff, t, s);
    await (await host.getScope(colleague, t, s)).invoke('notes/say', { subject: who });
    const db = (host as unknown as { runtime(t: unknown, s: unknown): { db: { prepare(q: string): { run(...a: unknown[]): unknown } } } }).runtime(t, s).db;
    const insert = db.prepare(`INSERT INTO _substrat_outbox (id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class, subject_id, payload)
      VALUES (?, 'attachment.added', 1, ?, ?, ?, '{"system":"kernel"}', 'file', ?, 'direct', ?, ?)`);
    /** A file `by` uploaded at second `i`, keyed to `keyedTo` (the uploader unless named). */
    const plant = (i: number, by: string, keyedTo = by) =>
      insert.run(ulid(), `2026-12-01T00:00:${String(i).padStart(2, '0')}.000Z`, t, s, `f${i}`, keyedTo, JSON.stringify({ attachment: { id: ulid(), filename: 'x.pdf', createdBy: by } }));
    const app = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), subjectAccess: limits });
    const request = async (subject: string) => {
      const res = await app.request(`/tenants/${t}/scopes/${s}/subjects/${subject}/access`, {
        method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' },
        body: JSON.stringify({ reference: 'DSAR-9', requesterVerified: true }),
      });
      return { status: res.status, answer: (await res.json()) as { package: SubjectAccessPackage; receipt: SubjectAccessReceipt; html: string } };
    };
    const close = async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    };
    return { db, plant, request, close, who, other };
  };

  it("returns the package with the person's own data and says in words what the walks did not search", async () => {
    const w = await accessWorld({ maxPages: 2, walkPages: 2 });
    try {
      // Ten files someone else uploaded: more than two walk pages of two rows each.
      for (let i = 0; i < 10; i++) w.plant(i, w.other);
      const { status, answer } = await w.request(w.who);
      expect(status).toBe(200);
      expect(answer.package.events.map((e) => e.payload)).toEqual([{ said: 'their words' }]);
      expect(answer.package.notSearched).toEqual([
        {
          source: 'named-files', reached: 'attachment.added', reachedAt: '2026-12-01T00:00:03.000Z',
          text: expect.stringContaining('attachment.added events recorded after 2026-12-01T00:00:03.000Z'),
        },
        // The walks after it, not begun.
        { source: 'runs', text: expect.stringContaining('were not searched for runs about you') },
        { source: 'requests', text: expect.stringContaining('were not searched for requests about you') },
      ]);
      expect(answer.receipt.notSearched).toEqual([
        { source: 'named-files', reached: 'attachment.added', reachedAt: '2026-12-01T00:00:03.000Z' },
        { source: 'runs' },
        { source: 'requests' },
      ]);
      expect(answer.html).toContain(answer.package.notSearched![0]!.text);
    } finally {
      await w.close();
    }
  });

  it('counts what the package carries in items, so many walk pages of one entry each are not a full package', async () => {
    // Two pages' worth of items at most, and six walk pages of two rows that each carry one file the
    // person uploaded to a record keyed to someone else.
    const w = await accessWorld({ maxPages: 2 });
    try {
      for (let i = 0; i < 6; i++) {
        w.plant(2 * i, w.other);
        w.plant(2 * i + 1, w.who, w.other);
      }
      const { status, answer } = await w.request(w.who);
      expect(status).toBe(200);
      expect(answer.package.fileEvents).toHaveLength(6);
      expect(answer.package.notSearched).toBeUndefined();
    } finally {
      await w.close();
    }
  });

  it("says the file events on the person's records of a type with no single-column key were not read", async () => {
    const w = await accessWorld({});
    try {
      w.db.prepare("INSERT INTO nt_pairs (a, b, owner, memo) VALUES ('x', 'y', ?, 'kept')").run(w.who);
      const { status, answer } = await w.request(w.who);
      expect(status).toBe(200);
      expect(answer.package.records.find((r) => r.entityType === 'pair')?.rows).toHaveLength(1);
      expect(answer.receipt.notSearched).toEqual([{ source: 'record-files', reached: 'pair', unkeyed: true }]);
      expect(answer.package.notSearched).toEqual([
        expect.objectContaining({ reached: 'pair', text: expect.stringContaining('File events on your records of type pair were not read') }),
      ]);
      expect(answer.html).toContain('File events on your records of type pair were not read');
      // Not said for a type the person holds no row of.
      expect((await w.request(w.other)).answer.receipt.notSearched).toBeUndefined();
    } finally {
      await w.close();
    }
  });

  it('says the next walk was not searched when the limit is reached as a walk ends exactly', async () => {
    // The record walk ended with the page's budget, and the cursor stands at the start of the named walk.
    const page = {
      events: [], records: [], unreachedEntities: [], hookEntities: [], fileEvents: [],
      scans: [{ source: 'record-files', rowsRead: 3, done: true }], nextCursor: 'b:0',
    } as unknown as SubjectReadPage;
    expect(notSearchedOf(page)).toEqual([{ source: 'named-files', reached: 'attachment.added' }, { source: 'runs' }, { source: 'requests' }]);
  });

  it('says where the walk over the runs stopped', async () => {
    const page = {
      events: [], records: [], unreachedEntities: [], hookEntities: [], runs: [],
      scans: [{ source: 'runs', rowsRead: 2, done: false, reachedAt: '2026-12-01T00:00:05.000Z' }], nextCursor: 'c:9',
    } as unknown as SubjectReadPage;
    const notSearched = notSearchedOf(page);
    expect(notSearched).toEqual([{ source: 'runs', reachedAt: '2026-12-01T00:00:05.000Z' }, { source: 'requests' }]);
    const { package: pkg } = await assembleSubjectAccess({
      tenantId: 't', scopeId: 's', subjectId: 'who', jurisdiction: 'global', vertical: { slug: null, versionId: null },
      generatedAt: '2026-12-01T00:00:00.000Z', reference: 'DSAR-3', salt: 'salt', pages: [page], notSearched,
    });
    expect(pkg.notSearched?.[0]?.text).toContain('started after 2026-12-01T00:00:05.000Z were not searched for runs about you');
  });
});
