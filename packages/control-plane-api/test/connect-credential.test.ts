import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { mountPlatformSurface, type VerticalScopeHost } from '@substrat-run/vertical-host';
import {
  CONNECTION_CREDENTIAL_REFUSED,
  CONNECTION_CREDENTIAL_STORED,
  connectionId,
  moduleManifest,
  permissionKey,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  verticalConnectorDeclaration,
  type ConnectCredentialRequest,
  type PlatformRequest,
} from '@substrat-run/contracts';
import {
  assertAllowed,
  requestConnectCredential,
  ulid,
  undeclaredOperations,
  webCryptoSecretBox,
  type ConsumerHandler,
  type OperationHandler,
} from '@substrat-run/kernel';
import {
  connectCredentialDrainHandler,
  openConnectCredentialForm,
  relayConnectionUpsert,
  TypedAddressRefused,
  submitConnectCredentialForm,
  VerticalClient,
  type ConnectCredentialDeps,
} from '../src/index.js';

/**
 * The write-only door (#3374 decision (b), broker RFC §8, #3476): a pasted credential asked for by
 * WRITING. The vertical's operation writes a `connect-credential` intent; the platform's form reads it
 * out of the scope, takes the value, and seals it with the upsert relay's own core. What is under test
 * is that the value reaches the connection store and nothing else, that the requester is the kernel's
 * stamp, and that the request is bound to its scope, spent once, and refused with an event.
 */

type Env = { PLATFORM_SECRET: string };
const SECRET = 'platform-secret-value-32-bytes-min';
const MANAGE = permissionKey.parse('files:connect');
const RETURN = 'https://files.acme.example/settings';
const PASTED = 'pasted-value-that-must-never-rest-in-the-clear';
const FIELDS = [{ key: 'apiKey', label: 'API key', secret: true }];
const REFUSED = 'refused-value-a-provider-quotes-back';

const filesMod = {
  manifest: moduleManifest.parse({
    id: '@test/files',
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [{ key: 'files:connect', description: 'connect the file store' }],
    events: { emits: [], consumes: [CONNECTION_CREDENTIAL_STORED, CONNECTION_CREDENTIAL_REFUSED].map((type) => ({ type, schemaVersion: 1 })) },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey: 'files',
  }),
  migrations: [{ version: '0001-init', sql: 'CREATE TABLE heard (type TEXT NOT NULL, payload TEXT NOT NULL)' }],
  ...undeclaredOperations('a test fixture, built to drive the host rather than declared', {
    'files/connect': (async (ctx, input: ConnectCredentialRequest) => {
      assertAllowed(await ctx.check(MANAGE));
      return requestConnectCredential(ctx, input);
    }) as OperationHandler<never, unknown>,
    'files/heard': ((ctx) => ctx.sql.query<{ type: string; payload: string }>('SELECT type, payload FROM heard')) as OperationHandler<never, unknown>,
  }),
  consumers: Object.fromEntries(
    [CONNECTION_CREDENTIAL_STORED, CONNECTION_CREDENTIAL_REFUSED].map((type) => [
      type,
      ((ctx, event) => {
        ctx.sql.exec('INSERT INTO heard (type, payload) VALUES (?, ?)', [event.type, JSON.stringify(event.payload)]);
      }) as ConsumerHandler,
    ]),
  ),
};

/** Every byte under `dir`, as text: where a value in the clear would be found if anything kept it. */
function everyByteUnder(dir: string): string {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .map((f) => join(dir, f))
    .filter((f) => statSync(f).isFile())
    .map((f) => readFileSync(f).toString('latin1'))
    .join('\n');
}

describe('a pasted credential asked for by writing (#3476)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let client: VerticalClient;
  const staff = platformActorId.parse(ulid());
  const actor = platformActorId.parse(ulid());
  const t1 = tenantId.parse(ulid());
  const s1 = scopeId.parse(ulid());
  const sibling = scopeId.parse(ulid());
  const preview = scopeId.parse(ulid());
  const clerk = principalId.parse(ulid());
  const probed: string[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-connect-credential-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)) });
    host.registerModule(filesMod);
    await host.admin.createTenant(staff, { id: t1, slug: `files-${ulid().toLowerCase()}`, name: 'Files' });
    await host.admin.grantEntitlement(staff, t1, 'files');
    await host.admin.defineRole(staff, t1, { key: 'clerk', permissions: [MANAGE], source: 'vertical' });
    for (const s of [s1, sibling]) {
      await host.provisionScope(staff, { tenantId: t1, scopeId: s, vertical: 'files-app' });
      await host.admin.activateScope(staff, t1, s);
      await host.admin.assignRole(staff, { principalId: clerk, roleKey: 'clerk', node: { tenantId: t1, scopeId: s } });
    }
    await host.provisionScope(staff, { tenantId: t1, scopeId: preview, vertical: 'files-app', kind: 'preview' });
    await host.admin.activateScope(staff, t1, preview);
    await host.admin.assignRole(staff, { principalId: clerk, roleKey: 'clerk', node: { tenantId: t1, scopeId: preview } });
    await host.admin.bindHostname(staff, { hostname: 'files.acme.example', tenantId: t1, scopeId: s1, surface: 'app', region: null, canonical: true });

    const app = new Hono<{ Bindings: Env }>();
    mountPlatformSurface<Env>(app, {
      platformSecret: (env) => env.PLATFORM_SECRET,
      hostFor: () => host as unknown as VerticalScopeHost,
      roles: [],
      ownerRoleKey: 'clerk',
    });
    client = new VerticalClient({
      fetch: ((input: RequestInfo, init?: RequestInit) => app.request(input, init, { PLATFORM_SECRET: SECRET })) as typeof fetch,
      platformSecret: SECRET,
    });
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const ask = async (request: ConnectCredentialRequest, s = s1): Promise<string> =>
    (await host.getScope(clerk, t1, s)).invoke<string>('files/connect', request);
  const intent = async (id: string) => (await host.listPlatformRequestHistory(t1, s1)).find((r) => r.id === id) as PlatformRequest;
  const heard = async () => (await host.getScope(clerk, t1, s1)).invoke<{ type: string; payload: string }[]>('files/heard', {});

  const deps = (over: Partial<ConnectCredentialDeps> = {}): ConnectCredentialDeps => ({
    host,
    actor,
    clientFor: async () => client,
    pasteable: (provider) => provider === 'acme-files',
    upsert: (body) =>
      relayConnectionUpsert(host, actor, body, {
        probeCandidate: async (_provider, secret) => {
          probed.push(secret.apiKey ?? '');
          // A refusal that quotes what it was sent, as a provider's answer may.
          return secret.apiKey?.startsWith('refused-')
            ? { ok: false, refused: true, error: `acme-files refused key ${secret.apiKey}`, checkedAt: new Date().toISOString(), accountRef: null }
            : { ok: true, checkedAt: new Date().toISOString(), accountRef: 'acct-1', account: 'Acme' };
        },
      }),
    ...over,
  });
  const ids = (requestId: string, s = s1) => ({ tenantId: t1, scopeId: s, requestId });
  const values = (apiKey: string) => new Map([['apiKey', apiKey]]);

  it('stores the value as the person who asked, and the value rests nowhere but sealed', async () => {
    const id = await ask({ provider: 'acme-files', fields: FIELDS, label: 'File store', subjectRef: 'files', returnUrl: RETURN });
    expect(await openConnectCredentialForm(deps(), ids(id))).toEqual({ kind: 'form', provider: 'acme-files', label: 'File store', fields: FIELDS });
    // A form spends nothing.
    expect((await intent(id)).status).toBe('pending');

    const answer = await submitConnectCredentialForm(deps(), ids(id), values(`  ${PASTED}  `));
    expect(answer).toEqual({ kind: 'stored', location: `${RETURN}?subjectRef=files` });
    expect(probed.at(-1)).toBe(PASTED);

    const [row] = await host.admin.listConnections(staff, { tenantId: t1, vertical: 'files-app', provider: 'acme-files' });
    // The kernel's stamp, not anything the vertical said.
    expect(row).toMatchObject({ createdBy: clerk, label: 'File store' });
    expect((await host.admin.openConnection(t1, 'files-app', 'acme-files'))?.secret).toEqual({ apiKey: PASTED });

    const settled = await intent(id);
    expect(settled).toMatchObject({ status: 'done', result: { connectionId: row!.id, created: true } });
    expect((await heard()).map((h) => [h.type, JSON.parse(h.payload)])).toContainEqual([
      CONNECTION_CREDENTIAL_STORED,
      { request: id, provider: 'acme-files', connectionId: row!.id, created: true, code: null, status: null },
    ]);
    expect(everyByteUnder(dir)).not.toContain(PASTED);

    // Spent: a second submission finds nothing.
    expect(await submitConnectCredentialForm(deps(), ids(id), values(PASTED))).toMatchObject({ kind: 'refused', refusal: 'connect_unknown' });
  });

  it('stores nothing when the provider refuses the value, says so with an event, and keeps its answer out of the scope', async () => {
    const id = await ask({ provider: 'acme-files', fields: FIELDS, returnUrl: RETURN });
    const before = (await host.admin.openConnection(t1, 'files-app', 'acme-files'))?.secret;
    expect(await submitConnectCredentialForm(deps(), ids(id), values(REFUSED))).toEqual({
      kind: 'refused',
      refusal: 'connect_credential_refused',
      status: 422,
      location: `${RETURN}?error=connect_credential_refused`,
    });
    expect((await host.admin.openConnection(t1, 'files-app', 'acme-files'))?.secret).toEqual(before);
    // The probe's answer quoted the value; the row says the platform's sentence, with the code beside it.
    expect(await intent(id)).toMatchObject({
      status: 'failed',
      lastError: 'not stored: the check of the credential typed into the form failed',
      failure: { origin: 'platform', code: expect.any(String) },
    });
    expect((await heard()).map((h) => [h.type, JSON.parse(h.payload)])).toContainEqual([
      CONNECTION_CREDENTIAL_REFUSED,
      { request: id, provider: 'acme-files', connectionId: null, created: null, code: expect.any(String), status: 422 },
    ]);
    expect(everyByteUnder(dir)).not.toContain(REFUSED);
  });

  it.each([
    // A settle that fails transiently is tried again, and the event lands with it.
    ['a transient failure', Object.assign(new Error('reset'), { status: 503 }), 'event'],
    // Only an app whose surface refuses to parse the event (a 400) has the row settled without it.
    ['a parse refusal', Object.assign(new Error('bad request'), { status: 400 }), 'no event'],
  ] as const)('after %s of the event-bearing settle, settles the row %s', async (_what, error, outcome) => {
    const id = await ask({ provider: 'acme-files', fields: FIELDS });
    const sent: boolean[] = [];
    const flaky = {
      getPendingPlatformRequest: (t: typeof t1, s: typeof s1, id: string) => client.getPendingPlatformRequest(t, s, id),
      settlePlatformRequest: async (...args: Parameters<VerticalClient['settlePlatformRequest']>) => {
        sent.push(args[3].event !== undefined);
        if (sent.length === 1) throw error;
        return client.settlePlatformRequest(...args);
      },
    };
    expect(await submitConnectCredentialForm(deps({ clientFor: async () => flaky }), ids(id), values(PASTED))).toMatchObject({ kind: 'stored' });
    expect(sent).toEqual(outcome === 'event' ? [true, true] : [true, false]);
    expect((await intent(id)).status).toBe('done');
    const events = (await heard()).filter((h) => JSON.parse(h.payload).request === id);
    expect(events.map((h) => h.type)).toEqual(outcome === 'event' ? [CONNECTION_CREDENTIAL_STORED] : []);
  });

  it('settles a request as stored when its settle was lost after the credential was stored, expired or with the setting off', async () => {
    const id = await ask({ provider: 'acme-files', fields: FIELDS, ttlSeconds: 60 });
    const deaf = {
      getPendingPlatformRequest: (t: typeof t1, s: typeof s1, id: string) => client.getPendingPlatformRequest(t, s, id),
      settlePlatformRequest: async () => {
        throw Object.assign(new Error('reset'), { status: 503 });
      },
    };
    expect(await submitConnectCredentialForm(deps({ clientFor: async () => deaf }), ids(id), values(PASTED))).toMatchObject({ kind: 'stored' });
    const request = await intent(id);
    expect(request.status).toBe('pending');

    const later = { now: () => Date.now() + 61_000 };
    expect(await openConnectCredentialForm(deps(later), ids(id))).toEqual({ kind: 'stored', location: null });
    const ctx = { tenantId: t1, scopeId: s1, vertical: 'files-app' };
    expect(await connectCredentialDrainHandler({ host, actor, ...later })(ctx, request)).toMatchObject({
      status: 'done',
      event: { type: CONNECTION_CREDENTIAL_STORED, payload: { request: id, connectionId: expect.any(String) } },
    });
  });

  // A scope that is not an install: a preview reads reach `none`; a named environment given connections
  // of its own reads `own`, which only its switch admits, whether or not the drain has reached it.
  it.each([
    ['an environment with its own connections, its switch off', 'own', false, false],
    ['an environment with its own connections, its switch on', 'own', true, true],
    ['a preview, the switch on', 'none', true, false],
  ] as const)('opens the form for %s: %s', async (_what, reach, ownReach, opens) => {
    const id = await ask({ provider: 'acme-files', fields: FIELDS }, preview);
    const reading = new Proxy(host, {
      get: (target, key) =>
        key === 'admin'
          ? new Proxy(target.admin, {
              get: (admin, m) => (m === 'connectionReach' ? async () => reach : (Reflect.get(admin, m) as (...a: unknown[]) => unknown).bind(admin)),
            })
          : Reflect.get(target, key),
    });
    // The store is the relay core's, judged elsewhere: here only whether the gate lets the POST reach it.
    const stores: string[] = [];
    const scoped = deps({
      host: reading,
      ownReach,
      upsert: async (body) => {
        stores.push(body.provider);
        return { connectionId: connectionId.parse(ulid()), created: true } as Awaited<ReturnType<ConnectCredentialDeps['upsert']>>;
      },
    });
    const answer = await openConnectCredentialForm(scoped, ids(id, preview));
    expect(answer).toMatchObject(opens ? { kind: 'form' } : { kind: 'refused', refusal: 'connect_refused', status: 403 });
    const sent = await submitConnectCredentialForm(scoped, ids(id, preview), values(PASTED));
    expect(sent).toMatchObject(opens ? { kind: 'stored' } : { kind: 'refused', refusal: 'connect_refused', status: 403 });
    expect(stores).toEqual(opens ? ['acme-files'] : []);
    // Refused, it is spent by neither: settling it inert is the drain's.
    expect((await host.listPlatformRequestHistory(t1, preview)).find((r) => r.id === id)?.status).toBe(opens ? 'done' : 'pending');
  });

  it('shows the form again for a required field left empty, spending nothing', async () => {
    const id = await ask({ provider: 'acme-files', fields: FIELDS });
    expect(await submitConnectCredentialForm(deps(), ids(id), values('   '))).toMatchObject({ kind: 'form', error: 'missing' });
    expect((await intent(id)).status).toBe('pending');
  });

  it('shows the form again for an address that cannot be used, spending nothing (D-98)', async () => {
    const id = await ask({ provider: 'acme-files', fields: FIELDS });
    const refusing = deps({ upsert: async () => Promise.reject(new TypedAddressRefused('not this one')) });
    expect(await submitConnectCredentialForm(refusing, ids(id), values(PASTED))).toMatchObject({ kind: 'form', error: 'address' });
    expect((await intent(id)).status).toBe('pending');
  });

  it.each([
    ['a provider with a consent round, or one the platform does not run', { provider: 'fortnox', fields: FIELDS }, {}, 'connect_refused', 'failed'],
    ['a request past its expiry', { provider: 'acme-files', fields: FIELDS, ttlSeconds: 60 }, { now: () => Date.now() + 61_000 }, 'connect_expired', 'failed'],
  ] as const)('refuses %s', async (_what, request, over, refusal, status) => {
    const id = await ask(request);
    expect(await openConnectCredentialForm(deps(over), ids(id))).toMatchObject({ kind: 'refused', refusal });
    expect((await intent(id)).status).toBe(status);
  });

  it('asks only for the signing secret on a connector its consent round connects that also takes a webhook (#5269)', async () => {
    const id = await ask({ provider: 'acme.hub' });
    const declaration = verticalConnectorDeclaration.parse({
      provider: 'acme.hub',
      label: 'Hub',
      description: '',
      fields: [
        { key: 'accessToken', label: 'Access token', secret: true, sentTo: { hosts: ['api.hub.example'] }, injectAs: { as: 'bearer' } },
        { key: 'signingSecret', label: 'Webhook secret', secret: true, sentTo: { hosts: [] } },
        { key: 'org', label: 'Organisation', secret: false, optional: true },
      ],
      grants: [],
      events: [],
      sweeps: false,
      binds: false,
      dispatches: false,
      credential: 'injected',
      oauth: { authorizeUrl: 'https://hub.example/authorize', tokenUrl: 'https://hub.example/token', scopes: [], accessField: 'accessToken' },
      webhook: { scheme: 'github', secretField: 'signingSecret' },
    });
    const form = await openConnectCredentialForm(deps({ declarationOf: async () => ({ declaration }) }), ids(id));
    expect(form).toMatchObject({ kind: 'form', fields: [{ key: 'signingSecret' }] });
    expect(form.kind === 'form' && form.fields).toHaveLength(1);
  });

  it('finds a request only in the scope that wrote it', async () => {
    const id = await ask({ provider: 'acme-files', fields: FIELDS });
    expect(await openConnectCredentialForm(deps(), ids(id, sibling))).toMatchObject({ kind: 'refused', refusal: 'connect_unknown' });
    expect((await intent(id)).status).toBe('pending');
  });

  it('the drain leaves a fresh request to the form and settles an expired one', async () => {
    const id = await ask({ provider: 'acme-files', fields: FIELDS, ttlSeconds: 60 });
    const request = await intent(id);
    const ctx = { tenantId: t1, scopeId: s1, vertical: 'files-app' };
    expect(await connectCredentialDrainHandler({ host, actor })(ctx, request)).toEqual({ status: 'deferred' });
    expect(await connectCredentialDrainHandler({ host, actor, now: () => Date.now() + 61_000 })(ctx, request)).toMatchObject({
      status: 'failed',
      expected: true,
      event: { type: CONNECTION_CREDENTIAL_REFUSED, payload: { status: 410 } },
    });
  });
});
