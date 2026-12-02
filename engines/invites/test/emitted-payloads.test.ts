import { describe, it, expect } from 'vitest';
import { orgId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { engineHarness } from '@substrat-run/engine-test-kit';
import { INVITES_PERM as PERM, invitesManifest, invitesModule } from '../src/index.js';

/**
 * The payloads engine-invites states for its events (#3367) are the payloads it emits.
 * `emittedPayloads` is declarative — the host never reads it — so nothing else would notice a
 * schema that drifted from an emit site: the generated `asyncapi.json` would publish the wrong
 * shape and stay green under its own `--check`. The compile-time half (`payloadSchemasFor` in
 * `src/events.ts`) holds each schema to its payload type; this holds the type to the bytes.
 *
 * One invitation is accepted (which emits `invites.accepted` and `member.add-requested`) and a
 * second revoked, so every type is emitted, and every outbox row is parsed by the schema the
 * module states for its (type, schemaVersion).
 */
describe('engine-invites emitted payloads (#3367)', () => {
  it('states one payload per type it emits, and every emitted payload parses under it', async () => {
    const key = (e: { type: string; schemaVersion: number }) => `${e.type}@v${e.schemaVersion}`;
    const declared = new Map((invitesModule.emittedPayloads ?? []).map((e) => [key(e), e.payload]));
    expect([...declared.keys()].sort()).toEqual(invitesManifest.events.emits.map(key).sort());

    const h = await engineHarness({ modules: [invitesModule] });
    try {
      const org = orgId.parse(ulid());
      const sender = await h.as([PERM.send, PERM.read, PERM.revoke]);
      const send = async (identifier: string) =>
        (await sender.invoke<{ id: string }>('invites/send', { orgId: org, identifier, roleKey: 'member' })).id;
      const accepted = await send('nina@example.com');
      await (await h.as([])).invoke('invites/accept', { invitationId: accepted, identifier: 'nina@example.com' });
      await sender.invoke('invites/revoke', { invitationId: await send('otto@example.com') });

      const rows = invitesManifest.events.emits.flatMap((e) => h.eventsOfType(e.type));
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
