import { describe, it, expect } from 'vitest';
import { principalId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { engineHarness } from '@substrat-run/engine-test-kit';
import {
  PROTOCOL_PERM as PERM,
  protocolManifest,
  protocolModule,
  type ProtocolInstanceRow,
  type ProtocolSignatureRequestRow,
} from '../src/index.js';

/**
 * The payloads engine-protocol states for its events (#3367) are the payloads it emits.
 * `emittedPayloads` is declarative — the host never reads it — so nothing else would notice a
 * schema that drifted from an emit site: the generated `asyncapi.json` would publish the wrong
 * shape and stay green under its own `--check`. The compile-time half (`payloadSchemasFor` in
 * `src/events.ts`) holds each schema to its payload type; this holds the type to the bytes.
 *
 * A checklist is filled and signed in the app; a document is bound, sent for signature and signed
 * by its primary party, then counter-signed; a third request set has one party decline and the
 * rest cancelled, and that instance is voided. Every type is emitted, and every outbox row is
 * parsed by the schema the module states for its (type, schemaVersion).
 */
describe('engine-protocol emitted payloads (#3367)', () => {
  it('states one payload per type it emits, and every emitted payload parses under it', async () => {
    const key = (e: { type: string; schemaVersion: number }) => `${e.type}@v${e.schemaVersion}`;
    const declared = new Map((protocolModule.emittedPayloads ?? []).map((e) => [key(e), e.payload]));
    expect([...declared.keys()].sort()).toEqual(protocolManifest.events.emits.map(key).sort());

    const h = await engineHarness({
      modules: [protocolModule],
      // The vertical's part: the entity a protocol hangs off, a connection to seal party
      // contacts to, and an attachment store.
      entityRelations: [{ entityType: 'protocol', parentType: 'workorder' }],
      connections: ['scrive'],
      attachments: true,
    });
    try {
      const staff = await h.as([
        PERM.create,
        PERM.fill,
        PERM.bind,
        PERM.requestSignature,
        PERM.recordSignature,
        PERM.sign,
        PERM.read,
        PERM.void,
      ]);
      const instantiate = (templateKey: string) =>
        staff.invoke<ProtocolInstanceRow>('protocol/instantiate', {
          templateKey,
          entityType: 'workorder',
          entityId: '01JWORKORDER000000000000000',
        });
      const request = (instanceId: string) =>
        staff.invoke<{ contentHash: string; requests: ProtocolSignatureRequestRow[] }>('protocol/request-signatures', {
          instanceId,
          method: 'scrive',
          parties: [
            { label: 'Utställare', kind: 'principal', signatureKind: 'primary', authLevel: 'strong', contact: { email: 'issuer@example.se' } },
            { label: 'Beställare', kind: 'external', contact: { email: 'part@example.se' } },
          ],
        });

      await staff.invoke('protocol/define-template', {
        key: 'self-inspection',
        title: 'Self-inspection',
        content: { sections: [{ title: 'Broms', items: [{ key: 'pad-mm', label: 'Belägg', type: 'value', unit: 'mm' }] }] },
      });
      const checklist = await instantiate('self-inspection');
      await staff.invoke('protocol/fill', { instanceId: checklist.id, itemKey: 'pad-mm', value: '3.5' });
      await staff.invoke('protocol/sign', { instanceId: checklist.id });

      await staff.invoke('protocol/define-template', {
        key: 'avtal',
        title: 'Avtal',
        content: { kind: 'document', documentType: 'avtal', hashRecipe: 'sha256 over the avtal rows' },
      });
      const document = await instantiate('avtal');
      await staff.invoke('protocol/bind-document', {
        instanceId: document.id,
        contentRef: { entityType: 'avtal', entityId: '01JAVTAL0000000000000000000' },
        contentHash: 'a1'.repeat(32),
      });
      const sent = await request(document.id);
      const signedAt = '2026-03-01T10:00:00.000Z';
      await staff.invoke('protocol/record-signature', {
        requestId: sent.requests[0]!.id,
        signatory: { kind: 'principal', ref: principalId.parse(ulid()) },
        signedAt,
        contentHash: sent.contentHash,
      });
      await staff.invoke('protocol/record-signature', {
        requestId: sent.requests[1]!.id,
        signatory: { kind: 'external', ref: ulid(), label: 'Anna Beställare' },
        signedAt,
        contentHash: sent.contentHash,
        evidenceRef: 'scrive:tx-1/sealed.pdf',
      });

      const withdrawn = await instantiate('self-inspection');
      const declined = await request(withdrawn.id);
      await staff.invoke('protocol/decline-signature', { requestId: declined.requests[1]!.id, reason: 'priset för högt', outcome: 'expired' });
      await staff.invoke('protocol/remind-signatures', { instanceId: withdrawn.id });
      await staff.invoke('protocol/cancel-signatures', { instanceId: withdrawn.id, reason: 'omförhandlas' });
      await staff.invoke('protocol/void', { instanceId: withdrawn.id, reason: 'ersatt' });

      const rows = protocolManifest.events.emits.flatMap((e) => h.eventsOfType(e.type));
      expect(new Set(rows.map(key))).toEqual(new Set(declared.keys()));
      const refused = rows.flatMap((r) => {
        const result = declared.get(key(r))!.safeParse(r.payload);
        return result.success ? [] : [{ type: r.type, payload: r.payload, issues: result.error.issues }];
      });
      expect(refused).toEqual([]);
    } finally {
      await h.close();
    }
  });
});
