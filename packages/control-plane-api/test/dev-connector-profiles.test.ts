import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { devConnectorProfiles, SqliteScopeHost, type DevConnectorProfile } from '@substrat-run/adapter-sqlite';
import { assertAllowed, ulid, undeclaredOperations, webCryptoSecretBox, type ModuleRegistration, type OperationHandler } from '@substrat-run/kernel';
import { moduleManifest, permissionKey, platformActorId, scopeId, tenantId, type ConnectorRecording, type ScopeId } from '@substrat-run/contracts';
import { connectorDoorOf, defineConnectors, localConnectorCalls } from '@substrat-run/vertical-host/connectors';
import { devConnectorPlatform } from '../src/index.js';

/**
 * Mock profiles in a local run (connector-scripts.md §4): a recording per exact (tenant, app,
 * environment, scope), selected for each call by its target, answering instead of the provider.
 * A call no profile is keyed for, or a request its profile did not record, is refused; nothing
 * reaches the network.
 */
describe('mock profiles for a local run of a vertical-defined connector', () => {
  const PROVIDER = 'acme.box';
  const SLUG = 'acme-docs';
  const LAND = permissionKey.parse('docs:land');
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  let dir: string;
  let host: SqliteScopeHost;
  let a: ScopeId;
  let b: ScopeId;
  let live: ReturnType<typeof vi.fn>;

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
      'docs/land': (async (ctx, input: { ref: string }) => {
        assertAllowed(await ctx.check(LAND));
        return { landed: input.ref };
      }) as OperationHandler<never, unknown>,
    }),
  };

  const connectors = defineConnectors({
    [PROVIDER]: {
      label: 'Box',
      description: 'A document box.',
      fields: [{ key: 'token', label: 'Token', secret: true }],
      grants: ['docs:land'],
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
    },
  });

  /** A scrubbed recording answering each URL once with an empty JSON object. */
  const recording = (...urls: string[]): ConnectorRecording => ({
    version: 1,
    scrubbed: true,
    calls: urls.map((url) => ({
      request: { method: 'GET', url, headers: {}, body: null },
      response: { status: 200, headers: { 'content-type': 'application/json' }, body: { encoding: 'utf8', data: '{}' } },
    })),
  });
  const profile = (scope: string | null, rec: ConnectorRecording, environment = 'production'): DevConnectorProfile => ({
    tenantId: t,
    app: SLUG,
    environment,
    scopeId: scope,
    recording: rec,
  });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'dev-profiles-'));
    // The live network: globalFetch reads the global on each call, so a request sent anywhere lands here.
    live = vi.fn(async () => {
      throw new Error('the live network was reached');
    });
    vi.stubGlobal('fetch', live);
    a = scopeId.parse(ulid());
    b = scopeId.parse(ulid());
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)) });
    host.registerModule(docs);
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    await host.admin.grantEntitlement(staff, t, 'docs');
    await host.admin.registerVertical(staff, { slug: SLUG, name: 'Acme Docs', source: 'builtin' });
    for (const s of [a, b]) {
      await host.provisionScope(staff, { tenantId: t, scopeId: s, jurisdiction: 'eu', vertical: SLUG });
      await host.admin.activateScope(staff, t, s);
    }
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('answers each call from the profile keyed on its exact scope, and refuses a scope or a request no profile recorded', async () => {
    const profiles = devConnectorProfiles({
      profiles: [
        profile(null, recording('https://box.example/whoami')),
        profile(a, recording('https://box.example/items?after=')),
        // Same tenant and app, another scope: never b's.
        profile(scopeId.parse(ulid()), recording('https://box.example/items?after=')),
      ],
    });
    const platform = devConnectorPlatform({
      host,
      actor: staff,
      vertical: SLUG,
      declarations: connectors.declarations(),
      outbound: ['box.example'],
      call: localConnectorCalls({ connectors, host: connectorDoorOf(host), fetchFor: profiles.networkFor }),
      log: () => {},
    });

    // The connection-level probe answers from the connection-level profile; connecting on b as well
    // grants the one connection there.
    const { connectionId } = await platform.connect({ tenantId: t, scopeId: a, provider: PROVIDER, secret: { token: 't0k' } });
    await platform.connect({ tenantId: t, scopeId: b, provider: PROVIDER, secret: { token: 't0k' } });
    for (const s of [a, b]) await platform.bind(connectionId, { scopeId: s, operation: 'docs/land', permission: LAND });

    const [first] = await platform.sweep(connectionId);
    expect(first?.result).toEqual({
      found: 2,
      failed: [{ scopeId: b, error: expect.stringContaining(`no recording for tenant ${t}, app '${SLUG}', environment 'production', scope ${b}`), whole: true }],
      landed: 1,
    });

    // a's cursor moved: its profile has no answer for the next page, and it is refused, naming it.
    const [second] = await platform.sweep(connectionId);
    expect((second?.result as { failed: { scopeId: string; error: string }[] }).failed).toEqual(
      expect.arrayContaining([{ scopeId: a, error: expect.stringContaining('has no recorded answer for GET https://box.example/items?after=c1'), whole: true }]),
    );
    expect(live).not.toHaveBeenCalled();
  });

  it('refuses two recordings for one key, an environment a local run never selects, and a network beside the profiles', () => {
    expect(() => devConnectorProfiles({ profiles: [profile(a, recording()), profile(a, recording())] })).toThrow(/two recordings for tenant .* scope /);
    expect(() => devConnectorProfiles({ profiles: [profile(a, recording(), 'staging')] })).toThrow(/environment other than 'production'/);
    const profiles = devConnectorProfiles({ profiles: [] });
    expect(() => localConnectorCalls({ connectors, host: connectorDoorOf(host), fetch: async () => Promise.reject(new Error('x')), fetchFor: profiles.networkFor })).toThrow(
      /give `fetch` or `fetchFor`, not both/,
    );
  });
});
