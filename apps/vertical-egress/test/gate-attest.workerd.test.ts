import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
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
  install: { tenant: 't1', app: 'acme', status: 'active', primary: true },
  fork: { tenant: 't1', app: 'acme', status: 'active', primary: false },
  preview: { tenant: 't1', app: 'acme', status: 'active', primary: false },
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
  calls: { status: number; platform: string | null }[];
  resolved: unknown[];
  verdicts: string[];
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
