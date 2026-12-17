import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { createControlPlaneApi } from './setup/build-fixtures.js';
import { DEV_ACTOR_HEADER, SERVICE_TOKEN_HEADER, stableDeploymentRefFor, tenantTokenAuth, UNSAFE_devPlatformActorAuth, VerticalClient } from '../src/index.js';

/**
 * D-89 (owner decision 2026-12-17): an optional use is bound when an install offering its contract
 * appears. The install's review shows the row, the install writes it as the using install's peer
 * binding, audited, where the new install is the one candidate, and the peers panel removes it.
 */
describe('an install offering a contract binds the optional use it alone fits, as its review showed it', () => {
  const SECRET = 'contract-binding-host-use-secret';
  const TITLES = '@shelf/titles@1';
  const staff = platformActorId.parse(ulid());
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const t = tenantId.parse(ulid());
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  let asTenant: Record<string, string>;
  let board: ScopeId;
  /** What the offering install's door was last handed, by calling install. */
  const door = new Map<string, Record<string, string[]>>();
  const deployment = new VerticalClient({
    platformSecret: SECRET,
    fetch: (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { tenantId: string; scopeId: string; contractBindings: { callerScopeId: string; contracts: string[] }[] };
      door.set(body.scopeId, Object.fromEntries(body.contractBindings.map((b) => [b.callerScopeId, b.contracts])));
      return Response.json({ tenantId: body.tenantId, scopeId: body.scopeId, owner: null, contractBindings: { bound: 0, unbound: 0 } });
    }) as typeof fetch,
  });

  const shape = { type: 'object', properties: { sub: { type: 'string' } }, required: ['sub'] };
  const member = { input: shape, output: shape };
  const offering = { offers: { [TITLES]: { operations: { page: { operation: 'shelf/page', ...member } } } } };
  const published = async (slug: string, model: Record<string, unknown>) => {
    await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli', ownerTenant: t, listed: true });
    const version = ulid();
    await host.admin.publishVersion(staff, {
      id: version, verticalSlug: slug, version: '1.0.0', manifestDigest: `m-${slug}`, permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `${slug}-v1`,
      manifestJson: JSON.stringify({
        version: '1.0.0', entry: 'index.js', compatibilityDate: '2026-01-01', doClasses: ['ScopeDO'], calls: [],
        digests: { manifest: `m-${slug}`, permission: 'p', migration: 'g' }, model: { entities: {}, ...model },
      }),
    });
    await host.admin.admitVersion(staff, version).catch(() => undefined);
    await host.admin.setVerticalServing(staff, slug, { ref: stableDeploymentRefFor(slug), versionId: version, doClasses: ['ScopeDO'], migrationTag: 'v1' });
    return version;
  };
  const installed = async (slug: string, version: string) => {
    const id = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: id, vertical: slug });
    await host.admin.activateScope(staff, t, id);
    await host.admin.setScopeServingRef(staff, t, id, stableDeploymentRefFor(slug));
    await host.admin.bindScopeVersion(staff, t, id, version);
    return id;
  };
  const preflight = async (vertical: string) =>
    ((await (await app.request(`/tenants/${t}/install-preflight?vertical=${vertical}`, { headers: asTenant })).json()) as { hostUses: unknown[] }).hostUses;
  const bind = async (scope: ScopeId, body: object) => {
    const res = await app.request(`/tenants/${t}/scopes/${scope}/contract-bindings`, { method: 'POST', headers: asTenant, body: JSON.stringify(body) });
    expect(res.status, await res.clone().text()).toBe(200);
    return ((await res.json()) as { hostUses?: unknown[] }).hostUses;
  };
  const rowsOf = async () => (await host.admin.peerBindings(staff, t, board)).map((b) => ({ targetScopeId: b.targetScopeId, contracts: b.contracts }));

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-contract-host-use-'));
    host = new SqliteScopeHost({ dir, permissions: { modules: [] } });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(SECRET, platformActorId.parse('01JZ00000000000000000000SV')),
      tenantTokenSecret: SECRET,
      resolveVerticalRef: async () => deployment,
    });
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    const minted = await app.request('/tenant-tokens', { method: 'POST', headers: asStaff, body: JSON.stringify({ tenantId: t }) });
    asTenant = { [SERVICE_TOKEN_HEADER]: ((await minted.json()) as { token: string }).token, 'content-type': 'application/json' };
    const uses = { uses: { [TITLES]: { operations: { page: member }, optional: true, as: 'person', personalData: true } } };
    board = await installed('board', await published('board', uses));
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('shows the row in the review, writes it only as approved, audits it, and the peers panel removes it', async () => {
    const line = { scopeId: board, contract: TITLES };
    expect(await preflight('board')).toEqual([]);
    const shelfVersion = await published('shelf', offering);
    // The review says the use calls as the person and takes personal data.
    expect(await preflight('shelf')).toEqual([{ ...line, app: 'board', as: 'person', personalData: true }]);
    const shelf = await installed('shelf', shelfVersion);

    // An install that names no row binds none: the admin did not install on it.
    expect(await bind(shelf, {})).toBeUndefined();
    expect(await rowsOf()).toEqual([]);

    expect(await bind(shelf, { hostUses: [line] })).toEqual([{ ...line, outcome: 'bound', operationId: expect.any(String) }]);
    expect(await rowsOf()).toEqual([{ targetScopeId: shelf, contracts: [TITLES] }]);
    expect(door.get(shelf)).toEqual({ [board]: [TITLES] });
    const audited = (await host.admin.auditLog(staff)).filter((e) => e.action === 'setPeerBinding' && e.scopeId === board);
    expect(audited.at(-1)?.after).toMatchObject({ targetScopeId: shelf, contracts: [TITLES] });
    // Bound now, it is no longer this install's to bind.
    expect(await bind(shelf, { hostUses: [line] })).toEqual([{ ...line, outcome: 'left', reason: expect.stringContaining('not_the_one_candidate') }]);

    const cleared = await app.request(`/tenants/${t}/scopes/${board}/peer-bindings`, {
      method: 'PUT', headers: asTenant, body: JSON.stringify({ vertical: 'shelf', targetScopeId: null }),
    });
    expect(cleared.status, await cleared.clone().text()).toBe(200);
    expect(await rowsOf()).toEqual([]);

    // A second install that fits too leaves the use to the peers panel, in the review and at the write.
    const stacks = await installed('stacks', await published('stacks', offering));
    expect(await preflight('shelf')).toEqual([]);
    expect(await bind(stacks, { hostUses: [line] })).toEqual([{ ...line, outcome: 'left', reason: expect.any(String) }]);
    expect(await rowsOf()).toEqual([]);
  });
});
