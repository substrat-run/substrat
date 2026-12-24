import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import {
  MACHINE_CLIENT_CONFIG_KEY,
  machineClientDelivery,
  platformActorId,
  scopeId,
  tenantId,
  type ScopeId,
  type ScopeSignIn,
  type TenantId,
} from '@substrat-run/contracts';
import { removeAppMachineClient, settleAppMachineClient, settleMachineClientsAfterPromote, type AppMachineClientDeps, type VerticalClient } from '../src/index.js';

/**
 * #3134 part 2: an app's machine client is ensured at the auth-server of its OWN tenant that the
 * platform recorded for its sign-in (K-67), holding the scopes its RUNNING version declares, and its
 * secret is delivered to the app alone. Over a real directory, with the record, the version
 * manifests and both deployments as fakes.
 */

const staff = platformActorId.parse(ulid());

let dir: string;
let host: SqliteScopeHost;
const team = tenantId.parse(ulid());
const teamIssuer = scopeId.parse(ulid());
const teamCrm = scopeId.parse(ulid());
const otherTeam = tenantId.parse(ulid());
const otherIssuer = scopeId.parse(ulid());

/** The K-67 record per scope; the SQLite host records none of its own. */
let records: Map<ScopeId, ScopeSignIn>;
/** The version each app scope runs, and the manifest of each version. */
let runs: Map<ScopeId, string>;
let manifests: Map<string, string>;

/** What the issuer holds: one client per app scope. */
let clients: Map<string, { clientId: string; scopes: string[] }>;
let issuerCalls: Array<{ verb: 'ensure' | 'remove'; input: Record<string, unknown> }>;
let ceiling: Set<string>;
let secrets: number;
/** What each app was delivered. */
let delivered: Array<{ scopeId: string; key: string; value: string }>;
let failDelivery: boolean;
let noAppDeployment: boolean;
/** App scopes whose ensure the issuer refuses. */
let refuseEnsureFor: Set<string>;

const issuerClient = {
  ensureMachineClient: async (input: { appScopeId: string; scopes: string[]; rotate?: boolean }) => {
    issuerCalls.push({ verb: 'ensure', input });
    if (refuseEnsureFor.has(input.appScopeId)) throw new Error('the auth server is down');
    const held = input.scopes.filter((s) => ceiling.has(s));
    const withheld = input.scopes.filter((s) => !ceiling.has(s));
    const had = clients.get(input.appScopeId);
    const clientId = had?.clientId ?? `mc-${clients.size + 1}`;
    clients.set(input.appScopeId, { clientId, scopes: held });
    const secret = !had || input.rotate ? `machine-secret-${++secrets}` : undefined;
    return { clientId, ...(secret ? { clientSecret: secret } : {}), scopes: held, withheld };
  },
  removeMachineClient: async (input: { appScopeId: string }) => {
    issuerCalls.push({ verb: 'remove', input });
    const had = clients.get(input.appScopeId);
    clients.delete(input.appScopeId);
    return { removed: had?.clientId ?? null };
  },
} as unknown as VerticalClient;

const appClient = {
  configureInstance: async (input: { scopeId: string; entries: Array<{ key: string; value: string }> }) => {
    // An app that echoes the entry it refused, as a careless one might: the secret must not travel on.
    if (failDelivery) throw new Error(`the app refused the entry ${input.entries.map((e) => e.value).join(', ')}`);
    for (const e of input.entries) delivered.push({ scopeId: input.scopeId, ...e });
  },
} as unknown as VerticalClient;

const deps = (): AppMachineClientDeps => ({
  admin: {
    getTenant: (a, t) => host.admin.getTenant(a, t),
    listVerticals: (a) => host.admin.listVerticals(a),
    resolveHostname: (h) => host.admin.resolveHostname(h),
    getScopeRecord: async (a, t, s) => {
      const rec = await host.admin.getScopeRecord(a, t, s);
      return rec && { ...rec, verticalVersionId: runs.get(s) ?? null };
    },
    scopeSignIn: async (_a, _t, s) => records.get(s) ?? null,
    verticalServing: async () => null,
    versionManifest: async (_a, _slug, versionId) => manifests.get(versionId) ?? null,
  },
  actor: staff,
  resolveVerticalForScope: async (s) => (s.vertical === 'team-auth' ? issuerClient : s.vertical === 'crm' && !noAppDeployment ? appClient : undefined),
});

async function scope(t: TenantId, s: ScopeId, vertical: string, hostname?: string) {
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical });
  await host.admin.activateScope(staff, t, s);
  if (!hostname) return;
  await host.admin.bindHostname(staff, { hostname, tenantId: t, scopeId: s, surface: 'app', region: null, canonical: true });
  await host.admin.setHostnameStatus(staff, hostname, 'active');
}

/** An app of `t` that runs a version declaring `scopes`, and whose sign-in was recorded at `issuer`. */
async function app(t: TenantId, issuer: string | undefined, scopes: string[] | undefined) {
  const s = scopeId.parse(ulid());
  await scope(t, s, 'crm');
  const version = `v-${s}`;
  runs.set(s, version);
  manifests.set(version, stored(scopes));
  if (issuer) records.set(s, { issuer, clientId: `sign-in-of-${s}` });
  return s;
}

const TEAM_ISSUER = 'https://login.team.test';

/** A manifest as a push stores it since part 4: the declaration, and its copy in the registry. */
const stored = (scopes: string[] | undefined) =>
  JSON.stringify(scopes ? { issuerScopes: scopes, registry: { issuerScopes: [...scopes].sort() } } : {});
/** A manifest stored by a CLI from before part 4: the declaration alone, no registry copy. */
const storedWithoutCopy = (scopes: string[]) => JSON.stringify({ issuerScopes: scopes, registry: {} });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cp-app-machine-client-'));
  host = new SqliteScopeHost({ dir, permissions: { modules: [] } });
  await host.admin.registerVertical(staff, { slug: 'team-auth', name: 'Team Auth', source: 'builtin', provides: ['oidc-issuer'] });
  await host.admin.registerVertical(staff, { slug: 'crm', name: 'CRM', source: 'builtin' });
  await host.admin.createTenant(staff, { id: team, slug: 'team', name: 'Team' });
  await scope(team, teamIssuer, 'team-auth', 'login.team.test');
  await scope(team, teamCrm, 'crm', 'crm.team.test');
  await host.admin.createTenant(staff, { id: otherTeam, slug: 'other-team', name: 'Other Team' });
  await scope(otherTeam, otherIssuer, 'team-auth', 'login.other.test');
});
afterAll(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  records = new Map();
  runs = new Map();
  manifests = new Map();
  clients = new Map();
  issuerCalls = [];
  ceiling = new Set(['read:users', 'users:provision']);
  secrets = 0;
  delivered = [];
  failDelivery = false;
  noAppDeployment = false;
  refuseEnsureFor = new Set();
});

describe("an app's machine client, from its declaration (#3134)", () => {
  it('registers it at its own issuer with the running version\'s scopes, delivers the secret to the app alone, and a repeat gives the same client and delivers nothing', async () => {
    ceiling.delete('users:provision');
    const s = await app(team, TEAM_ISSUER, ['read:users', 'users:provision']);
    const first = await settleAppMachineClient(deps(), team, s);
    expect(first).toEqual({ status: 'ensured', issuerScopeId: teamIssuer, clientId: 'mc-1', scopes: ['read:users'], withheld: ['users:provision'], delivered: true });
    expect(JSON.stringify(first)).not.toContain('machine-secret');
    const app0 = await host.admin.getScopeRecord(staff, team, s);
    expect(issuerCalls).toEqual([
      { verb: 'ensure', input: { tenantId: team, scopeId: teamIssuer, appScopeId: s, clientName: app0!.name, scopes: ['read:users', 'users:provision'] } },
    ]);
    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toMatchObject({ scopeId: s, key: MACHINE_CLIENT_CONFIG_KEY });
    expect(machineClientDelivery.parse(JSON.parse(delivered[0]!.value))).toEqual({
      issuer: TEAM_ISSUER, clientId: 'mc-1', clientSecret: 'machine-secret-1', scopes: ['read:users'],
    });

    const again = await settleAppMachineClient(deps(), team, s);
    expect(again).toEqual({ ...first, delivered: false });
    expect(delivered).toHaveLength(1);
  });

  it('rotates on request: the same client, a new secret, delivered', async () => {
    const s = await app(team, TEAM_ISSUER, ['read:users']);
    await settleAppMachineClient(deps(), team, s);
    expect(await settleAppMachineClient(deps(), team, s, { rotate: true })).toMatchObject({ clientId: 'mc-1', delivered: true });
    expect(issuerCalls.at(-1)!.input).toMatchObject({ rotate: true });
    expect(JSON.parse(delivered.at(-1)!.value)).toMatchObject({ clientId: 'mc-1', clientSecret: 'machine-secret-2' });
  });

  it('removes the client, and clears what the app holds, once its running version declares none', async () => {
    const s = await app(team, TEAM_ISSUER, ['read:users']);
    await settleAppMachineClient(deps(), team, s);
    manifests.set(runs.get(s)!, JSON.stringify({}));
    expect(await settleAppMachineClient(deps(), team, s)).toEqual({ status: 'removed', issuerScopeId: teamIssuer, clientId: 'mc-1' });
    expect(clients.size).toBe(0);
    expect(delivered.at(-1)).toEqual({ scopeId: s, key: MACHINE_CLIENT_CONFIG_KEY, value: '' });
  });

  it.each([
    ['its running version cannot be determined', (s: ScopeId) => runs.delete(s)],
    ['its running version has no stored manifest', (s: ScopeId) => manifests.delete(runs.get(s)!)],
    ['its stored manifest does not parse', (s: ScopeId) => manifests.set(runs.get(s)!, '{"issuerScopes": [')],
    ['its stored manifest is no object', (s: ScopeId) => manifests.set(runs.get(s)!, 'null')],
  ] as const)('refuses to settle when %s, and keeps the client and what the app holds', async (_what, unknown) => {
    const s = await app(team, TEAM_ISSUER, ['read:users']);
    await settleAppMachineClient(deps(), team, s);
    const [calls, deliveries] = [issuerCalls.length, delivered.length];
    unknown(s);
    await expect(settleAppMachineClient(deps(), team, s)).rejects.toMatchObject({ status: 503 });
    await expect(settleAppMachineClient(deps(), team, s, { rotate: true })).rejects.toMatchObject({ status: 503 });
    expect(clients.get(s)?.clientId).toBe('mc-1');
    expect(issuerCalls).toHaveLength(calls);
    expect(delivered).toHaveLength(deliveries);
  });

  it.each([
    ['no recorded sign-in', undefined],
    ["another team's auth-server", 'https://login.other.test'],
    ['an app of its team that is no auth-server', 'https://crm.team.test'],
  ] as const)('registers nothing for an app whose sign-in names %s, and refuses to rotate there', async (_what, issuer) => {
    const s = await app(team, issuer, ['read:users']);
    expect(await settleAppMachineClient(deps(), team, s)).toMatchObject({ status: 'none' });
    await expect(settleAppMachineClient(deps(), team, s, { rotate: true })).rejects.toMatchObject({ status: 409 });
    expect(issuerCalls).toEqual([]);
    expect(delivered).toEqual([]);
  });

  it("registers nothing at its manager's auth-server, where its sign-in may be (D-72)", async () => {
    const managed = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: managed, slug: `m-${managed.slice(-8).toLowerCase()}`, name: 'Managed', provisionedByTenant: team });
    const s = await app(managed, TEAM_ISSUER, ['users:provision']);
    expect(await settleAppMachineClient(deps(), managed, s)).toMatchObject({ status: 'none' });
    expect(issuerCalls).toEqual([]);
  });

  it("refuses an inactive tenant, another tenant's scope and an inactive scope, before reaching any issuer", async () => {
    const s = await app(team, TEAM_ISSUER, ['read:users']);
    await expect(settleAppMachineClient(deps(), otherTeam, s)).rejects.toMatchObject({ status: 404 });
    await host.admin.suspendScope(staff, team, s);
    await expect(settleAppMachineClient(deps(), team, s)).rejects.toMatchObject({ status: 404 });
    const gone = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: gone, slug: `g-${gone.slice(-8).toLowerCase()}`, name: 'Gone' });
    const g = await app(gone, TEAM_ISSUER, ['read:users']);
    await host.admin.setTenantStatus(staff, gone, 'deleting');
    await expect(settleAppMachineClient(deps(), gone, g)).rejects.toMatchObject({ status: 404 });
    expect(issuerCalls).toEqual([]);
  });

  it('registers nothing for an app with no deployment to deliver to', async () => {
    const s = await app(team, TEAM_ISSUER, ['read:users']);
    noAppDeployment = true;
    await expect(settleAppMachineClient(deps(), team, s)).rejects.toMatchObject({ status: 503 });
    expect(issuerCalls).toEqual([]);
  });

  it('takes a registration back when its secret did not reach the app, and the next settle delivers a new one; no error quotes a secret', async () => {
    const s = await app(team, TEAM_ISSUER, ['read:users']);
    failDelivery = true;
    const refused = await settleAppMachineClient(deps(), team, s).catch((e: Error & { status: number }) => e);
    expect(refused).toMatchObject({ status: 502 });
    expect((refused as Error).message).not.toContain('machine-secret');
    expect(clients.size).toBe(0);
    failDelivery = false;
    expect(await settleAppMachineClient(deps(), team, s)).toMatchObject({ clientId: 'mc-1', delivered: true });
    expect(JSON.parse(delivered[0]!.value)).toMatchObject({ clientSecret: 'machine-secret-2' });
  });

  it('keeps a rotated client whose new secret did not reach the app, and says to rotate again', async () => {
    const s = await app(team, TEAM_ISSUER, ['read:users']);
    await settleAppMachineClient(deps(), team, s);
    failDelivery = true;
    const refused = await settleAppMachineClient(deps(), team, s, { rotate: true }).catch((e: Error & { status: number }) => e);
    expect(refused).toMatchObject({ status: 502, message: expect.stringMatching(/rotate again/) });
    expect((refused as Error).message).not.toContain('machine-secret');
    expect(clients.get(s)?.clientId).toBe('mc-1');
  });
});

describe("removing an app's machine client at an auth-server the caller names (#3134)", () => {
  it('removes it at an auth-server of the same tenant and clears what the app holds', async () => {
    const s = await app(team, TEAM_ISSUER, ['read:users']);
    await settleAppMachineClient(deps(), team, s);
    expect(await removeAppMachineClient(deps(), team, s, teamIssuer)).toEqual({ removed: 'mc-1' });
    expect(issuerCalls.at(-1)).toEqual({ verb: 'remove', input: { tenantId: team, scopeId: teamIssuer, appScopeId: s } });
    expect(delivered.at(-1)).toEqual({ scopeId: s, key: MACHINE_CLIENT_CONFIG_KEY, value: '' });
  });

  it.each([
    ["another team's auth-server", () => otherIssuer],
    ['a scope of its team that is no auth-server', () => teamCrm],
    ['a scope that does not exist', () => scopeId.parse(ulid())],
  ] as const)('refuses %s, and removes nothing', async (_what, named) => {
    const s = await app(team, TEAM_ISSUER, ['read:users']);
    await expect(removeAppMachineClient(deps(), team, s, named())).rejects.toMatchObject({ status: 404 });
    expect(issuerCalls).toEqual([]);
  });

  it("refuses an app scope that is not the path tenant's", async () => {
    const s = await app(team, TEAM_ISSUER, ['read:users']);
    await expect(removeAppMachineClient(deps(), otherTeam, s, otherIssuer)).rejects.toMatchObject({ status: 404 });
    expect(issuerCalls).toEqual([]);
  });
});

/**
 * #3134 part 4: a promote, or a rollback (a promote of an earlier version), that moves the declared
 * issuer scopes settles the client of every install it moved, in the same request: a narrowing is
 * taken away at the promote, not on the next Apps-list pass.
 */
describe("an app's machine client after a promote (#3134, part 4)", () => {
  const installsOf = (...ids: ScopeId[]) => Promise.all(ids.map(async (s) => (await deps().admin.getScopeRecord(staff, team, s))!));
  /** An install of `t` with a client already holding `held`, now running `to`, which declares `declares`. */
  async function moved(held: string[], to: string, declares: string[] | undefined) {
    const s = await app(team, TEAM_ISSUER, held);
    await settleAppMachineClient(deps(), team, s);
    runs.set(s, to);
    manifests.set(to, stored(declares));
    issuerCalls = [];
    return s;
  }

  it('a narrowing reaches the client of each install moved, delivering no secret', async () => {
    const a = await moved(['read:users', 'users:provision'], 'v2', ['read:users']);
    const b = await moved(['read:users', 'users:provision'], 'v2', ['read:users']);
    manifests.set('v1', stored(['read:users', 'users:provision']));
    const sent = delivered.length;
    const result = await settleMachineClientsAfterPromote(deps(), await installsOf(a, b), { slug: 'crm', fromVersionId: 'v1', toVersionId: 'v2' });
    expect(result.failed).toEqual([]);
    expect(result.settled.map((r) => [r.scopeId, r.outcome.status])).toEqual([[a, 'ensured'], [b, 'ensured']]);
    expect([clients.get(a)!.scopes, clients.get(b)!.scopes]).toEqual([['read:users'], ['read:users']]);
    expect(delivered).toHaveLength(sent);
  });

  it('a rollback to a version declaring none removes the client and clears what the app holds', async () => {
    const a = await moved(['read:users'], 'v0', undefined);
    manifests.set('v1', stored(['read:users']));
    const result = await settleMachineClientsAfterPromote(deps(), await installsOf(a), { slug: 'crm', fromVersionId: 'v1', toVersionId: 'v0' });
    expect(result.settled).toEqual([{ tenantId: team, scopeId: a, outcome: { status: 'removed', issuerScopeId: teamIssuer, clientId: 'mc-1' } }]);
    expect(clients.has(a)).toBe(false);
    expect(delivered.at(-1)).toEqual({ scopeId: a, key: MACHINE_CLIENT_CONFIG_KEY, value: '' });
  });

  it('reaches no issuer when the declaration did not move, nor for an install that does not run the promoted version', async () => {
    const a = await moved(['read:users'], 'v2', ['read:users']);
    manifests.set('v1', stored(['read:users']));
    expect(await settleMachineClientsAfterPromote(deps(), await installsOf(a), { slug: 'crm', fromVersionId: 'v1', toVersionId: 'v2' })).toEqual({ settled: [], failed: [] });
    const behind = await moved(['read:users'], 'v1', ['read:users']);
    manifests.set('v3', JSON.stringify({}));
    expect(await settleMachineClientsAfterPromote(deps(), await installsOf(behind), { slug: 'crm', fromVersionId: 'v1', toVersionId: 'v3' })).toEqual({ settled: [], failed: [] });
    expect(issuerCalls).toEqual([]);
  });

  it('settles when what the channel ran before cannot be read, rather than assuming nothing moved', async () => {
    const a = await moved(['read:users', 'users:provision'], 'v2', ['read:users']);
    for (const from of [null, 'v-unstored']) {
      const result = await settleMachineClientsAfterPromote(deps(), await installsOf(a), { slug: 'crm', fromVersionId: from, toVersionId: 'v2' });
      expect(result.settled).toHaveLength(1);
    }
    expect(clients.get(a)!.scopes).toEqual(['read:users']);
  });

  it('a version stored with issuer scopes and no registry copy widens nothing: neither the promote nor a settle reaches the issuer (#3134 part 4)', async () => {
    // Pushed by a CLI from before the copy, so no promote acknowledged its scopes: it is not read as a declaration.
    const a = await moved(['read:users'], 'v-old', undefined);
    manifests.set('v-old', storedWithoutCopy(['read:users', 'users:provision']));
    manifests.set('v1', stored(['read:users']));
    const result = await settleMachineClientsAfterPromote(deps(), await installsOf(a), { slug: 'crm', fromVersionId: 'v1', toVersionId: 'v-old' });
    expect(result.settled).toEqual([]);
    expect(result.failed).toEqual([{ tenantId: team, scopeId: a, detail: expect.stringContaining('no copy in its permission registry') }]);
    expect(clients.get(a)!.scopes).toEqual(['read:users']);
    expect(issuerCalls).toEqual([]);
    // The Apps-list pass refuses it the same way (503), and leaves the client as it is.
    await expect(settleAppMachineClient(deps(), team, a)).rejects.toMatchObject({ status: 503 });
    expect(clients.get(a)!.scopes).toEqual(['read:users']);
    expect(issuerCalls).toEqual([]);
  });

  it('one install the issuer refuses is reported, and the others are still settled', async () => {
    const a = await moved(['read:users', 'users:provision'], 'v2', ['read:users']);
    const b = await moved(['read:users', 'users:provision'], 'v2', ['read:users']);
    manifests.set('v1', stored(['read:users', 'users:provision']));
    refuseEnsureFor.add(a);
    const result = await settleMachineClientsAfterPromote(deps(), await installsOf(a, b), { slug: 'crm', fromVersionId: 'v1', toVersionId: 'v2' });
    expect(result.failed).toEqual([{ tenantId: team, scopeId: a, detail: expect.stringContaining('could not be settled') }]);
    expect(result.settled.map((r) => r.scopeId)).toEqual([b]);
    expect(clients.get(b)!.scopes).toEqual(['read:users']);
  });
});
