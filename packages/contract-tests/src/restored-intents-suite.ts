import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  EMAIL_SENT,
  PEER_INVOKE_KIND,
  SEND_EMAIL_KIND,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type PlatformRequestId,
  type ScopeId,
} from '@substrat-run/contracts';
import { ulid, type ScopeHost } from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';

interface PlatformRequestRow {
  id: string;
  status: string;
  last_error: string | null;
}

/**
 * A restore in place keeps what became of the platform intents its backup brings back as waiting: the store
 * it replaces knows which of them ran (`keptIntentOutcomes`), so none of those runs a second time.
 */
export function restoredIntentsContractSuite(adapterName: string, makeFixture: () => Promise<ScopeHostFixture>): void {
  describe(`intents a restore in place brings back: ${adapterName}`, () => {
    let fixture: ScopeHostFixture;
    let host: ScopeHost;
    const staff = platformActorId.parse(ulid());
    const person = principalId.parse(ulid());
    const t = tenantId.parse(ulid());
    const mail = { to: 'ada@example.com', subject: 'Hej', html: '<p>Hej</p>', text: 'Hej' };

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      await host.admin.createTenant(staff, { id: t, slug: `restored-${t.toLowerCase()}`, name: 'Restored' });
    });
    afterAll(async () => {
      await fixture.cleanup();
    });

    const scope = async (): Promise<ScopeId> => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'demo-vertical' });
      await host.admin.activateScope(staff, t, s);
      return s;
    };
    const invoke = async <T>(s: ScopeId, op: string, input?: unknown): Promise<T> => (await host.getScope(person, t, s)).invoke<T>(op, input);
    const ask = (s: ScopeId, kind: string, payload: unknown = {}) => invoke<PlatformRequestId>(s, 'platform/request', { kind, payload });
    const rows = (s: ScopeId) => invoke<PlatformRequestRow[]>(s, 'platform/read-requests');
    const waiting = async (s: ScopeId) => (await host.listPlatformRequests(t, s)).map((r) => r.id);

    it('keeps each outcome the scope has, whatever the kind, and leaves one that waits in both to run', async () => {
      const s = await scope();
      const sent = await ask(s, SEND_EMAIL_KIND, mail);
      const called = await ask(s, PEER_INVOKE_KIND, { vertical: 'target', operation: 'target/write' });
      const delivered = await ask(s, 'connector:acme');
      const open = await ask(s, 'connector:acme');
      const backup = await host.admin.exportScope(staff, t, s);
      await host.settlePlatformRequest(t, s, sent, { status: 'done', result: { messageId: 'msg-1' } });
      await host.settlePlatformRequest(t, s, called, {
        status: 'failed', lastError: 'refused there', failure: { origin: 'platform', code: 'permission_denied', permission: null },
      });
      await host.settlePlatformRequest(t, s, delivered, { status: 'done' });
      const before = await rows(s);

      await host.restoreScope(staff, t, s, backup);
      expect(await waiting(s)).toEqual([open]);
      // The whole row as it stood, so the message the settle cleared does not come back either.
      expect(await rows(s)).toEqual(before);
      // And again from the same backup: the restored store knows the outcomes too.
      await host.restoreScope(staff, t, s, backup);
      expect(await rows(s)).toEqual(before);
    });

    it.each([null, { entityType: 'invoice', entityId: 'i1' }])('announces the kept outcome once more, to a consumer whose rows the restore put back (about: %j)', async (about) => {
      const s = await scope();
      await host.admin.grantEntitlement(staff, t, 'mail-wait');
      const request = await invoke<PlatformRequestId>(s, 'mail-wait/send', { ...mail, ...(about ? { about } : {}) });
      const backup = await host.admin.exportScope(staff, t, s);
      const entity = about ?? { entityType: 'platform-request', entityId: request };
      await host.settlePlatformRequest(t, s, request, {
        status: 'done',
        event: { type: EMAIL_SENT, entity, payload: { request, about, sender: 'platform', messageId: 'msg-1', attempts: 1, code: null, status: null } },
      });
      const events = () => invoke<{ id: string; entity_id: string; payload: string }[]>(s, 'platform/outcome-events');
      const [first] = await events();
      expect(await invoke(s, 'mail-wait/sent')).toEqual([{ request, sent: 1 }]);

      // Twice: the second restore finds the event the first one wrote.
      for (let i = 0; i < 2; i++) {
        await host.restoreScope(staff, t, s, backup);
        await invoke(s, 'platform/read-requests');
        expect(await invoke(s, 'mail-wait/sent')).toEqual([{ request, sent: 1 }]);
        expect(await events()).toEqual([first]);
      }
      // A backup taken after the outcome brings the event itself, and nothing is added to it.
      await host.restoreScope(staff, t, s, await host.admin.exportScope(staff, t, s));
      expect(await events()).toEqual([first]);
      expect(await invoke(s, 'mail-wait/sent')).toEqual([{ request, sent: 1 }]);
    });

    it('a request the store does not know waits again, and a copy into another scope settles it as not carried', async () => {
      const s = await scope();
      const first = await host.admin.exportScope(staff, t, s);
      const id = await ask(s, 'connector:acme');
      const second = await host.admin.exportScope(staff, t, s);
      await host.settlePlatformRequest(t, s, id, { status: 'done' });
      await host.restoreScope(staff, t, s, first);
      await host.restoreScope(staff, t, s, second);
      expect(await waiting(s)).toEqual([id]);

      const other = await scope();
      await host.restoreScope(staff, t, other, second);
      expect((await rows(other)).map((r) => [r.id, r.status, r.last_error])).toEqual([[id, 'failed', expect.stringMatching(/^not carried/)]]);
    });
  });
}
