/**
 * K-74 (owner decision 2026-12-09): the lake writer on the app's own script. The platform's broker
 * ships its scope's events to the outbox stream itself, where the uploader gave the script the
 * writer's bindings (`lakeWriter` on the uploader, for an app listed in the control plane's
 * `DELIVERY_BROKER_LAKE_WRITER_APPS`):
 *
 * - `SUBSTRAT_OUTBOX_LAKE`, the outbox stream, written with the row shape the control plane's drain
 *   writes (`createPipelinesEventSink`, with `trace_id` where `SUBSTRAT_OUTBOX_LAKE_TRACE_ID` is `on`);
 * - `SUBSTRAT_LAKE_SEALER`, the control plane's `LakeSealerCalls`: the per-subject keys stay with the
 *   platform, which seals each batch's personal data, and the stamp goes through its audited door
 *   (`markShipped`), so the admin log records the egress as it does for its own drain.
 *
 * The bytes go from the scope's own outbox (`undrainedEventsRead`, the read the control plane's drain
 * makes through the app's deployment) through the kernel's `drainScopeEvents`, so the parse, the seal
 * and the order read → ship → stamp are the drain's own.
 *
 * Unbound, or refused by the platform (the app left the list, or the scope's lake is not its broker's),
 * the broker asks the control plane to ship, as before (`askControlPlaneToShip`).
 *
 * **At least once, as the drain is.** The control plane's backstop still ships an event its broker has
 * not shipped within the hold, so in a narrow race both can ship one event; the lake is keyed by event
 * id, and a duplicate is reconcilable where a hole is not.
 */
import {
  LAKE_SEALER_BINDING,
  LAKE_SEALER_MAX_CHARS,
  LAKE_SEALER_MAX_ITEMS,
  OUTBOX_LAKE_BINDING,
  OUTBOX_LAKE_TRACE_ID_BINDING,
  platformActorId,
  scopeId as scopeIdSchema,
  tenantId as tenantIdSchema,
  type LakeSealedCell,
  type LakeSealerCallsBinding,
} from '@substrat-run/contracts';
import {
  createPipelinesEventSink,
  DeliveryFailure,
  drainScopeEvents,
  undrainedEventsOf,
  type BrokerMessage,
  type EventDrainHost,
  type EventLakeState,
  type LakeShipAnswer,
  type UndrainedRead,
} from '@substrat-run/kernel';
import { servingScopeStub } from './scope-facet-move.js';

/** The writer's bindings, as the uploader names them. */
export interface LakeWriterEnv {
  SCOPE?: DurableObjectNamespace;
  /** The scope supervisor class beside `SCOPE`, in an app that runs both (`servingScopeStub`). */
  SCOPE_SUPERVISED?: DurableObjectNamespace;
  [OUTBOX_LAKE_BINDING]?: unknown;
  [LAKE_SEALER_BINDING]?: LakeSealerCallsBinding;
  [OUTBOX_LAKE_TRACE_ID_BINDING]?: string;
}

/** The scope's two reads the writer makes over RPC. */
interface ScopeLakeRpc {
  undrainedEventsRead(limit: number, offset?: number): Promise<UndrainedRead>;
  eventLakeState(id: string): Promise<EventLakeState>;
}

/** How many batches one ship writes before it looks for the asked event again: the receiver retries past them. */
export const LAKE_WRITER_ROUNDS = 5;

/** The actor `drainScopeEvents` carries; the platform's sealer stamps the access and admin rows with its own. */
const LAKE_WRITER_ACTOR = platformActorId.parse('01JZ00000000000000000000WR');

/**
 * A batch split into the seal calls the sealer admits, in order: each at most `bounds.items` payloads
 * and `bounds.chars` UTF-16 code units of plaintext. The drain reads by count alone, so 200 large
 * payloads (mail bodies) would otherwise be refused as one call on every retry. A payload over the
 * char bound alone goes in a call by itself; a stored one never is.
 */
export function sealCallsOf<T extends { plaintext: string }>(
  items: readonly T[],
  bounds: { items: number; chars: number } = { items: LAKE_SEALER_MAX_ITEMS, chars: LAKE_SEALER_MAX_CHARS },
): T[][] {
  const calls: T[][] = [];
  let call: T[] = [];
  let chars = 0;
  for (const item of items) {
    if (call.length > 0 && (call.length >= bounds.items || chars + item.plaintext.length > bounds.chars)) {
      calls.push(call);
      call = [];
      chars = 0;
    }
    call.push(item);
    chars += item.plaintext.length;
  }
  if (call.length > 0) calls.push(call);
  return calls;
}

/** Whether the uploader gave this script the writer's bindings. */
export function lakeWriterBound(env: LakeWriterEnv): boolean {
  return Boolean(env[OUTBOX_LAKE_BINDING] && env[LAKE_SEALER_BINDING] && env.SCOPE);
}

/**
 * Ship the scope's events from this script, or answer `null` when the platform does not admit this
 * script's writer for the scope, so the caller asks the control plane instead. Throws a
 * `DeliveryFailure` the broker retries when the stream or the platform fails mid-ship.
 */
export async function shipLakeFromScript(env: LakeWriterEnv, m: Pick<BrokerMessage, 'id' | 'tenantId' | 'scopeId'>): Promise<LakeShipAnswer | null> {
  const sealer = env[LAKE_SEALER_BINDING]!;
  const ns = env.SCOPE!;
  const tenantId = tenantIdSchema.parse(m.tenantId);
  const scopeId = scopeIdSchema.parse(m.scopeId);
  // The admission and the seal mode in one ask, before a byte is read.
  const mode = await sealer.seal(tenantId, scopeId, []);
  if (!mode.ok) return null;
  const scope = servingScopeStub<ScopeLakeRpc>(ns, scopeId, env.SCOPE_SUPERVISED);
  const host: EventDrainHost = {
    admin: {
      readUndrainedEvents: async (_actor, _t, _s, limit, options) =>
        undrainedEventsOf(await scope.undrainedEventsRead(limit ?? LAKE_SEALER_MAX_ITEMS, options?.offset)),
      sealSubjectPayloads: async (_actor, t, s, items) => {
        const cells: (LakeSealedCell | null)[] = [];
        for (const call of sealCallsOf(items)) {
          const sealed = await sealer.seal(t, s, call);
          if (!sealed.ok || sealed.seal !== 'on') {
            throw new DeliveryFailure(`the platform did not seal the lake batch: ${sealed.ok ? 'sealing is off now' : sealed.reason}`, { status: 503 });
          }
          cells.push(...sealed.cells);
        }
        return cells;
      },
      markEventsDrained: async (_actor, t, s, ids) => {
        const marked = await sealer.markShipped(t, s, ids);
        if (!marked.ok) throw new DeliveryFailure(`the platform did not stamp the shipped batch: ${marked.reason}`, { status: 503 });
        return marked.drained;
      },
    },
  };
  const sink = createPipelinesEventSink(env[OUTBOX_LAKE_BINDING], { traceId: env[OUTBOX_LAKE_TRACE_ID_BINDING] === 'on' });
  for (let round = 0; round < LAKE_WRITER_ROUNDS; round++) {
    const { shipped, skipped } = await drainScopeEvents(
      host,
      { actor: LAKE_WRITER_ACTOR, sealEventPayloads: mode.seal === 'on' },
      sink,
      { tenantId, scopeId, budget: LAKE_SEALER_MAX_ITEMS },
    );
    // A short batch is the end of the outbox; so is the asked event's stamp.
    if (shipped + (skipped?.count ?? 0) < LAKE_SEALER_MAX_ITEMS) break;
    if ((await scope.eventLakeState(m.id)) !== 'unshipped') break;
  }
  return 'shipping';
}
