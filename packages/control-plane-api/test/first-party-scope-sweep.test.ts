import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { assertAllowed, credentialBoundFetch, ulid, undeclaredOperations, webCryptoSecretBox, type ModuleRegistration, type OperationHandler } from '@substrat-run/kernel';
import { connectionId, moduleManifest, permissionKey, platformActorId, scopeId, tenantId, type ConnectorScriptCallRequest } from '@substrat-run/contracts';
import { FortnoxMock, bindFortnoxScope, fortnoxCallConfig, fortnoxBoundScopes, fortnoxCredentialHosts, fortnoxScopeBinding, runFortnoxCall, type FortnoxLedgerPage } from '@substrat-run/connector-fortnox';
import { connectionBindingDoor, firstPartyConnectionDoor, sweepFirstPartyScope, sweepFirstPartyScopes } from '../src/first-party-connections.js';
import type { CredentialGuard } from '../src/keyed-connector-calls.js';

/**
 * One scope's sweep of a first-party connection as one contract `sweep` call (#3377), driven with the
 * Fortnox connector as the control plane composes its poll on request: the scope's binding read, the
 * connection opened where it says, and the deployment's configuration carried IN the call. The
 * credential guard holds every request to the hosts the connector declares for its credential, so a
 * configuration that did not reach the connector sends the credential to the real hosts and is refused.
 */
describe('a first-party scope sweep over the contract (#3377)', () => {
  const LEDGER_RECORD = permissionKey.parse('ledger:record');
  const OPERATION = 'ledger/record-period';
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const id = connectionId.parse(ulid());
  let dir: string;
  let host: SqliteScopeHost;
  let fortnox: FortnoxMock;
  let landed: FortnoxLedgerPage[];

  const ledger: ModuleRegistration = {
    manifest: moduleManifest.parse({
      id: '@test/ledger',
      version: '1.0.0',
      kernelContract: '^0.0.1',
      permissions: [{ key: 'ledger:record', description: 'land external bookkeeping' }],
      events: { emits: [], consumes: [] },
      migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
      attachmentTargets: [],
      entitlementKey: 'ledger',
    }),
    ...undeclaredOperations('a test fixture, built to drive the host rather than declared', {
      [OPERATION]: (async (ctx, input: FortnoxLedgerPage) => {
        assertAllowed(await ctx.check(LEDGER_RECORD));
        landed.push(input);
        return { ok: true };
      }) as OperationHandler<never, unknown>,
    }),
  };

  const guard = (): CredentialGuard => (fetch, at) =>
    credentialBoundFetch(fetch, { provider: 'fortnox', secret: at.secret as Record<string, string>, bindings: fortnoxCredentialHosts({ oauthBase: fortnox.oauthBase }) as never });

  /** The control plane's composition, with the requests the connector was sent kept. */
  const poll = (scope: string, serve = (request: ConnectorScriptCallRequest, io: Parameters<typeof runFortnoxCall>[1]) => runFortnoxCall(request, io)) =>
    sweepFirstPartyScope(host, id, 'fortnox', scope, { fetch: fortnox.fetch, guard: guard() }, {
      binding: (state) => fortnoxScopeBinding(id, state, scope),
      config: fortnoxCallConfig({ apiBase: fortnox.apiBase, oauthBase: fortnox.oauthBase }),
      serve,
    });

  beforeEach(async () => {
    // The ledger poll's default period is the calendar year of the wall clock, and the fixture's books are the 2026 year:
    // the wall clock reads a day inside it, so the case does not depend on today's date.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-06-01T12:00:00.000Z'));
    dir = mkdtempSync(join(tmpdir(), 'scope-sweep-'));
    fortnox = new FortnoxMock();
    fortnox.setSie(
      2,
      ['#FLAGGA 0', '#FORMAT PC8', '#SIETYP 4', '#FNAMN "Acme AB"', '#ORGNR 556677-8899', '#VALUTA SEK', '#RAR 0 20260101 20261231',
        '#KONTO 3010 "Hyresintäkter"', '#KONTO 1510 "Kundfordringar"', '#VER A 1 20260515 "Hyra"', '{', '#TRANS 3010 {} -500.00', '#TRANS 1510 {} 500.00', '}'].join('\n'),
    );
    landed = [];
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)), fetch: fortnox.fetch });
    host.registerModule(ledger);
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    await host.admin.grantEntitlement(staff, t, 'ledger');
    await host.provisionScope(staff, { tenantId: t, scopeId: s, jurisdiction: 'eu', vertical: 'forecast' });
    await host.admin.activateScope(staff, t, s);
    await host.admin.createConnection(staff, {
      id,
      tenantId: t,
      vertical: 'forecast',
      provider: 'fortnox',
      label: 'Acme Fortnox',
      scopes: [],
      secret: { clientId: 'client-id', clientSecret: 'client-secret', tenantId: '123456' },
    });
    await host.admin.grantToConnection(staff, { connectionId: id, permission: LEDGER_RECORD, node: { tenantId: t, scopeId: s }, grantedBy: staff });
    await bindFortnoxScope(connectionBindingDoor(host, id), { connectionId: id, tenantId: t, scopeId: s, vertical: 'forecast', operation: OPERATION, permission: LEDGER_RECORD });
  });
  afterEach(async () => {
    vi.useRealTimers();
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('polls the bound scope in one sweep call that carries the configuration, and lands through the binding', async () => {
    const sent: ConnectorScriptCallRequest[] = [];

    const swept = await poll(s, (request, io) => {
      sent.push(request);
      return runFortnoxCall(request, io);
    });

    expect(swept).toMatchObject({ outcome: 'answered', response: { ok: true, result: { more: false, poll: { outcome: 'landed', pending: false, errors: [] } } } });
    expect(landed).toHaveLength(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      role: 'sweep',
      connection: { id, tenantId: t, vertical: 'forecast' },
      binding: { scopeId: s, operation: OPERATION, permission: LEDGER_RECORD },
      config: { apiBase: fortnox.apiBase, oauthBase: fortnox.oauthBase },
    });
  });

  it('passes by a bound scope nothing can land in, opening and reading nothing for it (#4141)', async () => {
    const serve = vi.fn(runFortnoxCall);
    const read = vi.fn(fortnox.fetch);
    const door = firstPartyConnectionDoor(host, id, 'fortnox', { fetch: read, guard: guard() });
    const swept = await sweepFirstPartyScopes({ state: door.state, open: (at) => door.open(at) }, 'fortnox', {
      scopes: fortnoxBoundScopes,
      inactiveScopes: new Set([s]),
      binding: (state, scope) => fortnoxScopeBinding(id, state, scope),
      config: {},
      serve,
    });
    expect(swept).toEqual({ found: 0, results: [], failed: [] });
    expect(serve).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it('calls nothing for a scope with no binding, nor for a binding the connector will not open (another scope’s own)', async () => {
    const serve = vi.fn(runFortnoxCall);
    const other = scopeId.parse(ulid());
    await host.admin.putConnectorState(id, `fortnox:binding:${other}`, { scopeId: other, tenantId: t, vertical: 'forecast', operation: OPERATION, permission: LEDGER_RECORD, ownerScopeId: s, boundAt: '2026-12-01T09:00:00.000Z' });

    expect(await poll(scopeId.parse(ulid()), serve)).toEqual({ outcome: 'not-bound' });
    expect(await poll(other, serve)).toMatchObject({ outcome: 'unopened', error: expect.stringMatching(/is scope \w+'s own/) });
    expect(serve).not.toHaveBeenCalled();
    expect(fortnox.calls).toHaveLength(0);
  });
});
