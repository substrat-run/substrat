import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { orphanDispatchScripts } from './dispatch-scripts.mjs';

/**
 * #4206: cleanup-orphans' dispatch-script phase read versions alone, so the script every install
 * is served from (`<team>-<app>`, an app's and its scopes' `servingRef`) was listed as an orphan and
 * `--apply` would have deleted it. Synthetic answers only; nothing here reaches an account.
 */

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** One app, `acme/todo`: one version, a serving script, an earlier major and a named environment. */
const directory = {
  verticals: [{ slug: 'acme/todo', servingRef: 'acme-todo', earlierMajors: [{ ref: 'acme-todo-major1', versionId: 'v0' }] }],
  versions: [{ id: 'v1', verticalSlug: 'acme/todo', deploymentRef: 'acme-todo-v1' }],
  scopes: [{ id: 'scp_moved', status: 'archived', servingRef: 'acme-todo-old' }],
  environments: [
    { name: 'prod', production: true, scopeIds: [] },
    { name: 'staging', production: false, serving: { ref: 'acme-todo-staging' }, earlierMajors: [{ ref: 'acme-todo-staging-major1' }] },
  ],
};
const referenced = ['acme-todo', 'acme-todo-major1', 'acme-todo-v1', 'acme-todo-old', 'acme-todo-staging', 'acme-todo-staging-major1'];
/** The platform's own scripts in the same namespace, which no directory row names (script-names.ts). */
const platformOwned = ['substrat-store-sqlite-acme_todo', 'substrat-store-sqlite--canary', 'substrat-connector-fortnox'];

test('a script any version, app, scope or environment names is never an orphan', () => {
  const r = orphanDispatchScripts({ listing: { scripts: [...referenced, 'acme-gone-v9'], complete: true }, ...directory });
  assert.deepEqual(r.orphaned, ['acme-gone-v9']);
  assert.equal(r.refused, null);
});

test("the platform's scope-store and connector scripts are kept, never orphans", () => {
  const r = orphanDispatchScripts({ listing: { scripts: [...platformOwned, 'acme-gone-v9'], complete: true }, ...directory });
  assert.deepEqual(r.orphaned, ['acme-gone-v9']);
  assert.deepEqual(r.platform.map((p) => p.name), platformOwned);
});

test('an app whose environments were not read refuses: nothing is called orphaned', () => {
  const r = orphanDispatchScripts({
    listing: { scripts: ['acme-gone-v9'], complete: true }, ...directory, environments: [], environmentGaps: ['acme/todo (500)'],
  });
  assert.deepEqual(r.orphaned, []);
  assert.deepEqual(r.unreferenced, ['acme-gone-v9']);
  assert.match(r.refused, /acme\/todo \(500\)/);
});

/**
 * The tool itself, end to end, with `fetch` replaced by a fake control plane and Cloudflare API:
 * the issue's case, a namespace holding the app's serving script beside its version script.
 */
function runTool({ environmentsStatus = 200 } = {}) {
  const tool = join(root, 'tools', 'cleanup-orphans.mjs');
  const scripts = [...referenced, ...platformOwned, 'acme-gone-v9'];
  const input = `
    const page = (entries) => Response.json({ entries, nextCursor: null });
    const directory = ${JSON.stringify(directory)};
    globalThis.fetch = async (url, init = {}) => {
      const u = new URL(url);
      if ((init.method ?? 'GET') !== 'GET') { console.log('SENT ' + init.method + ' ' + u.pathname); return new Response(null, { status: 500 }); }
      if (u.hostname === 'api.cloudflare.com') {
        return Response.json({ result: ${JSON.stringify(scripts)}.map((id) => ({ id })), result_info: { total_count: ${scripts.length} } });
      }
      const path = decodeURIComponent(u.pathname);
      if (path === '/api/tenants') return page([{ id: 'ten_a', slug: 'acme', status: 'active' }]);
      if (path === '/api/scopes') return page([{ id: 'scp_1', tenantId: 'ten_a', slug: 'todo', status: 'active', forkedFrom: null, expiresAt: null, servingRef: 'acme-todo' }, ...directory.scopes.map((s) => ({ tenantId: 'ten_a', forkedFrom: null, expiresAt: null, ...s }))]);
      if (path === '/api/hostnames') return page([]);
      if (path === '/api/verticals') return page(directory.verticals);
      if (path === '/api/verticals/acme/todo/versions') return page(directory.versions);
      if (path === '/api/verticals/acme/todo/environments') {
        return ${environmentsStatus} === 200 ? Response.json(directory.environments) : new Response('down', { status: ${environmentsStatus} });
      }
      return new Response('unexpected ' + path, { status: 404 });
    };
    await import(${JSON.stringify(new URL(`file://${tool}`).href)});
  `;
  const r = spawnSync(process.execPath, ['--input-type=module'], {
    input,
    encoding: 'utf8',
    timeout: 20_000,
    env: {
      ...process.env,
      SUBSTRAT_CP_URL: 'https://plane.invalid/api',
      SUBSTRAT_SERVICE_TOKEN: 'test',
      CLOUDFLARE_API_TOKEN: 'test',
      CLOUDFLARE_ACCOUNT_ID: 'acct-test',
    },
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

test('cleanup-orphans lists only the unreferenced script, never a serving or platform one', () => {
  const out = runTool();
  const listed = out.split('orphaned dispatch scripts:')[1].split('\n\n')[0];
  assert.match(listed, /^ 1 /);
  assert.match(listed, /- acme-gone-v9/);
  for (const ref of [...referenced, ...platformOwned]) assert.doesNotMatch(listed, new RegExp(`- ${ref}$`, 'm'));
  for (const name of platformOwned) assert.match(out, new RegExp(`- ${name} — `));
  assert.doesNotMatch(out, /SENT/);
});

test('cleanup-orphans counts no script when an app\'s environments cannot be read', () => {
  const out = runTool({ environmentsStatus: 500 });
  assert.match(out, /orphaned dispatch scripts: 0 \(.*NONE deleted or counted/);
});
