// The CF_API_TOKEN permission probes `scripts/secrets.mjs status` runs (#3814): a token without
// Account → Containers → Edit is reported before a tenant's push meets it as a bare 403.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { probeTokenPermissions } from '../scripts/secrets.mjs';

const answering = (status) => {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, init });
    return new Response('{"success":false,"errors":[{"code":10000,"message":"Authentication error"}]}', { status });
  };
  return { calls, fetchFn };
};

test('a 403 from the Containers API names the permission the token lacks', async () => {
  const { calls, fetchFn } = answering(403);
  const [r] = await probeTokenPermissions({ token: 'tok', accountId: 'acct', fetchFn });
  assert.equal(r.ok, false);
  assert.equal(r.message, 'CF_API_TOKEN lacks Account → Containers → Edit (needed by D-85 container passes) (403)');
  // One read-only call, carrying the token, listing at most one application.
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.cloudflare.com/client/v4/accounts/acct/containers/applications?per_page=1');
  assert.equal(calls[0].init.method, undefined);
  assert.equal(calls[0].init.headers.Authorization, 'Bearer tok');
});

test('a token the API answers passes; another status is reported as itself, not as a permission', async () => {
  assert.deepEqual(await probeTokenPermissions({ token: 't', accountId: 'a', fetchFn: answering(200).fetchFn }), [{ what: 'Containers', ok: true }]);
  const [r] = await probeTokenPermissions({ token: 't', accountId: 'a', fetchFn: answering(500).fetchFn });
  assert.deepEqual(r, { what: 'Containers', ok: false, message: 'Containers: the probe answered 500' });
});

for (const [owner, pages, containers] of [
  ['account', 'Pages Write', 'Workers Containers Write'],
  ['user', 'Cloudflare Pages Write', 'Containers Write'],
]) {
  test(`TEST provisioning reads the ${owner} token permission catalog once before planning a deploy token`, () => {
    const script = new URL('../scripts/env-provision.mjs', import.meta.url).href;
    const child = spawnSync(process.execPath, ['--input-type=module', '--eval', `
      import assert from 'node:assert/strict';

      const owner = ${JSON.stringify(owner)};
      const accountScope = 'com.cloudflare.api.account';
      const accountGroups = [
        'Workers Scripts Write', 'Workers R2 Storage Write', 'D1 Write',
        'Workers KV Storage Write', ${JSON.stringify(pages)}, ${JSON.stringify(containers)},
        'Pipelines Write', 'Account Settings Read', 'Workers Tail Read',
      ];
      const zoneGroups = ['Workers Routes Write', 'DNS Write', 'SSL and Certificates Write', 'Zone Read'];
      const groups = [
        ...accountGroups.map((name) => ({ name, scopes: [accountScope] })),
        ...zoneGroups.map((name) => ({ name, scopes: [accountScope + '.zone'] })),
        ...Array.from({ length: 55 }, (_, i) => ({ name: 'Unrelated ' + i, scopes: [accountScope] })),
      ].map((group, i) => ({ ...group, id: String(i) }));
      const catalog = [];
      globalThis.fetch = async (input, init) => {
        assert.equal(init.method, 'GET', 'dry run must not write');
        const url = new URL(input);
        const base = owner === 'user'
          ? '/client/v4/user/tokens'
          : url.pathname.replace(/\\/tokens.*$/, '/tokens');
        const path = url.pathname;
        if (path.endsWith('/verify')) return Response.json({ success: path === base + '/verify' });
        if (path === base + '/permission_groups') {
          catalog.push(url.search);
          assert.deepEqual(catalog, [''], 'the catalog is returned in a single unpaginated response');
          return Response.json({ success: true, result: groups });
        }
        assert.equal(path, base);
        return Response.json({ success: true, result: [] });
      };
      process.argv.push('env-provision.mjs', '--env', 'test', '--dry-run', '--skip-github');
      await import(${JSON.stringify(script)});
    `], {
      encoding: 'utf8',
      env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: 'test-account', CLOUDFLARE_BOOTSTRAP_TOKEN: 'test-token' },
      timeout: 5000,
    });
    assert.equal(child.status, 0, child.stderr || child.error?.message);
    assert.match(child.stdout, /would create token substrat-test-deploy/);
  });
}

// An app holds values of its own (K-58 step 7), so a push writes the pair onto the app scripts only when told to by name.
test('push leaves the app scripts alone and says so; --verticals names them, and does not go with --only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'secrets-push-'));
  const file = join(dir, 'platform.env');
  const root = fileURLToPath(new URL('..', import.meta.url)); // `--file` is read from the repo root
  writeFileSync(file, 'CF_API_TOKEN=t\nCF_ACCOUNT_ID=a\nPLATFORM_SECRET=p\nROUTER_SECRET=r\n');
  const push = (...flags) =>
    spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/secrets.mjs', import.meta.url)), 'push', '--env', 'test', '--file', relative(root, file), '--allow-incomplete', '--dry-run', ...flags], { encoding: 'utf8' });
  try {
    const plain = push();
    assert.equal(plain.status, 0, plain.stderr);
    assert.match(plain.stdout, /app scripts left alone/);
    assert.doesNotMatch(plain.stdout, /would then/);
    assert.match(push('--verticals').stdout, /would then re-put PLATFORM_SECRET, ROUTER_SECRET on every/);
    const both = push('--verticals', '--only', 'router');
    assert.equal(both.status, 1);
    assert.match(both.stderr, /nothing pushed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
