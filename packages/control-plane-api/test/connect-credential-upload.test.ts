import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { mountPlatformSurface, type VerticalScopeHost } from '@substrat-run/vertical-host';
import {
  CONNECTION_SHARES_KEY,
  CONNECTOR_OAUTH_ACCESS_EXPIRES_KEY,
  CONNECTOR_OAUTH_REFRESH_KEY,
  CONNECTOR_OAUTH_REFRESH_LEASE_KEY,
  connectionId,
  SOURCE_CREDENTIAL_GENERATION_KEY,
  moduleManifest,
  permissionKey,
  platformActorId,
  principalId,
  scopeId,
  sourceBindingModeKey,
  sourceBindingModeOf,
  storedCredentialGeneration,
  tenantId,
  verticalConnectorBinding,
  verticalConnectorBindingKey,
  verticalConnectorDeclaration,
  type ConnectCredentialRequest,
  type Connection,
  type PlatformRequest,
  type ScopeId,
} from '@substrat-run/contracts';
import { assertAllowed, requestConnectCredential, ulid, undeclaredOperations, webCryptoSecretBox, type OperationHandler } from '@substrat-run/kernel';
import {
  openConnectCredentialForm,
  GENERATION_UNREADABLE,
  raiseCredentialGeneration,
  refreshConnectorOAuth,
  relayConnectionUpsert,
  setSourceBindingMode,
  submitConnectCredentialForm,
  VerticalClient,
  type ConnectCredentialDeps,
  type ConnectCredentialStored,
  type SourceBindingModeOptions,
  type SourceUploadPrepared,
} from '../src/index.js';
import { heldVersion } from './held-manifest.js';

/**
 * #4315: a connected folder is opened for uploads only in a submit that carries the connection's credential.
 * The platform's credential form asks the question when the key it takes rotates a connection bound in the
 * scope; whoever types the key may answer yes (B4), and every rotation leaves every folder of the connection
 * read unless that answer is given with it (B3). An app's server can drive the form, but it does not hold the
 * key. The connectors are made up: `acme.files` takes uploads signed with its own typed key; `acme.hub` is
 * connected by a consent round and takes its webhook secret typed.
 */

type Env = { PLATFORM_SECRET: string };
const SECRET = 'platform-secret-value-32-bytes-min';
const MANAGE = permissionKey.parse('files:manage');
const PROVIDER = 'acme.files';
const SLUG = 'files-app';
const BOUND_AT = '2026-12-01T00:00:00.000Z';
const nowhere = { hosts: [] };
const signed = { as: 'sigv4' } as const;
const LIMITS = { singlePutMaxBytes: 1 << 30, partMinBytes: 5 << 20, partMaxBytes: 1 << 30, maxParts: 100, maxObjectBytes: 1 << 30, uniformParts: false };

const files = verticalConnectorDeclaration.parse({
  provider: PROVIDER,
  label: 'Files',
  description: '',
  fields: [
    { key: 'read', label: 'Read key', secret: true, sentTo: nowhere },
    { key: 'id', label: 'Key id', secret: true, sentTo: nowhere, injectAs: signed },
    { key: 'key', label: 'Key', secret: true, sentTo: nowhere, injectAs: signed },
    { key: 'zone', label: 'Zone', secret: false },
  ],
  grants: [],
  events: [],
  sweeps: false,
  binds: true,
  dispatches: false,
  presign: { scheme: 's3-sigv4', urlStyle: 'path', signing: { accessKeyId: 'id', secretAccessKey: 'key', region: 'zone' } },
  upload: { limits: LIMITS, conditionalCreate: true },
});
/**
 * The same storage connected by a consent round: the round fills the token, a person types the webhook secret
 * and the signing key beside it, and the token half is kept from the round (C2). The contract refuses this
 * declaration today (`presign` needs a secret the code holds, `oauth` a credential it does not), so it is built
 * unparsed: it holds the form's own gates, which must not lean on that rule staying as it is.
 */
const roundFiles: typeof files = ({
  ...files,
  fields: [
    { key: 'accessToken', label: 'Access token', secret: true, sentTo: { hosts: ['api.files.example'] }, injectAs: { as: 'bearer' } },
    { key: 'signingSecret', label: 'Webhook secret', secret: true, sentTo: nowhere },
    { key: 'id', label: 'Key id', secret: true, sentTo: nowhere, injectAs: signed, optional: true },
    { key: 'key', label: 'Key', secret: true, sentTo: nowhere, injectAs: signed, optional: true },
    { key: 'zone', label: 'Zone', secret: false, optional: true },
  ],
  credential: 'injected',
  oauth: { authorizeUrl: 'https://files.example/authorize', tokenUrl: 'https://files.example/token', scopes: [], accessField: 'accessToken' },
  webhook: { scheme: 'github', secretField: 'signingSecret' },
}) as typeof files;
/** A key as a person types it; `n` tells one key from another. */
const key = (n: string) => new Map([['read', `r-${n}`], ['id', `i-${n}`], ['key', `k-${n}`], ['zone', 'z']]);

const filesMod = {
  manifest: moduleManifest.parse({
    id: '@test/files',
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [{ key: 'files:manage', description: 'manage the file store' }],
    events: { emits: [], consumes: [] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey: 'files',
  }),
  migrations: [],
  ...undeclaredOperations('a test fixture, built to drive the host rather than declared', {
    'files/ask-key': (async (ctx, input: ConnectCredentialRequest) => {
      assertAllowed(await ctx.check(MANAGE));
      return requestConnectCredential(ctx, input);
    }) as OperationHandler<never, unknown>,
  }),
};

describe('opening a folder for uploads with the credential itself (#4315)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let client: VerticalClient;
  const staff = platformActorId.parse(ulid());
  const actor = platformActorId.parse(ulid());
  const t1 = tenantId.parse(ulid());
  // The tenant's first scope, and a space of its own that holds the connection.
  const first = scopeId.parse(ulid());
  const space = scopeId.parse(ulid());
  const preview = scopeId.parse(ulid());
  const holder = principalId.parse(ulid());
  const colleague = principalId.parse(ulid());
  const outsider = principalId.parse(ulid());
  let conn: Connection;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-upload-credential-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)) });
    host.registerModule(filesMod);
    await host.admin.createTenant(staff, { id: t1, slug: `files-${ulid().toLowerCase()}`, name: 'Files' });
    await host.admin.grantEntitlement(staff, t1, 'files');
    await host.admin.defineRole(staff, t1, { key: 'clerk', permissions: [MANAGE], source: 'vertical' });
    await host.admin.registerVertical(staff, { slug: SLUG, name: 'Files', source: 'builtin' });
    for (const s of [first, space]) {
      await host.provisionScope(staff, { tenantId: t1, scopeId: s, vertical: SLUG });
      await host.admin.activateScope(staff, t1, s);
    }
    // The app lands the provider on request, so a space may hold a connection of its own.
    const version = ulid();
    await host.admin.publishVersion(staff, await heldVersion({
      id: version, verticalSlug: SLUG, version: `1.0.${version.toLowerCase()}`, manifestDigest: `m-${version}`, permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
      manifestJson: JSON.stringify({
        registry: {
          permissions: [{ key: MANAGE, description: 'manage the file store', declaredBy: ['@test/files'] }],
          roles: [],
          entityGrants: [],
          connections: [{ provider: PROVIDER, operation: 'files/land', permission: MANAGE, bind: 'on-request', declaredBy: ['@test/files'] }],
        },
      }),
    }));
    await host.admin.admitVersion(staff, version);
    for (const s of [first, space]) await host.admin.bindScopeVersion(staff, t1, s, version);
    await host.provisionScope(staff, { tenantId: t1, scopeId: preview, vertical: SLUG, kind: 'preview', forkedFrom: space } as never);
    await host.admin.activateScope(staff, t1, preview);
    for (const [who, s] of [[holder, space], [colleague, space], [outsider, first], [holder, preview]] as const) {
      await host.admin.assignRole(staff, { principalId: who, roleKey: 'clerk', node: { tenantId: t1, scopeId: s } });
    }
    const app = new Hono<{ Bindings: Env }>();
    mountPlatformSurface<Env>(app, { platformSecret: (env) => env.PLATFORM_SECRET, hostFor: () => host as unknown as VerticalScopeHost, roles: [], ownerRoleKey: 'clerk' });
    client = new VerticalClient({
      fetch: ((input: RequestInfo, init?: RequestInit) => app.request(input, init, { PLATFORM_SECRET: SECRET })) as typeof fetch,
      platformSecret: SECRET,
    });

    // The space's own connection, connected by `holder` through the form, then bound in the space.
    expect(await submitConnectCredentialForm(deps(), ids(await askKey(holder)), key('first'))).toMatchObject({ kind: 'stored' });
    [conn] = await host.admin.listConnections(staff, { tenantId: t1, vertical: SLUG, provider: PROVIDER });
    await host.admin.putConnectorState(
      conn!.id,
      verticalConnectorBindingKey(space),
      verticalConnectorBinding.parse({ scopeId: space, operation: 'files/land', permission: 'files:manage', options: { root: 'team' }, declared: {}, boundAt: BOUND_AT }),
      { tenantId: t1 },
    );
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** The made-up connector's uploader: the binding the directory holds, and its mode for the current credential. */
  const modes: SourceBindingModeOptions = {
    uploader: async (c, at): Promise<SourceUploadPrepared> => {
      const of = { tenantId: t1 };
      const bound = verticalConnectorBinding.safeParse(await host.admin.getConnectorState(c.id, verticalConnectorBindingKey(at), of));
      if (!bound.success) return { ok: false, why: 'disconnected' };
      return {
        ok: true,
        // The door builds keys under `fileSourceRoot` (its own rule, as on main); the form shows the connector's text.
        binding: { ...bound.data, options: { ...bound.data.options, fileSourceRoot: { bucket: 'box', prefix: '' } } },
        mode: sourceBindingModeOf(bound.data, await host.admin.getConnectorState(c.id, sourceBindingModeKey(at), of), await host.admin.getConnectorState(c.id, SOURCE_CREDENTIAL_GENERATION_KEY, of)),
        presign: {} as never,
        upload: { conditionalCreate: true } as never,
        typedHost: 'files.acme.example',
        call: (async () => ({ ok: false })) as never,
        land: async () => {},
      };
    },
    now: () => Date.now(),
  };

  /** The relay as the control plane runs it for the form: told the generation and whether the key is whole. */
  const store =
    (over: Parameters<typeof relayConnectionUpsert>[3] = {}) =>
    async (body: unknown): Promise<ConnectCredentialStored> => {
      let credential: ConnectCredentialStored['credential'];
      const stored = await relayConnectionUpsert(host, actor, body, {
        declarationOf: async () => ({ declaration: files }),
        probeCandidate: async () => ({ ok: true, refused: false, checkedAt: new Date().toISOString(), accountRef: null, accountLabel: null, facts: {}, error: null }) as never,
        scopeOwned: { proven: true, scopeOwnable: () => true, readLandings: (slug, v) => host.versionConnectionLandings(slug, v) },
        onCredential: (c) => {
          credential = c;
        },
        ...over,
      });
      return { ...stored, ...(credential ? { credential } : {}) };
    };
  function deps(over: Partial<ConnectCredentialDeps> = {}): ConnectCredentialDeps {
    return { host, actor, clientFor: async () => client, pasteable: () => false, declarationOf: async () => ({ declaration: files }), upsert: store(), sourceModes: modes, ...over };
  }
  function ids(requestId: string, s: ScopeId = space) {
    return { tenantId: t1, scopeId: s, requestId };
  }
  async function askKey(who: typeof holder, s: ScopeId = space): Promise<string> {
    return (await host.getScope(who, t1, s)).invoke<string>('files/ask-key', { provider: PROVIDER, owner: 'scope' });
  }
  const intent = async (id: string) => (await host.listPlatformRequestHistory(t1, space)).find((r) => r.id === id) as PlatformRequest;
  const mode = async () => (await modes.uploader(conn, space)) as Extract<SourceUploadPrepared, { ok: true }>;
  const generation = async () => storedCredentialGeneration.safeParse(await host.admin.getConnectorState(conn.id, SOURCE_CREDENTIAL_GENERATION_KEY, { tenantId: t1 }));
  /** A key and, when given, the answer to the question, posted with the binding the form showed. */
  const answer = (n: string, choice?: string) => new Map([...key(n), ...(choice ? [['_upload', choice] as const, ['_bound', BOUND_AT] as const] : [])]);
  /** The app's own server: no key, so it rotates with one it made up, through the relay or the form. */
  const appRelay = (n: string) => store()({ tenantId: t1, scopeId: space, provider: PROVIDER, secret: Object.fromEntries(key(n)), createdBy: holder, owner: 'scope' });

  beforeEach(async () => {
    // Read, for the credential the connection holds now.
    await host.admin.putConnectorState(conn.id, sourceBindingModeKey(space), null, { tenantId: t1 });
  });

  it("opens a non-default scope's folder for uploads by the person typing its key, the question asked with read checked", async () => {
    expect(conn.ownerScopeId).toBe(space);
    const id = await askKey(holder);
    expect(await openConnectCredentialForm(deps(), ids(id))).toMatchObject({
      kind: 'form',
      upload: { folder: 'root: team', current: 'read', conditionalCreate: true, mayAllowUploads: true },
    });
    expect(await submitConnectCredentialForm(deps(), ids(id), answer('real', 'read-write'))).toMatchObject({ kind: 'stored', upload: 'read-write' });
    expect((await mode()).mode).toBe('read-write');
    expect(await host.admin.getConnectorState(conn.id, sourceBindingModeKey(space), { tenantId: t1 })).toMatchObject({ mode: 'read-write', generation: (await generation()).data!.generation });
  });

  it('asks when the connection is in error after a failed use, the connection a rotation most often mends (#5450)', async () => {
    await host.admin.recordConnectionUse(conn.id, { ok: false, error: 'the storage did not answer in time' }, { tenantId: t1 });
    try {
      expect((await host.admin.listConnections(staff, { tenantId: t1 })).find((c) => c.id === conn.id)).toMatchObject({ status: 'error' });
      const id = await askKey(holder);
      expect(await openConnectCredentialForm(deps(), ids(id))).toMatchObject({ kind: 'form', upload: { current: 'read', mayAllowUploads: true } });
      expect(await submitConnectCredentialForm(deps(), ids(id), answer('real', 'read-write'))).toMatchObject({ kind: 'stored', upload: 'read-write' });
      expect((await mode()).mode).toBe('read-write');
    } finally {
      // The connection is shared by this describe's tests: its next good use sets it active again.
      await host.admin.recordConnectionUse(conn.id, { ok: true }, { tenantId: t1 });
    }
  });

  it("lets a colleague who types the key choose, and leaves the connection's holder as it was (B4)", async () => {
    expect(await submitConnectCredentialForm(deps(), ids(await askKey(colleague)), answer('colleague', 'read-write'))).toMatchObject({ upload: 'read-write' });
    const [row] = await host.admin.listConnections(staff, { tenantId: t1, vertical: SLUG, provider: PROVIDER });
    expect(row!.createdBy).toBe(holder);
  });

  it("lets a colleague typing the key of a team connection bound here open it, though the door's holder rule would not (B4)", async () => {
    const of = { tenantId: t1 };
    const team = (await store()({ tenantId: t1, scopeId: first, provider: PROVIDER, secret: Object.fromEntries(key('b')), createdBy: outsider, owner: 'tenant', externalAccountRef: 'b' })).connectionId;
    await host.admin.putConnectorState(team, verticalConnectorBindingKey(space), verticalConnectorBinding.parse({ scopeId: space, operation: 'files/land', permission: 'files:manage', options: {}, declared: {}, boundAt: BOUND_AT }), of);
    const id = await (await host.getScope(colleague, t1, space)).invoke<string>('files/ask-key', { provider: PROVIDER, owner: 'tenant', externalAccountRef: 'b' });
    expect(await openConnectCredentialForm(deps(), ids(id))).toMatchObject({ upload: { mayAllowUploads: true } });
    expect(await submitConnectCredentialForm(deps(), ids(id), answer('b2', 'read-write'))).toMatchObject({ upload: 'read-write' });
    const row = (await host.admin.listConnections(staff, { tenantId: t1, vertical: SLUG, provider: PROVIDER })).find((c) => c.id === team)!;
    expect(row.createdBy).toBe(outsider);
  });

  it("is not opened by the app's own server, which drives the form without the key", async () => {
    const id = await askKey(holder);
    expect(await submitConnectCredentialForm(deps(), ids(id), new Map([['_upload', 'read-write']]))).toMatchObject({ kind: 'form', error: 'missing' });
    expect((await mode()).mode).toBe('read');
    expect((await intent(id)).status).toBe('pending');
  });

  it('gives a made-up key nothing once the real key is entered without an answer (B3)', async () => {
    expect(await submitConnectCredentialForm(deps(), ids(await askKey(holder)), answer('made-up', 'read-write'))).toMatchObject({ upload: 'read-write' });
    expect(await submitConnectCredentialForm(deps(), ids(await askKey(holder)), answer('real'))).toMatchObject({ upload: 'read' });
    expect((await mode()).mode).toBe('read');
  });

  it('records a late choice for the credential its own store wrote, so a rotation in between wins (C1)', async () => {
    const id = await askKey(holder);
    // The made-up key's submit stores, but its mode write is held until after the real key's rotation.
    // The form reads the folder once to ask; the second read is the mode write's, after the store.
    let held: (() => void) | undefined;
    let reads = 0;
    const late = deps({
      sourceModes: {
        ...modes,
        uploader: async (c, at) => {
          if (++reads === 2) await new Promise<void>((resolve) => (held = resolve));
          return modes.uploader(c, at);
        },
      },
    });
    const first = submitConnectCredentialForm(late, ids(id), answer('made-up', 'read-write'));
    await expect.poll(() => held !== undefined).toBe(true);
    await appRelay('real');
    held!();
    await first;
    expect((await mode()).mode).toBe('read');
  });

  it('207 K1: the app cannot slip a read-write between the person\'s raise and the person\'s key write', async () => {
    const personId = await askKey(holder);
    const appId = await askKey(holder);
    const admin = host.admin as unknown as { updateConnectionSecret: (...a: unknown[]) => Promise<unknown> };
    const real = admin.updateConnectionSecret.bind(host.admin);
    let raced = false;
    admin.updateConnectionSecret = async (...a: unknown[]) => {
      if (!raced) {
        raced = true;
        // Between the person's raise and the person's write, the app's server runs a whole submit.
        admin.updateConnectionSecret = real;
        await submitConnectCredentialForm(deps(), ids(appId), answer('made-up', 'read-write'));
      }
      return real(...a);
    };
    try {
      await submitConnectCredentialForm(deps(), ids(personId), answer('real'));
    } finally {
      admin.updateConnectionSecret = real;
    }
    expect(raced).toBe(true);
    const opened = await host.admin.openConnection(t1, SLUG, PROVIDER, undefined, space);
    expect(opened?.secret.read).toBe('r-real');
    expect((await mode()).mode).toBe('read');
  });

  it("refuses another rotation while the person's write holds the connection's lease (K1)", async () => {
    const admin = host.admin as unknown as { updateConnectionSecret: (...a: unknown[]) => Promise<unknown> };
    const real = admin.updateConnectionSecret.bind(host.admin);
    let inner: unknown;
    admin.updateConnectionSecret = async (...a: unknown[]) => {
      admin.updateConnectionSecret = real;
      inner = await appRelay('made-up').catch((e: unknown) => e);
      return real(...a);
    };
    try {
      await submitConnectCredentialForm(deps(), ids(await askKey(holder)), answer('real'));
    } finally {
      admin.updateConnectionSecret = real;
    }
    expect(inner).toMatchObject({ status: 503, message: expect.stringMatching(/being written by another call/) });
    expect((await host.admin.openConnection(t1, SLUG, PROVIDER, undefined, space))?.secret.read).toBe('r-real');
  });

  it('refuses the write of a rotation whose lease another writer took while it raised (K1)', async () => {
    await submitConnectCredentialForm(deps(), ids(await askKey(holder)), answer('real', 'read-write'));
    const of = { tenantId: t1 };
    const swap = host.admin.swapConnectorState.bind(host.admin);
    const spy = vi.spyOn(host.admin, 'swapConnectorState').mockImplementation(async (id, k, from, to, o) => {
      const done = await swap(id, k, from, to, o);
      // The lease lapsed during the raise, and another writer holds it now.
      if (done && k === SOURCE_CREDENTIAL_GENERATION_KEY) await host.admin.putConnectorState(id, CONNECTOR_OAUTH_REFRESH_LEASE_KEY, { until: Date.now() + 60_000, holder: 'another' }, of);
      return done;
    });
    try {
      expect(await submitConnectCredentialForm(deps(), ids(await askKey(holder)), answer('late', 'read-write'))).not.toMatchObject({ kind: 'stored' });
    } finally {
      spy.mockRestore();
      await host.admin.putConnectorState(conn.id, CONNECTOR_OAUTH_REFRESH_LEASE_KEY, null, of);
    }
    expect((await host.admin.openConnection(t1, SLUG, PROVIDER, undefined, space))?.secret.read).toBe('r-real');
    expect((await mode()).mode).toBe('read');
  });

  it('leaves every choice read when another raise still lands between the raise and the write (K1)', async () => {
    const admin = host.admin as unknown as { updateConnectionSecret: (...a: unknown[]) => Promise<unknown> };
    const real = admin.updateConnectionSecret.bind(host.admin);
    admin.updateConnectionSecret = async (...a: unknown[]) => {
      admin.updateConnectionSecret = real;
      // A writer past the lease: its raise, and a read-write chosen for it, before this write lands.
      const theirs = await raiseCredentialGeneration(host, conn.id, { tenantId: t1 });
      await setSourceBindingMode(host, actor, { tenantId: t1, scopeId: space, connectionId: conn.id, mode: 'read-write', changedBy: holder, credential: theirs }, modes);
      return real(...a);
    };
    try {
      expect(await submitConnectCredentialForm(deps(), ids(await askKey(holder)), answer('real', 'read-write'))).toMatchObject({ kind: 'stored', upload: 'read' });
    } finally {
      admin.updateConnectionSecret = real;
    }
    expect((await mode()).mode).toBe('read');
  });

  it('settles the request before it writes the mode, and says so when the mode write then fails (M1)', async () => {
    const id = await askKey(holder);
    let reads = 0;
    let statusAtWrite: string | undefined;
    const failing = deps({
      sourceModes: {
        ...modes,
        uploader: async (c, at) => {
          // The form reads the folder once to ask; the second read is the mode write's.
          if (++reads === 2) {
            statusAtWrite = (await intent(id)).status;
            return { ok: false, why: 'disconnected' };
          }
          return modes.uploader(c, at);
        },
      },
    });
    expect(await submitConnectCredentialForm(failing, ids(id), answer('real', 'read-write'))).toMatchObject({ kind: 'stored', upload: 'read', uploadNotSet: true });
    expect(statusAtWrite).toBe('done');
    expect((await mode()).mode).toBe('read');
  });

  it('keeps the old key, and reads read, when the key write fails after the raise', async () => {
    await submitConnectCredentialForm(deps(), ids(await askKey(holder)), answer('real', 'read-write'));
    vi.spyOn(host.admin, 'updateConnectionSecret').mockRejectedValueOnce(new Error('write failed'));
    try {
      await expect(submitConnectCredentialForm(deps(), ids(await askKey(holder)), answer('next', 'read-write'))).rejects.toThrow(/write failed/);
    } finally {
      vi.restoreAllMocks();
    }
    expect((await host.admin.openConnection(t1, SLUG, PROVIDER, undefined, space))?.secret.read).toBe('r-real');
    expect((await mode()).mode).toBe('read');
  });

  it('stores nothing when the generation cannot be raised', async () => {
    await submitConnectCredentialForm(deps(), ids(await askKey(holder)), answer('real', 'read-write'));
    const swap = host.admin.swapConnectorState.bind(host.admin);
    vi.spyOn(host.admin, 'swapConnectorState').mockImplementation(async (id, k, from, to, o) => (k === SOURCE_CREDENTIAL_GENERATION_KEY ? false : swap(id, k, from, to, o)));
    try {
      await expect(submitConnectCredentialForm(deps(), ids(await askKey(holder)), answer('next', 'read-write'))).rejects.toMatchObject({ code: 'unavailable' });
    } finally {
      vi.restoreAllMocks();
    }
    expect((await host.admin.openConnection(t1, SLUG, PROVIDER, undefined, space))?.secret.read).toBe('r-real');
    expect((await mode()).mode).toBe('read-write');
  });

  it("reads read after a rotation through the app's relay, and keeps a choice through a token refresh", async () => {
    await submitConnectCredentialForm(deps(), ids(await askKey(holder)), answer('real', 'read-write'));
    // A refresh writes the credential naming no one who rotated it: nothing changes.
    await host.admin.updateConnectionSecret(staff, conn.id, Object.fromEntries(key('refreshed')), undefined, { tenantId: t1 });
    expect((await mode()).mode).toBe('read-write');
    await appRelay('made-up');
    expect((await mode()).mode).toBe('read');
  });

  it('207: a holder that crashed with the lease blocks a rotation for at most the lease time', async () => {
    const of = { tenantId: t1 };
    const relay = (n: string, over: Parameters<typeof relayConnectionUpsert>[3] = {}) =>
      store(over)({ tenantId: t1, scopeId: space, provider: PROVIDER, secret: Object.fromEntries(key(n)), createdBy: holder, owner: 'scope' });
    try {
      // A writer took the lease and died: nothing releases it.
      await host.admin.putConnectorState(conn.id, CONNECTOR_OAUTH_REFRESH_LEASE_KEY, { until: Date.now() + 30_000, holder: 'crashed' }, of);
      await expect(relay('blocked')).rejects.toMatchObject({ status: 503 });
      // Once its time has passed, the next rotation takes it and lands.
      await relay('after', { now: () => Date.now() + 31_000 });
      expect((await host.admin.openConnection(t1, SLUG, PROVIDER, undefined, space))?.secret.read).toBe('r-after');
      // A lease row that does not read as one blocks nothing.
      await host.admin.putConnectorState(conn.id, CONNECTOR_OAUTH_REFRESH_LEASE_KEY, { garbage: true }, of);
      await relay('garbled');
      expect((await host.admin.openConnection(t1, SLUG, PROVIDER, undefined, space))?.secret.read).toBe('r-garbled');
    } finally {
      await host.admin.putConnectorState(conn.id, CONNECTOR_OAUTH_REFRESH_LEASE_KEY, null, of);
    }
  });

  it('keeps a choice made before generations existed until the first rotation', async () => {
    await host.admin.putConnectorState(conn.id, SOURCE_CREDENTIAL_GENERATION_KEY, null, { tenantId: t1 });
    // Today's shape: no generation on the row, none on the connection.
    await host.admin.putConnectorState(conn.id, sourceBindingModeKey(space), { mode: 'read-write', boundAt: BOUND_AT, setAt: '2026-12-02T00:00:00.000Z' }, { tenantId: t1 });
    expect((await mode()).mode).toBe('read-write');
    await appRelay('next');
    expect((await mode()).mode).toBe('read');
  });

  it('leaves read a folder bound again between the form and its submit, whose answer was for the binding before', async () => {
    const id = await askKey(holder);
    expect(await openConnectCredentialForm(deps(), ids(id))).toMatchObject({ upload: { boundAt: BOUND_AT } });
    const of = { tenantId: t1 };
    const rebound = verticalConnectorBinding.parse({ scopeId: space, operation: 'files/land', permission: 'files:manage', options: { root: 'elsewhere' }, declared: {}, boundAt: '2026-12-02T00:00:00.000Z' });
    try {
      await host.admin.putConnectorState(conn.id, verticalConnectorBindingKey(space), rebound, of);
      expect(await submitConnectCredentialForm(deps(), ids(id), answer('real', 'read-write'))).toMatchObject({ kind: 'stored', upload: 'read' });
      expect((await mode()).mode).toBe('read');
    } finally {
      await host.admin.putConnectorState(conn.id, verticalConnectorBindingKey(space), verticalConnectorBinding.parse({ ...rebound, options: { root: 'team' }, boundAt: BOUND_AT }), of);
    }
  });

  it("207: leaves read a folder the app binds again during its own probe of the person's key", async () => {
    const of = { tenantId: t1 };
    const original = verticalConnectorBinding.parse({ scopeId: space, operation: 'files/land', permission: 'files:manage', options: { root: 'team' }, declared: {}, boundAt: BOUND_AT });
    const probing = store({
      probeCandidate: async () => {
        await host.admin.putConnectorState(conn.id, verticalConnectorBindingKey(space), { ...original, options: { root: 'elsewhere' }, boundAt: '2026-12-02T00:00:00.000Z' }, of);
        return { ok: true, refused: false, checkedAt: new Date().toISOString(), accountRef: null, accountLabel: null, facts: {}, error: null } as never;
      },
    });
    try {
      const answered = await submitConnectCredentialForm(deps({ upsert: probing }), ids(await askKey(holder)), answer('real', 'read-write'));
      expect(answered).toMatchObject({ kind: 'stored', upload: 'read' });
      expect((await mode()).mode).toBe('read');
    } finally {
      await host.admin.putConnectorState(conn.id, verticalConnectorBindingKey(space), original, of);
    }
  });

  it('sets the folder read only without a key, spending nothing (N1)', async () => {
    await submitConnectCredentialForm(deps(), ids(await askKey(holder)), answer('real', 'read-write'));
    const id = await askKey(holder);
    expect(await submitConnectCredentialForm(deps(), ids(id), new Map([['_action', 'read-only']]))).toMatchObject({ kind: 'form', notice: 'read-only', upload: { current: 'read' } });
    expect((await mode()).mode).toBe('read');
    expect((await intent(id)).status).toBe('pending');
  });

  it('asks nothing of a person of another scope, whose key connects their own', async () => {
    await submitConnectCredentialForm(deps(), ids(await askKey(holder)), answer('real', 'read-write'));
    const theirs = await askKey(outsider, first);
    const form = await openConnectCredentialForm(deps(), ids(theirs, first));
    expect(form.kind === 'form' && form.upload).toBeFalsy();
    expect(await submitConnectCredentialForm(deps(), ids(theirs, first), answer('theirs', 'read-write'))).not.toHaveProperty('upload');
    expect((await mode()).mode).toBe('read-write');
  });

  it('asks nothing in a forked preview, which holds a copy (F4)', async () => {
    const id = await askKey(holder, preview);
    expect(await openConnectCredentialForm(deps(), ids(id, preview))).toMatchObject({ kind: 'refused', refusal: 'connect_refused', status: 403 });
    // Where a copy may hold connections of its own (a named environment), it still asks nothing, though
    // one is bound there.
    const own = connectionId.parse(ulid());
    await host.admin.createConnection(staff, { id: own, tenantId: t1, vertical: SLUG, provider: PROVIDER, label: 'Copy', secret: Object.fromEntries(key('copy')), createdBy: holder, ownerScopeId: preview });
    await host.admin.putConnectorState(own, verticalConnectorBindingKey(preview), verticalConnectorBinding.parse({ scopeId: preview, operation: 'files/land', permission: 'files:manage', options: {}, declared: {}, boundAt: BOUND_AT }), { tenantId: t1 });
    vi.spyOn(host.admin, 'connectionReach').mockResolvedValue('own');
    try {
      const form = await openConnectCredentialForm(deps({ ownReach: true }), ids(id, preview));
      expect(form.kind === 'form' ? form.upload : 'no form').toBeUndefined();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('asks nothing in a scope a tenant connection is shared into, and its rotation sets that scope back to read (F5, D1)', async () => {
    const team = (await store()({ tenantId: t1, scopeId: first, provider: PROVIDER, secret: Object.fromEntries(key('team')), createdBy: outsider, owner: 'tenant', externalAccountRef: 'shared' })).connectionId;
    const of = { tenantId: t1 };
    await host.admin.putConnectorState(team, CONNECTION_SHARES_KEY, { connectionId: team, scopes: [{ scopeId: space, sharedBy: outsider, sharedAt: BOUND_AT }] }, of);
    await host.admin.putConnectorState(team, verticalConnectorBindingKey(space), verticalConnectorBinding.parse({ scopeId: space, operation: 'files/land', permission: 'files:manage', options: {}, declared: {}, boundAt: BOUND_AT }), of);
    const shared = (await host.admin.listConnections(staff, { tenantId: t1, vertical: SLUG, provider: PROVIDER })).find((c) => c.id === team)!;
    await setSourceBindingMode(host, actor, { tenantId: t1, scopeId: space, connectionId: team, mode: 'read-write', changedBy: outsider }, modes);
    expect((await modes.uploader(shared, space)).ok && (await modes.uploader(shared, space) as { mode: string }).mode).toBe('read-write');
    const id = await (await host.getScope(holder, t1, space)).invoke<string>('files/ask-key', { provider: PROVIDER, owner: 'tenant', externalAccountRef: 'shared' });
    const form = await openConnectCredentialForm(deps(), ids(id));
    expect(form.kind === 'form' && form.upload).toBeFalsy();
    await store()({ tenantId: t1, scopeId: first, provider: PROVIDER, secret: Object.fromEntries(key('team-2')), createdBy: outsider, owner: 'tenant', externalAccountRef: 'shared' });
    expect((await modes.uploader(shared, space) as { mode: string }).mode).toBe('read');
  });

  describe('a connection whose token comes from a consent round', () => {
    const of = { tenantId: t1 };
    let round: Connection;
    const roundStore = (over: Parameters<typeof relayConnectionUpsert>[3] = {}) =>
      store({
        declarationOf: async () => ({ declaration: roundFiles }),
        probeCandidate: async () => ({ ok: true, refused: false, checkedAt: new Date().toISOString(), accountRef: 'acct', accountLabel: null, facts: {}, error: null }) as never,
        ...over,
      });
    const roundMode = async () => ((await modes.uploader(round, space)) as { mode: string }).mode;

    beforeAll(async () => {
      await roundStore({ oauthRound: true })({
        tenantId: t1, scopeId: space, provider: PROVIDER, createdBy: holder, owner: 'scope', externalAccountRef: 'acct',
        secret: { accessToken: 'tok', [CONNECTOR_OAUTH_REFRESH_KEY]: 'rt', [CONNECTOR_OAUTH_ACCESS_EXPIRES_KEY]: '2000-01-01T00:00:00.000Z' },
      });
      round = (await host.admin.listConnections(staff, { tenantId: t1, vertical: SLUG, provider: PROVIDER })).find((c) => c.externalAccountRef === 'acct')!;
      await host.admin.putConnectorState(round.id, verticalConnectorBindingKey(space), verticalConnectorBinding.parse({ scopeId: space, operation: 'files/land', permission: 'files:manage', options: {}, declared: {}, boundAt: BOUND_AT }), of);
    });

    it("keeps the folder read when the app's server posts read-write on a typed submit that keeps the token (C2)", async () => {
      const id = await (await host.getScope(holder, t1, space)).invoke<string>('files/ask-key', { provider: PROVIDER, owner: 'scope', externalAccountRef: 'acct' });
      const typed = new Map([['signingSecret', 'whsec'], ['id', 'i-typed'], ['key', 'k-typed'], ['zone', 'z'], ['_upload', 'read-write'], ['_bound', BOUND_AT]]);
      const answered = await submitConnectCredentialForm(deps({ declarationOf: async () => ({ declaration: roundFiles }), upsert: roundStore() }), ids(id), typed);
      expect(answered).toMatchObject({ kind: 'stored' });
      expect(answered).not.toMatchObject({ upload: 'read-write' });
      expect(await roundMode()).toBe('read');
    });

    it('keeps a choice through a token refresh, which raises nothing', async () => {
      await setSourceBindingMode(host, actor, { tenantId: t1, scopeId: space, connectionId: round.id, mode: 'read-write', changedBy: holder }, modes);
      const before = await host.admin.getConnectorState(round.id, SOURCE_CREDENTIAL_GENERATION_KEY, of);
      const renewed = await refreshConnectorOAuth(
        {
          admin: host.admin,
          actor: staff,
          reopen: async () => (await host.admin.openConnection(t1, SLUG, PROVIDER, 'acct', space))?.secret as Record<string, string> | undefined,
          client: () => ({ clientId: 'cid', clientSecret: 'client-secret-value', authorizeHost: 'files.example', tokenHost: 'files.example' }),
          fetch: async () => Response.json({ access_token: 'tok-renewed', refresh_token: 'rt-2', expires_in: 3600 }),
          now: () => Date.now(),
        },
        { tenantId: t1, vertical: SLUG, provider: PROVIDER, connectionId: round.id, oauth: roundFiles.oauth!, secret: (await host.admin.openConnection(t1, SLUG, PROVIDER, 'acct', space))!.secret as Record<string, string> },
      );
      expect(renewed).toMatchObject({ ok: true });
      expect((await host.admin.openConnection(t1, SLUG, PROVIDER, 'acct', space))?.secret.accessToken).toBe('tok-renewed');
      expect(await host.admin.getConnectorState(round.id, SOURCE_CREDENTIAL_GENERATION_KEY, of)).toEqual(before);
      expect(await roundMode()).toBe('read-write');
    });
  });

  // Last in this block: it revokes the connection the tests above share.
  it('refuses a rotation over a generation that cannot be read, and a new connection puts it right', async () => {
    const of = { tenantId: t1 };
    const live = () => host.admin.listConnections(actor, { tenantId: t1, vertical: SLUG, provider: PROVIDER, ownerScopeId: space });
    // The consent round's connection above is another account's; it is done with.
    for (const other of (await live()).filter((c) => c.id !== conn.id)) await host.admin.revokeConnection(staff, other.id);
    await appRelay('before');
    await host.admin.putConnectorState(conn.id, SOURCE_CREDENTIAL_GENERATION_KEY, { generation: 'two' }, of);
    await expect(appRelay('refused')).rejects.toMatchObject({ status: 409, message: expect.stringContaining(GENERATION_UNREADABLE) });
    // A person on the key form gets the form's refusal page, not an unknown outcome.
    expect(await submitConnectCredentialForm(deps(), ids(await askKey(holder)), answer('typed'))).toMatchObject({ kind: 'refused', status: 409 });
    expect((await host.admin.openConnection(t1, SLUG, PROVIDER, undefined, space))?.secret.read).toBe('r-before');
    expect(await host.admin.getConnectorState(conn.id, SOURCE_CREDENTIAL_GENERATION_KEY, of)).toEqual({ generation: 'two' });
    // Disconnected and connected again: another connection, with no state; its first rotation raises it to 1.
    await host.admin.revokeConnection(staff, conn.id);
    await appRelay('again');
    const fresh = (await live())[0]!;
    expect(fresh.id).not.toBe(conn.id);
    expect((await host.admin.openConnection(t1, SLUG, PROVIDER, undefined, space))?.secret.read).toBe('r-again');
    expect(await host.admin.getConnectorState(fresh.id, SOURCE_CREDENTIAL_GENERATION_KEY, of)).toBeFalsy();
    await appRelay('rotated');
    expect(storedCredentialGeneration.parse(await host.admin.getConnectorState(fresh.id, SOURCE_CREDENTIAL_GENERATION_KEY, of)).generation).toBe(1);
  });
});

/**
 * C2: a connector connected by its consent round keeps the token from the round when a person types its webhook
 * secret, so that submit does not hold what an upload is signed with, and can only keep the folder read.
 */
describe('a typed submit that does not store the whole credential (C2)', () => {
  it('answers the form store as not fresh, and the form offers no upload', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-upload-split-'));
    const host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)) });
    try {
      const staff = platformActorId.parse(ulid());
      const t = tenantId.parse(ulid());
      const s = scopeId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: `hub-${ulid().toLowerCase()}`, name: 'Hub' });
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'hub-app' });
      const hub = verticalConnectorDeclaration.parse({
        provider: 'acme.hub',
        label: 'Hub',
        description: '',
        fields: [
          { key: 'accessToken', label: 'Access token', secret: true, sentTo: { hosts: ['api.hub.example'] }, injectAs: { as: 'bearer' } },
          { key: 'signingSecret', label: 'Webhook secret', secret: true, sentTo: nowhere },
        ],
        grants: [],
        events: [],
        sweeps: false,
        binds: true,
        dispatches: false,
        credential: 'injected',
        oauth: { authorizeUrl: 'https://hub.example/authorize', tokenUrl: 'https://hub.example/token', scopes: [], accessField: 'accessToken' },
        webhook: { scheme: 'github', secretField: 'signingSecret' },
      });
      const told: { fresh: boolean }[] = [];
      const options = {
        declarationOf: async () => ({ declaration: hub }),
        probeCandidate: async () => ({ ok: true, refused: false, checkedAt: new Date().toISOString(), accountRef: 'acct', accountLabel: null, facts: {}, error: null }) as never,
        onCredential: (c: { fresh: boolean }) => told.push(c),
      };
      const body = { tenantId: t, scopeId: s, provider: 'acme.hub', createdBy: 'P1', externalAccountRef: 'acct' };
      await relayConnectionUpsert(host, staff, { ...body, secret: { accessToken: 'tok' } }, { ...options, oauthRound: true });
      await relayConnectionUpsert(host, staff, { ...body, secret: { signingSecret: 'typed' } }, options);
      expect(told.map((c) => c.fresh)).toEqual([true, false]);
    } finally {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
