import { describe, expect, it, vi } from 'vitest';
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
import { lakePayloadSealOf, lakeSealStateOf } from '../src/lake-seal.js';

describe('LAKE_PAYLOAD_SEAL (#3464)', () => {
  it('reads back as three booleans: sealing, a wrapping key of the right size, and a value it knows', () => {
    const key = 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=';
    expect(lakeSealStateOf({ SECRET_BOX_KEY: key })).toEqual({ sealing: true, wrappingKey: true, valueKnown: true });
    expect(lakeSealStateOf({ LAKE_PAYLOAD_SEAL: ' OFF ' })).toEqual({ sealing: false, wrappingKey: false, valueKnown: true });
    expect(lakeSealStateOf({ LAKE_PAYLOAD_SEAL: 'yes', SECRET_BOX_KEY: key })).toEqual({ sealing: true, wrappingKey: true, valueKnown: false });
    // A key that does not decode to 32 bytes seals nothing, so it is not a wrapping key here.
    expect(lakeSealStateOf({ SECRET_BOX_KEY: 'c2hvcnQ=' })).toEqual({ sealing: true, wrappingKey: false, valueKnown: true });
  });

  it('seals unset and when on, ships clear only when off, and seals on a value it does not know', () => {
    const warn = vi.fn();
    expect([undefined, '', ' ', 'on', ' ON '].map((v) => lakePayloadSealOf(v, warn))).toEqual([true, true, true, true, true]);
    expect(['off', ' OFF '].map((v) => lakePayloadSealOf(v, warn))).toEqual([false, false]);
    expect(warn).not.toHaveBeenCalled();
    // A typo guards personal data the safe way: sealed, and said so.
    expect(lakePayloadSealOf('yes', warn)).toBe(true);
    expect(warn).toHaveBeenCalledOnce();
  });

  it('unset, on a control plane with no wrapping key, ships and stamps nothing rather than the clear payload', async () => {
    // The host's own refusal is held on both adapters by contract-tests' lake-seal suite; this pins
    // the control plane's half: the unset switch does not fall back to clear for want of a key.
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
      drainScopeEvents(host, { actor: ulid() as never, sealEventPayloads: lakePayloadSealOf(undefined) }, sink, { tenantId, scopeId, budget: 200 }),
    ).rejects.toThrow(SecretBoxUnconfiguredError);
    expect(shipped).toEqual([]);
    expect(marked).toEqual([]);
    expect(rows.size).toBe(0);
  });
});
