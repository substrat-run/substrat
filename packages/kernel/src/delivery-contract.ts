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
 * | `send` operations, with `x-substrat-delivery` | the sender's half (`events.emits[].delivery`): key, time to live, repeat-safe |
 * | `receive` operations | `events.consumes`; one from another vertical (`from`) is relayed by the broker under the receiver's policy |
 * | `x-substrat-export` on a channel | `events.exports`: who outside the vertical may receive it, under which key |
 * | `x-substrat-platform` | what the platform decides undeclared: `DEFAULT_DELIVERY_POLICY` and `BROKER_TIMING` |
 *
 * No subscription declares its own policy yet (the broker's subscriptions are the platform's), so
 * every receiver reads as the platform default. Payload schemas are not in it: the exported ones are
 * in `model.json`, and D-29's per-type schemas are their own step.
 *
 * Deterministic: every map is built in sorted order and nothing here reads a clock or an id.
 */
import type { ModuleManifest, SenderDelivery } from '@substrat-run/contracts';
import { BROKER_TIMING, DEFAULT_DELIVERY_POLICY } from './delivery-policy.js';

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
  };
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
}): Record<string, unknown> {
  const channels = new Map<string, Set<number>>();
  const note = (type: string, v: number) => (channels.get(type) ?? channels.set(type, new Set()).get(type)!).add(v);
  const operations: [string, Record<string, unknown>][] = [];
  const exported = new Map<string, Record<string, unknown>>();

  for (const m of [...input.modules].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    for (const e of m.events.emits) {
      note(e.type, e.schemaVersion);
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
            c.from === undefined ? { inScope: true } : { relayedFrom: c.from, policy: { ...DEFAULT_DELIVERY_POLICY } },
        },
      ]);
    }
    for (const x of m.events.exports ?? []) {
      exported.set(x.type, { schemaVersion: x.schemaVersion, readPermission: x.readPermission });
    }
  }

  const channelEntries = [...channels.entries()].map(([type, versions]): [string, Record<string, unknown>] => [
    type,
    {
      address: type,
      messages: sorted(
        [...versions].map((v): [string, Record<string, unknown>] => [
          messageId(type, v),
          { name: type, contentType: 'application/json', 'x-substrat-schema-version': v },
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
        'The events this vertical sends and receives, and the delivery policy each travels under (K-74). ' +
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
