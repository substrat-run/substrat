/** A subject erasure in this engine's own tables (K-46): the text beside the proof goes, the proof stays and still verifies. */
import { dataSubjectId, platformActorId } from '@substrat-run/contracts';
import { engineHarness } from '@substrat-run/engine-test-kit';
import { ulid, type OperationContext } from '@substrat-run/kernel';
import { expect, it } from 'vitest';
import {
  PROTOCOL_PERM as PERM,
  cancelSignatureRequests,
  countersignProtocol,
  declineSignature,
  defineTemplate,
  fillProtocol,
  getProtocol,
  instantiateProtocol,
  protocolModule,
  recordSignature,
  requestSignatures,
  signProtocol,
  voidProtocol,
} from '../src/index.js';

const ALL = Object.values(PERM);
const SIGNED_AT = '2030-01-01T00:00:00.000Z';

async function world() {
  const h = await engineHarness({
    modules: [protocolModule],
    entityRelations: ['workorder', 'customer'].map((parentType) => ({ entityType: 'protocol', parentType })),
    connections: ['scrive'],
  });
  await h.run((ctx) => {
    defineTemplate(ctx, { key: 't', title: 'T', content: { sections: [{ title: 'S', items: [{ key: 'a', label: 'A', type: 'text' }] }] } });
  }, ALL);
  /** A protocol with one answer and a note on it, about an order or the entity named. */
  const filled = (ctx: OperationContext, note: string, entity = { entityType: 'workorder', entityId: ulid() as string }) => {
    const { id } = instantiateProtocol(ctx, { templateKey: 't', entity });
    fillProtocol(ctx, { instanceId: id, itemKey: 'a', value: 'the answer', note });
    return id;
  };
  const party = (label: string, ref?: string) => ({
    label,
    kind: 'external' as const,
    contact: { email: `${label}@example.se` },
    ...(ref ? { ref: dataSubjectId.parse(ref) } : {}),
  });
  return {
    h,
    filled,
    party,
    read: (id: string) => h.run((ctx) => getProtocol(ctx, id), ALL),
    erase: (id: string) => h.host.admin.shredSubject(platformActorId.parse(ulid()), h.tenant, h.scope, dataSubjectId.parse(id)),
  };
}

it("blanks a party's address and reason, by their id or by their signature, and a pending party can still sign", async () => {
  const { h, filled, party, read, erase } = await world();
  try {
    const [ada, bo, cy] = [ulid(), ulid(), ulid()];
    const signed = (requestId: string, ref: string) =>
      h.run((ctx) => recordSignature(ctx, { requestId, signatory: { kind: 'external', ref: dataSubjectId.parse(ref), label: 'Name' }, signedAt: SIGNED_AT, contentHash: requests[0]!.content_hash }), ALL);
    const { id, requests } = await h.run(async (ctx) => {
      const id = filled(ctx, 'n');
      const out = await requestSignatures(ctx, { instanceId: id, method: 'scrive', parties: [party('ada', ada), party('bo'), party('cy', cy)] });
      return { id, requests: out.requests };
    }, ALL);
    await signed(requests[1]!.id, bo); // Named by nobody until they signed.
    const before = await read(id);
    expect(before.requests.map((r) => [r.contact_ciphertext !== null, r.contact_key_id !== null])).toEqual(Array(3).fill([true, true]));

    await erase(ada);
    await erase(bo);
    const after = await read(id);
    const blank = { contact_ciphertext: null, contact_key_id: null };
    expect(after).toEqual({ ...before, requests: [{ ...before.requests[0], ...blank }, { ...before.requests[1], ...blank }, before.requests[2]] });

    await signed(requests[0]!.id, ada);
    await h.run((ctx) => declineSignature(ctx, { requestId: requests[2]!.id, reason: 'why cy will not' }), ALL);
    await erase(cy);
    expect((await read(id)).requests.map((r) => [r.status, r.resolved_note, r.contact_ciphertext])).toEqual([
      ['signed', null, null],
      ['signed', null, null],
      ['declined', null, null],
    ]);
  } finally {
    await h.close();
  }
});

it('blanks the note of who wrote it and the reason of who voided, copies included, and the signature still verifies', async () => {
  const { h, filled, party, read, erase } = await world();
  try {
    const made = await h.run(async (ctx) => {
      const signed = filled(ctx, 'about a neighbour');
      await signProtocol(ctx, { instanceId: signed });
      const voided = filled(ctx, 'n');
      const { requests } = await requestSignatures(ctx, { instanceId: voided, method: 'scrive', parties: [party('ada', ulid()), party('bo', ulid())] });
      declineSignature(ctx, { requestId: requests[0]!.id, reason: "the party's own words" });
      voidProtocol(ctx, { instanceId: voided, reason: 'the wrong person' });
      return { signed, voided, who: ctx.principal as string };
    }, ALL);
    const before = await read(made.signed);
    await erase(made.who);

    const after = await read(made.signed);
    expect(after).toEqual({ ...before, latest: { a: { ...before.latest.a, note: null } }, responses: [{ ...before.responses[0], note: null }] });
    const voided = await read(made.voided);
    expect(voided.instance).toMatchObject({ status: 'voided', voided_reason: null });
    expect(voided.requests.map((r) => r.resolved_note)).toEqual(["the party's own words", null]);
    // Recomputes the hash from the stored answers, and refuses if it moved.
    await h.run((ctx) => countersignProtocol(ctx, { instanceId: made.signed }), ALL);
  } finally {
    await h.close();
  }
});

it('blanks every note and reason on a protocol that hangs on the person, whoever wrote it, and on no other', async () => {
  const { h, filled, party, read, erase } = await world();
  try {
    const [ada, bo] = [ulid(), ulid()];
    const about = (entityId: string) =>
      h.run(async (ctx) => {
        const id = filled(ctx, 'a note', { entityType: 'customer', entityId });
        await requestSignatures(ctx, { instanceId: id, method: 'scrive', parties: [party('x')] });
        cancelSignatureRequests(ctx, { instanceId: id, reason: 'they moved' });
        voidProtocol(ctx, { instanceId: id, reason: 'a reason' });
        return id;
      }, ALL);
    const [hers, his] = [await about(ada), await about(bo)];
    await erase(ada);
    const text = async (id: string) => {
      const p = await read(id);
      return [p.responses[0]!.note, p.instance.voided_reason, p.requests[0]!.resolved_note, p.responses[0]!.value_json];
    };
    expect(await text(hers)).toEqual([null, null, null, '"the answer"']);
    expect(await text(his)).toEqual(['a note', 'a reason', 'they moved', '"the answer"']);
  } finally {
    await h.close();
  }
});
