import { describe, expect, it } from 'vitest';
import {
  errorCodeOf,
  platformActorId,
  type Connection,
  type ScopeId,
  type SourceProcessAnswer,
  type SourceProcessRequest,
  type SourceReadRedeemed,
  type SourceReadSettleBody,
  type TenantId,
} from '@substrat-run/contracts';
import { relaySourceItemProcess, type SourceItemProcessRelayOptions, type SourceProcessPrepared } from '../src/index.js';
import type { ScopeHost } from '@substrat-run/kernel';

/**
 * #4315 (§4.11): the `process` relay. The connector reads an item for the app's server and answers what
 * to land; the platform judges the item it read inside the binding's folder before it lands anything,
 * and lands through the binding's operation as the connection. The host is a fake of the directory reads
 * and the connector scope; the deployment's redeem and settle and the connector's call are injected.
 */
const TENANT = '01JZ0000000000000000TEN001' as TenantId;
const SCOPE = '01JZ0000000000000000SCP001' as ScopeId;
const actor = platformActorId.parse('01JZ0000000000000000ACT001');
const ITEM = 'reports/report.pdf';
const PROOF = 'sbsr_' + 'A'.repeat(43);
const resolved = { itemId: ITEM, path: 'team/reports/report.pdf', size: 2048, contentType: null, etag: null };
const landing = { itemId: ITEM, text: 'quarterly figures' };

function world(
  over: {
    redeemed?: Partial<SourceReadRedeemed>;
    answer?: SourceProcessAnswer | 'failed';
    tasks?: string[];
    landFails?: boolean;
    capped?: boolean;
    conn?: Partial<Connection>;
  } = {},
) {
  const settled: SourceReadSettleBody[] = [];
  const runs: SourceProcessRequest[] = [];
  const landed: { connectionId: string; scopeId: string; operation: string; input: unknown }[] = [];
  const host = {
    admin: {
      getScopeRecord: async () => ({ id: SCOPE, tenantId: TENANT, vertical: 'files', status: 'active', kind: 'install', forkedFrom: null }),
      connectionReach: async () => 'none',
      listConnections: async () => [{ id: 'conn-1', tenantId: TENANT, vertical: 'files', provider: 'acme.files', status: 'active', ownerScopeId: null, externalAccountRef: null, ...over.conn }],
    },
    getConnectorScope: async (connectionId: string, scopeId: string) => ({
      invoke: async (operation: string, input: unknown) => {
        if (over.landFails) throw new Error(`could not land ${ITEM}`);
        landed.push({ connectionId, scopeId, operation, input });
      },
    }),
  } as unknown as ScopeHost;
  const prepared: SourceProcessPrepared = {
    ok: true,
    binding: {
      scopeId: SCOPE,
      operation: 'files/land',
      permission: 'files:land',
      options: { fileSourceRoot: { bucket: 'archive', prefix: 'team' } },
      declared: {},
      boundAt: '2026-12-01T00:00:00.000Z',
    } as never,
    process: { tasks: over.tasks ?? ['extract-text'] },
    run: async (request) => {
      runs.push(request);
      const answer = over.answer ?? { ok: true, resolved, land: [landing] };
      return answer === 'failed' ? { ok: false } : { ok: true, answer };
    },
  };
  const options: SourceItemProcessRelayOptions = {
    proven: true,
    redeem: async () => ({ readId: 'R1', mintedBy: 'P1', entity: { entityType: 'file', entityId: 'f1' }, audience: 'process', inline: false, ...over.redeemed }),
    settle: async (_, body) => void settled.push(body),
    processor: async () => prepared,
    ...(over.capped !== undefined ? { installCap: { hasRoom: async () => !over.capped, count: async () => {} } } : {}),
  };
  const run = (task = 'extract-text') =>
    relaySourceItemProcess(host, actor, { tenantId: TENANT, scopeId: SCOPE, proof: PROOF, connectionId: 'conn-1', itemId: ITEM, task }, options);
  return { run, settled, runs, landed };
}

const reasonOf = async (p: Promise<unknown>) => {
  const e = await p.then(() => undefined, (err: unknown) => err);
  expect(e).toBeDefined();
  return (e as { extensions?: { reason?: string } }).extensions?.reason;
};

describe('relaySourceItemProcess (#4315, §4.11)', () => {
  it('asks the connector for the task, lands its answer as the connection through the binding, and settles the row issued', async () => {
    const w = world();
    expect(await w.run()).toEqual({ landed: 1 });
    expect(w.runs).toEqual([{ itemId: ITEM, task: 'extract-text' }]);
    expect(w.landed).toEqual([{ connectionId: 'conn-1', scopeId: SCOPE, operation: 'files/land', input: landing }]);
    expect(w.settled).toEqual([{ scopeId: SCOPE, readId: 'R1', outcome: 'issued', size: 2048 }]);
  });

  it('runs the task through a connection in error, whose last use failed', async () => {
    const w = world({ conn: { status: 'error' } });
    expect(await w.run()).toEqual({ landed: 1 });
    expect(w.runs).toHaveLength(1);
  });

  it('lands nothing when the item the connector read lies outside the folder, and answers it as gone', async () => {
    const w = world({ answer: { ok: true, resolved: { ...resolved, path: 'other/report.pdf' }, land: [landing] } });
    expect(await reasonOf(w.run())).toBe('source_item_gone');
    expect(w.landed).toEqual([]);
    expect(w.settled.map((r) => r.outcome)).toEqual(['source_item_gone']);
  });

  it.each([
    ['a browser proof', { redeemed: { audience: 'browser' as const } }, 'extract-text', 'source_read_refused', false],
    ['a task the connector does not declare', {}, 'thumbnail', 'source_presign_unsupported', false],
    ['a withdrawn connection', { conn: { status: 'revoked' as Connection['status'] } }, 'extract-text', 'source_disconnected', false],
    ['a connection whose grant lapsed', { conn: { status: 'expired' as Connection['status'] } }, 'extract-text', 'source_disconnected', false],
    ["the connector's refusal", { answer: { ok: false as const, refused: 'credential' as const } }, 'extract-text', 'source_credential_refused', true],
    ['a call that did not complete', { answer: 'failed' as const }, 'extract-text', 'source_unreachable', true],
  ])('refuses %s, settling the row with its reason', async (_, over, task, reason, asked) => {
    const w = world(over);
    expect(await reasonOf(w.run(task))).toBe(reason);
    expect(w.runs.length > 0).toBe(asked);
    expect(w.landed).toEqual([]);
    expect(w.settled.map((r) => r.outcome)).toEqual([reason]);
  });

  it("answers a landing that failed as unreachable, without the operation's text", async () => {
    const e = await world({ landFails: true }).run().then(() => undefined, (err: unknown) => err as Error);
    expect((e as { extensions?: { reason?: string } }).extensions?.reason).toBe('source_unreachable');
    expect(e?.message).not.toContain(ITEM);
  });

  it("answers rate_limited over the install's hourly cap, and asks nothing", async () => {
    const w = world({ capped: true });
    expect(errorCodeOf(await w.run().then(() => undefined, (err: unknown) => err))).toBe('rate_limited');
    expect(w.runs).toEqual([]);
    expect(w.settled).toEqual([]);
  });
});
