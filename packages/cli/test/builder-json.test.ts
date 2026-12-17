import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const cli = new URL('../dist/cli.js', import.meta.url).href;
const cp = 'https://cp.example.test/api';
const record = { type: 'txt', name: '_verify.example.test', value: 'public', status: null };
const binding = {
  hostname: 'app.example.test', scopeId: 's', surface: 'app', canonical: true,
  status: 'verifying', statusNote: null, validationRecords: [{ ...record, type: 'TXT' }],
};

function run(command: string, session = 'valid', json = true) {
  const home = mkdtempSync(join(tmpdir(), 'builder-json-'));
  try {
    mkdirSync(join(home, '.substrat'));
    if (session !== 'missing') writeFileSync(join(home, '.substrat/config.json'), JSON.stringify({
      controlPlaneUrl: cp, defaultTenant: 'acme', bearerToken: 'hidden-browser', serviceToken: 'hidden-service',
    }));
    const env = { ...process.env };
    delete env.SUBSTRAT_TENANT;
    const r = spawnSync(process.execPath, ['--input-type=module'], {
      encoding: 'utf8',
      env: { ...env, HOME: home, USERPROFILE: home, SUBSTRAT_CP_URL: '', SUBSTRAT_SERVICE_TOKEN: '', SUBSTRAT_DASHBOARD_URL: '' },
      input: `
        process.argv = [process.execPath, 'cli', ...${JSON.stringify(command.split(' '))}, ...${JSON.stringify(json ? ['--json'] : [])}];
        const binding = { ...${JSON.stringify(binding)}, verticalSlug:'acme/todo', token:'hidden-field',
          validationRecords:[{...${JSON.stringify(record)}, token:'hidden-dns'}] };
        globalThis.fetch = async (input, init) => {
          const path = new URL(input).pathname;
          if ('${session}'.startsWith('workspace')) {
            console.error('request', path);
            if (!path.endsWith('/whoami')) return Response.json({}, {status:401});
            if ('${session}' === 'workspace-expired') return Response.json({ user:null, tenants:[] });
          }
          if ('${session}' === 'unauthorized') return Response.json({}, {status:401});
          if ('${session}' === 'expired') return Response.json({user:null, tenants:[]});
          if (path.endsWith('/whoami')) return Response.json({
            user:{id:'u', token:'hidden-user'}, tenants:[{id:'t',slug:'acme',name:'Acme',token:'hidden-team'}],
          });
          if (path.endsWith('/entitlements')) return Response.json([{entitlementKey:'todo', quota:2, token:'hidden-grant'}]);
          if (path.endsWith('/scopes')) return Response.json({entries:[
            {id:'s',name:'Demo',status:'archived',vertical:'acme/todo',createdAt:'2026-01-01',token:'hidden-scope'},
            {id:'f',vertical:'todo',forkedFrom:'s'},
          ], nextCursor:null});
          if (init.method === 'POST') return Response.json(binding);
          return Response.json({entries:[binding],nextCursor:null});
        };
        await import(${JSON.stringify(cli)});
      `,
    });
    expect(r.stdout + r.stderr).not.toContain('hidden-');
    return r;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

it.each(['install', 'update'])('%s refuses a missing tenant before using a stored default', (command) => {
  const result = run(`${command} todo --tenant`, 'workspace', false);
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain('--tenant needs a value');
  expect(result.stderr).not.toContain('request');
});

it.each([
  ['login --list', [{controlPlaneUrl:cp, defaultTenant:'acme', active:true, kind:'both'}]],
  ['whoami', { user:{id:'u',email:null}, tenants:[{id:'t',slug:'acme',name:'Acme',dashboardUrl:null}] }],
  ['installs todo', [{scopeId:'s',name:'Demo',status:'archived',hostname:null,createdAt:'2026-01-01'}]],
  ['hostnames todo', [binding]],
  ['hostnames verify app.example.test', binding],
  ['hostnames bind todo --surface portal --domain app.example.test', {...binding, surface:'portal'}],
  ['entitlements list', [{entitlementKey:'todo',plan:null,quota:2,expiresAt:null}]],
] as const)('%s prints only the public fields', (command, result) => {
  const r = run(command);
  expect(r.status, r.stderr).toBe(0);
  expect(JSON.parse(r.stdout)).toEqual(result);
});

it('distinguishes no login from a rejected browser session', () => {
  expect(run('whoami', 'missing').status).toBe(3);
  const expired = run('whoami', 'expired');
  expect(expired.status).toBe(4);
  expect(JSON.parse(expired.stdout)).toEqual({user:null,tenants:[]});
  expect(run('whoami', 'unauthorized').status).toBe(4);
  expect(run('whoami', 'valid', false).stdout).toContain('signed in as u\n  Acme  [acme]');
});

it.each([['workspace', 1], ['workspace-expired', 4]] as const)('checks identity once after a %s refusal without replaying verify', (session, exit) => {
  const r = run('hostnames verify app.example.test', session);
  expect(r.status, r.stderr).toBe(exit);
  expect(r.stderr.match(/request .+/g)).toEqual(['request /api/hostnames/app.example.test/verify', 'request /api/auth/whoami']);
  if (exit === 1) expect(r.stderr).toContain('--tenant');
});
