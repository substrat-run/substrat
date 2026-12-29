import { createExecutionContext, env, runInDurableObject, waitOnExecutionContext } from 'cloudflare:test';
import { generateScopeStoreKeyPair } from '@substrat-run/contracts/scope-store-envelope';
import {
  importWireSigningKey,
  signWireEnvelope,
  WIRE_AUDIENCE_VAR,
  WIRE_ENVELOPE_HEADER,
  WIRE_PLATFORM_KEYS_VAR,
  WIRE_ROUTER_KEYS_VAR,
  WIRE_SIGNATURE_HEADER,
  WIRE_STATE_VAR,
  type WireSigningKey,
} from '@substrat-run/contracts/wire-signing';
import { ulid, WIRE_NONCE_CAP, WIRE_NONCE_LEDGER } from '@substrat-run/kernel';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import entry from '../../.workerd-uploaded/substrat-platform-entry.js';
import type { AuthServerDO } from '../../src/auth-do.js';

/**
 * K-58: the issuer accepts a signed platform call that changes state, and accepts it once. Run through the
 * platform's own entry in front of the real worker, given the settings an upload gives a deployment.
 */
const AUD = 'acme-auth-server';
const TENANT = ulid();
let key: WireSigningKey;
let lists: Record<string, string>;
beforeAll(async () => {
  const [router, platform] = await Promise.all([generateScopeStoreKeyPair(), generateScopeStoreKeyPair()]);
  key = await importWireSigningKey(platform.privateKey);
  lists = { [WIRE_ROUTER_KEYS_VAR]: router.publicKey, [WIRE_PLATFORM_KEYS_VAR]: platform.publicKey, [WIRE_AUDIENCE_VAR]: AUD };
});
afterEach(() => vi.restoreAllMocks());

const SHARED = { 'x-substrat-platform': env.PLATFORM_SECRET };
const issuerOf = (scope: string) => env.AUTH.get(env.AUTH.idFromName(scope)) as DurableObjectStub<AuthServerDO>;

/** One platform call's headers, signed as the control plane signs it. */
async function signed(method: string, target: string, body: string, scope: string): Promise<Record<string, string>> {
  const issued = await signWireEnvelope(key, {
    iss: 'platform', kind: 'call', aud: AUD, tenantId: TENANT, scopeId: scope, actor: 'platform', method, target, body,
  });
  return { [WIRE_ENVELOPE_HEADER]: issued.header, [WIRE_SIGNATURE_HEADER]: issued.signature };
}

async function send(state: 'dual' | 'signed-only', method: string, target: string, body: string, headers: Record<string, string>): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await entry.fetch(
    new Request(`https://auth-server.test${target}`, {
      method, headers: { 'content-type': 'application/json', ...headers }, ...(method === 'GET' ? {} : { body }),
    }),
    { ...env, ...lists, [WIRE_STATE_VAR]: state },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

const call = async (state: 'dual' | 'signed-only', path: string, body: object, scope: string) => {
  const text = JSON.stringify(body);
  return send(state, 'POST', path, text, await signed('POST', path, text, scope));
};
const install = (scope: string) => ({ tenantId: TENANT, scopeId: scope, owner: ulid(), slug: 'acme-auth', name: 'Acme Auth' });

/** The entry's own count of each judged call: what the platform reads before it moves a deployment. */
function wireLines() {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  return () =>
    log.mock.calls
      .map(([line]) => (typeof line === 'string' && line.includes('"substrat":"wire"') ? (JSON.parse(line) as { outcome: string; fault: string | null }) : null))
      .filter((line) => line !== null)
      .map(({ outcome, fault }) => ({ outcome, fault }));
}

describe('a signed platform call to the issuer (K-58)', () => {
  it('signed only: an install is provisioned, configured and wiped with no shared credential', async () => {
    const lines = wireLines();
    const scope = ulid();
    expect((await call('signed-only', '/internal/provision', install(scope), scope)).status).toBe(201);
    const config = { scopeId: scope, entries: [{ key: 'ALLOW_SIGNUP', value: 'true' }] };
    expect((await call('signed-only', '/internal/configure', config, scope)).status).toBe(200);
    expect((await call('signed-only', '/internal/delete-scope', { scopeId: scope }, scope)).status).toBe(200);
    // The wipe took the store with it: a later claim makes it again.
    expect(await issuerOf(scope).claimWireNonce('A'.repeat(22), Math.floor(Date.now() / 1000) + 60)).toBe(true);
    expect(lines()).toEqual(Array.from({ length: 3 }, () => ({ outcome: 'signed-accepted', fault: null })));
  });

  it('dual: accepts the signature or the shared credential, and one envelope once', async () => {
    const lines = wireLines();
    const scope = ulid();
    const body = JSON.stringify(install(scope));
    const envelope = await signed('POST', '/internal/provision', body, scope);
    const sent = (headers: Record<string, string>) => send('dual', 'POST', '/internal/provision', body, headers);

    expect((await sent(envelope)).status, 'the signature alone').toBe(201);
    expect((await sent(envelope)).status, 'the same envelope again').toBe(403);
    expect((await sent({ ...envelope, ...SHARED })).status, 'a spent envelope beside the shared credential').toBe(201);
    expect((await sent(SHARED)).status, 'the shared credential alone').toBe(201);
    expect((await sent({})).status, 'neither').toBe(403);
    expect(lines().map((l) => l.outcome)).toEqual(['signed-accepted', 'refused', 'legacy-accepted', 'legacy-accepted', 'refused']);
  });

  it('keeps the nonces out of an export, and marks them the platform’s own in the table list', async () => {
    wireLines();
    const scope = ulid();
    expect((await call('dual', '/internal/provision', install(scope), scope)).status).toBe(201);
    const read = async (path: string) => {
      const res = await send('dual', 'GET', `${path}?scopeId=${scope}`, '', SHARED);
      return (await res.json()) as { name: string; system?: boolean; rowCount?: number }[];
    };
    const nonces = (tables: { name: string }[]) => tables.filter((t) => t.name.startsWith('_substrat_wire_'));
    expect(nonces(await read('/internal/tables'))).toEqual([{ name: WIRE_NONCE_LEDGER, rowCount: 1, system: true }]);
    const dump = await read('/internal/export');
    expect(dump.map((t) => t.name)).toContain('config');
    expect(nonces(dump)).toEqual([]);
  });

  it('refuses a claim once the store is full, and a held nonce is still a replay then', async () => {
    const scope = ulid();
    let issuer = issuerOf(scope);
    const nonce = 'A'.repeat(22);
    const until = Math.floor(Date.now() / 1000) + 60;
    expect(await issuer.claimWireNonce(nonce, until)).toBe(true);
    // Every row live, planted in one batch; the object is restarted so it counts them.
    await runInDurableObject(issuer, (_i, state) => {
      state.storage.sql.exec(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
         INSERT INTO ${WIRE_NONCE_LEDGER} (until_s, nonce) SELECT ?, printf('%021dA', i) FROM n`,
        WIRE_NONCE_CAP - 1,
        until,
      );
    });
    // Restarted in a step of its own, after the planted rows committed.
    await runInDurableObject(issuer, (_i, state) => state.abort('evicted for the nonce store')).catch(() => undefined);
    // A stub that saw the abort stays broken: a new one reaches the restarted object.
    issuer = issuerOf(scope);
    await expect(() => issuer.claimWireNonce(`${'B'.repeat(21)}A`, until)).rejects.toThrow(/wire nonce store/);
    expect(await issuer.claimWireNonce(nonce, until)).toBe(false);
  });

  it('carries a store from before the ledger into it on the first claim, with no gap, and leaves it in place (#5385)', async () => {
    const issuer = issuerOf(ulid());
    const until = Math.floor(Date.now() / 1000) + 60;
    const old = `${'C'.repeat(21)}A`;
    await runInDurableObject(issuer, (_i, state) => {
      const sql = state.storage.sql;
      sql.exec(`CREATE TABLE _substrat_wire_nonces (nonce TEXT PRIMARY KEY, until_s INTEGER NOT NULL) WITHOUT ROWID`);
      sql.exec(`CREATE INDEX _substrat_wire_nonces_until ON _substrat_wire_nonces (until_s)`);
      sql.exec(`CREATE TABLE _substrat_wire_nonce_count (slot TEXT PRIMARY KEY, live INTEGER NOT NULL) WITHOUT ROWID`);
      sql.exec(`INSERT INTO _substrat_wire_nonces VALUES (?, ?)`, old, until);
      sql.exec(`INSERT INTO _substrat_wire_nonce_count VALUES ('live', 1)`);
    });
    expect(await issuer.claimWireNonce(old, until)).toBe(false);
    expect(await issuer.claimWireNonce(`${'D'.repeat(21)}A`, until)).toBe(true);
    const tables = await runInDurableObject(issuer, (_i, state) =>
      state.storage.sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '_substrat_wire_%' ESCAPE '\\'`).toArray().map((r) => r['name']),
    );
    expect(tables.sort()).toEqual(['_substrat_wire_nonce_count', WIRE_NONCE_LEDGER, '_substrat_wire_nonces']);
  });

  /** The budget (#5385): one claim writes one row, to the ledger, counted by the cursor's `rowsWritten`. */
  it('budget: one claim writes one row, to the ledger, and a replay writes none', async () => {
    const issuer = issuerOf(ulid());
    const until = Math.floor(Date.now() / 1000) + 60;
    expect(await issuer.claimWireNonce(`${'E'.repeat(21)}A`, until)).toBe(true);
    const perClaim = await runInDurableObject(issuer, async (instance, state) => {
      const sql = state.storage.sql;
      const exec = sql.exec.bind(sql);
      const claimOnce = async (n: string) => {
        const cursors: { table: string; cursor: { rowsWritten: number } }[] = [];
        sql.exec = ((query: string, ...bindings: unknown[]) => {
          const cursor = exec(query, ...bindings);
          cursors.push({ table: /^\s*(?:INSERT\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM|REPLACE\s+INTO)\s+(\w+)/i.exec(query)?.[1] ?? query.trim().slice(0, 40), cursor });
          return cursor;
        }) as typeof sql.exec;
        try {
          await instance.claimWireNonce(n, until);
        } finally {
          sql.exec = exec;
        }
        const written: Record<string, number> = {};
        for (const { table, cursor } of cursors) if (cursor.rowsWritten > 0) written[table] = (written[table] ?? 0) + cursor.rowsWritten;
        return written;
      };
      const n = `${'F'.repeat(21)}A`;
      return [await claimOnce(n), await claimOnce(n)];
    });
    expect(perClaim).toEqual([{ [WIRE_NONCE_LEDGER]: 1 }, {}]);
  });
});
