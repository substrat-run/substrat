import { afterEach, expect, it, vi } from 'vitest';
import { checkedDependencies, push } from '../src/push.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installFakeWrangler } from './fake-wrangler.js';

/**
 * Push a throwaway project declaring `substrat` in its package.json, and answer the manifest
 * the push assembled, or the error it refused with before upload.
 */
function pushed(
  substrat: Record<string, unknown>,
  permissions = 'export const permissions = { modules: [], roles: [], entityGrants: [] };',
): { status: number | null; stderr: string; manifests: Record<string, unknown>[] } {
  const dir = mkdtempSync(join(tmpdir(), 'peer-push-'));
  try {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'board', type: 'module', substrat: { permissions: 'permissions.mjs', ...substrat } }));
    writeFileSync(join(dir, 'permissions.mjs'), permissions);
    writeFileSync(join(dir, 'wrangler.jsonc'), JSON.stringify({ main: 'worker.ts', compatibility_date: '2026-07-01' }));
    writeFileSync(join(dir, 'worker.ts'), 'export default { fetch: () => new Response("ok") };');
    installFakeWrangler(dir);
    // A real Node module loader can import the runtime-built permission file; Vitest cannot.
    // Replace only wrangler's subprocess. Metadata, manifest validation and upload stay real.
    const result = spawnSync(process.execPath, ['--input-type=module'], {
      encoding: 'utf8',
      input: `
        import cp from 'node:child_process';
        import { syncBuiltinESMExports } from 'node:module';
        import { writeFileSync, rmSync } from 'node:fs';
        import { join } from 'node:path';
        let bundleDir;
        cp.execFileSync = (file, args) => {
          // The project's own wrangler, run by node: installFakeWrangler gives the push one to resolve.
          if (file !== process.execPath || !args.includes('--dry-run')) throw new Error('unexpected subprocess');
          bundleDir = args[args.indexOf('--outdir') + 1];
          writeFileSync(join(bundleDir, 'worker.js'), 'export default {};');
          return Buffer.from('');
        };
        syncBuiltinESMExports();
        const { buildRelease: push, readVerticalMeta } = await import(${JSON.stringify(new URL('../dist/push.js', import.meta.url).href)});
        globalThis.fetch = async (_url, init) => {
          console.log('MANIFEST:' + init.body.get('manifest'));
          return Response.json({ id: 'v', admission: 'accepted', deploymentRef: 'board-v', verticalSlug: 'board' });
        };
        const dir = ${JSON.stringify(dir)};
        try {
          const built = await push({ dir, slug: 'board', version: '1.0.0', controlPlaneUrl: 'https://cp.example/api', authHeader: {},
            calls: readVerticalMeta(dir).calls, people: readVerticalMeta(dir).people, issuerScopes: readVerticalMeta(dir).issuerScopes,
            dependencies: readVerticalMeta(dir).dependencies, offers: readVerticalMeta(dir).offers, uses: readVerticalMeta(dir).uses,
            provides: readVerticalMeta(dir).provides, requires: readVerticalMeta(dir).requires, linted: { root: dir, gate: 'passed' } });
          console.log('MANIFEST:' + built.form.get('manifest'));
        } finally { if (bundleDir) rmSync(bundleDir, { recursive: true, force: true }); }
      `,
    });
    const manifests = result.stdout.split('\n').filter((line) => line.startsWith('MANIFEST:'));
    return {
      status: result.status,
      stderr: result.stderr,
      manifests: manifests.map((line) => JSON.parse(line.slice('MANIFEST:'.length)) as Record<string, unknown>),
    };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// D-89 (row 14 step 4): the platform protocol contract reaches the manifest as the capability it stands for.
it('push carries substrat.uses of the issuer contract as requires, beside a connector', () => {
  const result = pushed({ uses: ['@substrat/oidc-issuer@1'], requires: ['scrive'] });
  expect(result.status, result.stderr).toBe(0);
  expect(result.manifests[0]!.requires).toEqual(['scrive', 'oidc-issuer']);
});

// One push per row: the peer calls (#1706) are always sent, the issuer scopes (#3134) only when declared.
it.each([
  [undefined, undefined],
  [[], undefined],
  [['acme/crm'], ['users:provision', 'read:users']],
])('push sends an explicit calls declaration for %j, and issuer scopes %j only when declared', (calls, issuerScopes) => {
  const result = pushed({ ...(calls === undefined ? {} : { calls }), ...(issuerScopes ? { issuerScopes } : {}) });
  expect(result.status, result.stderr).toBe(0);
  expect(result.manifests).toHaveLength(1);
  expect(result.manifests[0]).toMatchObject({ calls: calls ?? [] });
  expect(result.manifests[0]!.issuerScopes).toEqual(issuerScopes);
  // #3134 part 4: and their copy in the registry the permission digest covers, sorted, absent when none.
  expect((result.manifests[0]!.registry as { issuerScopes?: string[] }).issuerScopes).toEqual(issuerScopes && [...issuerScopes].sort());
  // An app that owns its people declares no `people`, and the manifest carries none (K-63).
  expect(result.manifests[0]).not.toHaveProperty('people');
  // D-89 (Q5): no protocol capability runs, so no platform contracts are recorded.
  expect(result.manifests[0]).not.toHaveProperty('platformContracts');
});

it('push refuses a sign-in scope among the declared issuer scopes, before upload (#3134)', () => {
  const refused = pushed({ issuerScopes: ['read:users', 'openid'] });
  expect(refused.status).not.toBe(0);
  expect(refused.stderr).toContain('substrat.issuerScopes');
  expect(refused.manifests).toEqual([]);
});

// #3161: the delegations ride in the registry the digest covers, and on every module, `[]` included,
// which is how the control plane tells "delegates to nobody" from a CLI that predates the field.
it('push carries the delegations in the registry and on every module', () => {
  const result = pushed(
    {},
    `export const permissions = { roles: [], entityGrants: [], modules: [
      { manifest: { id: '@acme/board', permissions: [{ key: 'board:read', description: 'Read' }],
        delegations: [{ actor: 'todo', permissions: ['board:read'], channels: ['peer'] }] } },
      { manifest: { id: '@acme/tags', permissions: [] } },
    ] };`,
  );
  expect(result.status, result.stderr).toBe(0);
  const manifest = result.manifests[0] as { registry: { delegations?: unknown }; modules: { id: string; delegations?: unknown }[] };
  expect(manifest.registry.delegations).toEqual([{ actor: 'todo', permissions: ['board:read'], channels: ['peer'], declaredBy: ['@acme/board'] }]);
  expect(manifest.modules.map((m) => [m.id, m.delegations])).toEqual([
    ['@acme/board', [{ actor: 'todo', permissions: ['board:read'], channels: ['peer'] }]],
    ['@acme/tags', []],
  ]);
});

// D-89 (Q5): what the read of the old spellings needs and a deploy manifest has no field of its own for: each
// module's `peers` by app, `[]` included (an absent field marks an older CLI), and the platform contracts as
// written beside the capability they fold into.
it('push records the apps each module names in peers, and the platform contracts as written', () => {
  const result = pushed(
    { uses: ['@substrat/oidc-issuer@1'] },
    `export const permissions = { roles: [], entityGrants: [], modules: [
      { manifest: { id: '@acme/board', permissions: [{ key: 'board:read', description: 'Read' }],
        peers: [{ vertical: 'todo', operations: [], permissions: ['board:read'] }] } },
      { manifest: { id: '@acme/tags', permissions: [] } },
    ] };`,
  );
  expect(result.status, result.stderr).toBe(0);
  const manifest = result.manifests[0] as { modules: { id: string; peerApps?: unknown }[]; requires?: unknown; platformContracts?: unknown };
  expect(manifest.modules.map((m) => [m.id, m.peerApps])).toEqual([['@acme/board', ['todo']], ['@acme/tags', []]]);
  expect(manifest.requires).toEqual(['oidc-issuer']);
  expect(manifest.platformContracts).toEqual({ uses: ['@substrat/oidc-issuer@1'] });
});

// K-63: a dependency may shorten how long it keeps the master's answer and never lengthen it.
it('push refuses a dependent that keeps the master\'s answer for 600 seconds, before upload', () => {
  const refused = pushed({ calls: ['todo'], people: { master: 'todo', ttlSeconds: 600 } });
  expect(refused.status).not.toBe(0);
  expect(refused.stderr).toContain('substrat.people');
  expect(refused.stderr).toContain('at most 300 seconds');
  expect(refused.manifests).toEqual([]);
});

it('push refuses a master that substrat.calls does not name', () => {
  const refused = pushed({ calls: [], people: { master: 'todo' } });
  expect(refused.status).not.toBe(0);
  expect(refused.stderr).toContain("takes its people from 'todo'");
  expect(refused.manifests).toEqual([]);
});

it('push carries a dependent\'s shorter kept time', () => {
  const dependent = pushed({ calls: ['todo'], people: { master: 'todo', ttlSeconds: 60 } });
  expect(dependent.status, dependent.stderr).toBe(0);
  expect(dependent.manifests[0]!.people).toEqual({ master: 'todo', ttlSeconds: 60 });
});

// Target §3, first slice: one dependency stands for the declarations it folds into, and the
// manifest records it beside them.
it('push folds a dependency into calls and people, and records it as written', () => {
  const dependencies = [{ app: 'todo', people: { ttlSeconds: 30 } }, { app: 'billing' }];
  const result = pushed({ dependencies });
  expect(result.status, result.stderr).toBe(0);
  expect(result.manifests[0]).toMatchObject({
    calls: ['todo', 'billing'],
    people: { master: 'todo', ttlSeconds: 30 },
    dependencies,
  });
});

// `substrat push` uploads source and lets the platform build, so it never reaches the release
// above: the declaration is judged on that path too, before anything is uploaded.
afterEach(() => vi.unstubAllGlobals());
it.each([
  [{ master: 'todo', ttlSeconds: 600 }, ['todo'], 'at most 300 seconds'],
  [{ master: 'todo' }, [], "takes its people from 'todo'"],
])('substrat push refuses people %j with calls %j before uploading anything', async (people, calls, why) => {
  const dir = mkdtempSync(join(tmpdir(), 'people-push-'));
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  try {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'board', type: 'module' }));
    await expect(
      push({ dir, slug: 'board', version: '1.0.0', controlPlaneUrl: 'https://cp.example/api', authHeader: {}, people, calls }),
    ).rejects.toThrow(why);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('substrat push refuses a dependency that disagrees with substrat.people, before uploading anything', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  await expect(
    push({
      dir: tmpdir(), slug: 'board', version: '1.0.0', controlPlaneUrl: 'https://cp.example/api', authHeader: {},
      dependencies: [{ app: 'todo', people: {} }], people: { master: 'crm' }, calls: ['crm'],
    }),
  ).rejects.toThrow('substrat.dependencies');
  expect(fetch).not.toHaveBeenCalled();
});

// D-89 Q2: an entry names contracts the model uses. Refused on the path that uploads source too.
it.each([
  ['@todo/items@1', /'todo' names @todo\/items@1, which this app's model does not use/],
  // Used by the model, so this push is judged on and stops at the next thing it needs.
  ['@todo/lists@1', /pnpm-lock/],
])('substrat push judges a dependency naming %s by the model, before uploading anything', async (contract, why) => {
  const dir = mkdtempSync(join(tmpdir(), 'uses-push-'));
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  try {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'board', type: 'module' }));
    const uses = { '@todo/lists@1': { operations: { vouch: { input: { type: 'object' }, output: { type: 'object' } } } } };
    writeFileSync(join(dir, 'model.json'), JSON.stringify({ entities: {}, uses }));
    await expect(
      push({ dir, slug: 'board', version: '1.0.0', controlPlaneUrl: 'https://cp.example/api', authHeader: {}, dependencies: [{ app: 'todo', uses: [contract] }] }),
    ).rejects.toThrow(why);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// D-89 (row 14 step 7): the old spellings keep working and the push says what replaces them.
it.each([
  ['calls and people', { calls: ['todo', 'billing'], people: { master: 'todo', ttlSeconds: 30 } }, '`substrat.calls` and `substrat.people` are spellings'],
  ['calls alone, beside a dependency', { calls: ['billing'], dependencies: [{ app: 'todo' }] }, '`substrat.calls` is a spelling'],
  ['calls, keeping the contracts an entry names', { calls: ['billing'], dependencies: [{ app: 'todo', uses: ['@todo/lists@1'] }] }, '{"app":"todo","uses":["@todo/lists@1"]}'],
  ['calls naming nobody', { calls: [] }, 'Drop `substrat.calls`'],
  ['the dependency alone', { dependencies: [{ app: 'todo' }] }, null],
])('substrat push warns on %s, naming a replacement that folds to the same declaration', (_, declared, says) => {
  const warn = vi.fn();
  const folded = checkedDependencies(declared, warn);
  if (says === null) return expect(warn).not.toHaveBeenCalled();
  expect(warn).toHaveBeenCalledOnce();
  const message = String(warn.mock.calls[0]![0]);
  expect(message).toContain(says);
  const written = /"dependencies": (\[.*\]), and drop/.exec(message)?.[1];
  const replaced = checkedDependencies({ dependencies: written ? JSON.parse(written) : undefined }, () => {});
  expect({ calls: replaced.calls ?? [], people: replaced.people }).toEqual({ calls: folded.calls, people: folded.people });
});
