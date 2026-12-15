import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { scopeId, type ScopeDumpTable, type ScopeId } from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * The pre-promote snapshot (`snapshotScopeLocal`, behind a vertical's `/internal/snapshot`) pages
 * its copy with #2450's verbs. It used to read the whole dump out of the source in one call and load
 * it into the fork in another, so a scope larger than an object's memory failed the promote that
 * asked for it. Every call the host makes to a scope object is recorded here: no call may carry the
 * whole dump, and the fork must still equal its source.
 */
const secretBox = webCryptoSecretBox('test-key', new Uint8Array(32).fill(7));

const ROWS = 40;
const notes: ScopeDumpTable = {
  name: 'sp_notes',
  ddl: 'CREATE TABLE sp_notes (id TEXT, body TEXT)',
  columns: ['id', 'body'],
  rows: Array.from({ length: ROWS }, (_, i) => [`n${i}`, `body ${i} `.repeat(10)]),
};

type Call = { method: string; args: unknown[] };
type TestStub = { testSql(query: string, ...bindings: unknown[]): Promise<Record<string, unknown>[]> };

/**
 * `ns`, with every call to one of its objects recorded in `calls`, and `after` run once each call
 * has answered. Each method is called on the stub itself, never detached or bound (workerd).
 */
const recorded = (
  ns: DurableObjectNamespace,
  calls: Call[],
  after: (call: Call, answer: unknown) => Promise<void> = async () => undefined,
): DurableObjectNamespace =>
  ({
    idFromName: (name: string) => ns.idFromName(name),
    idFromString: (id: string) => ns.idFromString(id),
    get: (id: DurableObjectId) => {
      const stub = ns.get(id) as unknown as Record<string | symbol, (...a: unknown[]) => Promise<unknown>>;
      return new Proxy(stub, {
        get(s, method) {
          if (typeof method !== 'string' || method === 'then') return Reflect.get(s, method, s);
          return async (...args: unknown[]) => {
            const call = { method, args };
            calls.push(call);
            const answer = await s[method]!(...args);
            await after(call, answer);
            return answer;
          };
        },
      });
    },
  }) as unknown as DurableObjectNamespace;

describe('a pre-promote snapshot is paged, never one whole dump (#2450)', () => {
  let seeding: CloudflareScopeHost;
  beforeAll(async () => {
    await warmControlPlane(env.PC_CONTROL_PLANE);
    seeding = new CloudflareScopeHost({ scope: env.PC_V1_SCOPE, controlPlane: env.PC_CONTROL_PLANE, secretBox });
  });

  const sql = (sid: ScopeId, query: string, ...bindings: unknown[]) =>
    (env.PC_V1_SCOPE.get(env.PC_V1_SCOPE.idFromName(sid)) as unknown as TestStub).testSql(query, ...bindings);
  const seed = async (): Promise<ScopeId> => {
    const sid = scopeId.parse(ulid());
    await seeding.restoreScopeLocal(sid, [notes], { sourceScopeId: sid });
    return sid;
  };
  const rowsOf = async (sid: ScopeId) =>
    ((await seeding.exportScopeLocal(sid)).find((t) => t.name === 'sp_notes')?.rows ?? []).map((r) => JSON.stringify(r)).sort();
  const hostOver = (calls: Call[], after?: (call: Call, answer: unknown) => Promise<void>) =>
    new CloudflareScopeHost({ scope: recorded(env.PC_V1_SCOPE, calls, after), controlPlane: env.PC_CONTROL_PLANE, secretBox });

  it('copies the source a page at a time, and no call carries the whole dump', async () => {
    const source = await seed();
    const fork = scopeId.parse(ulid());
    const calls: Call[] = [];
    const out = await hostOver(calls).snapshotScopeLocal(source, fork, undefined, { maxBytes: 600 });

    expect(calls.map((c) => c.method)).not.toContain('exportDump');
    expect(calls.map((c) => c.method)).not.toContain('importDump');
    const staged = calls
      .filter((c) => c.method === 'stageDumpPage')
      .map((c) => (c.args[2] as { name: string; rows: unknown[] }[]).find((t) => t.name === 'sp_notes')?.rows.length ?? 0);
    expect(out.pages).toBe(staged.length);
    expect(staged.length).toBeGreaterThan(2);
    expect(Math.max(...staged)).toBeLessThan(ROWS);
    expect(staged.reduce((a, b) => a + b, 0)).toBe(ROWS);
    expect(calls.filter((c) => c.method === 'commitStagedDumpChecked')).toHaveLength(1);
    expect(await rowsOf(fork)).toEqual(await rowsOf(source));
  });

  it('carries a write the source took between its pages, and leaves no capture or stage behind', async () => {
    const source = await seed();
    const fork = scopeId.parse(ulid());
    let wrote = false;
    const calls: Call[] = [];
    const host = hostOver(calls, async (call) => {
      // Once the first page is read: a row already paged changes, and one is added.
      if (call.method === 'exportDumpPage' && call.args[0] === null && !wrote) {
        wrote = true;
        await sql(source, `UPDATE sp_notes SET body = 'changed' WHERE id = 'n0'`);
        await sql(source, `INSERT INTO sp_notes (id, body) VALUES ('n-late', 'late')`);
      }
    });
    await host.snapshotScopeLocal(source, fork, undefined, { maxBytes: 600 });

    expect(wrote).toBe(true);
    // Caught up in one attempt, not read again at a quiet moment: one first page, changes staged.
    expect(calls.filter((c) => c.method === 'exportDumpPage' && c.args[0] === null)).toHaveLength(1);
    expect(calls.filter((c) => c.method === 'stageDumpChanges').length).toBeGreaterThan(0);
    const copied = await rowsOf(fork);
    expect(copied).toEqual(await rowsOf(source));
    expect(copied).toContain(JSON.stringify(['n0', 'changed']));
    expect(copied).toContain(JSON.stringify(['n-late', 'late']));
    const left = async (sid: ScopeId) =>
      (await sql(sid, `SELECT name FROM sqlite_master WHERE name GLOB '_substrat_capture*' OR name GLOB '_substrat_stage*'`)).map((r) => r.name);
    expect(await left(source)).toEqual([]);
    expect(await left(fork)).toEqual([]);
  });
});
