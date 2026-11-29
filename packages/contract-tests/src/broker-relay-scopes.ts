/**
 * The broker relay over real scopes (#3492): two fixture verticals, the sending app's and the
 * receiving app's, and the setup that provisions their scopes under the relay network's own ids.
 *
 * `relay-sender` emits and EXPORTS `RELAY_EVENT` to `relay-receiver`, which imports it as a peer,
 * and keeps a K-62 attempt's record operation (`RELAY_RESUME_OPERATION`) that only its system
 * principal may run. Each lives in a host of its own over one directory, as each app is its own
 * deployment. What the suite reads back is read through ordinary module operations.
 */
import {
  moduleManifest,
  permissionKey,
  platformActorId,
  principalId,
  relayResumeInput,
  type ImportResult,
  type PermissionKey,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { assertAllowed, messagesOf, ulid, type BrokerMessage, type ModuleRegistration, type OperationHandler, type ScopeHost } from '@substrat-run/kernel';
import { testOperations } from './test-operations.js';

/** The two apps' slugs, the relayed type and the resume target's module, as `broker-relay-suite.ts` names them. */
const SENDER = 'relay-sender';
const RECEIVER = 'relay-receiver';
const UNBROKERED = 'relay-unbrokered';
const EVENT = 'relay.happened';

export const RELAY_SENDER_MODULE = '@test/relay-sender';
export const RELAY_RECEIVER_MODULE = '@test/relay-receiver';
/** The K-62 attempt's record operation a request is resumed through. */
export const RELAY_RESUME_OPERATION = 'relay/record-quote';

const key = (k: string): PermissionKey => permissionKey.parse(k);

export const relaySenderMod: ModuleRegistration = {
  manifest: moduleManifest.parse({
    id: RELAY_SENDER_MODULE,
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [
      { key: 'relay:write', description: 'emit the relayed event' },
      { key: 'relay:read', description: 'read the relayed event: what the receiving app must hold here' },
      { key: 'relay:record', description: "record a request's outcome: the system principal's alone" },
      { key: 'relay:view', description: 'read what was recorded' },
    ],
    events: {
      emits: [{ type: EVENT, schemaVersion: 1 }],
      consumes: [],
      exports: [{ type: EVENT, schemaVersion: 1, readPermission: 'relay:read' }],
    },
    // The unbrokered app subscribes too, and its hop is settled only after the export read releases.
    peers: [
      { vertical: RECEIVER, operations: [], permissions: ['relay:read'] },
      { vertical: UNBROKERED, operations: [], permissions: ['relay:read'] },
    ],
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey: 'relay-sender',
  }),
  migrations: [
    {
      version: '0001-init',
      // No key: a resume recorded twice is two rows, which is what the suite would catch.
      sql: 'CREATE TABLE relay_recorded (request_id TEXT NOT NULL, attempt_id TEXT NOT NULL, outcome TEXT NOT NULL)',
    },
  ],
  ...testOperations({
    'relay/emit': (async (ctx) => {
      assertAllowed(await ctx.check(key('relay:write')));
      const id = ulid();
      ctx.emit({ type: EVENT, schemaVersion: 1, entity: { entityType: 'thing', entityId: id }, piiClass: 'none', payload: { released: true } });
      return { id };
    }) as OperationHandler<never, unknown>,
    // The committed row as a handoff reads it (`handoffQueries`). Module code may read the spine.
    'relay/outbox-row': (async (ctx, input: { entityId: string }) => {
      assertAllowed(await ctx.check(key('relay:view')));
      return ctx.sql.query('SELECT * FROM _substrat_outbox WHERE entity_id = ?', [input.entityId])[0];
    }) as OperationHandler<never, unknown>,
    [RELAY_RESUME_OPERATION]: (async (ctx, raw) => {
      assertAllowed(await ctx.check(key('relay:record')));
      const input = relayResumeInput.parse(raw);
      ctx.sql.exec('INSERT INTO relay_recorded (request_id, attempt_id, outcome) VALUES (?, ?, ?)', [
        input.requestId,
        input.attemptId,
        input.result.outcome,
      ]);
    }) as OperationHandler<never, unknown>,
    'relay/recorded': (async (ctx) => {
      assertAllowed(await ctx.check(key('relay:view')));
      return ctx.sql.query('SELECT request_id AS requestId, attempt_id AS attemptId, outcome FROM relay_recorded ORDER BY rowid');
    }) as OperationHandler<never, unknown>,
  }),
};

export const relayReceiverMod: ModuleRegistration = {
  manifest: moduleManifest.parse({
    id: RELAY_RECEIVER_MODULE,
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [
      { key: 'relay:sync', description: "apply the sending app's event" },
      { key: 'relay:view', description: 'read what was applied' },
    ],
    events: { emits: [], consumes: [{ from: SENDER, type: EVENT, schemaVersion: 1 }] },
    peers: [{ vertical: SENDER, operations: [], permissions: ['relay:sync'] }],
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey: 'relay-receiver',
  }),
  // No key: an event applied twice is two rows.
  migrations: [{ version: '0001-init', sql: 'CREATE TABLE relay_applied (event_id TEXT NOT NULL)' }],
  ...testOperations({
    'relay/applied': (async (ctx) => {
      assertAllowed(await ctx.check(key('relay:view')));
      return ctx.sql.query<{ event_id: string }>('SELECT event_id FROM relay_applied ORDER BY rowid').map((r) => r.event_id);
    }) as OperationHandler<never, unknown>,
  }),
  imports: {
    [SENDER]: {
      [EVENT]: async (ctx, event) => {
        assertAllowed(await ctx.check(key('relay:sync')));
        ctx.sql.exec('INSERT INTO relay_applied (event_id) VALUES (?)', [event.id]);
      },
    },
  },
};

/** The relay suite's view of the two real scopes. */
export interface RelayScopes {
  /** Commit the relayed event in the sending scope, and read it back as its handoff carries it. */
  emit(): Promise<BrokerMessage>;
  /** One pull of the #1705 edge into the receiving scope: the export read past its watermark, then `deliverToPeer`. */
  pull(): Promise<ImportResult | null>;
  /** The receiving scope's watermark on the sending scope. */
  cursor(): Promise<string | null>;
  /** One event id per run of the receiving scope's import handler. */
  applied(): Promise<string[]>;
  /** One row per run of the sending scope's record operation. */
  recorded(): Promise<{ requestId: string; attemptId: string; outcome: string }[]>;
}

/**
 * Provision the relay network's tenant and its two scopes on their hosts, under the network's own
 * ids: the sending scope on `sender` (which registers `relaySenderMod`), the receiving one on
 * `receiver` (`relayReceiverMod`). The record operation's key is granted to the sending module's
 * system principal only.
 */
export async function setUpRelayScopes(
  ids: { tenantId: string; senderScope: string; receiverScope: string },
  hosts: { sender: ScopeHost; receiver: ScopeHost },
): Promise<RelayScopes> {
  const staff = platformActorId.parse(ulid());
  const person = principalId.parse(ulid());
  const t = ids.tenantId as TenantId;
  const sScope = ids.senderScope as ScopeId;
  const rScope = ids.receiverScope as ScopeId;
  await hosts.sender.admin.createTenant(staff, { id: t, slug: `relay-${t.toLowerCase()}`, name: 'Broker relay' });
  await hosts.sender.admin.grantEntitlement(staff, t, 'relay-sender');
  await hosts.sender.admin.grantEntitlement(staff, t, 'relay-receiver');
  for (const [host, s, vertical, keys] of [
    [hosts.sender, sScope, SENDER, ['relay:write', 'relay:view']],
    [hosts.receiver, rScope, RECEIVER, ['relay:view']],
  ] as const) {
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical });
    await host.admin.activateScope(staff, t, s);
    for (const k of keys) {
      await host.admin.grant(staff, { principalId: person, permission: key(k), node: { tenantId: t, scopeId: s }, grantedBy: person });
    }
  }
  await hosts.sender.admin.grantToSystem(staff, {
    moduleId: RELAY_SENDER_MODULE as never,
    permission: key('relay:record'),
    node: { tenantId: t, scopeId: sScope },
    grantedBy: staff,
  });
  const as = async (host: ScopeHost, s: ScopeId, op: string, input?: unknown) => (await host.getScope(person, t, s)).invoke(op, input);
  const cursor = async () =>
    (await hosts.receiver.admin.importState(staff, t, rScope)).cursors.find((c) => c.source === sScope)?.cursor ?? null;
  return {
    emit: async () => {
      const { id } = (await as(hosts.sender, sScope, 'relay/emit')) as { id: string };
      const row = (await as(hosts.sender, sScope, 'relay/outbox-row', { entityId: id })) as Record<string, unknown>;
      return messagesOf('event', [row], { tenantId: t, scopeId: sScope })[0]!;
    },
    pull: async () => {
      const after = await cursor();
      const read = await hosts.sender.admin.readExportedEvents(staff, t, sScope, {
        consumer: RECEIVER,
        after: after as never,
        wants: [{ type: EVENT, schemaVersion: 1 }],
        limit: 100,
      });
      if (read.next === null || read.next === after) return null;
      return hosts.receiver.deliverToPeer(t, rScope, {
        source: { vertical: SENDER, scopeId: sScope },
        after: after as never,
        next: read.next,
        events: read.events,
        withheld: read.withheld,
      });
    },
    cursor,
    applied: async () => (await as(hosts.receiver, rScope, 'relay/applied')) as string[],
    recorded: async () => (await as(hosts.sender, sScope, 'relay/recorded')) as Awaited<ReturnType<RelayScopes['recorded']>>,
  };
}

