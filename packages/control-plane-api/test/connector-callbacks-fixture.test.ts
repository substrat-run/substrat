import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { UNSAFE_allowAllChecker, ulid, webCryptoSecretBox, type ModuleRegistration } from '@substrat-run/kernel';
import {
  connectionId,
  connectorConnectionSweepResult,
  permissionKey,
  platformActorId,
  scopeId,
  tenantId,
  verticalConnectorBindingKey,
  verticalConnectorDeclaration,
  type ConnectorCallRequest,
  type VerticalConnectorDeclaration,
} from '@substrat-run/contracts';
import { receiveConnectorWebhook, type VerticalConnectorDeps } from '../src/index.js';

/**
 * `examples/connector-callbacks`: the app a person pushes to TEST to try D-100 (a provider's webhook, verified before the
 * app runs) and D-91 (a consent round). Its connectors and its module are copied under this package, so they resolve
 * the workspace's `vertical-host` and `kernel` and not the ones npm serves, and driven the way the platform drives
 * them: the declarations a push carries, then a signed call through the control plane's own ingress, landing one row
 * through the app's own operation, and a wrong one refused with nothing run.
 */
const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, '..', '..', '..', 'examples', 'connector-callbacks');
const SIGNING = 'a-signing-secret-of-the-trial';
const NOW = '2026-12-27T12:00:00.000Z';
const enc = new TextEncoder();

async function sign(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(body)));
  return [...mac].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const delivery = async (body: string, secret = SIGNING) => new Headers({ 'x-hub-signature-256': `sha256=${await sign(secret, body)}`, 'x-github-event': 'push' });

interface Loaded {
  connectors: { declarations(): VerticalConnectorDeclaration[]; definition(p: string): { webhook?: { handle(ctx: unknown, d: unknown): Promise<{ scopes: { scopeId: string; land: unknown[] }[] }> } } | undefined };
  OAUTH_HOST: string;
}
let copy: string;
let loaded: Loaded;
let fixtureModule: ModuleRegistration;

beforeAll(async () => {
  copy = mkdtempSync(join(here, 'callbacks-copy-'));
  for (const dir of ['spec', 'src']) {
    mkdirSync(join(copy, dir));
    for (const file of dir === 'spec' ? ['model.ts'] : ['connectors.ts', 'module.ts']) cpSync(join(fixture, dir, file), join(copy, dir, file));
  }
  // connectors.ts reads its provider host from the package.json beside src/, the one the deployed worker bundles too.
  writeFileSync(join(copy, 'package.json'), JSON.stringify({ substrat: { outbound: ['idp.trial.test'] } }));
  loaded = (await import(pathToFileURL(join(copy, 'src', 'connectors.ts')).href)) as Loaded;
  fixtureModule = ((await import(pathToFileURL(join(copy, 'src', 'module.ts')).href)) as { fixtureModule: ModuleRegistration }).fixtureModule;
});
afterAll(() => {
  rmSync(copy, { recursive: true, force: true });
});

describe('examples/connector-callbacks', () => {
  it('has a worker entry that hands its connectors to the platform surface (a generated one mounts none: probe and call answer 501)', () => {
    const entry = readFileSync(join(fixture, 'src', 'worker.ts'), 'utf8');
    expect(entry).toMatch(/import \{ connectors \} from '\.\/connectors\.js'/);
    expect(entry).toMatch(/mountPlatformSurface<Env>\(app, \{[^]*?\n  connectors,/);
  });

  it('declares what a push carries: a github webhook whose secret goes nowhere, and an OAuth round against the host package.json lists', () => {
    const declared = loaded.connectors.declarations().map((d) => verticalConnectorDeclaration.parse(d));
    const hook = declared.find((d) => d.provider === 'fixture.hook')!;
    const idp = declared.find((d) => d.provider === 'fixture.idp')!;
    expect(hook.webhook).toEqual({ scheme: 'github', secretField: 'signingSecret' });
    expect(hook.fields.find((f) => f.key === 'signingSecret')).toMatchObject({ secret: true, sentTo: { hosts: [] } });
    expect(hook.grants).toEqual(['callbacks:land']);
    expect(loaded.OAUTH_HOST).toBe('idp.trial.test');
    expect(idp).toMatchObject({ credential: 'injected', oauth: { authorizeUrl: 'https://idp.trial.test/authorize', tokenUrl: 'https://idp.trial.test/token', accessField: 'accessToken' } });
    expect(idp.fields[0]).toMatchObject({ key: 'accessToken', sentTo: { hosts: ['idp.trial.test'] }, injectAs: { as: 'bearer' } });
  });

  describe('a signed call through the control plane ingress', () => {
    let dir: string;
    let host: SqliteScopeHost;
    const staff = platformActorId.parse(ulid());
    const t = tenantId.parse(ulid());
    const a = scopeId.parse(ulid());
    let id: string;
    let calls: ConnectorCallRequest[];

    const deps = (): VerticalConnectorDeps => ({
      host,
      actor: staff,
      now: () => NOW,
      resolve: async ({ scopeId: scope }) => ({
        declaration: verticalConnectorDeclaration.parse(loaded.connectors.declarations().find((d) => d.provider === 'fixture.hook')),
        target: { deploymentRef: 'ref-serving', slug: 'connector-callbacks', tenantId: t, scopeId: scope, hosts: [] },
      }),
      // The app's own `handle`, as its deployment would run it for the platform's `webhook` call.
      call: async (_target, request) => {
        calls.push(request);
        if (request.role !== 'webhook') return { status: 200, body: { ok: true, result: { scopes: [], more: false }, state: [], uses: [] } };
        const out = await loaded.connectors.definition('fixture.hook')!.webhook!.handle({ bindings: request.bindings }, request.delivery);
        // The shape the connector runtime gives a `webhook` answer (vertical-host's runConnectorCall).
        const result = connectorConnectionSweepResult.parse({ scopes: out.scopes.map((s) => ({ scopeId: s.scopeId, land: s.land, state: [] })), more: false });
        return { status: 200, body: { ok: true, result, state: [], uses: [] } };
      },
    });
    const receive = async (body: string, headers: Headers) => receiveConnectorWebhook(deps(), { connectionId: id, body: enc.encode(body), headers });
    const landed = async () => {
      const read = await (await host.getScope(staff as never, t, a)).invoke<{ deliveries: { id: string; event: string }[] }>('callbacks/read', {});
      return read.deliveries;
    };

    beforeAll(async () => {
      dir = mkdtempSync(join(tmpdir(), 'connector-callbacks-'));
      host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)) });
      host.registerModule(fixtureModule);
      await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
      await host.admin.grantEntitlement(staff, t, 'connector-callbacks');
      await host.admin.registerVertical(staff, { slug: 'connector-callbacks', name: 'Connector callbacks', source: 'builtin' });
      await host.provisionScope(staff, { tenantId: t, scopeId: a, jurisdiction: 'eu', vertical: 'connector-callbacks' });
      await host.admin.activateScope(staff, t, a);
      const cid = connectionId.parse(ulid());
      id = cid;
      await host.admin.createConnection(staff, { id: cid, tenantId: t, vertical: 'connector-callbacks', provider: 'fixture.hook', label: 'Fixture hook', scopes: [], secret: { signingSecret: SIGNING } });
      await host.admin.grantToConnection(staff, { connectionId: cid, permission: permissionKey.parse('callbacks:land'), node: { tenantId: t, scopeId: a }, grantedBy: staff });
      await host.admin.putConnectorState(cid, verticalConnectorBindingKey(a), { scopeId: a, operation: 'callbacks/land', permission: 'callbacks:land', options: {}, declared: {}, boundAt: NOW });
      calls = [];
    });
    afterAll(async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    });

    it('accepts a call signed with the typed secret, lands one row through the app, and lands it once when the provider repeats it', async () => {
      const body = '{"zen":"x"}';
      const ingress = await receive(body, await delivery(body));
      expect(ingress).toMatchObject({ status: 200, run: expect.any(Function) });
      expect(calls).toEqual([]); // the provider is answered before anything of the app runs
      expect(await ingress.run!()).toEqual({ landed: 1, failed: [] });
      expect(await landed()).toEqual([expect.objectContaining({ event: 'push', id: expect.stringMatching(/^sha256=[0-9a-f]{64}$/) })]);
      // The same signed bytes again: answered, nothing runs, nothing is landed twice.
      const again = await receive(body, await delivery(body));
      expect(again).toMatchObject({ status: 200 });
      expect(again.run).toBeUndefined();
      expect(await landed()).toHaveLength(1);
    });

    it('refuses a call signed with another secret, and one with no signature, with one 404 and nothing run', async () => {
      const before = calls.length;
      expect(await receive('{"a":1}', await delivery('{"a":1}', 'some-other-secret'))).toMatchObject({ status: 404 });
      expect(await receive('{"a":2}', new Headers({ 'x-github-event': 'push' }))).toMatchObject({ status: 404 });
      expect(calls).toHaveLength(before);
      expect(await landed()).toHaveLength(1);
    });
  });
});
