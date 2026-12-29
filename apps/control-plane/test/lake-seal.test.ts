import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  createSubjectKeys,
  drainScopeEvents,
  SecretBoxUnconfiguredError,
  ulid,
  unconfiguredSecretBox,
  type EventSink,
  type ScopeHost,
  type SubjectKeyRow,
} from '@substrat-run/kernel';
import { lakeHoldsWrappingKey, reportLakeWithoutKey } from '../src/lake-seal.js';
import worker from '../src/worker.js';
import { warmControlPlane } from './do-warmup.js';

describe('the lake seal on the control plane (#3464)', () => {
  it('holds a wrapping key only when it decodes to 32 bytes', () => {
    expect(lakeHoldsWrappingKey({ SECRET_BOX_KEY: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=' })).toBe(true);
    expect(lakeHoldsWrappingKey({})).toBe(false);
    expect(lakeHoldsWrappingKey({ SECRET_BOX_KEY: 'c2hvcnQ=' })).toBe(false);
  });

  it('tells staff once a UTC day that the lake waits for its key, and never throws', async () => {
    const rows: { operation: string; at: string; message: string }[] = [];
    let now = new Date('2026-12-29T10:00:00.000Z');
    const admin = {
      listOpsFailures: async (_a: unknown, q: { operation: string; since: string }) => rows.filter((r) => r.operation === q.operation && r.at >= q.since),
      recordOpsFailure: async (r: { operation: string; message: string }) => void rows.push({ ...r, at: now.toISOString() }),
    } as unknown as Parameters<typeof reportLakeWithoutKey>[1]['admin'];
    const tell = () => reportLakeWithoutKey({ SUBSTRAT_OUTBOX_STREAM: {} }, { admin, actor: ulid() as never, now: () => now });
    await tell();
    now = new Date('2026-12-29T23:45:00.000Z');
    await tell();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.message).toContain('holds no usable wrapping key');
    now = new Date('2026-12-30T00:00:00.000Z');
    await tell();
    expect(rows).toHaveLength(2);
    admin.listOpsFailures = async () => { throw new Error('the ledger is down'); };
    await expect(tell()).resolves.toBeUndefined();
  });

  it('asks the ledger nothing and writes nothing while a key is held, or with no lake stream', async () => {
    const calls: string[] = [];
    const admin = {
      listOpsFailures: async () => (calls.push('read'), []),
      recordOpsFailure: async () => void calls.push('write'),
    } as unknown as Parameters<typeof reportLakeWithoutKey>[1]['admin'];
    const tell = (over: Parameters<typeof reportLakeWithoutKey>[0]) => reportLakeWithoutKey(over, { admin, actor: ulid() as never });
    await tell({ SUBSTRAT_OUTBOX_STREAM: {}, SECRET_BOX_KEY: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=' });
    await tell({});
    expect(calls).toEqual([]);
    await tell({ SUBSTRAT_OUTBOX_STREAM: {} });
    expect(calls).toEqual(['read', 'write']);
  });

  it('with no wrapping key, ships and stamps nothing rather than the clear payload', async () => {
    // The host's own refusal is held on both adapters by contract-tests' lake-seal suite; this pins
    // the control plane's half: nothing falls back to clear for want of a key.
    const rows = new Map<string, SubjectKeyRow>();
    const keys = createSubjectKeys(unconfiguredSecretBox, {
      read: (id) => rows.get(id),
      readMany: (ids) => new Map(ids.flatMap((id) => (rows.has(id) ? [[id, rows.get(id)!] as const] : []))),
      insert: (id, row) => void rows.set(id, { keyId: row.keyId, wrappedDek: row.wrappedDek, shreddedAt: null }),
      tombstone: () => ({ existed: false }),
    });
    const tenantId = ulid() as never;
    const scopeId = ulid() as never;
    const event = {
      id: ulid(),
      type: 'person.joined',
      schemaVersion: 1,
      occurredAt: '2026-12-07T10:00:00.000Z',
      tenantId,
      scopeId,
      actor: ulid(),
      entity: { entityType: 'person', entityId: 'p1' },
      piiClass: 'direct',
      subjectId: ulid(),
      payload: { email: 'someone@example.test' },
      operation: 'mod/join',
      version: null,
      causedBy: null,
      invocationId: null,
    };
    const shipped: unknown[] = [];
    const marked: string[][] = [];
    const host = {
      admin: {
        readUndrainedEvents: async () => [event],
        sealSubjectPayloads: (_a: unknown, _t: unknown, _s: unknown, items: readonly { subjectId: string; plaintext: string }[]) => keys.sealMany(items),
        markEventsDrained: async (_a: unknown, _t: unknown, _s: unknown, ids: string[]) => void marked.push(ids),
      },
    } as unknown as ScopeHost;
    const sink: EventSink = { ship: async (_scope, batch) => (shipped.push(batch), { ref: 'r' }) };

    await expect(() =>
      drainScopeEvents(host, { actor: ulid() as never }, sink, { tenantId, scopeId, budget: 200 }),
    ).rejects.toThrow(SecretBoxUnconfiguredError);
    expect(shipped).toEqual([]);
    expect(marked).toEqual([]);
    expect(rows.size).toBe(0);
  });
});

describe('the scheduled pass over a lake with no key', () => {
  beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

  it('mails staff that the lake waits, and says nothing while a key is held', async () => {
    const mails: string[] = [];
    const EMAIL = { send: async (m: { text?: string }) => (mails.push(String(m.text)), { delivered: [], messageId: `m${mails.length}` }) };
    const pass = (over: Record<string, unknown>) =>
      worker.scheduled({ scheduledTime: Date.now() } as ScheduledController, {
        // No claim object, so passes this close together all run.
        ...env, PLATFORM_DRAIN_KICK: undefined, EMAIL, STAFF_ALERT_EMAIL: 'ops@example.test', SUBSTRAT_OUTBOX_STREAM: { send: async () => {} }, ...over,
      } as never);
    const told = () => mails.filter((text) => text.includes('sweep.lake-seal')).length;
    await pass({});
    expect(told()).toBe(0);
    await pass({ SECRET_BOX_KEY: undefined });
    expect(told()).toBe(1);
  });
});
