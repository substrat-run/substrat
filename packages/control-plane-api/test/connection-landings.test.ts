import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import {
  assertAllowed,
  CONNECTOR_SWEEP_SCOPES_INACTIVE,
  NO_BINDING,
  runPlatformSweep,
  ulid,
  undeclaredOperations,
  webCryptoSecretBox,
  type ConnectionBinder,
  type ConnectorSweeper,
  type FetchLike,
  type ModuleRegistration,
  type OperationHandler,
  type PlatformSweepOptions,
  type ScopeHost,
} from '@substrat-run/kernel';
import {
  connectionId,
  moduleManifest,
  permissionKey,
  platformActorId,
  scopeId,
  tenantId,
  type ConnectionId,
  type ScopeId,
  type SweepRunInput,
} from '@substrat-run/contracts';
import {
  FortnoxMock,
  bindFortnoxScope,
  listFortnoxBindings,
  sweepFortnoxLedger,
  type FortnoxLedgerPage,
  type FortnoxSupplierInvoicePage,
} from '@substrat-run/connector-fortnox';
import {
  PlanimaMock,
  bindPlanimaScope,
  listPlanimaBindings,
  planimaCallConfig,
  planimaConnectionBindings,
  runPlanimaCall,
  type PlanimaConnectionSweepResult,
  type PlanimaPlanPage,
} from '@substrat-run/connector-planima';
import { connectionBindingOptions } from '../src/index.js';
import { connectionBindingDoor, firstPartyConnectionDoor, sweepFirstPartyConnection } from '../src/first-party-connections.js';

/** Planima's sweep as the control plane composes it (#3377): a `sweep-connection` call answered by the connector, landed by the platform. */
async function planimaSweep(
  host: ScopeHost,
  id: string,
  fetch: FetchLike,
  options: { apiBase?: string; now?: () => number; sleep?: (ms: number) => Promise<void> },
  inactiveScopes?: ReadonlySet<string>,
) {
  const { apiBase, ...clocks } = options;
  const swept = await sweepFirstPartyConnection<PlanimaConnectionSweepResult>(host, id, 'planima', { fetch }, {
    bindings: planimaConnectionBindings,
    inactiveScopes,
    config: planimaCallConfig({ apiBase }),
    serve: async (request, io) => {
      // The test's clocks ride beside the call, as they do for the connector's own suite; the host is in the call.
      const answer = await runPlanimaCall(request, { ...io, clocks });
      if (answer.status !== 200) throw new Error(answer.body.error);
      return answer.body;
    },
  });
  return { found: swept.found, failed: [...swept.results.flatMap((r) => r.report.failed), ...swept.failed] };
}
import { heldVersion } from './held-manifest.js';

/**
 * #2316: a vertical that DECLARES its connection landings gets them, with nobody running
 * `substrat connection bind` and no relay granting the key.
 *
 * The world is the one the issue describes: connections created the way the dashboard's door and a
 * connect link create them (the provider's registered grants, which are `[]` for both), so nothing
 * holds the vertical's landing key and nothing is bound. One connector pass must then grant the
 * declared key, bind every connection of the provider, and land pages through the declared
 * operation, each connector against its own mock. The binders are built the way the control plane's
 * `connectionBindersFor` builds them: the connector's own bind and list, and the same options schema
 * the staff binding door validates with.
 */
describe('declared connection landings (#2316)', () => {
  const LEDGER_RECORD = permissionKey.parse('ledger:record');
  const PLAN_RECORD = permissionKey.parse('plan:record');
  const SLUG = 'acme-crm';
  const NOW = Date.parse('2026-06-15T12:00:00.000Z');

  let dir: string;
  let host: SqliteScopeHost;
  let fortnox: FortnoxMock;
  let planima: PlanimaMock;
  let staff = platformActorId.parse(ulid());
  let t = tenantId.parse(ulid());
  let s: ScopeId;
  let ledgerPages: FortnoxLedgerPage[];
  let invoicePages: FortnoxSupplierInvoicePage[];
  let planPages: PlanimaPlanPage[];
  let runs: SweepRunInput[];

  /** The vertical: two landing operations, each checking the key its declaration names. */
  const crm: ModuleRegistration = {
    manifest: moduleManifest.parse({
      id: '@acme/crm',
      version: '1.0.0',
      kernelContract: '^0.0.1',
      permissions: [
        { key: 'ledger:record', description: 'land a period of the ledger' },
        { key: 'plan:record', description: 'land a maintenance plan' },
      ],
      events: { emits: [], consumes: [] },
      migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
      attachmentTargets: [],
      entitlementKey: 'crm',
    }),
    ...undeclaredOperations('a test fixture standing in for the landing operations', {
      'ledger/record-period': (async (ctx, input: FortnoxLedgerPage) => {
        assertAllowed(await ctx.check(LEDGER_RECORD));
        ledgerPages.push(input);
        return { ok: true };
      }) as OperationHandler<never, unknown>,
      'invoices/record': (async (ctx, input: FortnoxSupplierInvoicePage) => {
        assertAllowed(await ctx.check(LEDGER_RECORD));
        invoicePages.push(input);
        return { ok: true };
      }) as OperationHandler<never, unknown>,
      'maintenance/record-plan': (async (ctx, input: PlanimaPlanPage) => {
        assertAllowed(await ctx.check(PLAN_RECORD));
        planPages.push(input);
        return { ok: true };
      }) as OperationHandler<never, unknown>,
    }),
  };

  /** What `substrat push` stores: the registry `buildPermissionRegistry` would derive from the modules. */
  const manifestDeclaring = (connections: unknown[] | undefined) =>
    JSON.stringify({
      registry: {
        permissions: [
          { key: 'ledger:record', description: 'land a period of the ledger', declaredBy: ['@acme/crm'] },
          { key: 'plan:record', description: 'land a maintenance plan', declaredBy: ['@acme/crm'] },
        ],
        roles: [],
        entityGrants: [],
        ...(connections ? { connections } : {}),
      },
    });
  const DECLARED = [
    { provider: 'fortnox', operation: 'ledger/record-period', permission: 'ledger:record', declaredBy: ['@acme/crm'] },
    {
      provider: 'planima',
      operation: 'maintenance/record-plan',
      permission: 'plan:record',
      options: { organizationId: null, horizonYears: 50 },
      declaredBy: ['@acme/crm'],
    },
  ];

  const publish = async (manifestJson: string): Promise<string> => {
    const id = ulid();
    await host.admin.publishVersion(
      staff,
      await heldVersion({
        id,
        verticalSlug: SLUG,
        version: `1.0.${id.toLowerCase()}`,
        manifestDigest: `m-${id}`,
        permissionDigest: 'p',
        migrationDigest: 'g',
        deploymentRef: null,
        manifestJson,
      }),
    );
    await host.admin.admitVersion(staff, id);
    return id;
  };

  /** A connection as the dashboard's door or a connect link leaves it: the provider's grants, `[]`. */
  const connect = async (provider: 'fortnox' | 'planima', externalAccountRef?: string): Promise<ConnectionId> => {
    const id = connectionId.parse(ulid());
    await host.admin.createConnection(staff, {
      id,
      tenantId: t,
      vertical: SLUG,
      provider,
      label: `${provider} ${externalAccountRef ?? ''}`.trim(),
      ...(externalAccountRef ? { externalAccountRef } : {}),
      scopes: [],
      // The mock serves one company, so both Fortnox connections read the same books.
      secret: provider === 'fortnox' ? { clientId: 'client-id', clientSecret: 'client-secret', tenantId: '123456' } : { token: 'planima-test-token' },
    });
    return id;
  };

  /** Every provider request a sweep made. */
  let requests: string[];
  const fetch: FetchLike = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;
    requests.push(url);
    return url.startsWith(planima.apiBase) ? planima.fetch(input, init) : fortnox.fetch(input, init);
  };
  const fortnoxSweeper: ConnectorSweeper = (h, id, o) =>
    sweepFortnoxLedger(firstPartyConnectionDoor(h, id, 'fortnox', { fetch: o.fetch }), { apiBase: fortnox.apiBase, oauthBase: fortnox.oauthBase, now: () => NOW });
  /**
   * A connector that leaves its invoice bindings unpolled and says so — the answer the platform
   * records as `unsupported`. Fortnox polled no invoices before #2422; no connector answers this
   * today, but the platform still reads it, so these tests hold that reading.
   */
  const answeringUnsupported = (failed: { scopeId: string; error: string; said?: string }[] = []): ConnectorSweeper => async (h, id) => {
    const bindings = await listFortnoxBindings(connectionBindingDoor(h, id).state);
    return {
      found: bindings.length,
      failed,
      unsupported: bindings.filter((b) => b.kind === 'supplier-invoice').map((b) => ({ scopeId: b.scopeId, reason: 'invoice polling awaits an upgrade' })),
    };
  };
  const sweepers: Record<string, ConnectorSweeper> = {
    fortnox: fortnoxSweeper,
    planima: (h, id, o) => planimaSweep(h, id, o.fetch, { apiBase: planima.apiBase, now: () => NOW, sleep: async () => {} }, o.inactiveScopes),
  };
  /** `connectionBindersFor`, over this test's host. */
  const binders: Record<string, ConnectionBinder> = {
    fortnox: {
      list: (h, row) => listFortnoxBindings(connectionBindingDoor(h, row.id).state),
      bind: (h, row, target) =>
        bindFortnoxScope(connectionBindingDoor(h, row.id), { ...(target as Parameters<typeof bindFortnoxScope>[1]), connectionId: row.id, externalAccountRef: row.externalAccountRef }),
      bindBeforeGrant: (h, row, target) =>
        bindFortnoxScope(connectionBindingDoor(h, row.id), { ...(target as Parameters<typeof bindFortnoxScope>[1]), connectionId: row.id, externalAccountRef: row.externalAccountRef, grantPreflighted: true }),
      options: (raw, current) => {
        const parsed = connectionBindingOptions('fortnox').parse(raw ?? {});
        const oldKind = (current as { kind?: string } | undefined)?.kind ?? 'ledger';
        const newKind = parsed.kind ?? 'ledger';
        if (current && oldKind !== newKind) throw new Error(`one Fortnox landing kind per scope; use a separate scope for the other kind (${oldKind} to ${newKind})`);
        return { kind: parsed.kind, form: parsed.form, years: parsed.years, firstPass: parsed.firstPass, writeback: parsed.writeback };
      },
      stale: (binding, row) => ((binding as { externalAccountRef?: string | null }).externalAccountRef ?? null) !== row.externalAccountRef,
    },
    planima: {
      list: (h, row) => listPlanimaBindings(connectionBindingDoor(h, row.id).state),
      bind: (h, row, target) => bindPlanimaScope(connectionBindingDoor(h, row.id), target as Parameters<typeof bindPlanimaScope>[1]),
      bindBeforeGrant: (h, row, target) => bindPlanimaScope(connectionBindingDoor(h, row.id), { ...(target as Parameters<typeof bindPlanimaScope>[1]), grantPreflighted: true }),
      options: (raw, current) => {
        const schema = connectionBindingOptions('planima');
        return schema.parse({ ...(current ? schema.strip().parse(current) : {}), ...(raw ?? {}) });
      },
    },
  };
  const pass = (sweepEveryMinutes?: Record<string, number>, recordFailure?: PlatformSweepOptions['recordFailure'], extra?: Partial<PlatformSweepOptions>) =>
    runPlatformSweep(host, {
      actor: staff,
      fetch,
      sweepers,
      ...(sweepEveryMinutes ? { sweepEveryMinutes } : {}),
      drainRetries: false,
      recordSweepRun: (e) => void runs.push(e),
      ...(recordFailure ? { recordFailure } : {}),
      connectionLandings: { read: (slug, versionId) => host.versionConnectionLandings(slug, versionId), binders },
      ...extra,
    });
  /** The last sweep row each connection got, by id. */
  const lastRun = (id: ConnectionId) => runs.filter((r) => r.connectionId === id).at(-1);
  const audited = async (action: string) => (await host.admin.auditLog(staff, {})).filter((e) => e.action === action).length;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'connection-landings-'));
    fortnox = new FortnoxMock();
    fortnox.setSie(
      2,
      ['#FLAGGA 0', '#FORMAT PC8', '#SIETYP 4', '#FNAMN "Acme AB"', '#ORGNR 556677-8899', '#VALUTA SEK', '#RAR 0 20260101 20261231',
        '#KONTO 3010 "Hyresintäkter"', '#KONTO 1510 "Kundfordringar"', '#VER A 1 20260515 "Hyra"', '{', '#TRANS 3010 {} -500.00', '#TRANS 1510 {} 500.00', '}'].join('\n'),
    );
    planima = new PlanimaMock({
      organizations: [{ id: 1, name: 'Bostads AB Exempel' }],
      facilities: [{ id: 10, name: 'Kvarteret Önskan', organizationId: 1, address: null, zip_code: null, region: null, tags: [], residential_area: null, non_residential_area: null, year_of_construction: null, description: null }],
      buildings: [],
      components: [],
      actions: [],
    });
    staff = platformActorId.parse(ulid());
    t = tenantId.parse(ulid());
    s = scopeId.parse(ulid());
    ledgerPages = [];
    invoicePages = [];
    planPages = [];
    sweepers.fortnox = fortnoxSweeper;
    runs = [];
    requests = [];
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)), fetch });
    host.registerModule(crm);
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    await host.admin.grantEntitlement(staff, t, 'crm');
    await host.admin.registerVertical(staff, { slug: SLUG, name: 'Acme CRM', source: 'builtin' });
    await host.provisionScope(staff, { tenantId: t, scopeId: s, jurisdiction: 'eu', vertical: SLUG });
    await host.admin.activateScope(staff, t, s);
  });

  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** A pass whose sweep rows reach the real ledger, as the control plane writes them, with staff's failures. */
  const recordedPass = async (extra?: Partial<PlatformSweepOptions>) => {
    const before = runs.length;
    const filed: Parameters<NonNullable<PlatformSweepOptions['recordFailure']>>[0][] = [];
    await pass(undefined, (e) => void filed.push(e), extra);
    const rows = runs.slice(before);
    for (const row of rows) await host.admin.recordSweepRun(row);
    return { rows, filed };
  };

  it('leaves a connection whose landing scope is archived alone, says why once, and resumes on unarchive (#4141)', async () => {
    await host.admin.bindScopeVersion(staff, t, s, await publish(manifestDeclaring(DECLARED)));
    const id = await connect('planima');
    expect((await recordedPass()).rows).toEqual([expect.objectContaining({ connectionId: id, outcome: 'ok' })]);

    await host.admin.archiveScope(staff, t, s);
    requests = [];
    const first = await recordedPass();
    const second = await recordedPass();
    expect(requests).toEqual([]);
    expect([...first.filed, ...second.filed]).toEqual([]);
    expect(first.rows).toEqual([expect.objectContaining({ connectionId: id, outcome: 'skipped', error: CONNECTOR_SWEEP_SCOPES_INACTIVE })]);
    expect(second.rows).toEqual([]);

    await host.admin.unarchiveScope(staff, t, s);
    const resumed = await recordedPass();
    expect(resumed.rows).toEqual([expect.objectContaining({ connectionId: id, outcome: 'ok' })]);
    expect(requests).not.toEqual([]);
  });

  it('closes a sweep the pass died in between two archivings, so it is not reported for ever (#4141)', async () => {
    await host.admin.bindScopeVersion(staff, t, s, await publish(manifestDeclaring(DECLARED)));
    const id = await connect('planima');
    await recordedPass();
    await host.admin.archiveScope(staff, t, s);
    await recordedPass();
    // Restored, swept, the pass died in it (an attempt with no outcome), and archived again.
    await host.admin.recordSweepRun({ kind: 'connector-attempt', unit: id, outcome: 'started', tenantId: null, connectionId: id });

    const later = { recordSweepAttempt: async () => {}, clock: () => Date.now() + 86_400_000 };
    expect((await recordedPass(later)).rows).toEqual([expect.objectContaining({ outcome: 'skipped', error: CONNECTOR_SWEEP_SCOPES_INACTIVE })]);
    expect(await recordedPass(later)).toEqual({ rows: [], filed: [] });
  });

  it('polls the active landing scope of a connection and leaves its archived one out (#4141)', async () => {
    const version = await publish(manifestDeclaring(DECLARED));
    const other = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: other, jurisdiction: 'eu', vertical: SLUG });
    await host.admin.activateScope(staff, t, other);
    for (const scope of [s, other]) await host.admin.bindScopeVersion(staff, t, scope, version);
    const id = await connect('planima');
    // Both scopes are bound and neither is landed yet, so each still has a plan to take.
    const real = sweepers.planima!;
    sweepers.planima = async () => ({});
    await recordedPass();
    sweepers.planima = real;

    await host.admin.archiveScope(staff, t, other);
    const after = await recordedPass();
    expect(after.filed).toEqual([]);
    expect(after.rows).toEqual([expect.objectContaining({ connectionId: id, outcome: 'ok' })]);
    expect(planPages.length).toBeGreaterThan(0);

    // Restored, the other scope takes what it was left out of.
    await host.admin.unarchiveScope(staff, t, other);
    const landed = planPages.length;
    await recordedPass();
    expect(planPages.length).toBeGreaterThan(landed);
  });

  it('grants, binds and lands every connection of a declared provider in one pass', async () => {
    await host.admin.bindScopeVersion(staff, t, s, await publish(manifestDeclaring(DECLARED)));
    // Two Fortnox companies (one connection each, #1267) and one Planima account.
    const companyA = await connect('fortnox', '111111');
    const companyB = await connect('fortnox', '222222');
    const plan = await connect('planima');
    expect(await host.connectionGrantsInScope(t, s)).toEqual([]);

    const report = await pass();

    expect(report.errors).toEqual([]);
    expect(report.connectionLandings).toEqual({ granted: 3, bound: 3, failed: 0 });
    const held = await host.connectionGrantsInScope(t, s);
    expect(held.map((g) => `${g.connectionId} ${g.permission}`).sort()).toEqual(
      [`${companyA} ledger:record`, `${companyB} ledger:record`, `${plan} plan:record`].sort(),
    );
    expect((await listFortnoxBindings(connectionBindingDoor(host, companyA).state))[0]).toMatchObject({ scopeId: s, operation: 'ledger/record-period', permission: 'ledger:record' });
    expect((await listPlanimaBindings(connectionBindingDoor(host, plan).state))[0]).toMatchObject({
      scopeId: s,
      operation: 'maintenance/record-plan',
      permission: 'plan:record',
      organizationId: null,
      horizonYears: 50,
    });
    // Landed through the declared operations, as each connection.
    expect(ledgerPages.map((p) => p.connectionId).sort()).toEqual([companyA, companyB].sort());
    expect(planPages.length).toBeGreaterThan(0);
    expect(planPages.every((p) => p.connectionId === plan)).toBe(true);
    for (const id of [companyA, companyB, plan]) expect(lastRun(id)).toMatchObject({ outcome: 'ok' });
    expect(await audited('grantToConnection')).toBe(3);
    expect(await audited('bindConnectionScope')).toBe(3);
  });

  it('seats an invoice declaration and lands supplier invoices through it, never the ledger (#2422)', async () => {
    await host.admin.bindScopeVersion(staff, t, s, await publish(manifestDeclaring([
      { provider: 'fortnox', operation: 'invoices/record', permission: 'ledger:record',
        options: { kind: 'supplier-invoice' }, declaredBy: ['@acme/crm'] },
    ])));
    fortnox.setSupplierInvoice({
      modified: '2026-06-10 09:00',
      invoice: { GivenNumber: '1', SupplierNumber: '7', SupplierName: 'Hiss AB', InvoiceNumber: 'F-1', InvoiceDate: '2026-06-09',
        DueDate: '2026-07-09', Currency: 'SEK', Total: '1250', Booked: true, Cancelled: false, SupplierInvoiceRows: [] },
    });
    const id = await connect('fortnox', '111111');
    const report = await pass();

    expect(report.errors).toEqual([]);
    expect(report.connectionsSwept).toBe(1);
    expect(lastRun(id)).toMatchObject({ outcome: 'ok' });
    expect(invoicePages.map((p) => [p.connectionId, p.invoices.map((i) => i.givenNumber)])).toEqual([[id, ['1']]]);
    expect(ledgerPages).toEqual([]);
    expect(fortnox.calls.some((c) => c.includes('/sie/') || c.includes('/financialyears'))).toBe(false);
  });

  it('binds a declared first pass, and a changed one starts the landing over', async () => {
    const declaring = (firstPass: 'all' | number) => manifestDeclaring([
      { provider: 'fortnox', operation: 'invoices/record', permission: 'ledger:record',
        options: { kind: 'supplier-invoice', firstPass, writeback: { read: 'invoices/writeback', record: 'invoices/writeback-record' } }, declaredBy: ['@acme/crm'] },
    ]);
    await host.admin.bindScopeVersion(staff, t, s, await publish(declaring(30)));
    const id = await connect('fortnox', '111111');
    fortnox.setSupplierInvoice({
      modified: '2019-02-01 09:00',
      invoice: { GivenNumber: '1', SupplierNumber: '7', SupplierName: 'Hiss AB', InvoiceNumber: 'F-1', InvoiceDate: '2019-02-01', DueDate: '2019-03-01', Currency: 'SEK', Total: 1250, Booked: true, Cancelled: false, SupplierInvoiceRows: [] },
    });

    await pass();

    expect((await listFortnoxBindings(connectionBindingDoor(host, id).state))[0]).toMatchObject({ kind: 'supplier-invoice', firstPass: 30, writeback: { read: 'invoices/writeback', record: 'invoices/writeback-record' } });
    expect(invoicePages).toEqual([]);

    await host.admin.bindScopeVersion(staff, t, s, await publish(declaring('all')));
    await pass();

    expect((await listFortnoxBindings(connectionBindingDoor(host, id).state))[0]).toMatchObject({ firstPass: 'all' });
    expect(invoicePages.map((p) => p.invoices.map((i) => i.givenNumber))).toEqual([['1']]);
  });

  it('counts an invoice-only connection whose landing failed as swept, beside its failed row', async () => {
    await host.admin.bindScopeVersion(staff, t, s, await publish(manifestDeclaring([
      { provider: 'fortnox', operation: 'invoices/record', permission: 'ledger:record',
        options: { kind: 'supplier-invoice' }, declaredBy: ['@acme/crm'] },
    ])));
    const id = await connect('fortnox', '111111');
    vi.spyOn(host.admin, 'grantToConnection').mockRejectedValueOnce(new Error('injected grant failure'));

    const report = await pass();

    expect(report.connectionLandings).toMatchObject({ bound: 1, failed: 1 });
    expect(report.connectionsSkipped).toBe(0);
    expect(report.connectionsSwept).toBe(1);
    expect(lastRun(id)).toMatchObject({ outcome: 'failed' });
  });

  it.each([
    ['unchanged operation', 'invoices/record'],
    ['changed operation', 'ledger/record-period'],
  ])('refuses an omitted kind after an invoice binding with %s', async (_label, operation) => {
    const id = await connect('fortnox');
    const invoice = [{ provider: 'fortnox', operation: 'invoices/record', permission: 'ledger:record', options: { kind: 'supplier-invoice' }, declaredBy: ['@acme/crm'] }];
    await host.admin.bindScopeVersion(staff, t, s, await publish(manifestDeclaring(invoice)));
    await pass();
    const before = await host.connectionGrantsInScope(t, s);
    await host.admin.bindScopeVersion(staff, t, s, await publish(manifestDeclaring([
      { provider: 'fortnox', operation, permission: 'plan:record', declaredBy: ['@acme/crm'] },
    ])));

    const report = await pass();

    expect(report.connectionLandings).toMatchObject({ granted: 0, bound: 0, failed: 1 });
    expect(report.errors).toEqual([expect.objectContaining({ error: expect.stringContaining('one Fortnox landing kind per scope; use a separate scope for the other kind') })]);
    expect(await host.connectionGrantsInScope(t, s)).toEqual(before);
    expect((await listFortnoxBindings(connectionBindingDoor(host, id).state))[0]).toMatchObject({ kind: 'supplier-invoice', operation: 'invoices/record', permission: 'ledger:record' });
  });

  it('audits a staged binding whose grant fails, then converges on retry without a second audit', async () => {
    const id = await connect('fortnox');
    await host.admin.bindScopeVersion(staff, t, s, await publish(manifestDeclaring(DECLARED)));
    const grant = vi.spyOn(host.admin, 'grantToConnection').mockRejectedValueOnce(new Error('injected grant failure'));
    try {
      const interrupted = await pass();
      expect(interrupted.connectionLandings).toMatchObject({ granted: 0, bound: 1, failed: 1 });
      expect((await listFortnoxBindings(connectionBindingDoor(host, id).state))[0]).toMatchObject({ scopeId: s, operation: 'ledger/record-period' });
      expect(await host.connectionGrantsInScope(t, s)).toEqual([]);
    } finally {
      grant.mockRestore();
    }
    const retried = await pass();
    expect(retried.connectionLandings).toEqual({ granted: 1, bound: 0, failed: 0 });
    expect(await host.connectionGrantsInScope(t, s)).toEqual([expect.objectContaining({ connectionId: id, permission: 'ledger:record' })]);
    expect((await listFortnoxBindings(connectionBindingDoor(host, id).state))).toHaveLength(1);
    expect(await audited('bindConnectionScope')).toBe(1);
  });

  it('writes no grant when the binding write fails', async () => {
    const id = await connect('fortnox');
    await host.admin.bindScopeVersion(staff, t, s, await publish(manifestDeclaring(DECLARED)));
    const original = binders.fortnox!.bindBeforeGrant!;
    binders.fortnox!.bindBeforeGrant = async () => { throw new Error('injected bind failure'); };
    try {
      const report = await pass();
      expect(report.connectionLandings).toMatchObject({ granted: 0, bound: 0, failed: 1 });
      expect(await listFortnoxBindings(connectionBindingDoor(host, id).state)).toEqual([]);
      expect(await host.connectionGrantsInScope(t, s)).toEqual([]);
    } finally {
      binders.fortnox!.bindBeforeGrant = original;
    }
  });

  it('says on the ok row, and files no failure, that the current financial year is not open', async () => {
    sweepers.fortnox = (h, id, o) =>
      sweepFortnoxLedger(firstPartyConnectionDoor(h, id, 'fortnox', { fetch: o.fetch }), {
        apiBase: fortnox.apiBase, oauthBase: fortnox.oauthBase, now: () => Date.parse('2027-01-02T12:00:00.000Z'),
      });
    const id = await connect('fortnox');
    await host.admin.bindScopeVersion(staff, t, s, await publish(manifestDeclaring(DECLARED)));

    const report = await pass();

    expect(report.errors).toEqual([]);
    expect(lastRun(id)).toMatchObject({ outcome: 'ok', error: 'the current financial year is not open in Fortnox; 2026-01-01 to 2026-12-31 is read meanwhile' });
    expect(ledgerPages.map((p) => p.financialYear.from)).toEqual(['2026-01-01']);
  });

  it('does not record another unsupported sweep inside the cadence window', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-06-15T12:00:00.000Z'));
      sweepers.fortnox = answeringUnsupported();
      const id = await connect('fortnox');
      const invoice = [{ provider: 'fortnox', operation: 'invoices/record', permission: 'ledger:record', options: { kind: 'supplier-invoice' }, declaredBy: ['@acme/crm'] }];
      await host.admin.bindScopeVersion(staff, t, s, await publish(manifestDeclaring(invoice)));
      await pass({ fortnox: 120 });
      expect(lastRun(id)).toMatchObject({ outcome: 'unsupported' });
      await host.admin.recordSweepRun({ kind: 'connector', unit: id, outcome: 'unsupported', tenantId: t, vertical: SLUG, connectionId: id });
      const first = runs.length;
      vi.advanceTimersByTime(60 * 60_000);

      const skipped = await pass({ fortnox: 120 });

      expect(skipped.connectionsSkipped).toBe(1);
      expect(runs).toHaveLength(first);
      vi.advanceTimersByTime(61 * 60_000);
      await pass({ fortnox: 120 });
      expect(runs).toHaveLength(first + 1);
      expect(lastRun(id)).toMatchObject({ outcome: 'unsupported' });
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['ledger succeeds', 'ledger/record-period', 'ok'],
    ['ledger fails', 'ledger/missing', 'failed'],
  ])('keeps the invoice limitation visible when a mixed connection %s', async (_label, operation, outcome) => {
    const id = await connect('fortnox');
    const invoiceScope = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: invoiceScope, jurisdiction: 'eu', vertical: SLUG });
    await host.admin.activateScope(staff, t, invoiceScope);
    const ledger = [{ provider: 'fortnox', operation, permission: 'ledger:record', declaredBy: ['@acme/crm'] }];
    const invoice = [{ provider: 'fortnox', operation: 'invoices/record', permission: 'ledger:record', options: { kind: 'supplier-invoice' }, declaredBy: ['@acme/crm'] }];
    await host.admin.bindScopeVersion(staff, t, s, await publish(manifestDeclaring(ledger)));
    await host.admin.bindScopeVersion(staff, t, invoiceScope, await publish(manifestDeclaring(invoice)));
    sweepers.fortnox = answeringUnsupported(outcome === 'failed' ? [{ scopeId: s, error: `unknown operation ${operation}`, said: 'the ledger could not be read' }] : []);

    await pass();

    expect(lastRun(id)).toMatchObject({ outcome, error: expect.stringContaining('invoice polling awaits an upgrade') });
    // #3103: what the connector said about why rides on the tenant's row; its error stays staff's.
    if (outcome === 'failed') expect(lastRun(id)?.error).toMatch(/\n1 of 2 bindings did not land: the ledger could not be read \(reference \w{26}\)$/);
    expect((await listFortnoxBindings(connectionBindingDoor(host, id).state))).toEqual(expect.arrayContaining([
      expect.objectContaining({ scopeId: s, operation }),
      expect.objectContaining({ scopeId: invoiceScope, kind: 'supplier-invoice' }),
    ]));
    const rows = runs.length;
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(Date.now() + 1000));
      await host.admin.recordSweepRun({ kind: 'connector', unit: id, outcome: outcome as 'ok' | 'failed', tenantId: t, vertical: SLUG, connectionId: id });
      vi.advanceTimersByTime(60 * 60_000);
      await pass({ fortnox: 120 });
      expect(runs).toHaveLength(rows);
    } finally {
      vi.useRealTimers();
    }
  });

  it("lands beside a directory row in the tenant that does not read as a scope, which the pass names once", async () => {
    await host.admin.bindScopeVersion(staff, t, s, await publish(manifestDeclaring(DECLARED)));
    const unreadable = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: unreadable, jurisdiction: 'eu', vertical: SLUG });
    await host.admin.activateScope(staff, t, unreadable);
    (host as unknown as { directory: { exec(q: string): void } }).directory.exec(`UPDATE scopes SET vertical = '' WHERE scope_id = '${unreadable}'`);
    const plan = await connect('planima');

    const report = await pass();

    expect(report.connectionLandings).toEqual({ granted: 1, bound: 1, failed: 0 });
    expect(lastRun(plan)).toMatchObject({ outcome: 'ok' });
    expect(report.errors).toEqual([{ kind: 'scope-row', id: unreadable, error: expect.stringMatching(/\(vertical\)/), own: true }]);
  });

  it('writes nothing on a pass that finds everything in place, and keeps the sync cursor', async () => {
    await host.admin.bindScopeVersion(staff, t, s, await publish(manifestDeclaring(DECLARED)));
    const plan = await connect('planima');
    await pass();
    const cursor = (await listPlanimaBindings(connectionBindingDoor(host, plan).state))[0]!.lastSync;
    expect(cursor).toBeDefined();

    const again = await pass();

    expect(again.connectionLandings).toEqual({ granted: 0, bound: 0, failed: 0 });
    expect(await audited('grantToConnection')).toBe(1);
    expect(await audited('bindConnectionScope')).toBe(1);
    expect(await listPlanimaBindings(connectionBindingDoor(host, plan).state)).toHaveLength(1);
    // A re-bind would have reset it, and the next sync would re-land the whole plan.
    expect((await listPlanimaBindings(connectionBindingDoor(host, plan).state))[0]!.lastSync).toEqual(cursor);
  });

  it('re-binds when the declaration changes, and leaves an option it does not name alone', async () => {
    const plan = await connect('planima');
    await host.admin.bindScopeVersion(staff, t, s, await publish(manifestDeclaring(DECLARED)));
    await pass();
    await bindPlanimaScope(connectionBindingDoor(host, plan), {
      tenantId: t, scopeId: s, vertical: SLUG,
      operation: 'maintenance/record-plan', permission: 'plan:record',
      organizationId: 42, currency: 'EUR', window: { fromYear: 2026, toYear: 2030 }, horizonYears: 50,
    });
    const narrowed = DECLARED.map((l) => (l.provider === 'planima' ? { ...l, options: { horizonYears: 10 } } : l));
    await host.admin.bindScopeVersion(staff, t, s, await publish(manifestDeclaring(narrowed)));

    const report = await pass();

    expect(report.connectionLandings).toEqual({ granted: 0, bound: 1, failed: 0 });
    expect((await listPlanimaBindings(connectionBindingDoor(host, plan).state))[0]).toMatchObject({
      horizonYears: 10, organizationId: 42, currency: 'EUR', window: { fromYear: 2026, toYear: 2030 },
    });
    expect((await pass()).connectionLandings).toEqual({ granted: 0, bound: 0, failed: 0 });
  });

  it('repairs a changed landing while the provider poll waits for its interval', async () => {
    const plan = await connect('planima');
    await host.admin.bindScopeVersion(staff, t, s, await publish(manifestDeclaring(DECLARED)));
    await pass();
    await host.admin.recordSweepRun({ kind: 'connector', unit: plan, outcome: 'ok', tenantId: t, vertical: SLUG, connectionId: plan });
    const pages = planPages.length;
    const rows = runs.length;
    const changed = DECLARED.map((l) => l.provider === 'planima' ? { ...l, options: { horizonYears: 10 } } : l);
    await host.admin.bindScopeVersion(staff, t, s, await publish(manifestDeclaring(changed)));

    const report = await pass({ planima: 120 });

    expect(report.connectionLandings).toEqual({ granted: 0, bound: 1, failed: 0 });
    expect(report.connectionsSkipped).toBe(1);
    expect((await listPlanimaBindings(connectionBindingDoor(host, plan).state))[0]).toMatchObject({ horizonYears: 10 });
    expect(planPages).toHaveLength(pages);
    expect(runs).toHaveLength(rows);
  });

  it('records a failed landing while the provider poll waits for its interval', async () => {
    const plan = await connect('planima');
    await host.admin.bindScopeVersion(staff, t, s, await publish(manifestDeclaring(DECLARED)));
    await pass();
    await host.admin.recordSweepRun({ kind: 'connector', unit: plan, outcome: 'ok', tenantId: t, vertical: SLUG, connectionId: plan });
    const pages = planPages.length;
    const rows = runs.length;
    const refused = DECLARED.map((l) => l.provider === 'planima' ? { ...l, options: { horizonYear: 50 } } : l);
    await host.admin.bindScopeVersion(staff, t, s, await publish(manifestDeclaring(refused)));
    const filed: Parameters<NonNullable<PlatformSweepOptions['recordFailure']>>[0][] = [];

    const report = await pass({ planima: 120 }, (entry) => void filed.push(entry));

    expect(report.connectionLandings).toMatchObject({ failed: 1 });
    expect(report.connectionsSwept).toBe(0);
    expect(report.connectionsSkipped).toBe(1);
    expect(planPages).toHaveLength(pages);
    expect(runs).toHaveLength(rows + 1);
    expect(lastRun(plan)).toMatchObject({ outcome: 'failed', error: expect.stringMatching(/^1 declared landing could not be granted or bound \(reference \w{26}\)$/) });
    // #3235: filed for the scope it names: the tenant's row in the platform's words, the refusal staff's.
    expect(filed).toEqual([
      expect.objectContaining({
        tenantId: t,
        scopeId: s,
        message: expect.stringMatching(/^the planima connection's declared landing could not be granted or bound for this app \(reference \w{26}\)$/),
        detail: expect.stringContaining(`scope ${s}`),
      }),
    ]);
    expect(report.errors).toEqual([]);
  });

  // #3235: a scope that fails twice in one pass (its landing, then its poll) is one pair, so a
  // reader pairing rows by reference, operation and scope cannot mistake it for two.
  it('files a scope whose landing and poll both failed in one pass as one pair', async () => {
    const plan = await connect('planima');
    await host.admin.bindScopeVersion(staff, t, s, await publish(manifestDeclaring(DECLARED)));
    await pass();
    const refused = DECLARED.map((l) => l.provider === 'planima' ? { ...l, options: { horizonYear: 50 } } : l);
    await host.admin.bindScopeVersion(staff, t, s, await publish(manifestDeclaring(refused)));
    const filed: Parameters<NonNullable<PlatformSweepOptions['recordFailure']>>[0][] = [];
    const planima = sweepers.planima!;
    sweepers.planima = async () => ({ found: 1, failed: [{ scopeId: s, error: 'plan closed for the year' }] });
    try {
      await pass(undefined, (entry) => void filed.push(entry));
    } finally {
      sweepers.planima = planima;
    }

    const mine = filed.filter((e) => e.operation === 'sweep.connector:planima');
    expect(mine).toEqual([
      expect.objectContaining({
        tenantId: t,
        scopeId: s,
        message: expect.stringMatching(
          /^the planima connection's declared landing could not be granted or bound for this app; the planima sweep did not land in this app \(reference \w{26}\)$/,
        ),
        detail: expect.stringContaining('plan closed for the year'),
      }),
    ]);
    expect(lastRun(plan)).toMatchObject({ outcome: 'failed' });
  });

  it('re-writes a Fortnox binding that predates the company it reads, once', async () => {
    await host.admin.bindScopeVersion(staff, t, s, await publish(manifestDeclaring(DECLARED)));
    const company = await connect('fortnox', '111111');
    // A binding a person wrote before bindings recorded the company: it matches the declaration.
    await host.admin.grantToConnection(staff, { connectionId: company, permission: LEDGER_RECORD, node: { tenantId: t, scopeId: s }, grantedBy: staff });
    await bindFortnoxScope(connectionBindingDoor(host, company), { connectionId: company, tenantId: t, scopeId: s, vertical: SLUG, operation: 'ledger/record-period', permission: LEDGER_RECORD });

    expect((await pass()).connectionLandings).toEqual({ granted: 0, bound: 1, failed: 0 });
    expect((await listFortnoxBindings(connectionBindingDoor(host, company).state))[0]).toMatchObject({ externalAccountRef: '111111' });
    expect((await pass()).connectionLandings).toEqual({ granted: 0, bound: 0, failed: 0 });
  });

  it('stops at a revoked connection: no key is seated again and nothing is swept', async () => {
    await host.admin.bindScopeVersion(staff, t, s, await publish(manifestDeclaring(DECLARED)));
    const plan = await connect('planima');
    await pass();
    await host.admin.revokeConnection(staff, plan);
    runs = [];
    planPages = [];

    const report = await pass();

    expect(report.connectionLandings).toEqual({ granted: 0, bound: 0, failed: 0 });
    expect(await audited('grantToConnection')).toBe(1);
    expect(planPages).toEqual([]);
    expect(lastRun(plan)).toBeUndefined();
  });

  it('grants nothing from a version that declares nothing', async () => {
    await host.admin.bindScopeVersion(staff, t, s, await publish(manifestDeclaring(undefined)));
    const plan = await connect('planima');

    const report = await pass();

    expect(report.connectionLandings).toEqual({ granted: 0, bound: 0, failed: 0 });
    expect(await host.connectionGrantsInScope(t, s)).toEqual([]);
    // Nothing bound, so nothing polled — and the row says so instead of `ok`.
    expect(lastRun(plan)).toMatchObject({ outcome: 'skipped', error: NO_BINDING });
  });

  it('grants and binds nothing for an on-request landing, beside an every-install one it seats (#2732)', async () => {
    const onRequest = DECLARED.map((l) => (l.provider === 'planima' ? { ...l, bind: 'on-request' } : l));
    await host.admin.bindScopeVersion(staff, t, s, await publish(manifestDeclaring(onRequest)));
    const company = await connect('fortnox', '111111');
    const plan = await connect('planima');

    const report = await pass();

    expect(report.connectionLandings).toEqual({ granted: 1, bound: 1, failed: 0 });
    expect((await host.connectionGrantsInScope(t, s)).map((g) => g.connectionId)).toEqual([company]);
    expect(await listPlanimaBindings(connectionBindingDoor(host, plan).state)).toEqual([]);
    expect(lastRun(plan)).toMatchObject({ outcome: 'skipped', error: NO_BINDING });
  });

  it("never grants or binds a scope's own connection, beside a tenant-owned one it lands (#2732)", async () => {
    await host.admin.bindScopeVersion(staff, t, s, await publish(manifestDeclaring(DECLARED)));
    const company = await connect('fortnox', '111111');
    const own = connectionId.parse(ulid());
    await host.admin.createConnection(staff, {
      id: own, tenantId: t, vertical: SLUG, provider: 'planima', label: 'planima', scopes: [],
      secret: { token: 'planima-test-token' }, ownerScopeId: s,
    });

    const report = await pass();

    expect(report.connectionLandings).toEqual({ granted: 1, bound: 1, failed: 0 });
    expect((await host.connectionGrantsInScope(t, s)).map((g) => g.connectionId)).toEqual([company]);
    expect(await listPlanimaBindings(connectionBindingDoor(host, own).state)).toEqual([]);
  });

  it('reports a declaration the provider refuses on the connection, never binding with a guess', async () => {
    const typo = DECLARED.map((l) => (l.provider === 'planima' ? { ...l, options: { horizonYear: 50 } } : l));
    await host.admin.bindScopeVersion(staff, t, s, await publish(manifestDeclaring(typo)));
    const plan = await connect('planima');

    const report = await pass();

    expect(report.connectionLandings).toMatchObject({ bound: 0, failed: 1 });
    expect(await listPlanimaBindings(connectionBindingDoor(host, plan).state)).toEqual([]);
    expect(lastRun(plan)).toMatchObject({ outcome: 'failed', error: expect.stringMatching(/^1 declared landing could not be granted or bound \(reference \w{26}\)$/) });
    expect(report.errors).toEqual([expect.objectContaining({ kind: 'sweep', id: plan, error: expect.stringContaining(`scope ${s}`) })]);
  });

  it.each([
    ['is polled on every pass', undefined],
    ['is polled every two hours', { planima: 120 }],
  ])('waits out a binding that never lands where the provider %s, and lands it once a release fixes it', async (_name, everyMinutes) => {
    const typo = DECLARED.map((l) => (l.provider === 'planima' ? { ...l, options: { horizonYear: 50 } } : l));
    await host.admin.bindScopeVersion(staff, t, s, await publish(manifestDeclaring(typo)));
    const plan = await connect('planima');
    let now = Date.now();
    const filed: unknown[] = [];
    const tick = async () => {
      const report = await pass(everyMinutes, (entry) => void filed.push(entry), {
        clock: () => now,
        recordSweepRun: async (e) => {
          runs.push(e);
          await host.admin.recordSweepRun(e);
        },
        recordSweepAttempt: (e) => host.admin.recordSweepRun(e),
      });
      now += 15 * 60_000;
      return report;
    };

    await tick();
    await tick();
    expect(runs.map((r) => r.outcome)).toEqual(['failed', 'failed']);
    const waiting = await tick();
    expect(waiting).toMatchObject({ connectionsBackingOff: 1, connectionLandings: { failed: 0 }, errors: [] });
    expect(runs).toHaveLength(2);
    expect(filed).toHaveLength(2);

    await host.admin.bindScopeVersion(staff, t, s, await publish(manifestDeclaring(DECLARED)));
    const fixed = await tick();
    expect(fixed).toMatchObject({ connectionsBackingOff: 0, connectionLandings: { bound: 1, failed: 0 } });
    expect(await listPlanimaBindings(connectionBindingDoor(host, plan).state)).toHaveLength(1);
  });
});

/**
 * #2316 ask 3: a resolved sweep is not a landed one. Before, the pass recorded `ok` whenever the
 * sweeper returned, so "not bound", "bound but every page refused" and "landed" read the same.
 */
describe('connector sweep outcome (#2316)', () => {
  const PLAN_RECORD = permissionKey.parse('plan:record');
  let dir: string;
  let host: SqliteScopeHost;
  let planima: PlanimaMock;
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  let runs: SweepRunInput[];

  const refusing: ModuleRegistration = {
    manifest: moduleManifest.parse({
      id: '@acme/plan',
      version: '1.0.0',
      kernelContract: '^0.0.1',
      permissions: [{ key: 'plan:record', description: 'land a maintenance plan' }],
      events: { emits: [], consumes: [] },
      migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
      attachmentTargets: [],
      entitlementKey: 'plan',
    }),
    ...undeclaredOperations('a test fixture whose landing operation always refuses', {
      'maintenance/record-plan': (async (ctx) => {
        assertAllowed(await ctx.check(PLAN_RECORD));
        throw new Error('plan closed for the year');
      }) as OperationHandler<never, unknown>,
    }),
  };

  let filed: Promise<unknown>[];
  const sweep = async (planimaSweeper?: ConnectorSweeper) => {
    const report = await runPlatformSweep(host, {
      actor: staff,
      fetch: planima.fetch,
      sweepers: {
        planima: planimaSweeper ?? ((h, id, o) => planimaSweep(h, id, o.fetch, { apiBase: planima.apiBase, sleep: async () => {} })),
        // A dispatch connector whose answer has the same two names and means something else.
        scrive: async () => ({ found: 0, failed: [] }),
      },
      drainRetries: false,
      recordSweepRun: (e) => void runs.push(e),
      // The control plane's wiring: staff's row on the real ledger.
      recordFailure: (e) => void filed.push(host.admin.recordOpsFailure({ actor: staff, ...e })),
      // Planima binds; its answer is read. The version declares nothing, so nothing is granted here.
      connectionLandings: {
        read: async () => ({ kind: 'none' }),
        binders: { planima: { list: (h, row) => listPlanimaBindings(connectionBindingDoor(h, row.id).state), bind: async () => undefined } },
      },
    });
    await Promise.all(filed);
    return report;
  };
  /**
   * What the staff digest is handed for this pass (`sendFailureDigest`): the ledger since the pass
   * began, and the pass's own errors. Each line that names `text` counts.
   */
  const digestLinesNaming = async (since: string, report: { errors: { error: string }[] }, text: string) =>
    [...(await host.admin.listOpsFailures(staff, { since })).map((f) => f.message), ...report.errors.map((e) => e.error)].filter((l) => l.includes(text));
  const referenceOf = (row: SweepRunInput | undefined) => /\(reference (\w{26})\)$/.exec(row?.error ?? '')?.[1];
  const connect = async (): Promise<ConnectionId> => {
    const id = connectionId.parse(ulid());
    await host.admin.createConnection(staff, { id, tenantId: t, vertical: 'maintenance', provider: 'planima', label: 'Planima', scopes: [], secret: { token: 'planima-test-token' } });
    return id;
  };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'sweep-outcome-'));
    planima = new PlanimaMock({
      organizations: [{ id: 1, name: 'Bostads AB Exempel' }],
      facilities: [{ id: 10, name: 'Kvarteret Önskan', organizationId: 1, address: null, zip_code: null, region: null, tags: [], residential_area: null, non_residential_area: null, year_of_construction: null, description: null }],
      buildings: [],
      components: [],
      actions: [],
    });
    runs = [];
    filed = [];
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)), fetch: planima.fetch });
    host.registerModule(refusing);
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    await host.admin.grantEntitlement(staff, t, 'plan');
    await host.provisionScope(staff, { tenantId: t, scopeId: s, jurisdiction: 'eu', vertical: 'maintenance' });
    await host.admin.activateScope(staff, t, s);
  });
  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('records a dispatch connector by whether it resolved, not by its answer\'s field names', async () => {
    const id = connectionId.parse(ulid());
    await host.admin.createConnection(staff, { id, tenantId: t, vertical: 'maintenance', provider: 'scrive', label: 'Scrive', scopes: [], secret: { token: 'x' } });
    await sweep();
    expect(runs.filter((r) => r.connectionId === id)).toEqual([expect.objectContaining({ outcome: 'ok' })]);
  });

  it('records a connection with no binding as skipped, not ok', async () => {
    const id = await connect();
    const report = await sweep();
    expect(runs.filter((r) => r.connectionId === id)).toEqual([expect.objectContaining({ outcome: 'skipped', error: NO_BINDING })]);
    expect(report.errors).toEqual([]);
  });

  it("records a binding whose every page is refused as failed, with the refusal on staff's row alone and the scope's row in the platform's words", async () => {
    const id = await connect();
    await host.admin.grantToConnection(staff, { connectionId: id, permission: PLAN_RECORD, node: { tenantId: t, scopeId: s }, grantedBy: staff });
    await bindPlanimaScope(connectionBindingDoor(host, id), { tenantId: t, scopeId: s, vertical: 'maintenance', operation: 'maintenance/record-plan', permission: PLAN_RECORD });
    const since = new Date().toISOString();

    const report = await sweep();

    // The tenant's row counts what did not land, under the platform's reference, in its own words.
    const row = runs.find((r) => r.connectionId === id);
    expect(row).toMatchObject({ outcome: 'failed', error: expect.stringMatching(/^1 of 1 binding did not land \(reference \w{26}\)$/) });
    // The refusal is staff's: a row with no tenant, under that reference, naming the scope.
    expect(await host.admin.listOpsFailures(staff, { reference: referenceOf(row)! })).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ tenantId: null, operation: 'sweep.connector:planima', message: expect.stringMatching(new RegExp(`^connection ${id} of tenant ${t}: scope ${s}: .*plan closed for the year`)) }),
      ]),
    );
    // #3235: the tenant's row carries the scope, so the app's Failures view and fleet health count
    // it, and says only what became of the binding, never the provider's words.
    const tenantRows = await host.admin.listOpsFailures(staff, { tenantId: t });
    expect(tenantRows).toEqual([
      expect.objectContaining({ scopeId: s, vertical: 'maintenance', reference: referenceOf(row), message: `the planima sweep did not land in this app (reference ${referenceOf(row)})` }),
    ]);
    expect(await host.admin.listOpsFailures(staff, { tenantId: t, scopeId: s })).toHaveLength(1);
    // The digest is handed it once: from the ledger, not again from the pass's errors.
    expect(await digestLinesNaming(since, report, 'plan closed for the year')).toHaveLength(1);
  });

  it("records a sweep that throws as failed, with the throw on staff's row alone", async () => {
    const id = await connect();
    const since = new Date().toISOString();

    const report = await sweep(async () => {
      throw new Error('Planima GET /facilities failed: upstream body 7f3a');
    });

    const row = runs.find((r) => r.connectionId === id);
    expect(row).toMatchObject({ outcome: 'failed', error: expect.stringMatching(/^the sweep did not complete \(reference \w{26}\)$/) });
    expect(await host.admin.listOpsFailures(staff, { reference: referenceOf(row)! })).toEqual([
      expect.objectContaining({ tenantId: null, message: `connection ${id} of tenant ${t}: Planima GET /facilities failed: upstream body 7f3a` }),
    ]);
    expect(await digestLinesNaming(since, report, 'upstream body 7f3a')).toHaveLength(1);
  });
});
