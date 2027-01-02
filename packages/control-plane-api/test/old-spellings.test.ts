/**
 * D-89 (Q5): a push that still writes a spelling the one dependency replaces is warned, naming the exact
 * `dependencies` that stands for it; behind a switch that is off it is refused instead; and a staff read
 * lists which running versions still write one, so the owner can see when the refusal can go on.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, tenantId } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';
import { createControlPlaneApi } from './setup/build-fixtures.js';
import { heldManifest } from './held-manifest.js';
import { createWfpUploader, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';
import { peopleOutsideCallsText } from '@substrat-run/contracts';
import { oldSpellingRefusal, oldSpellingWarning, readOldSpellings } from '../src/old-spellings.js';

describe('the wording', () => {
  it('names the exact dependencies that replace calls and people, and nothing for a version that writes none', () => {
    expect(oldSpellingWarning({ calls: ['todo'], people: { master: 'todo', ttlSeconds: 30 } })).toContain(
      'Write instead: "dependencies": [{"app":"todo","people":{"ttlSeconds":30}}]',
    );
    expect(oldSpellingWarning({ calls: ['todo'], dependencies: [{ app: 'todo' }] })).toBeNull();
    // An import is warned about by its own text, so the two never say one thing twice.
    expect(oldSpellingWarning({ registry: { imports: [{ from: 'todo', type: 'todo.item-added' }] } })).toBeNull();
  });

  it('refuses every spelling by name, the import included, and says the switch is what refuses', () => {
    const refusal = oldSpellingRefusal({ calls: ['todo'], registry: { imports: [{ from: 'todo', type: 'todo.item-added' }] } })!;
    expect(refusal).toContain('`substrat.calls`');
    expect(refusal).toContain("'todo.item-added' from 'todo'");
    expect(refusal).toContain('events.uses');
    expect(oldSpellingRefusal({})).toBeNull();
    // A module's peers and a protocol capability are read and named, never refused by the switch.
    expect(oldSpellingRefusal({ modules: [{ peerApps: ['todo'] }], requires: ['oidc-issuer'], platformContracts: {} })).toBeNull();
  });

  it('suggests no dependency for a people master no call names, and says why, as the CLI does', () => {
    const warning = oldSpellingWarning({ calls: ['crm'], people: { master: 'todo' } })!;
    expect(warning).toContain('"dependencies": [{"app":"crm"}], and drop `substrat.calls`');
    // The replacement itself adds no call; the words after it say what an entry on the master would add.
    expect(warning.split('\n').find((l) => l.includes('Write instead'))).not.toContain('"app":"todo"');
    expect(warning).toContain(peopleOutsideCallsText('todo'));
  });

  it('warns of a delegation that names an app, and neither warns of nor refuses what the warning says to keep', () => {
    const kept = { registry: { delegations: [{ actor: 'todo', channels: ['mcp'] }] } };
    expect(oldSpellingWarning(kept)).toBeNull();
    expect(oldSpellingRefusal(kept)).toBeNull();
    const warning = oldSpellingWarning({ registry: { delegations: [{ actor: 'todo', channels: ['peer'] }] } })!;
    expect(warning).toContain("'todo' by name");
    // The replacement is the offer; a contract entry in `delegations` without `channels` does not parse.
    expect(warning).toContain('offers: [{ contract, permissions }]');
    expect(warning).not.toContain('delegations: [{ contract');
  });
});

describe('a push', () => {
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  let dir: string;
  let host: SqliteScopeHost;
  const deployment = () => ({ exportScope: async () => [], databaseSize: async () => 1024 }) as unknown as VerticalClient;
  const apiWith = (refuseOldSpellings?: boolean) =>
    createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      deployVertical: createWfpUploader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok' }),
      resolveVerticalRef: async () => deployment(),
      resolveVerticalVersion: async () => deployment(),
      ...(refuseOldSpellings !== undefined ? { refuseOldSpellings } : {}),
    });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-old-spellings-'));
    host = new SqliteScopeHost({ dir });
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'acme' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  afterEach(() => vi.unstubAllGlobals());

  const push = async (api: ReturnType<typeof apiWith>, version: string, extra: Record<string, unknown>) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    const fd = new FormData();
    fd.set(
      'manifest',
      JSON.stringify(
        await heldManifest({
          version,
          entry: 'worker.js',
          compatibilityDate: '2025-01-01',
          doClasses: ['ScopeDO'],
          bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
          digests: { manifest: `m-${version}`, permission: 'p1', migration: 'g1' },
          registry: { permissions: [], roles: [], entityGrants: [] },
          ...extra,
        }),
      ),
    );
    fd.set('tenant', 'acme');
    fd.set('worker.js', new Blob(['export default {}'], { type: 'application/javascript+module' }), 'worker.js');
    return api.request('/verticals/desk/deploy', { method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff }, body: fd });
  };

  it('is warned, with the exact replacement, while the switch is off, and still publishes', async () => {
    const res = await push(apiWith(), '1.0.0', { calls: ['todo'], people: { master: 'todo' } });
    expect(res.status, await res.clone().text()).toBe(201);
    const { warnings } = (await res.json()) as { warnings?: string[] };
    expect(warnings).toEqual([expect.stringContaining('"dependencies": [{"app":"todo","people":{}}]')]);
  });

  it('is refused by the switch, naming the spelling, and publishes nothing', async () => {
    const res = await push(apiWith(true), '1.1.0', { calls: ['todo'] });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('`substrat.calls`');
    const [vertical] = await host.admin.listVerticals(staff);
    const versions = await host.admin.listVersions(staff, vertical!.slug);
    expect(versions.map((v) => v.version)).toEqual(['1.0.0']);
    // The same push written as the dependency goes through, switch on.
    const ok = await push(apiWith(true), '1.2.0', { calls: ['todo'], dependencies: [{ app: 'todo' }] });
    expect(ok.status, await ok.clone().text()).toBe(201);
  });

  it('is read by staff, which lists nothing while no install runs a version', async () => {
    const res = await apiWith().request('/old-spellings', { headers: { [DEV_ACTOR_HEADER]: staff } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ running: [], installs: 0, withOldSpelling: 0 });
  });
});

describe('the read', () => {
  const actor = platformActorId.parse(ulid());
  const stored = (extra: object) =>
    JSON.stringify({
      version: '1.0.0',
      entry: 'worker.js',
      compatibilityDate: '2025-01-01',
      doClasses: ['ScopeDO'],
      bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
      digests: { manifest: 'm', permission: 'p', migration: 'g' },
      ...extra,
    });
  const mod = (extra: object) => ({ id: '@acme/desk', permissions: [], ...extra });
  const manifests: Record<string, string> = {
    old: stored({ calls: ['todo'], people: { master: 'todo' }, modules: [mod({ peerApps: [] })] }),
    clean: stored({
      calls: ['todo'], dependencies: [{ app: 'todo' }], modules: [mod({ peerApps: [] })],
      requires: ['oidc-issuer'], platformContracts: { uses: ['@substrat/oidc-issuer@1'] },
    }),
    // The serving side's peers and a capability still written the old way, from a current CLI.
    serving: stored({ modules: [mod({ peerApps: ['todo'] })], requires: ['oidc-issuer'], platformContracts: {} }),
    // A CLI from before the record: neither can be told for it.
    legacy: stored({ modules: [mod({})], requires: ['oidc-issuer'] }),
  };
  const scope = (id: string, vertical: string, verticalVersionId: string) => ({ id, verticalVersionId, vertical, servingRef: null, tenantId: ulid() });
  const admin = {
    listVerticals: async () => [{ slug: 'desk' }, { slug: 'crm' }],
    listScopes: async (_a: unknown, f: { vertical: string }) =>
      f.vertical === 'desk'
        ? [scope('s1', 'desk', 'old'), scope('s2', 'desk', 'old'), scope('s3', 'desk', 'clean')]
        : [scope('s4', 'crm', 'gone'), scope('s5', 'crm', 'serving'), scope('s6', 'crm', 'legacy')],
    verticalServing: async () => null,
    versionManifest: async (_a: unknown, _v: string, id: string) => manifests[id] ?? null,
    getVersion: async (_a: unknown, id: string) => ({ id, version: `1.0.${id}` }),
  } as unknown as Pick<HostAdmin, 'listVerticals' | 'listScopes' | 'verticalServing' | 'versionManifest' | 'getVersion'>;

  it('lists each running version once, with its installs and the spellings it still writes, and counts what it cannot read apart', async () => {
    const read = await readOldSpellings(admin, actor);
    expect(read.complete).toBe(true);
    expect(read.covers).toEqual(['calls', 'people', 'imports', 'delegations', 'peers', 'capabilities']);
    expect(read.notCovered).toEqual([]);
    expect(read.installs).toBe(6);
    expect(read.withOldSpelling).toBe(3);
    expect(read.unreadable).toBe(1);
    expect(read.running).toEqual([
      expect.objectContaining({ vertical: 'desk', versionId: 'old', installs: 2, spellings: [expect.objectContaining({ spelling: 'calls' }), expect.objectContaining({ spelling: 'people' })] }),
      expect.objectContaining({
        vertical: 'crm', versionId: 'serving', installs: 1,
        spellings: [{ spelling: 'peers', detail: "'todo'" }, { spelling: 'capabilities', detail: "'oidc-issuer' in requires" }],
      }),
    ]);
    // The older CLI's version is named apart, so its absence from `running` is not read as clean.
    expect(read.unread).toEqual([{ vertical: 'crm', versionId: 'legacy', version: '1.0.legacy', installs: 1, spellings: ['peers', 'capabilities'] }]);
  });
});

describe('the read is bounded', () => {
  it('stops at the install bound and says it is partial, rather than listing a short answer as the whole', async () => {
    const actor = platformActorId.parse(ulid());
    const many = Array.from({ length: 450 }, (_, i) => ({ id: `s${String(i).padStart(4, '0')}`, verticalVersionId: 'v', servingRef: null }));
    let calls = 0;
    const admin = {
      listVerticals: async () => Array.from({ length: 100 }, (_, i) => ({ slug: `app-${i}` })),
      listScopes: async (_a: unknown, f: { cursor?: string; limit: number }) => {
        calls += 1;
        const from = f.cursor ? many.findIndex((s) => s.id === f.cursor) + 1 : 0;
        return many.slice(from, from + f.limit);
      },
      verticalServing: async () => null,
      versionManifest: async () => null,
      getVersion: async () => null,
    } as never;
    const read = await readOldSpellings(admin, actor);
    expect(read.complete).toBe(false);
    expect(read.truncated).toEqual([expect.stringMatching(/installs/)]);
    expect(read.installs).toBeLessThan(100 * 450);
    expect(calls).toBeLessThan(100 * 3);
  });
});
