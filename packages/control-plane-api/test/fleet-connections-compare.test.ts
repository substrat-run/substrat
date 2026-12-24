import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { connectionId, platformActorId, tenantId } from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { createControlPlaneApi, DEV_ACTOR_HEADER, tenantTokenAuth, UNSAFE_devPlatformActorAuth } from '../src/index.js';
import { FLEET_CONNECTIONS_COMPARE_DEFAULTS, fleetConnectionsComparer } from '../src/fleet-connections-compare.js';

/**
 * K-68 3f, B3: `DIRECTORY_CONNECTION_LIST=compare`. The copy answers the fleet's connection list; the lake's
 * list is read after the answer, off the request, bounded per isolate, and compared by counts.
 */
const actor = platformActorId.parse(ulid());
const staff = { [DEV_ACTOR_HEADER]: actor };
const acme = tenantId.parse(ulid());
const other = tenantId.parse(ulid());
const HOUR = 3_600_000;
let dir: string;
let host: SqliteScopeHost;
const ids: Record<'kept' | 'unsent' | 'moved', string> = { kept: '', unsent: '', moved: '' };

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cp-fleet-connections-compare-'));
  host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k1', new Uint8Array(32).fill(7)) });
  await host.admin.createTenant(actor, { id: acme, slug: 'acme', name: 'Acme' });
  await host.admin.createTenant(actor, { id: other, slug: 'other', name: 'Other' });
  for (const [key, tenant] of [['kept', acme], ['unsent', acme], ['moved', other]] as const) {
    ids[key] = connectionId.parse(ulid());
    await host.admin.createConnection(actor, {
      id: ids[key], tenantId: tenant, vertical: 'crm', provider: 'scrive', label: `${key} label`,
      externalAccountRef: `acct-${key}`, scopes: [], secret: { apiToken: 'x' },
    });
  }
});

afterAll(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A connection as its tenant object sends it to the lake, built from the copy's own row. */
const lakeVersion = async (id: string, over: Record<string, unknown> = {}) => {
  const [c] = (await host.admin.listConnections(actor, {})).filter((r) => r.id === id);
  const row = {
    id, tenant_id: c!.tenantId, vertical: c!.vertical, provider: c!.provider, status: c!.status, last_ok_at: null, last_error_at: null,
    expires_at: c!.expiresAt ?? null, created_at: c!.createdAt, revoked_at: null, owner_scope_id: null, ...over,
  };
  const at = Date.parse('2026-12-24T10:00:00.000Z');
  return { seq: null, dataset: 'connections', row_key: id, tenant_id: row.tenant_id, scope_id: null, at, kind: 'upsert', actor: null, captured_at: at, row };
};

describe('GET /connections/health under DIRECTORY_CONNECTION_LIST=compare (K-68 3f)', () => {
  it('answers from the copy at once and compares with the lake after the answer, once an interval, by counts', async () => {
    const stray = connectionId.parse(ulid());
    let answer: Record<string, unknown>[] | Error = [
      await lakeVersion(ids.kept),
      // The lake lists this one under acme, the copy under other: in `lake` mode it would show under another team.
      await lakeVersion(ids.moved, { tenant_id: acme }),
      { ...(await lakeVersion(ids.kept)), row_key: stray, row: { ...(await lakeVersion(ids.kept)).row, id: stray } },
    ];
    const asked: string[] = [];
    const lakeQuery = { query: async (q: string) => (asked.push(q), answer instanceof Error ? Promise.reject(answer) : answer) };
    let clock = Date.now() + HOUR; // the copy's rows are an hour old: past the feed's lag
    const lines: Record<string, unknown>[] = [];
    let wake: () => void = () => {};
    const comparer = fleetConnectionsComparer({ now: () => clock, timeoutMs: 1_000, intervalMs: 60_000, report: (l) => (lines.push(l), wake()) });
    const nextLine = () => new Promise<void>((r) => (wake = r));
    const api = (mode?: 'compare' | 'lake', withLake = true) => createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateTenantService: tenantTokenAuth('s', platformActorId.parse(ulid())),
      ...(withLake ? { lakeQuery } : {}), ...(mode ? { connectionListFrom: mode } : {}), fleetConnectionsCompare: comparer,
    });
    const read = async (path: string, mode?: 'compare' | 'lake', withLake = true) => {
      const res = await api(mode, withLake).request(path, { headers: staff });
      expect(res.status, await res.clone().text()).toBe(200);
      return (await res.json()) as { entries: { id: string; label: string | null }[]; consistency?: string };
    };

    // The copy answers, labels and all; the comparison comes after.
    const line = nextLine();
    const body = await read('/connections/health', 'compare');
    expect(body.consistency).toBeUndefined();
    expect(body.entries.map((e) => e.id).sort()).toEqual(Object.values(ids).sort());
    expect(body.entries.every((e) => e.label !== null)).toBe(true);
    await line;
    expect(lines).toEqual([{
      level: 'warn', event: 'fleet-connections.compare-differs', copy: 3, lake: 3, missingFromLake: 1, recent: 0, onlyInLake: 1,
      differs: { tenant: 1 }, tenants: [acme, other].sort(), asOf: '2026-12-24T10:00:00.000Z', skipped: 0,
    }]);
    expect(JSON.stringify(lines)).not.toMatch(new RegExp([...Object.values(ids), stray, 'label', 'acct-'].join('|')));

    // Inside the interval the lake is not asked again; nor with a tenant named, nor with the switch off.
    const asks = asked.length;
    await read('/connections/health', 'compare');
    await read(`/connections/health?tenantId=${acme}`, 'compare');
    await read('/connections/health');
    expect(asked).toHaveLength(asks);

    // Past it, a lake that fails is a line carrying the skipped offer, and the copy still answered.
    clock += 60_000;
    answer = new Error('lake down');
    const failed = nextLine();
    expect((await read('/connections/health', 'compare')).entries).toHaveLength(3);
    await failed;
    expect(lines[1]).toEqual({ level: 'warn', event: 'fleet-connections.compare-failed', error: 'lake down', skipped: 1 });

    // A level comparison, within one provider, is an info line; no lake bound is said once an interval.
    clock += 60_000;
    answer = await Promise.all(Object.values(ids).map((id) => lakeVersion(id)));
    const level = nextLine();
    await read('/connections/health?provider=scrive', 'compare');
    await level;
    expect(lines[2]).toMatchObject({ level: 'info', event: 'fleet-connections.compare-level', provider: 'scrive', copy: 3, lake: 3, missingFromLake: 0, onlyInLake: 0, differs: {} });
    clock += 60_000;
    const none = nextLine();
    await read('/connections/health', 'compare', false);
    await none;
    expect(lines[3]).toMatchObject({ event: 'fleet-connections.compare-unavailable' });

    // `lake` reads the lake on the request, dated, without labels.
    expect(await read('/connections/health', 'lake')).toMatchObject({ consistency: 'eventual', entries: expect.arrayContaining([expect.objectContaining({ label: null })]) });
  });

  it('gives a hung lake its timeout, runs one comparison at a time, and counts what it skipped', async () => {
    const lines: Record<string, unknown>[] = [];
    const comparer = fleetConnectionsComparer({ timeoutMs: 50, intervalMs: 0, report: (l) => lines.push(l) });
    const hung = () => new Promise<never>(() => {});
    const t0 = Date.now();
    const first = comparer.offer([], hung, {});
    expect(first).toBeInstanceOf(Promise);
    expect(comparer.offer([], hung, {})).toBeUndefined();
    await first;
    expect(Date.now() - t0).toBeLessThan(500);
    expect(lines).toEqual([{ level: 'warn', event: 'fleet-connections.compare-failed', error: 'the lake did not answer within 50 ms', skipped: 0 }]);
    await comparer.offer([], async () => ({ connections: [], asOf: null }), {});
    expect(lines[1]).toMatchObject({ event: 'fleet-connections.compare-level', skipped: 1 });
    expect(FLEET_CONNECTIONS_COMPARE_DEFAULTS).toEqual({ timeoutMs: 20_000, intervalMs: 60_000 });
  });
});
