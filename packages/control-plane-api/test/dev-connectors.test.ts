import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { devConnectorNetwork, SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import {
  assertAllowed,
  ulid,
  undeclaredOperations,
  webCryptoSecretBox,
  type ConnectorResponse,
  type FetchLike,
  type ModuleRegistration,
  type OperationHandler,
} from '@substrat-run/kernel';
import { moduleManifest, SOURCE_CREDENTIAL_GENERATION_KEY, permissionKey, platformActorId, scopeId, tenantId, verticalConnectorStateKey, type ScopeId } from '@substrat-run/contracts';
import { connectorDoorOf, defineConnectors, localConnectorCalls } from '@substrat-run/vertical-host/connectors';
import { devConnectorPlatform } from '../src/index.js';

/**
 * A local run of a vertical-defined connector (#3379): the control plane's own proxy over the dev
 * server's SQLite host, calling the connector through the routes a deployment serves, with its
 * `fetch` held to the declared hosts as the egress worker holds it. Nothing here is a fake of the
 * platform or of the vertical; only the provider's network is.
 */
describe('a local run of a vertical-defined connector', () => {
  const PROVIDER = 'acme.box';
  const SLUG = 'acme-docs';
  const LAND = permissionKey.parse('docs:land');
  let dir: string;
  let host: SqliteScopeHost;
  let a: ScopeId;
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  let sent: string[];
  let acks: string[];
  let refusals: { status: number; egress: string | null; host: unknown }[];

  const docs: ModuleRegistration = {
    manifest: moduleManifest.parse({
      id: '@acme/docs',
      version: '1.0.0',
      kernelContract: '^0.0.1',
      permissions: [{ key: 'docs:land', description: 'land a document' }],
      events: { emits: [{ type: 'docs.landed', schemaVersion: 1 }], consumes: [] },
      migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
      attachmentTargets: [],
      entitlementKey: 'docs',
    }),
    ...undeclaredOperations('a test fixture standing in for the landing operation and the write-back', {
      'docs/land': (async (ctx, input: { ref: string }) => {
        assertAllowed(await ctx.check(LAND));
        ctx.emit({ type: 'docs.landed', schemaVersion: 1, entity: { entityType: 'doc', entityId: input.ref }, piiClass: 'none', payload: { ref: input.ref } });
        return { landed: input.ref };
      }) as OperationHandler<never, unknown>,
      'docs/ack': (async (ctx, input: { ref: string }) => {
        assertAllowed(await ctx.check(LAND));
        acks.push(input.ref);
        return { ok: true };
      }) as OperationHandler<never, unknown>,
    }),
  };

  const connectors = defineConnectors({
    [PROVIDER]: {
      label: 'Box',
      description: 'A document box.',
      fields: [{ key: 'token', label: 'Token', secret: true }],
      grants: ['docs:land'],
      events: ['docs.landed'],
      async probeCandidate(secret, { fetch }) {
        const r = await fetch('https://box.example/whoami', { headers: { authorization: `Bearer ${secret.token}` } });
        return r.ok ? { ok: true, accountLabel: 'acct-1' } : { ok: false, error: `box answered ${r.status}` };
      },
      async probe(ctx) {
        const r = await ctx.fetch('https://box.example/whoami', { headers: { authorization: `Bearer ${ctx.secret.token}` } });
        return { ok: r.ok };
      },
      async sweep(ctx) {
        const after = ((await ctx.state.get('cursor')) as string | undefined) ?? '';
        await ctx.fetch(`https://box.example/items?after=${after}`);
        await ctx.land({ ref: 'doc-1' });
        await ctx.state.put('cursor', 'c1');
        return { landed: 1 };
      },
      async dispatch(ctx, event) {
        const r = (await ctx.fetch('https://elsewhere.example/hook')) as unknown as Response;
        refusals.push({ status: r.status, egress: r.headers.get('x-substrat-egress'), host: ((await r.json()) as { host?: unknown }).host });
        // A write-back from a dispatch: run inside the delivery, this would wedge the scope.
        await ctx.invoke('docs/ack', { ref: (event.payload as { ref: string }).ref });
      },
    },
  });

  const network: FetchLike = async (url) => {
    sent.push(url);
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }) as unknown as ConnectorResponse;
  };
  const platformFor = (outbound: string[], log: (line: string) => void = () => {}, fetch: FetchLike = network) =>
    devConnectorPlatform({
      host,
      actor: staff,
      vertical: SLUG,
      declarations: connectors.declarations(),
      outbound,
      call: localConnectorCalls({ connectors, host: connectorDoorOf(host), fetch }),
      log,
    });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'dev-connectors-'));
    sent = [];
    acks = [];
    refusals = [];
    a = scopeId.parse(ulid());
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)) });
    host.registerModule(docs);
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    await host.admin.grantEntitlement(staff, t, 'docs');
    await host.admin.registerVertical(staff, { slug: SLUG, name: 'Acme Docs', source: 'builtin' });
    await host.provisionScope(staff, { tenantId: t, scopeId: a, jurisdiction: 'eu', vertical: SLUG });
    await host.admin.activateScope(staff, t, a);
  });

  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('raises the credential generation on a rotation, as the platform does, so a chosen upload mode reads read (#4315)', async () => {
    const platform = platformFor(['box.example'], () => undefined);
    const { connectionId } = await platform.connect({ tenantId: t, scopeId: a, provider: PROVIDER, secret: { token: 't0k' } });
    expect(await host.admin.getConnectorState(connectionId, SOURCE_CREDENTIAL_GENERATION_KEY)).toBeUndefined();
    await platform.connect({ tenantId: t, scopeId: a, provider: PROVIDER, secret: { token: 't1k' } });
    expect(await host.admin.getConnectorState(connectionId, SOURCE_CREDENTIAL_GENERATION_KEY)).toMatchObject({ generation: 1 });
  });

  it('connects, sweeps into the scope as the connection and dispatches what it landed, through the hosted call contract', async () => {
    const lines: string[] = [];
    const platform = platformFor(['box.example'], (line) => lines.push(line));

    const { connectionId, created } = await platform.connect({ tenantId: t, scopeId: a, provider: PROVIDER, secret: { token: 't0k' } });
    expect(created).toBe(true);
    expect((await platform.probe(connectionId)).ok).toBe(true);
    await platform.bind(connectionId, { scopeId: a, operation: 'docs/land', permission: LAND });

    expect(await platform.sweep()).toEqual([{ connectionId, provider: PROVIDER, result: { found: 1, failed: [], landed: 1 } }]);
    await platform.settled();

    // The state write came back in the answer and the platform applied it under its own key.
    expect(await host.admin.getConnectorState(connectionId, verticalConnectorStateKey(a, 'cursor'))).toBe('c1');
    // The landed event was dispatched, and its write-back reached the scope as the connection.
    expect(acks).toEqual(['doc-1']);
    expect(lines).toEqual([expect.stringMatching(/acme\.box dispatched docs\.landed/)]);
    // The undeclared host was answered as the egress worker answers it, and never sent.
    expect(refusals).toEqual([{ status: 403, egress: 'refused', host: 'elsewhere.example' }]);
    expect(sent).toEqual(['https://box.example/whoami', 'https://box.example/whoami', 'https://box.example/items?after=']);
  });

  it('refuses a host the vertical does not declare before anything is sent, so nothing is connected', async () => {
    const platform = platformFor([]);

    await expect(platform.connect({ tenantId: t, scopeId: a, provider: PROVIDER, secret: { token: 't0k' } })).rejects.toThrow(
      /was not made: the platform refused this app's request to 'box\.example' before it was sent/,
    );
    expect(sent).toEqual([]);
    expect(await host.admin.listConnections(staff, { tenantId: t })).toEqual([]);
  });

  it('records a sweep once and replays it with the provider unreachable, still held to the declared hosts', async () => {
    const dataDir = join(dir, '.data');
    // One platform per dev host, as a dev server has; the run is restarted in another mode by its network.
    let net = devConnectorNetwork({ dataDir, mode: 'record', fetch: network }).fetch;
    const platform = platformFor(['box.example'], () => {}, (url, init) => net(url, init));
    const { connectionId } = await platform.connect({ tenantId: t, scopeId: a, provider: PROVIDER, secret: { token: 't0k' } });
    await platform.bind(connectionId, { scopeId: a, operation: 'docs/land', permission: LAND });
    await platform.sweep();
    await platform.settled();
    const recorded = sent.length;

    const unreachable: FetchLike = async () => {
      throw new Error('the provider was reached');
    };
    net = devConnectorNetwork({ dataDir, mode: 'replay', fetch: unreachable }).fetch;
    // A replay repeats a recorded run from where it started, as a freshly seeded dev world does: with
    // the cursor the sweep advanced, it asks for a page nobody recorded, and fails naming it.
    await host.admin.putConnectorState(connectionId, verticalConnectorStateKey(a, 'cursor'), null);
    expect(await platform.sweep(connectionId)).toEqual([{ connectionId, provider: PROVIDER, result: { found: 1, failed: [], landed: 1 } }]);
    await platform.settled();

    expect(sent).toHaveLength(recorded);
    expect(acks).toEqual(['doc-1', 'doc-1']);
    // The undeclared host is refused before the recording is asked, in replay as in record.
    expect(refusals.map((r) => r.egress)).toEqual(['refused', 'refused']);
  });

  it('reaches the address typed at connect beside the declared hosts, over https alone, and no other (D-98)', async () => {
    const tried: Record<string, number> = {};
    const own = defineConnectors({
      'acme.files': {
        label: 'Files',
        description: 'A file store.',
        fields: [{ key: 'endpoint', label: 'Address', secret: false, reaches: true }],
        grants: [],
        events: [],
        probeCandidate: async (secret, { fetch }) => ({ ok: (await fetch(`${secret.endpoint}/in`)).ok }),
        async probe(ctx) {
          const at = ctx.secret.endpoint!;
          for (const url of [`${at}/out`, at.replace('https:', 'http:'), `${at}:9000`, 'https://other.example.com/']) tried[url] = (await ctx.fetch(url)).status;
          return { ok: true };
        },
      },
    });
    const platform = devConnectorPlatform({
      host, actor: staff, vertical: SLUG, declarations: own.declarations(), outbound: [],
      call: localConnectorCalls({ connectors: own, host: connectorDoorOf(host), fetch: network }),
      log: () => {},
    });
    const connect = (endpoint: string) => platform.connect({ tenantId: t, scopeId: a, provider: 'acme.files', secret: { endpoint } });

    await expect(connect('http://localhost:9000')).rejects.toThrow(/Address: .*over https only/);
    const { connectionId } = await connect('https://files.example.com');
    await platform.probe(connectionId);
    expect(tried).toEqual({ 'https://files.example.com/out': 200, 'http://files.example.com': 403, 'https://files.example.com:9000': 403, 'https://other.example.com/': 403 });
    expect(sent).toEqual(['https://files.example.com/in', 'https://files.example.com/out']);
  });
});
