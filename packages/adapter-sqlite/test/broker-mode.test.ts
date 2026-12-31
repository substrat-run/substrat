/**
 * A5 (#3471), K-74 on the pure host: the shared mode suite over `InProcessDeliveryBroker` wired as
 * the platform wires the hosted one — the live receiver for intents reading the scope's own state,
 * and a lake receiver that records what it is handed — and a host that hands off by mode, as a
 * hosted scope does. One broker per `brokerName` (#3639): the host resolves a named environment's by
 * the environment it decides.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { isUndecodablePlatformRequest, MAX_PENDING_PLATFORM_REQUESTS, platformActorId, principalId, scopeId, tenantId, type TenantId } from '@substrat-run/contracts';
import { brokerModeContractSuite, contractTestBareOps, type DriveHandler } from '@substrat-run/contract-tests';
import { brokerName, liveIntentReceiver, ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { InProcessDeliveryBroker, SqliteScopeHost } from '../src/index.js';

brokerModeContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-modes-'));
  /** What each tenant's lake receiver was handed, by event id. */
  const lake: { tenantId: string; id: string }[] = [];
  let drive: DriveHandler = async () => 'not-live';
  const brokers = new Map<string, InProcessDeliveryBroker>();
  // eslint-disable-next-line prefer-const -- the brokers reach the host, and the host its brokers.
  let host: SqliteScopeHost;
  const fileOf = (tenant: string, environment?: string) => join(dir, `broker-${brokerName(tenant, 'broker-vertical', environment).replace(/[/@]/g, '_')}.sqlite`);
  const brokerOf = (tenant: string, environment?: string) => {
    const name = brokerName(tenant, 'broker-vertical', environment);
    let b = brokers.get(name);
    if (!b) {
      b = new InProcessDeliveryBroker({
        file: fileOf(tenant, environment),
        live: {
          receiver: liveIntentReceiver({
            state: (m) => host.intentDeliveryState(tenantId.parse(m.tenantId), scopeId.parse(m.scopeId), m.id),
            drive: (m) => drive({ tenantId: m.tenantId, scopeId: m.scopeId, intentId: m.id }),
            settleWaitsMs: [0],
            sleep: async () => {},
          }),
        },
        lakeEvents: { receiver: { deliver: async (m) => void lake.push({ tenantId: m.tenantId, id: m.id }) } },
      });
      brokers.set(name, b);
    }
    return b;
  };
  host = new SqliteScopeHost({
    dir,
    deliveryBroker: ({ tenantId: t, environment }) => brokerOf(t, environment),
    deliveryHandoff: 'by-mode',
    // B18: the suite holds the lifted cap on a live scope and the kept one everywhere else.
    intentCaps: 'broker',
    // #3639: the environment's erasure case destroys a subject's key, which a host seals under its SecretBox.
    secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(5)),
  });
  for (const [name, handler] of Object.entries(contractTestBareOps)) host.defineOperation(name, handler);
  return {
    host,
    applyMode: (t, s, mode, _environment, lakeOn) => host.applyDeliveryMode(t, s, mode, lakeOn),
    deliverDue: async (t: TenantId, environment) => void (await brokerOf(t, environment).deliverDue()),
    setDrive: (handler) => void (drive = handler),
    stored: async (t, environment) => {
      brokerOf(t, environment);
      const db = new Database(fileOf(t, environment), { readonly: true });
      try {
        return (db.prepare('SELECT id, scope_id, body FROM broker_messages ORDER BY id').all() as { id: string; scope_id: string; body: string }[]).map((r) => ({
          id: r.id,
          scopeId: r.scope_id,
          body: r.body,
        }));
      } finally {
        db.close();
      }
    },
    lakeDelivered: async (t) => lake.filter((d) => d.tenantId === t).map((d) => d.id),
    cleanup: async () => {
      await host.close();
      for (const b of brokers.values()) b.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

/**
 * B18's other half on the pure host: a host given no `intentCaps` is a script the uploader did not bind
 * (the issuer whose mail the broker carries, or one uploaded before it bound every app). Its scope, live for production's broker, keeps the
 * cap of 32 exactly as it always read (the shared suite runs with the switch on throughout).
 */
describe('a live scope whose script carries no intent-caps binding (B18)', () => {
  it('refuses past the cap, with the message it always had', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-caps-kept-'));
    const broker = new InProcessDeliveryBroker({ file: join(dir, 'broker.sqlite') });
    const host = new SqliteScopeHost({ dir, deliveryBroker: () => broker, deliveryHandoff: 'by-mode' });
    try {
      for (const [name, handler] of Object.entries(contractTestBareOps)) host.defineOperation(name, handler);
      const staff = platformActorId.parse(ulid());
      const t = tenantId.parse(ulid());
      const s = scopeId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: `kept-${t.slice(-6).toLowerCase()}`, name: 'Kept' });
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'broker-vertical' });
      await host.admin.activateScope(staff, t, s);
      await host.applyDeliveryMode(t, s, 'live');
      const scope = await host.getScope(principalId.parse(ulid()), t, s);
      const raise = () => scope.invoke<string>('platform/request', { kind: 'provision-sibling', payload: { slug: 'cafe' } });
      for (let i = 0; i < MAX_PENDING_PLATFORM_REQUESTS; i++) await raise();
      await expect(raise).rejects.toThrow(`too many pending platform requests (${MAX_PENDING_PLATFORM_REQUESTS}); retry once some have drained`);
      expect((await host.listPlatformRequests(t, s)).filter((r) => !isUndecodablePlatformRequest(r) && r.status === 'pending')).toHaveLength(
        MAX_PENDING_PLATFORM_REQUESTS,
      );
    } finally {
      await host.close();
      broker.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
