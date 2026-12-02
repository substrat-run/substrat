import { describe, it, expect, vi } from 'vitest';
import { manualClock } from '@substrat-run/kernel';
import { engineHarness } from '@substrat-run/engine-test-kit';
import {
  NOTIFICATIONS_PERM as PERM,
  notificationsManifest,
  notificationsModule,
  notify,
  sendDigests,
} from '../src/index.js';
import { failingFor, settleEmail } from './kit.js';

const DAY = 24 * 60 * 60_000;

/**
 * The payloads engine-notifications states for its events (#3367) are the payloads it emits.
 * `emittedPayloads` is declarative — the host never reads it — so nothing else would notice a
 * schema that drifted from an emit site: the generated `asyncapi.json` would publish the wrong
 * shape and stay green under its own `--check`. The compile-time half (`payloadSchemasFor` in
 * `src/events.ts`) holds each schema to its payload type; this holds the type to the bytes.
 *
 * Four people drive every type: one takes mail at once and has it settled; three take a digest,
 * and their held rows are set aside unreadable, then repaired — one is released and sent, one
 * switched the topic off meanwhile and is withdrawn, one fails a pass. Every outbox row is parsed
 * by the schema the module states for its (type, schemaVersion).
 */
describe('engine-notifications emitted payloads (#3367)', () => {
  it('states one payload per type it emits, and every emitted payload parses under it', async () => {
    const key = (e: { type: string; schemaVersion: number }) => `${e.type}@v${e.schemaVersion}`;
    const declared = new Map((notificationsModule.emittedPayloads ?? []).map((e) => [key(e), e.payload]));
    expect([...declared.keys()].sort()).toEqual(notificationsManifest.events.emits.map(key).sort());

    // A set-aside row and a failed digest each write an error line; this test reads the events.
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const clock = manualClock('2026-03-02T07:00:00.000Z');
    const h = await engineHarness({ modules: [notificationsModule], clock: clock.read });
    try {
      const assign = (recipients: string[], dedupeKey: string) =>
        h.run((ctx) =>
          notify(ctx, {
            topic: 'order-assigned',
            description: 'A work order was assigned to you',
            dedupeKey,
            recipients,
            about: { entityType: 'workorder', entityId: '01JEXAMPLEORDER00000000000' },
            template: { subject: 'Assigned', text: 'You have a work order.' },
          }),
        );
      const person = async (cadence?: 'daily-digest') => {
        const p = await h.mintPrincipal([PERM.self]);
        await p.stub.invoke('notifications/set-my-address', { email: 'me@example.test' });
        await assign([], `seed-${p.principal}`);
        if (cadence) await p.stub.invoke('notifications/set-my-preference', { topic: 'order-assigned', enabled: true, cadence });
        return p;
      };
      const pass = () => h.run((ctx) => sendDigests(ctx));
      const drift = (sql: string) => h.run((ctx) => void ctx.sql.exec(sql));

      const now = await person();
      const [mailed] = await assign([now.principal], 'mailed');
      await settleEmail(h, 'email.sent', mailed!.request!);

      const released = await person('daily-digest');
      const withdrawn = await person('daily-digest');
      await assign([released.principal, withdrawn.principal], 'held');
      await drift(`UPDATE notifications_digest_items SET subject = X'00'`);
      clock.advance(DAY);
      expect(await pass()).toMatchObject({ quarantined: 2 });
      await withdrawn.stub.invoke('notifications/set-my-preference', { topic: 'order-assigned', enabled: false });
      await drift(`UPDATE notifications_digest_items SET subject = 'Assigned'`);
      clock.advance(DAY);
      expect(await pass()).toMatchObject({ released: 1, withdrawn: 1, digests: 1 });

      const failing = await person('daily-digest');
      await assign([failing.principal], 'failing');
      clock.advance(DAY);
      expect(await h.run((ctx) => sendDigests(failingFor(failing.principal)(ctx)))).toMatchObject({ failed: 1 });

      const rows = notificationsManifest.events.emits.flatMap((e) => h.eventsOfType(e.type));
      expect(new Set(rows.map(key))).toEqual(new Set(declared.keys()));
      const refused = rows.flatMap((r) => {
        const result = declared.get(key(r))!.safeParse(r.payload);
        return result.success ? [] : [{ type: r.type, payload: r.payload, issues: result.error.issues }];
      });
      expect(refused).toEqual([]);
    } finally {
      await h.close();
      error.mockRestore();
    }
  });
});
