/**
 * The local relay mesh (K-74), end to end over two real hosts: each app's broker relays through the
 * local router, and the receiving app's own broker applies the receiver policy it declares, as a
 * hosted broker does: its import subscription is where a delivery its scope cannot take dead-letters.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { moduleManifest, platformActorId, scopeId, tenantId, type TenantId } from '@substrat-run/contracts';
import { RELAY_EVENT, RELAY_RECEIVER, RELAY_SENDER, relayReceiverMod, relaySenderMod, setUpRelayScopes, type RelayScopes } from '@substrat-run/contract-tests';
import { importSubscription, ulid, type ModuleRegistration } from '@substrat-run/kernel';
import { SqliteScopeHost } from '../src/index.js';
import { localRelayMesh, type LocalRelayMesh } from '../src/vertical-broker.js';

const declared = { attempts: 2 };
const declaringReceiver: ModuleRegistration = {
  ...relayReceiverMod,
  manifest: moduleManifest.parse({
    ...relayReceiverMod.manifest,
    events: { emits: [], consumes: [{ from: RELAY_SENDER, type: RELAY_EVENT, schemaVersion: 1, delivery: declared }] },
  }),
};

describe('the local relay mesh (K-74)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-relay-mesh-'));
  const staff = platformActorId.parse(ulid());
  const ids = { tenantId: tenantId.parse(ulid()), senderScope: scopeId.parse(ulid()), receiverScope: scopeId.parse(ulid()) };
  const hosts = { [RELAY_SENDER]: new SqliteScopeHost({ dir }), [RELAY_RECEIVER]: new SqliteScopeHost({ dir }) };
  hosts[RELAY_SENDER].registerModule(relaySenderMod);
  hosts[RELAY_RECEIVER].registerModule(declaringReceiver);
  let clock = Date.parse('2026-12-05T10:00:00Z');
  let scopes: RelayScopes;
  let mesh: LocalRelayMesh;

  beforeAll(async () => {
    scopes = await setUpRelayScopes(ids, { sender: hosts[RELAY_SENDER], receiver: hosts[RELAY_RECEIVER] });
    // The hop's policy is the platform's eight attempts, every retry due at once.
    mesh = await localRelayMesh(hosts, ids.tenantId, {
      actor: staff,
      requests: { [RELAY_RECEIVER]: async () => {} },
      broker: { now: () => clock, random: () => 0 },
      relay: { retryMs: [0], policy: { backoff: { initialMs: 0 }, jitter: 0 } },
    });
  });
  afterAll(async () => {
    mesh?.close();
    for (const h of Object.values(hosts)) await h.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("gives each broker its app's imports with their declared policy, and carries an event into the subscribing scope", async () => {
    expect(mesh.imports).toEqual({ [RELAY_RECEIVER]: [{ from: RELAY_SENDER, type: RELAY_EVENT, delivery: declared }], [RELAY_SENDER]: [] });
    const m = await scopes.emit();
    await mesh.brokers[RELAY_SENDER]!.handOff([m]);
    for (let i = 0; i < 2; i++) await mesh.deliverDue();
    expect(await scopes.applied()).toContain(m.id);
  });

  it('gives up in the receiving broker at the attempts the import declares, not at the platform’s eight', async () => {
    const m = await scopes.emit();
    await mesh.brokers[RELAY_SENDER]!.handOff([m]);
    // The receiving scope stops taking deliveries: the hop lands, and the delivery to it fails.
    await hosts[RELAY_RECEIVER].admin.suspendScope(staff, ids.tenantId as TenantId, ids.receiverScope);
    for (let i = 0; i < 3; i++) {
      await mesh.deliverDue();
      clock += 60 * 60_000;
    }
    expect(
      mesh.brokers[RELAY_RECEIVER]!.deadLetters()
        .filter((d) => d.messageId.endsWith(m.id))
        .map((d) => [d.receiver, d.attempts]),
    ).toEqual([[importSubscription(RELAY_SENDER, RELAY_EVENT), 2]]);
  });
});
