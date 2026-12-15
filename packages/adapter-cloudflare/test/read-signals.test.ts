/**
 * The signal socket of `GET /api/reads` on the scope object (#4361 row 6, RFC live-client §4, §5 and
 * §8): the shared suite (`readSignalsContractSuite`, #4591) run against `SIGNALS_SCOPE`, the
 * contract-test scope with the switch on and the suite's limits, and the one refusal only a host that
 * answers the upgrade itself can give.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { LIVE_MODE_HEADER, platformActorId, principalId, scopeId as scopeIdOf, tenantId as tenantIdOf } from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox, type ReadSignalSession, type ReadTable } from '@substrat-run/kernel';
import { readSignalsContractSuite, readTogetherMod } from '@substrat-run/contract-tests';
import { CloudflareScopeHost } from './test-host.js';

const secretBox = webCryptoSecretBox('test-key', new Uint8Array(32).fill(7));
const upgrade = (headers: Record<string, string> = { Upgrade: 'websocket' }) => new Request('https://app.test/api/reads', { headers });

readSignalsContractSuite('adapter-cloudflare', async () => ({
  on: new CloudflareScopeHost({ scope: env.SIGNALS_SCOPE, controlPlane: env.CONTROL_PLANE, secretBox }),
  // Projects each scope's grants into it at provisioning, as a hosted scope has them: its checks read nothing outside.
  local: new CloudflareScopeHost({ scope: env.SIGNALS_SCOPE, controlPlane: env.CONTROL_PLANE, secretBox, scopeLocalPermissions: true }),
  off: new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, secretBox }),
  // `on` reads its grants from the control plane, which its write notes do not see.
  grantsOutside: true,
  open: async (stub, table, listener) => {
    const response = (await stub.watchReads!(upgrade(), table)) as Response;
    if (!response.webSocket) return { status: response.status, mode: response.headers.get(LIVE_MODE_HEADER) };
    const ws = response.webSocket;
    ws.accept();
    ws.addEventListener('message', (event) => {
      listener.message(event.data as string);
    });
    ws.addEventListener('close', (event) => {
      listener.close(event.code);
    });
    return { send: (text) => ws.send(text), close: (code, reason) => ws.close(code, reason) };
  },
  // Every scope the suite opens a socket on is a `SIGNALS_SCOPE` object.
  inside: (_host, s, fn) =>
    runInDurableObject(env.SIGNALS_SCOPE.get(env.SIGNALS_SCOPE.idFromName(s)), (instance) => {
      const object = instance as unknown as { signals: ReadSignalSession; sql: SqlStorage; ctx: DurableObjectState };
      fn({
        signals: object.signals,
        write: (sql) => void object.sql.exec(sql),
        writeBehindNotes: (sql) => void object.ctx.storage.sql.exec(sql),
      });
    }),
  cleanup: async () => undefined,
}));

describe('the signal socket of GET /api/reads on the scope object', () => {
  it('is refused before the upgrade where the request is not one', async () => {
    const host = new CloudflareScopeHost({ scope: env.SIGNALS_SCOPE, controlPlane: env.CONTROL_PLANE, secretBox });
    host.registerModule(readTogetherMod);
    const staff = platformActorId.parse(ulid());
    const t = tenantIdOf.parse(ulid());
    const s = scopeIdOf.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: 'read-signals-upgrade', name: 'Read signals upgrade' });
    await host.admin.grantEntitlement(staff, t, 'together');
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'together-vertical' });
    await host.admin.activateScope(staff, t, s);
    const stub = await host.getScope(principalId.parse(ulid()), t, s);
    const table: ReadTable = { 'together/count': { paged: false, takesInput: true } };
    expect(((await stub.watchReads!(upgrade({}), table)) as Response).status).toBe(426);
  });
});
