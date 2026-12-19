import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, it, vi } from 'vitest';

vi.mock('@hono/node-server', () => ({ serve: vi.fn() }));

// Imports the whole server twice, which has taken 2.3–5.4 s on CI, past vitest's 5 s default.
it('retains the demo client when a restart supplies different administrator credentials', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'issuer-restart-'));
  vi.doMock('node:path', async (original) => ({
    ...await original<typeof import('node:path')>(),
    join: (...parts: string[]) => parts.at(-1) === '.data' ? dir : join(...parts),
  }));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubEnv('ADMIN_EMAIL', 'admin@acme.test');
  vi.stubEnv('ADMIN_PASSWORD', 'demo-test-password');
  try {
    await import('../src/server.js');
    const db = new Database(join(dir, 'auth.sqlite'), { readonly: true });
    try {
      const clients = () => db.prepare('SELECT client_id FROM oauth_client ORDER BY client_id').all();
      const before = clients();
      expect(before.length).toBeGreaterThan(1);
      vi.resetModules();
      vi.stubEnv('ADMIN_EMAIL', 'second@acme.test');
      vi.stubEnv('ADMIN_PASSWORD', 'different-password');
      await import('../src/server.js');
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('Demo client unchanged'));
      expect(clients()).toEqual(before);
    } finally {
      db.close();
    }
  } finally {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.doUnmock('node:path');
    rmSync(dir, { recursive: true, force: true });
  }
}, 15_000);
