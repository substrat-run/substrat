import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { connectionId, platformActorId, tenantId } from '@substrat-run/contracts';
import { CONNECTION_USE_WINDOW, manualClock, ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { SqliteScopeHost } from '../src/index.js';

/**
 * #5412 on the node host: the health line's window judged against the host's clock, so its end is
 * held as well as its hold (the contract suite holds the hold on both hosts; the Durable-Object host's
 * end is held in adapter-cloudflare's connection-use-writes test), and connector state written only
 * when its value differs, plain and fenced.
 */
describe('the node host writes a connection on change (#5412)', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  const world = async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-writes-on-change-'));
    const clock = manualClock('2026-12-01T10:00:00.000Z');
    const host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(5)), clock: clock.read });
    const staff = platformActorId.parse(ulid());
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    const id = connectionId.parse(ulid());
    await host.admin.createConnection(staff, { id, tenantId: t, vertical: 'docs', provider: 'scrive', label: 'scrive', secret: { apiToken: 'x' } });
    const line = async () => (await host.admin.listConnections(staff, { tenantId: t }))[0]!;
    /** The stored row of a connector state key, read past the host (`updated_at` is on no read). */
    const stored = (key: string) => {
      const db = new Database(join(dir!, '_directory.sqlite'), { readonly: true });
      try {
        return db.prepare('SELECT value, updated_at FROM _substrat_connector_state WHERE connection_id = ? AND state_key = ?').get(id, key) as
          | { value: string; updated_at: string }
          | undefined;
      } finally {
        db.close();
      }
    };
    return { host, clock, id, line, stored };
  };

  it('stamps an OK again once the window is past, and the same error again once it is past', async () => {
    const { host, clock, id, line } = await world();
    await host.admin.recordConnectionUse(id, { ok: true });
    const first = (await line()).lastOkAt;
    clock.advance(CONNECTION_USE_WINDOW.ms - 1);
    await host.admin.recordConnectionUse(id, { ok: true });
    expect((await line()).lastOkAt).toBe(first);
    clock.advance(2);
    await host.admin.recordConnectionUse(id, { ok: true });
    expect((await line()).lastOkAt).toBe(clock.read());

    await host.admin.recordConnectionUse(id, { ok: false, error: 'HTTP 503 from scrive' });
    const failed = (await line()).lastErrorAt;
    clock.advance(CONNECTION_USE_WINDOW.ms - 1);
    await host.admin.recordConnectionUse(id, { ok: false, error: 'HTTP 503 from scrive' });
    expect((await line()).lastErrorAt).toBe(failed);
    clock.advance(2);
    await host.admin.recordConnectionUse(id, { ok: false, error: 'HTTP 503 from scrive' });
    expect((await line()).lastErrorAt).toBe(clock.read());
  });

  it('leaves connector state untouched when a put, plain or fenced, holds the value it already has', async () => {
    const { host, id, stored } = await world();
    const later = (at: string) => { while (new Date().toISOString() <= at) { /* past the stored millisecond */ } };
    await host.admin.putConnectorState(id, 'cursor', 'a');
    const first = stored('cursor')!;
    later(first.updated_at);
    await host.admin.putConnectorState(id, 'cursor', 'a');
    expect(stored('cursor')).toEqual(first);
    await host.admin.putConnectorStateFenced(id, { key: 'lease', expected: undefined }, [{ key: 'cursor', value: 'a' }]);
    expect(stored('cursor')).toEqual(first);
    await host.admin.putConnectorState(id, 'cursor', 'b');
    expect(stored('cursor')).toMatchObject({ value: '"b"' });
    expect(stored('cursor')!.updated_at > first.updated_at).toBe(true);
  });
});
