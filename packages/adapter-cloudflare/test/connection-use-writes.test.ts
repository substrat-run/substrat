import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { connectionId, platformActorId, scopeId, tenantId, type DomainEvent } from '@substrat-run/contracts';
import { CONNECTION_USE_STAMP_MS, ulid, webCryptoSecretBox, type FetchLike } from '@substrat-run/kernel';
import { putConnectorStateIn, recordConnectionUseIn, type ConnectionStore } from '../src/directory-tenant-connections.js';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * What a connector call and a sweep write in the directory, by the Durable Object's own rows-written
 * counter. The health line is written on change (the kernel's CONNECTION_USE_STAMP_MS): an OK the line
 * already says, stamped within the window, writes nothing; a first OK after an error, a new error and
 * an OK after the window write at once. Connector state is written only when the value differs.
 */
describe('a connection use and a connector state write are written on change', () => {
  beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

  const staff = platformActorId.parse(ulid());
  const directory = () => env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
  const provider: FetchLike = async () => new Response('{}', { status: 200 });

  const world = async () => {
    const host = new CloudflareScopeHost({
      scope: env.SCOPE,
      controlPlane: env.CONTROL_PLANE,
      secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
      fetch: provider,
    });
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    const id = connectionId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'docs' });
    await host.admin.activateScope(staff, t, s);
    await host.admin.createConnection(staff, { id, tenantId: t, vertical: 'docs', provider: 'scrive', label: 'scrive', secret: { apiToken: 'x' } });
    return { host, t, s, id };
  };

  /** Runs `body` against the directory's SQL, answering the rows written and the replication marks it made. */
  const counted = (body: (store: ConnectionStore, sql: SqlStorage) => void) =>
    runInDurableObject(directory(), (_instance, state) => {
      let rows = 0;
      let touches = 0;
      const sql = state.storage.sql;
      const store: ConnectionStore = {
        sql: { exec: (query: string, ...bindings: unknown[]) => { const c = sql.exec(query, ...bindings); rows += c.rowsWritten; return c; } } as unknown as SqlStorage,
        touched: () => { touches += 1; },
      };
      body(store, sql);
      return { rows, touches };
    });

  const at = (ms: number) => new Date(Date.parse('2026-12-01T10:00:00.000Z') + ms).toISOString();

  it('writes the health line once a window while it says OK, and at once on any change', async () => {
    const { id } = await world();
    const use = (error: string | null, ms: number) => counted((store) => { recordConnectionUseIn(store, id, error, at(ms)); });
    expect(await use(null, 0)).toEqual({ rows: 1, touches: 1 }); // first OK
    expect(await use(null, 1_000)).toEqual({ rows: 0, touches: 0 }); // the same OK, inside the window
    expect(await use(null, CONNECTION_USE_STAMP_MS - 1)).toEqual({ rows: 0, touches: 0 });
    expect(await use(null, CONNECTION_USE_STAMP_MS + 1)).toEqual({ rows: 1, touches: 1 }); // the window passed
    expect(await use('HTTP 500', CONNECTION_USE_STAMP_MS + 2)).toEqual({ rows: 1, touches: 1 }); // an error, at once
    expect(await use('HTTP 500', CONNECTION_USE_STAMP_MS + 3)).toEqual({ rows: 0, touches: 0 }); // the same error again
    expect(await use('HTTP 503', CONNECTION_USE_STAMP_MS + 4)).toEqual({ rows: 1, touches: 1 }); // a different error
    expect(await use(null, CONNECTION_USE_STAMP_MS + 5)).toEqual({ rows: 1, touches: 1 }); // first OK after an error
    // A held-back use still answers the row's identity (the call's data point is recorded from it), and
    // an id with no row still answers null: neither depends on whether the UPDATE wrote.
    const identity = await counted((store) => {
      const held = recordConnectionUseIn(store, id, null, at(CONNECTION_USE_STAMP_MS + 6));
      const gone = recordConnectionUseIn(store, ulid(), null, at(CONNECTION_USE_STAMP_MS + 6));
      if (held?.provider !== 'scrive' || gone !== null) throw new Error(`identity: ${JSON.stringify({ held, gone })}`);
    });
    expect(identity).toEqual({ rows: 0, touches: 0 });
    const line = await runInDurableObject(directory(), (_i, state) =>
      state.storage.sql.exec('SELECT status, last_ok_at, last_error FROM _substrat_connections WHERE id = ?', id).one());
    expect(line).toEqual({ status: 'active', last_ok_at: at(CONNECTION_USE_STAMP_MS + 5), last_error: null });
  });

  it('two provider requests inside the window write one health row where they wrote two', async () => {
    const { host, t, s } = await world();
    const before = await runInDurableObject(directory(), (_i, state) =>
      (state.storage.sql.exec(`SELECT COUNT(*) AS n FROM _substrat_connections WHERE last_ok_at IS NOT NULL`).one() as { n: number }).n);
    let rows = 0;
    await runInDurableObject(directory(), (_i, state) => {
      const sql = state.storage.sql;
      const exec = sql.exec.bind(sql);
      (sql as { exec: SqlStorage['exec'] }).exec = ((query: string, ...b: unknown[]) => {
        const c = exec(query, ...b);
        if (/UPDATE _substrat_connections\s+SET last_ok_at/.test(query)) rows += c.rowsWritten;
        return c;
      }) as SqlStorage['exec'];
    });
    try {
      await host.dispatchConnector(t, s, async (ctx) => {
        const conn = await ctx.connection('scrive');
        await conn.fetch('https://provider.invalid/a');
        await conn.fetch('https://provider.invalid/b');
      }, { id: ulid(), type: 'doc.send-requested', payload: {} } as unknown as DomainEvent);
    } finally {
      await runInDurableObject(directory(), (_i, state) => { delete (state.storage.sql as { exec?: unknown }).exec; });
    }
    expect(rows).toBe(1);
    const after = await runInDurableObject(directory(), (_i, state) =>
      (state.storage.sql.exec(`SELECT COUNT(*) AS n FROM _substrat_connections WHERE last_ok_at IS NOT NULL`).one() as { n: number }).n);
    expect(after).toBe(before + 1);
  });

  it('writes connector state only when the value differs', async () => {
    const { id } = await world();
    const put = (value: string, ms: number) => counted((store) => { putConnectorStateIn(store, id, 'cursor', value, at(ms)); });
    expect((await put('"a"', 0)).touches).toBe(1);
    expect(await put('"a"', 1)).toEqual({ rows: 0, touches: 0 }); // a sweep with nothing new
    expect(await put('"b"', 2)).toEqual({ rows: 1, touches: 1 });
    const value = await runInDurableObject(directory(), (_i, state) =>
      state.storage.sql.exec(`SELECT value FROM _substrat_connector_state WHERE connection_id = ? AND state_key = 'cursor'`, id).one());
    expect(value).toEqual({ value: '"b"' });
  });
});
