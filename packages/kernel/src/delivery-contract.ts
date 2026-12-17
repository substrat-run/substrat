/**
 * The generated event contract (#3488, the contract half of #3367): one AsyncAPI 3 document per
 * vertical, built from what its registered modules declare, so the delivery policy a message travels
 * under is in the reviewed diff beside the permission and model artifacts. `tools/asyncapi-emit.mts`
 * writes it to `<vertical>/asyncapi.json` and CI re-emits it with `--check`.
 *
 * What it carries, and from where:
 *
 * | AsyncAPI | Declaration |
 * |---|---|
 * | a channel per event type, its message per `schemaVersion` | `events.emits`, `events.consumes` |
 * | a message's `payload` (#3651) | the `emits` of the operation declarations that send it, as `eventPayloadSchemasOf` converts them, and a module's `emittedPayloads` for what it emits from code (#3367) |
 * | `send` operations, with `x-substrat-delivery` | the sender's half (`events.emits[].delivery`): key, time to live, repeat-safe |
 * | `receive` operations | `events.consumes`; one from another vertical (`from`) is relayed by the broker under the receiver's policy, `events.consumes[].delivery` over the platform's |
 * | `x-substrat-export` on a channel | `events.exports`: who outside the vertical may receive it, under which key |
 * | `x-substrat-platform` | what the platform decides undeclared: `DEFAULT_DELIVERY_POLICY` and `BROKER_TIMING` |
 *
 * Broker hosts can set policies for their registered receivers. Relayed imports run with the
 * platform default until their receiver policies are wired into the relay.
 *
 * A payload is the JSON Schema `eventPayloadSchemasOf` (contracts) makes of an operation's `emits`:
 * the same conversion that puts an exported payload in `model.json`, so the two documents state one
 * payload one way. It is the draft 2020-12 output `model.json` carries, `$schema` dropped, embedded
 * as the message's schema. Two operations sending one (type, version) with different payloads give
 * a `oneOf` of the shapes. An event a module emits from code states its payload beside the
 * operations instead (`ModuleRegistration.emittedPayloads`), converted the same way. A message
 * neither states — an engine emits from its
 * in-scope functions, whose payloads are TypeScript types until D-29's per-type schemas exist, and
 * another vertical's event is described by its producer — carries `x-substrat-payload` saying so
 * instead of a payload, so an absent schema is a visible fact rather than a gap.
 *
 * Deterministic: every map is built in sorted order and nothing here reads a clock or an id.
 */
import {
  eventPayloadJsonSchemaOf,
  eventPayloadSchemasOf,
  type ModuleManifest,
  type ReceiverDelivery,
  type SenderDelivery,
} from '@substrat-run/contracts';
import type { EmittedPayload } from './scope-host.js';
import { BROKER_TIMING, DEFAULT_DELIVERY_POLICY, resolvePolicy, type DeliveryPolicy } from './delivery-policy.js';
import { operationDeclarationOf } from './module-operations.js';

/** The parts of a manifest the contract reads. */
export type ContractManifest = Pick<ModuleManifest, 'id' | 'version'> & {
  events: Pick<ModuleManifest['events'], 'emits' | 'consumes' | 'exports'>;
};

/** The sender's declaration as the contract states it: every field present, the defaults filled in. */
function senderTerms(d: SenderDelivery | undefined): Record<string, unknown> {
  return {
    key: d?.key === undefined ? null : d.key === 'entity' ? { entity: true } : { field: d.key.field },
    ttlMinutes: d?.ttl?.minutes ?? null,
    repeatSafe: d?.repeatSafe ?? true,
    ...(d?.repeatSafe === false ? { unknownOutcome: 'dead-letter' } : {}),
  };
}

/**
 * A subscription's policy as the contract states it (K-74): the receiver's declaration
 * (`events.consumes[].delivery`) over the platform's defaults, every field present, and whether the
 * subscription declared one, so a reader can tell a chosen policy from the platform's.
 */
function receiverTerms(d: ReceiverDelivery | undefined): DeliveryPolicy & { declared: boolean } {
  const p = resolvePolicy(d);
  return { ...p, backoff: { ...p.backoff }, declared: d !== undefined };
}

/** The payloads a vertical's operation declarations state, one entry per (type, schemaVersion). */
export type DeclaredPayloads = readonly { type: string; schemaVersion: number; payloads: readonly Record<string, unknown>[] }[];

/**
 * The payloads the registered modules state (#3651): each module's bound `operations`, read back to
 * its declaration and converted by `eventPayloadSchemasOf`, and the payloads it states for events it
 * emits from code (`emittedPayloads`, #3367), converted by `eventPayloadJsonSchemaOf` — the one
 * conversion behind both. A module bound with `undeclaredOperations`, or with none, and stating no
 * `emittedPayloads`, states none. Shapes several modules state for one (type, version) are merged,
 * each distinct shape once.
 *
 * An `emittedPayloads` entry its own manifest does not emit is refused: it would describe a message
 * the module never sends, and the contract would carry it as though it did. Received payloads
 * are checked against consumes and are used only when there is no declared sender payload.
 */
export function declaredPayloadsOf(registrations: readonly PayloadRegistration[]): DeclaredPayloads {
  const merged = new Map<string, { type: string; schemaVersion: number; seen: Map<string, Record<string, unknown>> }>();
  const received: typeof merged = new Map();
  const state = ({ type, schemaVersion, payload }: StatedPayload, target = merged) => {
    const id = messageId(type, schemaVersion);
    const entry = target.get(id) ?? { type, schemaVersion, seen: new Map() };
    const text = JSON.stringify(payload);
    if (!entry.seen.has(text)) entry.seen.set(text, payload);
    target.set(id, entry);
  };
  for (const r of registrations) {
    const stated = modulePayloadsOf(r);
    for (const p of stated.sent) state(p);
    for (const p of stated.received) state(p, received);
  }
  for (const [id, entry] of received) if (!merged.has(id)) merged.set(id, entry);
  return [...merged.values()].map((e) => ({ type: e.type, schemaVersion: e.schemaVersion, payloads: [...e.seen.values()] }));
}

/** A registration, as much of it as {@link declaredPayloadsOf} reads. */
export interface PayloadRegistration {
  manifest?: { id: string; events: { emits: readonly { type: string; schemaVersion: number }[]; consumes?: readonly { type: string; schemaVersion: number }[] } };
  operations?: unknown;
  emittedPayloads?: readonly EmittedPayload[];
  receivedPayloads?: readonly EmittedPayload[];
}

/** One payload a module states for a message, as JSON Schema. */
export interface StatedPayload {
  readonly type: string;
  readonly schemaVersion: number;
  readonly payload: Record<string, unknown>;
}

/** What one module states of the messages it sends and receives, as JSON Schema: JSON throughout. */
export interface ModulePayloads {
  readonly sent: readonly StatedPayload[];
  readonly received: readonly StatedPayload[];
}

/** The payloads a registration made from a declaration states, where it holds no schema to convert (25d A). */
const STATED = new WeakMap<object, ModulePayloads>();

/** Hand {@link declaredPayloadsOf} what `registration` states, as its declaration carries it (25d A). */
export function statePayloads(registration: object, payloads: ModulePayloads): void {
  STATED.set(registration, payloads);
}

/**
 * What one registration states of the messages it sends and receives (see {@link declaredPayloadsOf}),
 * converted from its schemas, or as its declaration carries it.
 */
export function modulePayloadsOf(r: PayloadRegistration): ModulePayloads {
  const stated = STATED.get(r);
  if (stated !== undefined) return stated;
  const sent: StatedPayload[] = [];
  const received: StatedPayload[] = [];
  const declaration = operationDeclarationOf(r.operations);
  if (declaration !== undefined) {
    for (const e of eventPayloadSchemasOf(declaration)) for (const payload of e.payloads) sent.push({ type: e.type, schemaVersion: e.schemaVersion, payload });
  }
  for (const e of r.emittedPayloads ?? []) {
    const emitted = r.manifest?.events.emits.some((m) => m.type === e.type && m.schemaVersion === e.schemaVersion);
    if (!emitted) {
      throw new Error(
        `declaredPayloadsOf: ${r.manifest?.id ?? 'a module'} states a payload for '${e.type}' v${e.schemaVersion}, ` +
          'which its manifest does not emit — add it to `events.emits`, or drop the entry from `emittedPayloads`',
      );
    }
    sent.push({ type: e.type, schemaVersion: e.schemaVersion, payload: eventPayloadJsonSchemaOf(e.payload) });
  }
  for (const e of r.receivedPayloads ?? []) {
    if (!r.manifest?.events.consumes?.some((m) => m.type === e.type && m.schemaVersion === e.schemaVersion)) {
      throw new Error(`declaredPayloadsOf: ${r.manifest?.id ?? 'a module'} states a received payload for '${e.type}' v${e.schemaVersion} without declaring it in events.consumes`);
    }
    received.push({ type: e.type, schemaVersion: e.schemaVersion, payload: eventPayloadJsonSchemaOf(e.payload, 'input') });
  }
  return { sent, received };
}

const messageId = (type: string, schemaVersion: number) => `${type}.v${schemaVersion}`;
/** An operation id as AsyncAPI admits one (`^[A-Za-z0-9.\-_]+$`): `@scope/name` reads `scope.name`. */
const operationId = (...parts: string[]) => parts.join('/').replace(/^@/, '').replace(/[^A-Za-z0-9._-]/g, '.');
const sorted = <T>(entries: [string, T][]): Record<string, T> =>
  Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

/** The AsyncAPI 3 document for one vertical's modules. */
export function deliveryContractOf(input: {
  /** The vertical's package name. */
  title: string;
  /** The vertical's own manifest version, which moves only when its declared shape does. */
  version: string;
  modules: readonly ContractManifest[];
  /** What the modules' operation declarations state about each payload (`declaredPayloadsOf`). */
  payloads?: DeclaredPayloads;
}): Record<string, unknown> {
  const channels = new Map<string, Set<number>>();
  const note = (type: string, v: number) => (channels.get(type) ?? channels.set(type, new Set()).get(type)!).add(v);
  // Who sends and who relays each message, for the statement a message without a payload carries.
  const senders = new Map<string, Set<string>>();
  const producers = new Map<string, Set<string>>();
  const add = (map: Map<string, Set<string>>, id: string, who: string) =>
    (map.get(id) ?? map.set(id, new Set()).get(id)!).add(who);
  const declared = new Map((input.payloads ?? []).map((p) => [messageId(p.type, p.schemaVersion), p.payloads]));
  const operations: [string, Record<string, unknown>][] = [];
  const exported = new Map<string, Record<string, unknown>>();

  for (const m of [...input.modules].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    for (const e of m.events.emits) {
      note(e.type, e.schemaVersion);
      add(senders, messageId(e.type, e.schemaVersion), m.id);
      operations.push([
        operationId(m.id, 'send', e.type),
        {
          action: 'send',
          channel: { $ref: `#/channels/${e.type}` },
          messages: [{ $ref: `#/channels/${e.type}/messages/${messageId(e.type, e.schemaVersion)}` }],
          'x-substrat-module': m.id,
          'x-substrat-delivery': senderTerms(e.delivery),
        },
      ]);
    }
    for (const c of m.events.consumes) {
      note(c.type, c.schemaVersion);
      if (c.from !== undefined) add(producers, messageId(c.type, c.schemaVersion), c.from);
      operations.push([
        operationId(m.id, 'receive', ...(c.from === undefined ? [] : [c.from]), c.type),
        {
          action: 'receive',
          channel: { $ref: `#/channels/${c.type}` },
          messages: [{ $ref: `#/channels/${c.type}/messages/${messageId(c.type, c.schemaVersion)}` }],
          'x-substrat-module': m.id,
          // In-scope consumers run in the commit's own tail; another vertical's events are relayed
          // by the brokers (K-74) under the receiver's subscription policy.
          'x-substrat-dispatch':
            c.from === undefined ? { inScope: true } : { relayedFrom: c.from, policy: receiverTerms(c.delivery) },
        },
      ]);
    }
    for (const x of m.events.exports ?? []) {
      exported.set(x.type, { schemaVersion: x.schemaVersion, readPermission: x.readPermission });
    }
  }

  const listed = (names: Set<string> | undefined) => [...(names ?? [])].sort().join(', ');
  function payloadOf(id: string): Record<string, unknown> {
    const shapes = declared.get(id);
    if (shapes !== undefined && shapes.length > 0) {
      return { payload: shapes.length === 1 ? shapes[0] : { oneOf: [...shapes] } };
    }
    const reason = senders.has(id)
      ? `sent by ${listed(senders.get(id))}, and no operation declaration states its payload`
      : producers.has(id)
        ? `received from ${listed(producers.get(id))}, whose own contract states its payload`
        : 'no registered module sends it';
    return { 'x-substrat-payload': { declared: false, reason } };
  }

  const channelEntries = [...channels.entries()].map(([type, versions]): [string, Record<string, unknown>] => [
    type,
    {
      address: type,
      messages: sorted(
        [...versions].map((v): [string, Record<string, unknown>] => [
          messageId(type, v),
          {
            name: type,
            contentType: 'application/json',
            'x-substrat-schema-version': v,
            ...payloadOf(messageId(type, v)),
          },
        ]),
      ),
      ...(exported.has(type) ? { 'x-substrat-export': exported.get(type) } : {}),
    },
  ]);

  return {
    asyncapi: '3.0.0',
    info: {
      title: `${input.title} events`,
      version: input.version,
      description:
        'The events this app sends and receives, and the delivery policy each travels under (K-74). ' +
        'Delivery is effectively once inside the platform (a repeat is dropped by message id at every hop) ' +
        'and at least once toward the internet, with an Idempotency-Key the kernel sets.',
    },
    defaultContentType: 'application/json',
    channels: sorted(channelEntries),
    operations: sorted(operations),
    'x-substrat-platform': {
      receiver: { ...DEFAULT_DELIVERY_POLICY, backoff: { ...DEFAULT_DELIVERY_POLICY.backoff } },
      timing: { ...BROKER_TIMING },
      retries: 'a 5xx, a 408, a timeout or a network error is retried; any other 4xx or a schema error fails at once; a 429 or Retry-After slows down',
      ttl: 'a delivery not taken within its time to live goes to dead letter and is not resent',
    },
  };
}
