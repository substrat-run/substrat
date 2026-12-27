/**
 * A restore's owed erasures survive a real process stop between the load and its pass.
 *
 * The child process provisions a scope, seeds a person, exports the scope, erases the person, and
 * restores the copy from before. The moment the load's pass would start, it kills itself (SIGKILL: no
 * cleanup, no `close`), so the load is committed and the marks are written, and nothing is erased
 * again. A fresh host on the same directory then answers its first call with the person erased: the
 * marks are in the directory, not in the process.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, expect, it } from 'vitest';
import { platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid, UNSAFE_allowAllChecker } from '@substrat-run/kernel';
import { erasureMod } from '@substrat-run/contract-tests';
import { SqliteScopeHost } from '../src/index.js';

const DIST = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const MODULE = fileURLToPath(new URL('../../contract-tests/dist/erasure-module.js', import.meta.url));
const KERNEL = fileURLToPath(new URL('../../kernel/dist/index.js', import.meta.url));

const CHILD = `
const [dist, mod, kernel, dir, t, s, staff, alice, who] = process.argv.slice(1);
const { SqliteScopeHost } = await import(dist);
const { erasureMod } = await import(mod);
const { UNSAFE_allowAllChecker } = await import(kernel);
const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
host.registerModule(erasureMod);
await host.admin.createTenant(staff, { id: t, slug: 'restart-' + t.toLowerCase(), name: 'Restart' });
await host.admin.grantEntitlement(staff, t, 'erasure');
await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'erasure-vertical' });
await host.admin.activateScope(staff, t, s);
const scope = await host.getScope(alice, t, s);
await scope.invoke('erasure/put', { sql: 'INSERT INTO er_people (id, email, name) VALUES (?, ?, ?)', params: [who, 'p@example.test', 'Pat Person'] });
const before = await host.admin.exportScope(staff, t, s);
await host.admin.shredSubject(staff, t, s, who);
// The stop: the load has committed and the marks are written; the pass never runs in this process.
host.finishOwedErasures = () => process.kill(process.pid, 'SIGKILL');
await host.restoreScope(staff, t, s, before);
process.exit(3);
`;

const dir = mkdtempSync(join(tmpdir(), 'substrat-restore-restart-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it('a process killed between a restore and its erasures leaves them owed, and the next host finishes them first', async () => {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const staff = platformActorId.parse(ulid());
  const alice = principalId.parse(ulid());
  const who = ulid();

  const child = spawn(process.execPath, ['--input-type=module', '-e', CHILD, DIST, MODULE, KERNEL, dir, t, s, staff, alice, who], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
  // Polled, and bounded, as host-dir-ownership waits: a stuck child fails the case rather than hanging it.
  for (let i = 0; i < 1000 && child.exitCode === null && child.signalCode === null; i++) await new Promise((r) => setTimeout(r, 10));
  const how = { code: child.exitCode, signal: child.signalCode };
  // Killed where the pass would start, so not exited normally and not failed before it.
  expect({ ...how, stderr }).toEqual({ code: null, signal: 'SIGKILL', stderr: '' });

  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  try {
    host.registerModule(erasureMod);
    const scope = await host.getScope(alice, t, s);
    expect(await scope.invoke('erasure/read', { sql: 'SELECT email, name FROM er_people WHERE id = ?', params: [who] })).toEqual([
      { email: null, name: '' },
    ]);
    const owed = (host as unknown as { directory: { prepare(sql: string): { get(...a: unknown[]): unknown } } }).directory
      .prepare('SELECT count(*) AS n FROM private_owed_scope_erasures WHERE scope_id = ?')
      .get(s);
    expect(owed).toEqual({ n: 0 });
  } finally {
    await host.close();
  }
}, 15_000);
