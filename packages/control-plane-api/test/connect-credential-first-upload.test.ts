import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { mountPlatformSurface, type VerticalScopeHost } from '@substrat-run/vertical-host';
import {
  SOURCE_CREDENTIAL_GENERATION_KEY,
  moduleManifest,
  permissionKey,
  platformActorId,
  principalId,
  scopeId,
  sourceBindingModeKey,
  sourceBindingModeOf,
  sourceUploadPendingKey,
  storedSourceUploadConsumed,
  storedSourceUploadPending,
  tenantId,
  verticalConnectorBinding,
  verticalConnectorBindingKey,
  verticalConnectorDeclaration,
  type ConnectCredentialRequest,
  type Connection,
  type ScopeId,
} from '@substrat-run/contracts';
import { assertAllowed, requestConnectCredential, ulid, undeclaredOperations, webCryptoSecretBox, type OperationHandler } from '@substrat-run/kernel';
import {
  CONNECT_CREDENTIAL_ACTION_FIELD,
  CONNECT_CREDENTIAL_WITHDRAW_UPLOAD,
  adoptSourceUploadPending,
  writeSourceUploadPending,
  openConnectCredentialForm,
  relayConnectionUpsert,
  setSourceBindingMode,
  submitConnectCredentialForm,
  VerticalClient,
  verticalConnectorBinder,
  type ConnectCredentialDeps,
  type ConnectCredentialStored,
  type SourceBindingModeOptions,
  type SourceUploadPrepared,
  type VerticalConnectorDeps,
} from '../src/index.js';
import { claimStateLease, releaseStateLease } from '../src/vertical-connectors.js';
import { heldVersion } from './held-manifest.js';

/**
 * #4315 (A2): the credential form asks about uploads before the app has bound its folder, about the options the
 * app says it will bind with. A yes waits 10 minutes for the scope's first bind and opens uploads only if that bind
 * is new, the connection's key is the one typed, and both the options the app sent and the options the connector
 * stored are exactly the ones shown. The connector is made up: `acme.files` signs its uploads with its typed key,
 * and its `bind` hook answers whatever `bindAnswer` makes of the options.
 */

type Env = { PLATFORM_SECRET: string };
const SECRET = 'platform-secret-value-32-bytes-min';
const MANAGE = permissionKey.parse('files:manage');
const PROVIDER = 'acme.files';
const SLUG = 'files-app';
const nowhere = { hosts: [] };
const signed = { as: 'sigv4' } as const;
const LIMITS = { singlePutMaxBytes: 1 << 30, partMinBytes: 5 << 20, partMaxBytes: 1 << 30, maxParts: 100, maxObjectBytes: 1 << 30, uniformParts: false };
const FOLDER = { bucket: 'box', prefix: 'team/in' };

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

describe('allowing uploads before the app has connected its folder (#4315 A2)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let client: VerticalClient;
  const staff = platformActorId.parse(ulid());
  const t1 = tenantId.parse(ulid());
  const first = scopeId.parse(ulid());
  const preview = scopeId.parse(ulid());
  const holder = principalId.parse(ulid());
  /** A fresh space per test, so each starts with no connection and no binding. */
  let space: ScopeId;
  let clock = Date.parse('2026-12-26T10:00:00.000Z');
  /** What the made-up connector's `bind` stores for the options it is sent. */
  let bindAnswer: (options: Record<string, unknown>) => Record<string, unknown> = (o) => o;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-upload-first-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)) });
    host.registerModule(filesMod);
    await host.admin.createTenant(staff, { id: t1, slug: `files-${ulid().toLowerCase()}`, name: 'Files' });
    await host.admin.grantEntitlement(staff, t1, 'files');
    await host.admin.defineRole(staff, t1, { key: 'clerk', permissions: [MANAGE], source: 'vertical' });
    await host.admin.registerVertical(staff, { slug: SLUG, name: 'Files', source: 'builtin' });
    await host.provisionScope(staff, { tenantId: t1, scopeId: first, vertical: SLUG });
    await host.admin.activateScope(staff, t1, first);
    const app = new Hono<{ Bindings: Env }>();
    mountPlatformSurface<Env>(app, { platformSecret: (env) => env.PLATFORM_SECRET, hostFor: () => host as unknown as VerticalScopeHost, roles: [], ownerRoleKey: 'clerk' });
    client = new VerticalClient({
      fetch: ((input: RequestInfo, init?: RequestInit) => app.request(input, init, { PLATFORM_SECRET: SECRET })) as typeof fetch,
      platformSecret: SECRET,
    });
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  let version: string;
  beforeEach(async () => {
    clock = Date.parse('2026-12-26T10:00:00.000Z');
    bindAnswer = (o) => o;
    space = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: space, vertical: SLUG });
    await host.admin.activateScope(staff, t1, space);
    version ??= await (async () => {
      const id = ulid();
      await host.admin.publishVersion(staff, await heldVersion({
        id, verticalSlug: SLUG, version: `1.0.${id.toLowerCase()}`, manifestDigest: `m-${id}`, permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
        manifestJson: JSON.stringify({
          registry: {
            permissions: [{ key: MANAGE, description: 'manage the file store', declaredBy: ['@test/files'] }],
            roles: [],
            entityGrants: [],
            connections: [{ provider: PROVIDER, operation: 'files/land', permission: MANAGE, bind: 'on-request', declaredBy: ['@test/files'] }],
          },
        }),
      }));
      await host.admin.admitVersion(staff, id);
      return id;
    })();
    await host.admin.bindScopeVersion(staff, t1, space, version);
    await host.admin.assignRole(staff, { principalId: holder, roleKey: 'clerk', node: { tenantId: t1, scopeId: space } });
  });

  const of = { tenantId: t1 };
  /** The made-up connector's uploader: the binding the directory holds, and its mode for the current credential. */
  const modes: SourceBindingModeOptions = {
    uploader: async (c, at): Promise<SourceUploadPrepared> => {
      const bound = verticalConnectorBinding.safeParse(await host.admin.getConnectorState(c.id, verticalConnectorBindingKey(at), of));
      if (!bound.success) return { ok: false, why: 'disconnected' };
      return {
        ok: true,
        binding: { ...bound.data, options: { ...bound.data.options, fileSourceRoot: { bucket: 'box', prefix: '' } } },
        mode: sourceBindingModeOf(bound.data, await host.admin.getConnectorState(c.id, sourceBindingModeKey(at), of), await host.admin.getConnectorState(c.id, SOURCE_CREDENTIAL_GENERATION_KEY, of)),
        presign: {} as never,
        upload: { conditionalCreate: true } as never,
        typedHost: 'files.acme.example',
        call: (async () => ({ ok: false })) as never,
        land: async () => {},
      };
    },
    now: () => clock,
  };
  const store = async (body: unknown): Promise<ConnectCredentialStored> => {
    let credential: ConnectCredentialStored['credential'];
    const stored = await relayConnectionUpsert(host, staff, body, {
      declarationOf: async () => ({ declaration: files }),
      probeCandidate: async () => ({ ok: true, refused: false, checkedAt: new Date().toISOString(), accountRef: null, accountLabel: null, facts: {}, error: null }) as never,
      scopeOwned: { proven: true, scopeOwnable: () => true, readLandings: (slug, v) => host.versionConnectionLandings(slug, v) },
      onCredential: (c) => {
        credential = c;
      },
    });
    return { ...stored, ...(credential ? { credential } : {}) };
  };
  const deps = (): ConnectCredentialDeps => ({
    host, actor: staff, clientFor: async () => client, pasteable: () => false, declarationOf: async () => ({ declaration: files }), upsert: store, sourceModes: modes, now: () => clock,
  });
  const binderDeps = (): VerticalConnectorDeps => ({
    host,
    actor: staff,
    now: () => new Date(clock).toISOString(),
    resolve: async ({ scopeId: at }) => ({ declaration: files, target: { deploymentRef: 'ref', slug: SLUG, tenantId: t1, scopeId: at, hosts: ['files.acme.example'] } }),
    call: async (_target, request) =>
      request.role === 'bind'
        ? { status: 200, body: { ok: true, result: { options: bindAnswer((request as { options: Record<string, unknown> }).options) }, state: [], uses: [] } }
        : { status: 200, body: { ok: true, result: null, state: [], uses: [] } },
    sourceModes: () => modes,
  });
  const ids = (requestId: string, s: ScopeId = space) => ({ tenantId: t1, scopeId: s, requestId });
  const ask = async (bindOptions?: Record<string, unknown>, s: ScopeId = space): Promise<string> =>
    (await host.getScope(holder, t1, s)).invoke<string>('files/ask-key', { provider: PROVIDER, owner: 'scope', ...(bindOptions ? { bindOptions } : {}) });
  const connection = async (s: ScopeId = space): Promise<Connection> =>
    (await host.admin.listConnections(staff, { tenantId: t1, vertical: SLUG, provider: PROVIDER, ownerScopeId: s }))[0]!;
  /** The app binds its folder in the scope, as the platform's bind door does, with the connection granted its key. */
  const bind = async (options: Record<string, unknown>, s: ScopeId = space) => {
    const c = await connection(s);
    await host.admin.grantToConnection(staff, { connectionId: c.id, permission: MANAGE, node: { tenantId: t1, scopeId: s }, grantedBy: staff }).catch(() => undefined);
    return verticalConnectorBinder(binderDeps()).bind(host, c, { tenantId: t1, scopeId: s, vertical: SLUG, operation: 'files/land', permission: MANAGE, ...options });
  };
  const mode = async (s: ScopeId = space) => {
    const prepared = await modes.uploader(await connection(s), s);
    return prepared.ok ? prepared.mode : 'unbound';
  };
  const pending = async (s: ScopeId = space) => host.admin.getConnectorState((await connection(s)).id, sourceUploadPendingKey(s), of);
  /** A person connects the space's first key through the form and says yes to uploads. */
  const allowFirst = async (options: Record<string, unknown> = FOLDER, n = 'one') =>
    submitConnectCredentialForm(deps(), ids(await ask(options)), new Map([...key(n), ['_upload_first', 'read-write']]));

  it('asks about the options the app sent, shown whole, and opens the folder when the first bind stores exactly those', async () => {
    const requestId = await ask({ ...FOLDER, n: 1, quoted: 'say "hi"' });
    const form = await openConnectCredentialForm(deps(), ids(requestId));
    expect(form).toMatchObject({
      kind: 'form',
      firstUpload: { lines: ['bucket: "box"', 'n: 1', 'prefix: "team/in"', 'quoted: "say \\"hi\\""'], conditionalCreate: true, mayAllowUploads: true, minutes: 10 },
    });
    expect(form).not.toHaveProperty('upload');
    // Without options, nothing is asked: the folder is opened later, on the key form or the connection's page.
    expect(await openConnectCredentialForm(deps(), ids(await ask()))).not.toHaveProperty('firstUpload');

    const stored = await allowFirst();
    expect(stored).toMatchObject({ kind: 'stored', upload: 'read', uploadPending: { adoptBefore: '2026-12-26T10:10:00.000Z' } });
    expect(storedSourceUploadPending.parse(await pending())).toMatchObject({ mode: 'read-write', chosenBy: holder, bindOptions: FOLDER, credential: null });
    clock += 9 * 60_000;
    await bind(FOLDER);
    expect(await mode()).toBe('read-write');
    expect(await pending()).toMatchObject({ adopted: true });
  });

  it.each<[string, Record<string, unknown>, () => void, Record<string, unknown>]>([
    ['the connector stores other options than it was sent', FOLDER, () => (bindAnswer = (o) => ({ ...o, prefix: 'team/in/' })), FOLDER],
    ['the app binds other options', FOLDER, () => undefined, { ...FOLDER, prefix: 'team' }],
    ['the app binds other options that its connector stores as the shown ones', FOLDER, () => (bindAnswer = () => FOLDER), { ...FOLDER, prefix: 'team' }],
    ['the app binds a number shown as 1 written as the text "1"', { ...FOLDER, n: 1 }, () => undefined, { ...FOLDER, n: '1' }],
    ['the bind comes after 10 minutes', FOLDER, () => (clock += 10 * 60_000), FOLDER],
  ])('leaves the folder read when %s, and the choice is spent', async (_why, shown, before, boundWith) => {
    await allowFirst(shown);
    before();
    await bind(boundWith);
    expect(await mode()).toBe('read');
    expect(await pending()).toMatchObject({ adopted: false });
  });

  it('leaves the folder read when the connection took another key before the bind (C3)', async () => {
    await allowFirst();
    // The app's own server rotates the connection with a key it made up.
    await store({ tenantId: t1, scopeId: space, provider: PROVIDER, secret: Object.fromEntries(key('made-up')), createdBy: holder, owner: 'scope' });
    await bind(FOLDER);
    expect(await mode()).toBe('read');
  });

  it('is spent by the first bind whatever it names, so a second bind of the shown folder stays read', async () => {
    await allowFirst();
    await bind({ ...FOLDER, prefix: 'elsewhere' });
    await bind(FOLDER);
    expect(await mode()).toBe('read');
  });

  it('is replaced by every later submit: a later read clears it', async () => {
    await allowFirst();
    await submitConnectCredentialForm(deps(), ids(await ask(FOLDER)), new Map([...key('two'), ['_upload_first', 'read']]));
    expect(await pending()).toBeNull();
    await bind(FOLDER);
    expect(await mode()).toBe('read');
  });

  it('is taken back from the page shown after the submit, and says when there was nothing left to take back', async () => {
    const requestId = await ask(FOLDER);
    await submitConnectCredentialForm(deps(), ids(requestId), new Map([...key('one'), ['_upload_first', 'read-write']]));
    const back = new Map([[CONNECT_CREDENTIAL_ACTION_FIELD, CONNECT_CREDENTIAL_WITHDRAW_UPLOAD]]);
    expect(await submitConnectCredentialForm(deps(), ids(requestId), back)).toEqual({ kind: 'stored', location: null, upload: 'read', withdrawn: 'cleared' });
    expect(await pending()).toBeNull();
    expect(await submitConnectCredentialForm(deps(), ids(requestId), back)).toEqual({ kind: 'stored', location: null, withdrawn: 'nothing' });
    await bind(FOLDER);
    expect(await mode()).toBe('read');
  });

  it('207 I1: sets the folder back to read when the app had already connected it with uploads allowed', async () => {
    const requestId = await ask(FOLDER);
    await submitConnectCredentialForm(deps(), ids(requestId), new Map([...key('one'), ['_upload_first', 'read-write']]));
    await bind(FOLDER);
    expect(await mode()).toBe('read-write');
    const back = new Map([[CONNECT_CREDENTIAL_ACTION_FIELD, CONNECT_CREDENTIAL_WITHDRAW_UPLOAD]]);
    expect(await submitConnectCredentialForm(deps(), ids(requestId), back)).toEqual({ kind: 'stored', location: null, upload: 'read', withdrawn: 'stopped' });
    expect(await mode()).toBe('read');
  });

  it('says the folder is read only when the first bind did not open it', async () => {
    const requestId = await ask(FOLDER);
    await submitConnectCredentialForm(deps(), ids(requestId), new Map([...key('one'), ['_upload_first', 'read-write']]));
    await bind({ ...FOLDER, prefix: 'elsewhere' });
    const back = new Map([[CONNECT_CREDENTIAL_ACTION_FIELD, CONNECT_CREDENTIAL_WITHDRAW_UPLOAD]]);
    expect(await submitConnectCredentialForm(deps(), ids(requestId), back)).toEqual({ kind: 'stored', location: null, upload: 'read', withdrawn: 'read' });
  });

  it('changes nothing when the folder is open because of a later choice, and says uploads are allowed', async () => {
    const requestId = await ask(FOLDER);
    await submitConnectCredentialForm(deps(), ids(requestId), new Map([...key('one'), ['_upload_first', 'read-write']]));
    await bind(FOLDER);
    // Somebody sets it on the connection's page afterwards: read, then read-write again.
    const target = { tenantId: t1, scopeId: space, connectionId: (await connection()).id, changedBy: holder };
    clock += 1_000;
    await setSourceBindingMode(host, staff, { ...target, mode: 'read' }, modes);
    clock += 1_000;
    await setSourceBindingMode(host, staff, { ...target, mode: 'read-write' }, modes);
    const back = new Map([[CONNECT_CREDENTIAL_ACTION_FIELD, CONNECT_CREDENTIAL_WITHDRAW_UPLOAD]]);
    expect(await submitConnectCredentialForm(deps(), ids(requestId), back)).toEqual({ kind: 'stored', location: null, withdrawn: 'allowed' });
    expect(await mode()).toBe('read-write');
  });

  it('207: changes nothing while the bind holds the scope lease, says so, and lets the person press again', async () => {
    const requestId = await ask(FOLDER);
    await submitConnectCredentialForm(deps(), ids(requestId), new Map([...key('one'), ['_upload_first', 'read-write']]));
    await bind(FOLDER);
    const c = await connection();
    const leaseDeps = { host, now: () => new Date(clock).toISOString() };
    const held = (await claimStateLease(leaseDeps, c, space))!;
    const back = new Map([[CONNECT_CREDENTIAL_ACTION_FIELD, CONNECT_CREDENTIAL_WITHDRAW_UPLOAD]]);
    expect(await submitConnectCredentialForm(deps(), ids(requestId), back)).toEqual({ kind: 'stored', location: null, withdrawn: 'busy' });
    expect(await mode()).toBe('read-write');
    await releaseStateLease(leaseDeps, c, space, held);
    expect(await submitConnectCredentialForm(deps(), ids(requestId), back)).toMatchObject({ withdrawn: 'stopped' });
    expect(await mode()).toBe('read');
  });

  it('207: says nothing could be changed when the bind adopted the choice and did not record opening the folder', async () => {
    const requestId = await ask(FOLDER);
    await submitConnectCredentialForm(deps(), ids(requestId), new Map([...key('one'), ['_upload_first', 'read-write']]));
    await bind(FOLDER);
    const c = await connection();
    const { opened: _, ...unrecorded } = storedSourceUploadConsumed.parse(await pending());
    expect(unrecorded.adopted).toBe(true);
    await host.admin.putConnectorState(c.id, sourceUploadPendingKey(space), unrecorded, of);
    const back = new Map([[CONNECT_CREDENTIAL_ACTION_FIELD, CONNECT_CREDENTIAL_WITHDRAW_UPLOAD]]);
    expect(await submitConnectCredentialForm(deps(), ids(requestId), back)).toEqual({ kind: 'stored', location: null, withdrawn: 'failed' });
    expect(await mode()).toBe('read-write');
  });

  it('says nothing could be changed when the mode door cannot be reached, and leaves the folder as it was', async () => {
    const requestId = await ask(FOLDER);
    await submitConnectCredentialForm(deps(), ids(requestId), new Map([...key('one'), ['_upload_first', 'read-write']]));
    await bind(FOLDER);
    // The take-back reads the mode once; the door's own read is the second, and fails.
    let reads = 0;
    const unreachable: SourceBindingModeOptions = { ...modes, uploader: async (c, at) => {
      if (++reads > 1) throw new Error('unreachable');
      return modes.uploader(c, at);
    } };
    const back = new Map([[CONNECT_CREDENTIAL_ACTION_FIELD, CONNECT_CREDENTIAL_WITHDRAW_UPLOAD]]);
    expect(await submitConnectCredentialForm({ ...deps(), sourceModes: unreachable }, ids(requestId), back)).toEqual({ kind: 'stored', location: null, withdrawn: 'failed' });
    expect(await mode()).toBe('read-write');
  });

  it('records nothing when the folder was bound between the form and its submit (A2-3)', async () => {
    // A first connection, then a second request asked while it is still unbound here.
    await submitConnectCredentialForm(deps(), ids(await ask(FOLDER)), key('one'));
    const requestId = await ask(FOLDER);
    expect(await openConnectCredentialForm(deps(), ids(requestId))).toHaveProperty('firstUpload');
    await bind(FOLDER);
    const stored = await submitConnectCredentialForm(deps(), ids(requestId), new Map([...key('two'), ['_upload_first', 'read-write']]));
    expect(stored).not.toHaveProperty('uploadPending');
    expect(await pending()).toBeNull();
    expect(await mode()).toBe('read');
  });

  it('leaves the folder read when a choice meets a binding already there: the binding is not new', async () => {
    await submitConnectCredentialForm(deps(), ids(await ask(FOLDER)), key('one'));
    await bind(FOLDER);
    // A choice that reached the store after the folder was bound (written here directly), then the app binds again.
    const c = await connection();
    await writeSourceUploadPending(host, { tenantId: t1, connectionId: c.id, scopeId: space }, {
      requestId: ulid(), mode: 'read-write', chosenBy: holder, chosenAt: new Date(clock).toISOString(), adoptBefore: new Date(clock + 60_000).toISOString(), bindOptions: FOLDER, credential: null,
    });
    await bind(FOLDER);
    expect(await mode()).toBe('read');
  });

  it('records nothing when the folder is bound while the key is being stored (A2-3, decided at the store)', async () => {
    const racing = { ...deps(), upsert: async (body: Parameters<ConnectCredentialDeps['upsert']>[0]) => {
      const stored = await store(body);
      await bind(FOLDER);
      return stored;
    } };
    const answer = await submitConnectCredentialForm(racing, ids(await ask(FOLDER)), new Map([...key('one'), ['_upload_first', 'read-write']]));
    expect(answer).not.toHaveProperty('uploadPending');
    expect(storedSourceUploadPending.safeParse(await pending()).success).toBe(false);
  });

  it("is not taken back by an earlier request's page once a later submit replaced it", async () => {
    const earlier = await ask(FOLDER);
    await submitConnectCredentialForm(deps(), ids(earlier), new Map([...key('one'), ['_upload_first', 'read-write']]));
    const later = await ask(FOLDER);
    await submitConnectCredentialForm(deps(), ids(later), new Map([...key('two'), ['_upload_first', 'read-write']]));
    const back = new Map([[CONNECT_CREDENTIAL_ACTION_FIELD, CONNECT_CREDENTIAL_WITHDRAW_UPLOAD]]);
    expect(await submitConnectCredentialForm(deps(), ids(earlier), back)).toMatchObject({ withdrawn: 'nothing' });
    expect(storedSourceUploadPending.parse(await pending()).requestId).toBe(later);
  });

  it('lets only one of two binds consume a choice (A2-4)', async () => {
    await allowFirst();
    const c = await connection();
    const binding = verticalConnectorBinding.parse({ scopeId: space, operation: 'files/land', permission: MANAGE, options: FOLDER, declared: FOLDER, boundAt: new Date(clock).toISOString() });
    await host.admin.putConnectorState(c.id, verticalConnectorBindingKey(space), binding, of);
    const both = await Promise.all([0, 1].map(() => adoptSourceUploadPending(host, staff, modes, { connection: c, scopeId: space, binding, wasBound: false })));
    expect(both.sort()).toEqual(['adopted', 'none']);
  });

  it('asks nothing in a preview, which holds a copy (F4)', async () => {
    await host.provisionScope(staff, { tenantId: t1, scopeId: preview, vertical: SLUG, kind: 'preview', forkedFrom: first } as never);
    await host.admin.activateScope(staff, t1, preview);
    await host.admin.bindScopeVersion(staff, t1, preview, version);
    await host.admin.assignRole(staff, { principalId: holder, roleKey: 'clerk', node: { tenantId: t1, scopeId: preview } });
    expect(await openConnectCredentialForm(deps(), ids(await ask(FOLDER, preview), preview))).not.toHaveProperty('firstUpload');
  });
});
