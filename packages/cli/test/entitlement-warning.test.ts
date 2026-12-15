import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { vertical } from './push-harness.js';

function run(key: string, provisions: string[] = [], upload = false, slug = 'team/helpdesk') {
  const dir = vertical([{ id: '@acme/helpdesk' }]);
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  pkg.substrat.provisions = provisions;
  writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
  writeFileSync(join(dir, 'manifest.ts'), `
    const surface = { permissions: [{key:'helpdesk:read', description:'Read'}] };
    export const manifest = {id:'@acme/helpdesk', kernelContract:'^0.0.1', ...surface, entitlementKey:'${key}'};
  `);
  writeFileSync(join(dir, 'perms.mjs'), `
    import { manifest } from './manifest.js';
    export const permissions = {modules:[{manifest}], roles:[]};
  `);
  const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
  const args = upload ? ['--version', '1.0.0'] : ['--check', '--json', '--slug', slug];
  return spawnSync(process.execPath, ['--input-type=module'], {
    input: `
      process.argv = [process.execPath, ${JSON.stringify(cli)}, 'push', ${JSON.stringify(dir)}, '--skip-lint', ...${JSON.stringify(args)}];
      globalThis.fetch = async () => {
        console.error('upload started');
        return Response.json({ id:'v', admission:'admitted', deploymentRef:'r', dataLoss:{status:'skipped',why:'fixture'} });
      };
      await import(${JSON.stringify(new URL('../dist/cli.js', import.meta.url).href)});
    `,
    env: { ...process.env, HOME: dir, USERPROFILE: dir, SUBSTRAT_CP_URL: 'http://localhost', SUBSTRAT_SERVICE_TOKEN: 'fixture' },
    encoding: 'utf8',
  });
}

it('warns before upload and keeps the check artifact and success code', () => {
  for (const upload of [true, false]) {
    const r = run('app', [], upload);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain("manifest.ts: entitlementKey 'app' — expected 'helpdesk'");
    if (upload) expect(r.stderr).toMatch(/entitlementKey[\s\S]*upload started/);
    else expect(JSON.parse(r.stdout)).toBeTruthy();
  }
});

it.each(['helpdesk', 'metering', 'plan'])('allows %s under the team prefix', (key) => {
  const r = run(key, key === 'plan' ? ['todo'] : []);
  expect(r.status, r.stderr).toBe(0);
  expect(r.stderr).not.toContain('entitlementKey');
  expect(JSON.parse(r.stdout)).toBeTruthy();
});

it('never recommends a reserved bare slug', () => {
  const r = run('builder', [], false, 'team/builder');
  expect(r.status, r.stderr).toBe(0);
  expect(r.stderr).toContain("manifest.ts: entitlementKey 'builder'");
  expect(r.stderr).toContain('Choose an unreserved app slug and matching key');
  expect(r.stderr).not.toContain("expected 'builder'");
  expect(JSON.parse(r.stdout)).toBeTruthy();
});
