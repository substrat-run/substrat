import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CREDENTIAL_REF_HEADER, credentialRefHeader } from '@substrat-run/contracts';

/**
 * D-91, broker RFC §6.4, on workerd: who a call through the egress gate comes from, attested by the
 * platform and never by the app. An app's code runs in a facet whose only network is the platform's exit;
 * the exit names the tenant and scope the platform pinned; the gate and the fence are this worker's. The
 * fence trusts that name only for a release its upload marked as running the platform's host on a build
 * the fence's own table trusts, takes only WHICH scope from it, and asks the directory whose scope it is
 * and of what kind. Each case below is an attempt by app code to be taken for a caller it is not.
 */
let mf: Miniflare;
let sent: Request[] = [];

async function web(request: Request): Promise<Response> {
  sent.push(request);
  return new Response('out there');
}

beforeAll(async () => {
  const out = await build({
    entryPoints: [fileURLToPath(new URL('./gate-attest-entry.ts', import.meta.url).href)],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    conditions: ['workerd', 'worker', 'import'],
    mainFields: ['module', 'main'],
    external: ['cloudflare:workers', 'node:*'],
    write: false,
  });
  mf = new Miniflare({
    modules: [{ type: 'ESModule', path: 'worker.mjs', contents: out.outputFiles[0]!.text }],
    compatibilityDate: '2026-07-01',
    compatibilityFlags: ['nodejs_compat'],
    workerLoaders: { LOADER: {} },
    bindings: {
      PLATFORM_BASE_DOMAINS: 'substrat.run',
      PLATFORM_CP_URL: 'https://console.substrat.net',
      SUBSTRAT_PLATFORM_DOMAINS: 'substrat.run,substrat.net',
      CREDENTIAL_INJECTION: 'on',
      GATED_FENCE: 'on',
    },
    serviceBindings: { ROUTER: web },
    outboundService: web,
  });
  await mf.ready;
});
afterAll(async () => {
  await mf?.dispose();
});
beforeEach(() => {
  sent = [];
});

const DIGEST = 'f'.repeat(64);
const TRUSTED = [{ digest: DIGEST, version: '0.1.0', state: 'trusted' }];
const REVOKED = [{ digest: DIGEST, version: '0.1.0', state: 'revoked', revoked: { on: '2026-12-24', reason: 'a hole in the host' } }];
/** The props an upload writes for a release on the platform's host (`wfp.ts`), and for one that is not. */
const ISOLATED = { app: 'acme', version: '01VERSION', hosts: ['api.declared.example'], isolated: true, hostDigest: DIGEST };
const PLAIN = { app: 'acme', version: '01VERSION', hosts: ['api.declared.example'] };
const DIRECTORY = {
  install: { tenant: 't1', app: 'acme', status: 'active', primary: true, policy: null },
  fork: { tenant: 't1', app: 'acme', status: 'active', primary: false, policy: null },
  preview: { tenant: 't1', app: 'acme', status: 'active', primary: false, policy: null },
  'other-app': { tenant: 't1', app: 'board', status: 'active', primary: true },
  'other-tenant': { tenant: 't2', app: 'acme', status: 'active', primary: true },
};
const REF = credentialRefHeader({ provider: 'acme.crm', field: 'apiKey' });
/** What app code writes to pass for the install: the caller, the claimed tenant, and a credential to inject. */
const FORGED = {
  'x-substrat-egress-caller': JSON.stringify({ tenant: 't1', scope: 'install' }),
  'x-substrat-egress-tenant': 't1',
  [CREDENTIAL_REF_HEADER]: REF,
};

interface Outcome {
  calls: { status: number; platform: string | null; code?: string }[];
  resolved: unknown[];
  verdicts: string[];
  asks: number;
}

async function run(body: Record<string, unknown>): Promise<Outcome> {
  const res = await mf.dispatchFetch('http://host/', { method: 'POST', body: JSON.stringify({ builds: TRUSTED, directory: DIRECTORY, ...body }) });
  return (await res.json()) as Outcome;
}

describe('a call through the egress gate, attested by the platform', () => {
  it("sends the install's call with its credential, injected for the scope the platform pinned, and neither header leaves", async () => {
    const out = await run({ upload: ISOLATED, pin: { tenant: 't1', scope: 'install' }, tries: [{ url: 'https://api.declared.example/v1', headers: { [CREDENTIAL_REF_HEADER]: REF } }] });

    expect(out.calls).toEqual([{ status: 200, platform: null }]);
    expect(out.resolved).toEqual([{ vertical: 'acme', tenantId: 't1', scopeId: 'install' }]);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.headers.get('authorization')).toBe('Bearer sk_attested');
    for (const h of ['x-substrat-egress-caller', 'x-substrat-egress-tenant', CREDENTIAL_REF_HEADER]) expect(sent[0]!.headers.has(h)).toBe(false);
  });

  it.each([
    ['a fork', 'fork'],
    ['a preview', 'preview'],
  ])("answers %s of the install as a copy, though its code names the install: the exit writes over it, and the directory gives the kind", async (_name, scope) => {
    const out = await run({ upload: ISOLATED, pin: { tenant: 't1', scope }, tries: [{ url: 'https://api.declared.example/v1', headers: FORGED }] });

    expect(out.calls).toEqual([{ status: 403, platform: 'refused' }]);
    expect(out.verdicts).toEqual(['inert']);
    expect(out.resolved).toEqual([]);
    expect(sent).toEqual([]);
  });

  it.each([
    ["another app's scope", { tenant: 't1', scope: 'other-app' }],
    ["another tenant's scope, named as this tenant's", { tenant: 't1', scope: 'other-tenant' }],
    ['a scope the directory has no row for', { tenant: 't1', scope: 'gone' }],
  ])('refuses a caller naming %s, whatever the app code wrote', async (_name, pin) => {
    const out = await run({ upload: ISOLATED, pin, tries: [{ url: 'https://api.declared.example/v1', headers: FORGED }] });

    expect(out.calls).toEqual([{ status: 403, platform: 'refused' }]);
    expect(out.verdicts).toEqual(['refused']);
    expect(out.resolved).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("refuses the install's call while it is suspended", async () => {
    const out = await run({
      upload: ISOLATED,
      directory: { ...DIRECTORY, install: { ...DIRECTORY.install, status: 'suspended' } },
      pin: { tenant: 't1', scope: 'install' },
      tries: [{ url: 'https://api.declared.example/v1' }],
    });

    expect(out.verdicts).toEqual(['refused']);
    expect(sent).toEqual([]);
  });

  it('ignores a caller forged by app code holding the gate binding in a release not on the platform host', async () => {
    const out = await run({
      upload: PLAIN,
      holdsGate: true,
      pin: { tenant: 't1', scope: 'install' },
      tries: [
        { url: 'https://api.declared.example/v1', headers: FORGED, binding: true },
        { url: 'https://api.declared.example/v1', headers: { 'x-substrat-egress-caller': FORGED['x-substrat-egress-caller'] }, binding: true },
      ],
    });

    expect(out.calls).toEqual([{ status: 403, platform: 'refused' }, { status: 403, platform: 'refused' }]);
    expect(out.verdicts).toEqual(['credential', 'inert']);
    expect(out.resolved).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('gives no mark to a host build the fence does not know, though the upload marked it', async () => {
    const out = await run({ upload: ISOLATED, builds: [], pin: { tenant: 't1', scope: 'install' }, tries: [{ url: 'https://api.declared.example/v1' }] });

    expect(out.verdicts).toEqual(['inert']);
    expect(sent).toEqual([]);
  });

  it('stops a release already uploaded on a build once that build is revoked: the same props, its calls refused and not sent', async () => {
    const tries = [{ url: 'https://api.declared.example/v1', headers: { [CREDENTIAL_REF_HEADER]: REF } }];
    const before = await run({ upload: ISOLATED, builds: TRUSTED, pin: { tenant: 't1', scope: 'install' }, tries });
    expect(before.calls).toEqual([{ status: 200, platform: null }]);
    expect(sent).toHaveLength(1);
    sent = [];

    const after = await run({ upload: ISOLATED, builds: REVOKED, pin: { tenant: 't1', scope: 'install' }, tries });

    expect(after.calls).toEqual([{ status: 403, platform: 'refused' }]);
    expect(after.verdicts).toEqual(['refused']);
    expect(after.resolved).toEqual([]);
    expect(sent).toEqual([]);
  });
});

/**
 * D-91's answer 4: the tenant's own policy for the app, through the same exit, gate and fence. It is read off
 * the one answer the directory gives about the caller, so what each case counts is that single ask.
 */
describe("a call through the egress gate, narrowed by the tenant's own policy", () => {
  const UP = { ...ISOLATED, hosts: ['api.declared.example', '*.files.example'] };
  const under = (policy: unknown, scope = 'install') => ({ ...DIRECTORY, [scope]: { ...DIRECTORY[scope as 'install'], policy } });
  const at = (url: string) => [{ url, headers: { [CREDENTIAL_REF_HEADER]: REF } }];
  const install = { tenant: 't1', scope: 'install' };

  it.each([
    ['no policy', null],
    ['a policy denying another host', { deny: ['eu.files.example'] }],
    ['a policy allowing this one', { allow: ['api.declared.example'] }],
  ])('sends under %s, asking the directory once for the caller and the policy together', async (_name, policy) => {
    const out = await run({ upload: UP, directory: under(policy), pin: install, tries: at('https://api.declared.example/v1') });

    expect(out.calls).toEqual([{ status: 200, platform: null }]);
    expect(out.asks).toBe(1);
    expect(sent).toHaveLength(1);
  });

  it.each([
    ['a host the tenant denies', { deny: ['api.declared.example'] }, 'https://api.declared.example/v1'],
    ['a host under a wildcard the tenant denies', { deny: ['*.files.example'] }, 'https://eu.files.example/'],
    ['a declared host outside the tenant’s allow list', { allow: ['api.declared.example'] }, 'https://eu.files.example/'],
  ])('refuses %s, resolves no credential and sends nothing', async (_name, policy, url) => {
    const out = await run({ upload: UP, directory: under(policy), pin: install, tries: at(url) });

    expect(out.calls).toEqual([{ status: 403, platform: null, code: 'tenant-denied' }]);
    expect(out.asks).toBe(1);
    expect(out.resolved).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('never widens: an allow list naming an undeclared host and a platform one opens neither, and asks nobody', async () => {
    const policy = { allow: ['evil.example.net', 'app.substrat.run'] };
    const out = await run({ upload: UP, directory: under(policy), pin: install, tries: [...at('https://evil.example.net/'), ...at('https://app.substrat.run/')] });

    expect(out.calls.map((c) => c.code)).toEqual(['undeclared', 'platform-denied']);
    expect(out.asks).toBe(0);
    expect(sent).toEqual([]);
  });

  it.each([
    ['the directory cannot be asked', { directoryDown: true }],
    ['the answer carries no policy field', { directory: { ...DIRECTORY, install: { tenant: 't1', app: 'acme', status: 'active', primary: true } } }],
    ['what is stored is no policy', { directory: under('unreadable') }],
    ['the policy holds a spelling the gate does not read', { directory: under({ deny: ['API.declared.example'] }) }],
  ])('sends nothing when %s', async (_name, over) => {
    const out = await run({ upload: UP, pin: install, tries: at('https://api.declared.example/v1'), ...over });

    expect(out.calls).toEqual([{ status: 403, platform: null, code: 'tenant-policy-unavailable' }]);
    expect(out.resolved).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("judges each tenant by its own policy: one tenant's denial leaves another's call to the same host alone", async () => {
    const directory = { ...under({ deny: ['api.declared.example'] }), 'other-tenant': { ...DIRECTORY['other-tenant'], policy: null } };
    const tries = [{ url: 'https://api.declared.example/v1', headers: FORGED }];

    const denied = await run({ upload: UP, directory, pin: install, tries });
    const other = await run({ upload: UP, directory, pin: { tenant: 't2', scope: 'other-tenant' }, tries });

    expect(denied.calls).toEqual([{ status: 403, platform: null, code: 'tenant-denied' }]);
    expect(other.calls).toEqual([{ status: 200, platform: null }]);
    expect(sent).toHaveLength(1);
  });

  it('takes a change at the next call', async () => {
    const tries = at('https://api.declared.example/v1');
    expect((await run({ upload: UP, directory: under(null), pin: install, tries })).calls[0]!.status).toBe(200);
    expect((await run({ upload: UP, directory: under({ deny: ['api.declared.example'] }), pin: install, tries })).calls[0]!.code).toBe('tenant-denied');
  });
});

/**
 * `examples/platform-host`, the app a person pushes to TEST to see the gate there: its own routes and the hosts its
 * package.json declares. Its `whoami` and its door are stand-ins; its two outside calls are its own code.
 */
describe("the platform-host fixture's outside calls", () => {
  const FIXTURE = fileURLToPath(new URL('../../../examples/platform-host/', import.meta.url).href);
  const declared = (JSON.parse(readFileSync(`${FIXTURE}package.json`, 'utf8')) as { substrat: { outbound: string[] } }).substrat.outbound;
  let app: string;
  beforeAll(async () => {
    const out = await build({
      stdin: {
        contents: `import { mountRoutes } from './src/routes.ts';
          const routes = new Map();
          mountRoutes({ get: (path, handler) => routes.set(path, handler) }, { stub: async () => ({ invoke: async () => ({}) }) });
          export default {
            async fetch(request) {
              const out = [];
              for (const path of await request.json()) out.push(await (await routes.get(path)({ json: (v) => Response.json(v) })).json());
              return Response.json(out);
            },
          };`,
        resolveDir: FIXTURE,
      },
      bundle: true,
      format: 'esm',
      write: false,
    });
    app = out.outputFiles[0]!.text;
  });

  it('reaches the host it declares, and is refused the one it does not, for which nothing is sent', async () => {
    const out = await run({
      app,
      upload: { ...ISOLATED, hosts: declared },
      pin: { tenant: 't1', scope: 'install' },
      tries: ['/api/fixture/outbound', '/api/fixture/outbound-undeclared'],
    });

    expect(out.calls).toEqual([
      { host: 'raw.githubusercontent.com', status: 200, bytes: 'out there'.length },
      { host: 'example.com', status: 403, code: 'undeclared' },
    ]);
    expect(sent.map((r) => new URL(r.url).hostname)).toEqual(['raw.githubusercontent.com']);
  });
});
