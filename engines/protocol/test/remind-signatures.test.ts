import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { manualClock, ulid } from '@substrat-run/kernel';
import { engineHarness, type EngineHarness } from '@substrat-run/engine-test-kit';
import {
  PROTOCOL_PERM as PERM,
  REMIND_FLOOR_MS,
  REMIND_MIN_INTERVAL_MS,
  protocolModule,
  remindSignatures,
  type ProtocolInstanceRow,
  type ProtocolSignatureRequestRow,
  type RemindSignaturesResult,
} from '../src/index.js';

const ORDER = { entityType: 'workorder', entityId: '01JWORKORDER000000000000000' };
const CONTENT = { sections: [{ title: 'Broms', items: [{ key: 'front-brake', label: 'Frambroms', type: 'check' as const }] }] };
const START = '2030-01-01T00:00:00.000Z';
const HOUR = 60 * 60 * 1000;

describe('protocol/remind-signatures (#5268)', () => {
  let h: EngineHarness;
  let staff: Awaited<ReturnType<EngineHarness['as']>>;
  let clock: ReturnType<typeof manualClock>;

  beforeEach(async () => {
    clock = manualClock(START);
    h = await engineHarness({
      modules: [protocolModule],
      entityRelations: [{ entityType: 'protocol', parentType: 'workorder' }],
      connections: ['scrive'],
      clock: clock.read,
    });
    staff = await h.as([PERM.create, PERM.requestSignature, PERM.recordSignature, PERM.read]);
  });
  afterEach(async () => {
    await h.close();
  });

  const party = (label: string, signOrder?: number) => ({ label, kind: 'external' as const, ...(signOrder ? { signOrder } : {}), contact: { email: `${label}@example.se` } });
  /** An instance out for signature with the given parties; their request ids, in the order given. */
  const outFor = async (parties: ReturnType<typeof party>[]) => {
    await staff.invoke('protocol/define-template', { key: 't', title: 'T', content: CONTENT });
    const inst = await staff.invoke<ProtocolInstanceRow>('protocol/instantiate', { templateKey: 't', entityType: ORDER.entityType, entityId: ulid() });
    const out = await staff.invoke<{ requests: ProtocolSignatureRequestRow[] }>('protocol/request-signatures', { instanceId: inst.id, method: 'scrive', parties });
    return { instanceId: inst.id, requests: out.requests };
  };
  const remind = (instanceId: string) => staff.invoke<RemindSignaturesResult>('protocol/remind-signatures', { instanceId });

  it('reminds the pending parties whose step has begun, and names exactly them in the answer and the event', async () => {
    const { instanceId, requests } = await outFor([party('first', 1), party('second', 2)]);
    const answer = await remind(instanceId);
    expect(answer).toEqual({ instanceId, remindedAt: START, requests: [{ requestId: requests[0]!.id, partyLabel: 'first', signOrder: 1 }] });
    const [event] = h.eventsOfType('protocol.signatures-reminded');
    expect(event!.payload).toEqual({
      instanceId,
      templateKey: 't',
      entity: { entityType: 'workorder', entityId: expect.any(String) },
      requests: [{ requestId: requests[0]!.id, partyLabel: 'first', signOrder: 1 }],
      remindedAt: START,
    });
    // The requests themselves are as they were: a reminder moves nothing.
    const after = await staff.invoke<{ requests: ProtocolSignatureRequestRow[] }>('protocol/get', { instanceId });
    expect(after.requests.map((r) => r.status)).toEqual(['pending', 'pending']);
  });

  it('refuses a second reminder inside the interval, with no event, and allows one after it', async () => {
    const { instanceId } = await outFor([party('a')]);
    await remind(instanceId);
    clock.advance(REMIND_MIN_INTERVAL_MS - 1);
    await expect(remind(instanceId)).rejects.toMatchObject({ extensions: { reason: 'reminded_too_recently' } });
    expect(h.eventsOfType('protocol.signatures-reminded')).toHaveLength(1);
    clock.advance(1);
    expect((await remind(instanceId)).remindedAt).toBe(new Date(Date.parse(START) + REMIND_MIN_INTERVAL_MS).toISOString());
    expect(h.eventsOfType('protocol.signatures-reminded')).toHaveLength(2);
  });

  it('lets a vertical wait longer but never under an hour', async () => {
    const { instanceId } = await outFor([party('a')]);
    await h.run((ctx) => remindSignatures(ctx, { instanceId }, { minIntervalMs: 3 * REMIND_MIN_INTERVAL_MS }));
    clock.advance(2 * REMIND_MIN_INTERVAL_MS);
    await expect(h.run((ctx) => remindSignatures(ctx, { instanceId }, { minIntervalMs: 3 * REMIND_MIN_INTERVAL_MS }))).rejects.toMatchObject({ extensions: { reason: 'reminded_too_recently' } });
    await expect(h.run((ctx) => remindSignatures(ctx, { instanceId }, { minIntervalMs: REMIND_FLOOR_MS - 1 }))).rejects.toThrow(/at least 60 minutes/);
    expect(REMIND_MIN_INTERVAL_MS).toBeGreaterThanOrEqual(24 * HOUR);
  });

  it('refuses a protocol not out for signature, an unknown one, and one whose every request is resolved', async () => {
    await staff.invoke('protocol/define-template', { key: 't', title: 'T', content: CONTENT });
    const open = await staff.invoke<ProtocolInstanceRow>('protocol/instantiate', { templateKey: 't', ...ORDER });
    await expect(remind(open.id)).rejects.toMatchObject({ extensions: { reason: 'wrong_status' } });
    await expect(remind(ulid())).rejects.toMatchObject({ code: 'not_found' });

    const { instanceId, requests } = await outFor([party('a')]);
    await staff.invoke('protocol/decline-signature', { requestId: requests[0]!.id, reason: 'no' });
    await expect(remind(instanceId)).rejects.toMatchObject({ extensions: { reason: 'request_resolved' } });
    expect(h.eventsOfType('protocol.signatures-reminded')).toEqual([]);
  });
});
