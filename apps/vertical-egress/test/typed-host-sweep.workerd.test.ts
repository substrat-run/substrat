import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import {
  migrationDigestOf,
  moduleManifest,
  permissionKey,
  platformActorId,
  scopeId,
  tenantId,
  verticalConnectorDeclaration,
  verticalConnectorStateKey,
  type ConnectionId,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { relayConnectionUpsert, verticalConnectorInspector, verticalConnectorSweeper } from '@substrat-run/control-plane-api';
import { runConnectorSweep, ulid, undeclaredOperations, webCryptoSecretBox, type FetchLike, type SweepRunInput } from '@substrat-run/kernel';
import { verticalConnectorBinderFor, verticalConnectorDepsFor } from '../../control-plane/src/vertical-connectors.js';

/**
 * #4846, the ordinary sweep end to end: the kernel's connector pass finds two teams' connections of one
 * app, binds what the running version declares and sweeps them side by side, through the control plane's
 * own deps, the version registry, and the production router and egress worker on workerd.
 *
 * typed-host-hop.workerd.test.ts holds one call at a time, handed its target, and says what Miniflare
 * cannot: that a dispatch namespace gives each dispatch its own outbound parameters.
 */
const PROVIDER = 'acme.files';
const SLUG = 'acme-docs';
const LAND = permissionKey.parse('docs:land');
const A = 'https://files-a.example.com/key';
const B = 'https://files-b.example.com/key';
const DECLARED = 'https://api.declared.example/key';
const REFUSED = '403 by the platform';

const staff = platformActorId.parse(ulid());
let mf: Miniflare;
let dir: string;
let host: SqliteScopeHost;
let sent: string[] = [];
let together: { open: number; release: () => void; all: Promise<void> };

/** The outside: a request to a typed address is held until both teams' are open at once, or answered 504 when the other never comes. */
async function web(request: Request): Promise<Response> {
  sent.push(request.url);
  if (request.url !== DECLARED) {
    if (++together.open >= 2) together.release();
    const alone = new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 2_000));
    if (await Promise.race([together.all.then(() => false), alone])) return new Response('alone', { status: 504 });
  }
  return new Response('stored');
}

beforeAll(async () => {
  const out = await build({
    entryPoints: [fileURLToPath(new URL('./typed-host-hop-entry.ts', import.meta.url).href)],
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
    workerLoaders: { LOADER: {} },
    bindings: { PLATFORM_BASE_DOMAINS: 'substrat.run', PLATFORM_CP_URL: 'https://console.substrat.net', SUBSTRAT_PLATFORM_DOMAINS: 'substrat.run,substrat.net' },
    serviceBindings: { ROUTER: web as never },
    outboundService: web as never,
  });
  await mf.ready;
});
afterAll(async () => {
  await mf?.dispose();
});

beforeEach(async () => {
  sent = [];
  let release = () => {};
  const all = new Promise<void>((resolve) => (release = resolve));
  together = { open: 0, release, all };
  dir = mkdtempSync(join(tmpdir(), 'typed-host-sweep-'));
  host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)) });
  host.registerModule({
    manifest: moduleManifest.parse({
      id: '@acme/docs',
      version: '1.0.0',
      kernelContract: '^0.0.1',
      permissions: [{ key: LAND, description: 'land a document' }],
      events: { emits: [], consumes: [] },
      migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
      attachmentTargets: [],
      entitlementKey: 'docs',
    }),
    ...undeclaredOperations('a test fixture: the sweep lands nothing', {}),
  });
  await host.admin.registerVertical(staff, { slug: SLUG, name: 'Acme Docs', source: 'builtin' });
});
afterEach(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Publishes the one version both teams run: its connector reaches the typed address and lands by declaration. */
async function publish(sweepsConnection: boolean): Promise<string> {
  const id = ulid();
  const declaration = verticalConnectorDeclaration.parse({
    provider: PROVIDER,
    label: 'Files',
    description: 'A file store.',
    fields: [
      { key: 'endpoint', label: 'Address', secret: false, reaches: true },
      { key: 'tries', label: 'What the app calls', secret: true },
    ],
    grants: [LAND],
    events: [],
    sweeps: true,
    binds: false,
    dispatches: false,
    ...(sweepsConnection ? { sweepsConnection: true } : {}),
  });
  const migrations = [{ moduleId: 'fixture', version: '0001-fixture', sql: '-- none' }];
  await host.admin.publishVersion(staff, {
    id, verticalSlug: SLUG, version: `1.0.${id.toLowerCase()}`, manifestDigest: `m-${id}`, permissionDigest: 'p',
    migrationDigest: await migrationDigestOf({ doClasses: [], migrations }), deploymentRef: `${SLUG}--v1`,
    manifestJson: JSON.stringify({
      migrations,
      connectors: [declaration],
      outbound: [new URL(DECLARED).hostname],
      registry: {
        permissions: [{ key: LAND, description: 'land a document', declaredBy: ['@acme/docs'] }],
        roles: [],
        entityGrants: [],
        connections: [{ provider: PROVIDER, operation: 'docs/land', permission: LAND, options: {}, declaredBy: ['@acme/docs'] }],
      },
    }),
  } as Parameters<typeof host.admin.publishVersion>[1]);
  await host.admin.admitVersion(staff, id);
  await host.admin.promoteVersion(staff, SLUG, 'prod', id);
  return id;
}

/** The control plane's environment, its router reached over workerd. */
const envWith = (SUBSTRAT_PLATFORM_DOMAINS = 'substrat.run,substrat.net') => ({
  SUBSTRAT_PLATFORM_DOMAINS,
  // The app runs its connector in its own script: the directory records no platform host build for it (D-91).
  CONTROL_PLANE: { idFromName: (n: string) => n, get: () => ({ deploymentPlatformHost: async () => undefined }) } as never,
  CONNECTOR_CALLS: {
    call: async (target: unknown, call: unknown) =>
      (await (await mf.dispatchFetch('http://router/', { method: 'POST', body: JSON.stringify({ target, call }) })).json()) as { status: number; body: unknown },
  } as never,
});
type Team = { t: TenantId; s: ScopeId; connection: ConnectionId };

/** A team of its own with the app installed, its connection saved through the door a person types into. */
async function team(versionId: string, endpoint: string, tries: string[]): Promise<Team> {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await host.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'Acme' });
  await host.admin.grantEntitlement(staff, t, 'docs');
  await host.provisionScope(staff, { tenantId: t, scopeId: s, jurisdiction: 'eu', vertical: SLUG });
  await host.admin.activateScope(staff, t, s);
  await host.admin.bindScopeVersion(staff, t, s, versionId as never);
  const deps = verticalConnectorDepsFor(envWith(), host as never, staff);
  const saved = await relayConnectionUpsert(
    host,
    staff,
    { tenantId: t, scopeId: s, provider: PROVIDER, secret: { endpoint, tries: JSON.stringify(tries) }, createdBy: 'a-person' },
    {
      declarationOf: (provider, context) => deps.resolve({ ...context, scopeId: null, provider }),
      probeCandidate: async (provider, typed, context) => verticalConnectorInspector(deps, provider, context).probeCandidate(typed),
      typedHosts: { platformDomains: ['substrat.run', 'substrat.net'], attempt: async () => true },
    },
  );
  return { t, s, connection: saved.connectionId };
}

/** The pass the control plane's cron runs, over every connection in the directory. */
async function pass(env: ReturnType<typeof envWith>) {
  const runs: SweepRunInput[] = [];
  const report = await runConnectorSweep(host, {
    actor: staff,
    fetch: (() => Promise.reject(new Error('the pass itself calls nobody'))) as unknown as FetchLike,
    sweepers: {},
    sweeperFor: (c) => verticalConnectorSweeper(verticalConnectorDepsFor(env, host as never, staff), c),
    connectionLandings: {
      read: (slug, id) => host.versionConnectionLandings(slug, id),
      binders: {},
      binderFor: verticalConnectorBinderFor(env, host as never, staff),
    },
    recordSweepRun: async (run) => void runs.push(run),
  });
  expect(report.errors).toEqual([]);
  return { report, outcomes: runs.map((r) => [r.tenantId, r.connectionId, r.outcome]).sort() };
}

it.each([
  ['one call per install', false],
  ['one call for the whole connection', true],
])("sweeps two teams' connections at once, %s, each to the address its own customer typed", async (_, whole) => {
  const version = await publish(whole);
  const one = await team(version, A, [A, B, DECLARED]);
  const two = await team(version, B, [B, A, DECLARED]);
  expect(sent).toEqual([]);

  const { report, outcomes } = await pass(envWith());

  expect(report).toMatchObject({ connectionsSwept: 2, connectionLandings: { bound: 2, failed: 0 } });
  expect(outcomes).toEqual([one, two].map((x) => [x.t, x.connection, 'ok']).sort());
  const seen = (x: Team) => host.admin.getConnectorState(x.connection, verticalConnectorStateKey(whole ? null : x.s, 'seen'));
  expect(await seen(one)).toEqual({ [A]: '200', [B]: REFUSED, [DECLARED]: '200' });
  expect(await seen(two)).toEqual({ [B]: '200', [A]: REFUSED, [DECLARED]: '200' });
  expect([...sent].sort()).toEqual([A, B, DECLARED, DECLARED].sort());
});

it('reaches no typed address from a sweep where the control plane names no domain of its own', async () => {
  const one = await team(await publish(false), A, [A, DECLARED]);
  await pass(envWith(''));
  expect(await host.admin.getConnectorState(one.connection, verticalConnectorStateKey(one.s, 'seen'))).toEqual({ [A]: REFUSED, [DECLARED]: '200' });
  expect(sent).toEqual([DECLARED]);
});
