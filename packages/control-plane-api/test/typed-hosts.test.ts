import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { assertAllowed, ulid, undeclaredOperations, webCryptoSecretBox, type FetchLike, type ModuleRegistration, type OperationHandler } from '@substrat-run/kernel';
import {
  moduleManifest,
  permissionKey,
  platformActorId,
  platformRequestId,
  principalId,
  scopeId,
  tenantId,
  VERTICAL_CONNECTOR_HOST_KEY,
  verticalConnectorBindingKey,
  verticalConnectorDeclaration,
  verticalConnectorStateKey,
  sourceHeaderCheckKey,
  type Connection,
  type ConnectorCallRequest,
  type PlatformRequest,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import {
  createControlPlaneApi,
  DEV_ACTOR_HEADER,
  relayConnectionUpsert,
  TYPED_HOST_DOOR_REFUSAL,
  UNSAFE_devPlatformActorAuth,
  verticalConnectorDispatchHandler,
  verticalConnectorInspector,
  verticalConnectorPresigner,
  verticalConnectorProcessor,
  verticalConnectorSweeper,
  verticalConnectorUploader,
  type TypedHostDoor,
  type VerticalConnectorDeps,
  type VerticalConnectorTarget,
} from '../src/index.js';

/**
 * The address a connection's customer types in (D-98, #4846), the control plane's half: it is saved only
 * from a door a person types into and only when it passes the rule, each new one is counted, a change is
 * logged with both hosts, and a call carries a host only for the connection that holds it.
 */
describe("the address of a customer's own server", () => {
  const PROVIDER = 'acme.files';
  const SLUG = 'acme-docs';
  const LAND = permissionKey.parse('docs:land');
  const NOW = '2026-06-15T12:00:00.000Z';
  const OWN = ['substrat.run', 'substrat.net'];
  const FETCH = (() => Promise.reject(new Error('unused'))) as unknown as FetchLike;
  const A = 'https://files-a.example.com/bucket';
  const B = 'https://files-b.example.com/bucket';

  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  let one: { t: TenantId; s: ScopeId };
  let two: { t: TenantId; s: ScopeId };
  let calls: { target: VerticalConnectorTarget; request: ConnectorCallRequest }[];
  let declares: { reaches?: true; sweepsConnection?: true; presign?: true; process?: true; upload?: 'signed' | 'unsigned' };
  let attempts: TenantId[];
  let left: number;

  const docs: ModuleRegistration = {
    manifest: moduleManifest.parse({
      id: '@acme/docs',
      version: '1.0.0',
      kernelContract: '^0.0.1',
      permissions: [{ key: 'docs:land', description: 'land a document' }],
      events: { emits: [], consumes: [] },
      migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
      attachmentTargets: [],
      entitlementKey: 'docs',
    }),
    ...undeclaredOperations('a test fixture standing in for the landing operation', {
      'docs/land': (async (ctx) => {
        assertAllowed(await ctx.check(LAND));
        return { ok: true };
      }) as OperationHandler<never, unknown>,
    }),
  };

  const declaration = () =>
    verticalConnectorDeclaration.parse({
      provider: PROVIDER,
      label: 'Files',
      description: 'A file store.',
      fields: [
        { key: 'endpoint', label: 'Address', secret: false, ...(declares.reaches ? { reaches: true } : {}) },
        { key: 'token', label: 'Token', secret: true },
        ...(declares.upload === 'signed'
          ? [
              { key: 'keyId', label: 'Access key id', secret: true, sentTo: { hosts: [] }, injectAs: { as: 'sigv4' } },
              { key: 'secretKey', label: 'Secret key', secret: true, sentTo: { hosts: [] }, injectAs: { as: 'sigv4' } },
              { key: 'region', label: 'Region', secret: false, optional: true },
            ]
          : []),
      ],
      grants: ['docs:land'],
      events: ['docs.requested'],
      sweeps: true,
      binds: true,
      dispatches: true,
      ...(declares.sweepsConnection ? { sweepsConnection: true } : {}),
      ...(declares.presign
        ? { presign: { scheme: 's3-sigv4', urlStyle: 'path', ...(declares.upload === 'signed' ? { signing: { accessKeyId: 'keyId', secretAccessKey: 'secretKey', region: 'region' } } : {}) } }
        : {}),
      ...(declares.process ? { process: { tasks: ['extract-text'] } } : {}),
      ...(declares.upload
        ? {
            upload: {
              limits: { singlePutMaxBytes: 5 * 2 ** 30, partMinBytes: 5 * 2 ** 20, partMaxBytes: 5 * 2 ** 30, maxParts: 10_000, maxObjectBytes: 5 * 2 ** 40, uniformParts: false },
              conditionalCreate: true,
            },
          }
        : {}),
    });
  const deps = (over: Partial<VerticalConnectorDeps> = {}): VerticalConnectorDeps => ({
    host,
    actor: staff,
    now: () => NOW,
    typedHosts: OWN,
    resolve: async ({ tenantId: t, scopeId: scope }) => ({
      declaration: declaration(),
      target: { deploymentRef: 'ref', slug: SLUG, tenantId: t, scopeId: scope, hosts: ['api.files.example'] },
    }),
    call: async (target, request) => {
      calls.push({ target, request });
      const result = {
        'probe-candidate': { ok: true },
        probe: { ok: true },
        bind: { options: {} },
        sweep: { landed: 0, more: false },
        'sweep-connection': { scopes: [], more: false },
        presign: { ok: false, refused: 'gone' },
        'presign-sample': { itemId: null },
        process: { ok: false, refused: 'gone' },
      }[request.role as string];
      return { status: 200, body: { ok: true, result: result ?? null, state: [], uses: [] } };
    },
    ...over,
  });
  const door: TypedHostDoor = {
    platformDomains: OWN,
    attempt: async (t) => {
      if (left <= 0) return false;
      left -= 1;
      attempts.push(t);
      return true;
    },
  };
  const save = (who: { t: TenantId; s: ScopeId }, secret: Record<string, string>, over: object = {}, through = deps()) =>
    relayConnectionUpsert(
      host,
      staff,
      { tenantId: who.t, scopeId: who.s, provider: PROVIDER, secret, createdBy: 'a-person' },
      {
        declarationOf: async () => ({ declaration: declaration() }),
        probeCandidate: async (provider, typed, context) => verticalConnectorInspector(through, provider, context).probeCandidate(typed),
        typedHosts: door,
        ...over,
      },
    );
  const rowOf = async (who: { t: TenantId }): Promise<Connection> => (await host.admin.listConnections(staff, { tenantId: who.t }))[0]!;
  const inspect = (who: { t: TenantId }, through: VerticalConnectorDeps) =>
    verticalConnectorInspector(through, PROVIDER, { tenantId: who.t, vertical: SLUG, scopeId: null });
  const probe = async (who: { t: TenantId }, through = deps()) => inspect(who, through).probe(host, await rowOf(who));
  const bound = async (who: { t: TenantId; s: ScopeId }) =>
    host.admin.putConnectorState((await rowOf(who)).id, verticalConnectorBindingKey(who.s), { scopeId: who.s, operation: 'docs/land', permission: LAND, options: {}, declared: {}, boundAt: NOW });
  const sent = () => calls.map((c) => c.target.connectionHost);
  const changes = async (who: { t: TenantId }) =>
    (await host.admin.auditLog(staff, { tenantId: who.t }))
      .filter((e) => e.action === 'createConnection' || e.action === 'updateConnectionSecret')
      .map((e) => [(e.before as { typedHost?: string } | null)?.typedHost, (e.after as { typedHost?: string }).typedHost]);

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'typed-hosts-'));
    calls = [];
    attempts = [];
    left = 20;
    declares = { reaches: true };
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)) });
    host.registerModule(docs);
    await host.admin.registerVertical(staff, { slug: SLUG, name: 'Acme Docs', source: 'builtin' });
    const team = async () => {
      const t = tenantId.parse(ulid());
      const s = scopeId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'Acme' });
      await host.admin.grantEntitlement(staff, t, 'docs');
      await host.provisionScope(staff, { tenantId: t, scopeId: s, jurisdiction: 'eu', vertical: SLUG });
      await host.admin.activateScope(staff, t, s);
      return { t, s };
    };
    one = await team();
    two = await team();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  describe('a read link (#4315)', () => {
    const request = { itemId: 'reports/q3.pdf', method: 'GET' as const, expiresInSeconds: 60, respond: { contentType: 'application/pdf', contentDisposition: 'attachment; filename="q3.pdf"' } };
    const prepare = async (who: { t: TenantId; s: ScopeId }, through = deps()) => verticalConnectorPresigner(through)(await rowOf(who), who.s);

    it("carries its own connection's address and binding, and no connector state, never the other team's", async () => {
      declares = { reaches: true, presign: true };
      await save(one, { endpoint: A, token: 'a' });
      await save(two, { endpoint: B, token: 'b' });
      await Promise.all([bound(one), bound(two)]);
      await host.admin.putConnectorState((await rowOf(one)).id, verticalConnectorStateKey(one.s, 'cursor'), 'c1');
      calls = [];
      for (const [who, typed] of [[one, 'files-a.example.com'], [two, 'files-b.example.com']] as const) {
        const prepared = await prepare(who);
        expect(prepared).toMatchObject({ ok: true, typedHost: typed, presign: { scheme: 's3-sigv4', urlStyle: 'path' }, binding: { scopeId: who.s } });
        if (!prepared.ok) throw new Error('unprepared');
        expect(await prepared.sign(request)).toEqual({ ok: true, answer: { ok: false, refused: 'gone' } });
      }
      expect(calls.map((c) => [c.request.role, c.target.connectionHost])).toEqual([['presign', 'files-a.example.com'], ['presign', 'files-b.example.com']]);
      expect(calls[0]!.request).toMatchObject({ scopeId: one.s, binding: { scopeId: one.s }, request, state: [], connection: { secret: { endpoint: A } } });
    });

    it('calls nothing for a scope with no binding, a connector that declares no presign, or a connection with no typed address', async () => {
      declares = { reaches: true, presign: true };
      await save(one, { endpoint: A, token: 'a' });
      calls = [];
      expect(await prepare(one)).toEqual({ ok: false, why: 'disconnected' });
      await bound(one);
      declares = { reaches: true };
      expect(await prepare(one)).toEqual({ ok: false, why: 'unsupported' });
      declares = { reaches: true, presign: true };
      expect(await prepare(one, deps({ typedHosts: undefined }))).toEqual({ ok: false, why: 'unsupported' });
      expect(calls).toEqual([]);
    });
  });

  describe('an upload the platform signs (#4315, §18)', () => {
    const SECRET = 'platform-only/secret+key';
    const rooted = async (who: { t: TenantId; s: ScopeId }) =>
      host.admin.putConnectorState((await rowOf(who)).id, verticalConnectorBindingKey(who.s), {
        scopeId: who.s,
        operation: 'docs/land',
        permission: LAND,
        options: { fileSourceRoot: { bucket: 'archive', prefix: 'team' } },
        declared: {},
        boundAt: NOW,
      });
    // The one path the platform reaches a typed host by: the header check's sender (`sendToTypedHost`).
    const sending = () => {
      const sent: { url: string; auth: string | null; redirect: string }[] = [];
      const sourceHeaderCheck = {
        platformDomains: ['substrat.test'],
        now: () => Date.parse(NOW),
        fetch: async (url: string, init: { headers: Record<string, string>; redirect: string }) => (
          sent.push({ url, auth: init.headers.authorization ?? null, redirect: init.redirect }), new Response(null, { status: 404 })
        ),
      };
      return { sent, sourceHeaderCheck };
    };

    it('serves no upload a connector would sign itself, nor one where the control plane does not reach typed hosts itself', async () => {
      declares = { reaches: true, presign: true, upload: 'unsigned' };
      await save(one, { endpoint: A, token: 'a' });
      await rooted(one);
      const { sent, sourceHeaderCheck } = sending();
      expect(await verticalConnectorUploader(deps({ sourceHeaderCheck }))(await rowOf(one), one.s)).toEqual({ ok: false, why: 'unsupported' });
      declares = { reaches: true, presign: true, upload: 'signed' };
      await save(one, { endpoint: A, token: 'a', keyId: 'AKIDTEAM', secretKey: SECRET });
      expect(await verticalConnectorUploader(deps({ sourceHeaderCheck: undefined }))(await rowOf(one), one.s)).toEqual({ ok: false, why: 'unsupported' });
      expect([sent, calls.filter((c) => c.request.role === 'upload')]).toEqual([[], []]);
    });

    it('serves an upload from the sender alone, with the header check off (uploads on, presign off)', async () => {
      declares = { reaches: true, presign: true, upload: 'signed' };
      await save(one, { endpoint: A, token: 'a', keyId: 'AKIDTEAM', secretKey: SECRET });
      await rooted(one);
      const { sent, sourceHeaderCheck } = sending();
      const prepared = await verticalConnectorUploader(deps({ sourceHeaderCheck: undefined, typedHostSender: sourceHeaderCheck }))(await rowOf(one), one.s);
      expect(prepared.ok).toBe(true);
      if (prepared.ok) await prepared.call({ op: 'status', key: 'team/a.pdf', uploadId: null });
      expect(sent).toHaveLength(1);
    });

    it("makes the call itself, to its own connection's typed host, signed with a key no app code is handed", async () => {
      declares = { reaches: true, presign: true, upload: 'signed' };
      await save(one, { endpoint: A, token: 'a', keyId: 'AKIDTEAM', secretKey: SECRET });
      await rooted(one);
      calls = [];
      const { sent, sourceHeaderCheck } = sending();
      const prepared = await verticalConnectorUploader(deps({ sourceHeaderCheck }))(await rowOf(one), one.s);
      if (!prepared.ok) throw new Error('unprepared');
      expect(await prepared.call({ op: 'status', key: 'team/a.pdf', uploadId: null })).toEqual({ ok: true, answer: { ok: true, single: null } });
      const row = await rowOf(one);
      expect(sent).toEqual([
        {
          url: 'https://files-a.example.com/archive/team/a.pdf',
          auth: expect.stringMatching(/^AWS4-HMAC-SHA256 Credential=AKIDTEAM\/\d{8}\/us-east-1\/s3\/aws4_request, /),
          redirect: 'manual',
        },
      ]);
      // The app's worker was never called, and nothing it could read holds the secret.
      expect(calls).toEqual([]);
      expect(JSON.stringify([sent, prepared.binding, await host.admin.listConnectorState(row.id, '', { tenantId: one.t })])).not.toContain(SECRET);
    });
  });

  describe('a process call (#4315, §4.11)', () => {
    it("carries its own binding and request and no connector state, through the connection's exit; and calls nothing without a binding or a declared process", async () => {
      declares = { reaches: true, process: true };
      await save(one, { endpoint: A, token: 'a' });
      calls = [];
      const prepare = async () => verticalConnectorProcessor(deps())(await rowOf(one), one.s);
      expect(await prepare()).toEqual({ ok: false, why: 'disconnected' });
      await bound(one);
      calls = [];
      const prepared = await prepare();
      expect(prepared).toMatchObject({ ok: true, process: { tasks: ['extract-text'] }, binding: { scopeId: one.s } });
      if (!prepared.ok) throw new Error('unprepared');
      const request = { itemId: 'reports/q3.pdf', task: 'extract-text' };
      expect(await prepared.run(request)).toEqual({ ok: true, answer: { ok: false, refused: 'gone' } });
      expect(calls.map((c) => [c.request.role, c.target.connectionHost])).toEqual([['process', 'files-a.example.com']]);
      expect(calls[0]!.request).toMatchObject({ scopeId: one.s, binding: { scopeId: one.s }, request, state: [] });
      declares = { reaches: true };
      calls = [];
      expect(await prepare()).toEqual({ ok: false, why: 'unsupported' });
      expect(calls).toEqual([]);
    });
  });

  describe('the header check (#4315, §4.9)', () => {
    const checkNow = Date.parse(NOW);
    const signedFor = (r: { respond: { contentType: string; contentDisposition: string } }) => {
      const q = {
        'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
        'X-Amz-Credential': 'AKIDEXAMPLE/20260615/us-east-1/s3/aws4_request',
        'X-Amz-Date': '20260615T120000Z',
        'X-Amz-Expires': '60',
        'X-Amz-SignedHeaders': 'host',
        'X-Amz-Signature': 'a'.repeat(64),
        'response-content-type': r.respond.contentType,
        'response-content-disposition': r.respond.contentDisposition,
      };
      const query = Object.entries(q).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
      return {
        ok: true,
        resolved: { itemId: 'a.pdf', path: 'docs/a.pdf', size: 1, contentType: null, etag: null },
        url: `https://files-a.example.com/bucket/docs/a.pdf?${query}`,
        expiresAt: '2026-06-15T12:01:00.000Z',
      };
    };
    const signing = (over: Partial<VerticalConnectorDeps> = {}) => {
      const fetched: string[] = [];
      const through = deps({
        call: async (target, request) => {
          if (request.role !== 'presign-sample' && request.role !== 'presign' && request.role !== 'probe') return deps().call(target, request);
          calls.push({ target, request });
          const result =
            request.role === 'probe' ? { ok: true, accountRef: 'acct', accountLabel: 'Acme files', facts: [], error: null }
            : request.role === 'presign-sample' ? { itemId: 'a.pdf' }
            : signedFor(request.request);
          return { status: 200, body: { ok: true, result, state: [], uses: [] } };
        },
        sourceHeaderCheck: {
          platformDomains: OWN,
          now: () => checkNow,
          fetch: async (url) => {
            fetched.push(new URL(url).hostname);
            const q = new URL(url).searchParams;
            return { status: 206, type: 'basic', body: null, headers: new Headers({ 'content-type': q.get('response-content-type')!, 'content-disposition': q.get('response-content-disposition')! }) };
          },
        },
        ...over,
      });
      return { through, fetched };
    };
    const rooted = async (who: { t: TenantId; s: ScopeId }) =>
      host.admin.putConnectorState((await rowOf(who)).id, verticalConnectorBindingKey(who.s), {
        scopeId: who.s, operation: 'docs/land', permission: LAND, options: { fileSourceRoot: { bucket: 'bucket', prefix: 'docs' } }, declared: {}, boundAt: NOW,
      });
    // Path-style links name the typed host itself, so each team's record sits under its own address.
    const stored = async (who: { t: TenantId }) =>
      host.admin.getConnectorState((await rowOf(who)).id, sourceHeaderCheckKey(who === one ? 'files-a.example.com' : 'files-b.example.com'), { tenantId: who.t });

    it('runs when the connection is tested, on its first bound folder and its own address, and tells the person', async () => {
      declares = { reaches: true, presign: true };
      await save(one, { endpoint: A, token: 'a' });
      await save(two, { endpoint: B, token: 'b' });
      await rooted(one);
      calls = [];
      const { through, fetched } = signing();
      const probed = await probe(one, through);
      if (!probed.ok) throw new Error(probed.error);
      expect(probed).toMatchObject({ ok: true, facts: [{ label: 'Files open in a browser', value: expect.stringMatching(/^yes/) }] });
      expect(calls.map((c) => c.request.role)).toEqual(['probe', 'presign-sample', 'presign']);
      expect(fetched).toEqual(['files-a.example.com']);
      expect(await stored(one)).toEqual({ host: 'files-a.example.com', checkedAt: NOW, outcome: 'verified' });
      expect((await stored(two)) ?? null).toBeNull();
    });

    it('runs when a folder is bound, and never fails the bind', async () => {
      declares = { reaches: true, presign: true };
      await save(one, { endpoint: A, token: 'a' });
      calls = [];
      const { through, fetched } = signing();
      await inspect(one, through).bindScope(host, await rowOf(one), { tenantId: one.t, scopeId: one.s, vertical: SLUG, operation: 'docs/land', permission: LAND } as never);
      // This binding names no root, so the check refuses to sign a read and records why; the bind stands.
      expect(calls.map((c) => c.request.role)).toEqual(['bind', 'presign-sample']);
      expect(fetched).toEqual([]);
      expect(await stored(one)).toEqual({ host: 'files-a.example.com', checkedAt: NOW, outcome: 'refused' });
    });

    it('runs for no connector that does not sign, and nowhere the switch leaves it out', async () => {
      await save(one, { endpoint: A, token: 'a' });
      await rooted(one);
      declares = { reaches: true };
      const { through, fetched } = signing();
      await probe(one, through);
      declares = { reaches: true, presign: true };
      await probe(one, signing({ sourceHeaderCheck: undefined }).through);
      expect(fetched).toEqual([]);
      expect((await stored(one)) ?? null).toBeNull();
    });
  });

  describe('a call', () => {
    const dispatch = async (who: { t: TenantId; s: ScopeId }, through = deps()) => {
      const event = {
        id: ulid(), type: 'docs.requested', schemaVersion: 1, occurredAt: NOW, tenantId: who.t, scopeId: who.s,
        actor: { system: 'docs' }, entity: { entityType: 'doc', entityId: ulid() }, piiClass: 'none', payload: {},
      };
      const request = {
        id: platformRequestId.parse(ulid()), kind: `connector:${PROVIDER}`, payload: { executorId: PROVIDER, event }, requestedBy: principalId.parse(ulid()),
        status: 'pending', attempts: 0, lastError: null, result: null, requestedAt: NOW, settledAt: null,
      } as unknown as PlatformRequest;
      return verticalConnectorDispatchHandler(through)({ tenantId: who.t, scopeId: who.s, vertical: SLUG }, request);
    };
    const sweep = async (who: { t: TenantId }, through = deps()) => {
      const row = await rowOf(who);
      return verticalConnectorSweeper(through, row)(host, row.id, { fetch: FETCH });
    };
    const ROLES: [ConnectorCallRequest['role'], (who: { t: TenantId; s: ScopeId }, through?: VerticalConnectorDeps) => Promise<unknown>][] = [
      ['probe', probe],
      ['bind', async (who, through = deps()) =>
        inspect(who, through).bindScope(host, await rowOf(who), { tenantId: who.t, scopeId: who.s, vertical: SLUG, operation: 'docs/land', permission: LAND } as never)],
      ['sweep', sweep],
      ['sweep-connection', async (who, through) => ((declares.sweepsConnection = true), sweep(who, through))],
      ['dispatch', dispatch],
    ];

    it.each(ROLES)('for a %s carries the address of its own connection, never the other team\'s', async (role, make) => {
      await save(one, { endpoint: A, token: 'a' });
      await save(two, { endpoint: B, token: 'b' });
      await Promise.all([bound(one), bound(two)]);
      calls = [];
      await Promise.all([make(one), make(two)]);
      expect(calls.map((c) => c.request.role)).toEqual([role, role]);
      const at = (who: { t: TenantId }) => calls.find((c) => c.target.tenantId === who.t)!;
      expect(at(one).target).toMatchObject({ connectionHost: 'files-a.example.com', hosts: ['api.files.example'] });
      expect(at(two).target).toMatchObject({ connectionHost: 'files-b.example.com', hosts: ['api.files.example'] });
      expect(at(one).request).toMatchObject({ connection: { secret: { endpoint: A } } });
    });

    it('that tries a typed credential carries the address it was typed with', async () => {
      await save(one, { endpoint: A, token: 'a' });
      expect(calls.map((c) => [c.request.role, c.target.connectionHost])).toEqual([['probe-candidate', 'files-a.example.com']]);
    });

    it('carries none, the trial included, where this control plane sends none', async () => {
      const off = deps({ typedHosts: undefined });
      await save(one, { endpoint: A, token: 'a' }, {}, off);
      await probe(one, off);
      expect(calls.map((c) => [c.request.role, 'connectionHost' in c.target])).toEqual([['probe-candidate', false], ['probe', false]]);
    });

    it('carries none for an address the app saved itself before its version declared the field', async () => {
      declares = {};
      await save(one, { endpoint: A, token: 'a' }, { typedHosts: undefined });
      declares = { reaches: true };
      await probe(one);
      expect(sent()).toEqual([undefined, undefined]);
      // Typed in again by a person, it is carried.
      await save(one, { endpoint: A, token: 'a' });
      await probe(one);
      expect(sent().at(-1)).toBe('files-a.example.com');
    });

    it('carries none once the version no longer declares the field', async () => {
      await save(one, { endpoint: A, token: 'a' });
      declares = {};
      await probe(one);
      expect(sent().at(-1)).toBeUndefined();
    });

    it('carries none with a credential opened before the address was changed', async () => {
      await save(one, { endpoint: A, token: 'a' });
      const row = await rowOf(one);
      const before = (await host.admin.openConnection(one.t, SLUG, PROVIDER))!;
      await save(one, { endpoint: B, token: 'b' });
      vi.spyOn(host.admin, 'openConnection').mockResolvedValue(before);
      await verticalConnectorInspector(deps(), PROVIDER, { tenantId: one.t, vertical: SLUG, scopeId: null }).probe(host, row);
      expect(calls.at(-1)!.request).toMatchObject({ connection: { secret: { endpoint: A } } });
      expect(sent().at(-1)).toBeUndefined();
    });

    it('carries none for a connection answered from a recording, which reaches no host at all', async () => {
      await save(one, { endpoint: A, token: 'a' });
      const open = (await host.admin.openConnection(one.t, SLUG, PROVIDER))!;
      vi.spyOn(host.admin, 'openConnection').mockResolvedValue({ ...open, recorded: { environment: 'staging', recording: null } });
      await probe(one);
      expect(calls.at(-1)!.target).toMatchObject({ hosts: [] });
      expect(sent().at(-1)).toBeUndefined();
    });

    it('is never made for a connection that was disconnected', async () => {
      await save(one, { endpoint: A, token: 'a' });
      const row = await rowOf(one);
      await host.admin.revokeConnection(staff, row.id);
      calls = [];
      expect(await verticalConnectorInspector(deps(), PROVIDER, { tenantId: one.t, vertical: SLUG, scopeId: null }).probe(host, row)).toMatchObject({ ok: false });
      expect(calls).toEqual([]);
    });
  });

  describe('saving it', () => {
    const nothingHappened = async () => {
      expect(await host.admin.listConnections(staff, { tenantId: one.t })).toEqual([]);
      expect(calls).toEqual([]);
    };

    it("is refused on a door that is not a person's, such as the app's own route, before anything is sent", async () => {
      await expect(save(one, { endpoint: A, token: 'a' }, { typedHosts: undefined })).rejects.toMatchObject({ status: 403, message: TYPED_HOST_DOOR_REFUSAL });
      // Leaving the address out is no way round it either: that would take it off a connection holding one.
      await expect(save(one, { token: 'a' }, { typedHosts: undefined })).rejects.toMatchObject({ status: 403 });
      await nothingHappened();
    });

    it.each([
      ['no address', {}, /not an address/],
      ['no scheme', { endpoint: 'files.example.com' }, /not an address/],
      ['http', { endpoint: 'http://files.example.com' }, /over https only/],
      ['another port', { endpoint: 'https://files.example.com:9000' }, /port 443 only/],
      ['an IP address', { endpoint: 'https://203.0.113.7' }, /is an IP address/],
      ["one of the platform's names", { endpoint: 'https://console.substrat.net' }, /the platform's own/],
      ['a sign-in', { endpoint: 'https://hunter2@files.example.com' }, /may not hold a user name/],
      ['a query', { endpoint: 'https://files.example.com/?sig=hunter2' }, /may not hold a '\?'/],
    ] as const)('is refused with %s, counting nothing and never repeating what was typed', async (_what, typed, says) => {
      const refused = await save(one, { ...typed, token: 'a' }).catch((e: unknown) => e as Error & { status: number });
      expect(refused).toMatchObject({ name: 'TypedAddressRefused', status: 400, message: expect.stringMatching(says) });
      expect((refused as Error).message).not.toContain('hunter2');
      expect(attempts).toEqual([]);
      await nothingHappened();
    });

    it('stops once the hour\'s new addresses are spent, before anything is sent, and never counts the one already held', async () => {
      left = 2;
      await save(one, { endpoint: A, token: 'a' });
      await save(one, { endpoint: A, token: 'a2' });
      await save(one, { endpoint: 'https://files-a.example.com/other', token: 'a3' });
      expect(attempts).toEqual([one.t]);
      await save(one, { endpoint: B, token: 'b' });
      calls = [];
      await expect(save(one, { endpoint: A, token: 'a' })).rejects.toMatchObject({ status: 429 });
      expect(calls).toEqual([]);
      expect((await host.admin.openConnection(one.t, SLUG, PROVIDER))?.secret).toEqual({ endpoint: B, token: 'b' });
      await save(one, { endpoint: B, token: 'b2' });
    });

    it('counts an attempt the provider refuses', async () => {
      const refusing = deps({ call: async () => ({ status: 200, body: { ok: false, refused: true, error: 'no', uses: [] } }) });
      await expect(save(one, { endpoint: A, token: 'a' }, {}, refusing)).rejects.toMatchObject({ status: 422 });
      expect(attempts).toEqual([one.t]);
      await nothingHappened();
    });

    it('changes it with everything typed in again, logging both hosts and neither the path nor the credential', async () => {
      await save(one, { endpoint: A, token: 'first-token' });
      await save(one, { endpoint: B });
      // Nothing of the old credential is kept: the first server's token never reaches the second.
      expect((await host.admin.openConnection(one.t, SLUG, PROVIDER))?.secret).toEqual({ endpoint: B });
      expect(await changes(one)).toEqual([[undefined, 'files-a.example.com'], ['files-a.example.com', 'files-b.example.com']]);
      const log = JSON.stringify(await host.admin.auditLog(staff, { tenantId: one.t }));
      expect(log).not.toContain('bucket');
      expect(log).not.toContain('first-token');
    });

    it('leaves a connector that declares none as it was: no door needed, nothing counted, read or logged', async () => {
      declares = {};
      const read = vi.spyOn(host.admin, 'getConnectorState');
      await save(one, { endpoint: 'http://10.0.0.1:9000', token: 'a' }, { typedHosts: undefined });
      await save(one, { endpoint: 'http://10.0.0.2:9000', token: 'b' });
      await probe(one);
      expect(attempts).toEqual([]);
      expect(read.mock.calls.filter(([, key]) => key === VERTICAL_CONNECTOR_HOST_KEY)).toEqual([]);
      expect(sent()).toEqual([undefined, undefined, undefined]);
      expect(await changes(one)).toEqual([[undefined, undefined], [undefined, undefined]]);
    });
  });

  it("is taken by the tenant's route only where the deployment hands it the door", async () => {
    const post = (typedHosts?: TypedHostDoor) =>
      createControlPlaneApi({
        host,
        authenticate: UNSAFE_devPlatformActorAuth(),
        verticalConnectorDeclaration: async () => ({ declaration: declaration() }),
        ...(typedHosts ? { typedHosts } : {}),
      }).request(`/tenants/${one.t}/connections`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [DEV_ACTOR_HEADER]: staff },
        body: JSON.stringify({ scopeId: one.s, provider: PROVIDER, secret: { endpoint: A, token: 'a' }, createdBy: 'a-person' }),
      });
    expect((await post()).status).toBe(403);
    expect((await post(door)).status).toBe(200);
    expect(await changes(one)).toEqual([[undefined, 'files-a.example.com']]);
  });
});
