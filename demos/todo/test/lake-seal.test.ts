/**
 * #3472: the seal proof's controlled event, end to end on the pure host. The pilot app emits nothing
 * classified, so the pilot cannot show that the lake's payload is sealed per subject on the broker's
 * path (#3464). Todo can: `todo/join` by a person commits exactly one event, `todo.owner-joined`,
 * `pseudonymous`, whose subject is the person joining. Joined as a test person, that is a synthetic
 * subject by construction. `docs/architecture/broker-lake-pilot.md` §3 is the protocol that used it.
 *
 * The path, as hosted: Todo's own modules, a scope handing off by mode (live, with the lake the
 * broker's), the platform's lake receiver on the tenant's broker, the control plane's answer to its
 * ask (a ship through `drainScopeEvents`, the function the drain object runs), and the production
 * Pipelines sink over a stream that records. The row the stream took is then judged by the lake's
 * own rule for a payload's shape (`scripts/lake/seal-rules.mjs`), the one the seal census reads.
 *
 * What it holds:
 *   - sealing on: the event reaches the lake once, on the broker's ask, its payload a sealed cell
 *     (one row, its shape `sealed`), the drain then ships nothing, the cell opens under the
 *     subject's key to the event's payload, and after the subject is shredded it opens to nothing;
 *   - sealing off, the control: the same event lands in clear, and its shape is `clear`, so a pass
 *     above is the seal's doing and not the rule passing anything.
 *
 * The shared suite (`broker-lake-suite.ts`) holds the same path on both adapters with a test module;
 * this file holds it on a vertical's real operation, the one a person can run on a deployed install.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lakeSealedPayload, principalId, scopeId as scopeIdOf, tenantId as tenantIdOf, type DrainedEvent, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { brokerName, drainScopeEvents, lakeEventReceiver, ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { InProcessDeliveryBroker, SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { createPipelinesEventSink } from '@substrat-run/control-plane-api';
import { payloadShape } from '../../../scripts/lake/seal-rules.mjs';
import { MODULES, permissions } from '../src/provision.js';
import { seed, type World } from '../src/seed.js';

let dir: string;
let host: SqliteScopeHost;
let world: World;
const brokers = new Map<string, InProcessDeliveryBroker>();
/** Whether the control plane seals on the way (`LAKE_PAYLOAD_SEAL`), per tenant: one deployment each. */
const sealFor = new Map<string, boolean>();
/** What the lake receiver asked the control plane to ship, by event id. */
const asked: string[] = [];
/** Every row the stream took, as the production sink built it. */
const stream: Record<string, unknown>[] = [];
const sink = createPipelinesEventSink({ send: async (rows: Record<string, unknown>[]) => void stream.push(...rows) });

/** One scope's ship, as the control plane's drain object runs it: read, seal or not, ship, stamp. */
const ship = (t: TenantId, s: ScopeId) =>
  drainScopeEvents(host, { actor: world.staff, sealEventPayloads: sealFor.get(t) === true }, sink, { tenantId: t, scopeId: s, budget: 200 });

function brokerOf(t: string): InProcessDeliveryBroker {
  let b = brokers.get(t);
  if (!b) {
    b = new InProcessDeliveryBroker({
      file: join(dir, `broker-${brokerName(t, 'todo').replace(/[/@]/g, '_')}.sqlite`),
      lakeEvents: {
        receiver: lakeEventReceiver({
          state: (m) => host.eventLakeState(tenantIdOf.parse(m.tenantId), scopeIdOf.parse(m.scopeId), m.id),
          // The control plane holds this tenant's lake for the broker, and ships the scope at once.
          ship: async (m) => {
            asked.push(m.id);
            await ship(tenantIdOf.parse(m.tenantId), scopeIdOf.parse(m.scopeId));
            return 'shipping';
          },
          settleWaitsMs: [0],
          sleep: async () => {},
        }),
      },
    });
    brokers.set(t, b);
  }
  return b;
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'todo-lake-seal-'));
  host = new SqliteScopeHost({
    dir,
    permissions,
    deliveryBroker: ({ tenantId: t }) => brokerOf(t),
    deliveryHandoff: 'by-mode',
    // Subject keys are wrapped under the host's SecretBox, as the directory wraps them.
    secretBox: webCryptoSecretBox('todo-lake', new Uint8Array(32).fill(3)),
  });
  for (const m of MODULES) host.registerModule(m);
  world = await seed(host);
});

afterAll(async () => {
  await host.close();
  for (const b of brokers.values()) b.close();
  rmSync(dir, { recursive: true, force: true });
});

/**
 * The trial in one scope, as the runbook runs it: a quiet scope (the seed's events already shipped),
 * switched to live with the lake the broker's, then one join by a test person and two delivery passes.
 */
async function trial(t: TenantId, s: ScopeId, seal: boolean) {
  sealFor.set(t, seal);
  await ship(t, s);
  await host.applyDeliveryMode(t, s, 'live', true);

  const person = principalId.parse(ulid());
  await host.admin.assignRole(world.staff, { principalId: person, roleKey: 'member', node: { tenantId: t, scopeId: s } });
  const scope = await host.getScope(person, t, s, { verifiedEmail: `trial-${person.toLowerCase()}@example.test` });
  await scope.invoke('todo/join', { displayName: 'Trial person' });

  const committed = (await host.admin.readUndrainedEvents(world.staff, t, s, 50)) as DrainedEvent[];
  expect(committed.map((e) => [e.type, e.piiClass, e.subjectId])).toEqual([['todo.owner-joined', 'pseudonymous', person]]);
  const event = committed[0]!;

  await brokerOf(t).deliverDue();
  await brokerOf(t).deliverDue();
  const rows = stream.filter((r) => r.id === event.id);
  return { person, event, rows };
}

describe('the seal proof’s controlled event: todo/join through the broker to the lake (#3472)', () => {
  it('sealing on: lands once on the broker’s ask, sealed under the subject’s key, and the shred reaches the lake copy', async () => {
    const { tenant: t, scope: s } = world;
    const { person, event, rows } = await trial(t, s, true);

    expect(asked).toContain(event.id);
    // Once, in the scope it came from, with its subject beside a sealed cell.
    expect(rows.map((r) => [r.scope_id, r.subject_id, payloadShape(r.payload)])).toEqual([[s, person, 'sealed']]);
    // Stamped by that ship: the drain has nothing of this scope's left.
    expect((await ship(t, s)).shipped).toBe(0);

    const cell = lakeSealedPayload.parse(rows[0]!.payload).__sealed;
    const open = () => host.admin.openSubjectPayloads(world.staff, t, s, [{ subjectId: person, sealed: cell }]);
    const [plain] = await open();
    expect(JSON.parse(plain!)).toEqual(event.payload);
    await host.admin.shredSubject(world.staff, t, s, person);
    expect(await open()).toEqual([null]);
  });

  it('sealing off, the control: the same event lands in clear, and its shape says so', async () => {
    const { otherTenant: t, otherScope: s } = world;
    const { event, rows } = await trial(t, s, false);
    expect(asked).toContain(event.id);
    expect(rows.map((r) => r.payload)).toEqual([event.payload]);
    expect(rows.map((r) => payloadShape(r.payload))).toEqual(['clear']);
  });
});
