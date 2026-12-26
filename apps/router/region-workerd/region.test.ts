/**
 * The region bundle on a real workerd (#4643): the router, the supervisor, Worker Loader and the directory
 * object, as one `workerd serve` instance over the config tools/local-env/capnp.mjs writes. No KV, no bucket,
 * no cluster. What it holds that the node suite (`test/celld.test.ts`, a fake loader) cannot: that the
 * directory is read from the object that owns it, so a publish and a rollback are seen by the very next
 * request; that a loaded app runs as a facet with its own SQLite; and that the region's secret reaches the
 * instance through its environment file and nowhere else.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, request as httpRequest } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { EncryptJWT, jwtDecrypt } from 'jose';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { fleetDirectoryKey, fleetHealthKey } from '@substrat-run/contracts';
// @ts-expect-error the generator is plain JS
import { writeCapnp } from '../../../tools/local-env/capnp.mjs';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const REGION = 'west';
const SECRET = crypto.randomUUID() + crypto.randomUUID();
const HOST = 'app.region.example.test';
const TENANT = '01JZ0000000000000000000001';
const SCOPE = '01JZ0000000000000000000002';

/** An app release: a facet with its own SQLite that says which release answered and how often it was asked. */
const appSource = (name: string) => `
import { DurableObject } from 'cloudflare:workers';
export class AppFacet extends DurableObject {
  async fetch(request) {
    const sql = this.ctx.storage.sql;
    sql.exec('create table if not exists hits (n integer)');
    sql.exec('insert into hits values (1)');
    const hits = sql.exec('select count(*) as c from hits').one().c;
    return Response.json({ release: ${JSON.stringify(name)}, hits, tenant: request.headers.get('x-substrat-tenant'), placement: request.headers.get('x-substrat-placement'), secret: Object.keys(this.env).includes('REGION_PLATFORM_SECRET') });
  }
}
export default { fetch: () => new Response('not an entry') };
`;

/** The platform's own binary, not the npm launcher in front of it: killing the launcher leaves the native process running. */
const workerdBin = () => {
  const pnpm = join(ROOT, 'node_modules/.pnpm');
  const platform = `${process.platform}-${process.arch}`;
  const found = readdirSync(pnpm).filter((d) => d.startsWith(`@cloudflare+workerd-${platform}@`)).sort().reverse()
    .map((d) => join(pnpm, d, `node_modules/@cloudflare/workerd-${platform}/bin/workerd`)).find((f) => existsSync(f));
  if (!found) throw new Error(`no workerd binary for ${platform} under node_modules/.pnpm`);
  return found;
};

const freePort = () => new Promise<number>((ok) => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address() as { port: number };
    server.close(() => ok(port));
  });
});

let dir = '';
let child: ChildProcess;
let port = 0;
let log = '';

const call = (path: string, init: { method?: string; host?: string; body?: string } = {}) =>
  new Promise<{ status: number; text: string; headers: Record<string, string | string[] | undefined> }>((ok, fail) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method: init.method ?? 'GET', headers: {
      host: init.host ?? HOST, ...(init.body ? { 'content-length': String(Buffer.byteLength(init.body)) } : {}) } }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => ok({ status: res.statusCode!, text, headers: res.headers }));
    });
    req.on('error', fail);
    req.end(init.body);
  });

const target = (ref: string) => ({ tenantId: TENANT, scopeId: SCOPE, verticalSlug: 'todo', deploymentRef: ref, region: null, surface: 'app', primary: true });
const publish = async (startedAt: number, release: string | null) => {
  const directory = { regionId: REGION, startedAt, entries: release ? [{ hostname: HOST, target: target('stable'), release }] : [] };
  const body = await new EncryptJWT({ directory }).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .setAudience(REGION).setIssuedAt().setExpirationTime('90s').encrypt(await fleetDirectoryKey(REGION, SECRET));
  return call('/internal/region-directory', { method: 'PUT', body, host: 'control.example.test' });
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'region-workerd-'));
  const releases = Object.fromEntries(['r1', 'r2'].map((r) => [JSON.stringify(['todo', r]), appSource(r)]));
  const bundle = (await build({
    entryPoints: [resolve(ROOT, 'apps/router/src/region.ts')], bundle: true, minify: true, format: 'esm', platform: 'neutral',
    target: 'es2022', conditions: ['workerd', 'worker', 'browser'], mainFields: ['module', 'main'],
    external: ['cloudflare:*', 'node:*'], define: { __REGION_RELEASES__: JSON.stringify(releases) }, write: false, logLevel: 'silent',
  })).outputFiles[0]!.contents;
  const config = await writeCapnp(
    {
      compatibility_date: '2026-01-01',
      vars: { REGION_ID: REGION, RATE_LIMITS: JSON.stringify({ credential: { limit: 1200, period: 60 }, ip: { limit: 6000, period: 60 } }) },
      durable_objects: { bindings: [
        { name: 'APPS', class_name: 'AppSupervisor' }, { name: 'DIRECTORY', class_name: 'DirectoryPublisher' }, { name: 'RATE_LIMIT_DO', class_name: 'RateLimitDO' },
      ] },
      worker_loaders: [{ binding: 'LOADER' }],
      migrations: [{ new_sqlite_classes: ['AppSupervisor', 'DirectoryPublisher', 'RateLimitDO'] }],
    },
    join(dir, 'config'),
    { workerJs: bundle, secrets: ['REGION_PLATFORM_SECRET'] },
  );
  // The secret reaches the instance through a file only its service user can read, never through the command line.
  const envFile = join(dir, 'region.env');
  writeFileSync(envFile, `REGION_PLATFORM_SECRET=${SECRET}\n`, { mode: 0o600 });
  mkdirSync(join(dir, 'do'));
  port = await freePort();
  child = spawn(workerdBin(), ['serve', '--experimental', '-d', `do-storage=${join(dir, 'do')}`, '-s', `http=127.0.0.1:${port}`, '--env-file', envFile, config, 'config'], { stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise<void>((ok, fail) => {
    const timer = setTimeout(() => fail(new Error(`workerd did not start: ${log}`)), 30_000);
    for (const stream of [child.stdout!, child.stderr!]) stream.on('data', (d) => { log += d; if (log.includes('Listening')) { clearTimeout(timer); ok(); } });
    child.once('exit', (code) => fail(new Error(`workerd exited ${code}: ${log}`)));
  });
}, 60_000);

afterAll(async () => {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((r) => child.once('exit', r));
  }
  if (dir) rmSync(dir, { recursive: true, force: true });
});

it('serves nothing before a directory is published, then the published release as a facet with its own SQLite', async () => {
  expect((await call('/')).status).toBe(404);
  const started = Date.now() - 1000;
  expect((await publish(started, 'r1')).status).toBe(204);
  expect((await publish(started, 'r1')).status).toBe(409); // the same snapshot again is superseded
  const first = await call('/');
  expect(first.status, first.text).toBe(200);
  expect(JSON.parse(first.text)).toMatchObject({ release: 'r1', hits: 1, secret: false });
  expect(JSON.parse(first.text)).toMatchObject({ tenant: TENANT, placement: null }); // the router's assertion arrives, the supervisor's hand-off header does not
  expect(JSON.parse((await call('/')).text)).toMatchObject({ release: 'r1', hits: 2 }); // the facet's database kept the first row
});

it('a publish, a rollback and a withdrawal are seen by the very next request', async () => {
  const at = Date.now() - 500;
  expect((await publish(at, 'r2')).status).toBe(204);
  expect(JSON.parse((await call('/')).text)).toMatchObject({ release: 'r2' });
  expect((await publish(at + 1, 'r1')).status).toBe(204); // a rollback, by a newer snapshot naming the older release
  expect(JSON.parse((await call('/')).text)).toMatchObject({ release: 'r1' });
  expect((await publish(at + 2, null)).status).toBe(204);
  expect((await call('/')).status).toBe(404);
});

it('a directory naming a release this bundle does not hold is refused with a wait, and the held release serves again once it is named', async () => {
  const at = Date.now() - 100;
  expect((await publish(at, 'r1')).status).toBe(204);
  expect(JSON.parse((await call('/')).text)).toMatchObject({ release: 'r1' });
  expect((await publish(at + 1, 'not-in-this-bundle')).status).toBe(204);
  const refused = await call('/');
  expect(refused.status).toBe(503);
  expect(refused.headers['retry-after']).toBe('5');
  expect((await publish(at + 2, 'r1')).status).toBe(204);
  expect(JSON.parse((await call('/')).text)).toMatchObject({ release: 'r1' });
});

it('answers a fresh health probe from the owner of the directory', async () => {
  const key = await fleetHealthKey(REGION, SECRET);
  const probe = await new EncryptJWT({}).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' }).setAudience(REGION).setSubject('probe')
    .setJti('n1').setIssuedAt().setExpirationTime('30s').encrypt(key);
  const answer = await call('/internal/region-health', { method: 'POST', body: probe, host: 'control.example.test' });
  expect(answer.status).toBe(200);
  const { payload } = await jwtDecrypt(answer.text, key, { audience: REGION, subject: 'health' });
  expect(payload.state).toBe('ready');
});

it('keeps the secret out of the command line, the config file, the log and the app, and the file private', () => {
  const argv = spawnSyncArgs(child.pid!);
  expect(argv).not.toContain(SECRET);
  expect(readFileSync(join(dir, 'config/config.capnp'), 'utf8')).not.toContain(SECRET);
  expect(log).not.toContain(SECRET);
  expect(statSync(join(dir, 'region.env')).mode & 0o077).toBe(0);
});

function spawnSyncArgs(pid: number): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return (require('node:child_process') as typeof import('node:child_process')).spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).stdout;
}
