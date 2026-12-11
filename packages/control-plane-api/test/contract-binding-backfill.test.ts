import { afterAll, beforeAll, expect, it, describe } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { createControlPlaneApi } from './setup/build-fixtures.js';
import {
  DEV_ACTOR_HEADER,
  SERVICE_TOKEN_HEADER,
  stableDeploymentRefFor,
  tenantTokenAuth,
  UNSAFE_devPlatformActorAuth,
  VerticalClient,
} from '../src/index.js';
import type { ContractBackfillPage } from '../src/contract-binding.js';

/**
 * App-contracts §6: installs made before an install bound its contracts. The backfill records what each
 * tenant's rows already say, or the one install that fits, and leaves every choice to the tenant. Label is
 * a plugin that uses Shelf's contract; one install of it per tenant, each in a different state.
 */
describe('the contract binding backfill', () => {
  const SECRET = 'contract-binding-backfill-secret';
  const PERSON = '@substrat/identity.person@1';
  const staff = platformActorId.parse(ulid());
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const versions = new Map<string, string>();
  /** Which installs a reconcile handed a list of contract bindings to. */
  const handed: string[] = [];

  const registered = async (slug: string, model: Record<string, unknown>) => {
    await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli', listed: true });
    const version = ulid();
    await host.admin.publishVersion(staff, {
      id: version, verticalSlug: slug, version: '1.0.0', manifestDigest: `m-${slug}`, permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `${slug}-v1`,
      manifestJson: JSON.stringify({
        version: '1.0.0', entry: 'index.js', compatibilityDate: '2026-01-01', doClasses: ['ScopeDO'], calls: slug === 'label' ? ['shelf'] : [],
        digests: { manifest: `m-${slug}`, permission: 'p', migration: 'g' }, model: { entities: {}, ...model },
      }),
    });
    await host.admin.admitVersion(staff, version).catch(() => undefined);
    await host.admin.setVerticalServing(staff, slug, { ref: stableDeploymentRefFor(slug), versionId: version, doClasses: ['ScopeDO'], migrationTag: 'v1' });
    versions.set(slug, version);
  };
  const installed = async (t: TenantId, slug: string): Promise<ScopeId> => {
    const id = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: id, vertical: slug });
    await host.admin.activateScope(staff, t, id);
    await host.admin.setScopeServingRef(staff, t, id, stableDeploymentRefFor(slug));
    await host.admin.bindScopeVersion(staff, t, id, versions.get(slug)!);
    return id;
  };
  const tenant = async (slug: string): Promise<TenantId> => {
    const id = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id, slug, name: slug });
    return id;
  };
  const post = (body: object, headers: Record<string, string> = asStaff) =>
    app.request('/contract-bindings/backfill', { method: 'POST', headers, body: JSON.stringify(body) });
  /** Every page of one run, two installs at a time, by install. */
  const run = async (body: object) => {
    const found = new Map<string, ContractBackfillPage['installs'][number]>();
    let cursor: string | null = null;
    do {
      const res = await post({ vertical: 'label', limit: 2, ...body, ...(cursor ? { cursor } : {}) });
      expect(res.status, await res.clone().text()).toBe(200);
      const page = (await res.json()) as ContractBackfillPage;
      for (const i of page.installs) found.set(i.scopeId, i);
      cursor = page.nextCursor;
    } while (cursor);
    return found;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-contract-backfill-'));
    host = new SqliteScopeHost({ dir });
    const deployment = new VerticalClient({
      platformSecret: SECRET,
      fetch: (async (_url: unknown, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { tenantId: string; scopeId: string };
        handed.push(body.scopeId);
        return Response.json({ tenantId: body.tenantId, scopeId: body.scopeId, owner: null, contractBindings: { bound: 1, unbound: 0 } });
      }) as typeof fetch,
    });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(SECRET, platformActorId.parse('01JZ00000000000000000000SV')),
      tenantTokenSecret: SECRET,
      resolveVerticalRef: async () => deployment,
    });
    const shape = { type: 'object', properties: { sub: { type: 'string' } }, required: ['sub'] };
    const member = { input: shape, output: shape };
    await registered('shelf', { offers: { [PERSON]: { operations: { resolve: { operation: 'shelf/resolve', ...member } } } } });
    await registered('label', { plugin: true, uses: { [PERSON]: { operations: { resolve: member } } } });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("records the install a tenant's row names or the one that fits, leaves the rest to the tenant, and writes nothing on a dry run", async () => {
    // Two shelves, and a row from the people step, which records no contracts.
    const chosen = await tenant('chosen');
    const [, second] = [await installed(chosen, 'shelf'), await installed(chosen, 'shelf')];
    const held = await installed(chosen, 'label');
    await host.admin.setPeerBinding(staff, chosen, held, 'shelf', second);
    // One shelf and no row: where its calls go today.
    const single = await tenant('single');
    const only = await installed(single, 'shelf');
    const unbound = await installed(single, 'label');
    // Two shelves and no row: the tenant's to choose.
    const several = await tenant('several');
    await installed(several, 'shelf');
    await installed(several, 'shelf');
    const open = await installed(several, 'label');
    // A row that ended when its shelf was archived, though that shelf is back.
    const ended = await tenant('ended');
    const back = await installed(ended, 'shelf');
    const stopped = await installed(ended, 'label');
    await host.admin.setPeerBinding(staff, ended, stopped, 'shelf', back);
    await host.admin.archiveScope(staff, ended, back);
    await host.admin.unarchiveScope(staff, ended, back);

    const rows = async () =>
      Promise.all([[chosen, held], [single, unbound], [several, open], [ended, stopped]].map(async ([t, s]) =>
        (await host.admin.peerBindings(staff, t as TenantId, s as ScopeId)).map((b) => [b.targetScopeId, b.contracts ?? null, b.invalidated])));
    const before = await rows();

    const dry = await run({});
    expect(Object.fromEntries([...dry].map(([id, i]) => [id, i.outcome]))).toEqual({
      [held]: 'would-bind', [unbound]: 'would-bind', [open]: 'undecided', [stopped]: 'undecided',
    });
    expect(dry.get(held)!.bindings).toEqual([{ app: 'shelf', targetScopeId: second, contracts: [PERSON] }]);
    expect(dry.get(open)!.reason).toContain('choice_required');
    expect(dry.get(stopped)!.reason).toContain('binding_stopped');
    expect(await rows()).toEqual(before);
    expect(handed).toEqual([]);

    const real = await run({ dryRun: false });
    expect(real.get(held)).toMatchObject({ outcome: 'bound', seated: [{ scopeId: second, outcome: 'applied' }] });
    expect(await rows()).toEqual([[[second, [PERSON], false]], [[only, [PERSON], false]], [], before[3]]);
    expect([...handed].sort()).toEqual([second, only].sort());

    // Run again, nothing is left to write.
    expect([...(await run({ dryRun: false })).values()].map((i) => i.outcome).sort()).toEqual(['current', 'current', 'undecided', 'undecided']);
    expect(handed).toHaveLength(2);

    // An app that uses no contract has nothing to bind, and no tenant may run it.
    expect((await (await post({ vertical: 'shelf' })).json()) as ContractBackfillPage).toEqual({ vertical: 'shelf', dryRun: true, nextCursor: null, installs: [] });
    const minted = await app.request('/tenant-tokens', { method: 'POST', headers: asStaff, body: JSON.stringify({ tenantId: single }) });
    const asTenant = { [SERVICE_TOKEN_HEADER]: ((await minted.json()) as { token: string }).token, 'content-type': 'application/json' };
    expect((await post({ vertical: 'label' }, asTenant)).status).toBe(403);
  });
});
