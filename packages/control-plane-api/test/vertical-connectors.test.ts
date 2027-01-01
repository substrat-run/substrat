import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { assertAllowed, INERT_SCOPE_REASON, runPlatformSweep, ulid, undeclaredOperations, webCryptoSecretBox, type FetchLike, type ModuleRegistration, type OperationHandler } from '@substrat-run/kernel';
import {
  connectionPersonWaitOf,
  connectionId,
  moduleManifest,
  permissionKey,
  platformActorId,
  platformRequestId,
  principalId,
  scopeId,
  tenantId,
  verticalConnectorBindingKey,
  sourceBindingLabelKey,
  verticalConnectorDeclaration,
  verticalConnectorStateKey,
  type Connection,
  type ConnectorCallRequest,
  type PlatformRequest,
  type PlatformRequestEntry,
  type ScopeId,
  type VerticalConnectorDeclaration,
  type ConnectionReach,
  entityRef,
  connectorWebhookDelivery,
  connectorWebhookScheme,
} from '@substrat-run/contracts';
import { connectorStateNoticeOf, CONNECTOR_STATE_USAGE_KEY } from '@substrat-run/contracts';
import {
  createControlPlaneApi,
  DEV_ACTOR_HEADER,
  drainScopePlatformRequests,
  relayConnectionUpsert,
  resolveVerticalConnectorTarget,
  runVerticalConnectorWebhook,
  verticalConnectorPresigner,
  unboundConnectorVersions,
  UNSAFE_devPlatformActorAuth,
  verticalConnectorReadsOf,
  verticalConnectorBinder,
  verticalConnectorInspector,
  verticalConnectorScopeSync,
  verticalConnectorSweeper,
  verticalConnectorDispatchHandler,
  type ConnectionInspector,
  type VerticalClient,
  type VerticalConnectorDeps,
  type VerticalConnectorReads,
  type VerticalConnectorTarget,
} from '../src/index.js';
import { sessionKeyFor } from '../src/connector-session-key.js';
import { VERTICAL_CONNECTOR_SESSION_KEY } from '@substrat-run/contracts';
import { heldVersion } from './held-manifest.js';

/**
 * Vertical-defined connectors, the platform side (docs/architecture/vertical-connectors.md §6): the
 * platform keeps the credential, the bindings, the state and the health, and runs the provider code
 * by calling into the vertical. `resolve` and `call` are fakes here — the call records what crossed
 * and answers what each case scripts — so what is held is what the platform sends and applies.
 */
describe('vertical-defined connectors — the platform side', () => {
  const PROVIDER = 'acme.box';
  const SLUG = 'acme-docs';
  const LAND = permissionKey.parse('docs:land');
  const NOW = '2026-06-15T12:00:00.000Z';
  const FETCH = (() => Promise.reject(new Error('unused'))) as unknown as FetchLike;

  let dir: string;
  let host: SqliteScopeHost;
  let staff = platformActorId.parse(ulid());
  let t = tenantId.parse(ulid());
  let a: ScopeId;
  let b: ScopeId;
  let row: Connection;
  let declaration: VerticalConnectorDeclaration;
  let calls: { target: VerticalConnectorTarget; request: ConnectorCallRequest }[];
  let answer: (request: ConnectorCallRequest, target: VerticalConnectorTarget) => Promise<{ status: number; body: unknown }>;
  let landedInputs: { scopeId: unknown; input: unknown }[] = [];
  /** The scopes whose data is on the serving script; any other resolves to a deployment of its own. */
  let onServing: Set<ScopeId | null>;

  const docs: ModuleRegistration = {
    manifest: moduleManifest.parse({
      id: '@acme/docs',
      version: '1.0.0',
      kernelContract: '^0.0.1',
      permissions: [{ key: 'docs:land', description: 'land a document' }, { key: 'docs:extra', description: 'more than landing' }],
      events: { emits: [], consumes: [] },
      migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
      attachmentTargets: [],
      entitlementKey: 'docs',
    }),
    ...undeclaredOperations('a test fixture standing in for the landing operation', {
      'docs/land': (async (ctx, input) => {
        assertAllowed(await ctx.check(LAND));
        landedInputs.push({ scopeId: ctx.scopeId, input });
        return { ok: true };
      }) as OperationHandler<never, unknown>,
    }),
  };

  const declare = (over: Partial<VerticalConnectorDeclaration> = {}) =>
    verticalConnectorDeclaration.parse({
      provider: PROVIDER,
      label: 'Box',
      description: 'A document box.',
      fields: [{ key: 'token', label: 'Token', secret: true }],
      grants: [],
      events: ['docs.requested'],
      sweeps: true,
      binds: false,
      dispatches: true,
      ...over,
    });
  /** Set by a test that wants the platform's own target resolution, over the scope's real directory record. */
  let realTargets = false;
  const fakeTarget = async ({ scopeId: scope }: { scopeId: ScopeId | null }) => ({
    declaration,
    target: { deploymentRef: scope === null || onServing.has(scope) ? 'ref-serving' : `ref-${scope}`, slug: SLUG, tenantId: t, scopeId: scope, hosts: ['box.example'] },
  });
  const resolveWithRecords = (input: Parameters<VerticalConnectorDeps['resolve']>[0]) =>
    resolveVerticalConnectorTarget(
      {
        scope: async (tenant, scope) => {
          const record = await host.admin.getScopeRecord(staff, tenant, scope);
          return record && { ...record, verticalVersionId: 'v1' }; // the fixture's scopes carry no registry version
        },
        serving: async () => ({ ref: 'ref-serving', versionId: 'v1' }),
        prodVersionId: async () => 'v1',
        version: async () => ({ deploymentRef: onServing.has(input.scopeId as ScopeId) || input.scopeId === null ? 'ref-serving' : `ref-${input.scopeId}`, outbound: ['box.example'] }),
        connectors: async () => ({ kind: 'connectors', rows: [declaration] }),
        reach: async () => 'none',
      },
      input,
    );
  const deps = (): VerticalConnectorDeps => ({
    host,
    actor: staff,
    now: () => NOW,
    resolve: (input) => (realTargets ? resolveWithRecords(input) : fakeTarget(input)),
    call: async (target, request) => {
      calls.push({ target, request });
      return answer(request, target);
    },
  });
  const ok = (over: Record<string, unknown> = {}) => ({ status: 200, body: { ok: true, result: null, state: [], uses: [], ...over } });
  const bind = (scope: ScopeId) =>
    host.admin.putConnectorState(row.id, verticalConnectorBindingKey(scope), { scopeId: scope, operation: 'docs/land', permission: LAND, options: {}, declared: {}, boundAt: NOW });
  const stateAt = (scope: string | null, key: string) => host.admin.getConnectorState(row.id, verticalConnectorStateKey(scope, key));
  const lastErrorOf = async (id: string) => (await host.admin.listConnections(staff, { tenantId: t })).find((c) => c.id === id)?.lastError;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'vertical-connectors-'));
    staff = platformActorId.parse(ulid());
    t = tenantId.parse(ulid());
    a = scopeId.parse(ulid());
    b = scopeId.parse(ulid());
    calls = [];
    landedInputs = [];
    onServing = new Set();
    realTargets = false;
    declaration = declare();
    answer = async () => ok();
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)) });
    host.registerModule(docs);
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    await host.admin.grantEntitlement(staff, t, 'docs');
    await host.admin.registerVertical(staff, { slug: SLUG, name: 'Acme Docs', source: 'builtin' });
    for (const s of [a, b]) {
      await host.provisionScope(staff, { tenantId: t, scopeId: s, jurisdiction: 'eu', vertical: SLUG });
      await host.admin.activateScope(staff, t, s);
    }
    const id = connectionId.parse(ulid());
    await host.admin.createConnection(staff, { id, tenantId: t, vertical: SLUG, provider: PROVIDER, label: 'Box', scopes: [], secret: { token: 't0k' } });
    await host.admin.grantToConnection(staff, { connectionId: id, permission: LAND, node: { tenantId: t, scopeId: a }, grantedBy: staff });
    row = (await host.admin.listConnections(staff, { tenantId: t }))[0]!;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("sweeps each binding into its own scope's deployment with only that scope's state, and applies only what succeeded", async () => {
    await bind(a);
    await bind(b);
    await host.admin.putConnectorState(row.id, verticalConnectorStateKey(a, 'cursor'), 'a1');
    await host.admin.putConnectorState(row.id, verticalConnectorStateKey(b, 'cursor'), 'b1');
    const uses = vi.spyOn(host.admin, 'recordConnectionUse');
    answer = async (_request, target) =>
      target.scopeId === a
        ? ok({ result: { landed: 3, more: false }, state: [{ key: 'cursor', value: 'a2' }, { key: 'seen', value: null }], uses: [{ ok: true, status: 200 }] })
        : { status: 200, body: { ok: false, refused: false, error: 'box answered 503', uses: [{ ok: false, error: 'box answered 503', status: 503 }] } };

    const result = await verticalConnectorSweeper(deps(), row)(host, row.id, { fetch: FETCH });

    expect(result).toEqual({ found: 2, failed: [{ scopeId: b, error: 'box answered 503' }], landed: 3 });
    const byScope = new Map(calls.map((c) => [c.target.scopeId, c]));
    expect(byScope.get(a)!.target.deploymentRef).toBe(`ref-${a}`);
    expect(byScope.get(a)!.request).toMatchObject({ role: 'sweep', binding: { scopeId: a }, state: [{ key: 'cursor', value: 'a1' }], connection: { id: row.id, secret: { token: 't0k' } } });
    expect(byScope.get(b)!.request).toMatchObject({ role: 'sweep', binding: { scopeId: b }, state: [{ key: 'cursor', value: 'b1' }] });
    expect(await stateAt(a, 'cursor')).toBe('a2');
    expect(await stateAt(b, 'cursor')).toBe('b1'); // the failed call's scope keeps its cursor
    expect(uses.mock.calls.map(([, use]) => use)).toEqual(expect.arrayContaining([{ ok: true, status: 200 }, { ok: false, error: 'box answered 503', status: 503 }]));
    expect(uses).toHaveBeenCalledTimes(2);
  });

  it('says an app sweep refused before its call was made landed nothing', async () => {
    await bind(a);
    const unresolved = { ...deps(), resolve: async () => ({ refused: 'the scope serves no version' }) };
    const out = await verticalConnectorSweeper(unresolved, row)(host, row.id, { fetch: FETCH });
    expect(out).toMatchObject({ found: 1, failed: [{ scopeId: a, error: 'the scope serves no version', whole: true }] });
    expect(calls).toEqual([]);
  });

  it('does not say an app sweep that failed after the call was made landed nothing: the app lands as it runs', async () => {
    await bind(a);
    answer = async () => {
      const scope = await host.getConnectorScope(row.id, a, { tenantId: t });
      await scope.invoke('docs/land', { n: 1 });
      await scope.invoke('docs/land', { n: 2 });
      return { status: 200, body: { ok: false, refused: false, error: 'record 3 is refused', uses: [] } };
    };
    const out = (await verticalConnectorSweeper(deps(), row)(host, row.id, { fetch: FETCH })) as { failed: unknown[] };
    expect(landedInputs).toHaveLength(2);
    expect(out.failed).toHaveLength(1);
    expect(out.failed[0]).not.toHaveProperty('whole');
  });

  it.each([false, true])('calls nothing for a scope nothing can land in, and sweeps the rest (#4141, whole connection: %s)', async (whole) => {
    onServing = new Set([a, b]);
    declaration = declare(whole ? { sweepsConnection: true } : {});
    await bind(a);
    await bind(b);
    answer = async () => ok({ result: whole ? { scopes: [], more: false } : { landed: 0, more: false } });
    await verticalConnectorSweeper(deps(), row)(host, row.id, { fetch: FETCH, inactiveScopes: new Set([b]) });
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(calls[0]!.request)).not.toContain(b);
  });

  describe('the session key of a connection (D-91)', () => {
    const box = webCryptoSecretBox('sessions', new Uint8Array(32).fill(9));
    const withKey = (sessionKeyBox?: VerticalConnectorDeps['sessionKeyBox']) => ({ ...deps(), ...(sessionKeyBox ? { sessionKeyBox } : {}) });
    const sweep = (sessionKeyBox: VerticalConnectorDeps['sessionKeyBox'] = box) => verticalConnectorSweeper(withKey(sessionKeyBox), row)(host, row.id, { fetch: FETCH });
    const probe = () => verticalConnectorInspector(withKey(box), PROVIDER, { tenantId: t, vertical: SLUG, scopeId: null }).probe(host, row);
    const keysCarried = () => calls.map((c) => (c.request as { connection: { sessionKey?: string } }).connection.sessionKey);
    const stored = () => host.admin.getConnectorState(row.id, VERTICAL_CONNECTOR_SESSION_KEY);
    const replace = (token: string) => host.admin.updateConnectionSecret(staff, row.id, { token }, undefined, { tenantId: t });

    beforeEach(async () => {
      declaration = declare({ sessionKey: true });
      await bind(a);
    });

    it('is one key for every scope and the connection itself, stored sealed, never in the state a call carries, and gone with the connection', async () => {
      await bind(b);
      await Promise.all([probe(), probe()]); // two first calls at once make one key
      await sweep();
      const [key, ...others] = keysCarried();
      expect(key).toMatch(/^[\w-]{43}$/);
      expect(others).toEqual([key, key, key]);
      expect(await stored()).toEqual({ keyId: 'sessions', ciphertext: expect.any(String) });
      expect(JSON.stringify(await host.admin.listConnectorState(row.id))).not.toContain(key);
      expect(JSON.stringify(calls.map((c) => (c.request as { state: unknown }).state))).not.toContain('session-key');
      await host.admin.revokeConnection(staff, row.id);
      expect(await stored()).toBeUndefined();
    });

    it('is another key once the credential is another, and the same key when the same credential is saved again', async () => {
      await sweep();
      await replace('t0k');
      await sweep();
      await replace('another-login');
      await sweep();
      await replace('t0k');
      await sweep();
      const [first, again, second, back] = keysCarried();
      expect(again).toBe(first);
      expect(second).not.toBe(first);
      expect([first, second]).not.toContain(back); // what the first key sealed stays shut
    });

    it('makes no call for a credential that was replaced after it was opened, and keeps the new one its key', async () => {
      const opened = (await host.admin.openConnection(t, SLUG, PROVIDER))!;
      await replace('another-login');
      await sweep();
      const mine = await stored();
      vi.spyOn(host.admin, 'openConnection').mockResolvedValueOnce(opened);
      expect(await sweep()).toMatchObject({ failed: [{ scopeId: a, error: expect.stringMatching(/was replaced while this call was being made/) }] });
      expect(calls).toHaveLength(1);
      expect(await stored()).toEqual(mine);
    });

    it.each([
      ['has nothing to keep it with', undefined, /no key to keep one with/],
      ['holds another key than the one it was sealed with', webCryptoSecretBox('sessions', new Uint8Array(32).fill(1)), /cannot be opened; disconnect/],
    ])('makes no call when the control plane %s, and leaves the stored key as it was', async (_name, other, why) => {
      await sweep();
      const before = await stored();
      calls = [];
      const out = await verticalConnectorSweeper(withKey(other), row)(host, row.id, { fetch: FETCH });
      expect(out).toMatchObject({ failed: [{ scopeId: a, error: expect.stringMatching(why) }] });
      expect(calls).toEqual([]);
      expect(await stored()).toEqual(before);
      expect(JSON.stringify(out)).not.toContain((before as { ciphertext: string }).ciphertext);
    });

    it("does not open another connection's key copied to this one", async () => {
      const other = connectionId.parse(ulid());
      await sweep();
      const copied = await stored();
      await host.admin.createConnection(staff, { id: other, tenantId: t, vertical: SLUG, provider: PROVIDER, label: 'Other', externalAccountRef: 'other', scopes: [], secret: { token: 't0k' } });
      await host.admin.putConnectorState(other, VERTICAL_CONNECTOR_SESSION_KEY, copied);
      await expect(sessionKeyFor({ host, sessionKeyBox: box }, (await host.admin.openConnection(t, SLUG, PROVIDER, 'other')) as never, () => Promise.reject(new Error('not asked')))).rejects.toThrow(/cannot be opened/);
    });

    it('is neither made nor carried for a connector that does not ask for one', async () => {
      declaration = declare();
      await sweep();
      expect(keysCarried()).toEqual([undefined]);
      expect(await stored()).toBeUndefined();
    });
  });

  describe('a whole connection in one call (#3376)', () => {
    beforeEach(() => {
      onServing = new Set([a, b]);
    });

    it('reads the provider once for every bound scope, lands each answer in its own scope, and moves only a landed scope\'s cursor', async () => {
      declaration = declare({ sweepsConnection: true });
      await bind(a);
      await bind(b);
      await host.admin.putConnectorState(row.id, verticalConnectorStateKey(null, 'token'), 'old');
      answer = async () =>
        ok({
          result: {
            scopes: [
              { scopeId: a, land: [{ n: 1 }, { n: 2 }], state: [{ key: `cursor:${a}`, value: 'a2' }] },
              // The connection holds no grant on b, so its landing is refused there.
              { scopeId: b, land: [{ n: 3 }], state: [{ key: `cursor:${b}`, value: 'b2' }] },
            ],
            more: false,
          },
          state: [{ key: 'token', value: 'fresh' }],
          uses: [{ ok: true, status: 200 }],
        });

      const result = await verticalConnectorSweeper(deps(), row)(host, row.id, { fetch: FETCH });

      expect(calls).toHaveLength(1);
      expect(calls[0]!.target.scopeId).toBeNull();
      expect(calls[0]!.request).toMatchObject({ role: 'sweep-connection', state: [{ key: 'token', value: 'old' }], connection: { id: row.id } });
      expect((calls[0]!.request as { bindings: { scopeId: string }[] }).bindings.map((x) => x.scopeId).sort()).toEqual([a, b].sort());
      expect(result).toEqual({ found: 2, failed: [{ scopeId: b, error: expect.stringMatching(/^landing through docs\/land failed/), whole: true }], landed: 2 });
      expect(landedInputs).toEqual([{ scopeId: a, input: { n: 1 } }, { scopeId: a, input: { n: 2 } }]);
      expect(await stateAt(null, `cursor:${a}`)).toBe('a2');
      expect(await stateAt(null, `cursor:${b}`)).toBeUndefined();
      expect(await stateAt(null, 'token')).toBe('fresh');
      expect(await host.admin.getConnectorState(row.id, 'vc:sweep:-')).toBeNull(); // given back
    });

    it('lands nothing from a whole-connection sweep whose state would go over a limit, and says which on the connection', async () => {
      declaration = declare({ sweepsConnection: true });
      await bind(a);
      await host.admin.putConnectorState(row.id, verticalConnectorStateKey(null, 'big'), 'x'.repeat(300 * 1024));
      answer = async () =>
        ok({ result: { scopes: [{ scopeId: a, land: [{ n: 1 }], state: [{ key: 'file:next', value: 'y'.repeat(320 * 1024) }] }], more: false }, uses: [{ ok: true, status: 200 }] });

      const result = await verticalConnectorSweeper(deps(), row)(host, row.id, { fetch: FETCH });

      const line = expect.stringMatching(/^the app's connector stopped: it would keep 6\d\d KiB of state for this connection, over the 512 KiB it may keep\. What it keeps was not changed;/);
      // Judged before the landings: nothing landed, so the next sweep, with the cursor where it was, lands no double.
      expect(landedInputs).toEqual([]);
      expect(result).toMatchObject({ landed: 0, failed: [{ scopeId: a, error: line, whole: true }] });
      expect(await stateAt(null, 'file:next')).toBeUndefined();
      // Recorded after the call's own use that worked, so the connection's last error is it.
      expect(await lastErrorOf(row.id)).toEqual(line);
    });

    it('judges the state after the landings as it is stored then, not as the sweep read it, so a write made meanwhile counts', async () => {
      declaration = declare({ sweepsConnection: true });
      await bind(a);
      await host.admin.putConnectorState(row.id, verticalConnectorStateKey(null, 'kept'), 'x'.repeat(300 * 1024));
      answer = async () => {
        // A call outside the sweep's lease (Test connection) writes the connection's state while the sweep's call is out.
        await host.admin.putConnectorState(row.id, verticalConnectorStateKey(null, 'probe'), 'p'.repeat(150 * 1024));
        return ok({ result: { scopes: [{ scopeId: a, land: [], state: [] }], more: false }, state: [{ key: 'file:next', value: 'y'.repeat(150 * 1024) }] });
      };

      const result = await verticalConnectorSweeper(deps(), row)(host, row.id, { fetch: FETCH });

      expect(result.failed).toEqual([{ scopeId: '*', error: expect.stringMatching(/^the app's connector stopped: it would keep 6\d\d KiB of state for this connection, over the 512 KiB it may keep\./) }]);
      expect(await stateAt(null, 'file:next')).toBeUndefined();
    });

    it("says which state was sent over a limit in a whole-connection answer: a scope's is the connection's own, and so is the call's", async () => {
      declaration = declare({ sweepsConnection: true });
      await bind(a);
      const many = Array.from({ length: 2100 }, (_, i) => ({ key: `file:${i}`, value: i }));
      const line = `the app's connector stopped: it sent 2,100 state changes for this connection in one answer, over the 2,000 one answer may carry. Nothing it sent was kept; the app's maker has to make the connector send fewer at once.`;
      const sweep = () => verticalConnectorSweeper(deps(), row)(host, row.id, { fetch: FETCH });

      // A scope's writes over the cap: the result does not read, and it is said as sent, for the connection.
      answer = async () => ok({ result: { scopes: [{ scopeId: a, land: [{ n: 1 }], state: many }], more: false }, uses: [{ ok: true, status: 200 }] });
      expect((await sweep()).failed).toEqual([{ scopeId: a, error: line, whole: true }]);
      expect(await lastErrorOf(row.id)).toBe(line);

      // The call's own writes over the cap: the whole answer does not read, and a connection-level role is the connection's.
      answer = async () => ok({ result: { scopes: [], more: false }, state: many });
      expect((await sweep()).failed).toEqual([{ scopeId: a, error: line, whole: true }]);
      expect(landedInputs).toEqual([]);
    });

    it('sweeps per binding when the serving version does not sweep whole connections', async () => {
      await bind(a);
      await bind(b);
      answer = async () => ok({ result: { landed: 1, more: false } });
      expect(await verticalConnectorSweeper(deps(), row)(host, row.id, { fetch: FETCH })).toEqual({ found: 2, failed: [], landed: 2 });
      expect(calls.map((c) => c.request.role)).toEqual(['sweep', 'sweep']);
    });

    it('carries only the scopes on the serving script, and sweeps an install on an earlier major through its own (K-65)', async () => {
      declaration = declare({ sweepsConnection: true });
      onServing = new Set([a]);
      await bind(a);
      await bind(b);
      answer = async (request) =>
        request.role === 'sweep-connection'
          ? ok({ result: { scopes: [{ scopeId: a, land: [{ n: 1 }], state: [] }], more: false } })
          : ok({ result: { landed: 1, more: false } });

      expect(await verticalConnectorSweeper(deps(), row)(host, row.id, { fetch: FETCH })).toEqual({ found: 2, failed: [], landed: 2 });
      expect(calls).toMatchObject([
        { target: { deploymentRef: 'ref-serving', scopeId: null }, request: { role: 'sweep-connection', bindings: [{ scopeId: a }] } },
        { target: { deploymentRef: `ref-${b}`, scopeId: b }, request: { role: 'sweep', binding: { scopeId: b } } },
      ]);
    });

    it("sweeps a connection a scope owns through that scope's own deployment, never the serving version", async () => {
      declaration = declare({ sweepsConnection: true });
      const id = connectionId.parse(ulid());
      await host.admin.createConnection(staff, { id, tenantId: t, vertical: SLUG, provider: PROVIDER, label: 'Box', scopes: [], secret: { token: 'own' }, ownerScopeId: b });
      const own = (await host.admin.listConnections(staff, { tenantId: t })).find((c) => c.id === id)!;
      await host.admin.putConnectorState(id, verticalConnectorBindingKey(b), { scopeId: b, operation: 'docs/land', permission: LAND, options: {}, declared: {}, boundAt: NOW });
      answer = async () => ok({ result: { landed: 1, more: false } });
      expect(await verticalConnectorSweeper(deps(), own)(host, id, { fetch: FETCH })).toEqual({ found: 1, failed: [], landed: 1 });
      expect(calls).toMatchObject([{ request: { role: 'sweep', connection: { secret: { token: 'own' } } }, target: { scopeId: b } }]);
    });

    it('stands back while another sweep holds the connection, and lands nothing for a scope the call did not carry', async () => {
      declaration = declare({ sweepsConnection: true });
      await bind(a);
      await host.admin.putConnectorState(row.id, 'vc:sweep:-', { holder: 'other', until: new Date(Date.parse(NOW) + 60_000).toISOString() });
      expect(await verticalConnectorSweeper(deps(), row)(host, row.id, { fetch: FETCH })).toEqual({ found: 1, failed: [], landed: 0 });
      expect(calls).toEqual([]);

      await host.admin.putConnectorState(row.id, 'vc:sweep:-', null);
      answer = async () => ok({ result: { scopes: [{ scopeId: b, land: [{ n: 9 }], state: [{ key: 'cursor', value: 'x' }] }], more: false } });
      expect(await verticalConnectorSweeper(deps(), row)(host, row.id, { fetch: FETCH })).toEqual({
        found: 1,
        failed: [{ scopeId: b, error: expect.stringMatching(/did not carry/) }],
        landed: 0,
      });
      expect(landedInputs).toEqual([]);
      expect(await stateAt(null, 'cursor')).toBeUndefined();
    });
  });

  it("polls one scope's binding on request with the pass's own call, and nothing of another scope's (#2672)", async () => {
    await bind(a);
    await bind(b);
    await host.admin.putConnectorState(row.id, verticalConnectorStateKey(a, 'cursor'), 'a1');
    answer = async () => ok({ result: { landed: 2, more: true }, state: [{ key: 'cursor', value: 'a2' }] });
    const sync = verticalConnectorScopeSync(deps());

    expect(await sync(host, row, a)).toEqual({ outcome: 'landed', pending: true, errors: [] });
    expect(calls.map((c) => c.target.scopeId)).toEqual([a]);
    expect(calls[0]!.request).toMatchObject({ role: 'sweep', binding: { scopeId: a }, state: [{ key: 'cursor', value: 'a1' }] });
    expect(await stateAt(a, 'cursor')).toBe('a2');

    answer = async () => ok({ result: { landed: 0, more: false } });
    expect(await sync(host, row, a)).toEqual({ outcome: 'unchanged', pending: false, errors: [] });
    answer = async () => ({ status: 200, body: { ok: false, refused: false, error: 'box answered 503', uses: [] } });
    expect(await sync(host, row, b)).toEqual({ outcome: 'failed', pending: false, errors: ['box answered 503'] });
  });

  const pass = () =>
    runPlatformSweep(host, {
      actor: staff,
      fetch: FETCH,
      sweepers: {},
      sweeperFor: (c) => verticalConnectorSweeper(deps(), c),
      drainRetries: false,
      recordSweepRun: (entry) => host.admin.recordSweepRun(entry),
      recordSweepAttempt: (entry) => host.admin.recordSweepRun(entry),
      connectionLandings: { read: (slug, id) => host.versionConnectionLandings(slug, id), binders: {}, binderFor: () => verticalConnectorBinder(deps()) },
    });

  it.each([true, false])("waits out an app's own failing sweep where the app says it began nothing in the scope, and only there (says so: %s)", async (says) => {
    await bind(a);
    answer = async () => ({ status: 200, body: { ok: false, refused: false, error: 'sign in again', uses: [], ...(says ? { nothingLanded: true } : {}) } });
    await pass();
    await pass();
    calls = [];

    expect((await pass()).connectionsBackingOff).toBe(says ? 1 : 0);
    expect(calls).toHaveLength(says ? 0 : 1);
  });

  it.each([false, true])("tells what an app's own connector waits for a person to do, files nothing, and calls it again once the connection works (whole connection: %s)", async (whole) => {
    declaration = declare(whole ? { sweepsConnection: true } : {});
    onServing = new Set([a]);
    await bind(a);
    answer = async () => ({ status: 200, body: { ok: false, refused: false, error: 'PLANTED provider words', uses: [{ ok: false, error: 'box answered 401', status: 401 }], waitsForPerson: 'sign-in-ended' } });
    await pass();
    await pass();
    expect(calls).toHaveLength(2);
    expect((await pass()).connectionsBackingOff).toBe(1);
    expect(calls).toHaveLength(2);

    const [told] = await host.admin.listConnections(staff, { tenantId: t });
    expect(connectionPersonWaitOf(told!)).toEqual({ code: 'sign-in-ended', since: expect.any(String) });
    const runs = await host.admin.listSweepRuns(staff, { kind: 'connector', unit: row.id });
    expect(runs.map((r) => [r.outcome, r.error])).toEqual([['skipped', told!.lastError]]);
    expect(await host.admin.listOpsFailures(staff, {})).toEqual([]);

    await host.admin.recordConnectionUse(row.id, { ok: true });
    await pass();
    expect(calls).toHaveLength(3);
  });

  describe('how often a connector asks to be swept', () => {
    const swept = () => verticalConnectorSweeper(deps(), row)(host, row.id, { fetch: FETCH });
    const perBinding = (minutes: Record<string, number | undefined>, more: string[] = []) => {
      const plain = declaration;
      answer = async (request) => ok({ result: request.role === 'sweep-connection'
        ? { scopes: [], more: more.includes('whole') }
        : { landed: 0, more: request.role === 'sweep' && more.includes(request.binding.scopeId) } });
      const resolve = fakeTarget;
      return verticalConnectorSweeper({ ...deps(), resolve: async (input) => {
        const every = minutes[input.scopeId ?? 'whole'];
        return { ...(await resolve(input)), declaration: { ...plain, ...(every ? { sweepEveryMinutes: every } : {}) } };
      } }, row)(host, row.id, { fetch: FETCH });
    };

    it('answers the shortest interval over its bindings, and none where one names none or has more to read', async () => {
      await bind(a);
      await bind(b);
      expect(await perBinding({ [a]: 120, [b]: 60 })).toEqual({ found: 2, failed: [], landed: 0, sweepEveryMinutes: 60 });
      expect(await perBinding({ [a]: 120 })).toEqual({ found: 2, failed: [], landed: 0 });
      expect(await perBinding({ [a]: 120, [b]: 60 }, [a])).toEqual({ found: 2, failed: [], landed: 0 });
      // Another sweep holds one of them, and what it finds is not known here.
      await host.admin.putConnectorState(row.id, `vc:sweep:${b}`, { holder: 'other', until: '2026-06-15T12:10:00.000Z' });
      expect(await perBinding({ [a]: 120, [b]: 60 })).toEqual({ found: 2, failed: [], landed: 0 });
    });

    it("counts a whole connection's one call beside the installs on another version", async () => {
      declaration = declare({ sweepsConnection: true });
      onServing = new Set([a]);
      await bind(a);
      await bind(b);
      expect(await perBinding({ whole: 30, [a]: 30, [b]: 60 })).toMatchObject({ sweepEveryMinutes: 30 });
      expect(await perBinding({ whole: 30, [a]: 30, [b]: 60 }, ['whole'])).not.toHaveProperty('sweepEveryMinutes');
      expect(await perBinding({ [b]: 60 })).not.toHaveProperty('sweepEveryMinutes');
      await host.admin.putConnectorState(row.id, 'vc:sweep:-', { holder: 'other', until: '2026-06-15T12:10:00.000Z' });
      expect(await perBinding({ whole: 30, [a]: 30, [b]: 60 })).not.toHaveProperty('sweepEveryMinutes');
    });

    it('holds the scheduled pass for the interval, and never a poll asked for', async () => {
      declaration = declare({ sweepEveryMinutes: 60 });
      await bind(a);
      answer = async () => ok({ result: { landed: 0, more: false } });
      await pass();
      await pass();
      await pass();
      expect(calls).toHaveLength(2);
      await verticalConnectorScopeSync(deps())(host, row, a);
      expect(calls).toHaveLength(3);
      expect(await swept()).toMatchObject({ sweepEveryMinutes: 60 });
    });
  });

  it('holds only the scheduled pass back after failures: a poll asked for and a webhook still call the connector', async () => {
    onServing = new Set([a]); // a webhook carries only the scopes that run the serving version
    // A whole-connection sweep, whose failure proves nothing was landed: the platform lands what it answers.
    declaration = { ...declare({ sweepsConnection: true }), webhook: { scheme: connectorWebhookScheme.options[0]!, secretField: 'token' } } as VerticalConnectorDeclaration;
    await bind(a);
    answer = async () => ({ status: 200, body: { ok: false, refused: false, error: 'box answered 503', uses: [] } });
    await pass();
    await pass();
    calls = [];

    expect((await pass()).connectionsBackingOff).toBe(1);
    expect(calls).toEqual([]);

    await verticalConnectorScopeSync(deps())(host, row, a);
    await runVerticalConnectorWebhook(deps(), row, connectorWebhookDelivery.parse({ id: 'd1', scheme: connectorWebhookScheme.options[0]!, receivedAt: NOW, headers: {}, body: '{}' }));
    expect(calls.map((c) => c.request.role)).toEqual(['sweep', 'webhook']);
  });

  describe('a scope that is not active, behind the real target resolution', () => {
    const WEBHOOK = { scheme: connectorWebhookScheme.options[0]!, secretField: 'token' };
    const delivery = connectorWebhookDelivery.parse({ id: 'd1', scheme: WEBHOOK.scheme, receivedAt: NOW, headers: {}, body: '{}' });
    const named = (scope: ScopeId) => JSON.stringify(calls.map((c) => c.request)).includes(scope);

    it.each([false, true])('is left alone by every door, its state unmoved, and served again once it is active (whole connection: %s)', async (whole) => {
      realTargets = true;
      onServing = new Set([a, b]);
      declaration = { ...declare(whole ? { sweepsConnection: true } : {}), webhook: WEBHOOK } as VerticalConnectorDeclaration;
      await bind(a);
      await bind(b);
      await host.admin.putConnectorState(row.id, verticalConnectorStateKey(a, 'cursor'), 'a1');
      answer = async (request, target) =>
        ok({ result: whole || request.role === 'webhook' ? { scopes: [], more: false } : { landed: 0, more: false }, state: request.role === 'sweep' && !whole ? [{ key: 'cursor', value: `${target.scopeId}-moved` }] : [] });
      await host.admin.suspendScope(staff, t, a);
      const sweep = () => verticalConnectorSweeper(deps(), row)(host, row.id, { fetch: FETCH });

      // A pass that was not even told the scope is inactive is quiet about it: no call, no failure.
      expect((await sweep()).failed).toEqual([]);
      expect(named(a)).toBe(false);
      // A poll that was asked for says why; a presign finds no connection to sign through; a webhook carries nothing for it.
      expect(await verticalConnectorScopeSync(deps())(host, row, a)).toEqual({ outcome: 'failed', pending: false, errors: [`scope not active (status: suspended): ${a}`] });
      expect(await verticalConnectorPresigner(deps())(row, a)).toEqual({ ok: false, why: 'disconnected' });
      expect(await runVerticalConnectorWebhook(deps(), row, delivery)).toEqual({ landed: 0, failed: [], held: [a] });
      expect(named(a)).toBe(false);
      expect(await stateAt(a, 'cursor')).toBe('a1');

      await host.admin.unsuspendScope(staff, t, a);
      calls.length = 0;
      await sweep();
      expect(named(a)).toBe(true);
      if (!whole) expect(await stateAt(a, 'cursor')).toBe(`${a}-moved`);
    });

    it('names the scope that was suspended while the connector answered, and lands nothing in it', async () => {
      realTargets = true;
      onServing = new Set([a]);
      declaration = { ...declare({ sweepsConnection: true }), webhook: WEBHOOK } as VerticalConnectorDeclaration;
      await bind(a);
      answer = async () => {
        await host.admin.suspendScope(staff, t, a);
        return ok({ result: { scopes: [{ scopeId: a, land: [{ n: 1 }], state: [] }], more: false } });
      };
      expect(await runVerticalConnectorWebhook(deps(), row, delivery)).toEqual({ landed: 0, failed: [], held: [a] });
      expect(landedInputs).toEqual([]);
    });

    it('finds no credential for a suspended tenant, so its connector is not called whatever its scope says', async () => {
      realTargets = true;
      await bind(a);
      await host.admin.setTenantStatus(staff, t, 'suspended');
      expect(await host.admin.openConnection(t, SLUG, PROVIDER)).toBeFalsy();
      expect((await verticalConnectorScopeSync(deps())(host, row, a)).outcome).toBe('failed');
      expect(calls).toEqual([]);
    });

    it.each(['suspended', 'archived'] as const)('refuses a %s scope in the lifecycle gate\'s words, and an active one beside it', async (status) => {
      realTargets = true;
      await host.admin.suspendScope(staff, t, a);
      if (status === 'archived') await host.admin.archiveScope(staff, t, a);
      expect(await deps().resolve({ tenantId: t, vertical: SLUG, scopeId: a, provider: PROVIDER })).toEqual({ refused: `scope not active (status: ${status}): ${a}`, held: true });
      expect(await deps().resolve({ tenantId: t, vertical: SLUG, scopeId: b, provider: PROVIDER })).toHaveProperty('target');
    });
  });

  it("serialises sweeps of one binding: a held lease makes a poll and a pass stand back without calling", async () => {
    await bind(a);
    const lease = 'vc:sweep:' + a;
    const until = (ms: number) => new Date(Date.parse(NOW) + ms).toISOString();
    await host.admin.putConnectorState(row.id, lease, { holder: 'other', until: until(60_000) });
    answer = async () => ok({ result: { landed: 1, more: false } });

    expect(await verticalConnectorScopeSync(deps())(host, row, a)).toEqual({ outcome: 'in-progress', pending: false, errors: [] });
    // The pass counts the binding as found and leaves it to the holder: neither failed nor landed.
    expect(await verticalConnectorSweeper(deps(), row)(host, row.id, { fetch: FETCH })).toEqual({ found: 1, failed: [], landed: 0 });
    expect(calls).toEqual([]);

    // A lease whose holder died runs out, and the next sweep takes it over.
    await host.admin.putConnectorState(row.id, lease, { holder: 'other', until: until(-1) });
    expect(await verticalConnectorScopeSync(deps())(host, row, a)).toMatchObject({ outcome: 'landed' });
    expect(await host.admin.getConnectorState(row.id, lease)).toBeNull(); // given back
  });

  it('gives the lease back after a failed call, and never hands it to the connector as state', async () => {
    await bind(a);
    answer = async () => ({ status: 503, body: null });
    expect(await verticalConnectorScopeSync(deps())(host, row, a)).toMatchObject({ outcome: 'failed' });
    answer = async () => ok({ result: { landed: 0, more: false } });
    expect(await verticalConnectorScopeSync(deps())(host, row, a)).toMatchObject({ outcome: 'unchanged' });
    expect(calls.every((c) => (c.request as { state: { key: string }[] }).state.every((e) => !e.key.includes('sweep')))).toBe(true);
  });

  it('lets one of two simultaneous polls of a binding call, and tells the other it is in progress', async () => {
    await bind(a);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    answer = async () => {
      await held;
      return ok({ result: { landed: 1, more: false } });
    };
    const sync = verticalConnectorScopeSync(deps());
    const first = sync(host, row, a);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(await sync(host, row, a)).toEqual({ outcome: 'in-progress', pending: false, errors: [] });
    release();
    expect(await first).toMatchObject({ outcome: 'landed' });
    expect(calls).toHaveLength(1);
  });

  it('drops an answer that arrives after the lease-held call ran out, so a late one writes no state', async () => {
    await bind(a);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    answer = async () => {
      await held;
      return ok({ result: { landed: 1, more: false }, state: [{ key: 'cursor', value: 'late' }] });
    };
    const out = await verticalConnectorScopeSync({ ...deps(), leaseCallMs: 20 })(host, row, a);
    expect(out).toMatchObject({ outcome: 'failed', errors: [expect.stringMatching(/lease was held/)] });
    expect(await host.admin.getConnectorState(row.id, 'vc:sweep:' + a)).toBeNull(); // given back
    release();
    await new Promise((r) => setTimeout(r, 0));
    expect(await stateAt(a, 'cursor')).toBeUndefined();
  });

  it("starts no call once the lease's deadline has passed in preparing it, even one that would answer at once", async () => {
    await bind(a);
    answer = async () => ok({ result: { landed: 1, more: false }, state: [{ key: 'cursor', value: 'late' }] });
    // The lease is taken at NOW; every later read of the clock is past the call's deadline.
    let reads = 0;
    const past = new Date(Date.parse(NOW) + 15 * 60_000).toISOString();
    const out = await verticalConnectorScopeSync({ ...deps(), now: () => (reads++ === 0 ? NOW : past) })(host, row, a);
    expect(out).toMatchObject({ outcome: 'failed', errors: [expect.stringMatching(/lease was held/)] });
    expect(calls).toEqual([]);
    expect(await stateAt(a, 'cursor')).toBeUndefined();
  });

  it("writes none of an answer's state once another call has taken the scope's lease over", async () => {
    await bind(a);
    answer = async () => {
      await host.admin.putConnectorState(row.id, 'vc:sweep:' + a, { holder: 'taker', until: new Date(Date.parse(NOW) + 60_000).toISOString() });
      return ok({ result: { landed: 1, more: false }, state: [{ key: 'cursor', value: 'stale' }] });
    };
    const out = await verticalConnectorScopeSync(deps())(host, row, a);
    expect(out).toMatchObject({ outcome: 'failed', errors: [expect.stringMatching(/lease was lost/)] });
    expect(await stateAt(a, 'cursor')).toBeUndefined();
    expect(await host.admin.getConnectorState(row.id, 'vc:sweep:' + a)).toMatchObject({ holder: 'taker' }); // not released from under the taker
  });

  it('names the connection\'s tenant on every state and use call of a sweep, its unbind included (K-68)', async () => {
    await bind(a);
    answer = async () => ok({ result: { landed: 1, more: false }, state: [{ key: 'cursor', value: 'a2' }], uses: [{ ok: true, status: 200 }] });
    const ofTenant = (method: 'listConnectorState' | 'getConnectorState' | 'putConnectorState' | 'swapConnectorState' | 'putConnectorStateFenced' | 'recordConnectionUse') => {
      const spy = vi.spyOn(host.admin, method);
      return () => ({ method, calls: spy.mock.calls.length, unnamed: spy.mock.calls.filter((args) => (args.at(-1) as { tenantId?: string } | null)?.tenantId !== t).length });
    };
    const read = (['listConnectorState', 'getConnectorState', 'putConnectorState', 'swapConnectorState', 'putConnectorStateFenced', 'recordConnectionUse'] as const).map(ofTenant);
    await verticalConnectorSweeper(deps(), row)(host, row.id, { fetch: FETCH });
    await verticalConnectorInspector(deps(), PROVIDER, { tenantId: t, vertical: SLUG, scopeId: null }).unbindScope(host, row, a);
    for (const seen of read.map((r) => r())) {
      expect(seen).toMatchObject({ unnamed: 0 });
      expect(seen.calls, seen.method).toBeGreaterThan(0);
    }
  });

  it.each([true, false])('an unbind ends the open uploads of that scope first, while the binding is there, where uploads are on (#4315 §5.8: %s)', async (on) => {
    await bind(a);
    await bind(b);
    const record = (sessionId: string, scope: ScopeId) => ({
      sessionId, scopeId: scope, key: `docs/${sessionId}.pdf`, uploadId: `up-${sessionId}`, plan: { kind: 'multipart', partSize: 16 * 1024 * 1024, partCount: 2 },
      size: 20 * 1024 * 1024, contentType: 'application/pdf', startedAt: NOW, expiresAt: '2026-06-16T12:00:00.000Z', aborts: 0,
    });
    await host.admin.putConnectorState(row.id, 'vc:upload:S1', record('S1', a));
    await host.admin.putConnectorState(row.id, 'vc:upload:S2', record('S2', b));
    const settled: { scopeId: string; outcome: unknown; bound: boolean }[] = [];
    const settleSourceUpload: VerticalConnectorDeps['settleSourceUpload'] = async (at, body) => {
      settled.push({ scopeId: at.scopeId, outcome: body.event.kind === 'ended' ? body.event.outcome : null, bound: (await host.admin.getConnectorState(row.id, verticalConnectorBindingKey(a))) !== null });
    };
    await verticalConnectorInspector({ ...deps(), ...(on ? { settleSourceUpload } : {}) }, PROVIDER, { tenantId: t, vertical: SLUG, scopeId: a }).unbindScope(host, row, a);
    // This connector cannot take uploads, so no abort can be made: the upload is settled as left, before the binding goes.
    expect(settled).toEqual(on ? [{ scopeId: a, outcome: 'source_disconnected', bound: true }] : []);
    expect(await host.admin.getConnectorState(row.id, 'vc:upload:S1')).toEqual(on ? null : record('S1', a));
    expect(await host.admin.getConnectorState(row.id, 'vc:upload:S2')).toEqual(record('S2', b)); // another scope's upload stays
    expect(await host.admin.getConnectorState(row.id, verticalConnectorBindingKey(a))).toBeNull();
  });

  it('answers not-bound for a scope the connection is not bound to, or whose connector sweeps nothing', async () => {
    const sync = verticalConnectorScopeSync(deps());
    expect(await sync(host, row, a)).toEqual({ outcome: 'not-bound', pending: false, errors: [] });
    await bind(a);
    declaration = declare({ sweeps: false });
    expect(await sync(host, row, a)).toEqual({ outcome: 'not-bound', pending: false, errors: [] });
    expect(calls).toEqual([]);
  });

  it('records one failed use when the call never answers, and applies a probe that did', async () => {
    const uses = vi.spyOn(host.admin, 'recordConnectionUse');
    const inspector = verticalConnectorInspector(deps(), PROVIDER, { tenantId: t, vertical: SLUG, scopeId: null });
    answer = async () => {
      throw new Error('router unreachable');
    };
    expect(await inspector.probe(host, row)).toMatchObject({ ok: false, refused: false, error: expect.stringContaining('router unreachable') });
    answer = async () => ({ status: 502, body: 'bad gateway' });
    expect(await inspector.probe(host, row)).toMatchObject({ ok: false, refused: false, error: "the app's connector answered HTTP 502" });
    expect(uses.mock.calls.map(([, use]) => use.ok)).toEqual([false, false]);

    const probe = { ok: true, refused: false, accountRef: 'acct-1', accountLabel: 'Acme AB', facts: [], error: null };
    answer = async () => ok({ result: probe, state: [{ key: 'token-age', value: 3 }], uses: [{ ok: true }] });
    expect(await inspector.probe(host, row)).toEqual(probe);
    expect(calls.at(-1)!.target.scopeId).toBeNull();
    expect(await stateAt(null, 'token-age')).toBe(3);
    expect(uses.mock.calls.at(-1)![1]).toEqual({ ok: true });
  });

  it('sends no call a field its version has injected, and tries a typed one sealed instead of handing it over (D-91, #3476)', async () => {
    const context = { tenantId: t, vertical: SLUG, scopeId: null };
    const PROBED = { ok: true, refused: false, accountRef: 'acct-1', accountLabel: null, facts: [], error: null };
    const typed = { token: 'typed-secret-9c1', region: 'eu' };
    declaration = declare({
      binds: true,
      fields: [
        { key: 'token', label: 'Token', secret: true, sentTo: { hosts: ['box.example'] }, injectAs: { as: 'bearer' } },
        { key: 'region', label: 'Region', secret: false },
      ],
    });
    const sealed: unknown[] = [];
    const sealing = { ...deps(), sealCandidate: async (candidate: unknown) => (sealed.push(candidate), 'sealed-token') };

    // The stored credential: on a connection-level call and on a scoped one.
    answer = async () => ok({ result: PROBED });
    await verticalConnectorInspector(sealing, PROVIDER, context).probe(host, row);
    answer = async () => ok({ result: { options: {} } });
    await verticalConnectorBinder(deps()).bind(host, row, { tenantId: t, scopeId: a, vertical: SLUG, operation: 'docs/land', permission: LAND });
    expect(calls).toMatchObject([{ request: { role: 'probe' } }, { request: { role: 'bind' } }]);
    expect(calls.map((c) => (c.request as { connection: { secret: unknown } }).connection.secret)).toEqual([{}, {}]);

    // The typed one.
    answer = async () => ok({ result: PROBED });
    expect(await verticalConnectorInspector(sealing, PROVIDER, context).probeCandidate(typed)).toEqual(PROBED);
    expect(calls.at(-1)).toMatchObject({ target: { candidate: 'sealed-token' }, request: { role: 'probe-candidate', secret: { region: 'eu' } } });
    expect(JSON.stringify(calls)).not.toContain(typed.token);
    expect(sealed).toEqual([{ tenantId: t, vertical: SLUG, provider: PROVIDER, secret: typed }]);

    // Nothing to inject it with, or a credential that cannot be sealed: not called, and never the tenant's fault.
    const before = calls.length;
    const refusing = { ...deps(), sealCandidate: () => Promise.reject(new Error('too long')) };
    for (const [d, error] of [[deps(), /cannot do yet; the credential was not checked/], [refusing, /could not run: too long/]] as const) {
      expect(await verticalConnectorInspector(d, PROVIDER, context).probeCandidate(typed)).toMatchObject({ ok: false, refused: false, error: expect.stringMatching(error) });
    }
    expect(calls).toHaveLength(before);
  });

  it('refuses to send a credential when the live connection is not the row the call is for', async () => {
    const other = { ...row, id: connectionId.parse(ulid()) };
    const inspector = verticalConnectorInspector(deps(), PROVIDER, { tenantId: t, vertical: SLUG, scopeId: null });
    expect(await inspector.probe(host, other)).toMatchObject({ ok: false, error: expect.stringMatching(/is not the live 'acme\.box' connection/) });
    expect(calls).toEqual([]);
  });

  it('binds only a connection holding the key, storing the options its connector normalised', async () => {
    const binder = verticalConnectorBinder(deps());
    const target = { tenantId: t, scopeId: b, vertical: SLUG, operation: 'docs/land', permission: LAND, folder: 'Inbox' };
    await expect(binder.bind(host, row, target)).rejects.toThrow(/does not hold 'docs:land' on scope/);
    // #4857: the key on one entity of the scope is not the key on the scope.
    await host.admin.grantToConnection(staff, {
      connectionId: row.id, permission: LAND, node: { tenantId: t, scopeId: b },
      entity: entityRef.parse({ entityType: 'folder', entityId: 'inbox' }), grantedBy: staff,
    });
    await expect(binder.bind(host, row, target)).rejects.toThrow(/does not hold 'docs:land' on scope/);
    await expect(binder.bind(host, row, { ...target, scopeId: a })).rejects.toThrow(/takes no binding options/);
    expect(calls).toEqual([]);

    declaration = declare({ binds: true });
    answer = async () => ok({ result: { options: { folderId: 'F1' }, label: 'Inbox (team)' } });
    await binder.bind(host, row, { ...target, scopeId: a });

    expect(calls[0]!.request).toMatchObject({ role: 'bind', scopeId: a, options: { folder: 'Inbox' } });
    expect(await host.admin.getConnectorState(row.id, verticalConnectorBindingKey(a))).toEqual({
      scopeId: a, operation: 'docs/land', permission: LAND, options: { folderId: 'F1' }, declared: { folder: 'Inbox' }, boundAt: NOW,
    });
    // #4315: the connector's own words for where it points, kept beside the binding they were given for.
    expect(await host.admin.getConnectorState(row.id, sourceBindingLabelKey(a))).toEqual({ label: 'Inbox (team)', boundAt: NOW });
    // The pass compares a declaration with what was declared, not with what the hook made of it.
    expect(await binder.list(host, row)).toEqual([{ folder: 'Inbox', scopeId: a, operation: 'docs/land', permission: LAND }]);

    // #2732: and the inspector's unbind drops it, again harmlessly.
    const { unbindScope } = verticalConnectorInspector(deps(), row.provider, { tenantId: t, vertical: SLUG, scopeId: a });
    await unbindScope(host, row, a);
    await unbindScope(host, row, a);
    expect(await binder.list(host, row)).toEqual([]);
  });

  it('binds a declared landing once through the kernel’s fallbacks, though its bind hook rewrites the option, and sweeps it every pass', async () => {
    const versionId = ulid();
    await host.admin.publishVersion(
      staff,
      await heldVersion({
        id: versionId, verticalSlug: SLUG, version: `1.0.${versionId.toLowerCase()}`, manifestDigest: `m-${versionId}`,
        permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
        manifestJson: JSON.stringify({
          registry: {
            permissions: [{ key: 'docs:land', description: 'land a document', declaredBy: ['@acme/docs'] }],
            roles: [],
            entityGrants: [],
            connections: [{ provider: PROVIDER, operation: 'docs/land', permission: 'docs:land', options: { folder: 'Inbox' }, declaredBy: ['@acme/docs'] }],
          },
        }),
      }),
    );
    await host.admin.admitVersion(staff, versionId);
    await host.admin.bindScopeVersion(staff, t, b, versionId);
    declaration = declare({ binds: true });
    answer = async (request) => (request.role === 'bind' ? ok({ result: { options: { folder: 'F1' } } }) : ok({ result: { landed: 1, more: false } }));
    const pass = () =>
      runPlatformSweep(host, {
        actor: staff,
        fetch: FETCH,
        sweepers: {},
        sweeperFor: (c) => verticalConnectorSweeper(deps(), c),
        drainRetries: false,
        connectionLandings: { read: (slug, id) => host.versionConnectionLandings(slug, id), binders: {}, binderFor: () => verticalConnectorBinder(deps()) },
      });
    const bindAudits = async () => (await host.admin.auditLog(staff, {})).filter((e) => e.action === 'bindConnectionScope').length;

    const first = await pass();

    expect(first.connectionLandings).toEqual({ granted: 1, bound: 1, failed: 0 });
    expect(await host.admin.getConnectorState(row.id, verticalConnectorBindingKey(b))).toMatchObject({ scopeId: b, options: { folder: 'F1' }, declared: { folder: 'Inbox' } });
    expect(calls.map((c) => [c.request.role, c.target.scopeId])).toEqual([['bind', b], ['sweep', b]]);
    expect(first.connectionsSwept).toBe(1);
    expect(await bindAudits()).toBe(1);

    calls = [];
    const second = await pass();

    expect(second.connectionLandings).toEqual({ granted: 0, bound: 0, failed: 0 });
    expect(calls.map((c) => c.request.role)).toEqual(['sweep']);
    expect(await bindAudits()).toBe(1);
  });

  it("refuses a sweep whose writes would take the scope's state past the cap, writing none of them", async () => {
    await bind(a);
    let n = 0;
    answer = async () => {
      n += 1;
      // A use that worked: recorded first, so it cannot clear the line recorded after it.
      return ok({ result: { landed: 0, more: true }, state: Array.from({ length: 1500 }, (_, i) => ({ key: `seen:p${n}-${i}`, value: i })), uses: [{ ok: true, status: 200 }] });
    };
    const sweep = () => verticalConnectorSweeper(deps(), row)(host, row.id, { fetch: FETCH });
    expect(await sweep()).toEqual({ found: 1, failed: [], landed: 0 });

    const second = await sweep();

    const full = `the app's connector stopped: it would keep 3,000 state entries for one app it is bound to, over the 2,000 it may keep. What it keeps was not changed; the app's maker has to make the connector keep less.`;
    expect(second.failed).toEqual([{ scopeId: a, error: full }]);
    // The tenant reads it on the connection, in those words, and no key is named.
    expect((await lastErrorOf(row.id))).toBe(full);
    const stored = (await host.admin.listConnectorState(row.id, verticalConnectorStateKey(a, ''))).map((r) => r.key);
    expect(stored).toHaveLength(1500);
    expect(stored.every((k) => k.startsWith(verticalConnectorStateKey(a, 'seen:p1-')))).toBe(true);

    // A connector that deletes what it no longer needs runs again: its deletes count toward the fit.
    answer = async () =>
      ok({
        result: { landed: 0, more: false },
        state: [...Array.from({ length: 1000 }, (_, i) => ({ key: `seen:p1-${i}`, value: null })), ...Array.from({ length: 900 }, (_, i) => ({ key: `seen:p3-${i}`, value: i }))],
      });
    expect((await sweep()).failed).toEqual([]);
    expect((await host.admin.listConnectorState(row.id, verticalConnectorStateKey(a, ''))).filter((r) => r.value !== null)).toHaveLength(1400);
  });

  it('keeps a notice row for a state from 80 percent of a limit, and none for a state under it', async () => {
    await bind(a);
    const usage = () => host.admin.getConnectorState(row.id, CONNECTOR_STATE_USAGE_KEY);
    const keep = (n: number) => async () => ok({ result: { landed: 0, more: false }, state: Array.from({ length: n }, (_, i) => ({ key: `seen:${i}`, value: i })) });
    const sweep = () => verticalConnectorSweeper(deps(), row)(host, row.id, { fetch: FETCH });

    answer = keep(1500);
    await sweep();
    // A healthy connection's state costs no write: no row, not even an empty one.
    expect(await usage()).toBeUndefined();

    answer = keep(1700);
    await sweep();
    expect(await usage()).toEqual({ [a]: { limit: 'keys', percent: 85 } });
    expect(connectorStateNoticeOf(await usage())).toEqual({ limit: 'keys', percent: 85, owner: 'app' });

    answer = async () => ok({ result: { landed: 0, more: false }, state: Array.from({ length: 300 }, (_, i) => ({ key: `seen:${i}`, value: null })) });
    await sweep();
    expect(connectorStateNoticeOf(await usage())).toBeNull();

    // An app unbound while its state is near full: nothing calls it again, so the unbind drops its notice.
    answer = keep(1900);
    await sweep();
    expect(connectorStateNoticeOf(await usage())).toEqual({ limit: 'keys', percent: 95, owner: 'app' });
    await verticalConnectorInspector(deps(), PROVIDER, { tenantId: t, vertical: SLUG, scopeId: a }).unbindScope(host, row, a);
    expect(connectorStateNoticeOf(await usage())).toBeNull();
  });

  it('answers a probe that cannot run as a probe, without calling, when the stored state is over the cap', async () => {
    const big = 'x'.repeat(300 * 1024);
    await host.admin.putConnectorState(row.id, verticalConnectorStateKey(null, 'one'), big);
    await host.admin.putConnectorState(row.id, verticalConnectorStateKey(null, 'two'), big);
    const inspector = verticalConnectorInspector(deps(), PROVIDER, { tenantId: t, vertical: SLUG, scopeId: null });
    expect(await inspector.probe(host, row)).toMatchObject({ ok: false, refused: false, error: expect.stringMatching(/^the probe could not run: the app's connector stopped: it would keep 6\d\d KiB of state for this connection, over the 512 KiB it may keep\./) });
    expect(calls).toEqual([]);
    expect(await lastErrorOf(row.id)).toMatch(/^the app's connector stopped: it would keep 6\d\d KiB of state for this connection/);
  });

  it('says a state name is too long, in the tenant\'s words and without the name, where the whole answer could not be read', async () => {
    await bind(a);
    // A name over the 200 characters it used to be, and within the 1,024 bytes an object key may have, is kept.
    const kept = `seen:/clients/${'deep/'.repeat(120)}contract.pdf`;
    answer = async () => ok({ result: { landed: 0, more: false }, state: [{ key: kept, value: 1 }] });
    expect((await verticalConnectorSweeper(deps(), row)(host, row.id, { fetch: FETCH })).failed).toEqual([]);
    expect(await stateAt(a, kept)).toBe(1);

    const path = `seen:/clients/${'deep/'.repeat(210)}contract.pdf`;
    answer = async () => ok({ result: { landed: 0, more: false }, state: [{ key: path, value: 1 }] });
    const swept = await verticalConnectorSweeper(deps(), row)(host, row.id, { fetch: FETCH });
    const line = `the app's connector stopped: it sent a state name of ${path.length.toLocaleString('en-US')} bytes for one app it is bound to, over the 1,024 a name may have. Nothing it sent was kept; the app's maker has to make the connector use shorter names.`;
    expect(swept.failed).toEqual([expect.objectContaining({ scopeId: a, error: line })]);
    expect(await lastErrorOf(row.id)).toBe(line);
    expect(JSON.stringify(swept)).not.toContain('contract.pdf');
  });

  it("grants a connection exactly what its vertical's serving version declares, whatever the caller asks", async () => {
    const version = async (grants: string[]) => {
      const id = ulid();
      await host.admin.publishVersion(
        staff,
        await heldVersion({
          id, verticalSlug: SLUG, version: `1.0.${id.toLowerCase()}`, manifestDigest: `m-${id}`,
          permissionDigest: 'p', migrationDigest: 'g', deploymentRef: `script-${id.toLowerCase()}`,
          manifestJson: JSON.stringify({ connectors: [declare({ grants, events: [], dispatches: false })] }),
        }),
      );
      await host.admin.admitVersion(staff, id);
      return id;
    };
    const declarationOf = (provider: string, context: { tenantId: typeof t; vertical: string }) =>
      resolveVerticalConnectorTarget(verticalConnectorReadsOf(host, staff), { ...context, scopeId: null, provider });
    const upsert = (provider: string) =>
      relayConnectionUpsert(
        host,
        staff,
        { tenantId: t, scopeId: b, provider, secret: { token: 'new' }, grants: ['docs:land', 'docs:extra'], createdBy: 'someone' },
        { declarationOf },
      );
    const held = async () => (await host.connectionGrantsInScope(t, b)).filter((g) => g.connectionId === row.id).map((g) => g.permission).sort();
    const v1 = await version(['docs:land']);
    await host.admin.promoteVersion(staff, SLUG, 'prod', v1);

    expect((await upsert(PROVIDER)).granted).toEqual(['docs:land']);
    expect(await held()).toEqual(['docs:land']);
    // A push that widens the grants takes effect only once its version serves.
    const v2 = await version(['docs:land', 'docs:extra']);
    await upsert(PROVIDER);
    expect(await held()).toEqual(['docs:land']);
    await host.admin.promoteVersion(staff, SLUG, 'prod', v2);
    expect((await upsert(PROVIDER)).granted).toEqual(['docs:land', 'docs:extra']);
    expect(await held()).toEqual(['docs:extra', 'docs:land']);

    // A host that resolves no declaration grants nothing it cannot read.
    await expect(
      relayConnectionUpsert(host, staff, { tenantId: t, scopeId: b, provider: PROVIDER, secret: { token: 'x' }, grants: ['docs:extra'], createdBy: 'someone' }),
    ).rejects.toMatchObject({ status: 503 });
    await expect(upsert('acme.other')).rejects.toMatchObject({ status: 409, message: `version ${v2} of '${SLUG}' does not declare the connector 'acme.other'` });
    expect(await host.admin.listConnections(staff, { tenantId: t, provider: 'acme.other' })).toEqual([]);
  });

  it('connects a connector that needs no credential with every field left empty, and refuses an empty secret otherwise (#3855)', async () => {
    const FEED = 'acme.feed';
    const upsert = (fields: VerticalConnectorDeclaration['fields']) =>
      relayConnectionUpsert(
        host,
        staff,
        { tenantId: t, scopeId: b, provider: FEED, secret: {}, createdBy: 'someone' },
        { declarationOf: async () => ({ declaration: declare({ provider: FEED, fields }) }) },
      );
    const name = { key: 'name', label: 'Name', secret: false } as const;

    await expect(upsert([{ ...name, optional: true }, { key: 'token', label: 'Token', secret: false }])).rejects.toMatchObject({
      status: 400,
      message: `invalid connection relay request: secret — secret must not be empty: '${FEED}' declares a field that is not optional`,
    });
    expect(await host.admin.listConnections(staff, { tenantId: t, provider: FEED })).toEqual([]);

    expect((await upsert([{ ...name, optional: true }])).created).toBe(true);
    expect((await host.admin.openConnection(t, SLUG, FEED))?.secret).toEqual({});
  });

  describe('a routed event, drained', () => {
    const INSTALL = { kind: 'app', forkedFrom: null };
    const LIVE = { scope: 'active', tenant: 'active' } as const;
    const event = (marker: string, over: Record<string, unknown> = {}) => ({
      id: ulid(),
      type: 'docs.requested',
      schemaVersion: 1,
      occurredAt: NOW,
      tenantId: t,
      scopeId: a,
      actor: { system: 'docs' },
      entity: { entityType: 'doc', entityId: ulid() },
      piiClass: 'none',
      payload: { marker },
      ...over,
    });
    const intent = (kind: string, payload: unknown): PlatformRequest => ({
      id: platformRequestId.parse(ulid()),
      kind,
      payload,
      requestedBy: principalId.parse(ulid()),
      status: 'pending',
      attempts: 0,
      lastError: null,
      result: null,
      requestedAt: NOW as PlatformRequest['requestedAt'],
      settledAt: null,
    });
    const drain = async (
      pending: PlatformRequestEntry[],
      withHook: boolean,
      scope: ScopeId = a,
      deliveryPath?: Parameters<typeof drainScopePlatformRequests>[1]['deliveryPath'],
    ) => {
      const settled = new Map<string, { status: string; lastError?: string | null; result?: unknown }>();
      const client = {
        listPlatformRequests: async () => pending,
        settlePlatformRequest: async (_t: unknown, _s: unknown, id: string, o: { status: string; lastError?: string | null; result?: unknown }) => void settled.set(id, o),
      } as unknown as Pick<VerticalClient, 'listPlatformRequests' | 'settlePlatformRequest'>;
      const handler = verticalConnectorDispatchHandler(deps());
      await drainScopePlatformRequests(
        client,
        { tenantId: t, scopeId: scope, vertical: SLUG, scope: INSTALL, lifecycle: LIVE, ...(deliveryPath ? { deliveryPath } : {}) },
        { 'connector:scrive': async () => ({ status: 'done' }) },
        withHook ? { handlerFor: (kind) => (kind.startsWith('connector:') && kind.includes('.') ? handler : undefined) } : {},
      );
      return settled;
    };

    it.each(['broker-kick', 'drain'] as const)('records %s on a settled vertical connector delivery', async (deliveryPath) => {
      await bind(a);
      answer = async () => ok();
      const routed = event('delivered');
      const requested = intent(`connector:${PROVIDER}`, { executorId: PROVIDER, event: routed });

      const settled = await drain([requested], true, a, deliveryPath);

      expect(settled.get(requested.id)).toMatchObject({
        status: 'done',
        result: { eventId: routed.id, deliveryPath },
      });
    });

    it('settles a delivery done, a refusal failed, a retryable failure pending, and refuses a forged stamp', async () => {
      await bind(a);
      await host.admin.putConnectorState(row.id, verticalConnectorStateKey(a, 'n'), 1);
      answer = async (request) => {
        const marker = request.role === 'dispatch' ? (request.event.payload as { marker: string }).marker : '';
        if (marker === 'ok') return ok({ state: [{ key: 'n', value: 2 }] });
        return { status: 200, body: { ok: false, refused: marker === 'refuse', error: `box said no (${marker})`, uses: [] } };
      };
      const kind = `connector:${PROVIDER}`;
      const delivered = intent(kind, { executorId: PROVIDER, event: event('ok') });
      const refused = intent(kind, { executorId: PROVIDER, event: event('refuse') });
      const retry = intent(kind, { executorId: PROVIDER, event: event('retry') });
      const forged = intent(kind, { executorId: PROVIDER, event: event('ok', { scopeId: b }) });
      const firstParty = intent('connector:scrive', {});

      const settled = await drain([delivered, refused, retry, forged, firstParty], true);

      expect(settled.get(delivered.id)).toMatchObject({ status: 'done' });
      expect(settled.get(refused.id)).toMatchObject({ status: 'failed', lastError: expect.stringContaining('box said no (refuse)') });
      expect(settled.get(retry.id)).toMatchObject({ status: 'pending', lastError: 'box said no (retry)' });
      expect(settled.get(forged.id)).toMatchObject({ status: 'failed', lastError: expect.stringMatching(/is not the drained scope/) });
      expect(settled.get(firstParty.id)).toMatchObject({ status: 'done' }); // the record still wins
      expect(calls).toHaveLength(3);
      expect(calls[0]!.request).toMatchObject({ role: 'dispatch', scopeId: a, binding: { scopeId: a }, state: [{ key: 'n', value: 1 }] });
      expect(await stateAt(a, 'n')).toBe(2);

      // Without the hook, a dotted kind is an unknown kind, as before.
      const bare = await drain([intent(kind, { executorId: PROVIDER, event: event('ok') })], false);
      expect([...bare.values()]).toEqual([expect.objectContaining({ status: 'failed', lastError: `no handler for platform-request kind '${kind}'` })]);
    });

    // #3377: a vertical's failed answer may carry the status and who refused (vertical-host's runner
    // fills them). Behind `failureFacts` the status settles the event as a first-party dispatch's does
    // (#618); who refused is never taken from the vertical. Off, today's path exactly.
    describe('a failure the vertical answers, with its status (#3377)', () => {
      const kind = `connector:${PROVIDER}`;
      const failing = (facts: Record<string, unknown>, error = 'box said no') => async () => ({ status: 200, body: { ok: false, refused: false, error, uses: [], ...facts } });
      const dispatchWith = (failureFacts: boolean) =>
        verticalConnectorDispatchHandler({ ...deps(), ...(failureFacts ? { failureFacts: true } : {}) })(
          { tenantId: t, scopeId: a, vertical: SLUG } as never,
          intent(kind, { executorId: PROVIDER, event: event('x') }),
        );

      it("settles a non-retryable 4xx final and the provider's, and retries a 5xx, behind the switch", async () => {
        await bind(a);
        answer = failing({ status: 409, origin: 'provider' });
        expect(await dispatchWith(true)).toMatchObject({
          status: 'failed',
          error: expect.stringMatching(/box said no — a client error acme\.box will refuse identically on retry/),
          failure: { origin: 'provider', code: null, permission: null },
        });
        answer = failing({ status: 503, origin: 'provider' });
        await expect(dispatchWith(true)).rejects.toMatchObject({ name: 'ConnectorCallFailed', status: 503 });
      });

      it('never lets a vertical make the operator view say the platform refused', async () => {
        await bind(a);
        answer = failing({ status: 403, origin: 'platform', code: 'permission_denied', permission: 'docs:land' }, 'permission denied: docs:land');
        const settled = await dispatchWith(true);
        expect(settled).toMatchObject({ status: 'failed', failure: { origin: 'unknown', code: null, permission: null } });
        expect((settled as { error: string }).error).not.toMatch(/refused by this platform/);
      });

      it('is off by default, and off settles exactly as before: a failure that is no refusal is retried', async () => {
        await bind(a);
        answer = failing({ status: 409, origin: 'provider' });
        const thrown = await dispatchWith(false).then(() => null, (e: unknown) => e);
        expect(thrown).toBeInstanceOf(Error);
        expect(thrown).toMatchObject({ name: 'Error', message: 'box said no' });
        expect(thrown).not.toHaveProperty('status');
        const pending = intent(kind, { executorId: PROVIDER, event: event('x') });
        expect((await drain([pending], true)).get(pending.id)).toMatchObject({ status: 'pending', lastError: 'box said no' });
      });
    });

    it("defers a dispatch while a sweep holds the scope's state lease, settling nothing, and delivers it once the lease is free", async () => {
      await bind(a);
      const lease = 'vc:sweep:' + a;
      await host.admin.putConnectorState(row.id, lease, { holder: 'sweep', until: new Date(Date.parse(NOW) + 60_000).toISOString() });
      answer = async () => ok({ state: [{ key: 'n', value: 1 }] });
      const pending = intent(`connector:${PROVIDER}`, { executorId: PROVIDER, event: event('ok') });

      // Deferred: not tried, so not settled, and the drain counts no attempt against it.
      expect((await drain([pending], true)).has(pending.id)).toBe(false);
      expect(calls).toEqual([]);

      await host.admin.putConnectorState(row.id, lease, null);
      expect((await drain([pending], true)).get(pending.id)).toMatchObject({ status: 'done' });
      expect(await stateAt(a, 'n')).toBe(1);
      expect(await host.admin.getConnectorState(row.id, lease)).toBeNull(); // given back
    });

    it("hands a scope's event its own connection once that is bound there, else the tenant's, never another scope's (#2732)", async () => {
      await bind(a);
      const ofA = connectionId.parse(ulid());
      await host.admin.createConnection(staff, {
        id: ofA, tenantId: t, vertical: SLUG, provider: PROVIDER, label: 'own', secret: { password: 'own' }, ownerScopeId: a,
      });
      answer = async () => ok({});
      const kind = `connector:${PROVIDER}`;
      const dispatchFrom = (s: ScopeId) => drain([intent(kind, { executorId: PROVIDER, event: event('ok', { scopeId: s }) })], true, s);

      // A's own connection, not bound on A, does not shadow the tenant's bound one.
      await dispatchFrom(a);
      await host.admin.putConnectorState(ofA, verticalConnectorBindingKey(a), { scopeId: a, operation: 'docs/land', permission: LAND, options: {}, declared: {}, boundAt: NOW });
      await dispatchFrom(a);
      await dispatchFrom(b);

      expect(calls.map((c) => (c.request as { connection: { id: string } }).connection.id)).toEqual([row.id, ofA, row.id]);
    });

    describe("a scope's several connections of one provider (#4854)", () => {
      const kind = `connector:${PROVIDER}`;
      const own = async (scope: ScopeId, bound: boolean) => {
        const id = connectionId.parse(ulid());
        await host.admin.createConnection(staff, { id, tenantId: t, vertical: SLUG, provider: PROVIDER, label: `own ${id}`, externalAccountRef: `account-${id}`, secret: { token: id }, ownerScopeId: scope });
        if (bound) {
          await host.admin.putConnectorState(id, verticalConnectorBindingKey(scope), { scopeId: scope, operation: 'docs/land', permission: LAND, options: {}, declared: {}, boundAt: NOW });
        }
        return id;
      };
      const naming = (connection?: string) => intent(kind, { executorId: PROVIDER, event: event('ok', connection ? { payload: { marker: 'ok', connectionId: connection } } : {}) });
      const used = () => calls.map((c) => (c.request as { connection: { id: string } }).connection.id);

      it('delivers through the one bound, which an unbound own connection never shadows, and through the one the event names of several', async () => {
        answer = async () => ok({});
        const unbound = await own(a, false);
        const first = await own(a, true);
        // An account changed: the old connection stays live and unbound, beside the new one.
        expect((await drain([naming()], true)).size).toBe(1);
        const second = await own(a, true);
        const named = naming(second);

        expect((await drain([named], true)).get(named.id)).toMatchObject({ status: 'done' });
        expect(used()).toEqual([first, second]);
        expect(used()).not.toContain(unbound);
      });

      it("sends an event naming none, from a scope with five of its own bound (two in error), exactly as before #4854, and warns with the app and the count", async () => {
        answer = async () => ok({});
        const bound = [];
        for (let i = 0; i < 5; i++) bound.push(await own(a, true));
        for (const id of bound.slice(3)) await host.admin.recordConnectionUse(id, { ok: false, error: 'the provider refused the token' });
        expect((await host.admin.listConnections(staff, { tenantId: t, ownerScopeId: a })).map((c) => c.status).sort()).toEqual(['active', 'active', 'active', 'error', 'error']);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const unnamed = naming();

        // Before #4854 too: none of the scope's own is chosen, so the event goes through the tenant's connection.
        expect((await drain([unnamed], true)).get(unnamed.id)).toMatchObject({ status: 'done' });
        expect(used()).toEqual([row.id]);

        expect(warn).toHaveBeenCalledWith(expect.stringContaining(`app '${SLUG}' has 5 of its own '${PROVIDER}' connections bound to scope ${a}`));
      });

      it("refuses alike an event naming an unknown, revoked, unbound or another scope's connection, and admits the tenant's one bound on the scope", async () => {
        answer = async () => ok({});
        await bind(a);
        const revoked = await own(a, true);
        await host.admin.revokeConnection(staff, revoked);
        const unbound = await own(a, false);
        const ofB = await own(b, true);
        const unknown = connectionId.parse(ulid());
        const refused = [revoked, unbound, ofB, unknown].map(naming);
        const tenants = naming(row.id);

        const settled = await drain([...refused, tenants], true);

        for (const r of refused) {
          const { event: e } = r.payload as { event: { id: string; payload: { connectionId: string } } };
          expect(settled.get(r.id)).toMatchObject({
            status: 'failed',
            lastError: `event ${e.id} names connection ${e.payload.connectionId}, which is not a '${PROVIDER}' connection bound to scope ${a}`,
          });
        }
        expect(settled.get(tenants.id)).toMatchObject({ status: 'done' });
        expect(used()).toEqual([row.id]);
      });
    });

    it("sends an environment's event through its own bound connection alone: never the tenant's, and nothing without its own (#3530 step 6)", async () => {
      // B stands in for a named environment's scope; the tenant's connection is bound on it too, as
      // nothing but a planted row could make it, so a fallback to it would be seen.
      await bind(b);
      answer = async () => ok({});
      const kind = `connector:${PROVIDER}`;
      const handler = verticalConnectorDispatchHandler(deps());
      const fromB = async (reach: ConnectionReach | undefined, kinds: string[] = [kind]) => {
        const pending = kinds.map((k) => intent(k, { executorId: PROVIDER, event: event('ok', { scopeId: b }) }));
        const settled = new Map<string, { status: string; lastError?: string | null }>();
        await drainScopePlatformRequests(
          {
            listPlatformRequests: async () => pending,
            settlePlatformRequest: async (_t: unknown, _s: unknown, id: string, o: { status: string; lastError?: string | null }) => void settled.set(id, o),
          } as unknown as Pick<VerticalClient, 'listPlatformRequests' | 'settlePlatformRequest'>,
          { tenantId: t, scopeId: b, vertical: SLUG, scope: { kind: 'preview', forkedFrom: a }, lifecycle: LIVE, ...(reach ? { reach } : {}) },
          { 'connector:scrive': async () => ({ status: 'done' }) },
          { handlerFor: (k) => (k === kind ? handler : undefined), ownConnectionKind: (k) => k === kind },
        );
        return pending.map((p) => settled.get(p.id));
      };

      // No choice made: inert, as every preview.
      expect(await fromB(undefined)).toEqual([expect.objectContaining({ status: 'failed', lastError: INERT_SCOPE_REASON })]);
      expect(await fromB('none')).toEqual([expect.objectContaining({ status: 'failed', lastError: INERT_SCOPE_REASON })]);
      // Given its own but none bound: refused, and the tenant's bound connection is not used.
      expect(await fromB('own')).toEqual([expect.objectContaining({ status: 'failed', lastError: expect.stringContaining("an environment never uses the tenant's") })]);
      expect(calls).toEqual([]);

      // Its own, bound on it: the event goes through that connection, and only that one.
      const ofB = connectionId.parse(ulid());
      await host.admin.createConnection(staff, { id: ofB, tenantId: t, vertical: SLUG, provider: PROVIDER, label: 'sandbox', secret: { token: 'sandbox' }, ownerScopeId: b });
      await host.admin.putConnectorState(ofB, verticalConnectorBindingKey(b), { scopeId: b, operation: 'docs/land', permission: LAND, options: {}, declared: {}, boundAt: NOW });
      expect(await fromB('own')).toEqual([expect.objectContaining({ status: 'done' })]);
      expect(calls.map((c) => (c.request as { connection: { id: string; secret: unknown } }).connection)).toEqual([expect.objectContaining({ id: ofB, secret: { token: 'sandbox' } })]);

      // D-93 Q4: answered from a recording, the call carries it and is admitted no egress host.
      const recorded = { environment: 'sandbox', recording: { version: 1 as const, scrubbed: true, calls: [] } };
      const openConnection = host.admin.openConnection;
      vi.spyOn(host.admin, 'openConnection').mockImplementation(async (tenant, vertical, provider, account, owner, options) => {
        const open = await openConnection(tenant, vertical, provider, account, owner, options);
        return open && options?.recorded ? { ...open, recorded } : open;
      });
      expect(await fromB('own')).toEqual([expect.objectContaining({ status: 'done' })]);
      expect(calls[1]).toMatchObject({ target: { hosts: [] }, request: { role: 'dispatch', connection: { id: ofB, recorded } } });
      expect((calls[0] as { target: { hosts: string[] } }).target.hosts).toEqual(['box.example']);

      // Every other kind it raises stays inert, a first-party connector's dispatch included.
      expect(await fromB('own', ['connector:scrive', 'send-email'])).toEqual([
        expect.objectContaining({ status: 'failed', lastError: INERT_SCOPE_REASON }),
        expect.objectContaining({ status: 'failed', lastError: INERT_SCOPE_REASON }),
      ]);
    });
  });

  it("answers where a connection's credential may be sent from its running version, naming a secret field it binds to no host (D-81, #3640)", async () => {
    declaration = declare({
      fields: [
        { key: 'user', label: 'User', secret: false },
        { key: 'token', label: 'Token', secret: true, sentTo: { hosts: ['box.example'], methods: ['GET', 'POST'] } },
        { key: 'legacy', label: 'Legacy key', secret: true },
      ],
    });
    const api = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticalConnectorInspector: (provider, context) => verticalConnectorInspector(deps(), provider, context),
    });
    const read = await api.request(`/tenants/${t}/connections/${row.id}/credential-hosts`, { headers: { [DEV_ACTOR_HEADER]: staff } });
    expect(await read.json()).toEqual({ enforced: true, fields: [{ field: 'token', hosts: ['box.example'], methods: ['GET', 'POST'] }], unbound: ['legacy'] });
    expect(calls).toEqual([]);
  });

  it('routes a dotted provider’s inspection to the fallback, the record first, and 501s without either', async () => {
    const fallback: ConnectionInspector = {
      probe: async () => ({ ok: true, refused: false, accountRef: 'from-fallback', accountLabel: null, facts: [], error: null }),
      probeCandidate: async () => ({ ok: false, refused: true, accountRef: null, accountLabel: null, facts: [], error: 'fallback refused it' }),
      bindScope: async (_h, _row, target) => ({ ...target, boundAt: NOW }),
    };
    const contexts: unknown[] = [];
    const app = (connectionInspectors?: Record<string, ConnectionInspector>, withHook = true) =>
      createControlPlaneApi({
        host,
        authenticate: UNSAFE_devPlatformActorAuth(),
        ...(connectionInspectors ? { connectionInspectors } : {}),
        ...(withHook ? { verticalConnectorInspector: (_provider: string, context: unknown) => (contexts.push(context), fallback) } : {}),
        verticalConnectorDeclaration: async () => ({ declaration: { grants: [] } }),
      });
    const req = (api: ReturnType<typeof app>, path: string, method: string, body?: unknown) =>
      api.request(path, { method, headers: { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const verify = `/tenants/${t}/connections/${row.id}/verify`;

    expect(await (await req(app(), verify, 'POST')).json()).toMatchObject({ accountRef: 'from-fallback' });
    expect(contexts).toEqual([{ tenantId: t, vertical: SLUG, scopeId: null }]);
    const record = { probe: async () => ({ ok: true, refused: false, accountRef: 'from-record', accountLabel: null, facts: [], error: null }) };
    expect(await (await req(app({ [PROVIDER]: record }), verify, 'POST')).json()).toMatchObject({ accountRef: 'from-record' });
    expect((await req(app(undefined, false), verify, 'POST')).status).toBe(501);

    // The staff binding door passes a dotted provider's options through to its connector.
    const bound = await req(app(), `/tenants/${t}/connections/${row.id}/bindings/${a}`, 'PUT', { operation: 'docs/land', permission: LAND, folder: 'Inbox' });
    expect(bound.status).toBe(200);
    expect(await bound.json()).toMatchObject({ folder: 'Inbox', scopeId: a });

    // The connect-time gate asks the fallback, with the vertical this directory derived.
    contexts.length = 0;
    const created = await req(app(), `/tenants/${t}/connections`, 'POST', { scopeId: b, provider: PROVIDER, secret: { token: 'new' }, createdBy: 'someone' });
    expect(created.status).toBe(422);
    expect(contexts).toEqual([{ tenantId: t, vertical: SLUG, scopeId: b }]);
  });
});

/**
 * Which version's declaration a call runs and which deployment it goes to (§6.3, §6.4), decided
 * from directory and registry records alone — the reads are plain values here.
 */
describe('running versions with a credential bound to no host (D-81, #3640)', () => {
  const field = (key: string, sentTo?: { hosts: string[] }) => ({ key, label: key, secret: true, ...(sentTo ? { sentTo } : {}) });
  const declared = (provider: string, fields: ReturnType<typeof field>[]) =>
    verticalConnectorDeclaration.parse({ provider, label: 'Box', description: '', fields, grants: [], events: [], sweeps: true, binds: false, dispatches: false });

  it('names each version that runs, once with every place it runs, whose connector holds a secret naming no host, and one it cannot read', async () => {
    const stored: Record<string, Awaited<ReturnType<Parameters<typeof unboundConnectorVersions>[0]['connectors']>>> = {
      v1: { kind: 'connectors', rows: [declared('acme.box', [field('token'), field('pin', { hosts: [] })]), declared('acme.fax', [field('key', { hosts: ['fax.example'] })])] },
      v2: { kind: 'connectors', rows: [declared('acme.box', [field('token', { hosts: ['box.example'] })])] },
      v3: { kind: 'unreadable', reason: 'not json' },
      v4: { kind: 'none' },
    };
    const read: string[] = [];
    const entries = await unboundConnectorVersions(
      {
        serving: async (v) => (v === 'docs' ? { versionId: 'v2', earlier: [{ versionId: 'v1' }] } : null),
        channels: async (v) => (v === 'docs' ? [{ channel: 'beta', versionId: 'v3' }, { channel: 'prod', versionId: 'v2' }, { channel: 'old', versionId: 'v1' }] : [{ channel: 'prod', versionId: 'v4' }]),
        connectors: async (v, id) => (read.push(`${v}@${id}`), stored[id]!),
      },
      ['docs', 'plain'],
    );
    expect(entries).toEqual([
      { vertical: 'docs', versionId: 'v1', runs: ['serving (earlier major)', 'old'], connectors: [{ provider: 'acme.box', fields: ['token'] }] },
      { vertical: 'docs', versionId: 'v3', runs: ['beta'], connectors: [], unreadable: 'not json' },
    ]);
    expect(read).toEqual(['docs@v2', 'docs@v1', 'docs@v3', 'plain@v4']);
  });
});

describe('resolveVerticalConnectorTarget', () => {
  const T = tenantId.parse(ulid());
  const S = scopeId.parse(ulid());
  const SLUG = 'acme-docs';
  const declared = (provider: string) =>
    verticalConnectorDeclaration.parse({
      provider, label: 'Box', description: '', fields: [{ key: 'token', label: 'Token', secret: true }],
      grants: [], events: [], sweeps: true, binds: false, dispatches: false,
    });
  /** v1 (the scope's pin) declares the connector, v2 (served, prod) too, v3 does not. */
  const reads = (over: { scope?: Record<string, unknown> | null; serving?: { ref: string; versionId: string } | null; prod?: string | null; reach?: ConnectionReach } = {}): VerticalConnectorReads => ({
    reach: async () => over.reach ?? 'none',
    scope: async () => (over.scope === null ? undefined : ({ status: 'active', vertical: SLUG, kind: 'app', forkedFrom: null, verticalVersionId: 'v1', servingRef: null, ...over.scope } as never)),
    serving: async () => (over.serving === undefined ? { ref: 'serving-script', versionId: 'v2' } : over.serving),
    prodVersionId: async () => (over.prod === undefined ? 'v2' : over.prod),
    version: async (_slug, id) => ({ v1: { deploymentRef: 'script-v1', outbound: ['v1.example'] }, v2: { deploymentRef: 'script-v2', outbound: ['v2.example'] }, v3: { deploymentRef: 'script-v3', outbound: null } })[id as 'v1'],
    connectors: async (_slug, id) => (id === 'v3' ? { kind: 'none' } : { kind: 'connectors', rows: [declared('acme.box')] }),
  });
  const resolve = (r: VerticalConnectorReads, scope: ScopeId | null, provider = 'acme.box', connectionOwner?: string | null) =>
    resolveVerticalConnectorTarget(r, { tenantId: T, vertical: SLUG, scopeId: scope, provider, ...(connectionOwner !== undefined ? { connectionOwner } : {}) });
  const target = async (r: VerticalConnectorReads, scope: ScopeId | null) => {
    const out = await resolve(r, scope);
    if ('refused' in out) throw new Error(out.refused);
    return out.target;
  };

  it("runs a scoped call in the scope's own running version, not the one the vertical serves", async () => {
    // Pinned to v1 on its version's own script, while the vertical serves v2.
    expect(await target(reads(), S)).toEqual({ deploymentRef: 'script-v1', slug: SLUG, tenantId: T, scopeId: S, hosts: ['v1.example'] });
    // On the serving script, it runs what that script runs, there.
    expect(await target(reads({ scope: { servingRef: 'serving-script' } }), S)).toEqual({ deploymentRef: 'serving-script', slug: SLUG, tenantId: T, scopeId: S, hosts: ['v2.example'] });
  });

  it.each(['provisioning', 'suspended', 'archiving', 'archived', 'reaped'])('refuses a %s scope in the lifecycle gate\'s words, after reading only the record', async (status) => {
    const r = reads({ scope: { status } });
    const scope = vi.spyOn(r, 'scope');
    expect(await resolve(r, S)).toEqual({ refused: `scope not active (status: ${status}): ${S}`, held: true });
    expect(scope).toHaveBeenCalledTimes(1);
  });

  it('runs a connection-level call in the serving version, else the prod channel’s', async () => {
    expect(await target(reads(), null)).toMatchObject({ deploymentRef: 'serving-script', scopeId: null, hosts: ['v2.example'] });
    expect(await target(reads({ serving: null, prod: 'v1' }), null)).toMatchObject({ deploymentRef: 'script-v1', hosts: ['v1.example'] });
  });

  it('refuses a preview, a fork, a foreign scope, and a version that does not declare the provider', async () => {
    for (const scope of [{ kind: 'preview' }, { forkedFrom: ulid() }]) {
      expect(await resolve(reads({ scope }), S)).toEqual({ refused: `scope ${S} is a preview or a fork, and those cause no outbound effects but through connections of their own` });
    }
    expect(await resolve(reads({ scope: { vertical: 'other' } }), S)).toMatchObject({ refused: expect.stringContaining('is not an install of') });
    expect(await resolve(reads({ scope: { verticalVersionId: 'v3' } }), S)).toEqual({ refused: `version v3 of '${SLUG}' does not declare the connector 'acme.box'` });
    expect(await resolve(reads(), S, 'acme.other')).toEqual({ refused: `version v1 of '${SLUG}' does not declare the connector 'acme.other'` });
  });

  it("calls into an environment given connections of its own only through that scope's own connection, never the tenant's (#3530 step 6)", async () => {
    const env = { kind: 'preview', forkedFrom: ulid() };
    const refused = { refused: `scope ${S} is a preview or a fork, and those cause no outbound effects but through connections of their own` };
    // Its own connection, while the directory says it is an environment given its own: resolved.
    expect(await resolve(reads({ scope: env, reach: 'own' }), S, 'acme.box', S)).toMatchObject({ target: { deploymentRef: 'script-v1', scopeId: S } });
    // The tenant's connection (production's), another scope's, or no word on the connection: refused.
    for (const owner of [null, scopeId.parse(ulid()), undefined]) {
      expect(await resolve(reads({ scope: env, reach: 'own' }), S, 'acme.box', owner)).toEqual(refused);
    }
    // Its own connection, once the choice is taken back or for any other preview: refused.
    expect(await resolve(reads({ scope: env, reach: 'none' }), S, 'acme.box', S)).toEqual(refused);
    // An install is unchanged: the tenant's connection and its own both resolve, with no reach read.
    const installReads = { ...reads(), reach: async (): Promise<ConnectionReach> => { throw new Error('an install reads no reach'); } };
    expect(await resolve(installReads, S, 'acme.box', null)).toMatchObject({ target: { scopeId: S } });
  });
});
