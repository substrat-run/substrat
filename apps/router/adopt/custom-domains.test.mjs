import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { get } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { loadDirectory, render, sync } from './custom-domains.mjs';

const hostname = 'shop.example.test';
const binding = { hostname, tenantId: 'team', scopeId: 'primary', verticalSlug: 'shop' };
const config = {
  regionId: 'west', protectedZones: ['region.example.test', 'other.example.test'],
  upstreams: ['127.0.0.1:8084'], bindings: [binding],
};
const target = { ...binding, deploymentRef: 'live', primary: true, region: null, surface: 'app' };
const entry = { hostname, release: 'r1', target };
const snapshot = { regionId: 'west', startedAt: Date.now(), entries: [entry] };

test('only exact active placements get sites, never sibling or withdrawn names', () => {
  const absent = render(config, null);
  assert.ok(!absent.includes(hostname));
  for (const change of [
    { regionId: 'east' }, { startedAt: Date.now() - 45 * 60_000 }, { entries: [] },
    { entries: [entry, entry] },
    // Pending names are absent from the published entries, even if a sibling exists.
    { entries: [{ ...entry, hostname: 'other.example.test', target: { ...target, hostnames: [hostname] } }] },
  ]) assert.equal(render(config, { ...snapshot, ...change }), absent);
  for (const change of [{ tenantId: 'other' }, { scopeId: 'new' }, { verticalSlug: 'other' },
    { region: 'us' }, { primary: false }, { surface: 'admin' }]) {
    assert.equal(render(config, { ...snapshot, entries: [{ ...entry, target: { ...target, ...change } }] }), absent);
  }
  for (const name of ['*.example.test', 'control.region.example.test', 'other.example.test', 'x.test {\n}']) {
    assert.throws(() => render({ ...config, bindings: [{ ...binding, hostname: name }] }, snapshot));
  }
});

test('a failed read preserves sites only until expiry or a successful withdrawal', t => {
  const dir = mkdtempSync(join(tmpdir(), 'regional-directory-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fail = () => { throw new Error('timeout'); };
  const load = read => loadDirectory(config.regionId, dir, read);
  assert.equal(load(fail), undefined);
  const sites = render(config, load(() => snapshot));
  assert.ok(sites.includes(hostname));
  assert.equal(statSync(join(dir, '.regional-directory.json')).mode & 0o777, 0o600);
  const expiry = snapshot.startedAt + 45 * 60_000;
  assert.equal(render(config, load(fail), expiry - 1), sites);
  assert.equal(render(config, load(fail), expiry), render(config, null));
  assert.equal(render({ ...config, regionId: 'east' }, load(fail)), render(config, null));
  assert.equal(render(config, load(() => ({ ...snapshot, entries: [] }))), render(config, null));
  assert.equal(render(config, load(fail)), render(config, null));
});

const loopback = '127.0.0.1';
async function listen(server) {
  server.listen(0, loopback);
  await once(server, 'listening');
  return server.address().port;
}

async function freePort() {
  const server = createServer();
  const port = await listen(server);
  server.close();
  await once(server, 'close');
  return port;
}

test('Caddy routes one session across three nodes and withdraws only the managed site', async t => {
  const upstreams = [];
  const servers = [];
  for (const id of [1, 2, 3]) {
    const server = createServer(({ headers, url }, res) => {
      if (url === '/login') res.setHeader('Set-Cookie', 'session=demo; Secure; HttpOnly');
      else if (headers.cookie !== 'session=demo') res.statusCode = 401;
      res.end(JSON.stringify({ id, host: headers.host, spoof: headers['x-substrat-scope'] }));
    });
    upstreams.push(loopback + ':' + await listen(server));
    servers.push(server);
    t.after(() => { if (server.listening) server.close(); });
  }

  const fragment = render({ ...config, upstreams }, snapshot);
  const adapted = JSON.parse(execFileSync('caddy', ['adapt', '--adapter', 'caddyfile', '--config', '-'],
    { input: fragment }));
  assert.deepEqual(adapted.apps.tls.automation.policies, [{
    subjects: [hostname], issuers: [{ module: 'acme', ca: 'https://acme-v02.api.letsencrypt.org/directory' }],
  }]);

  const dir = mkdtempSync(join(tmpdir(), 'regional-caddy-'));
  const env = { ...process.env, HOME: dir, XDG_DATA_HOME: dir, XDG_CONFIG_HOME: dir };
  const port = await freePort();
  const admin = loopback + ':' + await freePort();
  const file = join(dir, 'Caddyfile');
  const sites = join(dir, 'regional-apps.caddy');
  writeFileSync(file, `{
	admin ${admin}
	default_bind 127.0.0.1
	local_certs
	skip_install_trust
	auto_https disable_redirects
	https_port ${port}
}
control.region.example.test {
	respond /internal/region-health 204
}
other.example.test {
	respond "other"
}
import regional-apps.caddy
`);
  const local = fragment.replace(/\ttls \{[\s\S]*?\n\t\}\n/, '');
  assert.ok(!local.includes('acme'));
  writeFileSync(sites, local);
  const child = spawn('caddy', ['run', '--config', file], { env, cwd: dir, stdio: ['ignore', 'ignore', 'pipe'] });
  let log = '';
  child.stderr.on('data', data => { log += data; });
  t.after(async () => {
    if (child.exitCode === null && child.kill()) await once(child, 'exit');
    rmSync(dir, { recursive: true, force: true });
  });

  function request(host, path, cookie = '') {
    return new Promise((resolve, reject) => {
      get({ host: loopback, port, path, servername: host, agent: false, ca: readFileSync(join(dir, 'caddy/pki/authorities/local/root.crt')),
        headers: { Host: host, Cookie: cookie, 'X-Substrat-Scope': 'spoof' } }, res => {
        let body = '';
        const cert = res.socket.getPeerCertificate();
        res.on('data', data => { body += data; });
        res.on('end', () => resolve({ status: res.statusCode, body, cert, headers: res.headers }));
      }).on('error', reject);
    });
  }
  let login;
  for (let i = 0; i < 80 && !login && child.exitCode === null; i++) {
    await wait(50);
    login = await request(hostname, '/login').catch(() => undefined);
  }
  assert.ok(login, log);
  assert.equal(login.cert.subjectaltname, 'DNS:' + hostname);
  const cookie = login.headers['set-cookie'][0].split(';')[0];
  const nodes = [];
  for (let i = 0; i < 3; i++) {
    const response = await request(hostname, '/me', cookie);
    assert.equal(response.status, 200);
    const data = JSON.parse(response.body);
    assert.deepEqual(data, { id: data.id, host: hostname });
    nodes.push(data.id);
  }
  assert.deepEqual(nodes.sort(), [1, 2, 3]);
  assert.equal((await request(hostname, '/me')).status, 401);
  assert.equal((await request(hostname, '/internal/configure')).status, 404);

  servers[0].close();
  await once(servers[0], 'close');
  const remaining = new Set();
  for (let i = 0; i < 6; i++) {
    const response = await request(hostname, '/me', cookie);
    assert.equal(response.status, 200);
    remaining.add(JSON.parse(response.body).id);
  }
  assert.deepEqual(remaining, new Set([2, 3]));

  writeFileSync(sites + '.next', 'partial');
  assert.throws(() => sync(dir, local + 'broken {', env), /validate/);
  assert.equal(readFileSync(sites, 'utf8'), local);
  // Simulate interruption after the rename but before Caddy saw the withdrawal.
  const withdrawn = render(config, { ...snapshot, entries: [] });
  writeFileSync(sites, withdrawn);
  assert.equal((await request(hostname, '/me', cookie)).status, 200);
  sync(dir, withdrawn, env);
  assert.equal((await request('control.region.example.test', '/internal/region-health')).status, 204);
  assert.equal((await request('other.example.test', '/')).body, 'other');
  const current = await (await fetch('http://' + admin + '/config/')).text();
  assert.ok(!current.includes(hostname));
  const removed = await request(hostname, '/me', cookie).catch(() => null);
  assert.ok(!removed || !removed.body.includes('"id"'));
});
