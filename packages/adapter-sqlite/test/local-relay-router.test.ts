/**
 * The local relay router (K-74): the router's two answers for apps served side by side on the pure
 * host, with a subscribing app's declared receiver policy, over real scopes and real brokers.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { moduleManifest, platformActorId, scopeId, tenantId, type TenantId } from '@substrat-run/contracts';
import {
  RELAY_EVENT,
  RELAY_RECEIVER,
  RELAY_SENDER,
  RELAY_UNBROKERED,
  relayReceiverMod,
  relaySenderMod,
  setUpRelayScopes,
  type RelayScopes,
} from '@substrat-run/contract-tests';
import { relayScopeEnds, ulid, type ModuleRegistration } from '@substrat-run/kernel';
import { InProcessDeliveryBroker, SqliteScopeHost } from '../src/index.js';
import { createLocalRelayRouter, type LocalRelayRouter } from '../src/vertical-broker.js';

const declared = { attempts: 3, backoff: { initialMs: 5_000, maxMs: 60_000 }, ordered: true };
/** The receiving app, declaring a receiver policy on its subscription to the sending app. */
const declaringReceiver: ModuleRegistration = {
  ...relayReceiverMod,
  manifest: moduleManifest.parse({
    ...relayReceiverMod.manifest,
    events: { emits: [], consumes: [{ from: RELAY_SENDER, type: RELAY_EVENT, schemaVersion: 1, delivery: declared }] },
  }),
};

describe('the local relay router (K-74)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-local-relay-'));
  const staff = platformActorId.parse(ulid());
  const ids = { tenantId: tenantId.parse(ulid()), senderScope: scopeId.parse(ulid()), receiverScope: scopeId.parse(ulid()) };
  const hosts = {
    [RELAY_SENDER]: new SqliteScopeHost({ dir }),
    [RELAY_RECEIVER]: new SqliteScopeHost({ dir }),
    // Subscribes, declares nothing, and runs no broker.
    [RELAY_UNBROKERED]: new SqliteScopeHost({ dir }),
  };
  hosts[RELAY_SENDER].registerModule(relaySenderMod);
  hosts[RELAY_RECEIVER].registerModule(declaringReceiver);
  hosts[RELAY_UNBROKERED].registerModule(relayReceiverMod);
  let router: LocalRelayRouter;
  let scopes: RelayScopes;
  const brokers: InProcessDeliveryBroker[] = [];
  /** A live instance of the app that runs no broker, in `tenant`. */
  const liveUnbrokered = async (tenant: TenantId) => {
    const s = scopeId.parse(ulid());
    await hosts[RELAY_UNBROKERED].provisionScope(staff, { tenantId: tenant, scopeId: s, vertical: RELAY_UNBROKERED });
    await hosts[RELAY_UNBROKERED].admin.activateScope(staff, tenant, s);
  };

  beforeAll(async () => {
    scopes = await setUpRelayScopes(ids, { sender: hosts[RELAY_SENDER], receiver: hosts[RELAY_RECEIVER] });
    router = createLocalRelayRouter(hosts);
    for (const app of [RELAY_SENDER, RELAY_RECEIVER] as const) {
      const host = hosts[app];
      const broker = new InProcessDeliveryBroker({
        relay: {
          router: router.routerFor(app),
          ...relayScopeEnds(host.relayScopeDoors(staff, async () => {})),
          retryMs: [0],
          policy: { backoff: { initialMs: 0 }, jitter: 0 },
        },
      });
      brokers.push(broker);
      router.attach(app, (envelope) => broker.acceptRelayed(envelope));
    }
    router.attach(RELAY_UNBROKERED, null);
    // The app that runs no broker has a live instance here, so the delivery case settles its hop
    // whatever ran before it. The discovery case shows it arriving, in a tenant of its own.
    await liveUnbrokered(ids.tenantId);
  });
  afterAll(async () => {
    for (const b of brokers) b.close();
    for (const h of Object.values(hosts)) await h.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('answers each subscribing app installed live in the tenant, with the receiver policy it declares', async () => {
    // A tenant of this case's own, holding the sender and the declaring receiver, where the
    // unbrokered app arrives part way through.
    const other = { tenantId: tenantId.parse(ulid()), senderScope: scopeId.parse(ulid()), receiverScope: scopeId.parse(ulid()) };
    await setUpRelayScopes(other, { sender: hosts[RELAY_SENDER], receiver: hosts[RELAY_RECEIVER] });
    const asked = { tenantId: other.tenantId, type: RELAY_EVENT };
    const sender = router.routerFor(RELAY_SENDER);
    // The unbrokered app subscribes in its modules, and has no instance in the tenant yet.
    expect(await sender.subscriptions(asked)).toEqual([{ app: RELAY_RECEIVER, delivery: declared }]);

    await liveUnbrokered(other.tenantId as TenantId);
    expect(await sender.subscriptions(asked)).toEqual([{ app: RELAY_RECEIVER, delivery: declared }, { app: RELAY_UNBROKERED }]);
    expect(await sender.subscribers(asked)).toEqual([RELAY_RECEIVER, RELAY_UNBROKERED].map((app) => ({ app, types: [RELAY_EVENT] })));

    // Nobody imports the type from the receiving app, and another tenant installs none of them.
    expect(await router.routerFor(RELAY_RECEIVER).subscribers(asked)).toEqual([]);
    expect(await sender.subscribers({ ...asked, tenantId: tenantId.parse(ulid()) })).toEqual([]);
  });

  it("carries an event into the subscribing app's scope, and settles the app that runs no broker", async () => {
    const m = await scopes.emit();
    const [sending, receiving] = brokers as [InProcessDeliveryBroker, InProcessDeliveryBroker];
    await sending.handOff([m]);
    for (let i = 0; i < 2; i++) await sending.deliverDue();
    for (let i = 0; i < 2; i++) await receiving.deliverDue();

    expect(await scopes.applied()).toContain(m.id);
    expect(Object.fromEntries((await sending.relayHops(m.id)).map((h) => [h.app, h.state]))).toMatchObject({
      [RELAY_RECEIVER]: 'accepted',
      [RELAY_UNBROKERED]: 'no-broker',
    });
  });

  it('refuses a message whose scope is not a live instance of the calling app, and an app nobody serves', async () => {
    const m = { id: ulid(), kind: 'event' as const, scopeId: ids.senderScope, type: RELAY_EVENT, body: {}, committedAt: new Date().toISOString() };
    const sender = router.routerFor(RELAY_SENDER);
    // The message names the receiving app's scope: the router names the caller, never the message.
    expect(await sender.forward(ids.tenantId, { to: RELAY_RECEIVER, message: { ...m, scopeId: ids.receiverScope } })).toMatchObject({
      outcome: 'refused',
      reason: 'forbidden',
      message: expect.stringMatching(/is not an instance of 'relay-sender'/),
    });
    expect(await sender.forward(ids.tenantId, { to: 'relay-elsewhere', message: m })).toMatchObject({
      outcome: 'refused',
      reason: 'forbidden',
      message: expect.stringMatching(/not installed/),
    });
  });
});
